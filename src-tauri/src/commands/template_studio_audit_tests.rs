use super::super::*;
use super::{
    build_rich_three_section_dotx, build_zip_bytes, default_save_req, empty_audit_req,
    import_raw_dotx_to_library,
};
use crate::models::{
    DocBlock, DocDocument, DocxBodyStructureReport, DocxCutBoundary, SharedStyleSplitInfo,
    StudioZoneSelection, TemplateHeaderFooterLockInfo, TemplateLeakCustomPropItem,
    TemplateLeakHeadingItem, TemplateLeakImageItem, TemplateLeakTextItem,
    TemplateSanitizationNotice, TemplateSkeleton, TemplateSlotKind, TextRun,
};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[test]
fn mode_b_split_confirmation_and_leak_audit_work() {
    let dir = TempTestDir::new("studio_mode_b_and_audit");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let raw = build_rich_three_section_dotx(false, false, true, true);
    let base_entry =
        import_raw_dotx_to_library(&templates_dir, &raw, &preset_gov_gbt9704(), "泄露审查母版");
    let lib_dotx_orig = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();

    let od_path = dir.path().join("active.od");
    let doc = DocDocument {
        id: "doc-modeb".to_string(),
        title: "文档".to_string(),
        style_profile_id: base_entry.id.clone(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("内容")],
            indent: None,
            align: None,
        }],
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
    };
    od_format::write_od_file_with_template(
        &od_path,
        &doc,
        &base_entry.profile,
        &BTreeMap::new(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&lib_dotx_orig),
    )
    .unwrap();

    // Case A: apply_to_library=true, upgrade_current_document=false -> .od untouched
    let mut prof_a = base_entry.profile.clone();
    prof_a.typography.body.size_pt = 13.5;
    let mut req_a = default_save_req(
        Some(base_entry.id.clone()),
        base_entry.template_revision.clone(),
        "仅库更新",
        prof_a,
    );
    req_a.apply_to_library = true;
    req_a.upgrade_current_document = false;
    req_a.active_od_path = Some(od_path.to_string_lossy().to_string());
    let res_a = save_studio_template_inner(&templates_dir, req_a).unwrap();
    assert!(res_a.applied_to_library && !res_a.upgraded_current_document);
    assert!(
        (od_format::read_od_file(&od_path)
            .unwrap()
            .template_snapshot
            .typography
            .body
            .size_pt
            - base_entry.profile.typography.body.size_pt)
            .abs()
            < 0.01
    );

    // Case B: apply_to_library=false, upgrade_current_document=true -> library untouched, .od + overrides updated
    let lib_before_b = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    let mut prof_b = base_entry.profile.clone();
    prof_b.typography.body.size_pt = 14.0;
    let mut overrides = BTreeMap::new();
    overrides.insert(
        "/typography/body/sizePt".to_string(),
        serde_json::json!(15.0),
    );
    let mut req_b = default_save_req(Some(base_entry.id.clone()), None, "仅文档升级", prof_b);
    req_b.apply_to_library = false;
    req_b.upgrade_current_document = true;
    req_b.active_od_path = Some(od_path.to_string_lossy().to_string());
    req_b.next_doc_overrides = Some(overrides);
    let res_b = save_studio_template_inner(&templates_dir, req_b).unwrap();
    assert!(!res_b.applied_to_library && res_b.upgraded_current_document);
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
        lib_before_b
    );
    let od_after_b = od_format::read_od_file(&od_path).unwrap();
    assert!((od_after_b.template_snapshot.typography.body.size_pt - 14.0).abs() < 0.1);
    assert_eq!(
        od_after_b.doc_overrides.get("/typography/body/sizePt"),
        Some(&serde_json::json!(15.0))
    );

    // Case C: apply_to_library=true && upgrade_current_document=true -> both library & .od update together
    let mut prof_c = base_entry.profile.clone();
    prof_c.typography.body.size_pt = 15.5;
    let mut req_c = default_save_req(
        Some(base_entry.id.clone()),
        res_a.entry.template_revision.clone(),
        "双端同步更新",
        prof_c,
    );
    req_c.apply_to_library = true;
    req_c.upgrade_current_document = true;
    req_c.active_od_path = Some(od_path.to_string_lossy().to_string());
    let res_c = save_studio_template_inner(&templates_dir, req_c).unwrap();
    assert!(res_c.applied_to_library && res_c.upgraded_current_document);
    assert!((res_c.entry.profile.typography.body.size_pt - 15.5).abs() < 0.05);
    let lib_c = template_pkg::read_dotx_entry_from_bytes(
        &template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert!((lib_c.profile.typography.body.size_pt - 15.5).abs() < 0.05);
    assert!(
        (od_format::read_od_file(&od_path)
            .unwrap()
            .template_snapshot
            .typography
            .body
            .size_pt
            - 15.5)
            .abs()
            < 0.05
    );

    // Save-as-new with active_od_path and source_native_template_id=None preserves .od shell fixed zones
    let mut save_new_od_req =
        default_save_req(None, None, "从文档另存新模板", res_c.entry.profile.clone());
    save_new_od_req.active_od_path = Some(od_path.to_string_lossy().to_string());
    let saved_new_from_od = save_studio_template_inner(&templates_dir, save_new_od_req).unwrap();
    assert_ne!(saved_new_from_od.entry.id, base_entry.id);
    let saved_new_shell = template_pkg::sanitize_dotx_bytes(
        &template_pkg::load_dotx_bytes(&templates_dir, &saved_new_from_od.entry.id)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert!(saved_new_shell.prefix_xml.contains("保密文件"));
    assert!(saved_new_from_od.header_footer_locked);

    // L1 Leak Audit verification: first on raw external .dotx before save
    let raw_source_path = dir.path().join("raw_source.dotx");
    fs::write(&raw_source_path, &raw).unwrap();
    let skeleton = Some(TemplateSkeleton {
        version: 1,
        blocks: vec![
            DocBlock::Heading {
                id: "sec1".to_string(),
                level: 1,
                text: "一、总则".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("段落")],
                indent: None,
                align: None,
            },
        ],
    });
    let raw_report = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_file_path: Some(raw_source_path.to_string_lossy().to_string()),
            draft_skeleton: skeleton.clone(),
            ..empty_audit_req()
        },
    )
    .unwrap();

    assert!(raw_report.header_footer_lock.locked);
    assert!(raw_report
        .fixed_zone_texts
        .iter()
        .any(|t| t.zone == "prefix" && t.text.contains("保密文件") && !t.text.contains("doc_no")));
    assert!(!raw_report
        .fixed_zone_texts
        .iter()
        .any(|t| t.text.contains("2026-12-07") || t.text.contains("动态值") || t.zone == "footer"));
    assert_eq!(raw_report.embedded_images.len(), 1);
    assert_eq!(raw_report.embedded_images[0].format, "png");
    assert_eq!(raw_report.embedded_images[0].width_px, 2);
    assert_eq!(raw_report.embedded_images[0].height_px, 2);
    assert!(raw_report.embedded_images[0]
        .referenced_parts
        .contains(&"word/header1.xml".to_string()));
    assert_eq!(raw_report.outline_headings.len(), 1);
    assert_eq!(raw_report.outline_headings[0].text, "一、总则");
    let client_prop = raw_report
        .custom_properties
        .iter()
        .find(|p| p.name == "ClientName")
        .unwrap();
    assert!(client_prop.referenced_by_field && !client_prop.will_strip_on_save);
    assert_eq!(client_prop.value_preview.as_deref(), Some("OneDoc Corp"));
    let secret_prop = raw_report
        .custom_properties
        .iter()
        .find(|p| p.name == "InternalSecret")
        .unwrap();
    assert!(!secret_prop.referenced_by_field && secret_prop.will_strip_on_save);
    assert!(raw_report
        .sanitization_notices
        .iter()
        .any(|n| n.message.contains("docVars") || n.message.contains("vanish")));

    // Saved library template already stripped unreferenced InternalSecret while retaining ClientName
    let lib_report = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            template_id: Some(base_entry.id.clone()),
            draft_skeleton: skeleton,
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(lib_report
        .custom_properties
        .iter()
        .any(|p| p.name == "ClientName"));
    assert!(!lib_report
        .custom_properties
        .iter()
        .any(|p| p.name == "InternalSecret"));

    // source_od_path-only audit (template_id=None) on custom .od & Mode-B-upgraded built-in .od
    let od_only_report = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_od_path: Some(od_path.to_string_lossy().to_string()),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(od_only_report
        .fixed_zone_texts
        .iter()
        .any(|t| t.text.contains("保密文件")));

    let builtin_od = dir.path().join("builtin_upgraded.od");
    let mut builtin_prof = preset_gov_gbt9704();
    od_format::write_od_file(&builtin_od, &doc, &builtin_prof, &BTreeMap::new(), None).unwrap();
    builtin_prof.header_footer.header_text = "内置ModeB页眉".to_string();
    builtin_prof.header_footer.show_header = true;
    let mut req_builtin_b = default_save_req(
        Some("gov-gbt9704".to_string()),
        None,
        "公文改页眉",
        builtin_prof,
    );
    req_builtin_b.apply_to_library = false;
    req_builtin_b.upgrade_current_document = true;
    req_builtin_b.active_od_path = Some(builtin_od.to_string_lossy().to_string());
    save_studio_template_inner(&templates_dir, req_builtin_b).unwrap();
    let builtin_od_audit = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_od_path: Some(builtin_od.to_string_lossy().to_string()),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert_eq!(builtin_od_audit.template_id.as_deref(), Some("gov-gbt9704"));
    assert!(builtin_od_audit.shell_hash.is_some());
    assert!(builtin_od_audit.template_revision.is_some());
    assert!(builtin_od_audit
        .fixed_zone_texts
        .iter()
        .any(|t| t.text.contains("内置ModeB页眉")));

    // Reject .dotm source files on audit
    let dotm_path = dir.path().join("macro.dotm");
    fs::write(&dotm_path, b"not-allowed").unwrap();
    assert!(audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_file_path: Some(dotm_path.to_string_lossy().to_string()),
            ..empty_audit_req()
        },
    )
    .is_err());
}

#[test]
fn zero_null_dto_serialization_and_l1_template_pkg_dag_invariant() {
    let none_vals: Vec<String> = vec![
        serde_json::to_string(&empty_audit_req()).unwrap(),
        serde_json::to_string(&TemplateLeakAuditReport {
            template_id: None,
            shell_hash: None,
            template_revision: None,
            fixed_zone_texts: vec![TemplateLeakTextItem {
                part: "word/document.xml".to_string(),
                zone: "prefix".to_string(),
                text: "t".to_string(),
            }],
            embedded_images: vec![TemplateLeakImageItem {
                path: "word/media/1.png".to_string(),
                format: "png".to_string(),
                width_px: 2,
                height_px: 2,
                size_bytes: 10,
                referenced_parts: vec![],
            }],
            outline_headings: vec![TemplateLeakHeadingItem {
                block_id: "h1".to_string(),
                level: 1,
                text: "Title".to_string(),
            }],
            custom_properties: vec![TemplateLeakCustomPropItem {
                name: "k".to_string(),
                referenced_by_field: false,
                will_strip_on_save: true,
                value_preview: None,
            }],
            sanitization_notices: vec![TemplateSanitizationNotice {
                code: "c".to_string(),
                severity: "warning".to_string(),
                message: "m".to_string(),
                part: None,
            }],
            header_footer_lock: TemplateHeaderFooterLockInfo::default(),
        })
        .unwrap(),
        serde_json::to_string(&SharedStyleSplitInfo {
            role: "caption".to_string(),
            original_style_id: "Normal".to_string(),
            derived_style_id: "OneDocCaption".to_string(),
        })
        .unwrap(),
        serde_json::to_string(&default_save_req(None, None, "t", preset_gov_gbt9704())).unwrap(),
        serde_json::to_string(&StudioTemplateSaveResult {
            entry: template_pkg::read_dotx_entry_from_bytes(
                &template_pkg::build_builtin_dotx_from_parts(
                    docx_compiler::build_builtin_shell_seed(&preset_gov_gbt9704()).unwrap(),
                    "builtin_preset",
                    None,
                )
                .unwrap(),
            )
            .unwrap(),
            applied_to_library: true,
            upgraded_current_document: false,
            header_footer_locked: false,
            split_roles: vec![],
            warnings: vec![],
        })
        .unwrap(),
        serde_json::to_string(&DocxBodyStructureReport::default()).unwrap(),
        serde_json::to_string(&DocxCutBoundary {
            cut_idx: 0,
            allowed: true,
            anchor_block_id: None,
            disabled_reason: None,
        })
        .unwrap(),
    ];
    for json in none_vals {
        assert!(!json.contains(":null"), "Found null in JSON: {json}");
    }

    let has_ident = |text: &str, ident: &str| -> bool {
        let is_id_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        let bytes = text.as_bytes();
        text.match_indices(ident).any(|(idx, _)| {
            let left_ok = idx == 0 || !is_id_byte(bytes[idx - 1]);
            let end = idx + ident.len();
            let right_ok = end == bytes.len() || !is_id_byte(bytes[end]);
            left_ok && right_ok
        })
    };
    let forbidden = [
        "docx_compiler",
        "docx_inspector",
        "docx_patcher",
        "od_format",
        "ooxml",
        "style_store",
        "tauri",
    ];
    let pkg_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/template_pkg");
    for entry in fs::read_dir(&pkg_dir).unwrap() {
        let p = entry.unwrap().path();
        let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if !fname.ends_with(".rs") || fname == "tests.rs" || fname.ends_with("_tests.rs") {
            continue;
        }
        let raw = fs::read_to_string(&p).unwrap();
        let prod = raw.split("#[cfg(test)]").next().unwrap_or(&raw);
        for tok in forbidden {
            assert!(
                !has_ident(prod, tok),
                "L1 DAG violation in {}: references `{tok}`",
                p.display()
            );
        }
    }
}

#[test]
fn save_studio_template_with_source_file_and_user_top_level_range_preserves_zones() {
    let dir = TempTestDir::new("studio_save_user_zone");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let src_docx = dir.path().join("contract.docx");
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>FIXED COVER HEADER</w:t></w:r></w:p>
    <w:p><w:r><w:t>Body to replace</w:t></w:r></w:p>
    <w:p><w:r><w:t>FIXED SIGN OFF</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let ct = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let bytes = build_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/document.xml", doc_xml.as_bytes()),
    ]);
    fs::write(&src_docx, bytes).unwrap();

    let zone = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 2,
    };
    let mut audit_req = empty_audit_req();
    audit_req.source_file_path = Some(src_docx.to_string_lossy().to_string());
    audit_req.zone_selection = Some(zone.clone());
    let audit = audit_dotx_template_leak_inner(&templates_dir, audit_req).unwrap();
    assert!(audit
        .fixed_zone_texts
        .iter()
        .any(|t| t.zone == "prefix" && t.text.contains("FIXED COVER HEADER")));
    assert!(audit
        .fixed_zone_texts
        .iter()
        .any(|t| t.zone == "suffix" && t.text.contains("FIXED SIGN OFF")));
    assert!(!audit
        .fixed_zone_texts
        .iter()
        .any(|t| t.text.contains("Body to replace")));

    let mut save_req = default_save_req(None, None, "合同选区模板", preset_gov_gbt9704());
    save_req.source_file_path = Some(src_docx.to_string_lossy().to_string());
    save_req.zone_selection = Some(zone);
    let saved = save_studio_template_inner(&templates_dir, save_req).unwrap();
    assert!(saved.applied_to_library);
    let slot_meta = saved.entry.slot_meta.as_ref().unwrap();
    assert_eq!(slot_meta.kind, TemplateSlotKind::UserSelectedRange);
    assert!(slot_meta.has_prefix);
    assert!(slot_meta.has_suffix);
}
