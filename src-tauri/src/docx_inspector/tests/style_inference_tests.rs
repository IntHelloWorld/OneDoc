use super::super::numbering_parse::{detect_numbering_prefix, NumberingPrefixKind};
use super::super::*;
use super::helpers::write_synthetic_docx;
use crate::common::zip_guard::resolve_ooxml_target;
use crate::models::DocBlock;
use crate::ooxml::color::is_chromatic_color;
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use std::collections::HashMap;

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
