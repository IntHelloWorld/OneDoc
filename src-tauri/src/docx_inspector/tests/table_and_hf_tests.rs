use super::super::*;
use super::helpers::write_synthetic_docx;
use crate::models::DocBlock;
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;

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
