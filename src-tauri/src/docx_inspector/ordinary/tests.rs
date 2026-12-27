use super::*;
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::authoring::native_slot;
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, ZipWriter};

const FIXED: &str = r#"<w:p><w:r><w:rPr><w:strike/></w:rPr><w:t>Fixed</w:t></w:r></w:p>"#;
const BODY: &str = r#"<w:p><w:pPr><w:spacing w:before="120"/></w:pPr><w:r><w:t xml:space="preserve"> Body </w:t></w:r></w:p>"#;
const TABLE: &str = concat!(
    r#"<w:tbl><w:tblPr><w:tblBorders><w:top w:val="double" w:sz="8"/></w:tblBorders></w:tblPr>"#,
    r#"<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>"#,
    r#"<w:tr><w:tc><w:p><w:r><w:t>Signature</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
);

fn source(body: &str) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    write!(
        zip,
        r#"<w:document xmlns:w="{}"><w:body>{body}<w:sectPr/></w:body></w:document>"#,
        crate::ooxml::spec::W_NS
    )
    .unwrap();
    zip.finish().unwrap().into_inner()
}

// Plain supplies the input paragraph. Only the emitted role uses Base.
fn styled_source(target: &str, base: &str, overrides: &str, paragraph: &str) -> Vec<u8> {
    let w = crate::ooxml::spec::W_NS;
    let document = format!(
        r#"<w:document xmlns:w="{w}"><w:body><w:p/><w:p><w:pPr><w:pStyle w:val="Plain"/>{paragraph}</w:pPr><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#
    );
    let styles = format!(
        r#"<w:styles xmlns:w="{w}">
        <w:style w:type="paragraph" w:styleId="Plain" w:default="1"><w:name w:val="Plain"/></w:style>
        <w:style w:type="paragraph" w:styleId="Base"><w:pPr>{base}</w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="{target}"><w:basedOn w:val="Base"/><w:pPr>{overrides}</w:pPr></w:style>
        </w:styles>"#
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, xml) in [("word/document.xml", document), ("word/styles.xml", styles)] {
        zip.start_file(path, SimpleFileOptions::default()).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn selected(bytes: &[u8], mode: Option<&str>) -> Result<Vec<DocBlock>, String> {
    convert_for_review(
        bytes,
        &mut preset_modern_report(),
        &mut BTreeMap::new(),
        mode,
        Some(1..2),
    )
}

#[test]
fn only_native_selections_reject_extra_output_style_properties() {
    for (properties, reason) in [
        ("<w:pageBreakBefore/>", "段前分页"),
        (r#"<w:shd w:val="clear" w:fill="000000"/>"#, "额外的底纹"),
        ("<w:keepLines/>", "额外的底纹"),
        (r#"<w:ind w:right="300"/>"#, "额外的底纹"),
        (
            r#"<w:spacing w:line="276" w:lineRule="auto"/>"#,
            "行距或段距",
        ),
        (r#"<w:spacing w:after="160"/>"#, "行距或段距"),
        (r#"<w:numPr><w:numId w:val="1"/></w:numPr>"#, "自动编号"),
        (r#"<w:pBdr><w:left w:val="single"/></w:pBdr>"#, "边框"),
        (r#"<w:pBdr><w:bottom w:val="single"/></w:pBdr>"#, "边框"),
    ] {
        let bytes = styled_source("Normal", properties, "", "");
        let error = selected(&bytes, None).unwrap_err();
        assert!(
            error.contains("第 2 项") && error.contains(reason),
            "{error}"
        );
        convert_ordinary_content(&bytes, &mut preset_modern_report()).unwrap();
        let unused = styled_source("Heading1", properties, "", "");
        selected(&unused, None).unwrap();
    }
}

#[test]
fn selected_output_respects_direct_and_inherited_resets() {
    let numbered = r#"<w:numPr><w:numId w:val="1"/></w:numPr>"#;
    let base =
        format!(r#"<w:pageBreakBefore/>{numbered}<w:pBdr><w:bottom w:val="single"/></w:pBdr>"#);
    let resets = r#"<w:pageBreakBefore w:val="0"/><w:numPr><w:numId w:val="0"/></w:numPr>"#;
    let rule =
        r#"<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="1" w:color="010203"/></w:pBdr>"#;
    selected(&styled_source("Normal", &base, resets, rule), None).unwrap();
    let left = base.replace("bottom", "left");
    assert!(selected(&styled_source("Normal", &left, resets, rule), None).is_err());

    // The unnumbered imported heading explicitly cancels Word numbering
    // when the detected heading is used, but not in the "none" preview.
    let outline = r#"<w:outlineLvl w:val="0"/>"#;
    let heading = styled_source("Heading1", numbered, "", outline);
    assert!(matches!(
        selected(&heading, None).unwrap().as_slice(),
        [DocBlock::Heading {
            numbered: Some(false),
            ..
        }]
    ));
    selected(&heading, Some("suppress")).unwrap();
    assert!(selected(&heading, Some("none"))
        .unwrap_err()
        .contains("自动编号"));
    let paged = styled_source("Heading1", "<w:pageBreakBefore/>", "", outline);
    assert!(selected(&paged, None).unwrap_err().contains("段前分页"));
}

#[test]
fn only_complete_selected_children_enter_the_ordinary_converter() {
    let bytes = source(&format!("{FIXED}{BODY}<w:p/>{TABLE}"));
    let shell = native_slot(&bytes, 1, 3).unwrap();
    assert_eq!(shell.prefix_xml, FIXED);
    assert_eq!(shell.suffix_xml, TABLE);
    let mut profile = preset_modern_report();
    let blocks =
        convert_for_review(&bytes, &mut profile, &mut BTreeMap::new(), None, Some(1..3)).unwrap();
    assert_eq!(blocks.len(), 2);
    assert!(matches!(&blocks[0], DocBlock::Paragraph { runs, .. } if runs[0].text == " Body "));
    assert!(matches!(&blocks[1], DocBlock::Paragraph { runs, .. } if runs.is_empty()));
    assert_eq!(profile.paragraph_layouts().len(), 1);
    assert!(profile.table_layouts.is_none());
    assert!(
        convert_ordinary_content(&bytes, &mut preset_modern_report())
            .unwrap_err()
            .contains("strike")
    );

    for (range, location) in [(0..2, "第 1 项"), (1..4, "第 4 项")] {
        let mut profile = preset_modern_report();
        let original = serde_json::to_vec(&profile).unwrap();
        let error = convert_for_review(
            &bytes,
            &mut profile,
            &mut BTreeMap::new(),
            None,
            Some(range),
        )
        .unwrap_err();
        assert!(error.contains(location), "{error}");
        assert_eq!(serde_json::to_vec(&profile).unwrap(), original);
    }
}

#[test]
fn a_partial_group_never_publishes_an_editable_block_or_cached_rows() {
    let bookmark = source(
        r#"<w:p><w:bookmarkStart w:id="3" w:name="_Hlk1"/></w:p><w:p/><w:p><w:bookmarkEnd w:id="3"/></w:p>"#,
    );
    assert!(convert_for_review(
        &bookmark,
        &mut preset_modern_report(),
        &mut BTreeMap::new(),
        None,
        Some(1..2)
    )
    .is_err());
    let field = concat!(
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r>"#,
        r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>Cache</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
    );
    let bytes = source(&format!("<w:p/>{field}{FIXED}"));
    let mut prior = BTreeMap::new();
    let mut profile = preset_modern_report();
    for selection in [0..0, 0..4, 1..2, 2..3, 1..4, 3..usize::MAX] {
        assert!(
            convert_for_review(&bytes, &mut profile, &mut prior, None, Some(selection)).is_err()
        );
        assert!(prior.is_empty());
    }
    // Exercise the ordinary converter in isolation. A complete TOC is
    // still barred by the native slot's separate package-wide field gate.
    assert!(native_slot(&bytes, 1, 3).is_err());
    let blocks = convert_for_review(&bytes, &mut profile, &mut prior, None, Some(1..3)).unwrap();
    assert!(matches!(
        blocks.as_slice(),
        [DocBlock::Toc {
            max_level: Some(3),
            ..
        }]
    ));
    assert_eq!(prior.len(), 1);
    assert_eq!(prior[&0], ["Cache"]);
}
