use super::write_test_docx;
use crate::docx_inspector::{import_docx_for_conversion, inspect_docx_conversion_losses};
use crate::models::{DocBlock, DotxRoleMap, MathKind};
use crate::style_store::presets::preset_modern_report;

fn document(body: &str) -> String {
    format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>{body}</w:body></w:document>"#
    )
}

#[test]
fn equations_retain_order_across_runs_tabs_spaces_and_heading_inference() {
    let xml = document(
        r#"<w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t xml:space="preserve">abc </w:t></w:r>
      <m:oMath><m:r><m:t>y=</m:t></m:r>
        <m:rad><m:radPr><m:degHide m:val="1"/><m:ctrlPr><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr></m:ctrlPr></m:radPr>
          <m:deg/><m:e><m:sSup><m:sSupPr><m:ctrlPr><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr></m:ctrlPr></m:sSupPr>
            <m:e><m:r><w:rPr><w:sz w:val="24"/></w:rPr><m:t>b</m:t></m:r></m:e>
            <m:sup><m:r><m:t>2</m:t></m:r></m:sup>
          </m:sSup><m:r><m:t>-4ac</m:t></m:r></m:e></m:rad>
      </m:oMath>
      <m:oMath><m:r><m:t>x_{3}^\&amp;&lt;</m:t></m:r></m:oMath>
      <w:r><w:tab/><w:t xml:space="preserve"> (12) </w:t></w:r>
    </w:p>"#,
    );
    let (_dir, path) = write_test_docx(&xml, None, &[]);
    let path = path.to_str().unwrap();
    let profile = preset_modern_report();
    let (doc, warnings) = import_docx_for_conversion(path, &profile.id, None).unwrap();
    let studio =
        inspect_docx_conversion_losses(path, &profile, &DotxRoleMap::default(), None).unwrap();
    assert!(warnings.is_empty());
    assert!(studio.diagnostics.is_empty());
    assert_eq!(studio.anchor_mappings.len(), 1);
    assert_eq!(studio.anchor_mappings[0].source_anchor_id, "odp0");
    for doc in [doc, studio.doc] {
        let [DocBlock::Paragraph { runs, .. }] = doc.blocks.as_slice() else {
            panic!("lost math paragraph")
        };
        assert_eq!(
            runs.iter()
                .map(|r| (r.math, r.text.as_str()))
                .collect::<Vec<_>>(),
            [
                (None, "abc "),
                (Some(MathKind::Omml), r"y=\sqrt{b^{2}-4ac}"),
                (Some(MathKind::Omml), r"x\_\{3\}\^\\&<"),
                (None, "\t (12) "),
            ]
        );
    }
}

#[test]
fn fraction_root_and_combined_scripts_are_structural_including_namespace_aliases() {
    let xml = document(
        r#"<w:p><q:oMath xmlns:q="http://purl.oclc.org/ooxml/officeDocument/math">
        <q:f><q:num><q:sSubSup>
            <q:e><q:r><q:t>ab</q:t></q:r></q:e>
            <q:sub><q:r><q:t>i</q:t></q:r></q:sub>
            <q:sup><q:r><q:t>j</q:t></q:r></q:sup>
        </q:sSubSup></q:num>
        <q:den><q:rad><q:deg><q:r><q:t>3</q:t></q:r></q:deg>
            <q:e><q:sSub><q:e><q:r><q:t>z</q:t></q:r></q:e>
            <q:sub><q:r><q:t>1</q:t></q:r></q:sub></q:sSub></q:e>
        </q:rad></q:den></q:f>
    </q:oMath></w:p>"#,
    );
    let (_dir, path) = write_test_docx(&xml, None, &[]);
    let (doc, warnings) =
        import_docx_for_conversion(path.to_str().unwrap(), "modern-report", None).unwrap();
    assert!(warnings.is_empty());
    let [DocBlock::Paragraph { runs, .. }] = doc.blocks.as_slice() else {
        panic!("lost equation")
    };
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].math, Some(MathKind::Omml));
    assert_eq!(runs[0].text, r"\frac{{ab}_{i}^{j}}{\root{3}{z_{1}}}");
}

#[test]
fn unsupported_equations_are_reported_and_cannot_leak_into_adjacent_text() {
    for content in [
        "<m:nary><m:r><m:t>hidden</m:t></m:r></m:nary>".into(),
        "<m:f><m:num><m:r><m:t>missing denominator</m:t></m:r></m:num></m:f>".into(),
        "<m:r><w:t>wrong namespace</w:t></m:r>".into(),
        "<m:r><m:t>first</m:t><w:fldChar/></m:r>".into(),
        format!("<m:r><m:t>{}</m:t></m:r>", "x".repeat(513)),
        format!("<m:r><m:t>{}</m:t></m:r>", "x".repeat(256 * 1024)),
        format!(
            "{}<m:r><m:t>z</m:t></m:r>{}",
            "<m:rad><m:e>".repeat(35),
            "</m:e></m:rad>".repeat(35)
        ),
    ] {
        let xml = document(&format!("<w:p><w:r><w:t>L</w:t></w:r><m:oMath>{content}</m:oMath><w:r><w:t>R</w:t></w:r><m:oMath><m:r><m:t>z</m:t></m:r></m:oMath></w:p>"));
        let (_dir, path) = write_test_docx(&xml, None, &[]);
        let (doc, warnings) =
            import_docx_for_conversion(path.to_str().unwrap(), "modern-report", None).unwrap();
        assert_eq!(warnings.len(), 1);
        let [DocBlock::Paragraph { runs, .. }] = doc.blocks.as_slice() else {
            panic!("dropped surrounding text")
        };
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].text, "LR");
        assert_eq!(runs[1].math, Some(MathKind::Omml));
        assert_eq!(runs[1].text, "z");
    }
}

#[test]
fn table_and_referenced_header_warn_without_attaching_to_body_text() {
    let math = "<m:oMath><m:r><m:t>HIDDEN</m:t></m:r></m:oMath>";
    let xml = document(&format!(
        r#"
        <w:p><w:r><w:t>Body</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r>{math}</w:p></w:tc></w:tr></w:tbl>
        <w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr>"#
    ));
    let header = format!(
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <w:p><w:r><w:t>Header</w:t></w:r>{math}</w:p></w:hdr>"#
    );
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="h" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
    </Relationships>"#;
    let (_dir, path) =
        write_test_docx(&xml, Some(rels), &[("word/header1.xml", header.as_bytes())]);
    let path = path.to_str().unwrap();
    let profile = preset_modern_report();
    let (doc, warnings) = import_docx_for_conversion(path, &profile.id, None).unwrap();
    assert_eq!(warnings.len(), 2);
    assert!(!serde_json::to_string(&doc).unwrap().contains("HIDDEN"));
    let report =
        inspect_docx_conversion_losses(path, &profile, &DotxRoleMap::default(), None).unwrap();
    assert_eq!(
        report.diagnostics[0].source_bookmark.as_deref(),
        Some("odp1")
    );
    assert_eq!(report.diagnostics[1].code, "HEADER_FOOTER_MATH_OMITTED");
    assert_eq!(report.diagnostics[1].source_bookmark, None);
    let analysis = crate::docx_inspector::analyze_docx_styles(path, profile).unwrap();
    assert_eq!(analysis.profile.header_footer.header_text, "Header");
    assert!(warnings.iter().all(|w| analysis.warnings.contains(w)));
}
