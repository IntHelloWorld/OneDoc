use super::*;
use crate::commands::template_studio::save_studio_template_inner;
use crate::commands::template_studio_export::export_odtpl_template_inner;
use crate::models::{BodyChildRange, StudioTemplateSaveRequest, StudioZoneSelection};
use crate::style_store::BUILTIN_STYLE_IDS;
use crate::test_support::TempTestDir;
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn read_all_zip_entries_text(zip_bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut arc = ZipArchive::new(Cursor::new(zip_bytes)).expect("valid zip bytes");
    let mut out = BTreeMap::new();
    for i in 0..arc.len() {
        let mut file = arc.by_index(i).unwrap();
        let name = file.name().to_string();
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).unwrap();
        out.insert(name, buf);
    }
    out
}

#[test]
fn route_a_save_and_export_strip_all_body_prose_excluded_clips_media_and_source_backups() {
    let tmp = TempTestDir::new("e11_route_a_unzip_audit");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let png: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72,
        0xB6, 0x0D, 0x24, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    let doc_xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>"#,
        r#"<w:p><w:r><w:t>COVER_PLACEHOLDER {{doc_title}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>EXCLUDED_SECRET_CLIP_DO_NOT_LEAK</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdExclImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>SOURCE_BODY_PROSE_SECRET</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdBodyImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>SUFFIX_KEEP {{sign_org}}</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#
    );
    let ct = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdExclImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/excluded_img.png"/><Relationship Id="rIdBodyImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body_img.png"/></Relationships>"#;
    let styles = r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;

    let src_bytes = {
        let mut cur = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cur);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (k, v) in [
                ("[Content_Types].xml", ct.as_bytes()),
                ("_rels/.rels", rels.as_bytes()),
                ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
                ("word/styles.xml", styles.as_bytes()),
                ("word/document.xml", doc_xml.as_bytes()),
                ("word/media/excluded_img.png", png),
                ("word/media/body_img.png", png),
            ] {
                zip.start_file(k, opts).unwrap();
                zip.write_all(v).unwrap();
            }
            zip.finish().unwrap();
        }
        cur.into_inner()
    };
    let src_path = tmp.path().join("dirty_src.docx");
    fs::write(&src_path, &src_bytes).unwrap();

    let zone = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 3,
        excluded_ranges: vec![BodyChildRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        }],
    };
    let profile = builtin_style_profile("modern-report").unwrap();

    let budget = estimate_studio_net_budget_inner(
        &templates_dir,
        None,
        OdtplNetBudgetRequest {
            source_file_path: Some(src_path.to_string_lossy().to_string()),
            zone_selection: Some(zone.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(budget.status, "ok");
    assert_eq!(budget.media_count, 0);
    let budget_json = serde_json::to_string(&budget).unwrap();
    assert!(!budget_json.contains(":null"));

    let save_res = save_studio_template_inner(
        &templates_dir,
        StudioTemplateSaveRequest {
            direct_authoring: None,
            direct_changes: None,
            template_id: None,
            expected_revision: None,
            name: "净修剪母版".to_string(),
            description: None,
            category: "custom".to_string(),
            base_profile: None,
            effective_profile: profile,
            role_map: None,
            heading_numbering_mode: None,
            skeleton: None,
            clear_skeleton: Some(true),
            snippets: None,
            clear_snippets: Some(true),
            shared_style_conflict_strategy: None,
            apply_to_library: true,
            expected_disk_revision: None,
            upgrade_current_document: false,
            active_od_path: None,
            source_native_template_id: None,
            source_native_shell_hash: None,
            source_file_path: Some(src_path.to_string_lossy().to_string()),
            session_id: None,
            expected_field_revision: None,
            zone_selection: Some(zone),
            next_doc_overrides: None,
        },
    )
    .unwrap();

    let saved_bytes = template_pkg::load_dotx_bytes(&templates_dir, &save_res.entry.id)
        .unwrap()
        .unwrap();
    let exported_path = tmp.path().join("exported.odtpl");
    export_odtpl_template_inner(
        &templates_dir,
        &save_res.entry.id,
        exported_path.to_str().unwrap(),
        save_res.entry.template_revision.as_deref(),
        None,
        Some(true),
        None,
    )
    .unwrap();
    let exported_bytes = fs::read(&exported_path).unwrap();

    for (label, zip_bytes) in [("saved", saved_bytes), ("exported", exported_bytes)] {
        let entries = read_all_zip_entries_text(&zip_bytes);
        assert!(
            !entries.keys().any(|k| k.ends_with(".docx")),
            "{label} must never embed any raw source .docx"
        );
        assert!(
            !entries.keys().any(|k| k.starts_with("word/media/")),
            "{label} must physically strip excluded/body media"
        );
        let doc_text = String::from_utf8_lossy(entries.get("word/document.xml").unwrap());
        assert!(doc_text.contains("COVER_PLACEHOLDER"));
        assert!(doc_text.contains("SUFFIX_KEEP"));
        for (part, bytes) in &entries {
            let text = String::from_utf8_lossy(bytes);
            assert!(
                !text.contains("SOURCE_BODY_PROSE_SECRET"),
                "{label}:{part} leaked source body prose!"
            );
            assert!(
                !text.contains("EXCLUDED_SECRET_CLIP_DO_NOT_LEAK"),
                "{label}:{part} leaked excluded clip!"
            );
        }
    }
}

#[test]
fn builtin_exemplars_are_deterministic_pii_free_cached_and_strip_body_on_save_as() {
    let tmp = TempTestDir::new("e11_builtin_exemplars");
    let app_data_dir = tmp.path().join("app-data");
    let templates_dir = app_data_dir.join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    for &preset_id in BUILTIN_STYLE_IDS {
        let count_before = fs::read_dir(&templates_dir).unwrap().count();
        let info1 = prepare_builtin_exemplar_docx_inner(&app_data_dir, preset_id).unwrap();
        let bytes1 = fs::read(&info1.exemplar_path).unwrap();
        let info2 = prepare_builtin_exemplar_docx_inner(&app_data_dir, preset_id).unwrap();
        let bytes2 = fs::read(&info2.exemplar_path).unwrap();
        assert_eq!(bytes1, bytes2, "{preset_id} exemplar must be deterministic");
        assert!(info1.exemplar_path.contains("builtin-exemplars"));
        assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), count_before);

        let entries = read_all_zip_entries_text(&bytes1);
        let doc_text = String::from_utf8_lossy(entries.get("word/document.xml").unwrap());
        assert!(doc_text.contains("{{doc_title}}"));
        assert!(doc_text.contains("{{org_name}}"));
        assert!(doc_text.contains("{{doc_date}}"));
        assert!(doc_text.contains("<w:sectPr"));
        assert!(doc_text.contains("<w:tbl>"));
        if preset_id == "gov-gbt9704" {
            assert!(!doc_text.contains("TOC \\o"));
        } else {
            assert!(doc_text.contains("TOC \\o"));
        }
        assert!(
            !doc_text.contains('@'),
            "{preset_id} must not contain email PII"
        );

        let report =
            template_pkg::inspect_docx_body_structure_bytes(&bytes1).expect("valid exemplar docx");
        // The authored fixture has a five-child cover ending with a section break.
        assert!(serde_json::to_value(&report)
            .unwrap()
            .get("recommendedRange")
            .is_none());
        let save_res = save_studio_template_inner(
            &templates_dir,
            StudioTemplateSaveRequest {
                direct_authoring: None,
                direct_changes: None,
                template_id: None,
                expected_revision: None,
                name: format!("{preset_id} 自定义"),
                description: None,
                category: "custom".to_string(),
                base_profile: None,
                effective_profile: builtin_style_profile(preset_id).unwrap(),
                role_map: None,
                heading_numbering_mode: None,
                skeleton: None,
                clear_skeleton: Some(true),
                snippets: None,
                clear_snippets: Some(true),
                shared_style_conflict_strategy: None,
                apply_to_library: true,
                expected_disk_revision: None,
                upgrade_current_document: false,
                active_od_path: None,
                source_native_template_id: None,
                source_native_shell_hash: None,
                source_file_path: Some(info1.exemplar_path.clone()),
                session_id: None,
                expected_field_revision: None,
                zone_selection: Some(StudioZoneSelection::UserTopLevelRange {
                    start_child_idx: 5,
                    end_child_idx_exclusive: report.total_top_level_children,
                    excluded_ranges: vec![],
                }),
                next_doc_overrides: None,
            },
        )
        .unwrap();

        let saved_dotx = template_pkg::load_dotx_bytes(&templates_dir, &save_res.entry.id)
            .unwrap()
            .unwrap();
        let saved_entries = read_all_zip_entries_text(&saved_dotx);
        let saved_doc = String::from_utf8_lossy(saved_entries.get("word/document.xml").unwrap());
        assert!(saved_doc.contains("{{doc_title}}"));
        assert!(
            !saved_doc.contains("<w:tbl>"),
            "{preset_id} save-as must strip sample body table"
        );
    }

    assert!(prepare_builtin_exemplar_docx_inner(&app_data_dir, "non-existent").is_err());
}

#[test]
fn audit_dotx_template_leak_net_package_supports_all_four_builtin_presets() {
    let tmp = TempTestDir::new("e11_audit_all_four_builtins");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    for &preset_id in BUILTIN_STYLE_IDS {
        let net_report = crate::commands::template_studio_export::audit_dotx_template_leak_inner(
            &templates_dir,
            crate::models::TemplateLeakAuditRequest {
                template_id: Some(preset_id.to_string()),
                net_package: Some(true),
                ..Default::default()
            },
        )
        .unwrap_or_else(|e| panic!("net_package audit should succeed for {preset_id}: {e}"));

        assert_eq!(net_report.template_id.as_deref(), Some(preset_id));
        assert!(
            net_report
                .shell_hash
                .as_deref()
                .is_some_and(|h| !h.is_empty()),
            "{preset_id} netPackage audit must return compiled shellHash instead of empty fallback"
        );
        assert!(
            net_report
                .template_revision
                .as_deref()
                .is_some_and(|r| !r.is_empty()),
            "{preset_id} netPackage audit must return templateRevision"
        );
        if preset_id == "academic-thesis" {
            assert!(
                net_report
                    .fixed_zone_texts
                    .iter()
                    .any(|item| item.text.contains("学术研究论文")),
                "academic-thesis netPackage audit should inspect built-in header text"
            );
        }
        assert!(net_report.embedded_images.is_empty());
        assert!(net_report.doc_props_items.is_empty());
    }
}
