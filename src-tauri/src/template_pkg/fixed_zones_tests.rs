use super::body_regions::SlotExtractionRequest;
use super::package::{read_dotx_entry_from_bytes, write_sanitized_dotx_bytes};
use super::sanitizer::{extract_and_sanitize_dotx_bytes, sanitize_dotx_bytes};
use super::shell_hash::compute_shell_hash;
use super::xml_meta::{
    build_custom_xml_parts, derive_custom_xml_item_id, scan_custom_xml_with_item_id,
};
use super::{ONEDOC_META_VERSION, ONEDOC_TEMPLATE_NS, ONEDOC_TEMPLATE_NS_V1};
use crate::common::zip_guard::SafeZipEntry;
use crate::models::{
    DotxMetadata, DotxRoleMap, TemplateFieldLocation, TemplateSlotFlowMode, TemplateSlotKind,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn png_bytes() -> Vec<u8> {
    STANDARD.decode(TINY_PNG_B64).unwrap()
}

fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
    }
    cursor.into_inner()
}

fn read_zip_text(bytes: &[u8], name: &str) -> String {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut s = String::new();
    zip.by_name(name).unwrap().read_to_string(&mut s).unwrap();
    s
}

fn minimal_styles() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#
}

fn sample_profile() -> crate::models::StyleProfile {
    serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap()
}

fn wrap_doc(body_inner: &str) -> Vec<u8> {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
        xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
        xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" \
        xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
        xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
        xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\" \
        xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\" \
        xmlns:dgm=\"http://schemas.openxmlformats.org/drawingml/2006/diagram\" \
        xmlns:v=\"urn:schemas-microsoft-com:vml\" \
        xmlns:o=\"urn:schemas-microsoft-com:office:office\">\
        <w:body>{body_inner}</w:body></w:document>"
    )
    .into_bytes()
}

#[test]
fn test_e04_t02_heavy_multisection_roundtrip_preserves_prefix_suffix_and_prunes_slot_media() {
    let img = png_bytes();
    let doc = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>封面标题：{{ProjectName}}</w:t></w:r></w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{ClientName}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        r#"<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdCoverImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#,
        r#"<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>{{BoxField}}</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>{{BoxField}}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>"#,
        r#"<w:p><w:r><w:t>示例正文待替换</w:t></w:r><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdSlotOnlyImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>签署单位：{{SignOrg}}</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>"#
    ));
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rIdCoverImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/cover.png"/>
  <Relationship Id="rIdSlotOnlyImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/slot_only.png"/>
</Relationships>"#;
    let hdr_xml = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{HeaderCode}}</w:t></w:r></w:p></w:hdr>"#;

    let pkg = make_zip(&[
        ("word/document.xml", &doc),
        ("word/styles.xml", minimal_styles()),
        ("word/header1.xml", hdr_xml),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/media/cover.png", &img),
        ("word/media/slot_only.png", &img),
    ]);

    let shell = extract_and_sanitize_dotx_bytes(
        &pkg,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 5,
            end_child_idx_exclusive: 6,
        },
    )
    .expect("UserTopLevelRange extraction");

    assert_eq!(shell.slot_meta.kind, TemplateSlotKind::UserSelectedRange);
    assert!(shell.slot_meta.has_prefix);
    assert!(shell.slot_meta.has_suffix);
    assert_eq!(shell.slot_meta.slot_section_index, 1);
    assert_eq!(
        shell.slot_meta.prefix_flow,
        Some(TemplateSlotFlowMode::IndependentPage)
    );
    assert_eq!(
        shell.slot_meta.suffix_flow,
        Some(TemplateSlotFlowMode::InlineFlow)
    );
    assert!(shell.prefix_xml.contains("封面标题"));
    assert!(shell.suffix_xml.contains("签署单位"));
    assert!(!shell.prefix_xml.contains("示例正文待替换"));
    assert!(shell.media.contains_key("word/media/cover.png"));
    assert!(!shell.media.contains_key("word/media/slot_only.png"));

    let hash1 = compute_shell_hash(&shell);
    let meta = DotxMetadata {
        template_id: "tpl-heavy-01".to_string(),
        shell_hash: hash1.clone(),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: sample_profile(),
        role_map: DotxRoleMap::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: Some(shell.fields.clone()),
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let written = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let written_doc = read_zip_text(&written, "word/document.xml");
    assert!(written_doc.contains("<w:tag w:val=\"od:body\"/>"));
    assert!(written_doc.contains("封面标题"));
    assert!(written_doc.contains("签署单位"));

    let reread = sanitize_dotx_bytes(&written).unwrap();
    assert_eq!(reread.slot_meta.kind, TemplateSlotKind::BodyTag);
    assert_eq!(compute_shell_hash(&reread), hash1);
    let entry = read_dotx_entry_from_bytes(&written).unwrap();
    assert_eq!(entry.shell_refreshed, None);
    assert_eq!(
        entry.slot_meta.as_ref().unwrap().kind,
        TemplateSlotKind::UserSelectedRange
    );
}

#[test]
fn test_e04_t02_slot_errors_invalid_nesting_duplicates_autostrict_and_cut_boundaries() {
    // 1. Nested inside table cell / textbox / non-od:body sdt
    for bad_body in [
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr/>"#,
        r#"<w:p><w:r><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></w:r></w:p><w:sectPr/>"#,
        r#"<w:sdt><w:sdtPr><w:tag w:val="other"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sectPr/>"#,
        r#"<w:tbl><w:tr><w:tc><w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt></w:tc></w:tr></w:tbl><w:sectPr/>"#,
        r#"<w:p><w:r><w:t>前缀 {{body}}</w:t></w:r></w:p><w:sectPr/>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt><w:sectPr/>"#,
    ] {
        let pkg = make_zip(&[("word/document.xml", &wrap_doc(bad_body))]);
        assert!(
            sanitize_dotx_bytes(&pkg).is_err(),
            "expected error for {bad_body}"
        );
    }

    // 2. Bogus <w:sdt w:tag="od:body"> must NOT be recognized as BodyTag
    let bogus_sdt = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:sdt w:tag="od:body"><w:sdtContent><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sectPr/>"#,
        ),
    )]);
    assert_eq!(
        sanitize_dotx_bytes(&bogus_sdt).unwrap().slot_meta.kind,
        TemplateSlotKind::StyleOnly
    );
    assert!(
        extract_and_sanitize_dotx_bytes(&bogus_sdt, SlotExtractionRequest::AutoStrict).is_err()
    );

    // 3. Valid od:body containing {{body}} inside sdtContent is NOT double-counted
    let valid_sdt = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p><w:r><w:t>Cover</w:t></w:r></w:p><w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sectPr/>"#,
        ),
    )]);
    let sdt_shell =
        extract_and_sanitize_dotx_bytes(&valid_sdt, SlotExtractionRequest::AutoStrict).unwrap();
    assert_eq!(sdt_shell.slot_meta.kind, TemplateSlotKind::BodyTag);

    // 4. Empty body under AutoStrict falls back to StyleOnly; non-empty without slot fails
    let empty_doc = make_zip(&[("word/document.xml", &wrap_doc(r#"<w:p/><w:sectPr/>"#))]);
    assert_eq!(
        extract_and_sanitize_dotx_bytes(&empty_doc, SlotExtractionRequest::AutoStrict)
            .unwrap()
            .slot_meta
            .kind,
        TemplateSlotKind::StyleOnly
    );
    let non_empty_no_slot = make_zip(&[(
        "word/document.xml",
        &wrap_doc(r#"<w:p><w:r><w:t>正文</w:t></w:r></w:p><w:sectPr/>"#),
    )]);
    assert!(
        extract_and_sanitize_dotx_bytes(&non_empty_no_slot, SlotExtractionRequest::AutoStrict)
            .is_err()
    );

    // 5. Cut bookmark & cut complex field
    let cut_bm = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p><w:bookmarkStart w:id="7" w:name="CrossBm"/><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:p><w:bookmarkEnd w:id="7"/><w:r><w:t>B</w:t></w:r></w:p><w:sectPr/>"#,
        ),
    )]);
    assert!(sanitize_dotx_bytes(&cut_bm).is_err());

    let cut_fld = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> IF </w:instrText></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:sectPr/>"#,
        ),
    )]);
    assert!(sanitize_dotx_bytes(&cut_fld).is_err());
}

#[test]
fn test_e04_t02_flow_detection_continuous_vs_nextpage_and_backcover() {
    // Continuous section break must be InlineFlow, not IndependentPage
    let cont = make_zip(&[(
        "word/document.xml",
        &wrap_doc(concat!(
            r#"<w:p><w:r><w:t>Redhead</w:t></w:r></w:p>"#,
            r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>"#,
            r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
            r#"<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#
        )),
    )]);
    let cont_shell = sanitize_dotx_bytes(&cont).unwrap();
    assert_eq!(
        cont_shell.slot_meta.prefix_flow,
        Some(TemplateSlotFlowMode::InlineFlow)
    );
    assert_eq!(cont_shell.slot_meta.suffix_flow, None);

    // Explicit page break + independent back cover via pure section-break paragraph
    let paged = make_zip(&[(
        "word/document.xml",
        &wrap_doc(concat!(
            r#"<w:p><w:r><w:t>Cover</w:t><w:br w:type="page"/></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>"#,
            r#"<w:p><w:r><w:t>BackCover</w:t></w:r></w:p>"#,
            r#"<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#
        )),
    )]);
    let paged_shell = sanitize_dotx_bytes(&paged).unwrap();
    assert_eq!(
        paged_shell.slot_meta.prefix_flow,
        Some(TemplateSlotFlowMode::IndependentPage)
    );
    assert_eq!(
        paged_shell.slot_meta.suffix_flow,
        Some(TemplateSlotFlowMode::IndependentPage)
    );
}

#[test]
fn test_e04_t02_sanitization_smartart_footnotes_stale_fields_anchors_and_ns() {
    let img = png_bytes();
    let doc = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
        xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
        xmlns:rel=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
        xmlns:foo=\"urn:unrelated:ns\" \
        xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" \
        xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
        xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
        xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\" \
        xmlns:dgm=\"http://schemas.openxmlformats.org/drawingml/2006/diagram\">\
        <w:body>\
          <w:p><w:bookmarkStart w:id=\"1\" w:name=\"SurvivingBm\"/><w:r><w:t>目录标题文本保留</w:t></w:r><w:bookmarkEnd w:id=\"1\"/></w:p>\
          <w:p><w:r><w:t>注脚测试</w:t></w:r><w:r><w:footnoteReference w:id=\"2\"/></w:r></w:p>\
          <w:p><w:r foo:id=\"rIdSvg\"><w:t>UnrelatedFooNsKept</w:t></w:r></w:p>\
          <w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip rel:embed=\"rIdSvg\"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>\
          <w:p><w:r><mc:AlternateContent><mc:Choice Requires=\"dgm\"><w:drawing><dgm:relIds r:dm=\"rIdDgm\"/></w:drawing></mc:Choice><mc:Fallback><w:r><w:t>FallbackText</w:t></w:r></mc:Fallback></mc:AlternateContent></w:r></w:p>\
          <w:p><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText> TOC \\o \"1-3\" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>StaleToc1..9</w:t></w:r><w:r><w:fldChar w:fldCharType=\"end\"/></w:r></w:p>\
          <w:p><w:fldSimple w:instr=\"PAGEREF SlotBm \\h\"><w:r><w:t>42</w:t></w:r></w:fldSimple><w:fldSimple w:instr=\"PAGEREF SurvivingBm \\h\"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>\
          <w:p><w:hyperlink w:anchor=\"SlotBm\"><w:r><w:t>BrokenAnchorText</w:t></w:r></w:hyperlink><w:hyperlink w:anchor=\"SurvivingBm\"><w:r><w:t>GoodAnchor</w:t></w:r></w:hyperlink></w:p>\
          <w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent><w:p><w:bookmarkStart w:id=\"9\" w:name=\"SlotBm\"/><w:r><w:t>{{body}}</w:t></w:r><w:bookmarkEnd w:id=\"9\"/></w:p></w:sdtContent></w:sdt>\
          <w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed=\"rIdSafe\"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>\
          <w:sectPr><w:headerReference w:type=\"default\" r:id=\"rIdHdr\"/></w:sectPr>\
        </w:body></w:document>";
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/bad.svg"/>
  <Relationship Id="rIdDgm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="diagrams/data1.xml"/>
  <Relationship Id="rIdSafe" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/safe.png"/>
</Relationships>"#;
    let hdr_xml = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:fldSimple w:instr=" STYLEREF 1 "><w:r><w:t>Ch1</w:t></w:r></w:fldSimple><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:endnoteReference w:id="3"/></w:r></w:p></w:hdr>"#;
    let pkg = make_zip(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/header1.xml", hdr_xml),
        ("word/diagrams/data1.xml", b"<dgm:dataModel/>"),
        ("word/media/bad.svg", b"<svg/>"),
        ("word/media/safe.png", &img),
        ("word/footnotes.xml", b"<w:footnotes/>"),
        ("word/endnotes.xml", b"<w:endnotes/>"),
    ]);

    let shell = sanitize_dotx_bytes(&pkg).unwrap();
    assert!(shell.prefix_xml.contains("目录标题文本保留"));
    assert!(shell.prefix_xml.contains("UnrelatedFooNsKept"));
    assert!(shell.prefix_xml.contains("foo:id=\"rIdSvg\""));
    assert!(!shell.prefix_xml.contains("rel:embed"));
    assert!(!shell.prefix_xml.contains("footnoteReference"));
    assert!(!shell.prefix_xml.contains("dgm:relIds"));
    assert!(!shell.prefix_xml.contains("StaleToc1..9"));
    assert!(!shell.prefix_xml.contains("PAGEREF SlotBm"));
    assert!(shell.prefix_xml.contains("PAGEREF SurvivingBm"));
    assert!(!shell.prefix_xml.contains("w:anchor=\"SlotBm\""));
    assert!(shell.prefix_xml.contains("BrokenAnchorText"));
    assert!(shell.prefix_xml.contains("w:anchor=\"SurvivingBm\""));
    assert!(shell.suffix_xml.contains("rIdSafe"));
    let hdr_out = &shell.headers["word/header1.xml"];
    assert!(!hdr_out.contains("endnoteReference"));
    assert!(hdr_out.contains("STYLEREF"));
    assert!(hdr_out.contains("PAGE"));
    assert!(shell.media.contains_key("word/media/safe.png"));
    assert!(!shell.media.contains_key("word/media/bad.svg"));
    assert!(shell
        .diagnostics
        .iter()
        .any(|d| d.code == "dangling_footnote_stripped"
            && d.part.as_deref() == Some("word/header1.xml")));

    let codes: Vec<&str> = shell.diagnostics.iter().map(|d| d.code.as_str()).collect();
    for expected in [
        "dangling_footnote_stripped",
        "smartart_stripped",
        "stale_toc_detected",
        "stale_pageref_detected",
        "dangling_hyperlink_anchor",
    ] {
        assert!(
            codes.contains(&expected),
            "missing diagnostic {expected}: {codes:?}"
        );
    }
}

#[test]
fn test_e04_t02_field_scanner_cross_run_alt_branches_fullwidth_non_ascii_and_native_fields() {
    let doc = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>{{Proj</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t>ectName}}</w:t></w:r><w:r><w:t> {{No</w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>Merge}}</w:t></w:r></w:hyperlink><w:r><w:t> {{NoSdt</w:t></w:r><w:sdt><w:sdtContent><w:p><w:r><w:t>Merge}}</w:t></w:r></w:p></w:sdtContent></w:sdt><w:r><w:t> {{NoFld</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>Merge}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>｛｛FullWidth｝｝ {{项目名称}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>{{BothBox}} {{ChoiceOnly}}</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>{{BothBox}} {{FallbackOnly}}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:fldSimple w:instr=" DOCPROPERTY ContractNo \* MERGEFORMAT "><w:r><w:t>2026-01</w:t></w:r></w:fldSimple></w:p></w:tc></w:tr></w:tbl>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TITLE \* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>OldTitle</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
        r#"<w:sectPr/>"#
    ));
    let hdr = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{DocCode}}</w:t></w:r></w:p></w:hdr>"#;
    let ftr = br#"<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:fldSimple w:instr=" AUTHOR "><w:r><w:t>Alice</w:t></w:r></w:fldSimple></w:p></w:ftr>"#;
    let pkg = make_zip(&[
        ("word/document.xml", &doc),
        ("word/header1.xml", hdr),
        ("word/footer1.xml", ftr),
    ]);

    let shell = sanitize_dotx_bytes(&pkg).unwrap();
    let by_key: std::collections::HashMap<&str, &crate::models::TemplateFieldDef> =
        shell.fields.iter().map(|f| (f.key.as_str(), f)).collect();

    assert!(by_key.contains_key("ProjectName"));
    assert!(!by_key.contains_key("NoMerge"));
    assert!(!by_key.contains_key("NoSdtMerge"));
    assert!(!by_key.contains_key("NoFldMerge"));
    assert!(!by_key.contains_key("body"));
    assert_eq!(
        by_key["BothBox"].locations,
        vec![
            TemplateFieldLocation::TextboxChoice,
            TemplateFieldLocation::TextboxFallback
        ]
    );
    assert_eq!(by_key["BothBox"].has_fallback_coverage, Some(true));
    assert_eq!(by_key["ChoiceOnly"].has_fallback_coverage, Some(false));
    assert_eq!(
        by_key["FallbackOnly"].locations,
        vec![TemplateFieldLocation::TextboxFallback]
    );
    assert_eq!(by_key["FallbackOnly"].has_fallback_coverage, Some(false));
    assert_eq!(by_key["ContractNo"].source_kind, "docproperty");
    assert_eq!(
        by_key["ContractNo"].locations,
        vec![TemplateFieldLocation::PrefixTable]
    );
    assert_eq!(by_key["title"].source_kind, "core_property");
    assert_eq!(
        by_key["title"].locations,
        vec![TemplateFieldLocation::SuffixBody]
    );
    assert_eq!(
        by_key["DocCode"].locations,
        vec![TemplateFieldLocation::Header]
    );
    assert_eq!(
        by_key["author"].locations,
        vec![TemplateFieldLocation::Footer]
    );

    let zh_field = shell.fields.iter().find(|f| f.label == "项目名称").unwrap();
    assert!(zh_field.key.starts_with("field_"));

    let diag_codes: Vec<&str> = shell.diagnostics.iter().map(|d| d.code.as_str()).collect();
    assert!(diag_codes.contains(&"fullwidth_placeholder"));
    assert!(diag_codes.contains(&"non_ascii_key"));
    assert!(diag_codes.contains(&"unsupported_alt_branch"));
}

#[test]
fn test_e04_t02_shell_hash_v2_xml_space_preserve_deterministic_itemid_v1_compat_and_l1_dag() {
    // 1. xml:space="preserve" sensitivity + volatile attr/rId invariance
    let pkg_a = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p><w:r><w:t xml:space="preserve">甲方： </w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>"#,
        ),
    )]);
    let pkg_b = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p><w:r><w:t xml:space="preserve">甲方：</w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>"#,
        ),
    )]);
    let shell_a = sanitize_dotx_bytes(&pkg_a).unwrap();
    let shell_b = sanitize_dotx_bytes(&pkg_b).unwrap();
    assert_ne!(compute_shell_hash(&shell_a), compute_shell_hash(&shell_b));

    let pkg_a_volatile = make_zip(&[(
        "word/document.xml",
        &wrap_doc(
            r#"<w:p w:rsidR="00AA1122"><w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/><w:r><w:t xml:space="preserve">甲方： </w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>"#,
        ),
    )]);
    let shell_av = sanitize_dotx_bytes(&pkg_a_volatile).unwrap();
    assert_eq!(compute_shell_hash(&shell_a), compute_shell_hash(&shell_av));

    let img = png_bytes();
    let make_rid_pkg = |styles_rid: &str,
                        with_custom_xml_rel: bool,
                        prefix_txt: &str,
                        suffix_txt: &str| {
        let doc = wrap_doc(&format!(
            "<w:p><w:r><w:t>{prefix_txt}</w:t></w:r><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed=\"rIdLogo\"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>{{{{body}}}}</w:t></w:r></w:p><w:p><w:r><w:t>{suffix_txt}</w:t></w:r></w:p><w:sectPr/>"
        ));
        let custom_rel = if with_custom_xml_rel {
            "<Relationship Id=\"rIdCustom\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml\" Target=\"../customXml/item1.xml\"/>"
        } else {
            ""
        };
        let rels = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"{styles_rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rIdLogo\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/logo.png\"/>{custom_rel}</Relationships>"
            );
        make_zip(&[
            ("word/document.xml", &doc),
            ("word/styles.xml", minimal_styles()),
            ("word/_rels/document.xml.rels", rels.as_bytes()),
            ("word/media/logo.png", &img),
        ])
    };
    let h_r10 = compute_shell_hash(
        &sanitize_dotx_bytes(&make_rid_pkg("rId10", false, "头", "尾A")).unwrap(),
    );
    let h_r99 = compute_shell_hash(
        &sanitize_dotx_bytes(&make_rid_pkg("rId99", true, "头", "尾A")).unwrap(),
    );
    let h_prefix_diff = compute_shell_hash(
        &sanitize_dotx_bytes(&make_rid_pkg("rId10", false, "改头", "尾A")).unwrap(),
    );
    let h_suffix_diff = compute_shell_hash(
        &sanitize_dotx_bytes(&make_rid_pkg("rId10", false, "头", "尾B")).unwrap(),
    );
    assert_eq!(h_r10, h_r99);
    assert_ne!(h_r10, h_prefix_diff);
    assert_ne!(h_r10, h_suffix_diff);

    // 2. Deterministic itemID on creation & inheritance on refresh
    let meta = DotxMetadata {
        template_id: "tpl-det-99".to_string(),
        shell_hash: compute_shell_hash(&shell_a),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: sample_profile(),
        role_map: DotxRoleMap::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell_a.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let p1 = build_custom_xml_parts(&meta).unwrap();
    let p2 = build_custom_xml_parts(&meta).unwrap();
    assert_eq!(p1.item_props_xml, p2.item_props_xml);
    let expected_id = derive_custom_xml_item_id("tpl-det-99");
    assert!(String::from_utf8(p1.item_props_xml.clone())
        .unwrap()
        .contains(&expected_id));

    let custom_id = "{12345678-1234-1234-1234-123456789ABC}";
    let mut meta_refresh = meta.clone();
    meta_refresh.custom_xml_item_id = Some(custom_id.to_string());
    let p_ref = build_custom_xml_parts(&meta_refresh).unwrap();
    assert!(String::from_utf8(p_ref.item_props_xml)
        .unwrap()
        .contains(custom_id));

    // 3. v1 + v2 customXml scan compat across renumbered items without encoding/schemaRef
    let v1_item = format!(
        "<?xml version=\"1.0\" standalone=\"yes\"?><onedocTemplate xmlns=\"{ONEDOC_TEMPLATE_NS_V1}\" metaVersion=\"1\" sourceKind=\"external_dotx\"><templateId>tpl-v1</templateId><shellHash>abc</shellHash><profileJson>{}</profileJson></onedocTemplate>",
        serde_json::to_string(&sample_profile()).unwrap().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    );
    let (found_v1, id_v1) = scan_custom_xml_with_item_id(&[
        SafeZipEntry {
            name: "customXml/item1.xml".to_string(),
            is_dir: false,
            compression: CompressionMethod::Deflated,
            bytes: v1_item.into_bytes(),
        },
        SafeZipEntry {
            name: "customXml/itemProps1.xml".to_string(),
            is_dir: false,
            compression: CompressionMethod::Deflated,
            bytes: format!("<ds:datastoreItem ds:itemID=\"{custom_id}\" xmlns:ds=\"http://schemas.openxmlformats.org/officeDocument/2006/customXml\"><ds:schemaRefs/></ds:datastoreItem>").into_bytes(),
        },
    ]);
    assert_eq!(found_v1.as_ref().unwrap().template_id, "tpl-v1");
    assert_eq!(id_v1.as_deref(), Some(custom_id));
    assert_eq!(ONEDOC_TEMPLATE_NS, "urn:onedoc:template:v2");

    // 4. L1 architectural boundary check: template_pkg has zero tauri or upward L2 imports
    let tpl_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/template_pkg");
    for entry in fs::read_dir(&tpl_dir).unwrap().flatten() {
        let p = entry.path();
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if p.extension().and_then(|s| s.to_str()) == Some("rs")
            && !name.starts_with("tests")
            && !name.ends_with("_tests.rs")
        {
            let src = fs::read_to_string(&p).unwrap();
            for forbidden in [
                "tauri",
                "crate::od_format",
                "crate::docx_inspector",
                "crate::docx_compiler",
                "crate::docx_patcher",
            ] {
                assert!(
                    !src.contains(forbidden),
                    "L1 violation in {:?}: found forbidden `{forbidden}`",
                    p.file_name()
                );
            }
        }
    }
}
