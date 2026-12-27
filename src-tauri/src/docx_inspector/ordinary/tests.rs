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
const TOC: &str = concat!(
    r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r>"#,
    r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#,
    r#"<w:p><w:r><w:t>Cache</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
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

fn one_span(
    bytes: &[u8],
    span: std::ops::Range<usize>,
    profile: &mut StyleProfile,
    prior: &mut BTreeMap<usize, Vec<String>>,
    mode: Option<&str>,
) -> Result<Vec<DocBlock>, String> {
    let checked = CheckedNativeSpans::new(bytes, std::iter::once(span).collect())?;
    let mut groups = convert_for_review(ReviewSource::Selected(&checked), profile, prior, mode)?;
    assert_eq!(groups.len(), 1);
    Ok(groups.remove(0))
}

fn selected(bytes: &[u8], mode: Option<&str>) -> Result<Vec<DocBlock>, String> {
    one_span(
        bytes,
        1..2,
        &mut preset_modern_report(),
        &mut BTreeMap::new(),
        mode,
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
    let (shell, checked) = native_slot(&bytes, 1, 3).unwrap();
    assert_eq!(shell.prefix_xml, FIXED);
    assert_eq!(shell.suffix_xml, TABLE);
    let mut profile = preset_modern_report();
    let groups = convert_for_review(
        ReviewSource::Selected(&checked),
        &mut profile,
        &mut BTreeMap::new(),
        None,
    )
    .unwrap();
    let [blocks] = groups.as_slice() else {
        panic!("one native slot must yield exactly one group")
    };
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
        let error = one_span(&bytes, range, &mut profile, &mut BTreeMap::new(), None).unwrap_err();
        assert!(error.contains(location), "{error}");
        assert_eq!(serde_json::to_vec(&profile).unwrap(), original);
    }
}

#[test]
fn a_partial_group_never_publishes_an_editable_block_or_cached_rows() {
    let bookmark = source(
        r#"<w:p><w:bookmarkStart w:id="3" w:name="_Hlk1"/></w:p><w:p/><w:p><w:bookmarkEnd w:id="3"/></w:p>"#,
    );
    assert!(selected(&bookmark, None).is_err());
    let bytes = source(&format!("<w:p/>{TOC}{FIXED}"));
    let mut prior = BTreeMap::new();
    let mut profile = preset_modern_report();
    for selection in [0..0, 0..4, 1..2, 2..3, 1..4, 3..usize::MAX] {
        assert!(one_span(&bytes, selection, &mut profile, &mut prior, None).is_err());
        assert!(prior.is_empty());
    }
    // Exercise the ordinary converter in isolation. A complete TOC is
    // still barred by the native slot's separate package-wide field gate.
    assert!(native_slot(&bytes, 1, 3).is_err());
    let blocks = one_span(&bytes, 1..3, &mut profile, &mut prior, None).unwrap();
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

#[test]
fn separated_equal_paragraphs_keep_their_own_ids_and_share_one_layout() {
    let other = BODY.replace("120", "360").replace(" Body ", "Other");
    let last = BODY.replace(" Body ", "Last");
    let bytes = source(&format!("{BODY}{FIXED}{BODY}{other}{TABLE}{last}"));
    let checked = CheckedNativeSpans::new(&bytes, vec![0..1, 2..4, 5..6]).unwrap();
    let mut profile = preset_modern_report();
    let groups = convert_for_review(
        ReviewSource::Selected(&checked),
        &mut profile,
        &mut BTreeMap::new(),
        None,
    )
    .unwrap();
    let [first, second, third] = groups.as_slice() else {
        panic!("expected three writing spans")
    };
    assert_eq!((first.len(), second.len(), third.len()), (1, 2, 1));
    assert_eq!(profile.paragraph_layouts().len(), 2);
    assert!(profile.table_layouts.is_none());
    let layout = |block: &DocBlock, text: &str| {
        let DocBlock::Paragraph {
            layout_ref: Some(key),
            runs,
            ..
        } = block
        else {
            panic!("expected a paragraph with spacing")
        };
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].text, text);
        profile.paragraph_layout(key).unwrap()
    };
    let left = layout(&first[0], " Body ");
    let right = layout(&second[0], " Body ");
    assert_ne!(first[0].id(), second[0].id());
    assert_eq!(left.id, right.id);
    assert_eq!(left.before_twips, Some(120));
    assert_eq!(layout(&second[1], "Other").before_twips, Some(360));
    assert_eq!(layout(&third[0], "Last").id, left.id);

    // The same source without explicit cuts still includes the unsupported run.
    let error = convert_for_review(
        ReviewSource::Whole(&bytes),
        &mut preset_modern_report(),
        &mut BTreeMap::new(),
        None,
    )
    .unwrap_err();
    assert!(
        error.contains("第 2 项") && error.contains("strike"),
        "{error}"
    );
}

#[test]
fn toc_cache_indices_count_flattened_blocks_after_grouping_and_skipping_fixed_items() {
    let next = TOC.replace("Cache", "Other");
    let skipped = TOC.replace("Cache", "Unselected");
    let bytes = source(&format!("{TOC}{FIXED}{skipped}{BODY}{next}"));
    let checked = CheckedNativeSpans::new(&bytes, vec![0..2, 5..8]).unwrap();
    let mut prior = BTreeMap::new();
    let groups = convert_for_review(
        ReviewSource::Selected(&checked),
        &mut preset_modern_report(),
        &mut prior,
        None,
    )
    .unwrap();
    assert_eq!(groups.len(), 2);
    assert!(matches!(groups[0].as_slice(), [DocBlock::Toc { .. }]));
    assert!(matches!(
        groups[1].as_slice(),
        [DocBlock::Paragraph { .. }, DocBlock::Toc { .. }]
    ));
    assert_eq!(prior.len(), 2);
    assert_eq!(prior[&0], ["Cache"]);
    assert_eq!(prior[&2], ["Other"]);

    let whole = source(&format!("{TOC}<w:p/>{BODY}{next}"));
    let mut prior = BTreeMap::new();
    let groups = convert_for_review(
        ReviewSource::Whole(&whole),
        &mut preset_modern_report(),
        &mut prior,
        None,
    )
    .unwrap();
    assert_eq!(groups.len(), 1);
    assert!(matches!(
        groups[0].as_slice(),
        [
            DocBlock::Toc { .. },
            DocBlock::Paragraph { runs, .. },
            DocBlock::Paragraph { .. },
            DocBlock::Toc { .. }
        ] if runs.is_empty()
    ));
    assert_eq!(prior.len(), 2);
    assert_eq!(prior[&0], ["Cache"]);
    assert_eq!(prior[&3], ["Other"]);
}

#[test]
fn a_failure_in_the_last_span_cannot_publish_earlier_layouts_or_cached_rows() {
    let bytes = source(&format!("{BODY}{TOC}<w:p/>{FIXED}"));
    let checked = CheckedNativeSpans::new(&bytes, vec![0..3, 4..5]).unwrap();
    let mut profile = preset_modern_report();
    let initial = serde_json::to_vec(&profile).unwrap();
    let old_rows = BTreeMap::from([(1, vec!["Previous".to_owned()])]);
    let mut prior = old_rows.clone();
    let error = convert_for_review(
        ReviewSource::Selected(&checked),
        &mut profile,
        &mut prior,
        None,
    )
    .unwrap_err();
    assert!(
        error.contains("第 5 项") && error.contains("strike"),
        "{error}"
    );
    assert_eq!(serde_json::to_vec(&profile).unwrap(), initial);
    assert_eq!(prior, old_rows);
}

#[test]
fn repeated_pictures_consume_one_media_budget_across_spans() {
    // A 1024-square, 32-bit BMP fits once, but two copies exceed 8 MiB
    // by their headers. Both drawings deliberately share one package part.
    let size = 54 + 1024 * 1024 * 4_u32;
    let mut bitmap = vec![0; size as usize];
    bitmap[..2].copy_from_slice(b"BM");
    bitmap[2..6].copy_from_slice(&size.to_le_bytes());
    bitmap[10..14].copy_from_slice(&54_u32.to_le_bytes());
    bitmap[14..18].copy_from_slice(&40_u32.to_le_bytes());
    bitmap[18..22].copy_from_slice(&1024_i32.to_le_bytes());
    bitmap[22..26].copy_from_slice(&1024_i32.to_le_bytes());
    bitmap[26..28].copy_from_slice(&1_u16.to_le_bytes());
    bitmap[28..30].copy_from_slice(&32_u16.to_le_bytes());
    let image = concat!(
        r#"<w:p><w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="360000"/>"#,
        r#"<a:blip r:embed="r1"/></wp:inline></w:drawing></w:r></w:p>"#
    );
    let document = format!(
        r#"<w:document xmlns:w="{}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
        xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
        <w:body>{image}{FIXED}{image}<w:sectPr/></w:body></w:document>"#,
        crate::ooxml::spec::W_NS
    );
    let rels = br#"<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/sample.bmp"/></Relationships>"#;
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_slice()),
        ("word/media/sample.bmp", bitmap.as_slice()),
    ] {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    let bytes = zip.finish().unwrap().into_inner();
    let checked = CheckedNativeSpans::new(&bytes, vec![0..1, 2..3]).unwrap();
    let error = convert_for_review(
        ReviewSource::Selected(&checked),
        &mut preset_modern_report(),
        &mut BTreeMap::new(),
        None,
    )
    .unwrap_err();
    assert!(
        error.contains("第 3 项") && error.contains("资源预算"),
        "{error}"
    );
}
