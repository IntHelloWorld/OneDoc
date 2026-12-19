use super::*;
use crate::models::{
    DotxMetadata, DotxRoleMap, TemplateFieldDef, TemplateSlotKind, TemplateSlotMeta,
};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::doc_props::{
    preserve_doc_props_into_odtpl, scan_doc_props_from_zip_bytes, strip_odtpl_doc_props_metadata,
};
use crate::template_pkg::package::{
    build_builtin_dotx_from_parts, validate_managed_odtpl_bytes, write_sanitized_dotx_bytes,
    BuiltinShellSeed,
};
use crate::template_pkg::sanitizer::{SanitizedDotxShell, SanitizedRel};
use crate::template_pkg::shell_hash::compute_shell_hash;
use crate::template_pkg::ONEDOC_META_VERSION;
use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xB6, 0x0D,
    0x24, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cur = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default();
        for (name, bytes) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap();
    }
    cur.into_inner()
}

fn minimal_shell_with_fixed_hf_image(fields: Vec<TemplateFieldDef>) -> SanitizedDotxShell {
    let mut headers = BTreeMap::new();
    headers.insert(
        "word/header1.xml".to_string(),
        r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:p><w:r><w:t>公司内部机密页眉</w:t></w:r><w:r><w:drawing><w:blip r:embed="rIdImg1"/></w:drawing></w:r></w:p></w:hdr>"#.to_string(),
    );
    let mut part_rels = BTreeMap::new();
    part_rels.insert(
        "word/_rels/header1.xml.rels".to_string(),
        vec![SanitizedRel {
            id: "rIdImg1".to_string(),
            rel_type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
                .to_string(),
            target: "media/image1.png".to_string(),
        }],
    );
    let mut media = BTreeMap::new();
    media.insert("word/media/image1.png".to_string(), TINY_PNG.to_vec());
    let mut media_exts = BTreeMap::new();
    media_exts.insert("png".to_string(), "image/png".to_string());

    SanitizedDotxShell {
        doc_root_attrs: vec![],
        background: None,
        body_attrs: vec![],
        prefix_xml: r#"<w:p><w:r><w:t>机密内部报告</w:t></w:r></w:p>"#.to_string(),
        suffix_xml: String::new(),
        slot_sect_pr_xml: r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr1"/></w:sectPr>"#.to_string(),
        sect_pr_xml: r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr1"/></w:sectPr>"#.to_string(),
        slot_had_inline_sect_pr: false,
        styles_xml: Some(r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_string()),
        numbering_xml: None,
        settings_xml: None,
        font_table_xml: None,
        theme_entries: BTreeMap::new(),
        headers,
        footers: BTreeMap::new(),
        doc_rels: vec![SanitizedRel {
            id: "rIdHdr1".to_string(),
            rel_type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header".to_string(),
            target: "header1.xml".to_string(),
        }],
        part_rels,
        media,
        media_exts,
        fonts: vec![],
        slot_meta: TemplateSlotMeta {
            kind: TemplateSlotKind::BodyTag,
            source_selection: None,
            native_toc: None,
            prefix_flow: None,
            suffix_flow: None,
            has_prefix: true,
            has_suffix: false,
            slot_section_index: 0,
        },
        fields,
        diagnostics: vec![],
        warnings: vec![],
        existing_meta: None,
        existing_item_id: None,
        doc_props_custom: Default::default(),
    }
}

fn minimal_clean_builtin_odtpl() -> Vec<u8> {
    let seed = BuiltinShellSeed {
        profile: preset_gov_gbt9704(),
        styles_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        numbering_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        settings_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        theme_xml: br#"<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"/><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Times New Roman"/></a:majorFont><a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"/></a:themeElements></a:theme>"#.to_vec(),
        font_table_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        headers: BTreeMap::new(),
        footers: BTreeMap::new(),
        doc_rels: vec![],
        sect_pr_xml: "<w:sectPr/>".to_string(),
        fonts: vec![],
    };
    build_builtin_dotx_from_parts(seed, "builtin_preset", None).unwrap()
}

#[test]
fn clean_net_odtpl_reports_zero_items_across_all_categories() {
    let clean_bytes = minimal_clean_builtin_odtpl();
    let report = scan_odtpl_bytes_leak_audit(&clean_bytes, None).unwrap();
    assert!(report.fixed_zone_texts.is_empty());
    assert!(report.embedded_images.is_empty());
    assert!(report.doc_props_items.is_empty());
    assert!(report.custom_properties.is_empty());
}

#[test]
fn net_odtpl_audit_detects_all_four_categories_and_strip_cleans_doc_props() {
    let shell = minimal_shell_with_fixed_hf_image(vec![]);
    let shell_hash = compute_shell_hash(&shell);
    let meta = DotxMetadata {
        template_id: "risky_net_tpl".to_string(),
        shell_hash,
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: preset_gov_gbt9704(),
        role_map: DotxRoleMap::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let base_bytes = write_sanitized_dotx_bytes(&shell, &meta).unwrap();

    let raw_meta_zip = build_zip(&[
        (
            "docProps/core.xml",
            br#"<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Zhang San</dc:creator><cp:lastModifiedBy>Li Si</cp:lastModifiedBy></cp:coreProperties>"#,
        ),
        (
            "docProps/app.xml",
            br#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Company>Secret Org</Company><Manager>Wang Wu</Manager></Properties>"#,
        ),
        (
            "docProps/custom.xml",
            br#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ProjectCode"><vt:lpwstr>PROJ-99</vt:lpwstr></property></Properties>"#,
        ),
    ]);
    let dirty_odtpl = preserve_doc_props_into_odtpl(&base_bytes, &raw_meta_zip).unwrap();

    let report = scan_odtpl_bytes_leak_audit(&dirty_odtpl, None).unwrap();
    assert!(report
        .fixed_zone_texts
        .iter()
        .any(|t| t.zone == "prefix" && t.text.contains("机密内部报告")));
    assert!(report
        .fixed_zone_texts
        .iter()
        .any(|t| t.zone == "header" && t.text.contains("公司内部机密页眉")));
    assert!(report
        .embedded_images
        .iter()
        .any(|i| i.path == "word/media/image1.png"));
    assert!(report
        .doc_props_items
        .iter()
        .any(|d| d.part == "docProps/core.xml" && d.key == "creator" && d.value == "Zhang San"));
    assert!(report
        .doc_props_items
        .iter()
        .any(|d| d.part == "docProps/app.xml" && d.key == "Company" && d.value == "Secret Org"));
    assert!(report
        .doc_props_items
        .iter()
        .any(|d| d.part == "docProps/custom.xml" && d.key == "ProjectCode"));
    assert!(!report
        .doc_props_items
        .iter()
        .any(|d| d.key == "onedocTemplateId" || d.key == "shellHash"));

    let stripped = strip_odtpl_doc_props_metadata(&dirty_odtpl).unwrap();
    validate_managed_odtpl_bytes(&stripped).unwrap();

    let archive = ZipArchive::new(Cursor::new(&stripped)).unwrap();
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();
    assert!(!names
        .iter()
        .any(|n| n.eq_ignore_ascii_case("docProps/core.xml")));
    assert!(!names
        .iter()
        .any(|n| n.eq_ignore_ascii_case("docProps/app.xml")));

    let stripped_report = scan_odtpl_bytes_leak_audit(&stripped, None).unwrap();
    assert!(stripped_report.doc_props_items.is_empty());
    assert!(stripped_report.custom_properties.is_empty());
}

#[test]
fn scrubbed_referenced_custom_prop_without_value_triggers_no_doc_prop_leak() {
    let custom_bytes = br#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ClientName"><vt:lpwstr/></property></Properties>"#;
    let fields = vec![TemplateFieldDef {
        key: "ClientName".to_string(),
        label: "客户名称".to_string(),
        source_kind: "docproperty".to_string(),
        locations: vec![],
        required: false,
        has_fallback_coverage: None,
    }];
    let items = scan_doc_props_from_zip_bytes(
        &build_zip(&[("docProps/custom.xml", custom_bytes)]),
        &fields,
        None,
    )
    .unwrap();
    assert!(items.is_empty());
}

#[test]
fn preserve_doc_props_avoids_pid_collision_when_base_custom_xml_exceeds_100() {
    let base_shell = minimal_clean_builtin_odtpl();
    let high_pid_custom = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="100" name="onedocTemplateId"><vt:lpwstr>gov-gbt9704</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="101" name="shellHash"><vt:lpwstr>abc</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="102" name="onedocMetaVersion"><vt:i4>2</vt:i4></property></Properties>"#;
    let raw_foreign_zip = build_zip(&[(
        "docProps/custom.xml",
        br#"<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ExtraPropA"><vt:lpwstr>ValA</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="ExtraPropB"><vt:lpwstr>ValB</vt:lpwstr></property></Properties>"#,
    )]);

    // Inject high-pid custom.xml into base_shell, then preserve foreign props on top
    let mut base_entries = crate::common::zip_guard::read_archive_ordered_entries_safely(
        &mut ZipArchive::new(Cursor::new(&base_shell)).unwrap(),
        "test_base",
        crate::common::zip_guard::ZipLimits::default_archive(),
    )
    .unwrap();
    for e in &mut base_entries {
        if e.name == "docProps/custom.xml" {
            e.bytes = high_pid_custom.to_vec();
        }
    }
    let mut high_pid_zip = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut high_pid_zip);
        let opts = SimpleFileOptions::default();
        for e in &base_entries {
            if !e.is_dir {
                zw.start_file(&e.name, opts).unwrap();
                zw.write_all(&e.bytes).unwrap();
            }
        }
        zw.finish().unwrap();
    }

    let merged =
        preserve_doc_props_into_odtpl(&high_pid_zip.into_inner(), &raw_foreign_zip).unwrap();
    let mut out_arch = ZipArchive::new(Cursor::new(&merged)).unwrap();
    let mut custom_xml = String::new();
    std::io::Read::read_to_string(
        &mut out_arch.by_name("docProps/custom.xml").unwrap(),
        &mut custom_xml,
    )
    .unwrap();
    assert!(custom_xml.contains(r#"pid="100""#));
    assert!(custom_xml.contains(r#"pid="101""#));
    assert!(custom_xml.contains(r#"pid="102""#));
    assert!(custom_xml.contains(r#"pid="103" name="ExtraPropA""#));
    assert!(custom_xml.contains(r#"pid="104" name="ExtraPropB""#));

    let pid_vals: Vec<&str> = custom_xml
        .match_indices("pid=\"")
        .map(|(idx, _)| {
            let rest = &custom_xml[idx + 5..];
            &rest[..rest.find('"').unwrap()]
        })
        .collect();
    let unique: std::collections::HashSet<&str> = pid_vals.iter().copied().collect();
    assert_eq!(
        pid_vals.len(),
        unique.len(),
        "docProps/custom.xml must have unique pid attributes"
    );
}
