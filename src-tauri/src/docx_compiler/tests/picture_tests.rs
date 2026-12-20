use super::helpers::{assert_all_xml_valid, write_test_dotx};
use super::slot_assembly_tests::{
    make_doc, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml,
};
use crate::docx_compiler::{
    compile_docx_bytes, compile_docx_with_ledger,
    compile_docx_with_sanitized_shell_and_ledger_with_options, validate_picture_sources,
    NativeShellCompileOptions,
};
use crate::models::{DocBlock, PictureLayout};
use crate::style_store::presets::preset_modern_report;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::json;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

// Synthetic 8x4 RGBA stripes, including red, green, blue and transparent pixels.
const COLOR_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAI0lEQVR4nGP4z8DwHwwZ/v//D+GA0H8GY4b/M2fOhMjQVgEAPnZHuagrOeYAAAAASUVORK5CYII=";

fn picture(id: &str, layout: Option<PictureLayout>) -> DocBlock {
    DocBlock::Image {
        id: id.into(),
        src: format!("data:image/png;base64,{COLOR_PNG}"),
        alt: Some("A & <B>".into()),
        caption: None,
        width_mm: None,
        align: None,
        layout: layout.map(Box::new),
    }
}

fn anchor() -> PictureLayout {
    serde_json::from_value(json!({
        "widthEmu": 912345,
        "heightEmu": 1345678,
        "crop": {"left": 16384, "top": 310, "right": 1, "bottom": 8192},
        "grayscale": true,
        "bilevel": true,
        "fill": "#204060",
        "snapToGrid": false,
        "anchor": {
            "xEmu": -41000, "yEmu": 27305,
            "horizontal": "column", "vertical": "paragraph",
            "wrap": "topAndBottom", "zIndex": 387,
            "allowOverlap": false
        },
        "text": " A & <w:p/> {{host}} "
    }))
    .unwrap()
}

fn host(xml: &str) -> &str {
    xml.split("<w:p>")
        .find(|p| p.contains("<wp:anchor "))
        .unwrap()
        .split_once("</w:p>")
        .unwrap()
        .0
}

fn assert_host(xml: &str) {
    let p = host(xml);
    assert_eq!(p.matches("<w:r>").count(), 2);
    assert!(p.contains(r#"<w:snapToGrid w:val="0"/></w:rPr><w:drawing "#));
    assert!(p.contains(r#"descr="A &amp; &lt;B&gt;""#));
    assert!(p.contains(r#"simplePos="0" relativeHeight="387" behindDoc="0""#));
    assert!(p.contains(r#"allowOverlap="0""#));
    assert!(
        p.contains(r#"<wp:positionH relativeFrom="column"><wp:posOffset>-41000</wp:posOffset>"#)
    );
    assert!(
        p.contains(r#"<wp:positionV relativeFrom="paragraph"><wp:posOffset>27305</wp:posOffset>"#)
    );
    assert!(p.contains(r#"<wp:extent cx="912345" cy="1345678"/>"#));
    assert!(p.contains(r#"<a:ext cx="912345" cy="1345678"/>"#));
    assert!(p.contains("<wp:wrapTopAndBottom/><wp:docPr "));
    assert!(p.contains(r#"<a:grayscl/><a:biLevel thresh="50000"/></a:blip>"#));
    assert!(p.contains(r#"<a:srcRect l="25000" t="473" r="2" b="12500"/><a:stretch>"#));
    assert!(p.contains(r#"<a:solidFill><a:srgbClr val="204060"/></a:solidFill>"#));
    let (_, text) = p.split_once("</wp:anchor></w:drawing></w:r><w:r>").unwrap();
    assert!(text.contains(r#"<w:t xml:space="preserve"> A &amp; &lt;w:p/&gt; {{host}} </w:t>"#));
}

#[test]
fn anchored_picture_and_literal_text_move_as_one_paragraph_before_caption() {
    let style = preset_modern_report();
    let mut image = picture("image", Some(anchor()));
    if let DocBlock::Image { caption, .. } = &mut image {
        *caption = Some("Standalone caption".into());
    }
    let mut doc = make_doc(&style, vec![image, para_block("body", "Following text")]);
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    assert_eq!(ledger.spans[0].elem_range, 0..2);
    assert_eq!(ledger.spans[0].anchor_elem, Some(0));
    assert_eq!(ledger.spans[1].elem_range, 2..3);
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert_host(&xml);
    assert!(host(&xml).contains("<w:rFonts "));
    let paragraphs: Vec<_> = xml.split("<w:p>").skip(1).collect();
    assert_eq!(paragraphs.len(), 3);
    assert!(paragraphs[1].contains("Standalone caption"));
    assert!(paragraphs[2].contains("Following text"));

    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    assert_all_xml_valid(&mut archive);
    let mut media = Vec::new();
    archive
        .by_name("word/media/image1.png")
        .unwrap()
        .read_to_end(&mut media)
        .unwrap();
    assert_eq!(media, STANDARD.decode(COLOR_PNG).unwrap());

    doc.blocks.insert(
        0,
        DocBlock::PageBreak {
            id: "break".into(),
            layout_ref: None,
        },
    );
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    let after = read_docx_part(&bytes, "word/document.xml");
    assert_eq!(ledger.spans[1].elem_range, 1..3);
    assert_eq!(ledger.spans[1].anchor_elem, Some(1));
    assert_eq!(host(&after), host(&xml));
    assert!(after
        .split_once("<wp:anchor ")
        .unwrap()
        .0
        .contains(r#"<w:br w:type="page"/>"#));
}

#[test]
fn managed_shell_keeps_host_text_in_the_bound_or_manual_body_style() {
    let style = preset_modern_report();
    let source = wrap_document_xml("<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>");
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
    ]);
    let (clean, _) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw, &style, "Pictures", None, None, None,
    )
    .unwrap();
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&clean).unwrap();
    let doc = make_doc(&style, vec![picture("host", Some(anchor()))]);
    for mapped in [false, true] {
        let meta = shell.existing_meta.as_mut().unwrap();
        meta.profile = style.clone();
        meta.role_map.body = mapped.then(|| "Normal".into());
        let (bytes, ledger) = compile_docx_with_sanitized_shell_and_ledger_with_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
            None,
        )
        .unwrap();
        let xml = read_docx_part(&bytes, "word/document.xml");
        assert_host(&xml);
        assert_eq!(ledger.spans[0].elem_range.len(), 1);
        let text = host(&xml).split_once("</w:drawing>").unwrap().1;
        assert_eq!(text.contains("<w:rFonts "), !mapped);
        let rels = read_docx_part(&bytes, "word/_rels/document.xml.rels");
        let id = host(&xml)
            .split_once(r#"r:embed=""#)
            .unwrap()
            .1
            .split_once('"')
            .unwrap()
            .0;
        assert!(rels.contains(&format!(r#"Id="{id}""#)));
        assert!(rels.contains(r#"Target="media/od_0_"#));
    }
}

#[test]
fn inline_layout_bypasses_intrinsic_aspect_ratio_and_page_clamping() {
    let style = preset_modern_report();
    let explicit = serde_json::from_value(json!({
        "widthEmu": 11234567, "heightEmu": 11230,
        "crop": {"bottom": 65535}, "snapToGrid": true
    }))
    .unwrap();
    let doc = make_doc(
        &style,
        vec![
            picture("legacy", None),
            picture("distorted", Some(explicit)),
        ],
    );
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert_eq!(xml.matches("<wp:inline ").count(), 2);
    assert!(!xml.contains("<wp:anchor "));
    let mut paragraphs = xml.split("<w:p>").skip(1);
    let implicit = paragraphs.next().unwrap();
    assert!(implicit.contains(r#"<wp:extent cx="76200" cy="38100"/>"#));
    assert!(!implicit.contains("<a:srcRect"));
    assert!(implicit
        .contains(r#"<w:spacing w:before="120" w:after="120" w:line="240" w:lineRule="auto"/>"#));
    let authored = paragraphs.next().unwrap();
    assert!(authored.contains(r#"<w:jc w:val="center"/>"#));
    assert!(authored.contains(r#"<w:snapToGrid w:val="1"/>"#));
    assert!(authored.contains(r#"<wp:extent cx="11234567" cy="11230"/>"#));
    assert!(authored.contains(r#"<a:ext cx="11234567" cy="11230"/>"#));
    assert!(authored.contains(r#"<a:srcRect b="99998"/>"#));
}

#[test]
fn unwrapped_picture_preserves_overlap_depth_offsets_and_independent_filters() {
    let style = preset_modern_report();
    for (gray, mono) in [(true, false), (false, true), (false, false)] {
        let layout = serde_json::from_value(json!({
            "widthEmu": 100000, "heightEmu": 50000,
            "grayscale": gray, "bilevel": mono,
            "anchor": {
                "xEmu": 9900, "yEmu": -15001, "horizontal": "margin", "vertical": "page",
                "wrap": "none", "zIndex": 2147483647, "allowOverlap": true, "behindText": true
            }
        }))
        .unwrap();
        let doc = make_doc(&style, vec![picture("overlap", Some(layout))]);
        let xml = read_docx_part(
            &compile_docx_bytes(&doc, &style).unwrap(),
            "word/document.xml",
        );
        let p = host(&xml);
        assert!(p.contains(r#"relativeHeight="2147483647" behindDoc="1""#));
        assert!(p.contains(r#"allowOverlap="1""#));
        assert!(p.contains("<wp:wrapNone/>"));
        assert!(
            p.contains(r#"<wp:positionH relativeFrom="margin"><wp:posOffset>9900</wp:posOffset>"#)
        );
        assert!(
            p.contains(r#"<wp:positionV relativeFrom="page"><wp:posOffset>-15001</wp:posOffset>"#)
        );
        assert_eq!(p.contains("<a:grayscl/>"), gray);
        assert_eq!(p.contains("<a:biLevel "), mono);
    }
}

#[test]
fn invalid_authored_dimensions_crop_and_conflicting_width_fail_at_export() {
    let style = preset_modern_report();
    for (width, height, legacy) in [(0, 1, None), (1, 20_116_801, None), (1, 1, Some(26.0))] {
        let mut layout = anchor();
        layout.width_emu = width;
        layout.height_emu = height;
        let mut block = picture("bad", Some(layout));
        if let DocBlock::Image { width_mm, .. } = &mut block {
            *width_mm = legacy;
        }
        let doc = make_doc(&style, vec![block]);
        assert!(compile_docx_bytes(&doc, &style).is_err());
    }
    let mut layout = anchor();
    layout.crop.as_mut().unwrap().right = Some(49152);
    let doc = make_doc(&style, vec![picture("invisible", Some(layout))]);
    assert!(compile_docx_bytes(&doc, &style).is_err());
}

#[test]
fn embedded_jpeg_keeps_its_bytes_with_default_overlap_and_no_caption() {
    // Single gray pixel encoded with baseline JPEG quantization and Huffman tables.
    let jpeg = STANDARD.decode("/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=").unwrap();
    let assets = HashMap::from([("assets/pixel.jpeg".to_string(), jpeg)]);
    let style = preset_modern_report();
    let mut layout = anchor();
    layout.anchor.as_mut().unwrap().allow_overlap = None;
    let mut block = picture("embedded", Some(layout));
    if let DocBlock::Image { src, .. } = &mut block {
        *src = "assets/pixel.jpeg".into();
    }
    let doc = make_doc(&style, vec![block]);
    validate_picture_sources(&doc, Some(&assets)).unwrap();
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, Some(&assets)).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert!(host(&xml).contains(r#"allowOverlap="1""#));
    assert_eq!(ledger.spans[0].elem_range, 0..1);
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut media = Vec::new();
    archive
        .by_name("word/media/image1.jpg")
        .unwrap()
        .read_to_end(&mut media)
        .unwrap();
    assert_eq!(media, assets["assets/pixel.jpeg"]);
}

#[test]
fn unresolved_or_non_png_jpeg_assets_cannot_replace_an_authored_host_with_a_placeholder() {
    let style = preset_modern_report();
    for source in [
        "assets/missing.png",
        "https://example.org/blocked.jpg",
        "data:image/png;base64,YWJjZA==",
        "data:image/png;base64,R0lGODlh",
        "data:image/gif;base64,R0lGODlh",
    ] {
        let mut block = picture("bad", Some(anchor()));
        if let DocBlock::Image { src, .. } = &mut block {
            *src = source.into();
        }
        let doc = make_doc(&style, vec![block]);
        assert!(validate_picture_sources(&doc, None).is_err(), "{source}");
        assert!(compile_docx_bytes(&doc, &style).is_err(), "{source}");
    }
}

#[test]
fn picture_layout_resolves_host_style_and_uses_its_mark_for_literal_text() {
    let mut style = preset_modern_report();
    let mut layout = anchor();
    layout.paragraph_layout_ref = Some("figure-note".into());
    let blocks = vec![picture("captioned", Some(layout))];
    let doc = make_doc(&style, blocks.clone());
    assert!(style.validate_layout_references(&blocks).is_err());
    assert!(compile_docx_bytes(&doc, &style).is_err());
    style.paragraph_layouts = Some(vec![serde_json::from_value(json!({
        "id":"figure-note","name":"Floating figure", "align":"right",
        "afterTwips":328,"line":{"rule":"atLeast","value":370},
        "mark":{"ascii":"Test Face", "sizeHalfPt":23, "snapToGrid":false}
    }))
    .unwrap()]);
    let doc = make_doc(&style, blocks);
    let xml = read_docx_part(
        &compile_docx_bytes(&doc, &style).unwrap(),
        "word/document.xml",
    );
    let p = host(&xml);
    assert!(p.contains(r#"w:after="328""#));
    assert!(p.contains(r#"w:line="370""#));
    assert!(p.contains(r#"<w:jc w:val="right""#));
    let literal = p.split_once("</w:drawing>").unwrap().1;
    assert!(literal.contains(r#"w:ascii="Test Face""#));
    assert!(literal.contains(r#"<w:sz w:val="23""#));
}

#[test]
fn picture_layout_generates_fresh_vml_with_exact_crops_and_no_external_source() {
    let style = preset_modern_report();
    let mut old = anchor();
    old.legacy_vml = Some(true);
    old.width_emu = 1_270_635;
    let mut inline = old.clone();
    inline.text = None;
    inline.anchor = None;
    let blocks = vec![
        picture("inline", Some(inline)),
        picture("wrap", Some(old.clone())),
    ];
    let doc = make_doc(&style, blocks);
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert_eq!(xml.matches("<v:imagedata r:id=").count(), 2);
    assert_eq!(xml.matches("<w10:wrap").count(), 1);
    assert_eq!(
        xml.matches(r#"<o:lock v:ext="edit" aspectratio="t""#)
            .count(),
        2
    );
    let ids = crate::docx_compiler::ooxml_patch::scan_shell_max_ids(&[
        &xml,
        r#"<v:shapetype id="OneDocPictureType30"/><v:shape id="OneDocPicture35"/>"#,
    ]);
    assert_eq!(ids.safe_next_object_id(), 36);
    assert_eq!(xml.matches("width:100.05pt").count(), 2);
    assert!(xml.contains("margin-left:-3.228346pt"));
    assert!(xml.contains(r#"croptop="310f""#));
    assert!(xml.contains(r#"bilevel="t""#));
    assert!(xml.contains(r#"o:allowoverlap="f""#));
    assert!(xml.contains(r#"alt="A &amp; &lt;B&gt;""#));
    assert!(!xml.contains("w:object") && !xml.contains(" src="));
    old.anchor.as_mut().unwrap().wrap = crate::models::PictureWrap::None;
    assert!(old.validate().is_err());
}

#[test]
fn captured_body_leading_does_not_crop_inline_pictures_or_change_explicit_rules() {
    let mut style = preset_modern_report();
    style.typography.body.line_spacing_rule = "exact".into();
    style.typography.body.line_spacing_value = 21.0;
    style.paragraph_layouts = Some(vec![serde_json::from_value(json!({
        "id":"custom","name":"Explicit", "line":{"rule":"exact","value":1640}
    }))
    .unwrap()]);
    let mut layout: PictureLayout = serde_json::from_value(json!({
        "widthEmu":2133600, "heightEmu":731520
    }))
    .unwrap();
    let ordinary = picture("ordinary", Some(layout.clone()));
    layout.paragraph_layout_ref = Some("custom".into());
    let doc = make_doc(
        &style,
        vec![
            para_block("body", "Reading"),
            ordinary,
            picture("custom", Some(layout)),
            picture("anchor", Some(anchor())),
        ],
    );
    let xml = read_docx_part(
        &compile_docx_bytes(&doc, &style).unwrap(),
        "word/document.xml",
    );
    let paragraphs: Vec<_> = xml.split("<w:p>").skip(1).collect();
    assert!(paragraphs[0].contains(r#"w:line="420" w:lineRule="exact""#));
    assert!(paragraphs[1].contains(r#"w:line="420" w:lineRule="atLeast""#));
    assert!(paragraphs[2].contains(r#"w:line="1640" w:lineRule="exact""#));
    assert!(paragraphs[3].contains(r#"w:line="420" w:lineRule="exact""#));
}
