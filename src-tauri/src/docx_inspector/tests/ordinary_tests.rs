use super::super::convert_ordinary_content;
use super::helpers::{tiny_png_bytes, write_synthetic_zip_bytes, TINY_PNG_B64};
use crate::models::DocBlock;
use crate::style_store::presets::preset_gov_gbt9704;

fn source(body: &str) -> Vec<u8> {
    let doc = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>{body}<w:sectPr/></w:body></w:document>"#
    );
    write_synthetic_zip_bytes(&[
        ("word/document.xml",doc.as_bytes()),
        ("word/styles.xml",br#"<w:styles><w:style w:styleId="Base" w:type="paragraph"><w:pPr><w:spacing w:line="400" w:lineRule="exact" w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:style><w:style w:styleId="Head" w:type="paragraph"><w:basedOn w:val="Base"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>"#),
        ("word/_rels/document.xml.rels",br#"<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/sample.png"/></Relationships>"#),
        ("word/media/sample.png",&tiny_png_bytes()),
    ])
}

const PIC: &str = r#"<w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="720000"/><a:blip r:embed="r1"/></wp:inline></w:drawing></w:r>"#;

#[test]
fn a_long_source_interns_each_distinct_layout_once_and_refuses_overflow_atomically() {
    let para = |n| {
        format!(r#"<w:p><w:pPr><w:spacing w:after="{n}"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>"#)
    };
    let mut profile = preset_gov_gbt9704();
    profile.paragraph_layouts = Some(vec![crate::models::ParagraphLayout {
        id: "paragraph-2".into(),
        name: "Existing".into(),
        after_twips: Some(0),
        ..Default::default()
    }]);
    let mut body: String = (0..512).map(para).collect();
    body.push_str(&para(0));
    body.push_str(&para(511));
    let blocks = convert_ordinary_content(&source(&body), &mut profile).unwrap();
    assert_eq!(blocks.len(), 514);
    assert_eq!(profile.paragraph_layouts().len(), 512);
    let key = |n: usize| {
        let DocBlock::Paragraph {
            layout_ref: Some(id),
            ..
        } = &blocks[n]
        else {
            panic!()
        };
        id.clone()
    };
    assert_eq!(key(0), "paragraph-2");
    assert_ne!(key(1), key(0));
    assert_eq!(key(512), key(0));
    assert_eq!(key(513), key(511));
    assert_eq!(
        profile.paragraph_layout(&key(511)).unwrap().after_twips,
        Some(511)
    );
    let wire = serde_json::to_vec(&profile).unwrap();
    let loaded: crate::models::StyleProfile = serde_json::from_slice(&wire).unwrap();
    loaded.validate_layouts().unwrap();
    loaded.validate_layout_references(&blocks).unwrap();

    let mut original = preset_gov_gbt9704();
    let before = serde_json::to_vec(&original).unwrap();
    body.push_str(&para(512));
    let error = convert_ordinary_content(&source(&body), &mut original).unwrap_err();
    assert!(error.contains("512"), "{error}");
    assert_eq!(serde_json::to_vec(&original).unwrap(), before);
}

#[test]
fn every_child_is_accounted_for_without_role_inference_or_trim() {
    let bytes = source(&format!(
        r#"<w:p/><w:p><w:pPr><w:pStyle w:val="Head"/></w:pPr><w:r><w:t>Chapter</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">  {{{{body}}}}  </w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">    </w:t></w:r></w:p>
    <w:tbl><w:tblGrid><w:gridCol w:w="1234"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">  name  </w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p>{PIC}</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p></w:p>"#
    ));
    let mut profile = preset_gov_gbt9704();
    let blocks = convert_ordinary_content(&bytes, &mut profile).unwrap();
    assert_eq!(blocks.len(), 8);
    assert!(matches!(&blocks[0],DocBlock::Paragraph {runs,..} if runs.is_empty()));
    let DocBlock::Heading {
        level: 1,
        layout_ref: Some(_),
        runs: Some(runs),
        numbered: Some(false),
        ..
    } = &blocks[1]
    else {
        panic!("{:?}", blocks[1])
    };
    let t = runs[0].typography.as_ref().unwrap();
    assert_eq!(t.ascii.as_deref(), Some("Calibri"));
    assert_eq!(t.h_ansi.as_deref(), Some("Arial"));
    assert_eq!(
        profile
            .paragraph_layouts()
            .last()
            .unwrap()
            .line
            .unwrap()
            .value,
        400
    );
    assert!(matches!(&blocks[2],DocBlock::Paragraph{runs,..} if runs[0].text=="  {{body}}  "));
    assert!(matches!(&blocks[3],DocBlock::Paragraph{runs,..} if runs[0].text=="    "));
    assert!(
        matches!(&blocks[4],DocBlock::Table{headers,grid:Some(_),..} if headers==&["  name  "])
    );
    assert!(
        matches!(&blocks[5],DocBlock::Image{src,layout:Some(l),..} if src.ends_with(TINY_PNG_B64) && l.height_emu==720000)
    );
    assert!(matches!(&blocks[6], DocBlock::PageBreak { .. }));
    assert!(matches!(&blocks[7],DocBlock::Paragraph {runs,..} if runs.is_empty()));
}

#[test]
fn no_diagnostic_fallback_can_authorize_an_incomplete_save() {
    for bad in [
        format!("<w:p>{}</w:p>", PIC.replace("r1", "missing")),
        format!("<w:p>{PIC}<w:r><w:t>mixed</w:t></w:r></w:p>"),
        format!("<w:p>{PIC}{PIC}</w:p>"),
        "<w:tbl><w:tr><w:tc><w:p/><w:tbl/></w:tc></w:tr></w:tbl>".into(),
        "<w:p><w:r><w:object/></w:r></w:p>".into(),
        "<w:p><w:pPr><w:sectPr/></w:pPr></w:p>".into(),
        "<w:altChunk/>".into(),
    ] {
        let bytes = source(&format!("<w:p/>{bad}"));
        let mut profile = preset_gov_gbt9704();
        let before = serde_json::to_value(&profile).unwrap();
        let err = convert_ordinary_content(&bytes, &mut profile).unwrap_err();
        assert!(err.contains("第 2 项"), "{err}");
        assert_eq!(serde_json::to_value(&profile).unwrap(), before);
    }
}

#[test]
fn only_reject_inherited_borders_from_active_paragraph_styles() {
    let styles = br#"<w:styles><w:style w:styleId="Ruled" w:type="paragraph">
        <w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="2" w:color="111111"/></w:pBdr></w:pPr>
        </w:style></w:styles>"#;
    for active in [false, true] {
        let props = if active {
            r#"<w:pPr><w:pStyle w:val="Ruled"/></w:pPr>"#
        } else {
            ""
        };
        let doc = format!(
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>{props}<w:r><w:t>Text</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#
        );
        let source = write_synthetic_zip_bytes(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/styles.xml", styles),
        ]);
        let converted = convert_ordinary_content(&source, &mut preset_gov_gbt9704());
        if active {
            assert!(converted.unwrap_err().contains("继承的段落边框"));
        } else {
            converted.unwrap();
        }
    }
}

#[test]
fn live_contents_replace_only_the_complete_field_cache() {
    let rows = r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p><w:p><w:r><w:t>stale-cache</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#;
    let blocks = convert_ordinary_content(&source(rows), &mut preset_gov_gbt9704()).unwrap();
    assert!(matches!(
        blocks.as_slice(),
        [DocBlock::Toc {
            max_level: Some(3),
            ..
        }]
    ));
    assert!(!serde_json::to_string(&blocks)
        .unwrap()
        .contains("stale-cache"));
    let title = "<w:p><w:r><w:t>Contents</w:t></w:r></w:p>";
    let sdt = |extra: &str, tail: &str| {
        source(&format!(
            "<w:sdt><w:sdtContent>{title}{extra}{rows}{tail}</w:sdtContent></w:sdt>"
        ))
    };
    let titled = convert_ordinary_content(&sdt("", ""), &mut preset_gov_gbt9704()).unwrap();
    assert!(matches!(&titled[0], DocBlock::Toc{title:Some(value),..} if value=="Contents"));
    let ruled_title = title.replace("<w:p>",r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="000000"/></w:pBdr></w:pPr>"#);
    let ruled = source(&format!(
        "<w:sdt><w:sdtContent>{ruled_title}{rows}</w:sdtContent></w:sdt>"
    ));
    let error = convert_ordinary_content(&ruled, &mut preset_gov_gbt9704()).unwrap_err();
    assert!(error.contains("段落边框"), "{error}");
    let spaced = title.replace(
        "<w:p>",
        r#"<w:p><w:pPr><w:spacing w:beforeLines="50"/></w:pPr>"#,
    );
    let spaced = source(&format!(
        "<w:sdt><w:sdtContent>{spaced}{rows}</w:sdtContent></w:sdt>"
    ));
    let error = convert_ordinary_content(&spaced, &mut preset_gov_gbt9704()).unwrap_err();
    assert!(error.contains("按行设置的段距"), "{error}");
    for bad in [
        sdt(title, ""),
        sdt("<w:p/>", ""),
        sdt("", "<w:p></w:p>"),
        source(&rows.replace("end\"/></w:r>", "end\"/><w:tab/></w:r>")),
    ] {
        assert!(convert_ordinary_content(&bad, &mut preset_gov_gbt9704()).is_err());
    }
    let mixed = rows.replace(
        "end\"/></w:r>",
        "end\"/></w:r><w:r><w:t>must survive</w:t></w:r>",
    );
    assert!(convert_ordinary_content(&source(&mixed), &mut preset_gov_gbt9704()).is_err());
}

#[test]
fn explicit_body_overrides_heading_style_and_keeps_measured_tabs() {
    let raw = r#"<w:p><w:pPr><w:pStyle w:val="Head"/><w:outlineLvl w:val="9"/><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>"#;
    let mut profile = preset_gov_gbt9704();
    let blocks = convert_ordinary_content(&source(raw), &mut profile).unwrap();
    assert!(matches!(&blocks[0], DocBlock::Paragraph{runs,..} if runs[0].text == "A\tB"));
    assert_eq!(
        profile.paragraph_layouts().last().unwrap().tab_stops_twips,
        Some(vec![1440])
    );
    let unsupported = raw.replace("left", "decimal");
    assert!(convert_ordinary_content(&source(&unsupported), &mut profile).is_err());
}

#[test]
fn preserve_only_supported_image_effects() {
    let pic = PIC.replace(
        r#"r:embed="r1"/>"#,
        r#"r:embed="r1"><a:grayscl/><a:biLevel thresh="50000"/></a:blip>"#,
    );
    let raw = format!("<w:p>{pic}</w:p>");
    let blocks = convert_ordinary_content(&source(&raw), &mut preset_gov_gbt9704()).unwrap();
    assert!(
        matches!(&blocks[0],DocBlock::Image{layout:Some(l),..} if l.grayscale==Some(true) && l.bilevel==Some(true))
    );
    for bad in [
        raw.replace("50000", "10000"),
        raw.replace("grayscl", "blur"),
    ] {
        assert!(convert_ordinary_content(&source(&bad), &mut preset_gov_gbt9704()).is_err());
    }
}

#[test]
fn join_adjacent_text_after_style_resolution_without_crossing_equations_or_marks() {
    let body = r#"
    <w:p><w:pPr><w:pStyle w:val="Head"/></w:pPr>
      <w:r><w:t>Part</w:t></w:r>
      <w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve"> 1</w:t></w:r>
      <w:r><w:rPr><w:sz w:val="26"/></w:rPr><w:t>.</w:t></w:r></w:p>
    <w:p xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r>
      <m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>
      <m:oMath><m:r><m:t>y</m:t></m:r></m:oMath>
      <w:r><w:t>C</w:t></w:r>
      <w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t xml:space="preserve"> </w:t></w:r>
      <w:r><w:rPr><w:b w:val="false"/></w:rPr><w:t>D</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>E</w:t></w:r></w:p>"#;
    let blocks = convert_ordinary_content(&source(body), &mut preset_gov_gbt9704()).unwrap();
    let DocBlock::Heading {
        text,
        runs: Some(heading),
        ..
    } = &blocks[0]
    else {
        panic!()
    };
    assert_eq!(text, "Part 1.");
    assert_eq!(heading.len(), 2);
    assert_eq!(heading[0].text, "Part 1");
    assert_eq!(heading[1].text, ".");
    let DocBlock::Paragraph { runs, .. } = &blocks[1] else {
        panic!()
    };
    assert_eq!(
        runs.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
        ["A\tB", "x", "y", "C", " D"]
    );
    assert!(runs[1].math.is_some() && runs[2].math.is_some());
    assert_eq!(runs[3].bold, None);
    assert_eq!(runs[4].bold, Some(false));
    assert!(
        matches!(&blocks[2],DocBlock::Paragraph {runs,..} if runs.len() == 1 && runs[0].text == "E")
    );
}

#[test]
fn styled_heading_distinguishes_explicit_off_from_inheritance_and_invalid_values() {
    let raw = r#"<w:p><w:pPr><w:pStyle w:val="Head"/></w:pPr><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Plain</w:t></w:r><w:r><w:t>Default</w:t></w:r></w:p>"#;
    let blocks = convert_ordinary_content(&source(raw), &mut preset_gov_gbt9704()).unwrap();
    let DocBlock::Heading {
        level: 1,
        runs: Some(runs),
        ..
    } = &blocks[0]
    else {
        panic!("expected a styled heading with explicit run formatting")
    };
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].bold, Some(false));
    assert_eq!(runs[1].bold, None);
    let malformed = raw.replace(r#"<w:b w:val="0"/>"#, r#"<w:b w:val="maybe"/>"#);
    assert!(convert_ordinary_content(&source(&malformed), &mut preset_gov_gbt9704()).is_err());
}
