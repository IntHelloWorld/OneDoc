use std::collections::HashMap;

use super::super::double_numbering::{
    detect_double_heading_numbering, detect_double_heading_numbering_with_samples, HeadingSamples,
};
use super::super::numbering_parse::parse_numbering_xml;
use super::super::styles_xml::parse_styles_xml;
use super::super::theme::ThemeInfo;
use super::super::*;
use super::helpers::write_synthetic_docx;
use crate::models::{DotxRoleMap, HeadingNumbering};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;

#[test]
fn test_double_numbering_suspected_vs_confirmed_and_visual_previews() {
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1章"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>"#;

    let mut ref_theme = false;
    let styles = parse_styles_xml(styles_xml, &ThemeInfo::default(), &mut ref_theme);
    let numbering = parse_numbering_xml(numbering_xml);
    let role_map = DotxRoleMap {
        h1: Some("Heading1".to_string()),
        ..Default::default()
    };

    // 1. Without samples and without active profile numbering -> "suspected"
    let suspected = detect_double_heading_numbering(&styles, &numbering, &role_map);
    assert!(suspected.has_native_heading_numbering);
    assert_eq!(suspected.severity.as_deref(), Some("suspected"));
    assert_eq!(
        suspected.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        suspected.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 2. With literal prefix in heading samples -> "confirmed"
    let samples = HashMap::from([("h1".to_string(), vec!["第一章 项目说明".to_string()])]);
    let confirmed_literal = detect_double_heading_numbering_with_samples(
        &styles,
        &numbering,
        &role_map,
        Some(HeadingSamples::ByRole(&samples)),
        None,
    );
    assert_eq!(confirmed_literal.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        confirmed_literal.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        confirmed_literal.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 3. With unprefixed sample + active profile numbering pattern -> "confirmed"
    let plain_samples = HashMap::from([("h1".to_string(), vec!["项目说明".to_string()])]);
    let active_pn = HeadingNumbering {
        enabled: true,
        h1_pattern: "第{zh1}章 ".to_string(),
        h2_pattern: String::new(),
        h3_pattern: String::new(),
        h4_pattern: String::new(),
        scheme_id: Some("chapter".to_string()),
        suffix: Some("space".to_string()),
        unnumbered_titles: None,
        export_mode: None,
    };
    let confirmed_profile = detect_double_heading_numbering_with_samples(
        &styles,
        &numbering,
        &role_map,
        Some(HeadingSamples::ByRole(&plain_samples)),
        Some(&active_pn),
    );
    assert_eq!(confirmed_profile.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        confirmed_profile.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        confirmed_profile.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 4. End-to-end analyze_docx_styles propagates double_numbering with confirmed severity
    let tmp = TempTestDir::new("onedoc_dn_e2e");
    let docx_path = tmp.path().join("double_num.docx");
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 项目说明</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>正文描述内容。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    write_synthetic_docx(
        &docx_path,
        &[
            (
                "word/_rels/document.xml.rels",
                r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>"#,
            ),
            ("word/styles.xml", styles_xml),
            ("word/numbering.xml", numbering_xml),
            ("word/document.xml", doc_xml),
        ],
    );
    let inspection = inspect_docx_conversion_losses(
        docx_path.to_str().unwrap(),
        &preset_modern_report(),
        &DotxRoleMap::default(),
        None,
    )
    .unwrap();
    assert_eq!(
        inspection.double_numbering.unwrap().severity.as_deref(),
        Some("confirmed")
    );
    assert_eq!(inspection.doc.blocks.len(), 2);
    assert!(inspection
        .doc
        .blocks
        .iter()
        .all(|block| matches!(block, crate::models::DocBlock::Paragraph { .. })));
    let analysis =
        analyze_docx_styles(docx_path.to_str().unwrap(), preset_modern_report()).unwrap();
    let dn = analysis.double_numbering.expect("double_numbering present");
    assert!(dn.has_native_heading_numbering);
    assert_eq!(dn.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        dn.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        dn.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );
}

#[test]
fn studio_import_uses_exact_saved_bindings_including_aliases_and_shared_owners() {
    use crate::models::DocBlock;
    let tmp = TempTestDir::new("onedoc_studio_roles");
    let path = tmp.path().join("explicit_styles.docx");
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>First section</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Legacy"/></w:pPr><w:r><w:t>Old section</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Shared"/></w:pPr><w:r><w:t>Owned quote</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Ambiguous"/></w:pPr><w:r><w:t>Unowned</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="heading1"/></w:pPr><w:r><w:t>Different case</w:t></w:r></w:p>
        </w:body></w:document>"#;
    write_synthetic_docx(&path, &[("word/document.xml", xml)]);
    let bindings = DotxRoleMap {
        h1: Some("Heading1".into()),
        h2: Some("Second".into()),
        quote: Some("Shared".into()),
        subtitle: Some("Ambiguous".into()),
        role_aliases: Some(std::collections::BTreeMap::from([
            ("h1".into(), vec!["Heading1".into(), "Shared".into()]),
            ("h2".into(), vec!["Legacy".into(), "Ambiguous".into()]),
        ])),
        primary_content_owners: Some(std::collections::BTreeMap::from([(
            "para:Shared".into(),
            "quote".into(),
        )])),
        ..Default::default()
    };
    let inspection = inspect_docx_conversion_losses(
        path.to_str().unwrap(),
        &preset_modern_report(),
        &bindings,
        None,
    )
    .unwrap();
    assert!(matches!(
        inspection.doc.blocks.as_slice(),
        [
            DocBlock::Heading { level: 1, .. },
            DocBlock::Heading { level: 2, .. },
            DocBlock::Quote { .. },
            DocBlock::Paragraph { .. },
            DocBlock::Paragraph { .. },
        ]
    ));
}
