use super::super::numbering_parse::split_numbering_prefix;
use super::super::*;
use super::helpers::{
    tiny_png_bytes, write_synthetic_docx, write_synthetic_zip_file, TINY_PNG_B64,
};
use crate::docx_compiler::compile_docx_to_file;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;

#[test]
fn test_round_trip_style_extraction_and_ast_import() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-rt".to_string(),
        title: "年度工作总结报告".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-23".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "年度工作总结报告".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "工作成效".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("全年核心指标圆满完成。")],
                indent: None,
                align: None,
            },
            DocBlock::Table {
                id: "tb1".to_string(),
                caption: None,
                headers: vec!["指标".to_string(), "数值".to_string()],
                rows: vec![vec!["完成率".to_string(), "99.5%".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
                grid: None,
            },
        ],
    };

    let tmp_guard = TempTestDir::new("onedoc_inspector_test");
    let file_path = tmp_guard.path().join("roundtrip_test.docx");
    let path_str = file_path.to_string_lossy().to_string();

    compile_docx_to_file(&doc, &style, &path_str).expect("compile failed");

    let mut base = sample_gbt9704_style();
    base.page.margin_top_mm = 20.0;
    base.typography.body.font_zh = "宋体".to_string();
    base.typography.body.size_pt = 12.0;

    let extracted =
        extract_docx_style_profile(&path_str, base).expect("extract_docx_style_profile failed");
    assert!((extracted.profile.page.margin_top_mm - 37.0).abs() < 0.2);
    assert!((extracted.profile.page.margin_left_mm - 28.0).abs() < 0.2);
    assert_eq!(extracted.profile.typography.body.font_zh, "仿宋_GB2312");
    assert!((extracted.profile.typography.body.size_pt - 16.0).abs() < 0.1);
    assert_eq!(extracted.profile.typography.h1.font_zh, "黑体");
    assert!(extracted.profile.numbering.enabled);
    assert_eq!(extracted.profile.numbering.h1_pattern, "{zh1}、");
    assert_eq!(extracted.profile.table.style, "three_line");
    assert_eq!(extracted.profile.header_footer.page_number_format, "dash");
    assert_eq!(extracted.profile.header_footer.page_number_align, "right");

    let imported =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import failed");
    assert_eq!(imported.title, "年度工作总结报告");
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Title { id, .. } if id == "ttl1")));
    assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { id, level: 1, text, .. } if id == "s1" && text.contains("工作成效"))));
    assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Table { id, headers, rows, .. } if id == "t1" && headers == &vec!["指标", "数值"] && rows.len() == 1)));
}

#[test]
fn test_import_embedded_image_and_extract_text_new_variants() {
    let style = sample_gbt9704_style();
    let data_uri = format!("data:image/png;base64,{}", TINY_PNG_B64);
    let doc = DocDocument {
        id: "doc-img".to_string(),
        title: "含图文档".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-26".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "含图文档".to_string(),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("文档目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: Some("图表节".to_string()),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: data_uri,
                alt: Some("系统架构图".to_string()),
                caption: Some("图1 系统架构".to_string()),
                width_mm: Some(90.0),
                layout: None,
                align: Some("center".to_string()),
            },
        ],
    };

    let tmp_guard = TempTestDir::new("onedoc_inspector_img_test");
    let file_path = tmp_guard.path().join("img_roundtrip.docx");
    let path_str = file_path.to_string_lossy().to_string();
    compile_docx_to_file(&doc, &style, &path_str).expect("compile failed");

    let imported =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import failed");
    let img_block = imported.blocks.iter().find_map(|b| match b {
        DocBlock::Image {
            src,
            alt,
            caption,
            width_mm,
            ..
        } => Some((src, alt, caption, width_mm)),
        _ => None,
    });
    let (src, alt, caption, width_mm) = img_block.expect("imported doc should contain Image block");
    assert!(src.starts_with("data:image/png;base64,"));
    assert_eq!(alt.as_deref(), Some("系统架构图"));
    assert_eq!(caption.as_deref(), Some("图1 系统架构"));
    assert!((width_mm.unwrap_or(0.0) - 90.0).abs() < 0.2);

    let extracted_txt = extract_docx_text(&path_str).expect("extract_docx_text failed");
    assert!(extracted_txt.contains("图1 系统架构"));
}

#[test]
fn test_image_budget_isolation_emf_svg_placeholders_merged_table_and_unnumbered_flag() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_review_fixes_test");
    let path = tmp_guard.path().join("budget_emf_svg_merged.docx");

    // Test split_numbering_prefix structured extraction
    let (_, p1, t1) = split_numbering_prefix("一、总体要求").expect("split zh dunhao");
    assert_eq!(p1, "一、");
    assert_eq!(t1, "总体要求");
    let (_, p2, t2) = split_numbering_prefix("1.1 核心组件").expect("split multi2");
    assert_eq!(p2, "1.1 ");
    assert_eq!(t2, "核心组件");
    assert!(split_numbering_prefix("2024年工作总结").is_none());

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImgUnused" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/unused_huge.png"/>
  <Relationship Id="rImgHuge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/huge_ref.png"/>
  <Relationship Id="rImgOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ok.png"/>
  <Relationship Id="rImgEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram.emf"/>
  <Relationship Id="rImgSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/icon.svg"/>
</Relationships>"#;

    // Unnumbered headings -> numbering.enabled MUST be false!
    // Contains 4 referenced images (huge, ok PNG, EMF, SVG) + 1 merged-cell table
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="40"/></w:rPr><w:t>无编号产品方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="30"/></w:rPr><w:t>背景与目标</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="22"/></w:rPr><w:t>本方案重点验证大图预算隔离、EMF/SVG 安全占位与合并单元格列数归一化处理能力。</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="1" name="Huge" descr="超大图纸"/><a:blip r:embed="rImgHuge"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="2" name="Ok" descr="正常截图"/><a:blip r:embed="rImgOk"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="3" name="Visio" descr="流程图"/><a:blip r:embed="rImgEmf"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="4" name="Icon" descr="矢量图标"/><a:blip r:embed="rImgSvg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>阶段</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>负责人</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>备注</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>跨两列汇总</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>完成</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>二期</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>研发组</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let png_1x1 = tiny_png_bytes();
    // 25MB zero-padded fake PNG (exceeds 24MB single-image limit, compresses to ~25KB in zip)
    let mut huge_png = vec![0u8; 25 * 1024 * 1024];
    huge_png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut emf_bytes = vec![0u8; 48];
    emf_bytes[0..4].copy_from_slice(b"\x01\x00\x00\x00");
    emf_bytes[40..44].copy_from_slice(b" EMF");
    let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";

    write_synthetic_zip_file(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml.as_bytes()),
            ("word/document.xml", doc_xml.as_bytes()),
            ("word/media/unused_huge.png", &huge_png),
            ("word/media/huge_ref.png", &huge_png),
            ("word/media/ok.png", &png_1x1),
            ("word/media/diagram.emf", &emf_bytes),
            ("word/media/icon.svg", svg_bytes),
        ],
    );

    let path_str = path.to_str().unwrap();

    // 1. Style analysis succeeds, numbering.enabled == false (no numbering prefixes),
    //    and warnings surface EMF, SVG, oversized image, and merged table!
    let analysis =
        analyze_docx_styles(path_str, sample_gbt9704_style()).expect("analysis should succeed");
    assert!(!analysis.profile.numbering.enabled);
    assert!(analysis.warnings.iter().any(|w| w.contains("EMF/WMF")));
    assert!(analysis.warnings.iter().any(|w| w.contains("SVG")));
    assert!(analysis.warnings.iter().any(|w| w.contains("24MB")));
    assert!(analysis.warnings.iter().any(|w| w.contains("合并单元格")));

    // 2. AST import succeeds despite >50MB of images in zip; XML was parsed first!
    let imported = import_docx_to_ast_with_mapping(path_str, "modern-report", None)
        .expect("import should not fail on huge images");
    let imgs: Vec<(&str, &str, Option<&str>)> = imported
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Image { id, src, alt, .. } => {
                Some((id.as_str(), src.as_str(), alt.as_deref()))
            }
            _ => None,
        })
        .collect();
    assert_eq!(imgs.len(), 4);
    assert_eq!(imgs[0].0, "img1");
    assert_eq!(imgs[0].1, "");
    assert!(imgs[0].2.unwrap_or("").contains("图片过大未导入"));

    assert_eq!(imgs[1].0, "img2");
    assert!(imgs[1].1.starts_with("data:image/png;base64,"));

    assert_eq!(imgs[2].0, "img3");
    assert_eq!(imgs[2].1, "");
    assert!(imgs[2].2.unwrap_or("").contains("EMF/WMF"));

    assert_eq!(imgs[3].0, "img4");
    assert_eq!(imgs[3].1, "");
    assert!(imgs[3].2.unwrap_or("").contains("SVG"));

    // 3. The short final row omits the final column. The dense table retains all text.
    let tbl = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Table { headers, rows, .. } => Some((headers, rows)),
            _ => None,
        })
        .expect("should import table");
    assert_eq!(tbl.0, &vec!["阶段", "负责人", "备注"]);
    assert_eq!(tbl.1.len(), 2);
    assert_eq!(tbl.1[0], vec!["跨两列汇总", "", "完成"]);
    assert_eq!(tbl.1[1], vec!["二期", "研发组", ""]);
}

#[test]
fn test_import_delta_only_cleanup_align_color_and_numbered_headings() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_delta_cleanup_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ok.png"/>
</Relationships>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>摘要</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>1. 总体方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1.1 技术架构</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="both"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>普通黑字，</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="1E293B"/></w:rPr><w:t>近黑文字，</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="CC0000"/></w:rPr><w:t>重点红字</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="both"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>第二段同样是两端对齐，包含足够的文本长度以稳定聚类为正文角色。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="right"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>2026年11月29日</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:drawing><wp:inline><wp:docPr id="1" name="Img1"/><a:blip r:embed="rImg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="right"/></w:pPr>
      <w:r><w:drawing><wp:inline><wp:docPr id="2" name="Img2"/><a:blip r:embed="rImg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>参考文献</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="19"/><w:color w:val="000000"/></w:rPr><w:t>图1 独立题注</w:t></w:r>
    </w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let png_1x1 = tiny_png_bytes();
    let path = tmp_dir.join("delta_cleanup.docx");
    write_synthetic_zip_file(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml.as_bytes()),
            ("word/document.xml", doc_xml.as_bytes()),
            ("word/media/ok.png", &png_1x1),
        ],
    );

    let imported = import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None)
        .expect("import failed");

    // 1. Headings preserve raw num_prefix + numbered=Some(true) (TS handles template-side cleanup);
    // unnumbered titles without source numbering get numbered=Some(false); IDs use "s" prefix.
    assert!(imported.blocks.iter().any(|b| matches!(
        b,
        DocBlock::Heading { id, level: 1, text, num_prefix: None, numbered: Some(false), .. }
            if id == "s1" && text == "摘要"
    )));
    assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 1, text, num_prefix, numbered, .. }
                if id == "s2" && num_prefix.as_deref() == Some("1. ") && *numbered == Some(true) && text == "总体方案"
        )));
    assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 2, text, num_prefix, numbered, .. }
                if id == "s3" && num_prefix.as_deref() == Some("1.1 ") && *numbered == Some(true) && text == "技术架构"
        )));
    assert!(imported.blocks.iter().any(|b| matches!(
        b,
        DocBlock::Heading { id, level: 1, text, num_prefix: None, numbered: Some(false), .. }
            if id == "s4" && text == "参考文献"
    )));

    // 2. Body paragraph matching spec.align ("justify") has align = None; deviating right-align kept
    let body_p = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Paragraph { runs, align, .. }
                if runs.iter().any(|r| r.text.contains("重点红字")) =>
            {
                Some((runs, align))
            }
            _ => None,
        })
        .expect("should find body paragraph");
    assert_eq!(*body_p.1, None);
    // Black/near-black runs stripped to color = None (and coalesced); chromatic #CC0000 preserved!
    assert_eq!(body_p.0.len(), 3);
    assert_eq!(body_p.0[0].text, "普通黑字，近黑文字，");
    assert_eq!(body_p.0[0].color, None);
    assert_eq!(body_p.0[1].text, "重点红字");
    assert_eq!(body_p.0[1].color.as_deref(), Some("#CC0000"));
    assert_eq!(body_p.0[2].text, "。");
    assert_eq!(body_p.0[2].color, None);

    let date_p = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Paragraph { runs, align, .. }
                if runs.iter().any(|r| r.text.contains("2026年11月29日")) =>
            {
                Some(align)
            }
            _ => None,
        })
        .expect("should find right-aligned date paragraph");
    assert_eq!(date_p.as_deref(), Some("right"));

    // 3. Images: center -> None, right -> Some("right")
    let img_aligns: Vec<Option<&str>> = imported
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Image { align, .. } => Some(align.as_deref()),
            _ => None,
        })
        .collect();
    assert_eq!(img_aligns, vec![None, Some("right")]);

    // 4. Standalone caption with default center align -> align = None, black run color = None
    let cap_p = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Paragraph { runs, align, .. }
                if runs.iter().any(|r| r.text.contains("图1 独立题注")) =>
            {
                Some((runs, align))
            }
            _ => None,
        })
        .expect("should find standalone caption paragraph");
    assert_eq!(*cap_p.1, None);
    assert_eq!(cap_p.0[0].color, None);
}

#[test]
fn test_outline_level_1_tight_matching_prevents_body_misclassification() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_outline1_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    // StyleId "1" is "Normal" (or non-heading), styleId "h2_id" has w:name="heading 2",
    // and styleId "CustomChap" is a genuine custom heading style with outlineLvl=0.
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="1">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="2">
    <w:name w:val="非标题正文样式"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="3">
    <w:name w:val="heading 2"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CustomChap">
    <w:name w:val="ChapterHeader"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="CustomChap"/></w:pPr><w:r><w:t>第一章 总则</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>（一）分项规范</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>使用本地化styleId为1的普通正文段落不应被误判为一级标题。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>误带大纲级别1级的普通正文段落同样不应被误判为一级标题。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>含标题二字的非标题样式名段落也不应被误判。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let path = tmp_dir.join("outline1_guard.docx");
    write_synthetic_docx(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", doc_xml),
        ],
    );

    let imported = import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None)
        .expect("import failed");
    let h1_count = imported
        .blocks
        .iter()
        .filter(|b| matches!(b, DocBlock::Heading { level: 1, .. }))
        .count();
    let h2_count = imported
        .blocks
        .iter()
        .filter(|b| matches!(b, DocBlock::Heading { level: 2, .. }))
        .count();
    let para_count = imported
        .blocks
        .iter()
        .filter(|b| matches!(b, DocBlock::Paragraph { .. }))
        .count();
    assert_eq!(
        h1_count, 1,
        "only CustomChap should be H1, got {:?}",
        imported.blocks
    );
    assert_eq!(
        h2_count, 1,
        "styleId='3' with w:name='heading 2' should be H2, got {:?}",
        imported.blocks
    );
    assert_eq!(
        para_count, 3,
        "non-heading body paragraphs must remain Paragraph"
    );

    // Also test direct pStyle="1" with NO styles.xml at all (empty style_name)
    let no_styles_doc = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>缺少样式表时pStyle为1的普通正文。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let no_styles_path = tmp_dir.join("no_styles_pstyle1.docx");
    write_synthetic_docx(&no_styles_path, &[("word/document.xml", no_styles_doc)]);
    let imported_no_styles =
        import_docx_to_ast_with_mapping(no_styles_path.to_str().unwrap(), "modern-report", None)
            .expect("import no styles failed");
    assert!(
        !imported_no_styles
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Heading { .. })),
        "pStyle='1' without styles.xml must not misclassify body text as Heading"
    );
}

#[test]
fn heading_runs_are_clipped_around_the_prefix_and_whitespace_on_import() {
    let tmp = TempTestDir::new("onedoc_heading_runs");
    let path = tmp.path().join("title.docx");
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/></w:pPr>
<w:r><w:t xml:space="preserve">  一、标题</w:t></w:r>
<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> 18 pt  </w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/></w:pPr>
<w:r><w:t>Plain</w:t></w:r><w:r><w:rPr><w:color w:val="CE1126"/></w:rPr><w:t>Accent</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/></w:pPr>
<w:r><w:rPr><w:i/></w:rPr><w:t>Italic</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>"#;
    write_synthetic_docx(&path, &[("word/document.xml", xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let DocBlock::Heading {
        text,
        runs: Some(runs),
        num_prefix,
        ..
    } = &doc.blocks[0]
    else {
        panic!("expected mixed heading")
    };
    assert_eq!(text, "标题 18 pt");
    assert_eq!(num_prefix.as_deref(), Some("一、"));
    crate::models::validate_heading_runs(text, runs).unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].italic, None);
    assert_eq!(runs[1].italic, Some(true));
    let DocBlock::Heading {
        runs: Some(color), ..
    } = &doc.blocks[1]
    else {
        panic!("missing color")
    };
    assert_eq!(color[0].color, None);
    assert_eq!(color[1].color.as_deref(), Some("#CE1126"));
    let DocBlock::Heading {
        runs: Some(italic), ..
    } = &doc.blocks[2]
    else {
        panic!("missing italic")
    };
    assert_eq!(italic.len(), 1);
    assert_eq!(italic[0].italic, Some(true));
}

#[test]
fn superscript_ignores_previous_properties_in_tracked_formatting() {
    let tmp = TempTestDir::new("current_superscript");
    let path = tmp.path().join("current.docx");
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:rPr><w:vertAlign w:val="baseline"/><w:rPrChange w:id="1">
    <w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:rPrChange></w:rPr><w:t>Standard text m</w:t></w:r>
    <w:r><w:rPr><w:vertAlign w:val="superscript"/><w:rPrChange w:id="2">
    <w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:rPrChange></w:rPr><w:t>2</w:t></w:r>
    <w:r><w:t>rest</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#;
    write_synthetic_docx(&path, &[("word/document.xml", xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let DocBlock::Paragraph { runs, .. } = &doc.blocks[0] else {
        panic!("expected paragraph")
    };
    assert_eq!(
        runs.iter()
            .map(|r| (r.text.as_str(), r.superscript))
            .collect::<Vec<_>>(),
        [("Standard text m", None), ("2", Some(true)), ("rest", None)]
    );
}

#[test]
fn run_typography_import_preserves_local_whitespace_properties_without_leaking() {
    let tmp = TempTestDir::new("inline-font");
    let path = tmp.path().join("fonts.docx");
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t>Text before spaces</w:t></w:r>
    <w:r><w:rPr><w:rFonts w:ascii="A &amp; B" w:hAnsi="Other" w:eastAsia="Serif" w:hint="eastAsia"/>
    <w:snapToGrid w:val="0"/><w:spacing w:val="-4"/><w:sz w:val="21"/>
    <w:highlight w:val="none"/>
    <w:rPrChange w:id="4"><w:rPr><w:sz w:val="24"/><w:highlight w:val="yellow"/></w:rPr></w:rPrChange>
    </w:rPr><w:t xml:space="preserve">   </w:t></w:r><w:r><w:t>end</w:t></w:r></w:p>
    <w:sectPr/></w:body></w:document>"#;
    write_synthetic_docx(&path, &[("word/document.xml", xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let DocBlock::Paragraph { runs, .. } = &doc.blocks[0] else {
        panic!("paragraph")
    };
    assert_eq!(runs.len(), 3);
    assert_eq!(runs[1].text, "   ");
    assert!(runs[0].typography.is_none() && runs[2].typography.is_none());
    assert_eq!(
        serde_json::to_value(&runs[1].typography).unwrap(),
        serde_json::json!({
            "ascii":"A & B","hAnsi":"Other","eastAsia":"Serif","hint":"eastAsia",
            "sizeHalfPt":21,"spacingTwips":-4,"snapToGrid":false,"highlight":"none"
        })
    );
}
