use super::engines::load_optional_od_assets;
use super::html_renderer::spec_css;
use super::*;
use crate::docx_compiler::compile_docx_to_file_with_assets;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use std::fs;

#[test]
fn test_render_document_html_produces_valid_print_markup() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-html".to_string(),
        title: "HTML 导出测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "测试报告".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总体结论".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("正文内容。")],
                indent: None,
                align: None,
            },
        ],
    };
    let html = render_document_html(&doc, &style, None);
    assert!(html.contains("@page"));
    assert!(html.contains("210mm 297mm"));
    assert!(html.contains("一、总体结论"));
    assert!(html.contains("正文内容。"));
}

#[test]
fn test_pdf_export_result_serde_camel_case() {
    let res = PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    };
    let json = serde_json::to_string(&res).unwrap();
    assert!(json.contains("\"fallbackPrint\":true"));
    assert!(!json.contains("outputPath"));
    assert!(!json.contains("engine"));
}

#[test]
fn test_od3b_pdf_export_resolves_od_assets_in_html_and_docx_engines() {
    use std::collections::BTreeMap;
    use std::io::Read;

    const TINY_PNG_B64: &str =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const TINY_BMP_B64: &str =
        "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAATCwAAEwsAAAAAAAAAAAAA////AA==";

    let tmp_dir = crate::test_support::TempTestDir::new("onedoc_pdf_od_assets");
    let dir = tmp_dir.path();
    let od_path = dir.join("report_with_imgs.od");
    let style = sample_gbt9704_style();

    let doc = DocDocument {
        id: "doc-pdf-od".to_string(),
        title: "PDF带图测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("PNG图".to_string()),
                caption: Some("图1 PNG".to_string()),
                width_mm: Some(60.0),
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: format!("data:image/bmp;base64,{TINY_BMP_B64}"),
                alt: Some("BMP图".to_string()),
                caption: Some("图2 BMP".to_string()),
                width_mm: Some(50.0),
                align: Some("left".to_string()),
            },
        ],
    };

    crate::od_format::write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("write .od failed");
    let loaded = crate::od_format::read_od_file(&od_path).expect("read .od failed");
    let od_path_str = od_path.to_string_lossy().to_string();

    // 1. HTML engine path (headless browser / print fallback): assets/* resolved to data URIs
    let loaded_assets = load_optional_od_assets(Some(&od_path_str))
        .expect("load_optional_od_assets failed")
        .expect("must load assets from existing .od");
    assert_eq!(loaded_assets.len(), 2);

    let html_with = render_document_html_with_assets(
        &loaded.document,
        &loaded.template_snapshot,
        None,
        Some(&loaded_assets),
    );
    assert!(html_with.contains(&format!("src=\"data:image/png;base64,{TINY_PNG_B64}\"")));
    assert!(html_with.contains(&format!("src=\"data:image/bmp;base64,{TINY_BMP_B64}\"")));

    let html_without = render_document_html(&loaded.document, &loaded.template_snapshot, None);
    assert!(html_without.contains("src=\"\" alt=\"PNG图\""));

    // 2. DOCX engine path (LibreOffice / Word COM): compiled source DOCX embeds both images
    let tmp_docx = dir.join("pdf_source.docx");
    compile_docx_to_file_with_assets(
        &loaded.document,
        &loaded.template_snapshot,
        &tmp_docx.to_string_lossy(),
        None,
        Some(&loaded_assets),
    )
    .expect("compile pdf source docx failed");
    let mut zip = zip::ZipArchive::new(fs::File::open(&tmp_docx).unwrap()).unwrap();
    assert!(zip.by_name("word/media/image1.png").is_ok());
    assert!(zip.by_name("word/media/image2.bmp").is_ok());
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert!(doc_xml.contains("<w:drawing>"));
    assert!(!doc_xml.contains("[图片占位"));

    // 3. Corrupt .od file passed to export_pdf fails cleanly during asset loading
    let corrupt_od = dir.join("corrupt.od");
    fs::write(&corrupt_od, b"not-a-zip").unwrap();
    let err = export_pdf(
        &loaded.document,
        &loaded.template_snapshot,
        dir.join("out.pdf").to_string_lossy().to_string(),
        None,
        None,
        Some(corrupt_od.to_string_lossy().to_string()),
    )
    .expect_err("corrupt od_path must return error");
    assert!(err.contains("无效的 .od 压缩包"), "got: {err}");
}

#[test]
fn test_g5_render_document_html_all_13_doc_blocks_golden_snapshot() {
    let mut style = sample_gbt9704_style();
    style.typography.h1.border_bottom = Some(true);
    style.typography.quote.background_color = Some("#FEF2F2".to_string());
    style.table.style = "three_line".to_string();
    style.table.border_color = "#111111".to_string();
    style.table.cell_padding_pt = 4.0;

    let png_uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let doc = DocDocument {
        id: "doc-g5-all13".to_string(),
        title: "全13块 & <HTML> 快照".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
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
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![
                    TextRun::plain("行1\n行2"),
                    TextRun {
                        text: "全样式".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
                        code: Some(true),
                        color: Some("#CC0000".to_string()),
                    },
                ],
                indent: Some(true),
                align: Some("left".to_string()),
            },
            DocBlock::Paragraph {
                id: "p-empty".to_string(),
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
                        text: "有序项二".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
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
                        text: "富文本指标".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    }],
                    vec![],
                ]),
                row_runs: Some(vec![vec![
                    vec![TextRun {
                        text: "富文本值".to_string(),
                        bold: None,
                        italic: Some(true),
                        underline: None,
                        code: None,
                        color: None,
                    }],
                    vec![],
                ]]),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: png_uri.to_string(),
                alt: Some("架构图".to_string()),
                caption: Some("图1 架构图".to_string()),
                width_mm: Some(80.0),
                align: Some("center".to_string()),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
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
    };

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

    let doc = DocDocument {
        id: "doc-g5-zebra".to_string(),
        title: "斑马纹与安全图".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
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
                row_runs: None,
            },
            DocBlock::Image {
                id: "img-unsafe".to_string(),
                src: "javascript:alert(1)".to_string(),
                alt: Some("拦截".to_string()),
                caption: None,
                width_mm: None,
                align: None,
            },
            DocBlock::Image {
                id: "img-http".to_string(),
                src: "https://example.com/ok.png".to_string(),
                alt: None,
                caption: None,
                width_mm: None,
                align: Some("left".to_string()),
            },
        ],
    };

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

    let doc = DocDocument {
        id: "doc-pdf-num".to_string(),
        title: "PDF 原生编号测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h0".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总则".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h2".to_string(),
                level: 2,
                text: "子项一".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h3".to_string(),
                level: 1,
                text: "免编号说明".to_string(),
                num_prefix: None,
                numbered: Some(false),
            },
        ],
    };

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

    let doc = DocDocument {
        id: "doc-html-bounds".to_string(),
        title: "HTML 边界校验".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "旧编号残余章节".to_string(),
                num_prefix: Some("九、".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h4".to_string(),
                level: 4,
                text: "未托管四级标题".to_string(),
                num_prefix: Some("（1）".to_string()),
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "p-empty".to_string(),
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
                align: Some("right;background:red".to_string()),
            },
            DocBlock::Image {
                id: "img-nan-width".to_string(),
                src: "assets/missing.png".to_string(),
                alt: None,
                caption: None,
                width_mm: Some(f64::NAN),
                align: Some("left".to_string()),
            },
            DocBlock::Toc {
                id: "toc-blank".to_string(),
                title: Some("   ".to_string()),
                max_level: Some(3),
            },
        ],
    };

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
