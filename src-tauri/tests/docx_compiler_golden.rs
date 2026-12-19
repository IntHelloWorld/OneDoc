mod common;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use common::{assert_valid_xml, sample_gbt9704_style, TempTestDir};
use onedoc_lib::docx_compiler::{
    bake_style_into_shell, compile_docx_bytes, compile_docx_to_file_with_assets,
    compile_docx_with_native_shell_and_options, NativeShellCompileOptions,
    SharedStyleConflictStrategy, TemplateBakeRequest,
};
use onedoc_lib::models::{DocBlock, DocDocument, DotxMetadata, DotxRoleMap, StyleProfile, TextRun};
use onedoc_lib::template_pkg::{
    compute_shell_hash, sanitize_dotx_bytes, sanitize_source_word_bytes_with_mode,
    write_sanitized_dotx_bytes, SlotExtractionRequest, ONEDOC_META_VERSION,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn read_zip_entries(bytes: &[u8]) -> (Vec<String>, HashMap<String, Vec<u8>>) {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).expect("valid docx zip");
    let mut names = Vec::with_capacity(zip.len());
    let mut map = HashMap::with_capacity(zip.len());
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).expect("zip entry");
        let name = entry.name().to_string();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).expect("read zip entry");
        names.push(name.clone());
        map.insert(name, buf);
    }
    (names, map)
}

fn read_xml(entries: &HashMap<String, Vec<u8>>, name: &str) -> String {
    let bytes = entries
        .get(name)
        .unwrap_or_else(|| panic!("missing ZIP entry: {name}"));
    let text = String::from_utf8(bytes.clone())
        .unwrap_or_else(|e| panic!("non-UTF8 ZIP entry {name}: {e}"));
    assert_valid_xml(&text, name);
    text
}

/// Extract ordered top-level element tags inside `<w:body>` (e.g. `"w:p"`, `"w:tbl"`, `"w:sectPr"`).
fn extract_body_child_tags(doc_xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut tags = Vec::new();
    let mut in_body = false;
    let mut depth_in_body = 0usize;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if !in_body {
                    if name == "w:body" {
                        in_body = true;
                        depth_in_body = 0;
                    }
                } else {
                    if depth_in_body == 0 {
                        tags.push(name);
                    }
                    depth_in_body += 1;
                }
            }
            Ok(Event::Empty(ref e)) => {
                if in_body && depth_in_body == 0 {
                    tags.push(String::from_utf8_lossy(e.name().as_ref()).to_string());
                }
            }
            Ok(Event::End(ref e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if in_body {
                    if depth_in_body == 0 && name == "w:body" {
                        in_body = false;
                    } else {
                        depth_in_body = depth_in_body.saturating_sub(1);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("XML parse error: {e}"),
            _ => {}
        }
    }
    tags
}

fn assert_substrings_in_order(haystack: &str, needles: &[&str], label: &str) {
    let mut cursor = 0usize;
    for needle in needles {
        let Some(pos) = haystack[cursor..].find(needle) else {
            panic!("in {label}: expected fragment `{needle}` after byte offset {cursor}");
        };
        cursor += pos + needle.len();
    }
}

#[test]
fn test_g2_all_13_blocks_multisection_images_toc_and_zip_manifest_golden() {
    fn heading(level: u8, title: &str, prefix: Option<&str>) -> DocBlock {
        DocBlock::Heading {
            id: format!("h{level}"),
            level,
            text: title.to_string(),
            num_prefix: prefix.map(str::to_string),
            numbered: prefix.map(|_| true),
            runs: None,
            layout_ref: None,
        }
    }

    let mut style = sample_gbt9704_style();
    style.header_footer.show_header = true;
    style.header_footer.header_text = "全局默认页眉".to_string();
    style.header_footer.header_border_bottom = true;
    style.header_footer.different_odd_even = Some(true);
    style.header_footer.even_header_text = Some("全局偶数页眉".to_string());
    style.header_footer.first_page_header_text = Some("首页专属页眉".to_string());
    style.header_footer.first_page_footer_text = Some("首页专属页脚".to_string());
    style.numbering.enabled = true; // OD-1 B: Rust natively computes & injects missing heading prefixes

    let png_bytes = STANDARD.decode(TINY_PNG_B64).expect("decode png");
    let mut extra_assets = HashMap::new();
    extra_assets.insert("assets/0123456789abcdef.png".to_string(), png_bytes);

    let doc = DocDocument {
        id: "doc-g2-full".to_string(),
        title: "G2 全特性编译黄金样张".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            // Leading SectionBreak merges into Section 0 (critical docx_patcher::redline invariant!)
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(true),
                header_text: Some("前置节页眉".to_string()),
                footer_text: Some("前置节页脚".to_string()),
                label: Some("封面与目录节".to_string()),
            },
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "全特性编译黄金样张".to_string(),
            },
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "覆盖 13 种块类型与多分节".to_string(),
            },
            DocBlock::Divider {
                id: "hr1".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::Divider {
                id: "hr2".to_string(),
                style: Some("solid".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(3),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
                layout_ref: None,
            },
            // Section 1: Portrait body with explicit empty header/footer clear + decimal restart at 1
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some(String::new()),
                footer_text: Some(String::new()),
                label: Some("正文节".to_string()),
            },
            heading(1, "总体设计", Some("一、")),
            heading(2, "未注前缀二级标题", None),
            heading(3, "三级标题", Some("1.")),
            heading(4, "四级标题不入三级目录", Some("（1）")),
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![
                    TextRun::plain("首行文本\n换行文本"),
                    TextRun {
                        math: None,
                        text: "加粗斜体下划线红字".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
                        superscript: None,
                        typography: None,
                        code: None,
                        color: Some("#CC0000".to_string()),
                    },
                    TextRun {
                        math: None,
                        text: "inline_code()".to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: Some(true),
                        color: None,
                    },
                ],
                indent: Some(false),
                align: Some("center".to_string()),
            },
            DocBlock::List {
                id: "l-ul".to_string(),
                ordered: false,
                items: vec![
                    vec![TextRun::plain("无序第一项")],
                    vec![TextRun::plain("无序第二项")],
                ],
            },
            DocBlock::List {
                id: "l-ol-1".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("有序列表一·甲")]],
            },
            DocBlock::List {
                id: "l-ol-2".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("有序列表二·重启为1")]],
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("架构原则".to_string()),
                text: "第一行引文\n第二行引文".to_string(),
                variant: Some("warning".to_string()),
            },
            DocBlock::CodeBlock {
                id: "c1".to_string(),
                language: Some("rust".to_string()),
                code: "if a < b && c > 0 {\n    ok();\n}".to_string(),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("数据图".to_string()),
                caption: Some("图1 DataURI 内嵌图".to_string()),
                width_mm: Some(60.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: "assets/0123456789abcdef.png".to_string(),
                alt: Some("资产图".to_string()),
                caption: Some("图2 Asset 映射图".to_string()),
                width_mm: Some(50.0),
                layout: None,
                align: Some("right".to_string()),
            },
            // Section 2: Landscape section with no page number and tables
            DocBlock::SectionBreak {
                id: "sb2".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("none".to_string()),
                page_number_start: None,
                different_first_page: Some(false),
                header_text: None,
                footer_text: None,
                label: Some("横向宽表节".to_string()),
            },
            DocBlock::Table {
                id: "t1".to_string(),
                caption: Some("表1 行内 Markdown 宽表".to_string()),
                headers: vec!["**指标**".to_string(), "*说明*".to_string()],
                rows: vec![vec![
                    "***核心*** 与 `code`".to_string(),
                    "<u>下划线</u> 与 *未闭合".to_string(),
                ]],
                col_widths: Some(vec![1.0, 2.0]),
                col_aligns: Some(vec!["left".to_string(), "right".to_string()]),
                header_runs: None,
                grid: None,
                row_runs: None,
            },
        ],
    };

    let tmp_dir = TempTestDir::new("onedoc_g2_compiler");
    let out_file = tmp_dir.path().join("g2_golden.docx");
    compile_docx_to_file_with_assets(
        &doc,
        &style,
        &out_file.to_string_lossy(),
        None,
        Some(&extra_assets),
    )
    .expect("compile_docx_to_file_with_assets failed");

    let mut disk_bytes = Vec::new();
    File::open(&out_file)
        .expect("open compiled docx")
        .read_to_end(&mut disk_bytes)
        .expect("read compiled docx");

    let (entry_names, entries) = read_zip_entries(&disk_bytes);

    // 1. Lock deterministic ZIP entry manifest & order
    assert_eq!(
        entry_names,
        vec![
            "[Content_Types].xml",
            "_rels/.rels",
            "word/_rels/document.xml.rels",
            "word/styles.xml",
            "word/numbering.xml",
            "word/header1.xml",
            "word/footer1.xml",
            "word/header2.xml",
            "word/footer2.xml",
            "word/header3.xml",
            "word/footer3.xml",
            "word/header4.xml",
            "word/footer4.xml",
            "word/footer5.xml",
            "word/header5.xml",
            "word/footer6.xml",
            "word/settings.xml",
            "word/theme/theme1.xml",
            "word/fontTable.xml",
            "word/media/image1.png",
            "word/media/image2.png",
            "word/document.xml",
        ]
    );

    // 2. Validate XML well-formedness on every XML/rels part
    for name in &entry_names {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let _ = read_xml(&entries, name);
        }
    }

    let ct_xml = read_xml(&entries, "[Content_Types].xml");
    let rels_xml = read_xml(&entries, "word/_rels/document.xml.rels");
    let styles_xml = read_xml(&entries, "word/styles.xml");
    let num_xml = read_xml(&entries, "word/numbering.xml");
    let settings_xml = read_xml(&entries, "word/settings.xml");
    let theme_xml = read_xml(&entries, "word/theme/theme1.xml");
    let font_table_xml = read_xml(&entries, "word/fontTable.xml");
    let doc_xml = read_xml(&entries, "word/document.xml");

    assert!(ct_xml.contains("Extension=\"png\" ContentType=\"image/png\""));
    assert!(ct_xml.contains("PartName=\"/word/settings.xml\""));
    assert!(ct_xml.contains("PartName=\"/word/theme/theme1.xml\""));
    assert!(ct_xml.contains("PartName=\"/word/fontTable.xml\""));
    assert!(rels_xml.contains("Target=\"media/image1.png\""));
    assert!(rels_xml.contains("Target=\"media/image2.png\""));
    assert!(rels_xml.contains("Target=\"settings.xml\""));
    assert!(rels_xml.contains("Target=\"theme/theme1.xml\""));
    assert!(rels_xml.contains("Target=\"fontTable.xml\""));

    // settings.xml must include compatibilityMode="15", evenAndOddHeaders, and updateFields (for TOC)
    assert!(settings_xml.contains("w:name=\"compatibilityMode\""));
    assert!(settings_xml.contains("w:val=\"15\""));
    assert!(settings_xml.contains("<w:evenAndOddHeaders/>"));
    assert!(settings_xml.contains("<w:updateFields w:val=\"true\"/>"));
    assert!(theme_xml.contains("<a:theme "));
    assert!(font_table_xml.contains("w:name=\"Consolas\""));
    assert!(styles_xml.contains("<w:lang w:val=\"en-US\" w:eastAsia=\"zh-CN\"/>"));

    // styles.xml must register custom OneDoc roles
    for style_id in [
        "Normal",
        "OneDocTitle",
        "OneDocSubtitle",
        "Heading1",
        "Heading2",
        "Heading3",
        "Heading4",
        "OneDocQuote",
        "OneDocCaption",
    ] {
        assert!(
            styles_xml.contains(&format!("w:styleId=\"{style_id}\"")),
            "styles.xml missing style {style_id}"
        );
    }

    // numbering.xml must define bullet numId=1 and two independent ordered numIds (2 and 3) with startOverride=1
    assert!(num_xml.contains("w:numId=\"1\""));
    assert!(num_xml.contains("w:numId=\"2\""));
    assert!(num_xml.contains("w:numId=\"3\""));
    assert!(num_xml.contains("<w:startOverride w:val=\"1\"/>"));

    // Header/Footer content verification (including empty clear override on Section 1 and odd/even alignments)
    assert!(read_xml(&entries, "word/header1.xml").contains("前置节页眉"));
    assert!(read_xml(&entries, "word/footer1.xml").contains("前置节页脚"));
    assert!(read_xml(&entries, "word/header2.xml").contains("首页专属页眉"));
    assert!(read_xml(&entries, "word/footer2.xml").contains("首页专属页脚"));
    assert!(read_xml(&entries, "word/header3.xml").contains("全局偶数页眉"));
    assert!(read_xml(&entries, "word/footer3.xml").contains("<w:jc w:val=\"left\"/>"));
    assert!(
        !read_xml(&entries, "word/header4.xml").contains("全局默认页眉"),
        "Section 1 header_text=Some(\"\") must override global default header"
    );
    assert!(read_xml(&entries, "word/header5.xml").contains("全局默认页眉"));
    assert!(
        !read_xml(&entries, "word/footer6.xml").contains("PAGE"),
        "Section 2 page_number_style=none must omit PAGE field"
    );

    // 3. Lock top-level <w:body> element count & exact sequence (guards docx_patcher::redline mapping!)
    let body_tags = extract_body_child_tags(&doc_xml);
    // Count breakdown:
    // Sec 0: Title(1) + Subtitle(1) + Divider×2(2) + TOC(title + begin field + 3 preview entries + end field = 6)
    //        + PageBreak(1) + inline sectPr para(1) => 12 w:p
    // Sec 1: Headings×4(4) + Paragraph(1) + UL×2(2) + OL1×1(1) + OL2×1(1) + Quote(1) + CodeBlock(1)
    //        + Image1(para + caption = 2) + Image2(para + caption = 2) + inline sectPr para(1) => 16 w:p
    // Sec 2: Table caption(1 w:p) + w:tbl(1) + trailing spacing para(1 w:p) + final body w:sectPr(1)
    assert_eq!(
        body_tags.len(),
        32,
        "unexpected <w:body> child sequence: {body_tags:?}"
    );
    assert_eq!(body_tags[28], "w:p"); // Table caption
    assert_eq!(body_tags[29], "w:tbl"); // Table
    assert_eq!(body_tags[30], "w:p"); // Trailing spacing paragraph after table
    assert_eq!(body_tags[31], "w:sectPr"); // Final section properties

    // 4. Lock exact fragment order inside word/document.xml
    assert_substrings_in_order(
        &doc_xml,
        &[
            "w:val=\"OneDocTitle\"",
            "全特性编译黄金样张",
            "w:val=\"OneDocSubtitle\"",
            "覆盖 13 种块类型与多分节",
            "w:val=\"thickThinSmallGap\" w:sz=\"18\" w:space=\"4\" w:color=\"CC0000\"",
            "w:val=\"single\" w:sz=\"6\" w:space=\"4\" w:color=\"000000\"",
            "目 录",
            "w:fldCharType=\"begin\" w:dirty=\"true\"",
            "TOC \\o \"1-3\" \\h \\z \\u",
            "一、总体设计",
            "（一）未注前缀二级标题",
            "1.三级标题",
            "w:fldCharType=\"end\"",
            "<w:br w:type=\"page\"/>",
            "w:pgNumType w:fmt=\"lowerRoman\" w:start=\"1\"",
            "<w:titlePg/>",
            "w:val=\"Heading1\"",
            "一、总体设计",
            "w:val=\"Heading2\"",
            "（一）未注前缀二级标题",
            "w:val=\"Heading3\"",
            "1.三级标题",
            "w:val=\"Heading4\"",
            "（1）四级标题不入三级目录",
            "w:val=\"center\"",
            "首行文本",
            "<w:br/>",
            "换行文本",
            "<w:b/>",
            "<w:i/>",
            "<w:u w:val=\"single\"/>",
            "w:color w:val=\"CC0000\"",
            "加粗斜体下划线红字",
            "w:ascii=\"Consolas\"",
            "inline_code()",
            "<w:numId w:val=\"1\"/>",
            "无序第一项",
            "<w:numId w:val=\"2\"/>",
            "有序列表一·甲",
            "<w:numId w:val=\"3\"/>",
            "有序列表二·重启为1",
            "w:val=\"OneDocQuote\"",
            "架构原则",
            "第一行引文",
            "第二行引文",
            "w:fill=\"F8FAFC\"",
            "if a &lt; b &amp;&amp; c &gt; 0 {",
            "<wp:inline",
            "图1 DataURI 内嵌图",
            "<wp:inline",
            "图2 Asset 映射图",
            "w:pgNumType w:fmt=\"decimal\" w:start=\"1\"",
            "w:val=\"OneDocCaption\"",
            "表1 行内 Markdown 宽表",
            "<w:tbl>",
            "<w:tblHeader/>",
            "指标",
            "说明",
            "核心",
            "code",
            "下划线",
            "*未闭合",
            "</w:tbl>",
            "<w:spacing w:before=\"0\" w:after=\"120\" w:line=\"240\"/>",
            "w:orient=\"landscape\"",
        ],
        "word/document.xml",
    );

    // OD-1 B: Compiler natively injects Rust-computed heading number onto num_prefix=None heading
    // while keeping explicit num_prefix headings idempotent (zero double prefixing)
    assert!(
        doc_xml.contains("（一）未注前缀二级标题"),
        "OD-1 B: docx_compiler must natively inject heading number when numbering.enabled == true"
    );
    assert!(
        !doc_xml.contains("一、一、总体设计"),
        "OD-1 B: explicit num_prefix must remain idempotent without double prefixing"
    );
    // Level 4 heading MUST NOT appear inside TOC preview when max_level=3
    let toc_end_idx = doc_xml.find("w:fldCharType=\"end\"").unwrap();
    assert!(
        !doc_xml[..toc_end_idx].contains("四级标题不入三级目录"),
        "max_level=3 TOC must exclude h4 preview"
    );
}

#[test]
fn test_g2_three_table_styles_ooxml_golden_comparison() {
    let make_doc = || DocDocument {
        id: "doc-tbl".to_string(),
        title: "表格风格对照".to_string(),
        style_profile_id: "test".to_string(),
        fields: None,
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![DocBlock::Table {
            id: "t1".to_string(),
            caption: None,
            headers: vec!["列A".to_string(), "列B".to_string()],
            rows: vec![
                vec!["R1A".to_string(), "R1B".to_string()],
                vec!["R2A".to_string(), "R2B".to_string()],
            ],
            col_widths: Some(vec![1.0, 3.0]),
            col_aligns: Some(vec!["left".to_string(), "right".to_string()]),
            header_runs: None,
            grid: None,
            row_runs: None,
        }],
    };

    let compile_doc_xml = |style: &StyleProfile| -> String {
        let bytes = compile_docx_bytes(&make_doc(), style).expect("compile table docx");
        let (_, entries) = read_zip_entries(&bytes);
        read_xml(&entries, "word/document.xml")
    };

    // 1. three_line: thick top/bottom (sz=12), no vertical/insideH, header cell bottom border (sz=6), no header shading
    let mut s_three = sample_gbt9704_style();
    s_three.table.style = "three_line".to_string();
    s_three.table.border_color = "#111111".to_string();
    s_three.table.header_bg = "#1E3A8A".to_string(); // ignored in three_line
    let xml_three = compile_doc_xml(&s_three);
    assert!(xml_three.contains(
        "<w:top w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"111111\"/><w:left w:val=\"none\"/><w:bottom w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"111111\"/><w:right w:val=\"none\"/><w:insideH w:val=\"none\"/><w:insideV w:val=\"none\"/>"
    ));
    assert!(xml_three.contains(
        "<w:tcBorders><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"0\" w:color=\"111111\"/></w:tcBorders>"
    ));
    assert!(!xml_three.contains("w:fill=\"1E3A8A\""));

    // 2. zebra: sz=6 top/bottom, sz=4 insideH, no vertical, header fill + odd-row (row_idx=1) zebra fill
    let mut s_zebra = sample_gbt9704_style();
    s_zebra.table.style = "zebra".to_string();
    s_zebra.table.border_color = "#CBD5E1".to_string();
    s_zebra.table.header_bg = "#1E3A8A".to_string();
    s_zebra.table.header_text_color = "#FFFFFF".to_string();
    s_zebra.table.zebra_bg = "#F8FAFC".to_string();
    let xml_zebra = compile_doc_xml(&s_zebra);
    assert!(xml_zebra.contains(
        "<w:top w:val=\"single\" w:sz=\"6\" w:space=\"0\" w:color=\"CBD5E1\"/><w:left w:val=\"none\"/><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"0\" w:color=\"CBD5E1\"/><w:right w:val=\"none\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"CBD5E1\"/><w:insideV w:val=\"none\"/>"
    ));
    assert!(xml_zebra.contains("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"1E3A8A\"/>"));
    assert!(xml_zebra.contains("<w:color w:val=\"FFFFFF\"/>"));
    assert!(xml_zebra.contains("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F8FAFC\"/>"));

    // 3. grid: all 6 borders single sz=4, header shading applied, no zebra shading on body rows
    let mut s_grid = sample_gbt9704_style();
    s_grid.table.style = "grid".to_string();
    s_grid.table.border_color = "#94A3B8".to_string();
    s_grid.table.header_bg = "#0F4C81".to_string();
    s_grid.table.header_text_color = "#FFFFFF".to_string();
    s_grid.table.zebra_bg = "#F1F5F9".to_string();
    let xml_grid = compile_doc_xml(&s_grid);
    assert!(xml_grid.contains(
        "<w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/><w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/><w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/><w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"94A3B8\"/>"
    ));
    assert!(xml_grid.contains("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"0F4C81\"/>"));
    assert!(!xml_grid.contains("w:fill=\"F1F5F9\""));
}

#[test]
fn test_g2_table_inline_markdown_and_explicit_runs_precedence() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-md-tbl".to_string(),
        title: "表格行内格式".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![DocBlock::Table {
            id: "t-md".to_string(),
            caption: None,
            headers: vec!["忽略纯文本".to_string(), "**加粗头**".to_string()],
            rows: vec![vec![
                "前 ***粗斜*** 中 **粗** *斜* `代码` <u>底线</u> & *未闭".to_string(),
                "被 rowRuns 覆盖".to_string(),
            ]],
            col_widths: None,
            col_aligns: None,
            header_runs: Some(vec![
                vec![TextRun {
                    math: None,
                    text: "显式富文本头".to_string(),
                    bold: Some(true),
                    italic: Some(true),
                    underline: None,
                    superscript: None,
                    typography: None,
                    code: None,
                    color: Some("#1D4ED8".to_string()),
                }],
                vec![], // Empty Vec falls back to parsing headers[1] Markdown
            ]),
            grid: None,
            row_runs: Some(vec![vec![
                vec![], // Empty Vec falls back to parsing rows[0][0] Markdown
                vec![TextRun {
                    math: None,
                    text: "显式红字单元格".to_string(),
                    bold: None,
                    italic: None,
                    underline: Some(true),
                    superscript: None,
                    typography: None,
                    code: None,
                    color: Some("#CC0000".to_string()),
                }],
            ]]),
        }],
    };

    let bytes = compile_docx_bytes(&doc, &style).expect("compile markdown table");
    let (_, entries) = read_zip_entries(&bytes);
    let doc_xml = read_xml(&entries, "word/document.xml");

    assert!(doc_xml.contains("显式富文本头"));
    assert!(!doc_xml.contains("忽略纯文本"));
    assert!(doc_xml.contains("加粗头"));
    assert!(doc_xml.contains("显式红字单元格"));
    assert!(!doc_xml.contains("被 rowRuns 覆盖"));
    assert_substrings_in_order(
        &doc_xml,
        &[
            "前 ",
            "<w:b/><w:bCs/><w:i/><w:iCs/>",
            "粗斜",
            " 中 ",
            "<w:b/><w:bCs/>",
            "粗",
            "<w:i/><w:iCs/>",
            "斜",
            "Consolas",
            "代码",
            "<w:u w:val=\"single\"/>",
            "底线",
            " &amp; *未闭",
        ],
        "table inline markdown runs",
    );
}

#[test]
fn test_baked_od_header_footer_roundtrip_into_compiled_docx_without_dangling_rels() {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        let entries: [(&str, &[u8]); 5] = [
            ("[Content_Types].xml", br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#),
            ("_rels/.rels", br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#),
            ("word/_rels/document.xml.rels", br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#),
            ("word/styles.xml", br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#),
            ("word/document.xml", br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#),
        ];
        for (name, data) in entries {
            zw.start_file(name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }
    let source_docx = cursor.into_inner();
    let mut shell =
        sanitize_source_word_bytes_with_mode(&source_docx, SlotExtractionRequest::AutoStrict)
            .expect("sanitize headerless source docx");
    let mut base_style = sample_gbt9704_style();
    base_style.header_footer.show_header = false;
    base_style.header_footer.show_footer = false;
    let mut baked_style = base_style.clone();
    baked_style.header_footer.show_header = true;
    baked_style.header_footer.header_text = "测试密级页眉".to_string();
    baked_style.header_footer.show_footer = true;
    baked_style.header_footer.show_page_number = true;

    bake_style_into_shell(
        &mut shell,
        &TemplateBakeRequest {
            base_profile: &base_style,
            effective_profile: &baked_style,
            role_map: &DotxRoleMap::default(),
            conflict_strategy: SharedStyleConflictStrategy::SplitDerived,
        },
    )
    .expect("bake header/footer into shell");
    assert!(shell.headers.contains_key("word/odHeader1.xml"));
    assert!(shell.footers.contains_key("word/odFooter1.xml"));

    let meta = DotxMetadata {
        template_id: "baked-hf-roundtrip".to_string(),
        shell_hash: compute_shell_hash(&shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "user_docx".to_string(),
        profile: baked_style.clone(),
        role_map: DotxRoleMap::default(),
        fonts: shell.fonts.clone(),
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let dotx_bytes = write_sanitized_dotx_bytes(&shell, &meta).expect("write dotx");
    let resanitized = sanitize_dotx_bytes(&dotx_bytes).expect("re-sanitize baked dotx");
    assert!(resanitized.headers.contains_key("word/odHeader1.xml"));
    assert!(resanitized.footers.contains_key("word/odFooter1.xml"));

    let doc = DocDocument {
        id: "doc-hf-roundtrip".to_string(),
        title: "Baked HF Roundtrip".to_string(),
        style_profile_id: baked_style.id.clone(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Title {
            id: "t1".to_string(),
            text: "正文第一段".to_string(),
        }],
    };
    let compiled = compile_docx_with_native_shell_and_options(
        &doc,
        &baked_style,
        &dotx_bytes,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .expect("compile deliverable docx from baked dotx");

    let (_, entries) = read_zip_entries(&compiled);
    assert!(entries.contains_key("word/odHeader1.xml"));
    assert!(entries.contains_key("word/odFooter1.xml"));
    let _ = read_xml(&entries, "word/odHeader1.xml");
    let _ = read_xml(&entries, "word/odFooter1.xml");
    let rels_xml = read_xml(&entries, "word/_rels/document.xml.rels");
    for line_attr in rels_xml.split("Target=\"").skip(1) {
        let target = line_attr.split('"').next().unwrap();
        let zip_path = if let Some(abs) = target.strip_prefix('/') {
            abs.to_string()
        } else if let Some(rel) = target.strip_prefix("../") {
            rel.to_string()
        } else {
            format!("word/{target}")
        };
        assert!(
            entries.contains_key(&zip_path),
            "dangling word/_rels/document.xml.rels target {target} ({zip_path})"
        );
    }
}
