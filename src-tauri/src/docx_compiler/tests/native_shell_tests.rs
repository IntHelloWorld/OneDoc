use super::super::*;
use super::helpers::{read_zip_string, write_test_dotx, TINY_PNG_B64};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::{preset_gov_gbt9704, preset_gov_gbt9704 as sample_gbt9704_style};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::io::Cursor;
use zip::ZipArchive;

#[test]
fn unmapped_profile_is_local_to_the_generated_body_and_preserves_fixed_native_styles() {
    use super::slot_assembly_tests::{
        make_doc, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml,
    };
    use crate::template_pkg::{sanitize_source_word_bytes_with_mode, SlotExtractionRequest};

    let source = wrap_document_xml(concat!(
        r#"<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>"#,
        "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>",
        r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Signature</w:t></w:r></w:p>"#,
        "<w:sectPr/>"
    ));
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
    ]);
    let shell =
        sanitize_source_word_bytes_with_mode(&raw, SlotExtractionRequest::AutoStrict).unwrap();
    assert!(shell.existing_meta.is_none());
    let mut style = sample_gbt9704_style();
    style.typography.body.size_pt = 19.5;
    style.typography.body.font_zh = "ManualBody".to_string();
    style.typography.body.space_after_pt = 8.5;
    style.typography.body.italic = false;
    style.typography.h1.font_zh = "ManualHeading".to_string();
    style.typography.table_header.font_zh = "ManualHeader".to_string();
    style.typography.table_cell.font_zh = "ManualCell".to_string();
    style.typography.caption.font_zh = "ManualCaption".to_string();
    let doc = make_doc(
        &style,
        vec![
            DocBlock::Heading {
                id: "h".into(),
                level: 1,
                text: "Heading".into(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            para_block("b", "Generated body"),
            DocBlock::Table {
                id: "t".into(),
                caption: Some("Table caption".into()),
                headers: vec!["Column".into()],
                rows: vec![vec!["Value".into()]],
                header_runs: None,
                grid: None,
                row_runs: None,
                col_widths: None,
                col_aligns: None,
            },
        ],
    );
    let out = compile_docx_with_sanitized_shell_and_options(
        &doc,
        &style,
        &shell,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    assert_eq!(
        read_docx_part(&out, "word/styles.xml"),
        shell.styles_xml.as_deref().unwrap()
    );
    let xml = read_docx_part(&out, "word/document.xml");
    assert!(xml.contains(&shell.prefix_xml));
    assert!(xml.contains(&shell.suffix_xml));
    let paragraph = |text: &str| xml.split("</w:p>").find(|p| p.contains(text)).unwrap();
    let body = paragraph("Generated body");
    assert!(body.contains(r#"w:eastAsia="ManualBody""#));
    assert!(body.contains(r#"<w:sz w:val="39"/>"#));
    assert!(body.contains(r#"w:after="170""#));
    assert!(body.contains(r#"<w:i w:val="0"/>"#));
    assert!(paragraph("ManualHeading").contains(r#"<w:outlineLvl w:val="0"/>"#));
    assert!(paragraph("Column").contains(r#"w:eastAsia="ManualHeader""#));
    assert!(paragraph("Value").contains(r#"w:eastAsia="ManualCell""#));
    assert!(paragraph("Table caption").contains(r#"w:eastAsia="ManualCaption""#));
}

#[test]
fn header_contrast_color_requires_a_fill_and_respects_run_and_native_colors() {
    use super::slot_assembly_tests::{
        make_doc, minimal_styles_xml, read_docx_part, wrap_document_xml,
    };
    use crate::style_store::presets::preset_modern_report;

    let source = wrap_document_xml("<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>");
    let styles = std::str::from_utf8(minimal_styles_xml()).unwrap().replace(
        "</w:styles>",
        r#"<w:style w:type="table" w:styleId="ReportTable"><w:name w:val="Report"/></w:style></w:styles>"#,
    );
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ]);
    let mut style = preset_modern_report();
    style.typography.table_header.color = "#123456".into();
    style.table.header_text_color = "#FFFFFF".into();
    let mut accent = TextRun::plain("Manual");
    accent.color = Some("#CC0000".into());
    let doc = make_doc(
        &style,
        vec![DocBlock::Table {
            id: "report".into(),
            caption: None,
            headers: vec!["Label".into(), "Manual".into()],
            rows: vec![vec!["a".into(), "b".into()]],
            header_runs: Some(vec![vec![TextRun::plain("Label")], vec![accent]]),
            grid: None,
            row_runs: None,
            col_widths: None,
            col_aligns: None,
        }],
    );
    let (clean, _) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw, &style, "Report", None, None, None,
    )
    .unwrap();
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&clean).unwrap();
    for (mode, background, mapped, expected) in [
        ("grid", "transparent", false, Some("123456")),
        ("zebra", "none", false, Some("123456")),
        ("three_line", "#1E3A8A", false, Some("123456")),
        ("grid", "#1E3A8A", false, Some("FFFFFF")),
        ("zebra", "#1E3A8A", false, Some("FFFFFF")),
        ("grid", "#1E3A8A", true, None),
    ] {
        style.table.style = mode.into();
        style.table.header_bg = background.into();
        let meta = shell.existing_meta.as_mut().unwrap();
        meta.profile = style.clone();
        meta.role_map.table = mapped.then(|| "ReportTable".into());
        let out = compile_docx_with_sanitized_shell_and_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let xml = read_docx_part(&out, "word/document.xml");
        let header = xml
            .split_once("<w:tr>")
            .unwrap()
            .1
            .split_once("</w:tr>")
            .unwrap()
            .0;
        let (label, manual) = header.split_once("</w:tc>").unwrap();
        assert!(manual.contains(r#"<w:color w:val="CC0000""#));
        if let Some(color) = expected {
            assert!(
                label.contains(&format!(r#"<w:color w:val="{color}""#)),
                "{mode} {background}: {label}"
            );
        } else {
            assert!(xml.contains(r#"<w:tblStyle w:val="ReportTable""#));
            assert!(!label.contains("<w:color "));
        }
        assert_eq!(
            header.matches("<w:shd ").count(),
            if expected == Some("FFFFFF") { 2 } else { 0 }
        );
    }
}

#[test]
fn test_e02_t06_native_shell_logo_header_docpr_offset_and_part_collision_guard() {
    let png_1x1 = STANDARD.decode(TINY_PNG_B64).unwrap();
    let header_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:p><w:r><w:drawing><wp:inline><wp:docPr id="4" name="CorpLogo"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
</w:hdr>"#;
    let header_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>"#;
    let settings_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:attachedTemplate r:id="rId9"/>
  <w:evenAndOddHeaders/>
</w:settings>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>"#;
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="CorpNormal" w:default="1"><w:name w:val="Normal"/></w:style>
</w:styles>"#;

    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
        ("word/header1.xml", header_xml),
        ("word/_rels/header1.xml.rels", header_rels),
        ("word/media/image1.png", &png_1x1),
        ("word/settings.xml", settings_xml),
        (
            "word/_rels/settings.xml.rels",
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#,
        ),
        ("word/_rels/document.xml.rels", doc_rels),
    ]);

    let style = sample_gbt9704_style();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw_dotx,
        &style,
        "CorpLogoTest",
        None,
        None,
        None,
    )
    .unwrap();
    let data_uri = format!("data:image/png;base64,{}", STANDARD.encode(&png_1x1));
    let doc = DocDocument {
        id: "doc-logo".to_string(),
        title: "Logo 碰撞测试".to_string(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Image {
            id: "img1".to_string(),
            src: data_uri,
            alt: Some("正文图".to_string()),
            caption: None,
            width_mm: Some(40.0),
            layout: None,
            align: Some("center".to_string()),
        }],
    };

    let docx_bytes =
        compile_docx_bytes_with_native_shell(&doc, &entry.profile, &clean_dotx, None, None, None)
            .unwrap();
    let mut arc = ZipArchive::new(Cursor::new(docx_bytes)).unwrap();

    // Must not keep CT_TEMPLATE, settings.xml.rels, attachedTemplate, or customXml
    let ct = read_zip_string(&mut arc, "[Content_Types].xml");
    assert!(ct.contains("wordprocessingml.document.main+xml"));
    assert!(!ct.contains("wordprocessingml.template.main+xml"));
    assert!(arc.by_name("word/_rels/settings.xml.rels").is_err());
    assert!(arc.by_name("customXml/item1.xml").is_err());
    assert!(arc.by_name("docProps/custom.xml").is_err());

    let settings = read_zip_string(&mut arc, "word/settings.xml");
    assert!(!settings.contains("attachedTemplate"));
    assert!(settings.contains("evenAndOddHeaders"));

    // Both corporate logo (media/image1.png) and body image (media/od_0_*.png) coexist safely
    assert!(arc.by_name("word/media/image1.png").is_ok());
    let has_od_media = (0..arc.len()).any(|i| {
        arc.by_index(i)
            .unwrap()
            .name()
            .starts_with("word/media/od_0_")
    });
    assert!(
        has_od_media,
        "body image must use collision-free media/od_0_*"
    );

    let doc_out = read_zip_string(&mut arc, "word/document.xml");
    assert!(
        doc_out.contains("wp:docPr id=\"5\""),
        "body docPr id must be offset past header id=4: {doc_out}"
    );
    let doc_rels_out = read_zip_string(&mut arc, "word/_rels/document.xml.rels");
    assert!(doc_rels_out.contains("Id=\"rIdOd1\""));
}

#[test]
fn test_e02_t06_native_shell_numbering_merge_max_plus_1_and_schema_order() {
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="BodyA" w:default="1"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let numbering_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="9"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:num w:numId="12"><w:abstractNumId w:val="9"/></w:num>
</w:numbering>"#;
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;

    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
        ("word/numbering.xml", numbering_xml),
    ]);
    let style = sample_gbt9704_style();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw_dotx, &style, "NumMerge", None, None, None,
    )
    .unwrap();
    let doc = DocDocument {
        id: "doc-num".to_string(),
        title: "Numbering Merge".to_string(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::List {
                id: "l1".to_string(),
                ordered: false,
                items: vec![vec![TextRun::plain("Bullet 1")]],
            },
            DocBlock::List {
                id: "l2".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("Ordered A")]],
            },
            DocBlock::List {
                id: "l3".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("Ordered B")]],
            },
        ],
    };

    let bytes =
        compile_docx_bytes_with_native_shell(&doc, &entry.profile, &clean_dotx, None, None, None)
            .unwrap();
    let mut arc = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let num_out = read_zip_string(&mut arc, "word/numbering.xml");
    let doc_out = read_zip_string(&mut arc, "word/document.xml");

    assert!(num_out.contains("w:abstractNumId=\"10\""));
    assert!(num_out.contains("w:abstractNumId=\"11\""));
    assert!(num_out.contains("w:numId=\"13\""));
    assert!(num_out.contains("w:numId=\"14\""));
    assert!(num_out.contains("w:numId=\"15\""));

    // All abstractNum elements MUST precede the very first <w:num element
    let last_abs = num_out.rfind("<w:abstractNum ").unwrap();
    let first_num = num_out.find("<w:num ").unwrap();
    assert!(
        last_abs < first_num,
        "abstractNum must come strictly before first w:num: {num_out}"
    );
    assert!(doc_out.contains("w:numId w:val=\"13\""));
    assert!(doc_out.contains("w:numId w:val=\"14\""));
    assert!(doc_out.contains("w:numId w:val=\"15\""));
}

#[test]
fn test_e02_t06_native_shell_styleref_diff_patch_preserves_snaptogrid_and_kinsoku() {
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="CorpBody" w:default="1">
    <w:name w:val="Normal"/>
    <w:pPr><w:kinsoku w:val="1"/><w:snapToGrid/><w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="UntouchedQuote">
    <w:name w:val="Quote"/>
    <w:pPr><w:snapToGrid w:val="0"/><w:spacing w:line="300" w:lineRule="auto"/></w:pPr>
  </w:style>
</w:styles>"#
        .as_bytes();
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;

    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
    ]);
    let base = sample_gbt9704_style();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw_dotx,
        &base,
        "DiffPatch",
        None,
        None,
        None,
    )
    .unwrap();

    // Mutate only body font size & space_after in effective profile
    let mut effective = entry.profile.clone();
    effective.typography.body.size_pt = 14.0;
    effective.typography.body.space_after_pt = 8.0;

    let doc = DocDocument {
        id: "doc-diff".to_string(),
        title: "Diff Patch".to_string(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p1".to_string(),
                runs: vec![
                    TextRun::plain("纯正继承母版样式"),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "局部加粗".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    },
                ],
                indent: None,
                align: None,
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: None,
                text: "引用段落".to_string(),
                variant: None,
            },
        ],
    };

    let bytes =
        compile_docx_bytes_with_native_shell(&doc, &effective, &clean_dotx, None, None, None)
            .unwrap();
    let mut arc = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let styles_out = read_zip_string(&mut arc, "word/styles.xml");
    let doc_out = read_zip_string(&mut arc, "word/document.xml");

    // CorpBody retains untouched kinsoku & snapToGrid while updating sz=28 and CT_PPrBase order
    assert!(styles_out.contains("<w:kinsoku w:val=\"1\"/>"));
    assert!(styles_out.contains("<w:snapToGrid/>"));
    assert!(styles_out.contains("w:sz w:val=\"28\""));
    let k_pos = styles_out.find("<w:kinsoku").unwrap();
    let sg_pos = styles_out.find("<w:snapToGrid/>").unwrap();
    let sp_pos = styles_out
        .find("<w:spacing w:before=\"0\" w:after=\"160\"")
        .unwrap();
    assert!(k_pos < sg_pos && sg_pos < sp_pos);
    // UntouchedQuote preserved cleanly
    assert!(styles_out.contains("<w:snapToGrid w:val=\"0\"/>"));

    // Body XML uses StyleRef without blasting font/size/spacing directly onto plain runs/paragraphs
    assert!(doc_out.contains("<w:pStyle w:val=\"CorpBody\"/>"));
    assert!(doc_out.contains("<w:pStyle w:val=\"UntouchedQuote\"/>"));
    assert!(!doc_out.contains("w:eastAsia=\"仿宋_GB2312\""));
    assert!(doc_out.contains("<w:r><w:t xml:space=\"preserve\">纯正继承母版样式</w:t></w:r>"));
    assert!(
        doc_out.contains("<w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space=\"preserve\">局部加粗</w:t>")
    );
}

#[test]
fn test_e02_t06_native_shell_heading_numbering_native_vs_suppress_and_builtin_dotx() {
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="MyH1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr>
  </w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum>
  <w:num w:numId="5"><w:abstractNumId w:val="5"/></w:num>
</w:numbering>"#
        .as_bytes();
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;
    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
        ("word/numbering.xml", numbering_xml),
    ]);
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw_dotx,
        &sample_gbt9704_style(),
        "DoubleHeading",
        None,
        None,
        None,
    )
    .unwrap();
    assert!(
        entry
            .double_numbering
            .as_ref()
            .unwrap()
            .has_native_heading_numbering
    );

    let mut eff = entry.profile.clone();
    eff.numbering.enabled = true;
    eff.numbering.h1_pattern = "{zh1}、".to_string();

    let doc = DocDocument {
        id: "doc-dn".to_string(),
        title: "Double Num".to_string(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "章节总则".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(true),
        }],
    };

    // Case A: native -> omits OneDoc text prefix and keeps template native w:numPr
    let native_bytes =
        compile_docx_bytes_with_native_shell(&doc, &eff, &clean_dotx, Some("native"), None, None)
            .unwrap();
    let mut arc_native = ZipArchive::new(Cursor::new(native_bytes)).unwrap();
    let doc_native = read_zip_string(&mut arc_native, "word/document.xml");
    assert!(!doc_native.contains("一、章节总则"));
    assert!(doc_native.contains(">章节总则</w:t>"));
    assert!(!doc_native.contains("<w:numId w:val=\"0\"/>"));

    // Case B: suppress -> emits OneDoc prefix AND suppresses native w:numPr
    let sup_bytes =
        compile_docx_bytes_with_native_shell(&doc, &eff, &clean_dotx, Some("suppress"), None, None)
            .unwrap();
    let mut arc_sup = ZipArchive::new(Cursor::new(sup_bytes)).unwrap();
    let doc_sup = read_zip_string(&mut arc_sup, "word/document.xml");
    let styles_sup = read_zip_string(&mut arc_sup, "word/styles.xml");
    assert!(doc_sup.contains("一、章节总则"));
    assert!(doc_sup.contains("<w:numId w:val=\"0\"/>"));
    assert!(styles_sup.contains("<w:numId w:val=\"0\"/>"));

    // Built-in preset -> dotx archive round-trip
    let builtin_dotx =
        compile_builtin_dotx_bytes(&preset_gov_gbt9704(), "builtin_generated").unwrap();
    let parsed_builtin = crate::template_pkg::read_dotx_entry_from_bytes(&builtin_dotx).unwrap();
    assert_eq!(parsed_builtin.source_kind, "builtin_generated");
    assert!(!parsed_builtin.shell_hash.is_empty());
    assert_eq!(parsed_builtin.id, "gov-gbt9704");
}

#[test]
fn native_numbering_uses_the_detected_numeric_style_only_for_the_affected_manual_level() {
    use super::slot_assembly_tests::{make_doc, read_docx_part, wrap_document_xml};
    use crate::models::{DotxMetadata, DotxRoleMap};
    use crate::template_pkg::{sanitize_source_word_bytes_with_mode, SlotExtractionRequest};

    let source = wrap_document_xml(concat!(
        r#"<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>Fixed</w:t></w:r></w:p>"#,
        "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>"
    ));
    let styles =
        br#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/>
        <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr>
        <w:rPr><w:rFonts w:eastAsia="SourceFont"/></w:rPr>
      </w:style>
    </w:styles>"#;
    let numbering = br#"<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
      <w:num w:numId="5"><w:abstractNumId w:val="5"/></w:num>
    </w:numbering>"#;
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", styles),
        ("word/numbering.xml", numbering),
    ]);
    let mut shell =
        sanitize_source_word_bytes_with_mode(&raw, SlotExtractionRequest::AutoStrict).unwrap();
    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;
    style.numbering.h1_pattern = "{zh1}、".into();
    style.numbering.h2_pattern = "（{zh2}）".into();
    style.numbering.suffix = Some("none".into());
    style.typography.h1.font_zh = "ManualFont".into();
    let role_map = DotxRoleMap::default();
    let (report, fonts) =
        crate::docx_inspector::inspect_studio_shell_safety(&shell, &style, &role_map);
    assert_eq!(report.affected_roles.len(), 1);
    assert_eq!(report.affected_roles[0].style_id, "1");
    shell.existing_meta = Some(DotxMetadata {
        template_id: style.id.clone(),
        shell_hash: "test".into(),
        meta_version: 2,
        source_kind: "user-dotx".into(),
        profile: style.clone(),
        role_map,
        fonts,
        double_numbering: Some(report),
        slot_meta: None,
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    });
    let heading = |level, text: &str| DocBlock::Heading {
        id: format!("h{level}"),
        level,
        text: text.into(),
        num_prefix: None,
        runs: None,
        layout_ref: None,
        numbered: Some(true),
    };
    let doc = make_doc(&style, vec![heading(1, "Chapter"), heading(2, "Section")]);
    for choice in ["native", "suppress"] {
        let out = compile_docx_with_sanitized_shell_and_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions {
                heading_numbering_override: Some(choice),
                ..Default::default()
            },
        )
        .unwrap();
        let xml = read_docx_part(&out, "word/document.xml");
        let chapter = xml.split("</w:p>").find(|p| p.contains("Chapter")).unwrap();
        assert!(chapter.contains(r#"w:eastAsia="ManualFont""#));
        assert!(xml.contains("（一）Section"));
        assert!(xml.contains(&shell.prefix_xml));
        assert_eq!(
            read_docx_part(&out, "word/styles.xml"),
            shell.styles_xml.as_deref().unwrap()
        );
        if choice == "native" {
            assert!(chapter.contains(r#"<w:pStyle w:val="1"/>"#));
            assert!(chapter.contains(">Chapter</w:t>"));
            assert!(!chapter.contains(r#"<w:numId w:val="0"/>"#));
        } else {
            assert!(chapter.contains("一、Chapter"));
            assert!(chapter.contains(r#"<w:numId w:val="0"/>"#));
        }
    }
    assert_eq!(
        shell.existing_meta.as_ref().unwrap().role_map,
        DotxRoleMap::default()
    );
}

#[test]
fn test_e02_t06_patch_settings_xml_enforces_ecma376_ct_settings_order() {
    let existing = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
        r#"<w:view w:val="print"/>"#,
        r#"<w:zoom w:percent="100"/>"#,
        r#"<w:defaultTabStop w:val="420"/>"#,
        r#"<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word/2013/wordml" w:val="15"/></w:compat>"#,
        r#"<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/>"#,
        r#"</w:settings>"#
    );
    let patched = String::from_utf8(
        super::super::ooxml_patch::patch_settings_xml(Some(existing), true, true).unwrap(),
    )
    .unwrap();

    let view_pos = patched.find("<w:view").unwrap();
    let zoom_pos = patched.find("<w:zoom").unwrap();
    let tab_pos = patched.find("<w:defaultTabStop").unwrap();
    let eo_pos = patched.find("<w:evenAndOddHeaders").unwrap();
    let upd_pos = patched.find("<w:updateFields").unwrap();
    let compat_pos = patched.find("<w:compat").unwrap();
    let lang_pos = patched.find("<w:themeFontLang").unwrap();

    assert!(view_pos < zoom_pos && zoom_pos < tab_pos);
    assert!(tab_pos < eo_pos);
    assert!(eo_pos < upd_pos);
    assert!(upd_pos < compat_pos && compat_pos < lang_pos);
}

#[test]
fn test_e04_t04_native_shell_compile_passes_doc_fields_automatically() {
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>{{issuer}}</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
        ("word/_rels/document.xml.rels", doc_rels),
    ]);
    let style = sample_gbt9704_style();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw_dotx,
        &style,
        "FieldPassThroughDotx",
        None,
        None,
        None,
    )
    .expect("import_or_refresh_dotx_package failed");
    assert!(entry
        .fields
        .as_ref()
        .is_some_and(|fs| fs.iter().any(|f| f.key == "issuer")));

    let mut fields = std::collections::BTreeMap::new();
    fields.insert("issuer".to_string(), "国务院办公厅".to_string());
    let doc = DocDocument {
        id: "doc-field-pass".to_string(),
        title: "字段透传测试".to_string(),
        style_profile_id: entry.id.clone(),
        fields: Some(fields),
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            layout_ref: None,
            id: "p1".to_string(),
            runs: vec![TextRun::plain("正文测试")],
            align: None,
            indent: None,
        }],
    };

    let (compiled_bytes, _ledger) = compile_docx_with_native_shell_and_ledger(
        &doc,
        &style,
        &clean_dotx,
        None,
        None,
        None,
        zip::CompressionMethod::Deflated,
    )
    .expect("compile_docx_with_native_shell_and_ledger failed");

    let mut arc = ZipArchive::new(Cursor::new(compiled_bytes)).unwrap();
    let compiled_doc_xml = read_zip_string(&mut arc, "word/document.xml");
    assert!(compiled_doc_xml.contains("国务院办公厅"));
    assert!(!compiled_doc_xml.contains("{{issuer}}"));
    let custom_props = read_zip_string(&mut arc, "docProps/custom.xml");
    assert!(custom_props.contains("国务院办公厅"));
}
