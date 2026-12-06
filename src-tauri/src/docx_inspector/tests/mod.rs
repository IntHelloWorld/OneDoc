use super::numbering_parse::{
    detect_numbering_prefix, split_numbering_prefix, NumberingPrefixKind,
};
use super::*;
use crate::common::zip_guard::resolve_ooxml_target;
use crate::docx_compiler::compile_docx_to_file;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::ooxml::color::is_chromatic_color;
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn write_synthetic_docx(path: &Path, entries: &[(&str, &str)]) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    let file = File::create(path).expect("create synthetic docx");
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, content) in entries {
        zip.start_file(*name, opts).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn test_round_trip_style_extraction_and_ast_import() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-rt".to_string(),
        title: "年度工作总结报告".to_string(),
        style_profile_id: style.id.clone(),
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
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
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
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let data_uri = format!("data:image/png;base64,{}", png_b64);
    let doc = DocDocument {
        id: "doc-img".to_string(),
        title: "含图文档".to_string(),
        style_profile_id: style.id.clone(),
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
fn test_wps_direct_format_inference_theme_and_numbering_contract() {
    // Simulate a real-world Chinese WPS .docx:
    // - All paragraphs use Normal style (no Heading1~4 used at all!)
    // - Body relies on theme1.xml (+minorEastAsia -> 仿宋_GB2312, +minorHAnsi -> Times New Roman)
    // - Title / H1 / H2 use direct run/paragraph formatting (方正小标宋简体 22pt center, 黑体 16pt "一、", 楷体_GB2312 16pt "（一）")
    // - Body contains false-positive trap strings ("2024年工作总结", "一带一路建设", "第一阶段任务")
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>"#;

    let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="WPS-Gov">
  <a:themeElements>
    <a:fontScheme name="Gov">
      <a:majorFont>
        <a:latin typeface="Arial"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="黑体"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Times New Roman"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="仿宋_GB2312"/>
      </a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/>
        <w:sz w:val="32"/>
        <w:color w:val="000000"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr>
      <w:spacing w:line="560" w:lineRule="exact"/>
      <w:ind w:firstLineChars="200"/>
      <w:jc w:val="both"/>
    </w:pPr>
  </w:style>
</w:styles>"#;

    let document_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="center"/><w:ind w:firstLineChars="0"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="方正小标宋简体"/><w:sz w:val="44"/></w:rPr><w:t>关于深化数字化办公改革的实施方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsiaTheme="majorEastAsia"/><w:sz w:val="32"/></w:rPr><w:t>一、总体要求</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（一）指导思想</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>2024年工作总结表明，全系统围绕一带一路建设与高质量发展大局，持续推进数字化转型，取得了显著成效，为全面深化改革奠定了坚实基础。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（二）基本原则</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>第一阶段目标聚焦基础底座建设，统筹标准规范与安全合规，推动业务流与数据流深度融合，提升跨部门协同效率与服务水平。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr><w:t>二、重点任务</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（一）完善模板治理体系</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>建立统一的模板契约库，消除各单位长期依赖手工调格式引发的版式漂移问题，实现从起草到发布全链路规范可控。</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="2098" w:bottom="1984" w:left="1587" w:right="1474"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let tmp_guard = TempTestDir::new("onedoc_inspector_wps_test");
    let file_path = tmp_guard.path().join("wps_direct_format.docx");
    write_synthetic_docx(
        &file_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/theme/theme1.xml", theme_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", document_xml),
        ],
    );
    let path_str = file_path.to_string_lossy().to_string();

    // Start from a deliberately different base profile
    let mut base = sample_gbt9704_style();
    base.numbering.enabled = true;
    base.numbering.h1_pattern = "{n1}. ".to_string();
    base.numbering.h2_pattern = "{n1}.{n2} ".to_string();
    base.typography.body.font_zh = "微软雅黑".to_string();
    base.typography.body.size_pt = 10.5;
    base.typography.h1.font_zh = "微软雅黑".to_string();
    base.typography.h2.font_zh = "微软雅黑".to_string();

    let analysis = analyze_docx_styles(&path_str, base).expect("analyze_docx_styles failed");

    // Verify theme font resolution & statistical role inference
    assert_eq!(analysis.profile.typography.title.font_zh, "方正小标宋简体");
    assert!((analysis.profile.typography.title.size_pt - 22.0).abs() < 0.1);
    assert_eq!(analysis.profile.typography.title.align, "center");

    assert_eq!(analysis.profile.typography.h1.font_zh, "黑体");
    assert!((analysis.profile.typography.h1.size_pt - 16.0).abs() < 0.1);

    assert_eq!(analysis.profile.typography.h2.font_zh, "楷体_GB2312");
    assert!((analysis.profile.typography.h2.size_pt - 16.0).abs() < 0.1);

    // Body resolved from theme1.xml minorFont Hans -> 仿宋_GB2312 & latin -> Times New Roman
    assert_eq!(analysis.profile.typography.body.font_zh, "仿宋_GB2312");
    assert_eq!(analysis.profile.typography.body.font_en, "Times New Roman");
    assert!((analysis.profile.typography.body.size_pt - 16.0).abs() < 0.1);
    assert_eq!(analysis.profile.typography.body.line_spacing_rule, "exact");
    assert!((analysis.profile.typography.body.line_spacing_value - 28.0).abs() < 0.2);

    // Numbering patterns inferred; per #18 semantics enabled=true when consistent h1/h2 patterns exist,
    // and undetected h3/h4 levels are cleared to "" (unmanaged).
    assert!(analysis.profile.numbering.enabled);
    assert_eq!(analysis.profile.numbering.h1_pattern, "{zh1}、");
    assert_eq!(analysis.profile.numbering.h2_pattern, "（{zh2}）");
    assert_eq!(analysis.profile.numbering.h3_pattern, "");
    assert_eq!(analysis.profile.numbering.h4_pattern, "");

    // Clusters & warnings populated and serializable as camelCase JSON
    let h1_cluster = analysis
        .clusters
        .iter()
        .find(|c| c.suggested_role == "h1")
        .expect("should have h1 cluster");
    assert_eq!(h1_cluster.paragraph_count, 2);
    assert_eq!(
        h1_cluster.detected_numbering_pattern.as_deref(),
        Some("{zh1}、")
    );
    let h2_cluster = analysis
        .clusters
        .iter()
        .find(|c| c.suggested_role == "h2")
        .expect("should have h2 cluster");
    assert_eq!(h2_cluster.paragraph_count, 3);
    assert_eq!(
        h2_cluster.detected_numbering_pattern.as_deref(),
        Some("（{zh2}）")
    );
    assert!(!analysis.warnings.is_empty());

    let json_str = serde_json::to_string(&analysis).expect("serialize DocxStyleAnalysis");
    assert!(json_str.contains("\"clusterId\""));
    assert!(json_str.contains("\"suggestedRole\""));
    assert!(json_str.contains("\"paragraphCount\""));
    assert!(json_str.contains("\"sampleTexts\""));
    assert!(json_str.contains("\"detectedNumberingPattern\""));

    // Test apply_role_mapping_to_profile (swap h1 and h2 explicitly -> still numbered => enabled=true)
    let mut swap_map = HashMap::new();
    swap_map.insert(h1_cluster.cluster_id.clone(), "h2".to_string());
    swap_map.insert(h2_cluster.cluster_id.clone(), "h1".to_string());
    let remapped_profile = apply_role_mapping_to_profile(&analysis, &swap_map);
    assert!(remapped_profile.numbering.enabled);
    assert_eq!(remapped_profile.typography.h1.font_zh, "楷体_GB2312");
    assert_eq!(remapped_profile.typography.h2.font_zh, "黑体");
    assert_eq!(remapped_profile.numbering.h1_pattern, "（{zh1}）");
    assert_eq!(remapped_profile.numbering.h2_pattern, "{zh2}、");

    // Remapping numbered clusters away from h1/h2 disables numbering management
    let mut unnumbered_map = HashMap::new();
    unnumbered_map.insert(h1_cluster.cluster_id.clone(), "ignore".to_string());
    unnumbered_map.insert(h2_cluster.cluster_id.clone(), "ignore".to_string());
    let disabled_profile = apply_role_mapping_to_profile(&analysis, &unnumbered_map);
    assert!(!disabled_profile.numbering.enabled);

    // Verify import_docx_to_ast_with_mapping imports direct-formatted headings as DocBlock::Heading!
    let imported =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import failed");
    assert_eq!(imported.title, "关于深化数字化办公改革的实施方案");
    let h1s: Vec<(Option<&str>, Option<bool>, &str)> = imported
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Heading {
                level: 1,
                text,
                num_prefix,
                numbered,
                ..
            } => Some((num_prefix.as_deref(), *numbered, text.as_str())),
            _ => None,
        })
        .collect();
    let h2s: Vec<(Option<&str>, Option<bool>, &str)> = imported
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Heading {
                level: 2,
                text,
                num_prefix,
                numbered,
                ..
            } => Some((num_prefix.as_deref(), *numbered, text.as_str())),
            _ => None,
        })
        .collect();
    let paras: Vec<String> = imported
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Paragraph { runs, .. } => {
                Some(runs.iter().map(|r| r.text.as_str()).collect::<String>())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        h1s,
        vec![
            (Some("一、"), Some(true), "总体要求"),
            (Some("二、"), Some(true), "重点任务"),
        ]
    );
    assert_eq!(
        h2s,
        vec![
            (Some("（一）"), Some(true), "指导思想"),
            (Some("（二）"), Some(true), "基本原则"),
            (Some("（一）"), Some(true), "完善模板治理体系"),
        ]
    );
    assert_eq!(paras.len(), 3);
    assert!(paras[0].contains("2024年工作总结"));

    // Verify import_docx_to_ast_with_mapping respects explicit user role overrides!
    let mut override_map = HashMap::new();
    override_map.insert(h2_cluster.cluster_id.clone(), "h3".to_string());
    let imported_override =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&override_map))
            .expect("import with mapping failed");
    let h3_count = imported_override
        .blocks
        .iter()
        .filter(|b| matches!(b, DocBlock::Heading { level: 3, .. }))
        .count();
    assert_eq!(h3_count, 3);
}

#[test]
fn test_headers_footers_and_table_styles_three_line_and_zebra() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_hf_tbl_test");
    let tmp_dir = tmp_guard.path();

    // Fixture A: Header with bottom border, odd/even & titlePg, dash page number footer, three-line table
    let rels_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>"#;

    let settings_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:evenAndOddHeaders/>
</w:settings>"#;

    let hdr_default_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="334155"/></w:pBdr>
      <w:jc w:val="right"/>
    </w:pPr>
    <w:r><w:t>学术研究规范模板</w:t></w:r>
  </w:p>
</w:hdr>"#;

    let hdr_even_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>偶数页眉文本</w:t></w:r></w:p>
</w:hdr>"#;

    let ftr_dash_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:t xml:space="preserve">— </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:t xml:space="preserve"> —</w:t></w:r>
  </w:p>
</w:ftr>"#;

    let doc_three_line = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr><w:t>正文测试段落内容如下表所示。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="12" w:space="0" w:color="111111"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="12" w:space="0" w:color="111111"/>
          <w:right w:val="none"/>
          <w:insideH w:val="none"/>
          <w:insideV w:val="none"/>
        </w:tblBorders>
        <w:tblCellMar>
          <w:top w:w="80" w:type="dxa"/>
          <w:bottom w:w="80" w:type="dxa"/>
          <w:left w:w="120" w:type="dxa"/>
          <w:right w:w="120" w:type="dxa"/>
        </w:tblCellMar>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/><w:color w:val="111111"/></w:rPr><w:t>模型</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/><w:color w:val="111111"/></w:rPr><w:t>准确率</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>Baseline</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>91.2%</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>Ours</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>96.8%</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId1"/>
      <w:headerReference w:type="even" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1417" w:bottom="1417" w:left="1701" w:right="1417"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let path_a = tmp_dir.join("three_line_hf.docx");
    write_synthetic_docx(
        &path_a,
        &[
            ("word/_rels/document.xml.rels", rels_a),
            ("word/settings.xml", settings_a),
            ("word/header1.xml", hdr_default_a),
            ("word/header2.xml", hdr_even_a),
            ("word/footer1.xml", ftr_dash_a),
            ("word/document.xml", doc_three_line),
        ],
    );

    let res_a = analyze_docx_styles(path_a.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze three_line failed");
    assert!(res_a.profile.header_footer.show_header);
    assert_eq!(res_a.profile.header_footer.header_text, "学术研究规范模板");
    assert!(res_a.profile.header_footer.header_border_bottom);
    assert!(res_a.profile.header_footer.show_footer);
    assert_eq!(res_a.profile.header_footer.footer_text, "");
    assert!(res_a.profile.header_footer.show_page_number);
    assert_eq!(res_a.profile.header_footer.page_number_format, "dash");
    assert_eq!(res_a.profile.header_footer.page_number_align, "center");
    assert_eq!(res_a.profile.header_footer.different_first_page, Some(true));
    assert_eq!(res_a.profile.header_footer.different_odd_even, Some(true));
    assert_eq!(
        res_a.profile.header_footer.even_header_text.as_deref(),
        Some("偶数页眉文本")
    );

    assert_eq!(res_a.profile.table.style, "three_line");
    assert_eq!(res_a.profile.table.border_color, "#111111");
    assert_eq!(res_a.profile.table.header_bg, "transparent");
    assert!(res_a.profile.table.repeat_header);
    assert!((res_a.profile.table.cell_padding_pt - 4.0).abs() < 0.1);
    assert_eq!(res_a.profile.typography.table_header.font_zh, "黑体");
    assert!(res_a.profile.typography.table_header.bold);
    assert_eq!(res_a.profile.typography.table_cell.font_zh, "宋体");

    // Fixture B: of_total right-aligned footer + zebra table with colored header & alternating rows
    let rels_b = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

    let ftr_total_b = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:t xml:space="preserve">内部技术资料    </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:t xml:space="preserve"> / </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>5</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>"#;

    let doc_zebra = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>商务报告数据明细表。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:right w:val="none"/>
          <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:insideV w:val="none"/>
        </w:tblBorders>
        <w:tblCellMar>
          <w:top w:w="90" w:type="dxa"/>
          <w:bottom w:w="90" w:type="dxa"/>
        </w:tblCellMar>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="20"/><w:color w:val="FFFFFF"/></w:rPr><w:t>模块</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="20"/><w:color w:val="FFFFFF"/></w:rPr><w:t>状态</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>核心引擎</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>已完成</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>前端集成</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>进行中</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId1"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let path_b = tmp_dir.join("zebra_tbl.docx");
    write_synthetic_docx(
        &path_b,
        &[
            ("word/_rels/document.xml.rels", rels_b),
            ("word/footer1.xml", ftr_total_b),
            ("word/document.xml", doc_zebra),
        ],
    );

    let res_b = analyze_docx_styles(path_b.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze zebra failed");
    assert!(res_b.profile.header_footer.show_footer);
    assert_eq!(res_b.profile.header_footer.footer_text, "内部技术资料");
    assert!(res_b.profile.header_footer.show_page_number);
    assert_eq!(res_b.profile.header_footer.page_number_format, "of_total");
    assert_eq!(res_b.profile.header_footer.page_number_align, "right");

    assert_eq!(res_b.profile.table.style, "zebra");
    assert_eq!(res_b.profile.table.border_color, "#CBD5E1");
    assert_eq!(res_b.profile.table.header_bg, "#1E3A8A");
    assert_eq!(res_b.profile.table.header_text_color, "#FFFFFF");
    assert_eq!(res_b.profile.table.zebra_bg, "#F8FAFC");
    assert!(res_b.profile.table.repeat_header);
    assert!((res_b.profile.table.cell_padding_pt - 4.5).abs() < 0.1);
    assert_eq!(res_b.profile.typography.table_header.font_zh, "微软雅黑");
    assert_eq!(res_b.profile.typography.table_cell.font_zh, "微软雅黑");
}

#[test]
fn test_numbering_prefix_false_positive_guards_and_path_safety() {
    // Must NOT false-positive on year / idioms / decimal amounts
    assert_eq!(detect_numbering_prefix("2024年工作总结"), None);
    assert_eq!(detect_numbering_prefix("一带一路建设规划"), None);
    assert_eq!(detect_numbering_prefix("第一阶段工作任务"), None);
    assert_eq!(detect_numbering_prefix("3.5亿元专项资金"), None);
    assert_eq!(detect_numbering_prefix("1.5倍行距设置说明"), None);

    // Must accurately recognize real heading prefixes
    assert_eq!(
        detect_numbering_prefix("第一章 总则"),
        Some(NumberingPrefixKind::ChapterZh('章'))
    );
    assert_eq!(
        detect_numbering_prefix("一、总体要求"),
        Some(NumberingPrefixKind::ZhDunhao)
    );
    assert_eq!(
        detect_numbering_prefix("（一）指导思想"),
        Some(NumberingPrefixKind::ZhParenFull)
    );
    assert_eq!(
        detect_numbering_prefix("1. 总体目标"),
        Some(NumberingPrefixKind::ArabicDot {
            sep: '.',
            space: true
        })
    );
    assert_eq!(
        detect_numbering_prefix("1.1 项目背景"),
        Some(NumberingPrefixKind::MultiLevel2)
    );
    assert_eq!(
        detect_numbering_prefix("1.1.1 核心指标"),
        Some(NumberingPrefixKind::MultiLevel3)
    );

    // Path traversal / external scheme guards for OOXML targets
    assert_eq!(
        resolve_ooxml_target("word", "header1.xml").as_deref(),
        Some("word/header1.xml")
    );
    assert_eq!(
        resolve_ooxml_target("word", "/word/theme/theme1.xml").as_deref(),
        Some("word/theme/theme1.xml")
    );
    assert_eq!(resolve_ooxml_target("word", "../../etc/passwd"), None);
    assert_eq!(
        resolve_ooxml_target("word", "https://evil.example/a.xml"),
        None
    );
    assert_eq!(resolve_ooxml_target("word", "C:\\Windows\\win.ini"), None);
}

#[test]
fn test_multilevel_numeric_same_font_split_quote_grid_and_resilience() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_edge_test");
    let tmp_dir = tmp_guard.path();

    // Circular basedOn in styles.xml, missing theme1.xml, fldSimple PAGE,
    // same visual font (14pt bold) for H1 & H2 split by numbering prefix, Quote, Grid table, <w:del> ignored
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:basedOn w:val="LoopA"/>
    <w:rPr>
      <w:rFonts w:eastAsiaTheme="minorEastAsia"/>
      <w:sz w:val="21"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LoopA">
    <w:name w:val="LoopA"/>
    <w:basedOn w:val="Normal"/>
  </w:style>
</w:styles>"#;

    let ftr_simple = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>
  </w:p>
</w:ftr>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="44"/></w:rPr><w:t>系统架构设计说明书</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="24"/><w:color w:val="64748B"/></w:rPr><w:t>技术评审版 V1.0</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1. 总体架构</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1.1 核心组件</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>系统采用分层解耦设计，</w:t></w:r>
      <w:del><w:r><w:t>已删除的旧描述</w:t></w:r></w:del>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>支持本地零依赖编译与高保真排版预览。</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="24"/></w:rPr><w:t>1.1.1 安全边界</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr>
        <w:pBdr><w:left w:val="single" w:sz="24" w:color="1D4ED8"/></w:pBdr>
        <w:shd w:val="clear" w:fill="EFF6FF"/>
      </w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:sz w:val="20"/></w:rPr><w:t>注意：所有外部输入压缩包必须校验路径穿越与解压大小上限。</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:left w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:bottom w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:right w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:insideH w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:insideV w:val="single" w:sz="4" w:color="94A3B8"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>项</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>值</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>上限</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>64MB</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId2"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let path = tmp_dir.join("edge_cases.docx");
    write_synthetic_docx(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/footer1.xml", ftr_simple),
            ("word/document.xml", doc_xml),
        ],
    );

    let analysis = analyze_docx_styles(path.to_str().unwrap(), sample_gbt9704_style())
        .expect("edge analysis failed");
    assert!(analysis.profile.numbering.enabled);
    assert_eq!(analysis.profile.numbering.h1_pattern, "{n1}. ");
    assert_eq!(analysis.profile.numbering.h2_pattern, "{n1}.{n2} ");
    assert_eq!(analysis.profile.numbering.h3_pattern, "{n1}.{n2}.{n3} ");
    assert_eq!(analysis.profile.numbering.h4_pattern, "");
    assert_eq!(analysis.profile.header_footer.page_number_format, "plain");
    assert_eq!(analysis.profile.header_footer.page_number_align, "center");
    assert_eq!(analysis.profile.table.style, "grid");
    assert_eq!(analysis.profile.table.border_color, "#94A3B8");
    assert!(analysis.warnings.iter().any(|w| w.contains("theme1.xml")));

    let imported = import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None)
        .expect("edge import failed");
    let imported2 = import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None)
        .expect("second import failed");
    // Verify deterministic short IDs across repeated imports
    let ids1: Vec<&str> = imported
        .blocks
        .iter()
        .map(|b| match b {
            DocBlock::Title { id, .. }
            | DocBlock::Subtitle { id, .. }
            | DocBlock::Heading { id, .. }
            | DocBlock::Paragraph { id, .. }
            | DocBlock::Quote { id, .. }
            | DocBlock::Table { id, .. }
            | DocBlock::Image { id, .. }
            | DocBlock::List { id, .. }
            | DocBlock::CodeBlock { id, .. }
            | DocBlock::Divider { id, .. }
            | DocBlock::PageBreak { id, .. }
            | DocBlock::Toc { id, .. }
            | DocBlock::SectionBreak { id, .. } => id.as_str(),
        })
        .collect();
    let ids2: Vec<&str> = imported2
        .blocks
        .iter()
        .map(|b| match b {
            DocBlock::Title { id, .. }
            | DocBlock::Subtitle { id, .. }
            | DocBlock::Heading { id, .. }
            | DocBlock::Paragraph { id, .. }
            | DocBlock::Quote { id, .. }
            | DocBlock::Table { id, .. }
            | DocBlock::Image { id, .. }
            | DocBlock::List { id, .. }
            | DocBlock::CodeBlock { id, .. }
            | DocBlock::Divider { id, .. }
            | DocBlock::PageBreak { id, .. }
            | DocBlock::Toc { id, .. }
            | DocBlock::SectionBreak { id, .. } => id.as_str(),
        })
        .collect();
    assert_eq!(ids1, ids2);
    assert_eq!(
        ids1,
        vec!["ttl1", "sub1", "s1", "s2", "p1", "s3", "q1", "t1"]
    );
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Title { text, .. } if text == "系统架构设计说明书")));
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Subtitle { text, .. } if text == "技术评审版 V1.0")));
    assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 1, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1. ") && *numbered == Some(true) && text == "总体架构")));
    assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 2, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1.1 ") && *numbered == Some(true) && text == "核心组件")));
    assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 3, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1.1.1 ") && *numbered == Some(true) && text == "安全边界")));
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Quote { text, .. } if text.contains("路径穿越"))));

    // Deleted tracked-change text must NOT appear in imported AST or extracted text
    let extracted = extract_docx_text(path.to_str().unwrap()).expect("extract text failed");
    assert!(!extracted.contains("已删除的旧描述"));
    assert!(extracted.contains("支持本地零依赖编译"));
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

    let png_1x1 = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            .unwrap();
    // 25MB zero-padded fake PNG (exceeds 24MB single-image limit, compresses to ~25KB in zip)
    let mut huge_png = vec![0u8; 25 * 1024 * 1024];
    huge_png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut emf_bytes = vec![0u8; 48];
    emf_bytes[0..4].copy_from_slice(b"\x01\x00\x00\x00");
    emf_bytes[40..44].copy_from_slice(b" EMF");
    let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";

    {
        let file = File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("word/_rels/document.xml.rels", opts)
            .unwrap();
        zip.write_all(rels_xml.as_bytes()).unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(doc_xml.as_bytes()).unwrap();
        zip.start_file("word/media/unused_huge.png", opts).unwrap();
        zip.write_all(&huge_png).unwrap();
        zip.start_file("word/media/huge_ref.png", opts).unwrap();
        zip.write_all(&huge_png).unwrap();
        zip.start_file("word/media/ok.png", opts).unwrap();
        zip.write_all(&png_1x1).unwrap();
        zip.start_file("word/media/diagram.emf", opts).unwrap();
        zip.write_all(&emf_bytes).unwrap();
        zip.start_file("word/media/icon.svg", opts).unwrap();
        zip.write_all(svg_bytes).unwrap();
        zip.finish().unwrap();
    }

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

    // 3. Merged table normalized to 3 columns (gridSpan=2 expanded, short vMerge row padded)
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
fn test_auto_color_overrides_parent_blue_and_theme_shade_precedence() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_auto_theme_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>"#;

    let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="000000"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:accent1><a:srgbClr val="C0504D"/></a:accent1>
      <a:accent2><a:srgbClr val="2F5496"/></a:accent2>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="黑体"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="宋体"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>"#;

    // Heading1 uses themeColor="accent1" + themeShade="BF" (stale w:val="000000" must NOT win)
    // Heading2 is basedOn HeadingBlue (#2F5496) and overrides with w:val="auto" -> must become #000000!
    // Heading3 is blue (#2F5496) on style, overridden at run level with w:val="auto" -> must become #000000!
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="auto"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/><w:color w:val="000000" w:themeColor="accent1" w:themeShade="BF"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ParentBlue">
    <w:name w:val="ParentBlue"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="28"/><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="ParentBlue"/>
    <w:rPr><w:color w:val="auto"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="24"/><w:color w:val="2F5496"/></w:rPr>
  </w:style>
</w:styles>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、主题深红标题</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>（一）样式auto覆盖父级蓝</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>1. run级别auto覆盖父级蓝</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>正文内容段，用于验证常规背景下 auto 结算为纯黑色。</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:color="1D4ED8"/></w:pBdr><w:shd w:val="clear" w:fill="1E3A8A"/></w:pPr>
      <w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>深色底纹引文里的自动颜色应当变为白色</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:b/><w:color w:val="auto"/></w:rPr><w:t>深蓝表头</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>浅底单元格</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let path = tmp_dir.join("auto_theme.docx");
    write_synthetic_docx(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/theme/theme1.xml", theme_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", doc_xml),
        ],
    );

    let analysis = analyze_docx_styles(path.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze failed");
    // accent1 (#C0504D) + themeShade="BF" (191/255) -> ~#943634 (must NOT fall back to w:val="000000")
    assert!(
        is_chromatic_color(&analysis.profile.typography.h1.color),
        "H1 should resolve themeColor+themeShade, got {}",
        analysis.profile.typography.h1.color
    );
    assert_ne!(analysis.profile.typography.h1.color, "#000000");
    assert_eq!(analysis.profile.typography.h2.color, "#000000");
    assert_eq!(analysis.profile.typography.h3.color, "#000000");
    assert_eq!(analysis.profile.typography.body.color, "#000000");
    assert_eq!(analysis.profile.typography.quote.color, "#FFFFFF");
    assert_eq!(analysis.profile.typography.table_header.color, "#FFFFFF");
    assert_eq!(analysis.profile.typography.table_cell.color, "#000000");
}

#[test]
fn test_unobserved_headings_never_turn_blue_and_sync_primary_color() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_unobserved_headings_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    // Unused Word built-in Heading1..4 in styles.xml are all blue (#2F5496 / #1F3763)
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:rPr><w:color w:val="1F3763"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
</w:styles>"#;

    // Document body only uses Normal + direct formatting for H1 (#000000) and H2 (#111111); H3 & H4 are absent!
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>一、总体目标</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:b/><w:sz w:val="28"/><w:color w:val="111111"/></w:rPr><w:t>（一）实施路径</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>这是一段纯黑正文内容，用于验证未出现的三四级标题不会回落成蓝色。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let path = tmp_dir.join("h1_h2_only.docx");
    write_synthetic_docx(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", doc_xml),
        ],
    );

    // Give base_profile preset blues (like modern-report)
    let mut base = sample_gbt9704_style();
    base.colors.primary = "#1D4ED8".to_string();
    base.typography.h1.color = "#1E3A8A".to_string();
    base.typography.h2.color = "#1E293B".to_string();
    base.typography.h3.color = "#2563EB".to_string();
    base.typography.h4.color = "#3B82F6".to_string();

    let analysis =
        analyze_docx_styles(path.to_str().unwrap(), base.clone()).expect("analyze failed");
    assert_eq!(analysis.profile.typography.h1.color, "#000000");
    assert_eq!(analysis.profile.typography.h2.color, "#111111");
    assert_eq!(analysis.profile.typography.h3.color, "#111111");
    assert_eq!(analysis.profile.typography.h4.color, "#111111");
    assert_eq!(analysis.profile.colors.primary, "#000000");
    assert!(analysis
        .summary
        .iter()
        .any(|s| s.contains("未观测标题层级颜色继承") && s.contains("H3、H4") && s.contains("H2")));

    // Body-only document (zero headings observed) -> H1..H4 fall back to body color & primary syncs
    let body_only_doc = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>只有纯黑正文的文档，没有出现任何标题样式或直接格式标题。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let body_path = tmp_dir.join("body_only.docx");
    write_synthetic_docx(
        &body_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", body_only_doc),
        ],
    );
    let body_analysis =
        analyze_docx_styles(body_path.to_str().unwrap(), base).expect("body-only analyze failed");
    assert_eq!(body_analysis.profile.typography.h1.color, "#000000");
    assert_eq!(body_analysis.profile.typography.h2.color, "#000000");
    assert_eq!(body_analysis.profile.typography.h3.color, "#000000");
    assert_eq!(body_analysis.profile.typography.h4.color, "#000000");
    assert_eq!(body_analysis.profile.colors.primary, "#000000");
    assert!(body_analysis
        .summary
        .iter()
        .any(|s| s.contains("未观测标题层级颜色继承") && s.contains("正文")));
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

    let png_1x1 = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            .unwrap();
    let path = tmp_dir.join("delta_cleanup.docx");
    {
        let file = File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("word/_rels/document.xml.rels", opts)
            .unwrap();
        zip.write_all(rels_xml.as_bytes()).unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(doc_xml.as_bytes()).unwrap();
        zip.start_file("word/media/ok.png", opts).unwrap();
        zip.write_all(&png_1x1).unwrap();
        zip.finish().unwrap();
    }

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
fn test_empty_dotx_and_unused_standard_styles_prioritize_normalized_name() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_empty_dotx_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    // Localized/opaque styleIds where styleId="1" is a trap ("List Paragraph"),
    // while normalized w:name maps Title, Subtitle, heading 1..4, Quote, Caption, Normal, Table Normal.
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="a0">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:line="360" w:lineRule="atLeast"/><w:ind w:firstLineChars="200"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Times New Roman"/><w:sz w:val="22"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="1">
    <w:name w:val="List Paragraph"/>
    <w:rPr><w:rFonts w:eastAsia="楷体"/><w:sz w:val="18"/><w:color w:val="999999"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a1">
    <w:name w:val="Title"/>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="方正小标宋简体"/><w:sz w:val="44"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a2">
    <w:name w:val="Subtitle"/>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="30"/><w:color w:val="475569"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a3">
    <w:name w:val="  Heading  1 "/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/><w:color w:val="991B1B"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a4">
    <w:name w:val="heading 2"/>
    <w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/><w:color w:val="1E3A8A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a5">
    <w:name w:val="heading 3"/>
    <w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="26"/><w:color w:val="334155"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a6">
    <w:name w:val="heading 4"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:b/><w:sz w:val="24"/><w:color w:val="475569"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a7">
    <w:name w:val="Quote"/>
    <w:pPr>
      <w:pBdr><w:left w:val="single" w:sz="18" w:color="1D4ED8"/></w:pBdr>
      <w:shd w:val="clear" w:fill="EFF6FF"/>
    </w:pPr>
    <w:rPr><w:rFonts w:eastAsia="楷体"/><w:sz w:val="21"/><w:color w:val="334155"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="a8">
    <w:name w:val="Caption"/>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="19"/><w:color w:val="475569"/></w:rPr>
  </w:style>
  <w:style w:type="table" w:default="1" w:styleId="tb0">
    <w:name w:val="Table Normal"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="12" w:color="111111"/>
        <w:bottom w:val="single" w:sz="12" w:color="111111"/>
        <w:left w:val="none"/>
        <w:right w:val="none"/>
        <w:insideH w:val="none"/>
        <w:insideV w:val="none"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="100" w:type="dxa"/>
        <w:bottom w:w="100" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
      <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/></w:rPr>
    </w:tblStylePr>
  </w:style>
</w:styles>"#;

    // Empty .dotx: only an empty Normal placeholder paragraph
    let empty_doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="a0"/></w:pPr></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let dotx_path = tmp_dir.join("empty_template.dotx");
    write_synthetic_docx(
        &dotx_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", empty_doc_xml),
        ],
    );

    let analysis = analyze_docx_styles(dotx_path.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze empty dotx failed");
    assert_eq!(analysis.profile.typography.body.font_zh, "宋体");
    assert!((analysis.profile.typography.body.size_pt - 11.0).abs() < 0.1);
    assert_eq!(
        analysis.profile.typography.body.line_spacing_rule,
        "atLeast"
    );
    assert!((analysis.profile.typography.body.line_spacing_value - 18.0).abs() < 0.1);
    assert_eq!(analysis.profile.colors.text, "#1E293B");

    assert_eq!(analysis.profile.typography.title.font_zh, "方正小标宋简体");
    assert_eq!(analysis.profile.typography.subtitle.font_zh, "楷体_GB2312");
    assert_eq!(analysis.profile.typography.h1.font_zh, "黑体");
    assert_eq!(analysis.profile.typography.h1.color, "#991B1B");
    assert_eq!(analysis.profile.colors.primary, "#991B1B");
    assert_eq!(analysis.profile.typography.h2.font_zh, "微软雅黑");
    assert_eq!(analysis.profile.typography.h2.color, "#1E3A8A");
    assert_eq!(analysis.profile.typography.h3.font_zh, "微软雅黑");
    assert_eq!(analysis.profile.typography.h4.font_zh, "宋体");
    assert_eq!(analysis.profile.typography.quote.font_zh, "楷体");
    assert_eq!(
        analysis
            .profile
            .typography
            .quote
            .background_color
            .as_deref(),
        Some("#EFF6FF")
    );
    assert_eq!(analysis.profile.colors.callout_bg, "#EFF6FF");
    assert_eq!(analysis.profile.typography.caption.font_zh, "黑体");
    assert_eq!(analysis.profile.table.style, "three_line");
    assert_eq!(analysis.profile.table.border_color, "#111111");
    assert!((analysis.profile.table.cell_padding_pt - 5.0).abs() < 0.1);
    assert_eq!(analysis.profile.typography.table_header.font_zh, "黑体");

    // Also verify populated .docx where Quote/Caption/Subtitle are defined in styles.xml but unused in body
    let populated_doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="a0"/></w:pPr><w:r><w:t>这是使用默认正文样式的段落。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let docx_path = tmp_dir.join("unused_priors.docx");
    write_synthetic_docx(
        &docx_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", populated_doc_xml),
        ],
    );
    let pop_analysis = analyze_docx_styles(docx_path.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze populated docx failed");
    assert_eq!(
        pop_analysis.profile.typography.subtitle.font_zh,
        "楷体_GB2312"
    );
    assert_eq!(pop_analysis.profile.typography.quote.font_zh, "楷体");
    assert_eq!(
        pop_analysis
            .profile
            .typography
            .quote
            .background_color
            .as_deref(),
        Some("#EFF6FF")
    );
    assert_eq!(pop_analysis.profile.typography.caption.font_zh, "黑体");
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
fn test_tbl_style_pr_parsing_and_atleast_line_spacing_preservation() {
    let tmp_guard = TempTestDir::new("onedoc_inspector_tblstylepr_atleast_test");
    let tmp_dir = tmp_guard.path();

    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:line="360" w:lineRule="atLeast"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Quote">
    <w:name w:val="Quote"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="楷体"/><w:sz w:val="20"/></w:rPr>
  </w:style>
  <w:style w:type="table" w:default="1" w:styleId="a1">
    <w:name w:val="Table Normal"/>
    <w:tblPr>
      <w:tblCellMar>
        <w:top w:w="100" w:type="dxa"/>
        <w:bottom w:w="100" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
  </w:style>
  <w:style w:type="table" w:styleId="ZebraGrid">
    <w:name w:val="Zebra Grid"/>
    <w:basedOn w:val="a1"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:color="CBD5E1"/>
        <w:left w:val="none"/>
        <w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/>
        <w:right w:val="none"/>
        <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
        <w:insideV w:val="none"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:pPr><w:jc w:val="center"/><w:spacing w:line="320" w:lineRule="atLeast"/></w:pPr>
      <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/><w:color w:val="FFFFFF"/></w:rPr>
      <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="band1Horz">
      <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="band2Horz">
      <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/></w:tcPr>
    </w:tblStylePr>
  </w:style>
</w:styles>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、测试章节</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>正文段落使用最小值行距18pt。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>引文段落使用1.5倍行距。</w:t></w:r></w:p>
    <w:p><w:pPr><w:spacing w:line="440" w:lineRule="atLeast"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="仿宋"/><w:sz w:val="24"/></w:rPr><w:t>直接段落设置最小值22pt。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblStyle w:val="ZebraGrid"/>
        <w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>状态</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:spacing w:line="300" w:lineRule="atLeast"/></w:pPr><w:r><w:t>项目A</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:spacing w:line="300" w:lineRule="atLeast"/></w:pPr><w:r><w:t>正常</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:spacing w:line="300" w:lineRule="atLeast"/></w:pPr><w:r><w:t>项目B</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:spacing w:line="300" w:lineRule="atLeast"/></w:pPr><w:r><w:t>完成</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let path = tmp_dir.join("tblstylepr_atleast.docx");
    write_synthetic_docx(
        &path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/document.xml", doc_xml),
        ],
    );

    let analysis = analyze_docx_styles(path.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze tblstylepr failed");

    // 1. Line spacing rules: atLeast vs exact vs multiple
    assert_eq!(
        analysis.profile.typography.body.line_spacing_rule,
        "atLeast"
    );
    assert!((analysis.profile.typography.body.line_spacing_value - 18.0).abs() < 0.1);
    assert_eq!(analysis.profile.typography.h1.line_spacing_rule, "exact");
    assert!((analysis.profile.typography.h1.line_spacing_value - 28.0).abs() < 0.1);
    assert_eq!(
        analysis.profile.typography.quote.line_spacing_rule,
        "multiple"
    );
    assert!((analysis.profile.typography.quote.line_spacing_value - 1.5).abs() < 0.1);
    assert_eq!(
        analysis.profile.typography.table_cell.line_spacing_rule,
        "atLeast"
    );
    assert!((analysis.profile.typography.table_cell.line_spacing_value - 15.0).abs() < 0.1);

    // Also verify direct paragraph atLeast in clusters
    let direct_atleast_cluster = analysis
        .clusters
        .iter()
        .find(|c| {
            c.sample_texts
                .iter()
                .any(|t| t.contains("直接段落设置最小值"))
        })
        .expect("should find direct atLeast cluster");
    assert_eq!(direct_atleast_cluster.spec.line_spacing_rule, "atLeast");
    assert!((direct_atleast_cluster.spec.line_spacing_value - 22.0).abs() < 0.1);

    // 2. tblStylePr firstRow + band1Horz + Table Normal inheritance
    assert_eq!(analysis.profile.table.style, "zebra");
    assert_eq!(analysis.profile.table.border_color, "#CBD5E1");
    assert_eq!(analysis.profile.table.header_bg, "#1E3A8A");
    assert_eq!(analysis.profile.table.header_text_color, "#FFFFFF");
    assert_eq!(analysis.profile.table.zebra_bg, "#F1F5F9");
    assert!((analysis.profile.table.cell_padding_pt - 5.0).abs() < 0.1);
    assert_eq!(analysis.profile.typography.table_header.font_zh, "黑体");
    assert!(analysis.profile.typography.table_header.bold);
    assert_eq!(analysis.profile.typography.table_header.align, "center");
    assert_eq!(
        analysis.profile.typography.table_header.line_spacing_rule,
        "atLeast"
    );

    // Also verify summary distinguishes atLeast vs exact vs multiple, and three-line tblStylePr works
    let three_line_styles = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="table" w:styleId="ThreeLine">
    <w:name w:val="Three Line"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="12" w:color="111111"/>
        <w:left w:val="none"/>
        <w:bottom w:val="none"/>
        <w:right w:val="none"/>
        <w:insideH w:val="none"/>
        <w:insideV w:val="none"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
    </w:tblStylePr>
    <w:tblStylePr w:type="lastRow">
      <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="12" w:color="111111"/></w:tcBorders></w:tcPr>
    </w:tblStylePr>
  </w:style>
</w:styles>"#;
    let three_line_doc = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tblPr><w:tblStyle w:val="ThreeLine"/></w:tblPr>
      <w:tr><w:tc><w:p><w:r><w:t>列1</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>值1</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let tl_path = tmp_dir.join("three_line_tblstylepr.docx");
    write_synthetic_docx(
        &tl_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", three_line_styles),
            ("word/document.xml", three_line_doc),
        ],
    );
    let tl_analysis = analyze_docx_styles(tl_path.to_str().unwrap(), sample_gbt9704_style())
        .expect("analyze three_line tblStylePr failed");
    assert_eq!(tl_analysis.profile.table.style, "three_line");
    assert_eq!(tl_analysis.profile.table.border_color, "#111111");
}

fn write_synthetic_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn test_e02_t06_double_numbering_basedon_suppression_and_lvl_pstyle() {
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="BaseNum">
    <w:name w:val="BaseNum"/>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CustomH1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="BaseNum"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CustomH2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="BaseNum"/>
    <w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CustomH3">
    <w:name w:val="heading 3"/>
  </w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="77">
    <w:lvl w:ilvl="2"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2.%3"/><w:pStyle w:val="CustomH3"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="88"><w:abstractNumId w:val="77"/></w:num>
</w:numbering>"#;
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t/></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;
    let dotx_bytes = write_synthetic_zip_bytes(&[
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/styles.xml", styles_xml.as_bytes()),
        ("word/numbering.xml", numbering_xml.as_bytes()),
    ]);
    let shell = crate::template_pkg::sanitize_dotx_bytes(&dotx_bytes).unwrap();
    let inspected =
        inspect_sanitized_dotx_shell(&shell, &sample_gbt9704_style(), "DoubleNum").unwrap();
    let role_map = inspected.role_map;
    let dn = inspected.double_numbering;

    assert_eq!(role_map.h1.as_deref(), Some("CustomH1"));
    assert_eq!(role_map.h2.as_deref(), Some("CustomH2"));
    assert_eq!(role_map.h3.as_deref(), Some("CustomH3"));
    assert!(dn.has_native_heading_numbering);
    assert_eq!(dn.recommended_choice, "native");
    let roles: Vec<&str> = dn.affected_roles.iter().map(|h| h.role.as_str()).collect();
    assert!(roles.contains(&"h1"), "h1 inherits via basedOn=BaseNum");
    assert!(roles.contains(&"h3"), "h3 linked via w:lvl/w:pStyle");
    assert!(
        !roles.contains(&"h2"),
        "h2 has numId=0 explicit suppression so must not flag conflict"
    );
    assert_eq!(
        dn.affected_roles
            .iter()
            .find(|h| h.role == "h1")
            .unwrap()
            .via_based_on
            .as_deref(),
        Some("BaseNum")
    );
}

#[test]
fn test_e02_t06_import_or_refresh_dotx_steps_a_b_c_d() {
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="LocBody" w:default="1">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LocH1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>"#;
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;
    let raw_dotx = write_synthetic_zip_bytes(&[
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/styles.xml", styles_xml.as_bytes()),
    ]);

    let tmp = TempTestDir::new("onedoc_dotx_abcd");
    let tpl_dir = tmp.path();

    // Step D: brand-new external dotx import
    let (clean_d, entry_d) = import_or_refresh_dotx_package(
        &raw_dotx,
        &sample_gbt9704_style(),
        "企标母版",
        Some(tpl_dir),
        None,
        None,
    )
    .unwrap();
    assert!(entry_d.id.starts_with("tpl-"));
    assert_eq!(entry_d.role_map.body.as_deref(), Some("LocBody"));
    assert_eq!(entry_d.role_map.h1.as_deref(), Some("LocH1"));
    assert_eq!(entry_d.profile.typography.body.font_zh, "微软雅黑");
    assert_eq!(entry_d.shell_refreshed, None);
    crate::template_pkg::save_dotx_template(tpl_dir, &entry_d.id, &clean_d).unwrap();

    // Step A: unchanged re-import hits fast path
    let (_, entry_a) = import_or_refresh_dotx_package(
        &clean_d,
        &sample_gbt9704_style(),
        "ignored",
        Some(tpl_dir),
        None,
        None,
    )
    .unwrap();
    assert_eq!(entry_a.id, entry_d.id);
    assert_eq!(entry_a.shell_hash, entry_d.shell_hash);
    assert_eq!(entry_a.shell_refreshed, None);

    // Step B: simulate external Word/WPS edit changing styles.xml -> shell_refreshed = Some(true)
    let mut arc_b = ZipArchive::new(std::io::Cursor::new(&clean_d)).unwrap();
    let mut mutated_entries: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..arc_b.len() {
        let mut f = arc_b.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut buf = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut buf).unwrap();
        if name == "word/styles.xml" {
            let updated = String::from_utf8(buf)
                .unwrap()
                .replace("微软雅黑", "华文楷体");
            buf = updated.into_bytes();
        }
        mutated_entries.push((name, buf));
    }
    let mutated_refs: Vec<(&str, &[u8])> = mutated_entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let dirty_b = write_synthetic_zip_bytes(&mutated_refs);
    let (_, entry_b) = import_or_refresh_dotx_package(
        &dirty_b,
        &sample_gbt9704_style(),
        "ignored",
        Some(tpl_dir),
        None,
        None,
    )
    .unwrap();
    assert_eq!(entry_b.id, entry_d.id);
    assert_ne!(entry_b.shell_hash, entry_d.shell_hash);
    assert_eq!(entry_b.shell_refreshed, Some(true));
    assert_eq!(entry_b.profile.typography.body.font_zh, "华文楷体");

    // Step C: customXml stripped, docProps/custom.xml retained -> recover templateId from library
    let no_cxml_refs: Vec<(&str, &[u8])> = mutated_entries
        .iter()
        .filter(|(k, _)| !k.starts_with("customXml/"))
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let dirty_c = write_synthetic_zip_bytes(&no_cxml_refs);
    let (_, entry_c) = import_or_refresh_dotx_package(
        &dirty_c,
        &sample_gbt9704_style(),
        "ignored",
        Some(tpl_dir),
        None,
        None,
    )
    .unwrap();
    assert_eq!(entry_c.id, entry_d.id);
    assert_eq!(entry_c.shell_refreshed, Some(true));
}
