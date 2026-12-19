use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{
    assert_valid_opc_package, build_content_types_xml, make_doc, minimal_numbering_xml,
    minimal_root_rels_xml, minimal_settings_xml, minimal_styles_xml, para_block, read_docx_part,
    wrap_document_xml, CT_HDR, PKG_REL_NS, REL_HEADER, REL_NUMBERING, REL_SETTINGS, REL_STYLES,
    W_NS,
};
use crate::docx_compiler::{
    compile_docx_with_native_shell_and_options, FieldOutputMode, NativeShellCompileOptions,
};
use crate::docx_inspector::import_or_refresh_dotx_package;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{
    extract_and_sanitize_dotx_bytes, write_sanitized_dotx_bytes, SlotExtractionRequest,
};
use std::collections::BTreeMap;
use std::io::Cursor;
use zip::{CompressionMethod, ZipArchive};

#[test]
fn t4_wps_5run_rpr_propagation_static_unlink_and_clean_custom_props() {
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
<Relationship Id=\"rId4\" Type=\"{REL_HEADER}\" Target=\"header1.xml\"/>\
</Relationships>"
    );
    let custom_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" \
xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\">\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"3\" name=\"onedocShellHash\"><vt:lpwstr>deadbeef</vt:lpwstr></property>\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"4\" name=\"shellHash\"><vt:lpwstr>cafebabe</vt:lpwstr></property>\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"5\" name=\"CompanyLegacy\"><vt:lpwstr>KeepLegacy</vt:lpwstr></property>\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"6\" name=\"MTWinEqns\"><vt:bool>1</vt:bool></property>\
</Properties>";
    let hdr_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:hdr xmlns:w=\"{W_NS}\">\
<w:p><w:r><w:rPr><w:color w:val=\"112233\"/><w:sz w:val=\"20\"/></w:rPr>\
<w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> DOCPROPERTY contract_no \\* MERGEFORMAT </w:instrText></w:r>\
<w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>OLD_NO</w:t></w:r>\
<w:r><w:fldChar w:fldCharType=\"end\"/></w:r></w:p></w:hdr>"
    );
    let body = "<w:p><w:r><w:rPr><w:color w:val=\"C00000\"/><w:sz w:val=\"44\"/></w:rPr><w:t>{{proj_</w:t></w:r>\
<w:r><w:rPr><w:color w:val=\"C00000\"/><w:sz w:val=\"44\"/></w:rPr><w:t>name}}</w:t></w:r></w:p>\
<w:p><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> TITLE \\* MERGEFORMAT </w:instrText></w:r>\
<w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>OldTitle</w:t></w:r><w:r><w:fldChar w:fldCharType=\"end\"/></w:r></w:p>\
<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId4\"/></w:sectPr>";
    let ct = build_content_types_xml(&[("/word/header1.xml", CT_HDR)], false, true);
    let raw_zip = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(true).as_bytes()),
        ("docProps/custom.xml", custom_xml.as_bytes()),
        ("word/document.xml", wrap_document_xml(body).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/header1.xml", hdr_xml.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);

    let style = preset_gov_gbt9704();
    let (dotx_bytes, _) =
        import_or_refresh_dotx_package(&raw_zip, &style, "fields-wps", None, None, None)
            .expect("import field dotx");
    let doc = make_doc(&style, vec![para_block("p1", "Body line")]);
    let mut fields = BTreeMap::new();
    fields.insert("proj_name".to_string(), "OneDoc Deliverable".to_string());
    fields.insert("contract_no".to_string(), "HT-2026-999".to_string());
    fields.insert("title".to_string(), "Updated Contract Title".to_string());

    // 1. NativeDocProperty mode: all 5 field runs must inherit C00000/44 rPr & clean custom.xml
    let native_opts = NativeShellCompileOptions {
        heading_numbering_override: None,
        field_values: Some(&fields),
        field_output_mode: FieldOutputMode::NativeDocProperty,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let native_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &dotx_bytes,
        None,
        None,
        &native_opts,
    )
    .expect("compile native fields");
    assert_valid_opc_package(&native_bytes);
    let doc_xml = read_docx_part(&native_bytes, "word/document.xml");
    let first_p = doc_xml.split("</w:p>").next().unwrap();
    assert_eq!(
        first_p.matches("w:color w:val=\"C00000\"").count(),
        5,
        "WPS requires rPr on all 5 field runs (begin/instr/sep/cached/end): {first_p}"
    );
    assert!(doc_xml.contains("DOCPROPERTY proj_name"));
    assert!(doc_xml.contains("OneDoc Deliverable"));
    assert!(doc_xml.contains("Updated Contract Title"));
    let hdr_out = read_docx_part(&native_bytes, "word/header1.xml");
    assert!(hdr_out.contains("HT-2026-999"));
    assert_eq!(hdr_out.matches("w:color w:val=\"112233\"").count(), 5);

    let custom_out = read_docx_part(&native_bytes, "docProps/custom.xml");
    assert!(custom_out.contains("OneDoc Deliverable"));
    assert!(custom_out.contains("HT-2026-999"));
    assert!(!custom_out.contains("CompanyLegacy"));
    assert!(!custom_out.contains("KeepLegacy"));
    assert!(!custom_out.contains("MTWinEqns"));
    assert!(!custom_out.contains("onedocTemplateId"));
    assert!(!custom_out.contains("onedocShellHash"));
    assert!(!custom_out.contains("shellHash"));
    assert!(!custom_out.contains("onedocMeta"));

    // 2. StaticPlainText mode: unlinks fields cleanly to static styled runs
    let static_opts = NativeShellCompileOptions {
        heading_numbering_override: None,
        field_values: Some(&fields),
        field_output_mode: FieldOutputMode::StaticPlainText,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let static_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &dotx_bytes,
        None,
        None,
        &static_opts,
    )
    .expect("compile static fields");
    assert_valid_opc_package(&static_bytes);
    let static_doc = read_docx_part(&static_bytes, "word/document.xml");
    assert!(!static_doc.contains("w:fldChar"));
    assert!(!static_doc.contains("w:instrText"));
    assert!(static_doc.contains("OneDoc Deliverable"));
    assert!(static_doc.contains("Updated Contract Title"));
    assert!(read_docx_part(&static_bytes, "word/header1.xml").contains("HT-2026-999"));
    assert!(!read_docx_part(&static_bytes, "word/header1.xml").contains("w:fldChar"));

    // 3. When shell only had onedoc* custom props and zero user fields, drop docProps/custom.xml cleanly
    let internal_only = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" \
xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\">\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"2\" name=\"onedocShellHash\"><vt:lpwstr>only-internal</vt:lpwstr></property>\
</Properties>";
    let raw_internal = write_test_dotx(&[
        (
            "[Content_Types].xml",
            build_content_types_xml(&[], false, true).as_bytes(),
        ),
        ("_rels/.rels", minimal_root_rels_xml(true).as_bytes()),
        ("docProps/custom.xml", internal_only.as_bytes()),
        (
            "word/document.xml",
            wrap_document_xml("<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>").as_bytes(),
        ),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    let shell_internal =
        extract_and_sanitize_dotx_bytes(&raw_internal, SlotExtractionRequest::AutoStrict).unwrap();
    let clean_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &write_sanitized_dotx_bytes(
            &shell_internal,
            &crate::models::DotxMetadata {
                template_id: "internal-only".to_string(),
                shell_hash: "h".to_string(),
                meta_version: 2,
                source_kind: "user-dotx".to_string(),
                profile: style.clone(),
                role_map: Default::default(),
                fonts: Vec::new(),
                double_numbering: None,
                slot_meta: None,
                fields: None,
                diagnostics: None,
                custom_xml_item_id: None,
                skeleton: None,
                snippets: None,
            },
        )
        .unwrap(),
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    assert_valid_opc_package(&clean_bytes);
    let zip_clean = ZipArchive::new(Cursor::new(clean_bytes)).unwrap();
    assert!(
        (0..zip_clean.len()).all(|i| zip_clean.name_for_index(i) != Some("docProps/custom.xml"))
    );

    // 4. Legacy .od already-embedded shell carrying CompanyLegacy/MTWinEqns still preserves them
    // on deliverable export via deliverable_props.rs while stripping onedoc* internal props.
    let legacy_dotx_bytes = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(true).as_bytes()),
        ("docProps/custom.xml", custom_xml.as_bytes()),
        ("word/document.xml", wrap_document_xml(body).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/header1.xml", hdr_xml.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    let legacy_out = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &legacy_dotx_bytes,
        None,
        None,
        &native_opts,
    )
    .expect("compile legacy embedded .od shell");
    assert_valid_opc_package(&legacy_out);
    let legacy_custom_out = read_docx_part(&legacy_out, "docProps/custom.xml");
    assert!(legacy_custom_out.contains("OneDoc Deliverable"));
    assert!(legacy_custom_out.contains("HT-2026-999"));
    assert!(legacy_custom_out.contains("CompanyLegacy"));
    assert!(legacy_custom_out.contains("KeepLegacy"));
    assert!(legacy_custom_out.contains("MTWinEqns"));
    assert!(legacy_custom_out.contains("<vt:bool>1</vt:bool>"));
    assert!(!legacy_custom_out.contains("onedocTemplateId"));
    assert!(!legacy_custom_out.contains("onedocShellHash"));
    assert!(!legacy_custom_out.contains("shellHash"));
    assert!(!legacy_custom_out.contains("onedocMeta"));
}

#[test]
fn t5_inline_sdt_and_hyperlink_fields_native_and_static() {
    const REL_HYPERLINK: &str =
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
<Relationship Id=\"rId5\" Type=\"{REL_HYPERLINK}\" Target=\"https://example.org/portal\" TargetMode=\"External\"/>\
</Relationships>"
    );
    let body = "<w:p>\
<w:sdt><w:sdtPr><w:id w:val=\"12\"/></w:sdtPr><w:sdtContent>\
<w:r><w:rPr><w:b/><w:color w:val=\"2E75B6\"/></w:rPr><w:t>{{sdt_author}}</w:t></w:r>\
</w:sdtContent></w:sdt>\
<w:hyperlink r:id=\"rId5\" w:history=\"1\">\
<w:r><w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr><w:t>{{link_label}}</w:t></w:r>\
</w:hyperlink>\
<w:sdt><w:sdtPr><w:id w:val=\"14\"/></w:sdtPr><w:sdtContent>\
<w:r><w:rPr><w:color w:val=\"7030A0\"/></w:rPr><w:fldChar w:fldCharType=\"begin\"/></w:r>\
<w:r><w:instrText xml:space=\"preserve\"> DOCPROPERTY sdt_prop \\* MERGEFORMAT </w:instrText></w:r>\
<w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>\
<w:r><w:t>OLD_SDT_PROP</w:t></w:r>\
<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>\
</w:sdtContent></w:sdt>\
</w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>";
    let ct = build_content_types_xml(&[], false, false);
    let raw_zip = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", wrap_document_xml(body).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    let style = preset_gov_gbt9704();
    let (dotx_bytes, _) =
        import_or_refresh_dotx_package(&raw_zip, &style, "inline-sdt-link", None, None, None)
            .expect("import inline sdt/hyperlink dotx");
    let doc = make_doc(&style, vec![para_block("p1", "Slot body paragraph")]);
    let mut fields = BTreeMap::new();
    fields.insert("sdt_author".to_string(), "Alice Lin".to_string());
    fields.insert("link_label".to_string(), "Bid Portal".to_string());
    fields.insert("sdt_prop".to_string(), "SDT-2026-42".to_string());

    let native_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &dotx_bytes,
        None,
        None,
        &NativeShellCompileOptions {
            heading_numbering_override: None,
            field_values: Some(&fields),
            field_output_mode: FieldOutputMode::NativeDocProperty,
            compression: CompressionMethod::Deflated,
            ..Default::default()
        },
    )
    .expect("compile native inline sdt/hyperlink");
    assert_valid_opc_package(&native_bytes);
    let doc_native = read_docx_part(&native_bytes, "word/document.xml");
    assert!(doc_native.contains("DOCPROPERTY sdt_author"));
    assert!(doc_native.contains("DOCPROPERTY link_label"));
    assert!(doc_native.contains("Alice Lin"));
    assert!(doc_native.contains("Bid Portal"));
    assert!(doc_native.contains("SDT-2026-42"));
    assert!(!doc_native.contains("OLD_SDT_PROP"));
    assert_eq!(doc_native.matches("w:color w:val=\"2E75B6\"").count(), 5);
    assert_eq!(doc_native.matches("w:color w:val=\"0563C1\"").count(), 5);
    assert_eq!(doc_native.matches("w:color w:val=\"7030A0\"").count(), 5);
    let custom_out = read_docx_part(&native_bytes, "docProps/custom.xml");
    assert!(custom_out.contains("Alice Lin"));
    assert!(custom_out.contains("Bid Portal"));
    assert!(custom_out.contains("SDT-2026-42"));

    let static_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &dotx_bytes,
        None,
        None,
        &NativeShellCompileOptions {
            heading_numbering_override: None,
            field_values: Some(&fields),
            field_output_mode: FieldOutputMode::StaticPlainText,
            compression: CompressionMethod::Deflated,
            ..Default::default()
        },
    )
    .expect("compile static inline sdt/hyperlink");
    assert_valid_opc_package(&static_bytes);
    let doc_static = read_docx_part(&static_bytes, "word/document.xml");
    assert!(!doc_static.contains("w:fldChar"));
    assert!(!doc_static.contains("w:instrText"));
    assert!(doc_static.contains("Alice Lin"));
    assert!(doc_static.contains("Bid Portal"));
    assert!(doc_static.contains("SDT-2026-42"));
}

#[test]
fn independent_cover_fields_leave_running_titles_on_the_shared_word_property() {
    use crate::models::{FixedZoneFieldAction, FixedZoneFieldRewriteOp};
    use crate::template_pkg::field_rewriter::apply_field_rewrites_to_shell;
    let field = |text: &str| {
        format!(
            r#"<w:p><w:fldSimple w:instr=" TITLE "><w:r><w:rPr><w:b/></w:rPr><w:t>{text}</w:t></w:r></w:fldSimple></w:p>"#
        )
    };
    let body = format!("{}{}<w:p/><w:sectPr/>", field("First"), field("Other"));
    let header = format!(r#"<w:hdr xmlns:w="{W_NS}">{}</w:hdr>"#, field("Header"));
    let data = write_test_dotx(&[
        ("word/document.xml", wrap_document_xml(&body).as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/header2.xml", header.as_bytes()),
    ]);
    let shell = crate::template_pkg::sanitize_source_word_bytes_with_mode(
        &data,
        SlotExtractionRequest::user_range(2, 3),
    )
    .unwrap();
    let mark = |index, text: &str, key: &str| FixedZoneFieldRewriteOp {
        part: "prefix".into(),
        para_index: index,
        action: Some(FixedZoneFieldAction::Mark),
        source_child_idx: Some(index),
        replacement_text: None,
        char_start: 0,
        char_end: text.chars().count(),
        occurrence_index: 0,
        expected_selected_text: text.into(),
        field_key: key.into(),
    };
    let changed = apply_field_rewrites_to_shell(
        &shell,
        &[mark(0, "First", "line_a"), mark(1, "Other", "line_b")],
        &[],
    )
    .unwrap();
    for (first, second, shared) in [("Alpha", "Beta", "One"), ("Delta", "Gamma", "Two")] {
        let values = BTreeMap::from([
            ("line_a".into(), first.into()),
            ("line_b".into(), second.into()),
            ("title".into(), shared.into()),
        ]);
        let rendered = crate::docx_compiler::field_emitter::apply_fixed_zone_fields(
            &changed.new_shell,
            Some(&values),
            FieldOutputMode::NativeDocProperty,
        )
        .unwrap();
        assert!(rendered.prefix_xml.contains(first) && rendered.prefix_xml.contains(second));
        assert!(!rendered.prefix_xml.contains(shared));
        assert_eq!(rendered.headers.len(), 2);
        for xml in rendered.headers.values() {
            assert!(xml.contains("TITLE") && xml.contains(shared));
            assert!(!xml.contains(first) && !xml.contains(second));
        }
    }
}
