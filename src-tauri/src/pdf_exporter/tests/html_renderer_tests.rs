use super::super::html_renderer::spec_css;
use super::super::*;
use super::helpers::*;
use crate::models::{DocBlock, TextRun};

#[test]
fn html_cancels_emphasis_explicitly_inside_an_emphasized_role() {
    let mut style = sample_gbt9704_style();
    style.typography.body.bold = true;
    style.typography.body.italic = true;
    let block = serde_json::from_value(serde_json::json!({
        "id":"p", "type":"paragraph", "runs":[{"text":"A"},{"text":"B","bold":false,"italic":false}]
    }))
    .unwrap();
    let doc = sample_pdf_doc("pdf", "Text", &style, "now", vec![block]);
    let html = render_document_html(&doc, &style, None);
    assert!(html.contains(
        r#"A<span style="font-style:normal"><span style="font-weight:normal">B</span></span>"#
    ));
}

#[test]
fn picture_layout_html_retains_visible_box_filters_and_escaped_host_text() {
    let style = sample_gbt9704_style();
    let image = serde_json::from_value(serde_json::json!({
        "id":"fig","type":"image","src":format!("data:image/png;base64,{TINY_PNG_B64}"),
        "alt":"<photo>","caption":"Caption",
        "layout":{"widthEmu":127000,"heightEmu":254000,"crop":{"left":32768},
            "bilevel":true,"fill":"#ff8800","text":" <one> &  two ",
            "anchor":{"xEmu":-12700,"yEmu":25400,"horizontal":"margin",
                "vertical":"paragraph","wrap":"topAndBottom","zIndex":1}}
    }))
    .unwrap();
    let doc = sample_pdf_doc(
        "pdf",
        "Picture",
        &style,
        "2026-12-19T00:00:00Z",
        vec![image],
    );
    let html = render_document_html(&doc, &style, None);
    for expected in [
        "width:10pt;height:20pt;",
        "background-color:#ff8800;",
        "left:-1pt;margin-top:2pt;",
        "scale(2,1)",
        "filter:grayscale(1) contrast(1000);",
        "&lt;photo&gt;",
        "white-space:pre-wrap;\"> &lt;one&gt; &amp;  two </div><figcaption",
        "Caption",
    ] {
        assert!(html.contains(expected), "{expected} in {html}");
    }
}

#[test]
fn run_typography_html_preserves_whitespace_and_escapes_each_script_slot() {
    let mut style = sample_gbt9704_style();
    style.typography.body.font_en = "Body \"A\"".into();
    let paragraph: DocBlock = serde_json::from_value(serde_json::json!({
        "type":"paragraph", "id":"p",
        "runs":[{"text":"A  <é中","typography":{
            "ascii":"A & B","eastAsia":"CJK","hAnsi":"West","sizeHalfPt":23,"spacingTwips":-3
        }}]
    }))
    .unwrap();
    let doc = sample_pdf_doc(
        "doc-html",
        "Fonts",
        &style,
        "2026-11-27T00:00:00Z",
        vec![paragraph],
    );
    let html = render_document_html(&doc, &style, None);
    assert!(html.contains(r#"<p style="font-family:&quot;Body \22 A\22 &quot;,"#));
    assert!(html.contains("white-space:pre-wrap;font-size:11.5pt;letter-spacing:-0.15pt;"));
    assert!(html.contains(r#"font-family:&quot;A &amp; B&quot;">A  &lt;</span>"#));
    assert!(html.contains(r#"font-family:&quot;West&quot;">é</span>"#));
    assert!(html.contains(r#"font-family:&quot;CJK&quot;">中</span>"#));
}

#[test]
fn test_render_document_html_produces_valid_print_markup() {
    let style = sample_gbt9704_style();
    let doc = sample_pdf_doc(
        "doc-html",
        "HTML 导出测试",
        &style,
        "2026-11-27T00:00:00Z",
        vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "测试报告".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总体结论".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("正文内容。")],
                indent: None,
                align: None,
            },
        ],
    );
    let html = render_document_html(&doc, &style, None);
    assert!(html.contains("@page"));
    assert!(html.contains("210mm 297mm"));
    assert!(html.contains("一、总体结论"));
    assert!(html.contains("正文内容。"));
}

#[test]
fn test_g5_render_document_html_all_13_doc_blocks_golden_snapshot() {
    let mut style = sample_gbt9704_style();
    style.typography.h1.border_bottom = Some(true);
    style.typography.quote.background_color = Some("#FEF2F2".to_string());
    style.table.style = "three_line".to_string();
    style.table.border_color = "#111111".to_string();
    style.table.cell_padding_pt = 4.0;

    let png_uri = format!("data:image/png;base64,{TINY_PNG_B64}");
    let doc = sample_pdf_doc(
        "doc-g5-all13",
        "全13块 & <HTML> 快照",
        &style,
        "2026-11-28T12:00:00Z",
        vec![
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "文档主标题".to_string(),
            },
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "副标题 <V1>".to_string(),
            },
            DocBlock::Divider {
                id: "hr1".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(3),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总则".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![
                    TextRun::plain("行1\n行2"),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "全样式".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
                        superscript: None,
                        typography: None,
                        code: Some(true),
                        color: Some("#CC0000".to_string()),
                    },
                ],
                indent: Some(true),
                align: Some("left".to_string()),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-empty".to_string(),
                layout_ref: None,
                runs: vec![],
                indent: Some(false),
                align: None,
            },
            DocBlock::List {
                id: "l1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("有序项一")],
                    vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "有序项二".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    }],
                ],
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("重要提示".to_string()),
                text: "引文第一行\n引文第二行".to_string(),
                variant: Some("warning".to_string()),
            },
            DocBlock::CodeBlock {
                id: "c1".to_string(),
                language: Some("rust".to_string()),
                code: "let x = a < b && c > 0;".to_string(),
            },
            DocBlock::Table {
                id: "t1".to_string(),
                caption: Some("表1 三线表".to_string()),
                headers: vec!["指标".to_string(), "数值".to_string()],
                rows: vec![vec!["旧值".to_string(), "100%".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: Some(vec![
                    vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "富文本指标".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    }],
                    vec![],
                ]),
                grid: None,
                row_runs: Some(vec![vec![
                    vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "富文本值".to_string(),
                        bold: None,
                        italic: Some(true),
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    }],
                    vec![],
                ]]),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: png_uri.clone(),
                alt: Some("架构图".to_string()),
                caption: Some("图1 架构图".to_string()),
                width_mm: Some(80.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
                layout_ref: None,
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: None,
            },
        ],
    );

    let html = render_document_html(&doc, &style, None);
    let expected_body = format!(
        concat!(
            "<h1 style=\"{title_css}\">文档主标题</h1>\n",
            "<div style=\"{sub_css}\">副标题 &lt;V1&gt;</div>\n",
            "<hr style=\"border:none;border-top:3px double #CC0000;margin:10pt 0;\"/>\n",
            "<div style=\"margin:8pt 0 12pt 0;\"><div style=\"{h2_css}\">目 录</div></div>\n",
            "<h1 style=\"{h1_css}\">一、总则</h1>\n",
            "<p style=\"{p1_css}\">行1<br/>行2<span style=\"color:#CC0000\"><u><em><strong><code style=\"font-family:Consolas,monospace;background:#F1F5F9;padding:1px 4px;border-radius:3px;\">全样式</code></strong></em></u></span></p>\n",
            "<p style=\"{p_empty_css}\">&nbsp;</p>\n",
            "<ol style=\"{list_css}margin-left:2em;text-indent:0;\">\n",
            "<li>有序项一</li>\n",
            "<li><strong>有序项二</strong></li>\n",
            "</ol>\n",
            "<blockquote style=\"{quote_css}border-left:4px solid #CC0000;background:#FEF2F2;padding:8pt 12pt;margin:8pt 0;text-indent:0;\">",
            "<div style=\"font-weight:700;color:#CC0000;margin-bottom:4pt;\">重要提示</div>",
            "引文第一行<br/>引文第二行</blockquote>\n",
            "<pre style=\"font-family:Consolas,monospace;font-size:9.5pt;background:#F8FAFC;border:1px solid #E2E8F0;padding:8pt 10pt;border-radius:4px;white-space:pre-wrap;\">let x = a &lt; b &amp;&amp; c &gt; 0;</pre>\n",
            "<div style=\"{cap_css}\">表1 三线表</div>\n",
            "<table style=\"border-top:2px solid #111111;border-bottom:2px solid #111111;border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;\">\n",
            "<thead><tr>",
            "<th style=\"{th_css}border-bottom:1px solid #111111;padding:4pt;text-indent:0;\"><strong>富文本指标</strong></th>",
            "<th style=\"{th_css}border-bottom:1px solid #111111;padding:4pt;text-indent:0;\">数值</th>",
            "</tr></thead>\n",
            "<tbody><tr style=\"\">",
            "<td style=\"{td_css}padding:4pt;text-indent:0;\"><em>富文本值</em></td>",
            "<td style=\"{td_css}padding:4pt;text-indent:0;\">100%</td>",
            "</tr>\n</tbody></table>\n",
            "<figure style=\"text-align:center;margin:8pt 0;\"><img src=\"{png_uri}\" alt=\"架构图\" style=\"max-width:100%;width:80mm;\"/><figcaption style=\"{cap_css}\">图1 架构图</figcaption></figure>\n",
            "<div style=\"page-break-before:always;break-before:page;\"></div>\n",
            "<div style=\"page-break-before:always;break-before:page;\"></div>\n"
        ),
        title_css = spec_css(&style.typography.title, Some(false), None),
        sub_css = spec_css(&style.typography.subtitle, Some(false), None),
        h2_css = spec_css(&style.typography.h2, Some(false), None),
        h1_css = spec_css(&style.typography.h1, Some(false), None),
        p1_css = spec_css(&style.typography.body, Some(true), Some("left")),
        p_empty_css = spec_css(&style.typography.body, Some(false), None),
        list_css = spec_css(&style.typography.body, Some(false), None),
        quote_css = spec_css(&style.typography.quote, Some(false), None),
        cap_css = spec_css(&style.typography.caption, Some(false), None),
        th_css = spec_css(&style.typography.table_header, Some(false), None),
        td_css = spec_css(&style.typography.table_cell, Some(false), None),
        png_uri = png_uri,
    );

    let expected_full = format!(
        "<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"UTF-8\"/>\n<title>全13块 &amp; &lt;HTML&gt; 快照</title>\n<style>\n@page {{\n  size: 210mm 297mm;\n  margin: 37mm 26mm 35mm 28mm;\n}}\n* {{ box-sizing: border-box; }}\nbody {{\n  margin: 0;\n  padding: 0;\n  background: #FFFFFF;\n  color: #000000;\n}}\n</style>\n</head>\n<body>\n{expected_body}\n</body>\n</html>"
    );
    assert_eq!(html, expected_full);
}

#[test]
fn test_g5_render_document_html_zebra_table_solid_divider_and_unsafe_image_guard() {
    let mut style = sample_gbt9704_style();
    style.colors.border = "#CBD5E1".to_string();
    style.table.style = "zebra".to_string();
    style.table.border_color = "#CBD5E1".to_string();
    style.table.header_bg = "#1E3A8A".to_string();
    style.table.zebra_bg = "#F8FAFC".to_string();

    let doc = sample_pdf_doc(
        "doc-g5-zebra",
        "斑马纹与安全图",
        &style,
        "2026-11-28T12:00:00Z",
        vec![
            DocBlock::Divider {
                id: "hr-solid".to_string(),
                style: Some("solid".to_string()),
            },
            DocBlock::List {
                id: "ul1".to_string(),
                ordered: false,
                items: vec![vec![TextRun::plain("无序条目")]],
            },
            DocBlock::Table {
                id: "t-zebra".to_string(),
                caption: None,
                headers: vec!["A".to_string()],
                rows: vec![vec!["R0".to_string()], vec!["R1".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
            DocBlock::Image {
                id: "img-unsafe".to_string(),
                src: "javascript:alert(1)".to_string(),
                alt: Some("拦截".to_string()),
                caption: None,
                width_mm: None,
                layout: None,
                align: None,
            },
            DocBlock::Image {
                id: "img-http".to_string(),
                src: "https://example.com/ok.png".to_string(),
                alt: None,
                caption: None,
                width_mm: None,
                layout: None,
                align: Some("left".to_string()),
            },
        ],
    );

    let html = render_document_html(&doc, &style, None);
    assert!(
        html.contains("<hr style=\"border:none;border-top:1px solid #CBD5E1;margin:10pt 0;\"/>")
    );
    assert!(html.contains("<ul style="));
    assert!(html.contains("background:#1E3A8A;border:1px solid #CBD5E1;"));
    assert!(html.contains("<tr style=\"\"><td"));
    assert!(html.contains("<tr style=\"background:#F8FAFC;\"><td"));
    assert!(html.contains("<img src=\"\" alt=\"拦截\" style=\"max-width:100%;\"/>"));
    assert!(html.contains(
        "<figure style=\"text-align:left;margin:8pt 0;\"><img src=\"https://example.com/ok.png\" alt=\"\" style=\"max-width:100%;\"/></figure>"
    ));
}

#[test]
fn test_od1_render_document_html_injects_native_numbering_when_enabled() {
    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;

    let doc = sample_pdf_doc(
        "doc-pdf-num",
        "PDF 原生编号测试",
        &style,
        "2026-11-29T00:00:00Z",
        vec![
            DocBlock::Heading {
                id: "h0".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总则".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 2,
                text: "子项一".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h3".to_string(),
                level: 1,
                text: "免编号说明".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(false),
            },
        ],
    );

    let html = render_document_html(&doc, &style, None);
    assert!(html.contains(">摘要</h1>"));
    assert!(!html.contains("一、摘要"));
    assert!(html.contains(">一、总则</h1>"));
    assert!(!html.contains("一、一、总则"));
    assert!(html.contains(">（一）子项一</h2>"));
    assert!(html.contains(">免编号说明</h1>"));
}

#[test]
fn test_html_renderer_boundaries_align_sanitization_width_toc_and_stale_heading_prefix() {
    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;
    style.numbering.h4_pattern = String::new(); // leave h4 unmanaged

    let mut assets = std::collections::HashMap::new();
    // 1x1 PNG header bytes
    assets.insert(
        "assets/demo1234.png".to_string(),
        vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
    );

    let doc = sample_pdf_doc(
        "doc-html-bounds",
        "HTML 边界校验",
        &style,
        "2026-11-30T00:00:00Z",
        vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "旧编号残余章节".to_string(),
                num_prefix: Some("九、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h4".to_string(),
                level: 4,
                text: "未托管四级标题".to_string(),
                num_prefix: Some("（1）".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-empty".to_string(),
                layout_ref: None,
                runs: Vec::new(),
                indent: Some(true),
                align: Some("center;position:fixed".to_string()),
            },
            DocBlock::Image {
                id: "img-bad-width".to_string(),
                src: "assets/demo1234.png".to_string(),
                alt: Some("嵌入式图标".to_string()),
                caption: None,
                width_mm: Some(-20.0),
                layout: None,
                align: Some("right;background:red".to_string()),
            },
            DocBlock::Image {
                id: "img-nan-width".to_string(),
                src: "assets/missing.png".to_string(),
                alt: None,
                caption: None,
                width_mm: Some(f64::NAN),
                layout: None,
                align: Some("left".to_string()),
            },
            DocBlock::Toc {
                id: "toc-blank".to_string(),
                title: Some("   ".to_string()),
                max_level: Some(3),
            },
        ],
    );

    let html = render_document_html_with_assets(&doc, &style, None, Some(&assets));
    // Managed H1 overrides stale num_prefix "九、" with computed "一、"
    assert!(html.contains(">一、旧编号残余章节</h1>"));
    assert!(!html.contains("九、"));
    // Unmanaged H4 preserves explicit num_prefix
    assert!(html.contains(">（1）未托管四级标题</h4>"));
    // Empty paragraph emits &nbsp; and rejects injected CSS align
    assert!(html.contains(">&nbsp;</p>"));
    assert!(!html.contains("position:fixed"));
    assert!(!html.contains("background:red"));
    // Embedded assets/* resolves to data:image/png;base64,... and ignores non-positive/NaN width_mm
    assert!(html.contains("src=\"data:image/png;base64,iVBORw0KGgo=\""));
    assert!(!html.contains("width:-20mm"));
    assert!(!html.contains("width:NaNmm"));
    // Whitespace-only Toc title falls back to "目录"
    assert!(html.contains(">目录</div>"));
}

#[test]
fn test_spec_css_handles_at_least_and_exact_line_spacing_in_pt() {
    let mut style = sample_gbt9704_style();
    style.typography.body.line_spacing_rule = "atLeast".to_string();
    style.typography.body.line_spacing_value = 28.0;

    let css = spec_css(&style.typography.body, Some(false), None);
    assert!(
        css.contains("line-height:28pt;"),
        "atLeast rule must emit pt unit instead of unitless multiplier: {css}"
    );

    style.typography.body.line_spacing_rule = "multiple".to_string();
    style.typography.body.line_spacing_value = 1.5;
    let css_mult = spec_css(&style.typography.body, Some(false), None);
    assert!(
        css_mult.contains("line-height:1.5;"),
        "multiple rule must emit unitless multiplier: {css_mult}"
    );
}

#[test]
fn heading_layout_html_uses_named_twips_in_points() {
    let mut style = sample_gbt9704_style();
    style.heading_layouts = Some(serde_json::from_value(serde_json::json!([
        {"id":"custom","name":"Label","level":1,"beforeTwips":0,"afterTwips":141,"leftTwips":-20,"hangingTwips":29}
    ])).unwrap());
    let doc = sample_pdf_doc(
        "doc",
        "Example",
        &style,
        "2026-12-01T00:00:00Z",
        vec![DocBlock::Heading {
            id: "h".into(),
            level: 1,
            text: "Example".into(),
            num_prefix: None,
            numbered: None,
            runs: None,
            layout_ref: Some("custom".into()),
        }],
    );
    let html = render_document_html(&doc, &style, None);
    assert!(
        html.contains("margin-top:0pt;margin-bottom:7.05pt;margin-left:-1pt;text-indent:-1.45pt;")
    );
}

#[test]
fn html_resolves_cell_alignment_before_columns_and_uses_start_for_inherited_rows() {
    let mut style = sample_gbt9704_style();
    style.typography.table_header.align = "right".into();
    style.table_layouts = Some(
        serde_json::from_value(serde_json::json!([{
            "id":"cells","name":"Cells","inheritCellAlignment":true,"autoTextColor":true,
            "cells":[{"row":0,"col":0,"style":{"align":"left","fill":"#222222"}}]
        }]))
        .unwrap(),
    );
    let block = serde_json::from_value(serde_json::json!({
        "id":"t", "type":"table","headers":["A","B"],"rows":[["","Y"]],
        "grid":{"layoutRef":"cells"},"colAligns":["center"]
    }))
    .unwrap();
    let doc = sample_pdf_doc("pdf", "Cell", &style, "2026-12-19T00:00:00Z", vec![block]);
    let html = render_document_html(&doc, &style, None);
    assert_eq!(
        html.matches("text-align:start;background:transparent;color:#000000;")
            .count(),
        2
    );
    assert!(html.contains("text-align:left;background:#222222;color:#FFFFFF;"));
    assert!(html.contains("text-align:center;background:transparent;color:#000000;"));
}

#[test]
fn html_table_grid_keeps_cross_row_headers_and_real_paragraphs() {
    let style = sample_gbt9704_style();
    let table: DocBlock = serde_json::from_value(serde_json::json!({
        "type":"table","id":"t1","headers":["A","","B"],"rows":[["","","X\n\nY"],["","<tail>",""]],
        "grid":{"rows":[{"row":2,"before":1}],"cells":[
            {"row":0,"col":0,"colSpan":2,"rowSpan":2},{"row":1,"col":2,"paragraphs":true},{"row":2,"col":1,"colSpan":2}
        ]}
    })).unwrap();
    let doc = sample_pdf_doc(
        "html-table",
        "Example",
        &style,
        "2026-11-27T00:00:00Z",
        vec![table],
    );
    let html = render_document_html(&doc, &style, None);
    assert!(html.contains("<tbody><tr><th colspan=\"2\" rowspan=\"2\""));
    assert!(!html.contains("<thead>"));
    assert!(html.contains("<td aria-hidden=\"true\""));
    assert_eq!(html.matches("<p style=\"margin:0\">").count(), 3);
    assert!(html.contains("<br/></p>"));
    assert!(html.contains("&lt;tail&gt;"));
}

#[test]
fn styled_page_break_keeps_its_bottom_border() {
    let mut style = sample_gbt9704_style();
    style.paragraph_layouts=Some(serde_json::from_value(serde_json::json!([{
        "id":"turn","name":"Turn","bottomBorder":{"style":"single","sizeEighthPt":12,"spacePt":0,"color":"#AABBCC"}
    }])).unwrap());
    let doc = sample_pdf_doc(
        "pdf",
        "Turn",
        &style,
        "2026-12-19T00:00:00Z",
        vec![DocBlock::PageBreak {
            id: "turn".into(),
            layout_ref: Some("turn".into()),
        }],
    );
    let html = render_document_html(&doc, &style, None);
    assert!(
        html.contains("break-before:page;border-bottom:1.5pt solid #AABBCC;padding-bottom:0pt;")
    );
}

#[test]
fn paragraph_layout_html_keeps_line_units_heading_overrides_and_blank_marks_separate() {
    let mut style = sample_gbt9704_style();
    style.paragraph_layouts = Some(
        serde_json::from_value(serde_json::json!([
            {"id":"label","name":"Label","beforeTwips":20,"beforeLines":125,"afterLines":0,"line":{"rule":"exact","value":405},
             "align":"right","leftChars":-110,"leftTwips":45,"rightTwips":10,"firstLineChars":0,
             "bottomBorder":{"style":"single","sizeEighthPt":6,"spacePt":1,"color":"#DD0000"},
             "mark":{"sizeHalfPt":19},"tabStopsTwips":[0,180],"keepNext":false,"keepLines":true,
             "widowControl":false,"fill":"#ABCDEF"},
            {"id":"auto","name":"Multiple","line":{"rule":"auto","value":300}},
            {"id":"min","name":"Minimum","line":{"rule":"atLeast","value":490}}
        ]))
        .unwrap(),
    );
    style.heading_layouts = Some(serde_json::from_value(serde_json::json!([
        {"id":"heading","name":"Heading","level":1,"paragraphLayoutRef":"label","beforeTwips":0,"hangingTwips":20}
    ])).unwrap());
    let blocks = serde_json::from_value(serde_json::json!([
        {"type":"paragraph","id":"p","layoutRef":"label","align":"center","indent":true,"runs":[{"text":"Visible"}]},
        {"type":"paragraph","id":"b","layoutRef":"label","runs":[]},
        {"type":"paragraph","id":"m","layoutRef":"auto","runs":[]},
        {"type":"paragraph","id":"n","layoutRef":"min","runs":[]},
        {"type":"heading","id":"s","layoutRef":"heading","level":1,"text":"Test"}
    ])).unwrap();
    let doc = sample_pdf_doc("pdf", "Layout", &style, "2026-12-19T00:00:00Z", blocks);
    let html = render_document_html(&doc, &style, None);
    assert_eq!(html.matches("font-size:9.5pt;").count(), 1);
    assert_eq!(
        html.matches("border-bottom:0.75pt solid #DD0000;padding-bottom:1pt;")
            .count(),
        3
    );
    assert!(html.contains("font-size:9.5pt;\">&nbsp;</p>"));
    assert_eq!(
        html.matches("margin-top:1.25lh;margin-bottom:0lh;").count(),
        3
    );
    assert_eq!(
        html.matches("line-height:20.25pt;text-align:right;")
            .count(),
        3
    );
    assert!(html.contains("margin-left:-1.1em;margin-right:0.5pt;text-indent:0em;"));
    assert!(html.contains("break-after:auto;break-inside:avoid;orphans:1;widows:1;"));
    assert!(html.contains("tab-size:9pt;margin-top:0pt;text-indent:-1pt;"));
    assert!(html.contains("line-height:1.25;"));
    assert!(html.contains("line-height:max(1em,24.5pt);"));
}
