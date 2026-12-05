use super::*;
use crate::common::image::{parse_image_dimensions, sniff_image_format};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::ooxml::spec::mm_to_twips;
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[test]
fn test_compile_docx_produces_valid_ooxml_parts() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-1".to_string(),
        title: "关于推进数字化办公的通知".to_string(),
        style_profile_id: style.id.clone(),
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
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "b4".to_string(),
                runs: vec![
                    TextRun::plain("各部门应当坚持"),
                    TextRun {
                        text: "统一规范、安全高效".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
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
                row_runs: None,
            },
            DocBlock::PageBreak {
                id: "b9".to_string(),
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

fn read_zip_string(archive: &mut ZipArchive<Cursor<Vec<u8>>>, name: &str) -> String {
    let mut file = archive.by_name(name).expect(name);
    let mut s = String::new();
    file.read_to_string(&mut s).expect("read xml string");
    s
}

fn assert_all_xml_valid(archive: &mut ZipArchive<Cursor<Vec<u8>>>) {
    let names: Vec<String> = (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string()))
        .collect();
    for name in names {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let xml = read_zip_string(archive, &name);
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
        }
    }
}

#[test]
fn test_ordered_lists_get_distinct_num_ids_with_restart() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-lists".to_string(),
        title: "列表编号重启测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-26".to_string(),
        blocks: vec![
            DocBlock::List {
                id: "l1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("第一项")],
                    vec![TextRun::plain("第二项")],
                ],
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("中间分隔段落")],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "l2".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("新列表第一项")],
                    vec![TextRun::plain("新列表第二项")],
                ],
            },
            DocBlock::List {
                id: "l3".to_string(),
                ordered: false,
                items: vec![vec![TextRun::plain("无序项目")]],
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    assert_all_xml_valid(&mut archive);

    let numbering = read_zip_string(&mut archive, "word/numbering.xml");
    assert!(numbering.contains("w:numId=\"1\""));
    assert!(numbering.contains("w:numId=\"2\""));
    assert!(numbering.contains("w:numId=\"3\""));
    assert_eq!(
        numbering.matches("<w:startOverride w:val=\"1\"/>").count(),
        2
    );

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    assert!(doc_xml.contains("<w:numId w:val=\"2\"/>"));
    assert!(doc_xml.contains("<w:numId w:val=\"3\"/>"));
    assert!(doc_xml.contains("<w:numId w:val=\"1\"/>"));
}

#[test]
fn test_image_dimensions_and_embedding() {
    // PNG header: 120x80
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&120u32.to_be_bytes());
    png.extend_from_slice(&80u32.to_be_bytes());
    png.extend_from_slice(&[8, 2, 0, 0, 0]);
    assert_eq!(parse_image_dimensions(&png), (120, 80));

    // GIF89a header: 320x240
    let mut gif = b"GIF89a".to_vec();
    gif.extend_from_slice(&320u16.to_le_bytes());
    gif.extend_from_slice(&240u16.to_le_bytes());
    assert_eq!(parse_image_dimensions(&gif), (320, 240));

    // JPEG SOF0 header: 800x600
    let jpg = vec![
        0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x11, 0x00,
        0xFF, 0xD9,
    ];
    assert_eq!(parse_image_dimensions(&jpg), (800, 600));

    // WebP VP8L header: 64x32
    let bits: u32 = (64 - 1) | ((32 - 1) << 14);
    let mut webp = Vec::new();
    webp.extend_from_slice(b"RIFF");
    webp.extend_from_slice(&20u32.to_le_bytes());
    webp.extend_from_slice(b"WEBP");
    webp.extend_from_slice(b"VP8L");
    webp.extend_from_slice(&5u32.to_le_bytes());
    webp.push(0x2F);
    webp.extend_from_slice(&bits.to_le_bytes());
    assert_eq!(parse_image_dimensions(&webp), (64, 32));

    // Fallback
    assert_eq!(parse_image_dimensions(b"not-an-image"), (640, 400));

    let style = sample_gbt9704_style();
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let mut extra_assets = HashMap::new();
    extra_assets.insert("assets/0123456789abcdef.gif".to_string(), gif.clone());

    let doc = DocDocument {
        id: "doc-img".to_string(),
        title: "图片测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-26".to_string(),
        blocks: vec![
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{}", png_b64),
                alt: Some("架构示意图".to_string()),
                caption: Some("图1 架构示意图".to_string()),
                width_mm: Some(100.0),
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: "assets/0123456789abcdef.gif".to_string(),
                alt: Some("内嵌图表".to_string()),
                caption: None,
                width_mm: Some(400.0), // exceeds A4 content width 156mm -> clamped
                align: Some("left".to_string()),
            },
            // Local / UNC / file:// paths MUST be rejected by compile-time security policy
            DocBlock::Image {
                id: "img3".to_string(),
                src: r"\\evil-host\share\leak.png".to_string(),
                alt: Some("非法UNC".to_string()),
                caption: None,
                width_mm: Some(80.0),
                align: Some("center".to_string()),
            },
        ],
    };

    let bytes = compile_docx_bytes_with_assets(&doc, &style, None, Some(&extra_assets))
        .expect("compile_docx_bytes_with_assets failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    assert_all_xml_valid(&mut archive);

    assert!(archive.by_name("word/media/image1.png").is_ok());
    assert!(archive.by_name("word/media/image2.gif").is_ok());
    assert!(archive.by_name("word/media/image3.png").is_err());

    let ct = read_zip_string(&mut archive, "[Content_Types].xml");
    assert!(ct.contains("Extension=\"png\" ContentType=\"image/png\""));
    assert!(ct.contains("Extension=\"gif\" ContentType=\"image/gif\""));

    let rels = read_zip_string(&mut archive, "word/_rels/document.xml.rels");
    assert!(rels.contains("relationships/image"));
    assert!(rels.contains("Target=\"media/image1.png\""));
    assert!(rels.contains("Target=\"media/image2.gif\""));

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    assert!(doc_xml.contains("<w:drawing>"));
    assert!(doc_xml.contains("<wp:inline"));
    assert!(doc_xml.contains("cx=\"3600000\"")); // 100mm * 36000
    assert!(doc_xml.contains("cx=\"5616000\"")); // clamped 156mm * 36000
    assert!(doc_xml.contains("图1 架构示意图"));
    assert!(doc_xml.contains("安全拦截"));
}

#[test]
fn test_toc_emits_settings_update_fields_and_toc_field() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-toc".to_string(),
        title: "目录测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-26".to_string(),
        blocks: vec![
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(2),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "背景概述".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 2,
                text: "技术路径".to_string(),
                num_prefix: Some("（一）".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h3".to_string(),
                level: 3,
                text: "三级细节".to_string(),
                num_prefix: None,
                numbered: None,
            },
        ],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    assert_all_xml_valid(&mut archive);

    let settings = read_zip_string(&mut archive, "word/settings.xml");
    assert!(settings.contains("<w:updateFields w:val=\"true\"/>"));

    let ct = read_zip_string(&mut archive, "[Content_Types].xml");
    assert!(ct.contains("/word/settings.xml"));

    let rels = read_zip_string(&mut archive, "word/_rels/document.xml.rels");
    assert!(rels.contains("relationships/settings"));
    assert!(rels.contains("Target=\"settings.xml\""));

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    assert!(doc_xml.contains("目 录"));
    assert!(doc_xml.contains("w:fldCharType=\"begin\" w:dirty=\"true\""));
    assert!(doc_xml.contains("TOC \\o \"1-2\" \\h \\z \\u"));
    assert!(doc_xml.contains("w:fldCharType=\"separate\""));
    assert!(doc_xml.contains("w:fldCharType=\"end\""));
    assert!(doc_xml.contains("一、背景概述"));
    assert!(doc_xml.contains("（一）技术路径"));
    // Level 3 heading must only appear in body, not twice (TOC max_level=2)
    assert_eq!(doc_xml.matches("三级细节").count(), 1);
}

#[test]
fn test_table_weighted_col_widths_aligns_and_rich_runs() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-tbl".to_string(),
        title: "表格测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-26".to_string(),
        blocks: vec![DocBlock::Table {
            id: "t1".to_string(),
            caption: Some("表1 权重表格".to_string()),
            headers: vec!["序号".to_string(), "内容".to_string(), "金额".to_string()],
            rows: vec![vec![
                "1".to_string(),
                "**核心**模块与`SDK`".to_string(),
                "*100万*".to_string(),
            ]],
            col_widths: Some(vec![1.0, 3.0, 2.0]),
            col_aligns: Some(vec![
                "center".to_string(),
                "left".to_string(),
                "right".to_string(),
            ]),
            header_runs: Some(vec![
                vec![TextRun {
                    text: "序号".to_string(),
                    bold: Some(true),
                    italic: None,
                    underline: None,
                    code: None,
                    color: Some("#CC0000".to_string()),
                }],
                vec![TextRun::plain("内容")],
                vec![TextRun::plain("金额")],
            ]),
            row_runs: None,
        }],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
    assert_all_xml_valid(&mut archive);

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    let content_twips = mm_to_twips(210.0) - mm_to_twips(28.0) - mm_to_twips(26.0);
    assert_eq!(content_twips, 8845);
    // 1:3:2 weights of 8845 -> 1474, 4423, 2948
    assert!(doc_xml.contains("<w:gridCol w:w=\"1474\"/>"));
    assert!(doc_xml.contains("<w:gridCol w:w=\"4423\"/>"));
    assert!(doc_xml.contains("<w:gridCol w:w=\"2948\"/>"));
    assert!(doc_xml.contains("<w:tcW w:w=\"4423\" w:type=\"dxa\"/>"));
    assert!(doc_xml.contains("<w:jc w:val=\"right\"/>"));
    assert!(doc_xml.contains("w:val=\"CC0000\""));
    assert!(doc_xml.contains("Consolas"));
    assert!(doc_xml.contains("核心"));
    assert!(doc_xml.contains("100万"));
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
                numbered: None,
            },
            DocBlock::Paragraph {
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
        updated_at: "2026-11-28".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h0".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                numbered: Some(false),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "显式前缀标题".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 1,
                text: "无前缀标题".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2-sub".to_string(),
                level: 2,
                text: "二级子标题".to_string(),
                num_prefix: None,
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
fn test_b6_bmp_magic_sniffing_dimensions_and_docx_compile() {
    // 1. Standard BITMAPINFOHEADER (40 bytes): 320 x 240
    let mut bmp_info = vec![0u8; 54];
    bmp_info[0..2].copy_from_slice(b"BM");
    bmp_info[14..18].copy_from_slice(&40u32.to_le_bytes());
    bmp_info[18..22].copy_from_slice(&320i32.to_le_bytes());
    bmp_info[22..26].copy_from_slice(&240i32.to_le_bytes());
    assert_eq!(sniff_image_format(&bmp_info), Some(("bmp", "image/bmp")));
    assert_eq!(parse_image_dimensions(&bmp_info), (320, 240));

    // 2. Top-down BITMAPINFOHEADER with negative height (-180)
    let mut bmp_topdown = bmp_info.clone();
    bmp_topdown[22..26].copy_from_slice(&(-180i32).to_le_bytes());
    assert_eq!(parse_image_dimensions(&bmp_topdown), (320, 180));

    // 3. OS/2 BITMAPCOREHEADER (12 bytes): 64 x 32
    let mut bmp_core = vec![0u8; 26];
    bmp_core[0..2].copy_from_slice(b"BM");
    bmp_core[14..18].copy_from_slice(&12u32.to_le_bytes());
    bmp_core[18..20].copy_from_slice(&64u16.to_le_bytes());
    bmp_core[20..22].copy_from_slice(&32u16.to_le_bytes());
    assert_eq!(sniff_image_format(&bmp_core), Some(("bmp", "image/bmp")));
    assert_eq!(parse_image_dimensions(&bmp_core), (64, 32));

    // 4. End-to-end DOCX compile with both BMP data URI and BMP .od asset
    let style = sample_gbt9704_style();
    let mut assets = HashMap::new();
    assets.insert("assets/sample_diagram.bmp".to_string(), bmp_info.clone());

    let doc = DocDocument {
        id: "doc-bmp".to_string(),
        title: "BMP 图片编译测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Image {
                id: "bmp1".to_string(),
                src: format!("data:image/bmp;base64,{}", STANDARD.encode(&bmp_topdown)),
                alt: Some("数据URI位图".to_string()),
                caption: None,
                width_mm: Some(100.0),
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "bmp2".to_string(),
                src: "assets/sample_diagram.bmp".to_string(),
                alt: Some("资产位图".to_string()),
                caption: None,
                width_mm: Some(80.0),
                align: Some("left".to_string()),
            },
        ],
    };

    let bytes = compile_docx_bytes_with_assets(&doc, &style, None, Some(&assets))
        .expect("compile BMP docx failed");
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    assert!(archive.by_name("word/media/image1.bmp").is_ok());
    assert!(archive.by_name("word/media/image2.bmp").is_ok());

    let ct = read_zip_string(&mut archive, "[Content_Types].xml");
    assert!(ct.contains("Extension=\"bmp\" ContentType=\"image/bmp\""));

    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    assert_eq!(doc_xml.matches("<w:drawing>").count(), 2);
    // 100mm x (180/320) = 56.25mm -> cx=3600000, cy=2025000
    assert!(doc_xml.contains("cx=\"3600000\" cy=\"2025000\""));
    // 80mm x (240/320) = 60mm -> cx=2880000, cy=2160000
    assert!(doc_xml.contains("cx=\"2880000\" cy=\"2160000\""));
}

#[test]
fn test_e02_t02_emission_ledger_covers_all_13_blocks_and_special_spans() {
    use crate::common::xml::local_name_bytes;

    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;

    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let doc = DocDocument {
        id: "doc-ledger-13".to_string(),
        title: "Ledger 全块覆盖测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            // 0: Leading SectionBreak merges into Section 0 -> empty range (0..0, None)
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(true),
                header_text: Some("封面页眉".to_string()),
                footer_text: None,
                label: Some("封面节".to_string()),
            },
            // 1: Title -> 1 element (0..1, Some(0))
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "主标题".to_string(),
            },
            // 2: Subtitle -> 1 element (1..2, Some(1))
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "副标题".to_string(),
            },
            // 3: Toc with 2 headings in body (H1 + H2, max_level=2) -> title + begin + 2 entries + end = 5 elems
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(2),
            },
            // 4: Divider -> 1 element
            DocBlock::Divider {
                id: "div1".to_string(),
                style: Some("double_red".to_string()),
            },
            // 5: PageBreak -> 1 element
            DocBlock::PageBreak {
                id: "pb1".to_string(),
            },
            // 6: Non-leading SectionBreak -> 1 inline sectPr paragraph
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("正文页眉".to_string()),
                footer_text: None,
                label: Some("正文节".to_string()),
            },
            // 7: Heading level 1
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "一级标题".to_string(),
                num_prefix: None,
                numbered: None,
            },
            // 8: Heading level 2
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 2,
                text: "二级标题".to_string(),
                num_prefix: None,
                numbered: None,
            },
            // 9: Paragraph -> 1 element
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("测试段落。")],
                indent: None,
                align: None,
            },
            // 10: List (3 items) -> 3 elements
            DocBlock::List {
                id: "l1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("项一")],
                    vec![TextRun::plain("项二")],
                    vec![TextRun::plain("项三")],
                ],
            },
            // 11: Empty list -> 0 elements, None anchor
            DocBlock::List {
                id: "l-empty".to_string(),
                ordered: false,
                items: vec![],
            },
            // 12: Quote -> 1 element
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("提示".to_string()),
                text: "引文内容".to_string(),
                variant: None,
            },
            // 13: CodeBlock -> 1 element
            DocBlock::CodeBlock {
                id: "cb1".to_string(),
                language: Some("rust".to_string()),
                code: "let x = 1;".to_string(),
            },
            // 14: Image with caption -> 2 elements (drawing <w:p> + caption <w:p>)
            DocBlock::Image {
                id: "img-cap".to_string(),
                src: format!("data:image/png;base64,{png_b64}"),
                alt: Some("图1".to_string()),
                caption: Some("图1 说明".to_string()),
                width_mm: Some(50.0),
                align: Some("center".to_string()),
            },
            // 15: Image without caption -> 1 element
            DocBlock::Image {
                id: "img-nocap".to_string(),
                src: format!("data:image/png;base64,{png_b64}"),
                alt: Some("图2".to_string()),
                caption: None,
                width_mm: Some(50.0),
                align: None,
            },
            // 16: Table with caption -> 3 elements (caption <w:p> + <w:tbl> + spacer <w:p>)
            DocBlock::Table {
                id: "tbl-cap".to_string(),
                caption: Some("表1 含题注".to_string()),
                headers: vec!["列A".to_string()],
                rows: vec![vec!["值A".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
            // 17: Table without caption -> 2 elements (<w:tbl> + spacer <w:p>)
            DocBlock::Table {
                id: "tbl-nocap".to_string(),
                caption: None,
                headers: vec!["列B".to_string()],
                rows: vec![vec!["值B".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
        ],
    };

    let direct_bytes =
        compile_docx_bytes_with_assets(&doc, &style, None, None).expect("direct compile failed");
    let (ledger_bytes, ledger) =
        compile_docx_with_ledger(&doc, &style, None, None).expect("ledger compile failed");
    assert_eq!(ledger_bytes, direct_bytes);
    assert_eq!(ledger.spans.len(), doc.blocks.len());

    // Extract actual top-level <w:body> elements (excluding trailing <w:sectPr>) from word/document.xml
    let mut archive = ZipArchive::new(Cursor::new(ledger_bytes)).expect("valid zip");
    let doc_xml = read_zip_string(&mut archive, "word/document.xml");
    let body_start = doc_xml.find("<w:body>").unwrap() + "<w:body>".len();
    let body_end = doc_xml.rfind("</w:body>").unwrap();
    let body_inner = &doc_xml[body_start..body_end];

    let mut reader = Reader::from_str(body_inner);
    let mut depth = 0usize;
    let mut cur_start = None;
    let mut cur_tag = String::new();
    let mut top_elems: Vec<(String, String)> = Vec::new();
    loop {
        let before = reader.buffer_position() as usize;
        let ev = reader.read_event().unwrap();
        let after = reader.buffer_position() as usize;
        match ev {
            Event::Start(ref e) => {
                if depth == 0 {
                    cur_start = Some(before);
                    cur_tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                }
                depth += 1;
            }
            Event::Empty(ref e) => {
                if depth == 0 && local_name_bytes(e.name().as_ref()) != b"sectPr" {
                    top_elems.push((
                        String::from_utf8_lossy(e.name().as_ref()).to_string(),
                        body_inner[before..after].to_string(),
                    ));
                }
            }
            Event::End(_) => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if let Some(s) = cur_start.take() {
                        if cur_tag != "w:sectPr" {
                            top_elems.push((cur_tag.clone(), body_inner[s..after].to_string()));
                        }
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    // Verify spans partition 0..top_elems.len() contiguously and accurately
    let expected_specs: &[(&str, &str, usize, bool)] = &[
        ("sb0", "section_break", 0, false),
        ("ttl1", "title", 1, true),
        ("sub1", "subtitle", 1, true),
        ("toc1", "toc", 5, true),
        ("div1", "divider", 1, true),
        ("pb1", "page_break", 1, true),
        ("sb1", "section_break", 1, true),
        ("h1", "heading", 1, true),
        ("h2", "heading", 1, true),
        ("p1", "paragraph", 1, true),
        ("l1", "list", 3, true),
        ("l-empty", "list", 0, false),
        ("q1", "quote", 1, true),
        ("cb1", "code_block", 1, true),
        ("img-cap", "image", 2, true),
        ("img-nocap", "image", 1, true),
        ("tbl-cap", "table", 3, true),
        ("tbl-nocap", "table", 2, true),
    ];

    let mut cursor = 0usize;
    for (idx, (span, (exp_id, exp_kind, exp_len, has_anchor))) in
        ledger.spans.iter().zip(expected_specs.iter()).enumerate()
    {
        assert_eq!(span.block_id, *exp_id, "span[{idx}] id mismatch");
        assert_eq!(span.kind, *exp_kind, "span[{idx}] kind mismatch");
        assert_eq!(
            span.elem_range,
            cursor..(cursor + exp_len),
            "span[{idx}] range mismatch"
        );
        if *has_anchor {
            assert_eq!(span.anchor_elem, Some(cursor));
        } else {
            assert_eq!(span.anchor_elem, None);
        }
        cursor += exp_len;
    }
    assert_eq!(cursor, top_elems.len());

    // Spot-check anchor & slice element semantics against real XML
    let toc_span = &ledger.spans[3];
    let toc_anchor_xml = &top_elems[toc_span.anchor_elem.unwrap()].1;
    assert!(toc_anchor_xml.contains("目 录"));
    assert!(!toc_anchor_xml.contains("w:fldChar"));
    assert!(top_elems[toc_span.elem_range.end - 1]
        .1
        .contains("w:fldCharType=\"end\""));

    let sb1_span = &ledger.spans[6];
    assert!(top_elems[sb1_span.elem_range.start]
        .1
        .contains("<w:sectPr>"));

    let img_cap_span = &ledger.spans[14];
    assert!(top_elems[img_cap_span.elem_range.start]
        .1
        .contains("<w:drawing>"));
    assert!(top_elems[img_cap_span.elem_range.start + 1]
        .1
        .contains("图1 说明"));

    let tbl_cap_span = &ledger.spans[16];
    assert_eq!(top_elems[tbl_cap_span.elem_range.start].0, "w:p");
    assert!(top_elems[tbl_cap_span.elem_range.start]
        .1
        .contains("表1 含题注"));
    assert_eq!(top_elems[tbl_cap_span.elem_range.start + 1].0, "w:tbl");
    assert_eq!(top_elems[tbl_cap_span.elem_range.start + 2].0, "w:p");

    let tbl_nocap_span = &ledger.spans[17];
    assert_eq!(top_elems[tbl_nocap_span.elem_range.start].0, "w:tbl");
    assert_eq!(top_elems[tbl_nocap_span.elem_range.start + 1].0, "w:p");
}

#[test]
fn test_baseline_ooxml_parts_compatibility_lang_and_font_table() {
    use crate::models::{DocBlock, DocDocument, TextRun};
    use crate::style_store::presets::preset_modern_report;
    use std::io::Cursor;
    use zip::ZipArchive;

    let mut style = preset_modern_report();
    style.header_footer.different_odd_even = None;
    let doc = DocDocument {
        id: "doc-baseline-ooxml".to_string(),
        title: "OOXML 基线测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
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
    use crate::models::{DocBlock, DocDocument, TextRun};
    use crate::style_store::presets::preset_modern_report;
    use std::io::Cursor;
    use zip::ZipArchive;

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
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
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
    use crate::models::{DocBlock, DocDocument, TextRun};
    use crate::style_store::presets::preset_modern_report;
    use std::io::Cursor;
    use zip::ZipArchive;

    let mut style = preset_modern_report();
    style.typography.body.line_spacing_rule = "atLeast".to_string();
    style.typography.body.line_spacing_value = 24.0;
    style.typography.h1.line_spacing_rule = "atLeast".to_string();
    style.typography.h1.line_spacing_value = 30.0;

    let doc = DocDocument {
        id: "doc-atleast".to_string(),
        title: "最小行距测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "章节标题".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Paragraph {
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
    use crate::models::{DocBlock, DocDocument, TextRun};
    use crate::style_store::presets::preset_gov_gbt9704;
    use std::io::Cursor;
    use zip::ZipArchive;

    let style = preset_gov_gbt9704();
    let doc = DocDocument {
        id: "doc-gbt9704-footer".to_string(),
        title: "公文页码奇偶对齐测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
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

fn write_test_dotx(entries: &[(&str, &[u8])]) -> Vec<u8> {
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            std::io::Write::write_all(&mut zip, data).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn test_e02_t06_native_shell_logo_header_docpr_offset_and_part_collision_guard() {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    let png_1x1 = STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        .unwrap();
    let header_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:p><w:r><w:drawing><wp:inline><wp:docPr id="4" name="CorpLogo"/></wp:inline></w:drawing></w:r></w:p>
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
    use crate::style_store::presets::preset_gov_gbt9704;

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
        super::ooxml_patch::patch_settings_xml(Some(existing), true, true).unwrap(),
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
