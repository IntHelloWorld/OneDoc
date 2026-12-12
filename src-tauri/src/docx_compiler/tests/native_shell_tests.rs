use super::super::*;
use super::helpers::{read_zip_string, write_test_dotx, TINY_PNG_B64};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::{preset_gov_gbt9704, preset_gov_gbt9704 as sample_gbt9704_style};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::io::Cursor;
use zip::ZipArchive;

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
                id: "p1".to_string(),
                runs: vec![
                    TextRun::plain("纯正继承母版样式"),
                    TextRun {
                        text: "局部加粗".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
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
