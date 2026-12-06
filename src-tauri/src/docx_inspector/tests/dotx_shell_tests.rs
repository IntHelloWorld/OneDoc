use super::super::*;
use super::helpers::{write_synthetic_docx, write_synthetic_zip_bytes};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use std::io::Read;
use zip::ZipArchive;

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
        f.read_to_end(&mut buf).unwrap();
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

    // Strict fail-fast guard: when docProps/custom.xml claims OneDoc ownership
    // but customXml/* was stripped by an external editor, reject instead of silently rebuilding.
    let no_cxml_refs: Vec<(&str, &[u8])> = mutated_entries
        .iter()
        .filter(|(k, _)| !k.starts_with("customXml/"))
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let dirty_c = write_synthetic_zip_bytes(&no_cxml_refs);
    let err_c = import_or_refresh_dotx_package(
        &dirty_c,
        &sample_gbt9704_style(),
        "ignored",
        Some(tpl_dir),
        None,
        None,
    )
    .unwrap_err();
    assert!(
        err_c.contains("customXml") || err_c.contains("剥离") || err_c.contains("缺失"),
        "expected fail-fast error when customXml is stripped, got: {err_c}"
    );
}
