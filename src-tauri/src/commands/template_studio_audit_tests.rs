use super::super::*;
use super::{
    build_rich_three_section_dotx, build_zip_bytes, default_save_req, empty_audit_req,
    import_raw_dotx_to_library,
};
use crate::commands::template_studio_export::{
    audit_dotx_template_leak_inner, export_odtpl_template_inner,
};
use crate::docx_compiler;
use crate::models::{
    DocBlock, DocDocument, DocxBodyStructureReport, DocxCutBoundary, SharedStyleSplitInfo,
    StudioZoneSelection, TemplateHeaderFooterLockInfo, TemplateLeakAuditReport,
    TemplateLeakAuditRequest, TemplateLeakCustomPropItem, TemplateLeakDocPropItem,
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
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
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
    req_b.expected_disk_revision = Some(
        crate::od_format::read_od_file(&od_path)
            .unwrap()
            .disk_revision,
    );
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
    req_c.expected_disk_revision = Some(
        crate::od_format::read_od_file(&od_path)
            .unwrap()
            .disk_revision,
    );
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
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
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
            zone_selection: Some(StudioZoneSelection::AutoCompat),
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
    req_builtin_b.expected_disk_revision = Some(
        crate::od_format::read_od_file(&builtin_od)
            .unwrap()
            .disk_revision,
    );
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
    let empty_report_json = serde_json::to_string(&TemplateLeakAuditReport::default()).unwrap();
    assert!(!empty_report_json.contains("\"docPropsItems\""));
    assert!(!empty_report_json.contains(":null"));

    let full_req_json = serde_json::to_string(&TemplateLeakAuditRequest {
        profile_override: Some(preset_gov_gbt9704()),
        heading_numbering_mode: Some("native".into()),
        strip_metadata: Some(true),
        net_package: Some(true),
        ..empty_audit_req()
    })
    .unwrap();
    assert!(!full_req_json.contains(":null"));
    assert!(full_req_json.contains(r#""headingNumberingMode":"native""#));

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
            doc_props_items: vec![TemplateLeakDocPropItem {
                part: "docProps/core.xml".to_string(),
                key: "creator".to_string(),
                value: "OneDoc".to_string(),
            }],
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
            disk_revision: None,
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
            ..Default::default()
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
        excluded_ranges: vec![],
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
    assert!(save_studio_template_inner(&templates_dir, save_req.clone())
        .unwrap_err()
        .contains("STUDIO_ZONE_REQUIRED"));
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);
    save_req.base_profile = Some(save_req.effective_profile.clone());
    save_req.effective_profile.page.margin_top_mm = 40.0;
    save_req.zone_selection = Some(zone);
    let saved = save_studio_template_inner(&templates_dir, save_req).unwrap();
    assert!(saved.applied_to_library);
    assert_eq!(saved.entry.role_map, crate::models::DotxRoleMap::default());
    let bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
        .unwrap()
        .unwrap();
    let saved_shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    assert!(
        saved_shell.sect_pr_xml.contains(r#"w:top="2268""#)
            || saved_shell.slot_sect_pr_xml.contains(r#"w:top="2268""#),
        "page edits should persist in shell"
    );
    let slot_meta = saved.entry.slot_meta.as_ref().unwrap();
    assert_eq!(slot_meta.kind, TemplateSlotKind::UserSelectedRange);
    assert!(slot_meta.has_prefix);
    assert!(slot_meta.has_suffix);
}

#[test]
fn net_odtpl_audit_excludes_body_false_positives_and_strips_metadata_on_export() {
    let dir = TempTestDir::new("net_odtpl_export_audit");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    // 1. Built-in clean template reports 0 items across all categories in net-package audit
    let builtin_report = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            template_id: Some("gov-gbt9704".to_string()),
            net_package: Some(true),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(builtin_report.fixed_zone_texts.is_empty());
    assert!(builtin_report.embedded_images.is_empty());
    assert!(builtin_report.doc_props_items.is_empty());
    assert!(builtin_report.custom_properties.is_empty());

    // 2. StyleOnly net-.odtpl from a .docx with sensitive body text, body image, and docProps
    let src_docx = dir.path().join("body_and_props.docx");
    let doc_xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        r#"<w:body>"#,
        r#"<w:p><w:r><w:t>Excluded Secret Body Paragraph</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:drawing><w:blip r:embed="rIdBodyImg"/></w:drawing></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#,
        r#"</w:body></w:document>"#
    );
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdBodyImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body_img.png"/></Relationships>"#;
    let ct = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#;
    let core_xml = r#"<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Author Leak</dc:creator><cp:lastModifiedBy>Editor Leak</cp:lastModifiedBy></cp:coreProperties>"#;
    let app_xml = r#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Company>Leak Corp</Company><Manager>Mgr Leak</Manager></Properties>"#;
    let custom_xml = r#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Classification"><vt:lpwstr>Internal Only</vt:lpwstr></property></Properties>"#;
    let docx_bytes = build_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/styles.xml", styles_xml.as_bytes()),
        ("word/media/body_img.png", super::MINIMAL_2X2_PNG),
        ("docProps/core.xml", core_xml.as_bytes()),
        ("docProps/app.xml", app_xml.as_bytes()),
        ("docProps/custom.xml", custom_xml.as_bytes()),
    ]);
    fs::write(&src_docx, &docx_bytes).unwrap();

    let net_audit = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            zone_selection: Some(StudioZoneSelection::StyleOnly),
            net_package: Some(true),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(
        net_audit.fixed_zone_texts.is_empty(),
        "excluded body text must never cause fixed-zone false positives"
    );
    assert!(
        net_audit.embedded_images.is_empty(),
        "body-only image must be pruned from net StyleOnly .odtpl"
    );
    assert!(net_audit
        .doc_props_items
        .iter()
        .any(|item| item.key == "creator" && item.value == "Author Leak"));
    assert!(net_audit
        .doc_props_items
        .iter()
        .any(|item| item.key == "Company" && item.value == "Leak Corp"));
    assert!(net_audit
        .doc_props_items
        .iter()
        .any(|item| item.key == "Classification" && item.value == "Internal Only"));

    // Same StyleOnly net-.odtpl with strip_metadata=true has zero items across every category
    let clean_net_audit = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            zone_selection: Some(StudioZoneSelection::StyleOnly),
            net_package: Some(true),
            strip_metadata: Some(true),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(clean_net_audit.fixed_zone_texts.is_empty());
    assert!(clean_net_audit.embedded_images.is_empty());
    assert!(clean_net_audit.doc_props_items.is_empty());

    // 3. Custom saved template carrying docProps metadata: audit detects it; export with strip_metadata strips it cleanly
    let saved = save_studio_template_inner(
        &templates_dir,
        default_save_req(None, None, "带属性母版", preset_gov_gbt9704()),
    )
    .unwrap();
    let orig_dotx = template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
        .unwrap()
        .unwrap();
    let with_meta = template_pkg::preserve_doc_props_into_odtpl(&orig_dotx, &docx_bytes).unwrap();
    fs::write(
        templates_dir.join(format!("{}.dotx", saved.entry.id)),
        &with_meta,
    )
    .unwrap();

    let rev_with_meta = template_pkg::compute_template_revision(&with_meta);
    let pre_export_audit = audit_dotx_template_leak_inner(
        &templates_dir,
        TemplateLeakAuditRequest {
            template_id: Some(saved.entry.id.clone()),
            expected_revision: Some(rev_with_meta.clone()),
            net_package: Some(true),
            ..empty_audit_req()
        },
    )
    .unwrap();
    assert!(pre_export_audit
        .doc_props_items
        .iter()
        .any(|d| d.key == "creator"));

    let out_stripped = dir.path().join("stripped_export.odtpl");
    export_odtpl_template_inner(
        &templates_dir,
        &saved.entry.id,
        &out_stripped.to_string_lossy(),
        Some(&rev_with_meta),
        Some(&saved.entry.profile),
        Some(true),
        None,
    )
    .unwrap();
    let exported_bytes = fs::read(&out_stripped).unwrap();
    template_pkg::validate_managed_odtpl_bytes(&exported_bytes).unwrap();
    let exported_audit = template_pkg::scan_odtpl_bytes_leak_audit(&exported_bytes, None).unwrap();
    assert!(exported_audit.doc_props_items.is_empty());
    assert!(exported_audit.custom_properties.is_empty());
}

#[test]
fn odtpl_numbering_is_local_to_the_audited_export_even_with_profile_changes() {
    let dir = TempTestDir::new("studio_export_numbering");
    let library = dir.path().join("templates");
    fs::create_dir_all(&library).unwrap();
    let raw = build_rich_three_section_dotx(false, false, false, true);
    let entry = import_raw_dotx_to_library(&library, &raw, &preset_gov_gbt9704(), "Numbering");
    let load = || {
        template_pkg::load_dotx_bytes(&library, &entry.id)
            .unwrap()
            .unwrap()
    };
    let original = load();
    let revision = template_pkg::compute_template_revision(&original);
    let choice = match entry
        .double_numbering
        .as_ref()
        .unwrap()
        .recommended_choice
        .as_str()
    {
        "native" => "suppress",
        _ => "native",
    };
    let mut adjusted = entry.profile.clone();
    adjusted.typography.body.size_pt += 2.0;
    for (profile, strip) in [
        (None, false),
        (Some(&entry.profile), false),
        (Some(&adjusted), true),
    ] {
        let audit = audit_dotx_template_leak_inner(
            &library,
            TemplateLeakAuditRequest {
                template_id: Some(entry.id.clone()),
                expected_revision: Some(revision.clone()),
                expected_shell_hash: Some(entry.shell_hash.clone()),
                profile_override: profile.cloned(),
                heading_numbering_mode: Some(choice.into()),
                strip_metadata: Some(strip),
                net_package: Some(true),
                ..empty_audit_req()
            },
        )
        .unwrap();
        // Cancelling at this point must leave the initial revision usable.
        assert_eq!(load(), original);
        let out = dir.path().join("copy.odtpl");
        export_odtpl_template_inner(
            &library,
            &entry.id,
            out.to_str().unwrap(),
            Some(&revision),
            profile,
            Some(strip),
            Some(choice),
        )
        .unwrap();
        let exported = fs::read(out).unwrap();
        let (_, copy) = template_pkg::validate_managed_odtpl_bytes(&exported).unwrap();
        assert_eq!(copy.double_numbering.unwrap().recommended_choice, choice);
        assert_eq!(
            copy.profile.typography.body.size_pt,
            profile.unwrap_or(&entry.profile).typography.body.size_pt
        );
        assert_eq!(audit.template_revision, copy.template_revision);
        assert_ne!(copy.template_revision.as_deref(), Some(revision.as_str()));
        assert_eq!(load(), original);
    }

    let bad = dir.path().join("rejected.odtpl");
    for (rev, mode) in [("stale", choice), (revision.as_str(), "none")] {
        assert!(export_odtpl_template_inner(
            &library,
            &entry.id,
            bad.to_str().unwrap(),
            Some(rev),
            None,
            None,
            Some(mode),
        )
        .is_err());
        assert!(!bad.exists());
        assert_eq!(load(), original);
    }
}
