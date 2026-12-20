use super::helpers::{assert_all_xml_valid, read_zip_string, write_test_dotx, TINY_PNG_B64};
use crate::docx_compiler::{
    compile_docx_with_native_shell_and_ledger_with_options,
    compile_docx_with_native_shell_and_options, FieldOutputMode, NativeShellCompileOptions,
};
use crate::docx_inspector::import_or_refresh_dotx_package;
use crate::models::{DocBlock, DocDocument, StyleProfile, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read};
use zip::{CompressionMethod, ZipArchive};

pub(super) const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const MC_NS: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const PKG_CT_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
pub(super) const PKG_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_DOC: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
pub(super) const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
pub(super) const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
pub(super) const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
pub(super) const REL_HEADER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const REL_FOOTER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
const REL_IMAGE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const REL_CUSTOM: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const CT_DOC: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const CT_STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const CT_NUM: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
pub(super) const CT_HDR: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const CT_FTR: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const CT_CUSTOM: &str = "application/vnd.openxmlformats-officedocument.custom-properties+xml";

fn local_name(raw: &[u8]) -> &[u8] {
    raw.rsplit(|b| *b == b':').next().unwrap_or(raw)
}

fn attr_of(e: &quick_xml::events::BytesStart<'_>, target: &str) -> Option<String> {
    e.attributes().flatten().find_map(|a| {
        if a.key.as_ref() == target.as_bytes() {
            a.unescape_value().ok().map(|s| s.into_owned())
        } else {
            None
        }
    })
}

pub(super) fn make_doc(style: &StyleProfile, blocks: Vec<DocBlock>) -> DocDocument {
    DocDocument {
        id: "slot-test-doc".to_string(),
        title: "Main Title".to_string(),
        style_profile_id: style.id.clone(),
        blocks,
        fields: None,
        updated_at: "2026-12-06T00:00:00Z".to_string(),
    }
}

pub(super) fn para_block(id: &str, text: &str) -> DocBlock {
    DocBlock::Paragraph {
        artwork: None,
        layout_ref: None,
        id: id.to_string(),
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
    }
}

pub(super) fn wrap_document_xml(body_inner: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:document xmlns:w=\"{W_NS}\" xmlns:r=\"{R_NS}\" xmlns:wp=\"{WP_NS}\" \
xmlns:a=\"{A_NS}\" xmlns:pic=\"{PIC_NS}\" xmlns:mc=\"{MC_NS}\" mc:Ignorable=\"w14\">\
<w:body>{body_inner}</w:body></w:document>"
    )
}

pub(super) fn minimal_styles_xml() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
</w:styles>"#
}

pub(super) fn minimal_settings_xml() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#
}

pub(super) fn minimal_numbering_xml() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>"#
}

pub(super) fn minimal_root_rels_xml(with_custom: bool) -> String {
    let custom = if with_custom {
        format!("<Relationship Id=\"rId2\" Type=\"{REL_CUSTOM}\" Target=\"docProps/custom.xml\"/>")
    } else {
        String::new()
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_DOC}\" Target=\"word/document.xml\"/>{custom}</Relationships>"
    )
}

pub(super) fn build_content_types_xml(
    extras: &[(&str, &str)],
    has_png: bool,
    has_custom: bool,
) -> String {
    let png_def = if has_png {
        "<Default Extension=\"png\" ContentType=\"image/png\"/>"
    } else {
        ""
    };
    let custom_ov = if has_custom {
        format!("<Override PartName=\"/docProps/custom.xml\" ContentType=\"{CT_CUSTOM}\"/>")
    } else {
        String::new()
    };
    let extra_ovs: String = extras
        .iter()
        .map(|(p, c)| format!("<Override PartName=\"{p}\" ContentType=\"{c}\"/>"))
        .collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Types xmlns=\"{PKG_CT_NS}\">\
<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
<Default Extension=\"xml\" ContentType=\"application/xml\"/>{png_def}\
<Override PartName=\"/word/document.xml\" ContentType=\"{CT_DOC}\"/>\
<Override PartName=\"/word/styles.xml\" ContentType=\"{CT_STYLES}\"/>\
<Override PartName=\"/word/settings.xml\" ContentType=\"{CT_SETTINGS}\"/>\
<Override PartName=\"/word/numbering.xml\" ContentType=\"{CT_NUM}\"/>\
{extra_ovs}{custom_ov}</Types>"
    )
}

fn normalize_zip_rel(source_zip_path: &str, target: &str) -> String {
    let raw = if let Some(abs) = target.strip_prefix('/') {
        abs.to_string()
    } else {
        let base_dir = source_zip_path
            .rsplit_once('/')
            .map(|(d, _)| d)
            .unwrap_or("");
        if base_dir.is_empty() {
            target.to_string()
        } else {
            format!("{base_dir}/{target}")
        }
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg);
        }
    }
    stack.join("/")
}

fn parse_rels_pairs(xml: &str) -> Vec<(String, String, String, Option<String>)> {
    let mut r = Reader::from_str(xml);
    let mut out = Vec::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == b"Relationship" {
                    out.push((
                        attr_of(e, "Id").unwrap_or_default(),
                        attr_of(e, "Type").unwrap_or_default(),
                        attr_of(e, "Target").unwrap_or_default(),
                        attr_of(e, "TargetMode"),
                    ));
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

fn collect_xml_rids_and_ids(xml: &str) -> (Vec<String>, Vec<String>, Vec<String>, Vec<String>) {
    let mut r = Reader::from_str(xml);
    let mut rids = Vec::new();
    let mut doc_prs = Vec::new();
    let mut bms = Vec::new();
    let mut track_ids = Vec::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let loc = local_name(qn.as_ref());
                for attr in e.attributes().flatten() {
                    let key = attr.key.as_ref();
                    if key == b"r:id" || key == b"r:embed" || key == b"r:link" {
                        if let Ok(v) = attr.unescape_value() {
                            rids.push(v.into_owned());
                        }
                    }
                }
                match loc {
                    b"docPr" => {
                        if let Some(id) = attr_of(e, "id") {
                            doc_prs.push(id);
                        }
                    }
                    b"bookmarkStart" => {
                        if let Some(id) = attr_of(e, "w:id").or_else(|| attr_of(e, "id")) {
                            bms.push(id);
                        }
                    }
                    b"ins" | b"del" => {
                        if let Some(id) = attr_of(e, "w:id").or_else(|| attr_of(e, "id")) {
                            track_ids.push(id);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (rids, doc_prs, bms, track_ids)
}

pub(super) fn assert_valid_opc_package(docx_bytes: &[u8]) {
    let mut zip = ZipArchive::new(Cursor::new(docx_bytes.to_vec())).expect("open compiled zip");
    assert_all_xml_valid(&mut zip);

    let mut names = HashSet::new();
    for idx in 0..zip.len() {
        let name = zip.by_index(idx).unwrap().name().to_string();
        assert!(
            !name.to_ascii_lowercase().starts_with("customxml/"),
            "customXml part leaked into deliverable: {name}"
        );
        names.insert(name);
    }

    let ct_xml = read_zip_string(&mut zip, "[Content_Types].xml");
    assert!(!ct_xml.to_ascii_lowercase().contains("customxml"));
    let has_custom = names.contains("docProps/custom.xml");
    assert_eq!(ct_xml.contains("/docProps/custom.xml"), has_custom);

    let root_rels_xml = read_zip_string(&mut zip, "_rels/.rels");
    assert!(!root_rels_xml.to_ascii_lowercase().contains("customxml"));
    let root_rels = parse_rels_pairs(&root_rels_xml);
    assert_eq!(
        root_rels
            .iter()
            .any(|(_, rt, tg, _)| rt == REL_CUSTOM && tg == "docProps/custom.xml"),
        has_custom
    );
    for (_, _, target, mode) in root_rels {
        if mode.as_deref() != Some("External") {
            let resolved = normalize_zip_rel("", &target);
            assert!(
                names.contains(&resolved),
                "dangling root rel target: {resolved}"
            );
        }
    }

    let all_rels: Vec<String> = names
        .iter()
        .filter(|n| n.starts_with("word/_rels/") && n.ends_with(".rels"))
        .cloned()
        .collect();
    let mut rel_ids_by_owner: HashMap<String, HashSet<String>> = HashMap::new();
    for rels_path in all_rels {
        let owner = rels_path
            .replacen("word/_rels/", "word/", 1)
            .strip_suffix(".rels")
            .unwrap()
            .to_string();
        let xml = read_zip_string(&mut zip, &rels_path);
        assert!(!xml.to_ascii_lowercase().contains("customxml"));
        let mut ids = HashSet::new();
        for (id, _, target, mode) in parse_rels_pairs(&xml) {
            ids.insert(id);
            if mode.as_deref() != Some("External") {
                let resolved = normalize_zip_rel(&owner, &target);
                assert!(
                    names.contains(&resolved),
                    "dangling rel in {rels_path}: {target} -> {resolved}"
                );
            }
        }
        rel_ids_by_owner.insert(owner, ids);
    }

    let mut seen_doc_prs = HashSet::new();
    let mut seen_bms = HashSet::new();
    let mut seen_tracks = HashSet::new();
    let xml_parts: Vec<String> = names
        .iter()
        .filter(|n| n.starts_with("word/") && n.ends_with(".xml"))
        .cloned()
        .collect();
    for part in xml_parts {
        let xml = read_zip_string(&mut zip, &part);
        let (rids, doc_prs, bms, tracks) = collect_xml_rids_and_ids(&xml);
        if !rids.is_empty() {
            let valid_ids = rel_ids_by_owner
                .get(&part)
                .unwrap_or_else(|| panic!("missing .rels for {part} containing rIds {rids:?}"));
            for rid in rids {
                assert!(valid_ids.contains(&rid), "dangling {rid} in {part}");
            }
        }
        for id in doc_prs {
            assert!(
                seen_doc_prs.insert(id.clone()),
                "duplicate wp:docPr/@id={id}"
            );
        }
        for id in bms {
            assert!(
                seen_bms.insert(id.clone()),
                "duplicate bookmarkStart/@w:id={id}"
            );
        }
        for id in tracks {
            assert!(
                seen_tracks.insert(id.clone()),
                "duplicate ins/del/@w:id={id}"
            );
        }
    }
}

pub(super) fn read_docx_part(bytes: &[u8], entry: &str) -> String {
    let mut z = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut out = String::new();
    z.by_name(entry).unwrap().read_to_string(&mut out).unwrap();
    out
}

#[test]
fn t1_8section_bid_shell_slot_inheritance_and_anti_bleed() {
    let png = STANDARD.decode(TINY_PNG_B64).unwrap();
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
<Relationship Id=\"rId10\" Type=\"{REL_HEADER}\" Target=\"header1.xml\"/>\
<Relationship Id=\"rId11\" Type=\"{REL_FOOTER}\" Target=\"footer1.xml\"/>\
<Relationship Id=\"rId12\" Type=\"{REL_HEADER}\" Target=\"header2.xml\"/>\
</Relationships>"
    );
    let hdr1_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_IMAGE}\" Target=\"media/cover_logo.png\"/>\
</Relationships>"
    );
    let hdr1_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:hdr xmlns:w=\"{W_NS}\" xmlns:r=\"{R_NS}\" xmlns:wp=\"{WP_NS}\" xmlns:a=\"{A_NS}\" xmlns:pic=\"{PIC_NS}\">\
<w:p><w:r><w:t>PREFIX_COVER_HDR {{{{bid_no}}}}</w:t></w:r>\
<w:r><w:drawing><wp:inline><wp:docPr id=\"7\" name=\"CoverLogo\"/>\
<a:graphic><a:graphicData><pic:pic><pic:nvPicPr><pic:cNvPr id=\"8\" name=\"c.png\"/><pic:cNvPicPr/></pic:nvPicPr>\
<pic:blipFill><a:blip r:embed=\"rId1\"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic>\
</wp:inline></w:drawing></w:r></w:p></w:hdr>"
    );
    let ftr1_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:ftr xmlns:w=\"{W_NS}\"><w:p><w:r><w:t>PREFIX_COVER_FTR</w:t></w:r></w:p></w:ftr>"
    );
    let hdr2_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:hdr xmlns:w=\"{W_NS}\"><w:p><w:r><w:t>SUFFIX_SCORING_HDR</w:t></w:r></w:p></w:hdr>"
    );

    let prefix_sect = "<w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId10\"/><w:footerReference w:type=\"default\" r:id=\"rId11\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr>";
    let slot_sect = "<w:sectPr><w:titlePg/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"2100\" w:right=\"1800\" w:bottom=\"1800\" w:left=\"1900\"/></w:sectPr>";
    let suffix_sect = "<w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId12\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1800\" w:bottom=\"1440\" w:left=\"1800\"/></w:sectPr>";
    let body = format!(
        "<w:p><w:r><w:t>BID_COVER_S1 {{{{project_name}}}}</w:t></w:r></w:p><w:p><w:pPr>{prefix_sect}</w:pPr></w:p>\
<w:p><w:r><w:t>BID_TOC_S2</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>\
<w:p><w:r><w:t>BID_INTRO_S3</w:t></w:r></w:p><w:p><w:pPr>{prefix_sect}</w:pPr></w:p>\
<w:p><w:r><w:t>{{{{body}}}}</w:t></w:r><w:pPr>{slot_sect}</w:pPr></w:p>\
<w:p><w:r><w:t>SUFFIX_FORM_S5</w:t></w:r></w:p><w:p><w:pPr>{suffix_sect}</w:pPr></w:p>\
<w:p><w:r><w:t>SUFFIX_FORM_S6</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>\
<w:p><w:r><w:t>SUFFIX_FORM_S7</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>\
<w:p><w:r><w:t>SUFFIX_FORM_S8_END</w:t></w:r></w:p>{suffix_sect}"
    );
    let ct = build_content_types_xml(
        &[
            ("/word/header1.xml", CT_HDR),
            ("/word/footer1.xml", CT_FTR),
            ("/word/header2.xml", CT_HDR),
        ],
        true,
        false,
    );
    let raw_zip = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", wrap_document_xml(&body).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/_rels/header1.xml.rels", hdr1_rels.as_bytes()),
        ("word/header1.xml", hdr1_xml.as_bytes()),
        ("word/footer1.xml", ftr1_xml.as_bytes()),
        ("word/header2.xml", hdr2_xml.as_bytes()),
        ("word/media/cover_logo.png", &png),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);

    let fallback_style = preset_gov_gbt9704();
    let (dotx_bytes, entry) =
        import_or_refresh_dotx_package(&raw_zip, &fallback_style, "bid-8sec", None, None, None)
            .expect("import 8-section bid dotx");
    let style = entry.profile.clone();
    assert_eq!(
        entry.slot_meta.as_ref().map(|m| m.slot_section_index),
        Some(3)
    );

    let doc = make_doc(
        &style,
        vec![
            para_block("p1", "Editable Chapter 1 Body"),
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: None,
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: None,
            },
            para_block("p2", "Editable Chapter 2 Body"),
        ],
    );
    let mut fields = BTreeMap::new();
    fields.insert(
        "project_name".to_string(),
        "Hangzhou Metro Line 12".to_string(),
    );
    fields.insert("bid_no".to_string(), "HZ-2026-08".to_string());
    let opts = NativeShellCompileOptions {
        heading_numbering_override: None,
        field_values: Some(&fields),
        field_output_mode: FieldOutputMode::NativeDocProperty,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let compiled =
        compile_docx_with_native_shell_and_options(&doc, &style, &dotx_bytes, None, None, &opts)
            .expect("compile 8-section bid");

    assert_valid_opc_package(&compiled);
    let doc_xml = read_docx_part(&compiled, "word/document.xml");
    assert_eq!(doc_xml.matches("BID_COVER_S1").count(), 1);
    assert_eq!(doc_xml.matches("SUFFIX_FORM_S8_END").count(), 1);
    assert!(doc_xml.contains("Hangzhou Metro Line 12"));
    assert!(doc_xml.contains("w:top=\"2100\""));
    assert!(doc_xml.contains("w:left=\"1900\""));
    assert!(doc_xml.contains("<w:pgNumType w:start=\"1\"/>"));

    // Editable section 0 break must contain explicit empty odHeader/odFooter anti-bleed refs.
    let rels_xml = read_docx_part(&compiled, "word/_rels/document.xml.rels");
    assert!(rels_xml.contains("odHeader"));
    assert!(rels_xml.contains("odFooter"));
    let hdr_out = read_docx_part(&compiled, "word/header1.xml");
    assert!(hdr_out.contains("HZ-2026-08"));
}

#[test]
fn t2_21section_textbox_grant_id_inventory_and_mc_fallback() {
    let mut sections_xml = String::new();
    for idx in 1..=9 {
        sections_xml.push_str(&format!(
            "<w:p><w:r><w:t>GRANT_PRE_{idx}</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>"
        ));
    }
    let textbox_para = "<w:p><w:r><mc:AlternateContent><mc:Choice Requires=\"wps\">\
<w:drawing><wp:anchor><wp:docPr id=\"410\" name=\"TxBoxChoice\"/>\
<a:graphic><a:graphicData><w:txbxContent>\
<w:p><w:bookmarkStart w:id=\"610\" w:name=\"BmChoice\"/><w:r><w:rPr><w:color w:val=\"1F4E79\"/></w:rPr>\
<w:t>{{grant_title}}</w:t></w:r><w:bookmarkEnd w:id=\"610\"/></w:p>\
</w:txbxContent></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>\
<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>\
<w:p><w:r><w:rPr><w:color w:val=\"1F4E79\"/></w:rPr><w:t>{{grant_title}}</w:t></w:r></w:p>\
</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>";
    let sdt_and_ins = "<w:sdt><w:sdtPr><w:id w:val=\"730\"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>SDT_POS</w:t></w:r></w:p></w:sdtContent></w:sdt>\
<w:sdt><w:sdtPr><w:id w:val=\"-1936506822\"/></w:sdtPr><w:sdtContent><w:p><w:ins w:id=\"805\" w:author=\"Tpl\" w:date=\"2026-01-01T00:00:00Z\"><w:r><w:t>REV</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt>";
    let mut suffix_secs = String::new();
    for idx in 11..=20 {
        suffix_secs.push_str(&format!(
            "<w:p><w:r><w:t>GRANT_SUF_{idx}</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>"
        ));
    }
    let body = format!(
        "{sections_xml}{textbox_para}{sdt_and_ins}\
<w:p><w:r><w:t>{{{{body}}}}</w:t></w:r><w:pPr><w:sectPr/></w:pPr></w:p>\
{suffix_secs}<w:p><w:r><w:t>GRANT_SUF_21</w:t></w:r></w:p><w:sectPr/>"
    );
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
<Relationship Id=\"rId4\" Type=\"{REL_FOOTER}\" Target=\"footer1.xml\"/>\
</Relationships>"
    );
    let ftr1 = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:ftr xmlns:w=\"{W_NS}\" xmlns:wp=\"{WP_NS}\" xmlns:pic=\"{PIC_NS}\" xmlns:a=\"{A_NS}\">\
<w:p><w:r><w:drawing><wp:inline><wp:docPr id=\"300\" name=\"FtrObj\"/>\
<a:graphic><a:graphicData><pic:pic><pic:nvPicPr><pic:cNvPr id=\"520\" name=\"f.png\"/><pic:cNvPicPr/></pic:nvPicPr>\
<pic:blipFill/><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:ftr>"
    );
    let ct = build_content_types_xml(&[("/word/footer1.xml", CT_FTR)], false, false);
    let raw_zip = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", wrap_document_xml(&body).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/footer1.xml", ftr1.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);

    let style = preset_gov_gbt9704();
    let (dotx_bytes, _) =
        import_or_refresh_dotx_package(&raw_zip, &style, "grant-21", None, None, None)
            .expect("import 21-sec grant");
    let png = STANDARD.decode(TINY_PNG_B64).unwrap();
    let mut assets = HashMap::new();
    assets.insert("assets/fig.png".to_string(), png);

    let doc = make_doc(
        &style,
        vec![
            para_block("p1", "Grant research plan"),
            DocBlock::Image {
                id: "img1".to_string(),
                src: "assets/fig.png".to_string(),
                alt: Some("Fig".to_string()),
                caption: None,
                width_mm: Some(60.0),
                layout: None,
                align: None,
            },
        ],
    );
    let mut fields = BTreeMap::new();
    fields.insert(
        "grant_title".to_string(),
        "National Key R&D 2026".to_string(),
    );
    let opts = NativeShellCompileOptions {
        heading_numbering_override: None,
        field_values: Some(&fields),
        field_output_mode: FieldOutputMode::NativeDocProperty,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let compiled = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &dotx_bytes,
        None,
        Some(&assets),
        &opts,
    )
    .expect("compile 21-sec grant");

    assert_valid_opc_package(&compiled);
    let doc_xml = read_docx_part(&compiled, "word/document.xml");
    assert_eq!(doc_xml.matches("National Key R&amp;D 2026").count(), 2);
    // template_pkg unwraps w:ins during import sanitization, leaving max scanned ID = 730 (sdtPr/w:id),
    // while ignoring negative -1936506822 -> body docPr ID starts strictly at 731.
    assert!(
        doc_xml.contains("wp:docPr id=\"731\""),
        "body docPr ID must exceed max(410,520,610,730): {doc_xml}"
    );

    // Also verify scan_shell_max_ids respects w:ins / w:del when present directly in shell XML parts.
    let ins_scan = crate::docx_compiler::scan_shell_max_ids(&[
        "<mc:AlternateContent><mc:Choice><w:ins w:id=\"805\"/></mc:Choice><mc:Fallback><w:del w:id=\"812\"/></mc:Fallback></mc:AlternateContent>",
    ]);
    assert_eq!(ins_scan.max_track_change_id, 812);
    assert_eq!(ins_scan.safe_next_object_id(), 813);
}

#[test]
fn t3_redhead_inline_suffix_and_standalone_break_no_blank_page() {
    let doc_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Relationships xmlns=\"{PKG_REL_NS}\">\
<Relationship Id=\"rId1\" Type=\"{REL_STYLES}\" Target=\"styles.xml\"/>\
<Relationship Id=\"rId2\" Type=\"{REL_SETTINGS}\" Target=\"settings.xml\"/>\
<Relationship Id=\"rId3\" Type=\"{REL_NUMBERING}\" Target=\"numbering.xml\"/>\
</Relationships>"
    );
    let ct = build_content_types_xml(&[], false, false);

    // Case A: Redhead prefix (no sectPr) + {{body}} + trailing signoff table (InlineFlow).
    let body_inline =
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>REDHEAD_UNIT</w:t></w:r></w:p></w:tc></w:tr></w:tbl>\
<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>\
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>SIGNOFF_SEAL_BLOCK</w:t></w:r></w:p></w:tc></w:tr></w:tbl>\
<w:sectPr><w:pgMar w:top=\"2098\" w:right=\"1474\" w:bottom=\"1985\" w:left=\"1588\"/></w:sectPr>";
    let raw_inline = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        (
            "word/document.xml",
            wrap_document_xml(body_inline).as_bytes(),
        ),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    let style = preset_gov_gbt9704();
    let (dotx_inline, _) =
        import_or_refresh_dotx_package(&raw_inline, &style, "redhead-inline", None, None, None)
            .expect("import redhead inline");
    let doc = make_doc(&style, vec![para_block("p1", "Notice body text")]);
    let opts = NativeShellCompileOptions::default();
    let (bytes_inline, ledger) = compile_docx_with_native_shell_and_ledger_with_options(
        &doc,
        &style,
        &dotx_inline,
        None,
        None,
        &opts,
    )
    .expect("compile inline redhead");
    assert_valid_opc_package(&bytes_inline);
    let xml_inline = read_docx_part(&bytes_inline, "word/document.xml");
    assert_eq!(
        xml_inline.matches("<w:sectPr").count(),
        1,
        "single inline flow section expected"
    );
    assert!(!xml_inline.contains("w:pgNumType w:start=\"1\""));
    assert_eq!(xml_inline.matches("REDHEAD_UNIT").count(), 1);
    assert_eq!(xml_inline.matches("SIGNOFF_SEAL_BLOCK").count(), 1);
    assert_eq!(ledger.zones.prefix_range, 0..1);
    assert_eq!(ledger.zones.editable_range, 1..2);
    assert_eq!(ledger.zones.suffix_range, 2..3);

    // Case B: Suffix starts with standalone empty break paragraph while slot has no inline sectPr.
    let body_t3 = "<w:p><w:r><w:t>COVER_PRE</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr></w:p>\
<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>\
<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:pPr></w:p>\
<w:p><w:r><w:t>SUFFIX_NEXT_PAGE</w:t></w:r></w:p><w:sectPr/>";
    let raw_t3 = write_test_dotx(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", wrap_document_xml(body_t3).as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    let (dotx_t3, _) =
        import_or_refresh_dotx_package(&raw_t3, &style, "t3-break", None, None, None)
            .expect("import t3 break");
    let bytes_t3 =
        compile_docx_with_native_shell_and_options(&doc, &style, &dotx_t3, None, None, &opts)
            .expect("compile t3");
    assert_valid_opc_package(&bytes_t3);
    let xml_t3 = read_docx_part(&bytes_t3, "word/document.xml");
    // Prefix break + updated single body->suffix break + trailing sectPr = 3 total sectPr, never 4.
    assert_eq!(
        xml_t3.matches("<w:sectPr").count(),
        3,
        "no duplicate break paragraph allowed: {xml_t3}"
    );
}
