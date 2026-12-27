use super::*;

#[test]
fn ordered_spans_borrow_one_source_and_keep_physical_child_indices() {
    let bytes = source(&format!("{BODY}{TABLE}{BODY}{TAIL}{BODY}"));
    let spans = vec![0..1, 2..3, 4..5];
    let selected = CheckedNativeSpans::new(&bytes, spans.clone()).unwrap();
    assert!(std::ptr::eq(selected.bytes(), bytes.as_slice()));
    assert_eq!(selected.spans(), spans);
    assert_eq!(selected.report().total_top_level_children, 5);
    assert_eq!(selected.report().cut_boundaries.len(), 6);
    // The archive and the report contain source text, even for fixed children.
    let diagnostic = format!("{selected:?}");
    assert!(!diagnostic.contains("Editable") && !diagnostic.contains("Last"));
}

#[test]
fn reject_invalid_ranges_instead_of_sorting_clipping_or_coalescing() {
    let bytes = source(&BODY.repeat(5));
    for requested in [
        vec![],
        vec![(0, 5)],
        vec![(1, 1)],
        vec![(0, 1), (3, 3)],
        vec![(0, 1), (4, 3)],
        vec![(0, 1), (1, 2)],
        vec![(0, 1), (2, 4), (4, 5)],
        vec![(0, 3), (2, 5)],
        vec![(0, 1), (0, 1)],
        vec![(4, 5), (0, 1)],
        vec![(0, 1), (4, 6)],
        vec![(0, 1), (4, usize::MAX)],
    ] {
        let spans = requested.iter().map(|&(start, end)| start..end).collect();
        assert!(
            CheckedNativeSpans::new(&bytes, spans).is_err(),
            "{requested:?}"
        );
    }
}

#[test]
fn an_existing_body_slot_anywhere_invalidates_the_entire_request() {
    let slot = "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>";
    let bytes = source(&format!("{BODY}{slot}{BODY}"));
    let error = CheckedNativeSpans::new(&bytes, vec![0..1, 2..3]).unwrap_err();
    assert!(error.contains("第 2 项含有既有正文插槽"), "{error}");
}

#[test]
fn even_a_temporary_bookmark_cannot_cross_any_later_cut() {
    let start = r#"<w:p><w:bookmarkStart w:id="7" w:name="_GoBack"/></w:p>"#;
    let end = r#"<w:p><w:bookmarkEnd w:id="7"/></w:p>"#;
    let bytes = source(&format!("{BODY}{TAIL}{start}{BODY}{end}{TAIL}{BODY}"));
    CheckedNativeSpans::new(&bytes, vec![0..1, 6..7]).unwrap();
    for (range, cut) in [(2..3, 3), (3..4, 3), (4..5, 4)] {
        let error = CheckedNativeSpans::new(&bytes, vec![0..1, range]).unwrap_err();
        assert!(
            error.contains(&format!("正文边界 {cut}")) && error.contains("书签"),
            "{error}"
        );
    }
}

#[test]
fn contents_groups_must_be_complete_at_both_ends_of_each_span() {
    let toc = concat!(
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
        r#"<w:r><w:instrText> TOC \o "1-3" </w:instrText></w:r>"#,
        r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>Cache</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
    );
    let bytes = source(&format!("{BODY}{TAIL}{toc}{TAIL}{toc}{TAIL}{BODY}"));
    let checked = CheckedNativeSpans::new(&bytes, vec![0..1, 2..4, 5..7, 8..9]).unwrap();
    let notices = &checked.report().toc_notices;
    assert_eq!(notices.len(), 2);
    assert_eq!(notices[0].range.start_child_idx, 2);
    assert_eq!(notices[1].range.end_child_idx_exclusive, 7);
    CheckedNativeSpans::new(&bytes, vec![0..1, 8..9]).unwrap();
    for bad in [
        vec![0..1, 2..3],
        vec![0..1, 3..4],
        vec![2..4, 5..6],
        vec![2..4, 6..7],
    ] {
        assert!(CheckedNativeSpans::new(&bytes, bad).is_err());
    }
}

#[test]
fn native_examples_never_retire_a_picture_still_used_by_a_fixed_span() {
    let later = format!(
        r#"<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="360000" cy="360000"/><a:blip xmlns:a="{A_NS}" r:embed="rId57"/></wp:inline></w:drawing></w:r></w:p>"#
    );
    let bytes = replace(&picture_source(), DOC, TAIL, &format!("{TAIL}{later}"));
    let checked = CheckedNativeSpans::new(&bytes, vec![1..2, 3..4]).unwrap();
    let shell = regions::layout(&checked).unwrap();
    assert!(shell.prefix_xml.contains(PICTURE));
    assert_eq!(shell.suffix_xml, TAIL);
    let retained = validate(&shell).unwrap();
    assert_eq!(
        retained,
        vec![("rId57".to_owned(), "word/media/image1.png".to_owned())]
    );
    let mut unexplained = shell.clone();
    assert!(pictures::remove_writing_links(&mut unexplained, &HashSet::new(), &[]).is_err());
    let mut missing = shell;
    missing.media.clear();
    assert!(pictures::remove_writing_links(
        &mut missing,
        &HashSet::from(["rId57".to_owned()]),
        &[]
    )
    .is_err());
}
