use super::super::redline_xml::remap_rids_in_xml;
use super::super::*;
use super::helpers::assert_redline_part_references_closed;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use zip::ZipArchive;

#[test]
fn test_e02_t02_redline_proposed_section_break_custom_hf_closes_all_rids_and_parts() {
    let tmp_dir = TempTestDir::new("onedoc_e02_t02_section_break_union");
    let style = sample_gbt9704_style();

    // Case 1: base has TOC (occupying rId5 -> settings.xml), while proposed removes TOC
    // and adds 2 SectionBreaks with custom header/footer texts (allocating rId5..rId8 for
    // header2/footer2/header3/footer3), testing BOTH missing parts AND rId collision remapping.
    let base_doc = DocDocument {
        id: "doc-sb-base".to_string(),
        title: "分节红线测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("基准正文第一段。")],
                indent: None,
                align: None,
            },
        ],
    };

    let prop_doc = DocDocument {
        id: "doc-sb-prop".to_string(),
        title: "分节红线测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("修订正文第一段。")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("第二节自定义页眉".to_string()),
                footer_text: Some("第二节自定义页脚".to_string()),
                label: Some("第二节".to_string()),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p2".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("第二节正文。")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sb2".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("第三节横向页眉".to_string()),
                footer_text: Some("第三节横向页脚".to_string()),
                label: Some("第三节".to_string()),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p3".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("第三节附录。")],
                indent: None,
                align: None,
            },
        ],
    };

    let out_path = tmp_dir.path().join("redline_section_union.docx");
    export_docx_redline(
        &base_doc,
        &prop_doc,
        &style,
        &out_path.to_string_lossy(),
        Some("审校员".to_string()),
        None,
    )
    .expect("export_docx_redline failed");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let referenced_xmls = assert_redline_part_references_closed(&mut zip, "section_union");
    let joined = referenced_xmls.join("\n");
    assert!(
        joined.contains("第二节自定义页眉"),
        "missing custom section 1 header text in referenced parts"
    );
    assert!(
        joined.contains("第二节自定义页脚"),
        "missing custom section 1 footer text in referenced parts"
    );
    assert!(
        joined.contains("第三节横向页眉"),
        "missing custom section 2 header text in referenced parts"
    );
    assert!(
        joined.contains("第三节横向页脚"),
        "missing custom section 2 footer text in referenced parts"
    );
    // Base's settings.xml (rId5) must remain intact alongside remapped proposed headers/footers.
    assert!(zip.by_name("word/settings.xml").is_ok());
}

#[test]
fn test_e02_t02_redline_single_section_break_header_collision_toc_and_numbering_union() {
    let tmp_dir = TempTestDir::new("onedoc_e02_t02_collision_union");
    let style = sample_gbt9704_style();

    // Base has custom Section 0 header1.xml ("基准首节页眉") and 1 ordered list (numId=2).
    // Proposed overrides Section 0 header1.xml ("修订首节页眉") -> ZIP filename header1.xml collides,
    // adds a Toc (introducing word/settings.xml), adds 2 ordered lists (numId=2,3),
    // and adds ONE trailing SectionBreak with custom header/footer.
    let base_doc = DocDocument {
        id: "doc-col-base".to_string(),
        title: "碰撞并集测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("基准首节页眉".to_string()),
                footer_text: Some("基准首节页脚".to_string()),
                label: Some("首节".to_string()),
            },
            DocBlock::List {
                id: "ol1".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("基准有序项")]],
            },
        ],
    };

    let prop_doc = DocDocument {
        id: "doc-col-prop".to_string(),
        title: "碰撞并集测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("修订首节页眉".to_string()),
                footer_text: Some("基准首节页脚".to_string()),
                label: Some("首节".to_string()),
            },
            DocBlock::Toc {
                id: "toc-added".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::List {
                id: "ol1".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("基准有序项")]],
            },
            DocBlock::List {
                id: "ol2".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("新增第二个有序列表")]],
            },
            DocBlock::SectionBreak {
                id: "sb-tail".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("upperRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("新增末尾节页眉".to_string()),
                footer_text: Some("新增末尾节页脚".to_string()),
                label: Some("末尾节".to_string()),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-tail".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("末尾横版内容。")],
                indent: None,
                align: None,
            },
        ],
    };

    let out_path = tmp_dir.path().join("redline_collision_union.docx");
    export_docx_redline(
        &base_doc,
        &prop_doc,
        &style,
        &out_path.to_string_lossy(),
        None,
        None,
    )
    .expect("export_docx_redline failed");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let referenced_xmls = assert_redline_part_references_closed(&mut zip, "collision_union");
    let joined = referenced_xmls.join("\n");
    assert!(joined.contains("修订首节页眉"));
    assert!(joined.contains("新增末尾节页眉"));
    assert!(joined.contains("新增末尾节页脚"));

    let mut base_hdr = String::new();
    zip.by_name("word/header1.xml")
        .unwrap()
        .read_to_string(&mut base_hdr)
        .unwrap();
    assert!(
        base_hdr.contains("基准首节页眉"),
        "base header1.xml must not be overwritten on filename collision"
    );

    let mut settings_xml = String::new();
    zip.by_name("word/settings.xml")
        .unwrap()
        .read_to_string(&mut settings_xml)
        .unwrap();
    assert!(settings_xml.contains("<w:updateFields w:val=\"true\"/>"));

    let mut numbering_xml = String::new();
    zip.by_name("word/numbering.xml")
        .unwrap()
        .read_to_string(&mut numbering_xml)
        .unwrap();
    assert!(numbering_xml.contains("w:numId=\"3\""));
}

#[test]
fn test_e02_t02_remap_rids_single_pass_no_double_rewrite_and_ignores_text() {
    let mut map = HashMap::new();
    map.insert("rId5".to_string(), "rId6".to_string());
    map.insert("rId6".to_string(), "rId7".to_string());

    let input = r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId5"/><w:footerReference w:type="default" r:id="rId6"/></w:sectPr></w:pPr><w:r><w:t>literal r:id="rId5" inside text</w:t></w:r><w:r><w:drawing><a:blip r:embed="rId6"/></w:drawing></w:r></w:p>"#;
    let out = remap_rids_in_xml(input, &map);
    assert!(out.contains(r#"<w:headerReference w:type="default" r:id="rId6"/>"#));
    assert!(out.contains(r#"<w:footerReference w:type="default" r:id="rId7"/>"#));
    assert!(out.contains(r#"<a:blip r:embed="rId7"/>"#));
    assert!(out.contains(r#"<w:t>literal r:id="rId5" inside text</w:t>"#));
}
