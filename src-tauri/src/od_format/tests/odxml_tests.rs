use super::super::*;
use crate::common::text::runs_plain_text;
use crate::models::{DocBlock, TextRun};

#[test]
fn test_od_xhtml_roundtrip_all_blocks_and_num_tag() {
    let blocks = vec![
        DocBlock::Title {
            id: "t1".to_string(),
            text: "智能文档平台 & 架构方案".to_string(),
        },
        DocBlock::Subtitle {
            id: "sub1".to_string(),
            text: "2026 年度技术交付规范".to_string(),
        },
        DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总体要求".to_string(),
            num_prefix: Some("一、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h-abs".to_string(),
            level: 1,
            text: "摘要".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![
                TextRun::plain("支持 "),
                TextRun {
                    field_ref: None,
                    math: None,
                    text: "粗斜下划线".to_string(),
                    bold: Some(true),
                    italic: Some(true),
                    underline: Some(true),
                    superscript: None,
                    typography: None,
                    code: None,
                    color: Some("#CC0000".to_string()),
                },
                TextRun::plain(" 与 "),
                TextRun {
                    field_ref: None,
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
                TextRun::plain("。\n第二行内容"),
            ],
            indent: Some(true),
            align: Some("justify".to_string()),
        },
        DocBlock::List {
            id: "ol1".to_string(),
            ordered: true,
            items: vec![
                vec![TextRun::plain("第一项")],
                vec![
                    TextRun::plain("包含 "),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "重点".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    },
                ],
            ],
        },
        DocBlock::Quote {
            id: "q1".to_string(),
            title: Some("重要提示".to_string()),
            text: "第一行提示\n第二行提示".to_string(),
            variant: Some("warning".to_string()),
        },
        DocBlock::CodeBlock {
            id: "c1".to_string(),
            language: Some("rust".to_string()),
            code: "let x = a < b && c > d; // ]]> edge".to_string(),
        },
        DocBlock::Table {
            grid: None,
            id: "tbl1".to_string(),
            caption: Some("表1 能力矩阵".to_string()),
            headers: vec!["模块".to_string(), "说明".to_string()],
            rows: vec![vec!["引擎".to_string(), "核心调度".to_string()]],
            col_widths: Some(vec![1.0, 2.5]),
            col_aligns: Some(vec!["center".to_string(), "left".to_string()]),
            header_runs: Some(vec![
                vec![TextRun {
                    field_ref: None,
                    math: None,
                    text: "模块".to_string(),
                    bold: Some(true),
                    italic: None,
                    underline: None,
                    superscript: None,
                    typography: None,
                    code: None,
                    color: Some("#1D4ED8".to_string()),
                }],
                vec![TextRun::plain("说明")],
            ]),
            row_runs: Some(vec![vec![
                vec![TextRun::plain("引擎")],
                vec![
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "核心".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    },
                    TextRun::plain("调度"),
                ],
            ]]),
        },
        DocBlock::Image {
            id: "img1".to_string(),
            src: "assets/0123456789abcdef.png".to_string(),
            alt: Some("系统图".to_string()),
            caption: Some("图1 系统架构".to_string()),
            width_mm: Some(120.5),
            layout: None,
            align: Some("center".to_string()),
        },
        DocBlock::Toc {
            id: "toc1".to_string(),
            title: Some("目 录".to_string()),
            max_level: Some(3),
        },
        DocBlock::SectionBreak {
            id: "sb1".to_string(),
            break_type: Some("nextPage".to_string()),
            orientation: Some("landscape".to_string()),
            page_number_style: Some("lowerRoman".to_string()),
            page_number_start: Some(1),
            different_first_page: Some(true),
            header_text: Some("附录页眉".to_string()),
            footer_text: Some("附录页脚".to_string()),
            label: Some("宽表节".to_string()),
        },
        DocBlock::Divider {
            id: "hr1".to_string(),
            style: Some("double_red".to_string()),
        },
        DocBlock::PageBreak {
            id: "pb1".to_string(),
            layout_ref: None,
        },
    ];

    let xml = blocks_to_od_xml(&blocks);
    assert!(!xml.contains("id=\""));
    assert!(xml.contains("<h1><num>一、</num>总体要求</h1>"));
    assert!(xml.contains("<h1 numbered=\"false\">摘要</h1>"));
    assert!(xml.contains("]]]]><![CDATA[>"));

    let (parsed, warnings) = od_xml_to_blocks(&xml).expect("parse failed");
    assert!(warnings.is_empty(), "unexpected warnings: {:?}", warnings);
    assert_eq!(parsed.len(), blocks.len());

    // Re-serialize must be 100% deterministic / identical!
    let xml2 = blocks_to_od_xml(&parsed);
    assert_eq!(xml, xml2);

    // Verify Heading <num> & numbered fields specifically
    match &parsed[2] {
        DocBlock::Heading {
            level,
            text,
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(*level, 1);
            assert_eq!(text, "总体要求");
            assert_eq!(num_prefix.as_deref(), Some("一、"));
            assert_eq!(*numbered, None);
        }
        other => panic!("expected Heading, got {:?}", other),
    }
    match &parsed[3] {
        DocBlock::Heading {
            text,
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(text, "摘要");
            assert_eq!(*num_prefix, None);
            assert_eq!(*numbered, Some(false));
        }
        other => panic!("expected unnumbered Heading, got {:?}", other),
    }
    // Verify CDATA edge case round-tripped verbatim
    match &parsed[7] {
        DocBlock::CodeBlock { code, .. } => {
            assert_eq!(code, "let x = a < b && c > d; // ]]> edge");
        }
        other => panic!("expected CodeBlock, got {:?}", other),
    }
}

#[test]
fn test_od_xml_forgiving_ampersand_and_strips_forbidden_style_attrs() {
    let xml = r#"<od-doc version="1">
  <p id="p1" style="font-size:20px" class="fancy">R&D 部门 &amp; 质量部</p>
  <h1 id="p1"><num>1. </num>重复ID测试</h1>
</od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).expect("parse failed");
    assert_eq!(blocks.len(), 2);
    assert!(warnings.iter().any(|w| w.contains("style")));
    assert!(warnings.iter().any(|w| w.contains("重复块 ID")));
    match &blocks[0] {
        DocBlock::Paragraph { runs, .. } => {
            assert_eq!(runs_plain_text(runs), "R&D 部门 & 质量部");
        }
        _ => panic!("expected paragraph"),
    }
    match &blocks[1] {
        DocBlock::Heading {
            id,
            num_prefix,
            text,
            ..
        } => {
            assert_ne!(id, "p1");
            assert_eq!(num_prefix.as_deref(), Some("1. "));
            assert_eq!(text, "重复ID测试");
        }
        _ => panic!("expected heading"),
    }
}

#[test]
fn test_blocks_to_od_xml_omits_ids_and_empty_num_while_reading_legacy() {
    let blocks = vec![
        DocBlock::Title {
            id: "ttl9".to_string(),
            text: "标题".to_string(),
        },
        DocBlock::Heading {
            id: "h9".to_string(),
            level: 2,
            text: "自动编号章节".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h10".to_string(),
            level: 2,
            text: "空前缀章节".to_string(),
            num_prefix: Some("".to_string()),
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        DocBlock::Paragraph {
            artwork: None,
            id: "p9".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("正文内容")],
            indent: None,
            align: None,
        },
    ];
    let xml = blocks_to_od_xml(&blocks);
    assert!(!xml.contains("id="));
    assert!(!xml.contains("<num>"));
    assert!(xml.contains("<h2>自动编号章节</h2>"));
    assert!(xml.contains("<h2 numbered=\"false\">空前缀章节</h2>"));
    assert!(xml.contains("<p>正文内容</p>"));

    // Parser MUST continue reading legacy .od XML containing explicit id="..." and <num>
    let legacy_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <od-title id="legacy-t">旧标题</od-title>
  <h3 id="h6"><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>
  <p id="p2" align="justify">旧正文</p>
</od-doc>"#;
    let (parsed, warnings) = od_xml_to_blocks(legacy_xml).expect("legacy parse failed");
    assert!(warnings.is_empty());
    assert!(
        matches!(&parsed[0], DocBlock::Title { id, text } if id == "legacy-t" && text == "旧标题")
    );
    assert!(matches!(
        &parsed[1],
        DocBlock::Heading { id, level: 3, num_prefix, text, .. }
            if id == "h6" && num_prefix.as_deref() == Some("（一）") && text == "漏洞挖掘面临的突出矛盾"
    ));
    assert!(matches!(
        &parsed[2],
        DocBlock::Paragraph { id, align, .. } if id == "p2" && align.as_deref() == Some("justify")
    ));

    // Re-serializing legacy blocks strips id attributes cleanly
    let reserialized = blocks_to_od_xml(&parsed);
    assert!(!reserialized.contains("id=\""));
    assert!(reserialized.contains("<h3><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>"));
}

#[test]
fn styled_headings_keep_the_plain_label_number_and_local_formatting() {
    for level in 1..=4 {
        let label = r##"引言<i>（18 pt）</i><b><u>A &amp; B</u></b><code>x</code><span color="#123456">末</span>"##;
        let xml = format!(
            r#"<od-doc><h{level} numbered="true" layoutRef="open"><num>1. </num>{label}</h{level}></od-doc>"#
        );
        let (blocks, warnings) = od_xml_to_blocks(&xml).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        let DocBlock::Heading {
            text,
            runs: Some(runs),
            num_prefix,
            layout_ref,
            numbered,
            ..
        } = &blocks[0]
        else {
            panic!("missing styled heading");
        };
        assert_eq!(text, "引言（18 pt）A & Bx末");
        assert_eq!(runs_plain_text(runs), *text);
        assert_eq!(num_prefix.as_deref(), Some("1. "));
        assert_eq!(layout_ref.as_deref(), Some("open"));
        assert_eq!(*numbered, Some(true));
        assert_eq!(runs.len(), 5);
        assert_eq!(runs[0], TextRun::plain("引言"));
        assert_eq!(runs[1].italic, Some(true));
        assert_eq!(runs[2].bold, Some(true));
        assert_eq!(runs[2].underline, Some(true));
        assert_eq!(runs[3].code, Some(true));
        assert_eq!(runs[4].color.as_deref(), Some("#123456"));
        let serialized = blocks_to_od_xml(&blocks);
        assert!(serialized.contains(&format!("<num>1. </num>{label}</h{level}>")));
        assert_eq!(od_xml_to_blocks(&serialized).unwrap().0, blocks);
    }
}

#[test]
fn heading_inline_parsing_keeps_plain_headings_sparse_and_excludes_math() {
    let xml = "<od-doc><h1/><h2>plain &amp; simple</h2><h3><num><b>1. </b></num><em>line<br/>two</em>end</h3></od-doc>";
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    for block in &blocks[..2] {
        assert!(serde_json::to_value(block).unwrap().get("runs").is_none());
    }
    let serialized = blocks_to_od_xml(&blocks);
    assert!(serialized.contains("<h2>plain &amp; simple</h2>"));
    assert!(serialized.contains("<h3><num>1. </num><i>line<br/>two</i>end</h3>"));
    assert_eq!(od_xml_to_blocks(&serialized).unwrap().0, blocks);
    assert!(od_xml_to_blocks("<od-doc><h1><math>x</math></h1></od-doc>").is_err());
}
