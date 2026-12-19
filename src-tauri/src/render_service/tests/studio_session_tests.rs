use std::fs;
use std::io::{Cursor, Read, Write};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use super::super::doc_convert::NO_CONVERSION_ENGINE_MESSAGE;
use super::super::state::RenderServiceConfig;
use super::super::*;
use super::bookmarks_staging_tests::inspecting_renderer;
use super::helpers::*;
use crate::common::crypto::sha256_hex;
use crate::models::{
    DocBlock, OpenStudioDraftSessionRequest, RenderStudioDraftPdfRequest, StudioAnchorMapping,
    StudioConversionDiagnostic, StudioZoneSelection,
};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;

fn assert_json_zero_nulls(val: &Value, path: &str) {
    match val {
        Value::Null => panic!("unexpected JSON null at {path}"),
        Value::Array(arr) => {
            for (i, item) in arr.iter().enumerate() {
                assert_json_zero_nulls(item, &format!("{path}[{i}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_json_zero_nulls(v, &format!("{path}.{k}"));
            }
        }
        _ => {}
    }
}

fn build_sample_dotx_bytes(prefix_text: &str, body_text: &str) -> Vec<u8> {
    let ct_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;
    let root_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>
</w:styles>"#;
    let doc_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>{prefix_text}</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{{{body}}}}</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>{body_text}</w:t></w:r></w:p>
    <w:p><w:r><w:t>这是第二段正文内容。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#
    );

    let mut cur = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in [
            ("[Content_Types].xml", ct_xml.as_slice()),
            ("_rels/.rels", root_rels.as_slice()),
            ("word/_rels/document.xml.rels", doc_rels.as_slice()),
            ("word/styles.xml", styles_xml.as_slice()),
            ("word/document.xml", doc_xml.as_bytes()),
        ] {
            zip.start_file(name, opts).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    cur.into_inner()
}

#[tokio::test]
async fn test_studio_session_coalesce_only_never_kills_warm_com_and_rejects_stale_revisions() {
    let tmp = TempTestDir::new("onedoc_studio_coalesce");
    let app_data_dir = tmp.path().join("app-data");
    let templates_dir = app_data_dir.join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let src_docx = tmp.path().join("source.docx");
    fs::write(&src_docx, minimal_docx_bytes("studio-src-text")).unwrap();
    let src_hash_before = sha256_hex(&fs::read(&src_docx).unwrap());

    let (spawner, stats) = ScriptedSpawner::new(vec![
        Behavior::Success {
            delay_ms: 150,
            pages: 3,
            office_pids: vec![91_001],
        },
        Behavior::Success {
            delay_ms: 15,
            pages: 4,
            office_pids: vec![91_001],
        },
    ]);
    let render_mgr = RenderServiceManager::with_deps(
        Some((app_data_dir.join("render-cache"), 4 * 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    render_mgr.set_templates_dir(templates_dir.clone());

    let studio_mgr = TemplateStudioSessionManager::default();
    let session = studio_mgr
        .open_session(
            &app_data_dir,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                source_file_path: src_docx.to_string_lossy().to_string(),
                session_id: Some("sess-coalesce".to_string()),
                base_profile: preset_modern_report(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .expect("open studio session succeeds");

    assert_eq!(session.source_doc_key, "studio-src:sess-coalesce");
    assert_eq!(session.draft_doc_key, "studio-draft:sess-coalesce");
    assert!(!session.dotx_normalized_in_memory);
    assert_eq!(session.imported_doc.title, "source");
    assert_eq!(session.role_map, crate::models::DotxRoleMap::default());
    assert_eq!(
        serde_json::to_value(&session.profile).unwrap(),
        serde_json::to_value(preset_modern_report()).unwrap()
    );
    assert!(session.slot_meta.is_none());
    assert!(!session.anchor_mappings.is_empty());
    assert!(session
        .anchor_mappings
        .iter()
        .all(|mapping| !mapping.is_prefix_fixed));
    let json = serde_json::to_value(&session).unwrap();
    assert!(json.get("slotMeta").is_none());
    assert!(json.get("exemplarStylePool").is_none());
    assert!(studio_mgr
        .with_fields(&session.session_id, 0, |fields| fields.current(None))
        .unwrap_err()
        .contains("STUDIO_ZONE_REQUIRED"));
    let err = studio_mgr
        .render_draft_pdf(
            &render_mgr,
            RenderStudioDraftPdfRequest {
                expected_field_revision: 0,
                session_id: session.session_id.clone(),
                revision: 1,
                effective_profile: session.profile.clone(),
                role_map: None,
                heading_numbering_mode: None,
                doc: sample_doc("preview", ""),
                zone_selection: None,
                engine: None,
                timeout_ms: Some(3_000),
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("STUDIO_ZONE_REQUIRED"));
    assert_ne!(session.source_render_path, session.source_file_path);
    assert_eq!(
        sha256_hex(&fs::read(&session.source_render_path).unwrap()),
        src_hash_before,
        "the private DOCX copy retains the original bytes for render cache reuse"
    );
    assert_eq!(sha256_hex(&fs::read(&src_docx).unwrap()), src_hash_before);

    // Zero writes to templates_dir and zero .od files created.
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);
    assert!(studio_mgr.session_dir_of("sess-coalesce").is_some());

    // Zero-null DTO check on open response.
    assert_json_zero_nulls(
        &serde_json::to_value(&session).unwrap(),
        "StudioDraftSessionInfo",
    );

    // Fire revisions 1, 2, 3, 4 rapidly: rev 1 executes first, 2 & 3 coalesce in pending slot, 4 executes last.
    // Warm COM PID 91_001 must NEVER be killed during ordinary draft revisions.
    let base_style = session.profile.clone();
    let mut handles = Vec::new();
    for rev in 1..=4u64 {
        let sm = studio_mgr.clone();
        let rm = render_mgr.clone();
        let mut style = base_style.clone();
        style.typography.body.size_pt = 10.0 + (rev as f64) * 0.5;
        let sid = session.session_id.clone();
        handles.push(tokio::spawn(async move {
            sm.render_draft_pdf(
                &rm,
                RenderStudioDraftPdfRequest {
                    expected_field_revision: 0,
                    session_id: sid,
                    revision: rev,
                    effective_profile: style,
                    role_map: Some(crate::models::DotxRoleMap {
                        body: Some("Normal".to_string()),
                        ..Default::default()
                    }),
                    heading_numbering_mode: None,
                    doc: sample_doc("preview", ""),
                    zone_selection: Some(StudioZoneSelection::AutoCompat),
                    engine: None,
                    timeout_ms: Some(3_000),
                },
            )
            .await
            .unwrap()
        }));
        if rev == 1 {
            // Wait until revision 1 actually enters worker execution so revisions 2..4 coalesce in pending slot.
            for _ in 0..40 {
                if !stats.executed_requests.lock().unwrap().is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
    }

    let mut results = Vec::new();
    for h in handles {
        results.push(h.await.unwrap());
    }

    assert!(results[0].ok, "first revision renders");
    assert_eq!(results[0].pages, Some(3));
    assert!(!results[1].ok && results[1].superseded == Some(true));
    assert!(!results[2].ok && results[2].superseded == Some(true));
    assert!(results[3].ok, "latest revision 4 renders");
    assert_eq!(results[3].pages, Some(4));

    assert_eq!(
        stats.kill_count.load(Ordering::SeqCst),
        0,
        "Coalesce-Only must NEVER kill warm COM worker on ordinary draft edits"
    );
    assert_eq!(
        stats.spawn_count.load(Ordering::SeqCst),
        1,
        "warm COM worker must stay alive across edits"
    );
    assert_eq!(
        stats.executed_requests.lock().unwrap().len(),
        2,
        "only revision 1 and revision 4 should execute in worker"
    );

    // Stale revision (rev = 2 <= highest 4) must be rejected synchronously without invoking worker.
    let exec_count_before_stale = stats.executed_requests.lock().unwrap().len();
    let stale_res = studio_mgr
        .render_draft_pdf(
            &render_mgr,
            RenderStudioDraftPdfRequest {
                expected_field_revision: 0,
                session_id: session.session_id.clone(),
                revision: 2,
                effective_profile: base_style,
                role_map: None,
                heading_numbering_mode: None,
                doc: sample_doc("preview", ""),
                zone_selection: Some(StudioZoneSelection::AutoCompat),
                engine: None,
                timeout_ms: Some(3_000),
            },
        )
        .await
        .unwrap();
    assert!(!stale_res.ok);
    assert_eq!(stale_res.superseded, Some(true));
    assert_eq!(
        stats.executed_requests.lock().unwrap().len(),
        exec_count_before_stale
    );
    assert_json_zero_nulls(
        &serde_json::to_value(&stale_res).unwrap(),
        "RenderStudioDraftPdfResult(stale)",
    );

    // Zero writes to templates_dir even after rendering.
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);

    // Close cleans session temp dir cleanly.
    let sdir = studio_mgr.session_dir_of("sess-coalesce").unwrap();
    assert!(sdir.is_dir());
    assert!(studio_mgr
        .close_session(&render_mgr, "sess-coalesce")
        .unwrap());
    assert!(!sdir.exists());
    render_mgr.stop_sync();
}

#[tokio::test]
async fn replacing_docx_at_the_same_path_does_not_change_session_coordinates_or_extraction() {
    let tmp = TempTestDir::new("onedoc_studio_snapshot");
    let app_data_dir = tmp.path().join("app-data");
    let user_path = tmp.path().join("reference.docx");
    let make_source = |heading: &str| {
        studio_session_compile::normalize_dotx_content_types_in_memory(&build_sample_dotx_bytes(
            heading, "Body",
        ))
        .unwrap()
        .0
    };
    let initial = make_source("Original");
    fs::write(&user_path, &initial).unwrap();
    let (spawner, _) = ScriptedSpawner::new(Vec::new());
    let render_mgr = RenderServiceManager::with_deps(
        None,
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    let manager = TemplateStudioSessionManager::default();
    let request = OpenStudioDraftSessionRequest {
        source_file_path: user_path.to_string_lossy().into_owned(),
        session_id: Some("same-source".to_string()),
        base_profile: preset_modern_report(),
        role_map: None,
        zone_selection: None,
    };
    let session = manager
        .open_session(&app_data_dir, &render_mgr, request.clone())
        .await
        .unwrap();
    let snapshot = std::path::Path::new(&session.source_render_path);
    let report = crate::template_pkg::inspect_docx_body_structure_file(snapshot).unwrap();
    assert_eq!(report.children[0].preview_text, "Original");

    // The replacement has the same number of rows, so an index-only check would pass.
    let replacement = make_source("Different");
    fs::write(&user_path, &replacement).unwrap();
    let changed = crate::template_pkg::inspect_docx_body_structure_file(&user_path).unwrap();
    assert_eq!(changed.children.len(), report.children.len());
    assert_eq!(changed.children[0].preview_text, "Different");
    assert!(manager
        .open_session(&app_data_dir, &render_mgr, request)
        .await
        .is_err());
    assert_eq!(fs::read(snapshot).unwrap(), initial);
    let selection = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: report.children.len(),
        excluded_ranges: vec![],
    };
    let (shell, retained) = manager
        .with_fields(&session.session_id, 0, |fields| {
            Ok((fields.current(Some(&selection))?, (*fields.bytes).clone()))
        })
        .unwrap();
    assert_eq!(retained, initial);
    assert!(shell.prefix_xml.contains("Original"));
    assert!(!shell.prefix_xml.contains("Different"));
    assert!(manager
        .close_session(&render_mgr, &session.session_id)
        .unwrap());
    assert!(!snapshot.exists());
    assert_eq!(fs::read(user_path).unwrap(), replacement);
}

#[tokio::test]
async fn test_studio_dotx_content_types_normalized_without_mutating_source_and_stop_sync_cleanup() {
    let tmp = TempTestDir::new("onedoc_studio_dotx_norm");
    let app_data_dir = tmp.path().join("app-data");
    let templates_dir = app_data_dir.join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    // Seed an orphan dir to prove startup orphan cleanup runs on open_session.
    let orphan_dir = TemplateStudioSessionManager::sessions_root(&app_data_dir).join("orphan-old");
    fs::create_dir_all(&orphan_dir).unwrap();
    fs::write(orphan_dir.join("stale.txt"), b"leftover").unwrap();

    let src_dotx = tmp.path().join("corp-master.dotx");
    let raw_dotx = build_sample_dotx_bytes("公司发文版头", "第一章 立项背景");
    let orig_sha = sha256_hex(&raw_dotx);
    fs::write(&src_dotx, &raw_dotx).unwrap();

    let (spawner, _stats) = ScriptedSpawner::new(vec![Behavior::Success {
        delay_ms: 5,
        pages: 2,
        office_pids: vec![92_001],
    }]);
    let render_mgr = RenderServiceManager::with_deps(
        Some((app_data_dir.join("render-cache"), 4 * 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let studio_mgr = TemplateStudioSessionManager::default();
    let session = studio_mgr
        .open_session(
            &app_data_dir,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                source_file_path: src_dotx.to_string_lossy().to_string(),
                session_id: Some("sess-dotx".to_string()),
                base_profile: preset_modern_report(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .expect("open .dotx studio session succeeds");

    assert!(
        !orphan_dir.exists(),
        "orphan session dir must be pruned at startup"
    );
    assert_eq!(session.source_kind, "dotx");
    assert!(session.dotx_normalized_in_memory);
    assert_eq!(
        sha256_hex(&fs::read(&src_dotx).unwrap()),
        orig_sha,
        "user source .dotx file MUST NOT be mutated"
    );
    assert_ne!(
        session.source_render_path,
        src_dotx.to_string_lossy().to_string()
    );

    // Normalized copy in temp session dir must declare document.main+xml instead of template.main+xml.
    let norm_bytes = fs::read(&session.source_render_path).unwrap();
    let mut arc = ZipArchive::new(Cursor::new(norm_bytes)).unwrap();
    let mut ct_s = String::new();
    arc.by_name("[Content_Types].xml")
        .unwrap()
        .read_to_string(&mut ct_s)
        .unwrap();
    assert!(ct_s.contains("wordprocessingml.document.main+xml"));
    assert!(!ct_s.contains("wordprocessingml.template.main+xml"));

    let preview = studio_mgr
        .render_draft_pdf(
            &render_mgr,
            RenderStudioDraftPdfRequest {
                expected_field_revision: 0,
                session_id: session.session_id.clone(),
                revision: 1,
                effective_profile: preset_modern_report(),
                role_map: None,
                heading_numbering_mode: None,
                doc: sample_doc("preview", ""),
                zone_selection: Some(StudioZoneSelection::StyleOnly),
                engine: None,
                timeout_ms: Some(3_000),
            },
        )
        .await
        .unwrap();
    assert!(preview.ok);
    assert_json_zero_nulls(
        &serde_json::to_value(&preview).unwrap(),
        "RenderStudioDraftPdfResult(whole)",
    );

    let sdir = studio_mgr.session_dir_of("sess-dotx").unwrap();
    assert!(sdir.is_dir());
    studio_mgr.stop_sync();
    assert!(
        !sdir.exists(),
        "stop_sync must clean all studio session dirs"
    );
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);
    render_mgr.stop_sync();
}

#[tokio::test]
async fn test_studio_ole2_doc_without_engine_surfaces_explicit_save_as_docx_prompt() {
    let tmp = TempTestDir::new("onedoc_studio_ole2_no_engine");
    let app_data_dir = tmp.path().join("app-data");
    fs::create_dir_all(&app_data_dir).unwrap();

    let ole_doc = tmp.path().join("legacy.doc");
    // OLE2 magic header D0 CF 11 E0 A1 B1 1A E1
    let mut ole_bytes = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    ole_bytes.resize(512, 0);
    fs::write(&ole_doc, ole_bytes).unwrap();

    let (spawner, _stats) = ScriptedSpawner::new(vec![]);
    let render_mgr = RenderServiceManager::with_deps(
        Some((app_data_dir.join("render-cache"), 4 * 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        Arc::new(FakeProber { engines: vec![] }),
        None,
        RenderServiceConfig::default(),
    );

    let studio_mgr = TemplateStudioSessionManager::default();
    let err = studio_mgr
        .open_session(
            &app_data_dir,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                source_file_path: ole_doc.to_string_lossy().to_string(),
                session_id: Some("sess-ole2".to_string()),
                base_profile: preset_modern_report(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .expect_err("OLE2 .doc without engine must prompt user explicitly");
    assert!(
        err.contains(".docx") && (err.contains(".doc") || err == NO_CONVERSION_ENGINE_MESSAGE),
        "unexpected OLE2 error: {err}"
    );
}

#[test]
fn test_studio_compare_dto_zero_null_serialization() {
    let diag = StudioConversionDiagnostic {
        code: "MERGED_TABLE_CELLS".to_string(),
        severity: "warning".to_string(),
        category: "table_merge".to_string(),
        message: "合并单元格已规范展开".to_string(),
        block_id: Some("t1".to_string()),
        source_bookmark: None,
        detail: None,
    };
    let anchor = StudioAnchorMapping {
        source_anchor_id: "odp0".to_string(),
        draft_block_id: "s1".to_string(),
        block_type: "heading".to_string(),
        label: None,
        source_top_level_index: 0,
        is_prefix_fixed: true,
    };
    let zone = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 5,
        excluded_ranges: vec![],
    };
    assert_json_zero_nulls(&serde_json::to_value(&diag).unwrap(), "diag");
    assert_json_zero_nulls(&serde_json::to_value(&anchor).unwrap(), "anchor");
    assert_json_zero_nulls(&serde_json::to_value(&zone).unwrap(), "zone");
}

#[test]
fn studio_session_rejects_missing_body_and_partial_render_requests() {
    let mut request = serde_json::json!({
        "sessionId": "preview",
        "expectedFieldRevision":0,
        "revision": 1,
        "effectiveProfile": preset_modern_report(),
        "zoneSelection": {"mode": "styleOnly"}
    });
    let parse = |raw: &Value| serde_json::from_value::<RenderStudioDraftPdfRequest>(raw.clone());
    assert!(parse(&request).unwrap_err().to_string().contains("doc"));
    request["doc"] = Value::Null;
    assert!(parse(&request).is_err());
    request["doc"] = serde_json::to_value(sample_doc("preview", "")).unwrap();
    assert!(parse(&request).is_ok());
    request["previewScope"] = serde_json::json!({
        "startBlockIndex": 0,
        "endBlockIndexExclusive": 1,
        "label": "crop"
    });
    assert!(parse(&request)
        .unwrap_err()
        .to_string()
        .contains("previewScope"));
}

#[tokio::test]
async fn test_studio_dynamic_zone_selection_keeps_fixed_zones_and_discards_exemplar_toc() {
    let tmp = TempTestDir::new("onedoc_studio_dynamic_zoning");
    let app_data_dir = tmp.path().join("app-data");
    fs::create_dir_all(&app_data_dir).unwrap();

    let src_docx = tmp.path().join("zoned_src.docx");
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:sdt><w:sdtContent><w:p><w:r><w:t>SDT Header</w:t></w:r></w:p></w:sdtContent></w:sdt>
    <w:p><w:r><w:t>Cover Text</w:t></w:r></w:p>
    <w:p><w:fldSimple w:instr=" TOC \o '1-3' "/></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter One</w:t></w:r></w:p>
    <w:p><w:r><w:t>Suffix Note</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let docx_bytes = {
        let ct = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
        let root_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
        let doc_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
        let styles = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style></w:styles>"#;
        let mut cur = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cur);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, bytes) in [
                ("[Content_Types].xml", ct.as_slice()),
                ("_rels/.rels", root_rels.as_slice()),
                ("word/_rels/document.xml.rels", doc_rels.as_slice()),
                ("word/styles.xml", styles.as_slice()),
                ("word/document.xml", doc_xml.as_bytes()),
            ] {
                zip.start_file(name, opts).unwrap();
                zip.write_all(bytes).unwrap();
            }
            zip.finish().unwrap();
        }
        cur.into_inner()
    };
    fs::write(&src_docx, &docx_bytes).unwrap();

    let (render_mgr, worker_inputs) = inspecting_renderer(app_data_dir.join("render-cache"));
    let zone = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 4,
        excluded_ranges: vec![],
    };
    let studio_mgr = TemplateStudioSessionManager::default();
    let session = studio_mgr
        .open_session(
            &app_data_dir,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                source_file_path: src_docx.to_string_lossy().to_string(),
                session_id: Some("sess-zoning".to_string()),
                zone_selection: Some(zone.clone()),
                base_profile: preset_modern_report(),
                role_map: Some(crate::models::DotxRoleMap {
                    body: Some("ManualBody".into()),
                    ..Default::default()
                }),
            },
        )
        .await
        .unwrap();

    assert_eq!(session.role_map.body.as_deref(), Some("ManualBody"));
    assert!(session.slot_meta.is_some());
    // prefix_xml has child 0 (sdt) and child 1 (p) -> ExternalParagraphs odp index starts at 1 (only <w:p>), NOT 2!
    let ch1 = session
        .anchor_mappings
        .iter()
        .find(|m| m.label.as_deref() == Some("Chapter One"))
        .unwrap();
    assert!(!ch1.is_prefix_fixed);

    studio_mgr
        .with_fields(&session.session_id, 0, |fields| {
            let mut shell = fields.current(Some(&zone))?;
            shell.prefix_xml = shell
                .prefix_xml
                .replace("Cover Text", "Cover Text {{client}}");
            studio_mgr.publish_fields(fields, Some(zone.clone()), Some(shell), true)
        })
        .unwrap();

    let mut specimen = sample_doc("specimen", "ROLE_BODY");
    specimen.blocks.insert(
        0,
        DocBlock::Heading {
            id: "h1".into(),
            level: 1,
            text: "ROLE_HEADING".into(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        },
    );
    for (i, mut doc) in [sample_doc("preview", ""), specimen]
        .into_iter()
        .enumerate()
    {
        doc.fields = Some([("client".into(), "Filed Client".into())].into());
        let mut effective_profile = preset_modern_report();
        effective_profile.typography.body.size_pt = 19.5;
        let res = studio_mgr
            .render_draft_pdf(
                &render_mgr,
                RenderStudioDraftPdfRequest {
                    expected_field_revision: 1,
                    session_id: session.session_id.clone(),
                    revision: i as u64 + 1,
                    effective_profile,
                    role_map: Some(crate::models::DotxRoleMap::default()),
                    heading_numbering_mode: None,
                    doc,
                    zone_selection: Some(zone.clone()),
                    engine: Some("word".into()),
                    timeout_ms: Some(3_000),
                },
            )
            .await
            .unwrap();
        assert!(res.ok);
        assert_eq!(res.field_revision, 1);
        let meta = res.slot_meta.as_ref().unwrap();
        assert!(meta.has_prefix);
        assert!(meta.has_suffix);
        assert_json_zero_nulls(&serde_json::to_value(&res).unwrap(), "RenderResult(zoned)");
    }

    let rendered = worker_inputs();
    assert_eq!(rendered.len(), 2);
    for xml in &rendered {
        assert!(xml.contains("SDT Header"));
        assert!(xml.contains("DOCPROPERTY client"), "{xml}");
        assert!(xml.contains("Filed Client"));
        assert!(!xml.contains("Chapter One"));
        assert!(!xml.contains(" TOC "));
        assert!(xml.contains(r#"<w:pgSz w:w="11906" w:h="16838"/>"#));
    }
    let compact = &rendered[0];
    let slot = &compact[compact.find("Cover Text").unwrap()..compact.find("Suffix Note").unwrap()];
    assert_eq!(slot.matches("</w:p>").count(), 2, "{slot}");
    let blank = slot.split("</w:p>").nth(1).unwrap();
    assert!(
        blank
            .split("</w:pPr>")
            .next()
            .unwrap()
            .contains(r#"<w:sz w:val="39"/>"#),
        "the empty paragraph mark uses the edited body size"
    );
    assert!(!slot.contains("ROLE_"));
    assert!(!slot.contains("w:br"));
    let specimen = &rendered[1];
    let body = specimen
        .split("</w:p>")
        .find(|p| p.contains("ROLE_BODY"))
        .unwrap();
    assert!(body
        .split("</w:pPr>")
        .nth(1)
        .unwrap()
        .contains(r#"<w:sz w:val="39"/>"#));
    let mut offset = 0;
    for marker in ["Cover Text", "ROLE_HEADING", "ROLE_BODY", "Suffix Note"] {
        offset += specimen[offset..]
            .find(marker)
            .expect("ordered whole-document content")
            + marker.len();
    }

    studio_mgr.stop_sync();
    render_mgr.stop_sync();
}
