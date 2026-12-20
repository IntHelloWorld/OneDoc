use super::helpers::assert_redline_part_references_closed;
use crate::docx_compiler::FieldOutputMode;
use crate::docx_patcher::{
    export_docx_redline, export_docx_redline_with_shell_and_options, FixedZoneRedlinePolicy,
    RedlineExportOptions,
};
use crate::models::{DocBlock, DocDocument, StyleProfile, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{
    extract_and_sanitize_dotx_bytes, write_sanitized_dotx_bytes, SlotExtractionRequest,
};
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const MC_NS: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const PKG_CT_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const PKG_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_DOC: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
const REL_HEADER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const REL_IMAGE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const REL_CUSTOM: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const CT_DOC: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const CT_STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const CT_NUM: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const CT_HDR: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const CT_CUSTOM: &str = "application/vnd.openxmlformats-officedocument.custom-properties+xml";

fn make_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut c = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut c);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (k, v) in entries {
            zw.start_file(*k, opts).unwrap();
            zw.write_all(v).unwrap();
        }
        zw.finish().unwrap();
    }
    c.into_inner()
}

fn read_file_zip_str(path: &std::path::Path, entry: &str) -> String {
    let mut z = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut out = String::new();
    z.by_name(entry).unwrap().read_to_string(&mut out).unwrap();
    out
}

fn make_doc(id: &str, style: &StyleProfile, text: &str) -> DocDocument {
    DocDocument {
        id: id.to_string(),
        title: "Redline Zones Doc".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p-main".to_string(),
            layout_ref: None,
            runs: vec![TextRun {
                field_ref: None,
                math: None,
                text: text.to_string(),
                bold: None,
                italic: None,
                underline: None,
                superscript: None,
                typography: None,
                code: None,
                color: None,
            }],
            indent: None,
            align: None,
        }],
        updated_at: "2026-12-06T00:00:00Z".to_string(),
    }
}

fn build_zone_test_dotx(style: &StyleProfile) -> Vec<u8> {
    let png = STANDARD.decode(TINY_PNG_B64).unwrap();
    let body = "<w:p><w:r><w:t>FIXED_REDHEAD {{project_name}}</w:t></w:r></w:p>\
<w:p><w:r><mc:AlternateContent><mc:Choice Requires=\"wps\">\
<w:drawing><wp:inline><wp:docPr id=\"900\" name=\"ChoiceBox\"/><a:graphic><a:graphicData><w:txbxContent>\
<w:sdt><w:sdtPr><w:id w:val=\"950\"/></w:sdtPr><w:sdtContent><w:p><w:ins w:id=\"980\" w:author=\"Tpl\" w:date=\"2026-01-01T00:00:00Z\"><w:r><w:t>BOX</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt>\
</w:txbxContent></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r></w:p>\
<w:p><w:pPr><w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId4\"/></w:sectPr></w:pPr></w:p>\
<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>\
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>FIXED_SIGNOFF_TABLE {{sign_org}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>\
<w:sectPr/>";
    let doc_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:document xmlns:w=\"{W_NS}\" xmlns:r=\"{R_NS}\" xmlns:wp=\"{WP_NS}\" xmlns:a=\"{A_NS}\" xmlns:pic=\"{PIC_NS}\" xmlns:mc=\"{MC_NS}\" mc:Ignorable=\"w14\">\
<w:background w:color=\"A0DDEE\"/><w:body>{body}</w:body></w:document>"
    );
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
<Relationship Id=\"rId4\" Type=\"{REL_HEADER}\" Target=\"header1.xml\"/>\
</Relationships>"
    );
    let hdr_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_IMAGE}\" Target=\"media/hdr_logo.png\"/>\
</Relationships>"
    );
    let hdr_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:hdr xmlns:w=\"{W_NS}\" xmlns:r=\"{R_NS}\" xmlns:wp=\"{WP_NS}\" xmlns:a=\"{A_NS}\" xmlns:pic=\"{PIC_NS}\">\
<w:p><w:r><w:t>HDR_TITLE {{{{project_name}}}}</w:t></w:r>\
<w:r><w:drawing><wp:inline><wp:docPr id=\"905\" name=\"HdrImg\"/>\
<a:graphic><a:graphicData><pic:pic><pic:nvPicPr><pic:cNvPr id=\"906\" name=\"l.png\"/><pic:cNvPicPr/></pic:nvPicPr>\
<pic:blipFill><a:blip r:embed=\"rId1\"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic>\
</wp:inline></w:drawing></w:r></w:p></w:hdr>"
    );
    let root_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_DOC}\" Target=\"word/document.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_CUSTOM}\" Target=\"docProps/custom.xml\"/>\
</Relationships>"
    );
    let custom_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" \
xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\">\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"3\" name=\"LegacyClient\"><vt:lpwstr>KeepMe</vt:lpwstr></property>\
</Properties>";
    let ct = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Types xmlns=\"{PKG_CT_NS}\">\
<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
<Default Extension=\"xml\" ContentType=\"application/xml\"/>\
<Default Extension=\"png\" ContentType=\"image/png\"/>\
<Override PartName=\"/word/document.xml\" ContentType=\"{CT_DOC}\"/>\
<Override PartName=\"/word/styles.xml\" ContentType=\"{CT_STYLES}\"/>\
<Override PartName=\"/word/settings.xml\" ContentType=\"{CT_SETTINGS}\"/>\
<Override PartName=\"/word/numbering.xml\" ContentType=\"{CT_NUM}\"/>\
<Override PartName=\"/word/header1.xml\" ContentType=\"{CT_HDR}\"/>\
<Override PartName=\"/docProps/custom.xml\" ContentType=\"{CT_CUSTOM}\"/>\
</Types>"
    );
    let styles = b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style></w:styles>";
    let settings = b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>";
    let numbering = b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:numbering xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>";

    let raw = make_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", root_rels.as_bytes()),
        ("docProps/custom.xml", custom_xml.as_bytes()),
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/_rels/header1.xml.rels", hdr_rels.as_bytes()),
        ("word/header1.xml", hdr_xml.as_bytes()),
        ("word/media/hdr_logo.png", &png),
        ("word/styles.xml", styles),
        ("word/settings.xml", settings),
        ("word/numbering.xml", numbering),
    ]);
    let shell = extract_and_sanitize_dotx_bytes(&raw, SlotExtractionRequest::AutoStrict).unwrap();
    write_sanitized_dotx_bytes(
        &shell,
        &crate::models::DotxMetadata {
            template_id: "zone-redline".to_string(),
            shell_hash: "deadbeef".to_string(),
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
    .unwrap()
}

fn collect_track_ids(xml: &str) -> Vec<u64> {
    let mut r = Reader::from_str(xml);
    let mut ids = Vec::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let loc = qn
                    .as_ref()
                    .rsplit(|b| *b == b':')
                    .next()
                    .unwrap_or(qn.as_ref());
                if loc == b"ins" || loc == b"del" {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"w:id" || attr.key.as_ref() == b"id" {
                            if let Ok(s) = attr.unescape_value() {
                                if let Ok(v) = s.trim().parse::<u64>() {
                                    ids.push(v);
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

#[test]
fn redline_4zone_isolation_policies_ids_part_rels_and_custom_xml() {
    let dir = TempTestDir::new("onedoc_redline_zones");
    let style = preset_gov_gbt9704();
    let dotx = build_zone_test_dotx(&style);
    let base_doc = make_doc("base", &style, "Original editable paragraph content.");
    let prop_doc = make_doc("prop", &style, "Revised editable paragraph content.");

    let mut base_fields = BTreeMap::new();
    base_fields.insert("project_name".to_string(), "Alpha Project".to_string());
    base_fields.insert("sign_org".to_string(), "Base Seal Corp".to_string());
    let mut prop_fields = BTreeMap::new();
    prop_fields.insert("project_name".to_string(), "Beta Project".to_string());
    prop_fields.insert("sign_org".to_string(), "Proposed Seal Corp".to_string());

    // 1. UseProposed policy: prefix/suffix updated cleanly without Track Changes, editable diffed, part_rels & media preserved.
    let out_prop = dir.path().join("redline_use_proposed.docx");
    export_docx_redline_with_shell_and_options(
        &base_doc,
        &prop_doc,
        &style,
        &out_prop.to_string_lossy(),
        Some("Reviewer".to_string()),
        None,
        Some(&dotx),
        RedlineExportOptions {
            field_output_mode: FieldOutputMode::NativeDocProperty,
            field_values: prop_fields.clone(),
            base_field_values: Some(base_fields.clone()),
            fixed_zone_policy: FixedZoneRedlinePolicy::UseProposed,
            heading_numbering_mode: None,
        },
    )
    .expect("export UseProposed redline");

    let mut zip_prop = ZipArchive::new(File::open(&out_prop).unwrap()).unwrap();
    let referenced = assert_redline_part_references_closed(&mut zip_prop, "use_proposed");
    let header_joined: String = referenced
        .iter()
        .filter(|s| s.contains("HDR_TITLE"))
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(header_joined.contains("Beta Project"));
    assert!(
        zip_prop.by_name("word/_rels/header2.xml.rels").is_ok()
            || zip_prop.by_name("word/_rels/header1_1.xml.rels").is_ok(),
        "modified header copied from proposed must carry its part_rels cleanly"
    );
    assert!(zip_prop.by_name("word/media/hdr_logo.png").is_ok());
    assert!((0..zip_prop.len()).all(|i| !zip_prop
        .name_for_index(i)
        .unwrap()
        .to_ascii_lowercase()
        .starts_with("customxml/")));

    let doc_prop = read_file_zip_str(&out_prop, "word/document.xml");
    assert_eq!(doc_prop.matches("<w:background").count(), 1);
    assert!(doc_prop.contains(r#"<w:background w:color="A0DDEE"/><w:body>"#));
    assert_eq!(doc_prop.matches("FIXED_REDHEAD").count(), 1);
    assert_eq!(doc_prop.matches("FIXED_SIGNOFF_TABLE").count(), 1);
    assert!(doc_prop.contains("Beta Project"));
    assert!(doc_prop.contains("Proposed Seal Corp"));
    assert!(!doc_prop.contains("Base Seal Corp"));
    let before_editable = doc_prop.split("<w:p><w:pPr><w:pStyle").next().unwrap();
    let suffix_slice = doc_prop.split("FIXED_SIGNOFF_TABLE").nth(1).unwrap();
    assert!(
        !before_editable.contains("<w:ins ")
            && !before_editable.contains("<w:del ")
            && !before_editable.contains("<w:delText"),
        "fixed prefix must not receive Track Changes: {before_editable}"
    );
    assert!(
        !suffix_slice.contains("<w:ins ")
            && !suffix_slice.contains("<w:del ")
            && !suffix_slice.contains("<w:delText"),
        "fixed suffix must not receive Track Changes: {suffix_slice}"
    );
    assert!(doc_prop.contains("<w:del ") && doc_prop.contains("<w:ins "));

    // All newly created Track Changes IDs (for Reviewer) must be strictly above max shell ID (950) with zero duplicates.
    let ids = collect_track_ids(&doc_prop);
    let mut seen = HashSet::new();
    for id in &ids {
        assert!(seen.insert(*id), "duplicate track change id {id}");
        assert!(*id >= 951, "unexpected colliding track change id {id}");
    }
    assert!(!ids.is_empty());

    let custom_prop = read_file_zip_str(&out_prop, "docProps/custom.xml");
    assert!(custom_prop.contains("Beta Project"));
    assert!(!custom_prop.contains("KeepMe"));
    assert!(!custom_prop.contains("LegacyClient"));
    assert!(!custom_prop.contains("onedocTemplateId"));
    assert!(!custom_prop.contains("shellHash"));

    // 2. UseBase policy with StaticPlainText: base prefix/suffix preserved cleanly, fields unlinked,
    // and clean template has no unrelated custom.xml props so docProps/custom.xml is omitted.
    let out_base = dir.path().join("redline_use_base.docx");
    export_docx_redline_with_shell_and_options(
        &base_doc,
        &prop_doc,
        &style,
        &out_base.to_string_lossy(),
        Some("Reviewer".to_string()),
        None,
        Some(&dotx),
        RedlineExportOptions {
            field_output_mode: FieldOutputMode::StaticPlainText,
            field_values: prop_fields.clone(),
            base_field_values: Some(base_fields.clone()),
            fixed_zone_policy: FixedZoneRedlinePolicy::UseBase,
            heading_numbering_mode: None,
        },
    )
    .expect("export UseBase static redline");

    let mut zip_base = ZipArchive::new(File::open(&out_base).unwrap()).unwrap();
    assert_redline_part_references_closed(&mut zip_base, "use_base");
    let doc_base = read_file_zip_str(&out_base, "word/document.xml");
    assert!(doc_base.contains(r#"<w:background w:color="A0DDEE"/><w:body>"#));
    assert!(doc_base.contains("Alpha Project"));
    assert!(doc_base.contains("Base Seal Corp"));
    assert!(!doc_base.contains("Proposed Seal Corp"));
    assert!(!doc_base.contains("w:fldChar"));
    assert!(doc_base.contains("<w:del ") && doc_base.contains("<w:ins "));
    assert!((0..zip_base.len()).all(|i| zip_base.name_for_index(i) != Some("docProps/custom.xml")));

    // 2a. Legacy already-embedded .od shell carrying non-OneDoc foreign props preserves them
    // across redline StaticPlainText while stripping onedoc* internal properties.
    let legacy_dotx = {
        let mut z = ZipArchive::new(Cursor::new(&dotx)).unwrap();
        let mut items: Vec<(String, Vec<u8>)> = Vec::new();
        for i in 0..z.len() {
            let mut f = z.by_index(i).unwrap();
            let name = f.name().to_string();
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).unwrap();
            if name == "docProps/custom.xml" {
                buf = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" \
xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\">\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"2\" name=\"LegacyClient\"><vt:lpwstr>KeepMe</vt:lpwstr></property>\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"3\" name=\"onedocTemplateId\"><vt:lpwstr>zone-redline</vt:lpwstr></property>\
<property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"4\" name=\"shellHash\"><vt:lpwstr>deadbeef</vt:lpwstr></property>\
</Properties>"
                    .as_bytes()
                    .to_vec();
            }
            items.push((name, buf));
        }
        let refs: Vec<(&str, &[u8])> = items
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_slice()))
            .collect();
        make_zip_bytes(&refs)
    };
    let out_legacy_base = dir.path().join("redline_legacy_use_base.docx");
    export_docx_redline_with_shell_and_options(
        &base_doc,
        &prop_doc,
        &style,
        &out_legacy_base.to_string_lossy(),
        Some("Reviewer".to_string()),
        None,
        Some(&legacy_dotx),
        RedlineExportOptions {
            field_output_mode: FieldOutputMode::StaticPlainText,
            field_values: prop_fields.clone(),
            base_field_values: Some(base_fields.clone()),
            fixed_zone_policy: FixedZoneRedlinePolicy::UseBase,
            heading_numbering_mode: None,
        },
    )
    .expect("export legacy UseBase static redline");
    let custom_base = read_file_zip_str(&out_legacy_base, "docProps/custom.xml");
    assert!(custom_base.contains("KeepMe"));
    assert!(!custom_base.contains("onedocTemplateId"));
    assert!(!custom_base.contains("shellHash"));

    // 2b. UseBase policy with NativeDocProperty: custom.xml carries base DOCPROPERTY values.
    let out_base_native = dir.path().join("redline_use_base_native.docx");
    export_docx_redline_with_shell_and_options(
        &base_doc,
        &prop_doc,
        &style,
        &out_base_native.to_string_lossy(),
        Some("Reviewer".to_string()),
        None,
        Some(&dotx),
        RedlineExportOptions {
            field_output_mode: FieldOutputMode::NativeDocProperty,
            field_values: prop_fields,
            base_field_values: Some(base_fields),
            fixed_zone_policy: FixedZoneRedlinePolicy::UseBase,
            heading_numbering_mode: None,
        },
    )
    .expect("export UseBase native redline");
    let custom_base_native = read_file_zip_str(&out_base_native, "docProps/custom.xml");
    assert!(custom_base_native.contains("Alpha Project"));
    assert!(!custom_base_native.contains("onedocTemplateId"));

    // 3. BuiltinShell fallback parity: clean 2-zone diff without customXml or docProps/custom.xml.
    let out_builtin = dir.path().join("redline_builtin.docx");
    export_docx_redline(
        &base_doc,
        &prop_doc,
        &style,
        &out_builtin.to_string_lossy(),
        None,
        None,
    )
    .expect("export BuiltinShell redline");
    let zip_builtin = ZipArchive::new(File::open(&out_builtin).unwrap()).unwrap();
    assert!((0..zip_builtin.len())
        .all(|i| zip_builtin.name_for_index(i) != Some("docProps/custom.xml")));
    let builtin_xml = read_file_zip_str(&out_builtin, "word/document.xml");
    assert!(!builtin_xml.contains("<w:background"));
    assert!(builtin_xml.contains("<w:del") && builtin_xml.contains("<w:ins"));
}

fn plain_run(text: &str) -> TextRun {
    TextRun {
        field_ref: None,
        math: None,
        text: text.to_string(),
        bold: None,
        italic: None,
        underline: None,
        superscript: None,
        typography: None,
        code: None,
        color: None,
    }
}

#[test]
fn redline_editable_unchanged_added_deleted_modified_with_prefix_shift() {
    let dir = TempTestDir::new("onedoc_redline_all_branches");
    let style = preset_gov_gbt9704();
    let dotx = build_zone_test_dotx(&style);

    let base_doc = DocDocument {
        id: "base-branches".to_string(),
        title: "Branches Redline".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        blocks: vec![
            DocBlock::Heading {
                id: "h-keep".to_string(),
                level: 1,
                text: "Kept Section Heading".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(false),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-del".to_string(),
                layout_ref: None,
                runs: vec![plain_run("Removed legacy obligation clause.")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-mod".to_string(),
                layout_ref: None,
                runs: vec![plain_run("Original threshold value 10 days.")],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "list-keep".to_string(),
                ordered: true,
                items: vec![
                    vec![plain_run("Unchanged trailing item alpha")],
                    vec![plain_run("Unchanged trailing item beta")],
                ],
            },
        ],
        updated_at: "2026-12-06T00:00:00Z".to_string(),
    };
    let prop_doc = DocDocument {
        id: "prop-branches".to_string(),
        title: "Branches Redline".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        blocks: vec![
            DocBlock::Heading {
                id: "h-keep".to_string(),
                level: 1,
                text: "Kept Section Heading".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(false),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-mod".to_string(),
                layout_ref: None,
                runs: vec![plain_run("Revised threshold value 25 days.")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-add".to_string(),
                layout_ref: None,
                runs: vec![plain_run("Newly added compliance warranty.")],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "list-keep".to_string(),
                ordered: true,
                items: vec![
                    vec![plain_run("Unchanged trailing item alpha")],
                    vec![plain_run("Unchanged trailing item beta")],
                ],
            },
        ],
        updated_at: "2026-12-06T00:01:00Z".to_string(),
    };

    let mut fields = BTreeMap::new();
    fields.insert("project_name".to_string(), "Gamma Contract".to_string());
    fields.insert("sign_org".to_string(), "Gamma Signoff Org".to_string());
    let out_path = dir.path().join("all_branches_redline.docx");
    export_docx_redline_with_shell_and_options(
        &base_doc,
        &prop_doc,
        &style,
        &out_path.to_string_lossy(),
        Some("Auditor".to_string()),
        None,
        Some(&dotx),
        RedlineExportOptions {
            field_output_mode: FieldOutputMode::NativeDocProperty,
            field_values: fields,
            base_field_values: None,
            fixed_zone_policy: FixedZoneRedlinePolicy::UseProposed,
            heading_numbering_mode: None,
        },
    )
    .expect("export multi-branch 4-zone redline");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    assert_redline_part_references_closed(&mut zip, "all_branches");
    let doc_xml = read_file_zip_str(&out_path, "word/document.xml");

    assert_eq!(doc_xml.matches("FIXED_REDHEAD").count(), 1);
    assert_eq!(doc_xml.matches("FIXED_SIGNOFF_TABLE").count(), 1);
    assert!(doc_xml.contains("Gamma Contract"));
    assert!(doc_xml.contains("Gamma Signoff Org"));

    // Prefix and suffix stay clean without Track Changes while editable blocks cover Unchanged, Deleted, Modified, Added, and trailing shifted Unchanged list.
    let before_heading = doc_xml.split("Kept Section Heading").next().unwrap();
    assert!(!before_heading.contains("<w:ins ") && !before_heading.contains("<w:del "));
    let suffix_part = doc_xml.split("FIXED_SIGNOFF_TABLE").nth(1).unwrap();
    assert!(!suffix_part.contains("<w:ins ") && !suffix_part.contains("<w:del "));

    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">Removed legacy obligation clause."));
    assert!(doc_xml.contains("Newly added compliance warranty."));
    assert!(doc_xml.contains("Original"));
    assert!(doc_xml.contains("Revised"));
    assert!(doc_xml.contains("Unchanged trailing item alpha"));
    assert!(doc_xml.contains("Unchanged trailing item beta"));
    assert!(!doc_xml.contains("Unchanged trailing item alpha</w:t></w:r></w:ins>"));
}
