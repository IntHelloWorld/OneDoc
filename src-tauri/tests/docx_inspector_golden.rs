mod common;

use common::{assert_valid_xml, sample_gbt9704_style, TempTestDir};
use onedoc_lib::docx_compiler::compile_docx_to_file;
use onedoc_lib::docx_inspector::{
    analyze_docx_styles, apply_role_mapping_to_profile, extract_docx_text,
    import_docx_to_ast_with_mapping, DocxStyleAnalysis,
};
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn write_synthetic_docx(path: &Path, entries: &[(&str, &str)]) {
    let file = File::create(path).expect("create synthetic docx");
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, content) in entries {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            assert_valid_xml(content, name);
        }
        zip.start_file(*name, opts).expect("start zip entry");
        zip.write_all(content.as_bytes()).expect("write zip entry");
    }
    zip.finish().expect("finish synthetic docx");
}

fn cluster_snapshot(analysis: &DocxStyleAnalysis) -> Vec<(String, String, usize, Option<String>)> {
    analysis
        .clusters
        .iter()
        .map(|c| {
            (
                c.cluster_id.clone(),
                c.suggested_role.clone(),
                c.paragraph_count,
                c.detected_numbering_pattern.clone(),
            )
        })
        .collect()
}

fn block_ids(doc: &DocDocument) -> Vec<&str> {
    doc.blocks
        .iter()
        .map(|b| match b {
            DocBlock::Title { id, .. }
            | DocBlock::Subtitle { id, .. }
            | DocBlock::Heading { id, .. }
            | DocBlock::Paragraph { id, .. }
            | DocBlock::List { id, .. }
            | DocBlock::Quote { id, .. }
            | DocBlock::CodeBlock { id, .. }
            | DocBlock::Table { id, .. }
            | DocBlock::Divider { id, .. }
            | DocBlock::PageBreak { id }
            | DocBlock::Image { id, .. }
            | DocBlock::Toc { id, .. }
            | DocBlock::SectionBreak { id, .. } => id.as_str(),
        })
        .collect()
}

#[test]
fn test_g3_class1_gbt9704_official_document() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-g3-gov".to_string(),
        title: "关于推进智能公文标准化建设的通知".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "关于推进智能公文标准化建设的通知".to_string(),
            },
            DocBlock::Heading {
                id: "h1a".to_string(),
                level: 1,
                text: "总体要求".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: Some(true),
            },
            DocBlock::Heading {
                id: "h2a".to_string(),
                level: 2,
                text: "工作原则".to_string(),
                num_prefix: Some("（一）".to_string()),
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain(
                    "坚持统一标准、分级实施，全面落实党政机关公文格式国家标准。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Heading {
                id: "h3a".to_string(),
                level: 3,
                text: "字体规范".to_string(),
                num_prefix: Some("1.".to_string()),
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p2".to_string(),
                runs: vec![TextRun::plain(
                    "正文统一采用三号仿宋_GB2312字体，行距固定二十八磅。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Heading {
                id: "h1b".to_string(),
                level: 1,
                text: "任务分工".to_string(),
                num_prefix: Some("二、".to_string()),
                numbered: Some(true),
            },
            DocBlock::Table {
                id: "tb1".to_string(),
                caption: None,
                headers: vec!["部门".to_string(), "职责".to_string()],
                rows: vec![vec!["办公室".to_string(), "统筹牵头".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
        ],
    };

    let tmp = TempTestDir::new("onedoc_g3_class1");
    let docx_path = tmp.path().join("gbt9704.docx");
    let path_str = docx_path.to_string_lossy().to_string();
    compile_docx_to_file(&doc, &style, &path_str).expect("compile gbt9704 docx");

    let mut base = sample_gbt9704_style();
    base.page.margin_top_mm = 20.0;
    base.typography.body.font_zh = "宋体".to_string();
    base.typography.body.size_pt = 12.0;

    let analysis_1 = analyze_docx_styles(&path_str, base.clone()).expect("analyze class1 #1");
    let analysis_2 = analyze_docx_styles(&path_str, base).expect("analyze class1 #2");

    let snap_1 = cluster_snapshot(&analysis_1);
    let snap_2 = cluster_snapshot(&analysis_2);
    assert_eq!(
        snap_1, snap_2,
        "cluster IDs and ordering must be deterministic"
    );
    assert_eq!(
        snap_1,
        vec![
            ("cluster-1".to_string(), "title".to_string(), 1, None),
            (
                "cluster-2".to_string(),
                "h1".to_string(),
                2,
                Some("{zh1}、".to_string()),
            ),
            (
                "cluster-3".to_string(),
                "h2".to_string(),
                1,
                Some("（{zh2}）".to_string()),
            ),
            (
                "cluster-4".to_string(),
                "h3".to_string(),
                1,
                Some("{n3}.".to_string()),
            ),
            ("cluster-5".to_string(), "body".to_string(), 2, None),
        ]
    );

    assert!((analysis_1.profile.page.margin_top_mm - 37.0).abs() < 0.2);
    assert!((analysis_1.profile.page.margin_left_mm - 28.0).abs() < 0.2);
    assert_eq!(
        analysis_1.profile.typography.title.font_zh,
        "方正小标宋简体"
    );
    assert_eq!(analysis_1.profile.typography.h1.font_zh, "黑体");
    assert_eq!(analysis_1.profile.typography.h2.font_zh, "楷体_GB2312");
    assert_eq!(analysis_1.profile.typography.body.font_zh, "仿宋_GB2312");
    assert!(analysis_1.profile.numbering.enabled);
    assert_eq!(analysis_1.profile.numbering.h1_pattern, "{zh1}、");
    assert_eq!(analysis_1.profile.numbering.h2_pattern, "（{zh2}）");
    assert_eq!(analysis_1.profile.numbering.h3_pattern, "{n3}.");
    assert_eq!(analysis_1.profile.table.style, "three_line");
    assert_eq!(analysis_1.profile.header_footer.page_number_format, "dash");
    assert_eq!(analysis_1.profile.header_footer.page_number_align, "center");

    // apply_role_mapping_to_profile: remap h2 (cluster-3) -> h4
    let mut remap = HashMap::new();
    remap.insert("cluster-3".to_string(), "h4".to_string());
    let remapped = apply_role_mapping_to_profile(&analysis_1, &remap);
    assert_eq!(remapped.typography.h4.font_zh, "楷体_GB2312");
    assert_eq!(remapped.numbering.h4_pattern, "（{zh4}）");

    // import_docx_to_ast_with_mapping: default + custom role override
    let imported_default =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import default");
    assert_eq!(
        block_ids(&imported_default),
        vec!["ttl1", "s1", "s2", "p1", "s3", "p2", "s4", "t1"]
    );
    let imported_mapped = import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&remap))
        .expect("import mapped");
    assert!(imported_mapped
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 4, text, .. } if text == "工作原则")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class1");
    assert!(text.contains("关于推进智能公文标准化建设的通知"));
    assert!(text.contains("一、总体要求"));
    assert!(text.contains("（一）工作原则"));
    assert!(text.contains("| 部门 | 职责 |"));
    assert!(text.contains("| 办公室 | 统筹牵头 |"));
}

#[test]
fn test_g3_class2_modern_report_theme_colors_and_shading() {
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

    let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ModernReport">
  <a:themeElements>
    <a:clrScheme name="Modern">
      <a:dk1><a:srgbClr val="111827"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E293B"/></a:dk2>
      <a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="0F766E"/></a:accent2>
    </a:clrScheme>
    <a:fontScheme name="ModernFonts">
      <a:majorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="微软雅黑"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="微软雅黑"/>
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
        <w:sz w:val="21"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:color w:val="auto"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/></w:pBdr></w:pPr>
    <w:rPr>
      <w:rFonts w:eastAsiaTheme="majorEastAsia"/>
      <w:b/>
      <w:sz w:val="32"/>
      <w:color w:themeColor="accent1" w:themeShade="BF"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr>
      <w:b/>
      <w:sz w:val="28"/>
      <w:color w:themeColor="accent2" w:themeTint="CC"/>
    </w:rPr>
  </w:style>
</w:styles>"#;

    let footer_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:t xml:space="preserve">技术白皮书  </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:t xml:space="preserve"> / </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>4</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>1. 架构概览</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>1.1 核心能力</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>正文基于主题字体与自动深色自动解析，确保现代报告视觉清晰。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr>
        <w:pBdr><w:left w:val="single" w:sz="24" w:color="2563EB"/></w:pBdr>
        <w:shd w:val="clear" w:fill="EFF6FF"/>
      </w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="20"/><w:color w:val="334155"/></w:rPr><w:t>提示：主题色阴影由 HSL 算法自动换算为标准 Hex。</w:t></w:r>
    </w:p>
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
        <w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/></w:tblCellMar>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="1E3A8A"/></w:tcPr><w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:t>模块</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="1E3A8A"/></w:tcPr><w:p><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:t>状态</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>内核</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>就绪</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="F8FAFC"/></w:tcPr><w:p><w:r><w:t>测试</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:fill="F8FAFC"/></w:tcPr><w:p><w:r><w:t>全绿</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let tmp = TempTestDir::new("onedoc_g3_class2");
    let docx_path = tmp.path().join("modern_theme.docx");
    write_synthetic_docx(
        &docx_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/theme/theme1.xml", theme_xml),
            ("word/styles.xml", styles_xml),
            ("word/footer1.xml", footer_xml),
            ("word/document.xml", doc_xml),
        ],
    );
    let path_str = docx_path.to_string_lossy().to_string();

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class2");
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            (
                "cluster-1".to_string(),
                "h1".to_string(),
                1,
                Some("{n1}. ".to_string()),
            ),
            (
                "cluster-2".to_string(),
                "h2".to_string(),
                1,
                Some("{n1}.{n2} ".to_string()),
            ),
            ("cluster-3".to_string(), "body".to_string(), 1, None),
            ("cluster-4".to_string(), "quote".to_string(), 1, None),
        ]
    );

    // Theme font & themeShade/themeTint resolution checks
    assert_eq!(analysis.profile.typography.h1.font_zh, "微软雅黑");
    assert_eq!(analysis.profile.typography.h1.font_en, "Calibri");
    assert_eq!(analysis.profile.typography.h1.border_bottom, Some(true));
    assert_eq!(analysis.profile.typography.h1.keep_with_next, Some(true));
    assert_ne!(
        analysis.profile.typography.h1.color, "#2563EB",
        "themeShade=BF must darken accent1"
    );
    assert_ne!(
        analysis.profile.typography.h2.color, "#0F766E",
        "themeTint=CC must lighten accent2"
    );
    assert_eq!(
        analysis.profile.typography.body.color, "#000000",
        "Normal w:color=auto must resolve to dark text instead of stale docDefaults"
    );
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
    assert_eq!(analysis.profile.table.style, "zebra");
    assert_eq!(analysis.profile.table.header_bg, "#1E3A8A");
    assert_eq!(analysis.profile.table.zebra_bg, "#F8FAFC");
    assert_eq!(analysis.profile.header_footer.footer_text, "技术白皮书");
    assert_eq!(
        analysis.profile.header_footer.page_number_format,
        "of_total"
    );
    assert_eq!(analysis.profile.header_footer.page_number_align, "right");

    // Remap quote cluster -> body
    let mut remap = HashMap::new();
    remap.insert("cluster-4".to_string(), "body".to_string());
    let remapped_profile = apply_role_mapping_to_profile(&analysis, &remap);
    assert_eq!(remapped_profile.typography.body.color, "#334155");

    let imported = import_docx_to_ast_with_mapping(&path_str, "modern-report", Some(&remap))
        .expect("import class2 with mapping");
    assert!(
        !imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Quote { .. })),
        "remapping cluster-4 to body must import callout paragraph as Paragraph"
    );
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 1, num_prefix, text, .. } if num_prefix.as_deref() == Some("1. ") && text == "架构概览")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class2");
    assert!(text.contains("1. 架构概览"));
    assert!(text.contains("> 提示：主题色阴影由 HSL 算法自动换算为标准 Hex。"));
    assert!(text.contains("| 模块 | 状态 |"));
}

#[test]
fn test_g3_class3_wps_direct_format_lists_and_merged_table() {
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>"#;

    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="方正小标宋简体"/><w:sz w:val="44"/></w:rPr><w:t>WPS 直格混合文档样张</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr><w:t>一、总体目标</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（一）核心措施</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>2024年工作总结显示，围绕一带一路建设与3.5亿元资金投入，各项指标稳步提升。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>无序要点甲</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>无序要点乙</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>有序步骤一</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>有序步骤二</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr><w:t>二、实施计划</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>持续推进全链路规范治理，确保跨部门文档交付质量稳定可控。</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>阶段</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>牵头方</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>进展</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>跨两列联合推进</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>已完成</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>二期</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>研发组</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>进行中</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t></w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>测试组</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>待验收</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let tmp = TempTestDir::new("onedoc_g3_class3");
    let docx_path = tmp.path().join("wps_direct_merged.docx");
    write_synthetic_docx(
        &docx_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/numbering.xml", numbering_xml),
            ("word/document.xml", doc_xml),
        ],
    );
    let path_str = docx_path.to_string_lossy().to_string();

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class3");
    let analysis_repeat =
        analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class3 repeat");
    assert_eq!(
        cluster_snapshot(&analysis),
        cluster_snapshot(&analysis_repeat)
    );
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            ("cluster-1".to_string(), "title".to_string(), 1, None),
            (
                "cluster-2".to_string(),
                "h1".to_string(),
                2,
                Some("{zh1}、".to_string()),
            ),
            (
                "cluster-3".to_string(),
                "h2".to_string(),
                1,
                Some("（{zh2}）".to_string()),
            ),
            ("cluster-4".to_string(), "body".to_string(), 2, None),
            ("cluster-5".to_string(), "ignore".to_string(), 2, None),
            ("cluster-6".to_string(), "ignore".to_string(), 2, None),
        ]
    );
    assert!(analysis.warnings.iter().any(|w| w.contains("直接格式标题")));
    assert!(analysis.warnings.iter().any(|w| w.contains("合并单元格")));

    // Swap h1 (cluster-2) and h2 (cluster-3) via apply_role_mapping_to_profile
    let mut swap = HashMap::new();
    swap.insert("cluster-2".to_string(), "h2".to_string());
    swap.insert("cluster-3".to_string(), "h1".to_string());
    let swapped = apply_role_mapping_to_profile(&analysis, &swap);
    assert!(swapped.numbering.enabled);
    assert_eq!(swapped.typography.h1.font_zh, "楷体_GB2312");
    assert_eq!(swapped.typography.h2.font_zh, "黑体");
    assert_eq!(swapped.numbering.h1_pattern, "（{zh1}）");
    assert_eq!(swapped.numbering.h2_pattern, "{zh2}、");

    // Import default AST: verify direct headings, false-positive prose, both list types, and expanded merged table
    let imported =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import class3");
    assert_eq!(
        block_ids(&imported),
        vec!["ttl1", "s1", "s2", "p1", "l1", "l2", "s3", "p2", "t1"]
    );
    let ul = imported
        .blocks
        .iter()
        .find(|b| matches!(b, DocBlock::List { id, ordered: false, items } if id == "l1" && items.len() == 2));
    assert!(ul.is_some(), "expected 2-item unordered list l1");
    let ol = imported
        .blocks
        .iter()
        .find(|b| matches!(b, DocBlock::List { id, ordered: true, items } if id == "l2" && items.len() == 2));
    assert!(ol.is_some(), "expected 2-item ordered list l2");
    let tbl = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Table { headers, rows, .. } => Some((headers, rows)),
            _ => None,
        })
        .expect("merged table imported");
    assert_eq!(tbl.0, &vec!["阶段", "牵头方", "进展"]);
    assert_eq!(tbl.1.len(), 3);
    assert_eq!(tbl.1[0], vec!["跨两列联合推进", "", "已完成"]);
    assert_eq!(tbl.1[1], vec!["二期", "研发组", "进行中"]);
    assert_eq!(tbl.1[2], vec!["", "测试组", "待验收"]);

    // Import with role override map (cluster-3 -> h3)
    let mut overrides = HashMap::new();
    overrides.insert("cluster-3".to_string(), "h3".to_string());
    let imported_mapped =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&overrides))
            .expect("import class3 mapped");
    assert!(imported_mapped
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 3, text, .. } if text == "核心措施")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class3");
    assert!(text.contains("- 无序要点甲"));
    assert!(text.contains("- 有序步骤一"));
    assert!(text.contains("| 跨两列联合推进 |  | 已完成 |"));
}

#[test]
fn test_g3_class4_circular_based_on_and_odd_even_first_hf() {
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header3.xml"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:basedOn w:val="LoopA"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LoopA">
    <w:name w:val="LoopA"/>
    <w:basedOn w:val="LoopB"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LoopB">
    <w:name w:val="LoopB"/>
    <w:basedOn w:val="LoopC"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LoopC">
    <w:name w:val="LoopC"/>
    <w:basedOn w:val="LoopA"/>
  </w:style>
</w:styles>"#;

    let settings_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:evenAndOddHeaders/>
</w:settings>"#;

    let hdr_default = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="334155"/></w:pBdr></w:pPr>
    <w:r><w:t>奇数默认页眉</w:t></w:r>
  </w:p>
</w:hdr>"#;

    let hdr_even = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>偶数专属页眉</w:t></w:r></w:p>
</w:hdr>"#;

    let hdr_first = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>首页专属页眉</w:t></w:r></w:p>
</w:hdr>"#;

    let ftr_default = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>
  </w:p>
</w:ftr>"#;

    let ftr_first = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>首页版权声明</w:t></w:r></w:p>
</w:ftr>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
  <w:body>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1. 系统边界</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1.1 容错策略</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="LoopA"/></w:pPr>
      <w:r><w:t>解析器能够安全终止循环继承，</w:t></w:r>
      <w:del><w:r><w:t>已删除的修订文本不可泄露</w:t></w:r></w:del>
      <mc:AlternateContent><mc:Choice/><mc:Fallback><w:r><w:t>Fallback噪声不可泄露</w:t></w:r></mc:Fallback></mc:AlternateContent>
      <w:r><w:t>并准确保留有效正文。</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:color="64748B"/>
          <w:left w:val="single" w:sz="4" w:color="64748B"/>
          <w:bottom w:val="single" w:sz="4" w:color="64748B"/>
          <w:right w:val="single" w:sz="4" w:color="64748B"/>
          <w:insideH w:val="single" w:sz="4" w:color="64748B"/>
          <w:insideV w:val="single" w:sz="4" w:color="64748B"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>规则</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>状态</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>循环防护</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>通过</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId3"/>
      <w:headerReference w:type="even" r:id="rId4"/>
      <w:headerReference w:type="first" r:id="rId5"/>
      <w:footerReference w:type="default" r:id="rId6"/>
      <w:footerReference w:type="first" r:id="rId7"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    let tmp = TempTestDir::new("onedoc_g3_class4");
    let docx_path = tmp.path().join("circular_hf.docx");
    write_synthetic_docx(
        &docx_path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/settings.xml", settings_xml),
            ("word/header1.xml", hdr_default),
            ("word/header2.xml", hdr_even),
            ("word/header3.xml", hdr_first),
            ("word/footer1.xml", ftr_default),
            ("word/footer2.xml", ftr_first),
            ("word/document.xml", doc_xml),
        ],
    );
    let path_str = docx_path.to_string_lossy().to_string();

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class4");
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            (
                "cluster-1".to_string(),
                "h1".to_string(),
                1,
                Some("{n1}. ".to_string()),
            ),
            (
                "cluster-2".to_string(),
                "h2".to_string(),
                1,
                Some("{n1}.{n2} ".to_string()),
            ),
            ("cluster-3".to_string(), "body".to_string(), 1, None),
        ]
    );

    let hf = &analysis.profile.header_footer;
    assert!(hf.show_header);
    assert_eq!(hf.header_text, "奇数默认页眉");
    assert!(hf.header_border_bottom);
    assert_eq!(hf.different_first_page, Some(true));
    assert_eq!(hf.different_odd_even, Some(true));
    assert_eq!(hf.even_header_text.as_deref(), Some("偶数专属页眉"));
    assert_eq!(hf.first_page_header_text.as_deref(), Some("首页专属页眉"));
    assert_eq!(hf.first_page_footer_text.as_deref(), Some("首页版权声明"));
    assert_eq!(hf.page_number_format, "plain");
    assert_eq!(hf.page_number_align, "center");
    assert_eq!(analysis.profile.table.style, "grid");
    assert_eq!(analysis.profile.table.border_color, "#64748B");

    // apply_role_mapping_to_profile: remap both heading clusters to ignore -> disables numbering
    let mut disable_map = HashMap::new();
    disable_map.insert("cluster-1".to_string(), "ignore".to_string());
    disable_map.insert("cluster-2".to_string(), "ignore".to_string());
    let disabled = apply_role_mapping_to_profile(&analysis, &disable_map);
    assert!(!disabled.numbering.enabled);

    let imported =
        import_docx_to_ast_with_mapping(&path_str, "modern-report", None).expect("import class4");
    assert_eq!(block_ids(&imported), vec!["s1", "s2", "p1", "t1"]);

    let text = extract_docx_text(&path_str).expect("extract_docx_text class4");
    assert!(text.contains("解析器能够安全终止循环继承，并准确保留有效正文。"));
    assert!(!text.contains("已删除的修订文本不可泄露"));
    assert!(!text.contains("Fallback噪声不可泄露"));
}
