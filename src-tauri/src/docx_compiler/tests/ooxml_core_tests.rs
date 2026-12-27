use super::super::*;
use super::helpers::{assert_all_xml_valid, read_zip_string};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::ooxml::spec::mm_to_twips;
use crate::style_store::presets::{
    preset_gov_gbt9704, preset_gov_gbt9704 as sample_gbt9704_style, preset_modern_report,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[test]
fn script_emphasis_preserves_legacy_pairs_and_separate_sparse_overrides() {
    use crate::ooxml::xml_writer::{finish_writer, new_writer};
    let mut profile = sample_gbt9704_style().typography.body;
    profile.bold = false;
    profile.italic = false;
    for (json, expected) in [
        (
            serde_json::json!({"text":"A","bold":false,"italic":true}),
            r#"<w:b w:val="0"/><w:bCs w:val="0"/><w:i/><w:iCs/>"#,
        ),
        (
            serde_json::json!({"text":"B","typography":{"boldCs":"on","italicCs":"off"}}),
            r#"<w:bCs/><w:iCs w:val="0"/>"#,
        ),
        (
            serde_json::json!({"text":"C","bold":true,"italic":false,"typography":{"boldCs":"inherit","italicCs":"inherit"}}),
            r#"<w:b/><w:i w:val="0"/>"#,
        ),
        (
            serde_json::json!({"text":"D","bold":false,"italic":true,"typography":{"boldCs":"on","italicCs":"off"}}),
            r#"<w:b w:val="0"/><w:bCs/><w:i/><w:iCs w:val="0"/>"#,
        ),
    ] {
        let run: TextRun = serde_json::from_value(json).unwrap();
        for sparse in [true, false] {
            let mut writer = new_writer();
            if sparse {
                style_builder::write_styleref_run(&mut writer, &run, 10.).unwrap();
            } else {
                style_builder::write_profile_run(&mut writer, &profile, &run, true).unwrap();
            }
            let xml = String::from_utf8(finish_writer(writer).unwrap()).unwrap();
            let flags = xml
                .split_inclusive('>')
                .filter(|s| s.starts_with("<w:b") || s.starts_with("<w:i"))
                .collect::<String>();
            assert_eq!(flags, expected, "{xml}");
        }
    }
}

#[test]
fn run_typography_preserves_sparse_and_profile_defaults_with_explicit_resets() {
    use crate::ooxml::xml_writer::{finish_writer, new_writer};
    let mut run: TextRun = serde_json::from_value(serde_json::json!({
        "text":"  ", "typography":{"ascii":"A & B","hint":"default","snapToGrid":false,"spacingTwips":0}
    })).unwrap();
    let mut w = new_writer();
    style_builder::write_styleref_run(&mut w, &run, 10.0).unwrap();
    let sparse = String::from_utf8(finish_writer(w).unwrap()).unwrap();
    assert_eq!(
        sparse,
        r#"<w:r><w:rPr><w:rFonts w:ascii="A &amp; B" w:hint="default"/><w:snapToGrid w:val="0"/><w:spacing w:val="0"/></w:rPr><w:t xml:space="preserve">  </w:t></w:r>"#
    );
    let p = run.typography.as_mut().unwrap();
    p.size_half_pt = Some(23);
    p.spacing_twips = Some(-4);
    p.east_asia = Some("East".into());
    let mut style = sample_gbt9704_style();
    style.typography.body.font_en = "Latin".into();
    let mut w = new_writer();
    style_builder::write_run(&mut w, &style.typography.body, &run).unwrap();
    let full = String::from_utf8(finish_writer(w).unwrap()).unwrap();
    assert!(full.contains(r#"<w:rFonts w:ascii="A &amp; B" w:hAnsi="Latin" w:eastAsia="East" w:cs="Latin" w:hint="default"/>"#));
    assert!(full.contains(r#"<w:spacing w:val="-4"/><w:sz w:val="23"/><w:szCs w:val="23"/>"#));
}

#[test]
fn test_compile_docx_produces_valid_ooxml_parts() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-1".to_string(),
        title: "关于推进数字化办公的通知".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-23T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "b1".to_string(),
                text: "关于推进全流程无纸化办公的通知".to_string(),
            },
            DocBlock::Divider {
                id: "b2".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::Heading {
                id: "b3".to_string(),
                level: 1,
                text: "总体要求".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "b4".to_string(),
                runs: vec![
                    TextRun::plain("各部门应当坚持"),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "统一规范、安全高效".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    },
                    TextRun::plain("的原则落实相关工作。"),
                ],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "b5".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("完成基础设施升级")],
                    vec![TextRun::plain("统一文档排版模板")],
                ],
            },
            DocBlock::Quote {
                id: "b6".to_string(),
                title: Some("工作提示".to_string()),
                text: "请于本月底前报送实施台账。".to_string(),
                variant: Some("note".to_string()),
            },
            DocBlock::CodeBlock {
                id: "b7".to_string(),
                language: Some("json".to_string()),
                code: "{\"status\": \"ok\"}".to_string(),
            },
            DocBlock::Table {
                id: "b8".to_string(),
                caption: Some("表1 阶段任务安排".to_string()),
                headers: vec![
                    "阶段".to_string(),
                    "负责人".to_string(),
                    "截止日期".to_string(),
                ],
                rows: vec![
                    vec![
                        "一期".to_string(),
                        "信息中心".to_string(),
                        "12月10日".to_string(),
                    ],
                    vec![
                        "二期".to_string(),
                        "办公室".to_string(),
                        "12月30日".to_string(),
                    ],
                ],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
            DocBlock::PageBreak {
                id: "b9".to_string(),
                layout_ref: None,
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile_docx_bytes failed");
    assert!(bytes.len() > 1500);

    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    let expected_files = [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/_rels/document.xml.rels",
        "word/styles.xml",
        "word/numbering.xml",
        "word/header1.xml",
        "word/footer1.xml",
        "word/document.xml",
    ];
    for name in expected_files {
        let mut file = archive.by_name(name).expect(name);
        let mut xml = String::new();
        file.read_to_string(&mut xml).expect("read xml");
        let mut reader = Reader::from_str(&xml);
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Eof) => break,
                Ok(_) => {}
                Err(e) => panic!("XML parse error in {}: {:?}", name, e),
            }
            buf.clear();
        }
        if name == "word/document.xml" {
            assert!(xml.contains("w:eastAsia=\"仿宋_GB2312\""));
            assert!(xml.contains("w:firstLineChars=\"200\""));
            assert!(xml.contains("w:lineRule=\"exact\""));
            assert!(xml.contains("w:tblHeader"));
            assert!(xml.contains("一、总体要求"));
            assert!(xml.contains("thickThinSmallGap"));
        }
    }
}

#[test]
fn test_multi_section_cover_roman_arabic_and_landscape_table() {
    let mut style = sample_gbt9704_style();
    style.header_footer.show_header = true;
    style.header_footer.header_text = "标准页眉".to_string();
    style.header_footer.different_first_page = Some(true);
    style.header_footer.different_odd_even = Some(true);
    style.header_footer.even_header_text = Some("偶数页页眉".to_string());

    let doc = DocDocument {
        id: "doc-sec".to_string(),
        title: "多节排版方案".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-26".to_string(),
        blocks: vec![
            // Section 0: Cover with differentFirstPage
            DocBlock::Title {
                id: "c1".to_string(),
                text: "企业级文档工程白皮书".to_string(),
            },
            DocBlock::Subtitle {
                id: "c2".to_string(),
                text: "2026 年度版本".to_string(),
            },
            // Section 1: Roman front-matter
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("前置部分".to_string()),
                footer_text: None,
                label: Some("目录节".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            // Section 2: Arabic body
            DocBlock::SectionBreak {
                id: "sb2".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: Some("正文节".to_string()),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "系统架构".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p1".to_string(),
                runs: vec![TextRun::plain("正文第一页采用阿拉伯数字连续页码。")],
                indent: None,
                align: None,
            },
            // Section 3: Landscape wide table
            DocBlock::SectionBreak {
                id: "sb3".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: Some("附录：宽表".to_string()),
                footer_text: None,
                label: Some("横向宽表节".to_string()),
            },
            DocBlock::Table {
                id: "wt1".to_string(),
                caption: Some("表1 横向全宽对比矩阵".to_string()),
                headers: vec!["维度".to_string(), "方案A".to_string(), "方案B".to_string()],
                rows: vec![vec![
                    "吞吐".to_string(),
                    "10k/s".to_string(),
                    "50k/s".to_string(),
                ]],
                col_widths: Some(vec![1.0, 2.0, 3.0]),
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    assert_all_xml_valid(&mut archive);

    let settings = read_zip_string(&mut archive, "word/settings.xml");
    assert!(settings.contains("<w:evenAndOddHeaders/>"));
    assert!(settings.contains("<w:updateFields w:val=\"true\"/>"));

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    // 4 sections => 4 <w:sectPr> (3 inline in <w:pPr>, 1 at body end)
    assert_eq!(doc_xml.matches("<w:sectPr>").count(), 4);
    assert!(doc_xml.contains("<w:titlePg/>"));
    assert!(doc_xml.contains("w:type=\"first\""));
    assert!(doc_xml.contains("w:type=\"even\""));
    assert!(doc_xml.contains("<w:pgNumType w:fmt=\"lowerRoman\" w:start=\"1\"/>"));
    assert!(doc_xml.contains("<w:pgNumType w:fmt=\"decimal\" w:start=\"1\"/>"));

    // Landscape A4: w=16838, h=11906, orient=landscape
    let land_w = mm_to_twips(297.0);
    let land_h = mm_to_twips(210.0);
    let land_sz_xml = format!(
        "<w:pgSz w:w=\"{}\" w:h=\"{}\" w:orient=\"landscape\"/>",
        land_w, land_h
    );
    assert!(doc_xml.contains(&land_sz_xml));

    // Wide table inside landscape section uses landscape content_twips!
    let land_content_twips = land_w - mm_to_twips(28.0) - mm_to_twips(26.0);
    assert!(land_content_twips > 13000);
    let land_tbl_w = format!("<w:tblW w:w=\"{}\" w:type=\"dxa\"/>", land_content_twips);
    assert!(doc_xml.contains(&land_tbl_w));
}

#[test]
fn test_od1_heading_numbering_disabled_vs_enabled_native_and_idempotent() {
    let mut style = sample_gbt9704_style();
    assert!(!style.numbering.enabled);

    let doc = DocDocument {
        id: "doc-num".to_string(),
        title: "编号策略测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h0".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(false),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "显式前缀标题".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 1,
                text: "无前缀标题".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2-sub".to_string(),
                level: 2,
                text: "二级子标题".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
        ],
    };

    // 1. numbering.enabled == false: only explicit num_prefix renders prefix
    let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let xml = read_zip_string(&mut archive, "word/document.xml");
    assert!(xml.contains(">摘要<"));
    assert!(xml.contains(">一、显式前缀标题<"));
    assert!(xml.contains(">无前缀标题<"));
    assert!(xml.contains(">二级子标题<"));
    assert!(!xml.contains("一、摘要"));
    assert!(!xml.contains("二、无前缀标题"));

    // 2. OD-1 B: numbering.enabled == true computes & injects missing prefixes natively in Rust
    // while keeping transitional explicit num_prefix idempotent and respecting numbered=false
    style.numbering.enabled = true;
    let bytes2 = compile_docx_bytes(&doc, &style).expect("compile with enabled failed");
    let mut archive2 = ZipArchive::new(Cursor::new(bytes2)).unwrap();
    let xml2 = read_zip_string(&mut archive2, "word/document.xml");
    assert!(xml2.contains(">摘要<"));
    assert!(!xml2.contains("一、摘要"));
    assert!(xml2.contains(">一、显式前缀标题<"));
    assert!(!xml2.contains("一、一、显式前缀标题"));
    assert!(xml2.contains(">二、无前缀标题<"));
    assert!(xml2.contains(">（一）二级子标题<"));
}

#[test]
fn test_baseline_ooxml_parts_compatibility_lang_and_font_table() {
    let mut style = preset_modern_report();
    style.header_footer.different_odd_even = None;
    let doc = DocDocument {
        id: "doc-baseline-ooxml".to_string(),
        title: "OOXML 基线测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            layout_ref: None,
            id: "p1".to_string(),
            runs: vec![TextRun::plain("基线文本")],
            indent: None,
            align: None,
        }],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile baseline ooxml docx");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("open zip");

    let mut names = Vec::new();
    for i in 0..archive.len() {
        names.push(archive.by_index(i).unwrap().name().to_string());
    }
    assert!(names.contains(&"word/settings.xml".to_string()));
    assert!(names.contains(&"word/theme/theme1.xml".to_string()));
    assert!(names.contains(&"word/fontTable.xml".to_string()));

    let ct_xml = read_zip_string(&mut archive, "[Content_Types].xml");
    let rels_xml = read_zip_string(&mut archive, "word/_rels/document.xml.rels");
    let settings_xml = read_zip_string(&mut archive, "word/settings.xml");
    let theme_xml = read_zip_string(&mut archive, "word/theme/theme1.xml");
    let font_table_xml = read_zip_string(&mut archive, "word/fontTable.xml");
    let styles_xml = read_zip_string(&mut archive, "word/styles.xml");
    let doc_xml = read_zip_string(&mut archive, "word/document.xml");

    assert!(ct_xml.contains("PartName=\"/word/settings.xml\""));
    assert!(ct_xml.contains("PartName=\"/word/theme/theme1.xml\""));
    assert!(ct_xml.contains("PartName=\"/word/fontTable.xml\""));
    assert!(rels_xml.contains("Target=\"settings.xml\""));
    assert!(rels_xml.contains("Target=\"theme/theme1.xml\""));
    assert!(rels_xml.contains("Target=\"fontTable.xml\""));

    // compatibilityMode="15" is emitted unconditionally; evenAndOddHeaders & updateFields remain conditional
    assert!(settings_xml.contains("w:name=\"compatibilityMode\""));
    assert!(settings_xml.contains("w:uri=\"http://schemas.microsoft.com/office/word/2013/wordml\""));
    assert!(settings_xml.contains("w:val=\"15\""));
    assert!(!settings_xml.contains("<w:evenAndOddHeaders/>"));
    assert!(!settings_xml.contains("<w:updateFields"));

    assert!(theme_xml.contains("<a:theme "));
    assert!(theme_xml.contains("<a:fontScheme"));
    assert!(font_table_xml.contains("w:name=\"Consolas\""));
    assert!(font_table_xml.contains(&format!("w:name=\"{}\"", style.typography.body.font_zh)));
    assert!(font_table_xml.contains(&format!("w:name=\"{}\"", style.typography.body.font_en)));

    // DocDefaults & explicit runs carry w:lang w:val="en-US" w:eastAsia="zh-CN"
    assert!(styles_xml.contains("<w:lang w:val=\"en-US\" w:eastAsia=\"zh-CN\"/>"));
    assert!(doc_xml.contains("<w:lang w:val=\"en-US\" w:eastAsia=\"zh-CN\"/>"));
}

#[test]
fn test_sect_pr_schema_order_configurable_pg_mar_and_doc_grid() {
    let mut style = preset_modern_report();
    style.header_footer.show_header = true;
    style.header_footer.header_text = "测试页眉".to_string();
    style.header_footer.different_first_page = Some(true);
    style.page.header_distance_mm = Some(15.0);
    style.page.footer_distance_mm = Some(17.5);
    style.page.gutter_mm = Some(10.0);
    style.page.doc_grid_type = Some("linesAndChars".to_string());
    style.page.doc_grid_line_pitch_pt = Some(15.6);
    style.page.doc_grid_char_space_pt = Some(1.5);

    let doc = DocDocument {
        id: "doc-docgrid".to_string(),
        title: "网格与页边距测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p0".to_string(),
                runs: vec![TextRun::plain("前置内容")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(true),
                header_text: None,
                footer_text: None,
                label: Some("网格节".to_string()),
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p1".to_string(),
                runs: vec![TextRun::plain("内容")],
                indent: None,
                align: None,
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile linesAndChars docGrid");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("open zip");
    let doc_xml = read_zip_string(&mut archive, "word/document.xml");

    // 15mm -> 850 twips, 17.5mm -> 992 twips, 10mm -> 567 twips
    assert!(doc_xml.contains("w:header=\"850\" w:footer=\"992\" w:gutter=\"567\""));
    // 15.6pt -> 312 twips; 1.5pt -> 6144 (1/4096 pt units)
    assert!(doc_xml.contains(
        "<w:docGrid w:type=\"linesAndChars\" w:linePitch=\"312\" w:charSpace=\"6144\"/>"
    ));

    // Verify strict CT_SectPr child order: headerReference -> footerReference -> type -> pgSz -> pgMar -> pgNumType -> titlePg -> docGrid
    let sect_start = doc_xml.rfind("<w:sectPr>").unwrap();
    let sect_xml = &doc_xml[sect_start..];
    let pos_hdr = sect_xml.find("<w:headerReference").unwrap();
    let pos_ftr = sect_xml.find("<w:footerReference").unwrap();
    let pos_type = sect_xml.find("<w:type").unwrap();
    let pos_sz = sect_xml.find("<w:pgSz").unwrap();
    let pos_mar = sect_xml.find("<w:pgMar").unwrap();
    let pos_num = sect_xml.find("<w:pgNumType").unwrap();
    let pos_title_pg = sect_xml.find("<w:titlePg").unwrap();
    let pos_grid = sect_xml.find("<w:docGrid").unwrap();
    assert!(
        pos_hdr < pos_ftr
            && pos_ftr < pos_type
            && pos_type < pos_sz
            && pos_sz < pos_mar
            && pos_mar < pos_num
            && pos_num < pos_title_pg
            && pos_title_pg < pos_grid,
        "CT_SectPr child order violated: {sect_xml}"
    );

    // "none" maps to OOXML w:type="default"
    style.page.doc_grid_type = Some("none".to_string());
    style.page.doc_grid_line_pitch_pt = Some(20.0);
    style.page.doc_grid_char_space_pt = None;
    let bytes_none = compile_docx_bytes(&doc, &style).expect("compile default docGrid");
    let mut archive_none = ZipArchive::new(Cursor::new(bytes_none)).expect("open none zip");
    let doc_xml_none = read_zip_string(&mut archive_none, "word/document.xml");
    assert!(doc_xml_none.contains("<w:docGrid w:type=\"default\" w:linePitch=\"400\"/>"));
}

#[test]
fn test_at_least_line_spacing_in_styles_and_paragraphs() {
    let mut style = preset_modern_report();
    style.typography.body.line_spacing_rule = "atLeast".to_string();
    style.typography.body.line_spacing_value = 24.0;
    style.typography.h1.line_spacing_rule = "atLeast".to_string();
    style.typography.h1.line_spacing_value = 30.0;

    let doc = DocDocument {
        id: "doc-atleast".to_string(),
        title: "最小行距测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "章节标题".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p1".to_string(),
                runs: vec![TextRun::plain("最小行距正文")],
                indent: None,
                align: None,
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile atLeast docx");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("open zip");
    let styles_xml = read_zip_string(&mut archive, "word/styles.xml");
    let doc_xml = read_zip_string(&mut archive, "word/document.xml");

    assert!(
        styles_xml.contains("w:line=\"480\" w:lineRule=\"atLeast\""),
        "Normal style must map 24pt atLeast to 480 twips: {styles_xml}"
    );
    assert!(
        styles_xml.contains("w:line=\"600\" w:lineRule=\"atLeast\""),
        "Heading1 style must map 30pt atLeast to 600 twips: {styles_xml}"
    );
    assert!(
        doc_xml.contains("w:line=\"480\" w:lineRule=\"atLeast\""),
        "Paragraph direct pPr must emit w:line=\"480\" w:lineRule=\"atLeast\""
    );
    assert!(
        doc_xml.contains("w:line=\"600\" w:lineRule=\"atLeast\""),
        "Heading direct pPr must emit w:line=\"600\" w:lineRule=\"atLeast\""
    );
}

#[test]
fn test_gbt9704_preset_odd_even_footers_and_page_number_typography() {
    let style = preset_gov_gbt9704();
    let doc = DocDocument {
        id: "doc-gbt9704-footer".to_string(),
        title: "公文页码奇偶对齐测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            layout_ref: None,
            id: "p1".to_string(),
            runs: vec![TextRun::plain("公文正文")],
            indent: None,
            align: None,
        }],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile gbt9704 docx");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("open zip");
    let settings_xml = read_zip_string(&mut archive, "word/settings.xml");
    let odd_ftr = read_zip_string(&mut archive, "word/footer1.xml");
    let even_ftr = read_zip_string(&mut archive, "word/footer2.xml");
    let doc_xml = read_zip_string(&mut archive, "word/document.xml");

    assert!(settings_xml.contains("<w:evenAndOddHeaders/>"));
    assert!(doc_xml.contains("w:type=\"even\""));
    // Odd/default footer: right-aligned, 14pt (28 half-pt), 宋体, em-dash wrap, zh-CN lang
    assert!(odd_ftr.contains("<w:jc w:val=\"right\"/>"));
    assert!(odd_ftr.contains("<w:sz w:val=\"28\"/>"));
    assert!(odd_ftr.contains("w:eastAsia=\"宋体\""));
    assert!(odd_ftr.contains("<w:lang w:val=\"en-US\" w:eastAsia=\"zh-CN\"/>"));
    assert!(odd_ftr.contains("— "));
    assert!(odd_ftr.contains("PAGE"));
    // Even footer: left-aligned, 14pt (28 half-pt), 宋体
    assert!(even_ftr.contains("<w:jc w:val=\"left\"/>"));
    assert!(even_ftr.contains("<w:sz w:val=\"28\"/>"));
    assert!(even_ftr.contains("w:eastAsia=\"宋体\""));
}
