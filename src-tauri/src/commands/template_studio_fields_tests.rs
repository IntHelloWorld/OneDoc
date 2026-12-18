use super::*;
use crate::commands::template_studio::save_studio_template_with_override_inner;
use crate::commands::template_studio_export::audit_dotx_template_leak_with_override_inner;
use crate::models::{
    DocBlock, DocDocument, FixedZoneAltBranch, FixedZoneFieldRewriteOp,
    OpenStudioDraftSessionRequest, StudioTemplateSaveRequest, TemplateLeakAuditRequest, TextRun,
};
use crate::render_service::RenderServiceManager;
use crate::style_store::presets::preset_gov_gbt9704;
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Write};
use std::path::PathBuf;
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "onedoc_fields_cmd_{tag}_{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

fn build_source_word_with_alt_and_blank() -> Vec<u8> {
    let ct = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;
    let pkg_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;
    let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let header = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml">"#,
        r#"<mc:AlternateContent>"#,
        r#"<mc:Choice Requires="wps"><wps:txbx><w:txbxContent><w:p><w:r><w:t>文件号：____</w:t></w:r></w:p></w:txbxContent></wps:txbx></mc:Choice>"#,
        r#"<mc:Fallback><v:textbox><w:txbxContent><w:p><w:r><w:t>文件号：____</w:t></w:r></w:p></w:txbxContent></v:textbox></mc:Fallback>"#,
        r#"</mc:AlternateContent>"#,
        r#"</w:hdr>"#
    );
    let doc = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        r#"<w:body>"#,
        r#"<w:p><w:r><w:t>甲方：____ 乙方：____</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>"#,
        r#"</w:body></w:document>"#
    );
    build_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", pkg_rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
    ])
}

#[test]
fn session_rewrites_isolate_templates_dir_until_save_and_propagate_to_audit_and_save() {
    let dir = TempDirGuard::new("session_flow");
    let templates_dir = dir.path().join("templates");
    let app_data = dir.path().join("app_data");
    fs::create_dir_all(&templates_dir).unwrap();
    fs::create_dir_all(&app_data).unwrap();

    let src_docx = dir.path().join("source.docx");
    fs::write(&src_docx, build_source_word_with_alt_and_blank()).unwrap();

    let rt = tokio::runtime::Runtime::new().unwrap();
    let render_mgr = RenderServiceManager::default();
    let studio_mgr = TemplateStudioSessionManager::default();
    let session_info = rt
        .block_on(studio_mgr.open_session(
            &app_data,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                session_id: Some("sess-fields-1".to_string()),
                source_file_path: src_docx.to_string_lossy().to_string(),
                zone_selection: Some(StudioZoneSelection::AutoCompat),
                base_profile: preset_gov_gbt9704(),
                role_map: None,
            },
        ))
        .unwrap();

    let view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        Some(&studio_mgr),
        FixedZoneTextViewRequest {
            session_id: Some(session_info.session_id.clone()),
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(view.can_edit);
    assert_eq!(view.target_kind, "studio_session");
    assert!(serde_json::to_value(&view)
        .unwrap()
        .get("candidates")
        .is_none());
    let prefix = view.paragraphs.iter().find(|p| p.part == "prefix").unwrap();
    let header = view
        .paragraphs
        .iter()
        .find(|p| p.part == "word/header1.xml" && p.alt_branch == Some(FixedZoneAltBranch::Choice))
        .unwrap();
    let mark_party = FixedZoneFieldRewriteOp {
        part: prefix.part.clone(),
        para_index: prefix.para_index,
        char_start: 11,
        char_end: 15,
        occurrence_index: 1,
        expected_selected_text: "____".to_string(),
        field_key: "party_b".to_string(),
    };
    let mark_header = FixedZoneFieldRewriteOp {
        part: header.part.clone(),
        para_index: header.para_index,
        char_start: 4,
        char_end: 8,
        occurrence_index: 0,
        expected_selected_text: "____".to_string(),
        field_key: "doc_no".to_string(),
    };
    let apply = |ops, replay, zone_selection| {
        apply_fixed_zone_field_rewrites_inner(
            &templates_dir,
            Some(&studio_mgr),
            ApplyFixedZoneFieldRewritesRequest {
                session_id: Some(session_info.session_id.clone()),
                zone_selection,
                ops,
                replay,
                ..Default::default()
            },
        )
    };
    let zone = Some(StudioZoneSelection::AutoCompat);
    let report = apply(
        vec![mark_party.clone(), mark_header.clone()],
        None,
        zone.clone(),
    )
    .unwrap();
    assert_eq!(report.target_kind, "studio_session");
    assert!(report.fields.iter().any(|f| f.key == "party_b"));
    assert!(report
        .fields
        .iter()
        .any(|f| f.key == "doc_no" && f.has_fallback_coverage == Some(true)));
    // Zero templates_dir mutation before Save!
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);

    // Undo all, redo in two batches, then prove failed replay leaves the prior state intact.
    let cleared = apply(vec![], Some(vec![]), zone.clone()).unwrap();
    assert_eq!(cleared.view, view);
    // Source changes on disk must never enter the open session or its audit.
    let original = fs::read(&src_docx).unwrap();
    fs::write(&src_docx, b"changed after session opened").unwrap();
    let (restored, bytes) =
        extract_session_override(&studio_mgr, Some(&session_info.session_id), zone.as_ref())
            .unwrap()
            .unwrap();
    assert_eq!(bytes, original);
    assert_eq!(
        Some(template_pkg::compute_shell_hash(&restored)),
        view.shell_hash
    );
    let empty = apply(vec![], Some(vec![]), None).unwrap();
    assert!(empty.view.paragraphs.is_empty());
    let replayed = apply(
        vec![],
        Some(vec![vec![mark_party.clone()], vec![mark_header.clone()]]),
        zone.clone(),
    )
    .unwrap();
    assert_eq!(replayed.view, report.view);
    // The header rewrite updates both the Choice and Fallback branches.
    assert_eq!(replayed.rewritten_count, 3);
    assert!(apply(
        vec![],
        Some(vec![vec![mark_party.clone()], vec![mark_party.clone()]]),
        zone.clone()
    )
    .is_err());
    assert!(apply(vec![mark_party], Some(vec![]), zone.clone()).is_err());
    assert!(apply(vec![], Some(vec![vec![mark_header]]), None)
        .unwrap_err()
        .contains("STUDIO_ZONE_REQUIRED"));
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);

    // Override flows into leak audit + save_studio_template
    let (ov_shell, bytes) =
        extract_session_override(&studio_mgr, Some(&session_info.session_id), zone.as_ref())
            .unwrap()
            .unwrap();
    let revision = template_pkg::compute_template_revision(&original);

    let audit_report = audit_dotx_template_leak_with_override_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            session_id: Some(session_info.session_id.clone()),
            template_id: None,
            source_od_path: None,
            expected_shell_hash: None,
            expected_revision: None,
            draft_skeleton: None,
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            ..Default::default()
        },
        Some((ov_shell.clone(), bytes)),
    )
    .unwrap();
    assert_eq!(audit_report.template_revision, Some(revision));
    assert_eq!(
        audit_report.shell_hash.as_deref(),
        Some(report.shell_hash.as_str())
    );

    let saved = save_studio_template_with_override_inner(
        &templates_dir,
        StudioTemplateSaveRequest {
            template_id: None,
            expected_revision: None,
            name: "会话补标保存模板".to_string(),
            description: None,
            category: "custom".to_string(),
            base_profile: None,
            effective_profile: preset_gov_gbt9704(),
            role_map: None,
            heading_numbering_mode: None,
            skeleton: None,
            clear_skeleton: None,
            snippets: None,
            clear_snippets: None,
            shared_style_conflict_strategy: None,
            apply_to_library: true,
            upgrade_current_document: false,
            active_od_path: None,
            source_native_template_id: None,
            source_native_shell_hash: None,
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            session_id: Some(session_info.session_id.clone()),
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            next_doc_overrides: None,
        },
        Some(ov_shell),
    )
    .unwrap();

    assert!(saved
        .entry
        .fields
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .any(|f| f.key == "party_b"));
    assert!(saved
        .entry
        .fields
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .any(|f| f.key == "doc_no"));
    let persisted_view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        None,
        FixedZoneTextViewRequest {
            template_id: Some(saved.entry.id.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        persisted_view.paragraphs[0].text,
        "甲方：____ 乙方：{{party_b}}"
    );
}

#[test]
fn library_cas_locking_builtin_guard_u3_od_readonly_and_zero_null_wire() {
    let dir = TempDirGuard::new("lib_cas_u3");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();
    let src_docx = dir.path().join("src.docx");
    fs::write(&src_docx, build_source_word_with_alt_and_blank()).unwrap();

    let saved = save_studio_template_with_override_inner(
        &templates_dir,
        StudioTemplateSaveRequest {
            template_id: None,
            expected_revision: None,
            name: "库编辑母版".to_string(),
            description: None,
            category: "custom".to_string(),
            base_profile: None,
            effective_profile: preset_gov_gbt9704(),
            role_map: None,
            heading_numbering_mode: None,
            skeleton: None,
            clear_skeleton: None,
            snippets: None,
            clear_snippets: None,
            shared_style_conflict_strategy: None,
            apply_to_library: true,
            upgrade_current_document: false,
            active_od_path: None,
            source_native_template_id: None,
            source_native_shell_hash: None,
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            session_id: None,
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            next_doc_overrides: None,
        },
        None,
    )
    .unwrap();

    let view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        None,
        FixedZoneTextViewRequest {
            template_id: Some(saved.entry.id.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    let prefix = view.paragraphs.iter().find(|p| p.part == "prefix").unwrap();
    let op = FixedZoneFieldRewriteOp {
        part: prefix.part.clone(),
        para_index: prefix.para_index,
        char_start: 3,
        char_end: 7,
        occurrence_index: 0,
        expected_selected_text: "____".to_string(),
        field_key: "party_a".to_string(),
    };
    let invalid = apply_fixed_zone_field_rewrites_inner(
        &templates_dir,
        None,
        ApplyFixedZoneFieldRewritesRequest {
            template_id: Some(saved.entry.id.clone()),
            expected_revision: saved.entry.template_revision.clone(),
            replay: Some(vec![vec![op.clone()]]),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(invalid.contains("INVALID_STUDIO_REPLAY"));

    // Stale CAS revision fails fast
    let cas_err = apply_fixed_zone_field_rewrites_inner(
        &templates_dir,
        None,
        ApplyFixedZoneFieldRewritesRequest {
            template_id: Some(saved.entry.id.clone()),
            expected_revision: Some("rev-stale-mismatch".to_string()),
            ops: vec![op.clone()],
            ..Default::default()
        },
    )
    .expect_err("stale CAS rejected");
    assert!(cas_err.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));

    // Correct CAS succeeds & returns new revision
    let updated = apply_fixed_zone_field_rewrites_inner(
        &templates_dir,
        None,
        ApplyFixedZoneFieldRewritesRequest {
            template_id: Some(saved.entry.id.clone()),
            expected_revision: saved.entry.template_revision.clone(),
            ops: vec![op.clone()],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(updated.target_kind, "library_template");
    assert_ne!(
        updated.template_revision.as_deref(),
        saved.entry.template_revision.as_deref()
    );

    // Builtin template rejects mutation
    let builtin_err = apply_fixed_zone_field_rewrites_inner(
        &templates_dir,
        None,
        ApplyFixedZoneFieldRewritesRequest {
            template_id: Some("gov-gbt9704".to_string()),
            expected_revision: Some("rev".to_string()),
            ops: vec![op.clone()],
            ..Default::default()
        },
    )
    .expect_err("builtin readonly");
    assert!(builtin_err.contains("[BUILTIN_READONLY]"));

    // U3 Option A: .od with unowned embedded snapshot is read-only & refuses fork shell
    let unowned_od = dir.path().join("unowned.od");
    let dotx_bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
        .unwrap()
        .unwrap();
    let doc = DocDocument {
        id: "doc-u3".to_string(),
        title: "无主文档".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "b1".to_string(),
            runs: vec![TextRun::plain("正文")],
            indent: None,
            align: None,
        }],
        style_profile_id: "unowned-remote-tpl".to_string(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
    };
    let mut prof = saved.entry.profile.clone();
    prof.id = "unowned-remote-tpl".to_string();
    od_format::write_od_file_with_template(
        &unowned_od,
        &doc,
        &prof,
        &BTreeMap::new(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&dotx_bytes),
    )
    .unwrap();

    let od_view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        None,
        FixedZoneTextViewRequest {
            template_id: Some("unowned-remote-tpl".to_string()),
            source_od_path: Some(unowned_od.to_string_lossy().to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(od_view.target_kind, "od_readonly");
    assert!(!od_view.can_edit);
    assert!(od_view
        .read_only_reason
        .as_deref()
        .unwrap_or("")
        .contains("在 Word 中微调固定区"));

    let u3_err = apply_fixed_zone_field_rewrites_inner(
        &templates_dir,
        None,
        ApplyFixedZoneFieldRewritesRequest {
            template_id: Some("unowned-remote-tpl".to_string()),
            expected_revision: updated.template_revision.clone(),
            ops: vec![op],
            ..Default::default()
        },
    )
    .expect_err("must refuse unowned fork");
    assert!(u3_err.contains("[UNOWNED_OD_READONLY]"));

    // Zero-null DTO serialization check
    let zero_null_cases = [
        serde_json::to_string(&FixedZoneTextView::default()).unwrap(),
        serde_json::to_string(&FixedZoneTextViewRequest::default()).unwrap(),
        serde_json::to_string(&ApplyFixedZoneFieldRewritesRequest::default()).unwrap(),
        serde_json::to_string(&updated).unwrap(),
    ];
    for raw_json in zero_null_cases {
        assert!(
            !raw_json.contains("null"),
            "found null in DTO JSON: {raw_json}"
        );
    }
}
