use super::body_regions::{extract_body_regions_with_stories, SlotExtractionRequest};
use super::body_structure::inspect_docx_body_structure_bytes;
use super::fixed_zone_view::build_fixed_zone_text_view_with_context;
use super::sanitizer::sanitize_source_word_bytes_with_mode;
use crate::models::{BodyChildRange, DocxBodyChildKind, StudioZoneSelection};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

#[test]
fn native_review_never_splits_a_bookmark_even_if_legacy_zoning_can_prune_it() {
    for label in ["_Hlk1", "_GoBack", "Summary"] {
        let xml = wrap_document(&format!(
            r#"
            <w:p><w:bookmarkStart w:id="3" w:name="{label}"/><w:r><w:t>Fixed</w:t></w:r></w:p>
            <w:p><w:r><w:t>Write here</w:t></w:r></w:p>
            <w:p><w:r><w:t>Signed</w:t></w:r><w:bookmarkEnd w:id="3"/></w:p>"#
        ));
        let bytes = build_zip_docx(&xml, &[]);
        let strict = super::inspect_native_boundaries(&bytes).unwrap();
        assert!(strict.cut_boundaries[0].allowed && strict.cut_boundaries[3].allowed);
        assert!(!strict.cut_boundaries[1].allowed && !strict.cut_boundaries[2].allowed);
        if label == "_Hlk1" {
            let legacy = inspect_docx_body_structure_bytes(&bytes).unwrap();
            assert!(legacy.cut_boundaries[1].allowed && legacy.cut_boundaries[2].allowed);
        }
    }
}

#[test]
fn native_cuts_pair_bookmarks_by_exact_decoded_id_and_reject_numeric_aliases() {
    let inspect = |start: &str, end: &str| {
        let xml = wrap_document(&format!(
            r#"<w:p><w:bookmarkStart w:id="{start}" w:name="Keep"/></w:p>
            <w:p><w:r><w:t>Body</w:t></w:r></w:p>
            <w:p><w:bookmarkEnd w:id="{end}"/></w:p>"#
        ));
        super::inspect_native_boundaries(&build_zip_docx(&xml, &[]))
    };
    for (start, end) in [("03", "3"), ("3", "0&#51;"), ("+3", "3"), ("-0", "0")] {
        let error = inspect(start, end).unwrap_err();
        assert!(error.contains("起止标识拼写不一致"), "{error}");
    }
    for (start, end) in [("03", "03"), ("&#51;", "3"), ("03", "0&#x33;")] {
        let report = inspect(start, end).unwrap();
        assert!(report.cut_boundaries[0].allowed && report.cut_boundaries[3].allowed);
        assert!(!report.cut_boundaries[1].allowed && !report.cut_boundaries[2].allowed);
    }
}

#[test]
fn native_cuts_decode_field_attributes_and_require_paired_markers() {
    let bytes = build_zip_docx(
        &wrap_document(
            r#"
        <w:p><w:r><w:fldChar w:fldCharType="b&#101;gin"/><w:instrText>TIME</w:instrText><w:fldChar w:fldCharType="separate"/></w:r></w:p>
        <w:p><w:r><w:t>Cached</w:t></w:r></w:p>
        <w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
        ),
        &[],
    );
    let report = super::inspect_native_boundaries(&bytes).unwrap();
    assert!(!report.cut_boundaries[1].allowed && !report.cut_boundaries[2].allowed);
    for bad in [
        r#"<w:p><w:bookmarkEnd w:id="1"/></w:p>"#,
        r#"<w:p><w:bookmarkStart w:id="1" w:name="a"/></w:p>"#,
        r#"<w:p><w:bookmarkStart w:id="3" w:name="a"/><w:bookmarkEnd w:id="3"/>
          <w:bookmarkStart w:id="03" w:name="b"/><w:bookmarkEnd w:id="03"/></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr><w:bookmarkStart w:id="3" w:name="a"/></w:sectPr></w:pPr></w:p>
          <w:p><w:bookmarkEnd w:id="3"/></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="separate"/>
          <w:fldChar w:fldCharType="separat&#101;"/><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
    ] {
        assert!(
            super::inspect_native_boundaries(&build_zip_docx(&wrap_document(bad), &[])).is_err()
        );
    }
}

fn wrap_document(body_inner: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>{body_inner}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#
    )
}

fn build_zip_docx(document_xml: &str, extra_parts: &[(&str, &str)]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#,
        )
        .unwrap();
        zip.start_file("_rels/.rels", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#,
        )
        .unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(document_xml.as_bytes()).unwrap();
        for (path, xml) in extra_parts {
            zip.start_file(*path, opts).unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn unreferenced_ephemeral_bookmarks_stripped_identically_and_cross_boundary_allowed() {
    let doc_xml = wrap_document(
        r#"<w:p><w:r><w:t>Cover</w:t></w:r><w:bookmarkStart w:id="5" w:name="_GoBack"/><w:bookmarkStart w:id="6" w:name="_Hlk9911"/><w:bookmarkEnd w:id="6"/></w:p><w:p><w:r><w:t>Body 1</w:t></w:r><w:bookmarkEnd w:id="5"/><w:bookmarkStart w:id="8" w:name="_Hlk2233"/></w:p><w:p><w:r><w:t>Suffix</w:t></w:r><w:bookmarkEnd w:id="8"/></w:p>"#,
    );
    let header_xml = r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:bookmarkStart w:id="5" w:name="HeaderKeep"/><w:bookmarkEnd w:id="5"/><w:bookmarkStart w:id="11" w:name="_HlkHdr"/><w:bookmarkEnd w:id="11"/></w:p></w:hdr>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>"#;

    let bytes = build_zip_docx(
        &doc_xml,
        &[
            ("word/header1.xml", header_xml),
            ("word/_rels/document.xml.rels", doc_rels),
        ],
    );
    let shell =
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::user_range(1, 2))
            .expect("unreferenced _GoBack/_Hlk* across boundaries must be allowed and pruned");

    assert!(!shell.prefix_xml.contains("_GoBack"));
    assert!(!shell.prefix_xml.contains("bookmarkStart"));
    assert!(!shell.prefix_xml.contains("bookmarkEnd"));
    assert!(!shell.suffix_xml.contains("bookmarkStart"));
    assert!(!shell.suffix_xml.contains("bookmarkEnd"));

    let hdr = shell.headers.get("word/header1.xml").unwrap();
    // Same w:id="5" in header belongs to HeaderKeep and must NEVER be deleted by doc w:id="5".
    assert!(hdr.contains("HeaderKeep"));
    assert!(hdr.contains(r#"w:id="5""#));
    assert!(!hdr.contains("_HlkHdr"));
    assert!(!hdr.contains(r#"w:id="11""#));
}

#[test]
fn referenced_ephemeral_bookmarks_rejected_across_boundaries_and_kept_in_story() {
    let cross_doc = wrap_document(
        r#"<w:p><w:r><w:t>P</w:t></w:r><w:bookmarkStart w:id="5" w:name="_GoBack"/></w:p><w:p><w:r><w:t>Slot</w:t></w:r><w:bookmarkEnd w:id="5"/></w:p><w:p><w:hyperlink w:anchor="_goback"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>"#,
    );
    let err =
        extract_body_regions_with_stories(&cross_doc, SlotExtractionRequest::user_range(1, 2), &[])
            .expect_err(
                "w:hyperlink/@w:anchor (case-insensitive) referencing _GoBack must reject cut",
            );
    assert!(err.contains("_GoBack"));

    // REF / PAGEREF / HYPERLINK \l in header must reject cross-boundary _Hlk* too.
    let cross_hlk = wrap_document(
        r#"<w:p><w:r><w:t>P</w:t></w:r><w:bookmarkStart w:id="9" w:name="_Hlk123"/></w:p><w:p><w:r><w:t>Slot</w:t></w:r><w:bookmarkEnd w:id="9"/></w:p>"#,
    );
    for story_ref in [
        r#"<w:p><w:fldSimple w:instr=" REF _hlk123 \h "/></w:p>"#,
        r#"<w:p><w:fldSimple w:instr=" PAGEREF _HLK123 \p "/></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://x" \l "_hlk123" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
    ] {
        extract_body_regions_with_stories(
            &cross_hlk,
            SlotExtractionRequest::user_range(1, 2),
            &[story_ref],
        )
        .expect_err("referenced _Hlk123 across kept story must reject cross-boundary cut");
    }

    // Uncertain unclosed or nested field in kept header rejects cross-boundary _GoBack too.
    let cross_uncertain = wrap_document(
        r#"<w:p><w:r><w:t>P</w:t></w:r><w:bookmarkStart w:id="5" w:name="_GoBack"/></w:p><w:p><w:r><w:t>Slot</w:t></w:r><w:bookmarkEnd w:id="5"/></w:p>"#,
    );
    extract_body_regions_with_stories(
        &cross_uncertain,
        SlotExtractionRequest::user_range(1, 2),
        &[r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>REF something</w:instrText></w:r></w:p>"#],
    )
    .expect_err("unclosed complex field must block ephemeral bookmark cross-boundary cut");

    // Same-story colliding w:id must not strip either tag.
    let collision_doc = wrap_document(
        r#"<w:p><w:bookmarkStart w:id="7" w:name="KeepMe"/><w:bookmarkStart w:id="7" w:name="_GoBack"/><w:bookmarkEnd w:id="7"/></w:p><w:p><w:r><w:t>Slot</w:t></w:r></w:p>"#,
    );
    let collision_bytes = build_zip_docx(&collision_doc, &[]);
    let collision_shell = sanitize_source_word_bytes_with_mode(
        &collision_bytes,
        SlotExtractionRequest::user_range(1, 2),
    )
    .unwrap();
    assert!(collision_shell.prefix_xml.contains("KeepMe"));
    assert!(collision_shell.prefix_xml.contains(r#"w:id="7""#));
}

#[test]
fn source_children_resolve_toc_and_story_links_without_disabling_section_cuts() {
    let doc_xml = wrap_document(concat!(
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr/></w:pPr><w:hyperlink w:anchor="_toc35"><w:r><w:t>重复标题</w:t></w:r></w:hyperlink>"#,
        r#"<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE</w:instrText><w:instrText>REF "_Toc35" \h</w:instrText><w:fldChar w:fldCharType="end"/><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
        r#"<w:p><w:bookmarkStart w:name="_Toc35" w:id="7"/><w:r><w:t>重复标题</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>"#,
        r#"<w:p><w:bookmarkStart w:name="odp2" w:id="8"/><w:r><w:t>重复标题</w:t></w:r><w:bookmarkEnd w:id="8"/></w:p>"#,
        r#"<w:p><w:fldSimple w:instr=" REF _Toc35 "/><w:hyperlink w:anchor="missing"/></w:p>"#,
    ));
    let header = r#"<w:hdr><w:p><w:fldSimple w:instr=" HYPERLINK \l &quot;_Toc35&quot; "/><w:r><w:t>{{header}}</w:t></w:r></w:p></w:hdr>"#;
    let bytes = build_zip_docx(&doc_xml, &[("word/header1.xml", header)]);
    let report = inspect_docx_body_structure_bytes(&bytes).unwrap();
    assert_eq!(report.children.len(), 5);
    assert!(report.children[1].contains_toc);
    assert!(report.children[1].has_section_break);
    assert!(report.cut_boundaries[2].allowed);
    assert_eq!(report.cut_boundaries[2].section_index_after, Some(2));
    assert_eq!(report.children[2].anchor_block_id, None);
    assert_eq!(report.children[3].anchor_block_id.as_deref(), Some("odp3"));
    assert_eq!(
        report.children[2].preview_text,
        report.children[3].preview_text
    );
    assert!(report.children.iter().all(|c| c.field_keys.is_empty()));
    assert_eq!(report.fields_summary.placeholder_keys, ["header"]);
    assert_eq!(
        report.bookmark_links[0].source_part.as_deref(),
        Some("word/header1.xml")
    );
    assert!(report.bookmark_links[1..]
        .iter()
        .all(|l| l.source_part.is_none()));
    let links: Vec<_> = report
        .bookmark_links
        .iter()
        .map(|l| (l.name.as_str(), l.source_child_idx, l.target_child_idx))
        .collect();
    assert_eq!(
        links,
        [
            ("_Toc35", None, 2),
            ("_Toc35", Some(1), 2),
            ("_Toc35", Some(4), 2)
        ]
    );
}

#[test]
fn invalid_body_markers_disable_every_cut_with_the_extraction_reason() {
    for marker in [
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
        "<w:p><w:r><w:t>Mixed {{body}} marker</w:t></w:r></w:p>",
    ] {
        let doc = wrap_document(&["<w:p/>", marker, "<w:p/>"].concat());
        let bytes = build_zip_docx(&doc, &[]);
        let report = inspect_docx_body_structure_bytes(&bytes).unwrap();
        let reason =
            sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::user_range(0, 1))
                .unwrap_err();
        assert!(reason.contains("{{body}}"));
        assert_eq!(report.cut_boundaries.len(), 4);
        for cut in report.cut_boundaries {
            assert!(!cut.allowed);
            assert_eq!(cut.disabled_reason.as_ref(), Some(&reason));
            assert!(cut.nearest_legal_cut_index.is_none());
        }
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::StyleOnly).unwrap();
    }
}

#[test]
fn header_links_and_repeated_field_keys_follow_the_actual_retained_parts() {
    let doc = wrap_document(concat!(
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="cover"/><w:footerReference w:type="default" r:id="foot"/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>"#,
        r#"<w:p><w:bookmarkStart w:id="7" w:name="Heading"/><w:r><w:t>{{shared}}</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="main"/></w:sectPr></w:pPr><w:r><w:t>End</w:t></w:r></w:p>"#,
        r#"<w:p><w:bookmarkStart w:id="8" w:name="Appendix"/><w:r><w:t>Tail</w:t></w:r><w:bookmarkEnd w:id="8"/></w:p>"#,
    ));
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="cover" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="customCoverHdr.xml"/>
        <Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
        <Relationship Id="foot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
        </Relationships>"#;
    let cover = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{shared}}</w:t></w:r><w:hyperlink w:anchor="Heading"><w:r><w:t>Heading</w:t></w:r></w:hyperlink><w:fldSimple w:instr=" REF Appendix "/></w:p></w:hdr>"#;
    let main = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{shared}}</w:t></w:r></w:p></w:hdr>"#;
    let foot = r#"<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:fldSimple w:instr=" REF Appendix "/></w:p></w:ftr>"#;
    let bytes = build_zip_docx(
        &doc,
        &[
            ("word/_rels/document.xml.rels", rels),
            ("word/customCoverHdr.xml", cover),
            ("word/header2.xml", main),
            ("word/footer1.xml", foot),
        ],
    );
    let report = inspect_docx_body_structure_bytes(&bytes).unwrap();
    assert_eq!(report.children[1].field_keys, ["shared"]);
    assert_eq!(report.header_footer_parts.len(), 3);
    let parts = &report.header_footer_parts;
    assert_eq!(parts[0].part, "word/customCoverHdr.xml");
    assert_eq!(parts[0].field_keys, ["shared"]);
    assert_eq!(parts[1].part, "word/header2.xml");
    assert_eq!(parts[1].field_keys, ["shared"]);
    assert_eq!(parts[2].part, "word/footer1.xml");
    assert!(parts[2].field_keys.is_empty());
    let links: Vec<_> = report
        .bookmark_links
        .iter()
        .map(|l| (l.source_part.as_deref(), l.target_child_idx))
        .collect();
    assert_eq!(
        links,
        [
            (Some("word/customCoverHdr.xml"), 1),
            (Some("word/customCoverHdr.xml"), 3),
            (Some("word/footer1.xml"), 3),
        ]
    );

    // Both candidates remove Heading. The first loses its custom header and
    // inherits the footer. The second retains the header and breaks its link.
    for start in [0, 1] {
        let selection = StudioZoneSelection::UserTopLevelRange {
            start_child_idx: start,
            end_child_idx_exclusive: 3,
            excluded_ranges: vec![],
        };
        let shell = sanitize_source_word_bytes_with_mode(&bytes, (&selection).into()).unwrap();
        let view = build_fixed_zone_text_view_with_context(
            &shell,
            "studio_session",
            Some("sess"),
            None,
            None,
            None,
            true,
            None,
            Some(&bytes),
            Some(&selection),
        )
        .unwrap();
        assert_eq!(view.header_footer_parts, parts[(1 - start)..]);
        assert_eq!(view.fields.len(), 1);
        assert_eq!(view.fields[0].key, "shared");
        assert_eq!(
            view.diagnostics
                .iter()
                .any(|d| d.code == "dangling_hyperlink_anchor"),
            start == 1
        );
        assert!(view
            .hf_scopes
            .iter()
            .any(|s| s.part == "word/footer1.xml" && s.link_to_previous));
    }
}

#[test]
fn fixed_paragraphs_keep_source_identity_across_exclusions_and_nested_tables() {
    let doc_xml = wrap_document(concat!(
        r#"<w:sdt><w:sdtContent><w:p><w:r><w:t>Leading</w:t></w:r></w:p></w:sdtContent></w:sdt>"#,
        r#"<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Hide</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>First</w:t></w:r></w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>____</w:t></w:r></w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>____</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        r#"<w:p><w:r><w:t>{{last}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        r#"<w:p><w:r><w:t>Last</w:t></w:r></w:p>"#,
    ));
    let bytes = build_zip_docx(&doc_xml, &[]);
    let report = inspect_docx_body_structure_bytes(&bytes).unwrap();
    assert_eq!(report.children.len(), 5);
    assert_eq!(report.children[3].field_keys, ["last"]);
    assert_eq!(report.children[3].preview_text, "____ ____ {{last}}");
    for (idx, zone) in [(2, "suffix"), (4, "prefix")] {
        let selection = StudioZoneSelection::UserTopLevelRange {
            start_child_idx: idx,
            end_child_idx_exclusive: idx + 1,
            excluded_ranges: vec![BodyChildRange {
                start_child_idx: 1,
                end_child_idx_exclusive: 2,
            }],
        };
        let shell = sanitize_source_word_bytes_with_mode(&bytes, (&selection).into()).unwrap();
        let view = build_fixed_zone_text_view_with_context(
            &shell,
            "studio_session",
            Some("sess"),
            None,
            None,
            None,
            true,
            None,
            Some(&bytes),
            Some(&selection),
        )
        .unwrap();
        let paras = &view.paragraphs;
        assert_eq!(paras.len(), 5);
        assert_eq!(paras[0].source_child_idx, Some(0));
        assert_eq!(paras[0].anchor_block_id, None);
        let cells: Vec<_> = paras.iter().filter(|p| p.in_table_cell).collect();
        assert_eq!(cells.len(), 3);
        for cell in cells {
            assert_eq!(cell.zone, zone);
            assert_eq!(cell.source_child_idx, Some(3));
            assert_eq!(cell.anchor_block_id.as_deref(), Some("odp2"));
        }
    }
}

#[test]
fn inspect_docx_body_structure_aligns_odp_skips_sdt_detects_real_toc_and_cut_reasons() {
    let doc_xml = wrap_document(concat!(
        // child 0: sdt (NO odp increment!)
        r#"<w:sdt><w:sdtContent><w:p><w:r><w:t>SDT Banner</w:t></w:r></w:p></w:sdtContent></w:sdt>"#,
        // child 1: Cover paragraph with inline sectPr AND cross-boundary _GoBack + cross-boundary KeepBm
        r#"<w:p><w:pPr><w:pStyle w:val="Title"/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:bookmarkStart w:id="1" w:name="_GoBack"/><w:r><w:t>Annual Report {{client_name}}</w:t></w:r></w:p>"#,
        // child 2 & 3: Real complex TOC field (plus ending _GoBack id=1)
        r#"<w:p><w:bookmarkEnd w:id="1"/><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1. Intro</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>End TOC</w:t></w:r></w:p>"#,
        // child 4: Heading 1 saying literal "TOC overview" (MUST NOT trigger StaleToc!) + DOCPROPERTY
        r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:bookmarkStart w:id="2" w:name="KeepCross"/><w:r><w:t>TOC overview</w:t></w:r><w:fldSimple w:instr=" DOCPROPERTY ContractNo "/></w:p>"#,
        // child 5: Table closing KeepCross
        r#"<w:tbl><w:tr><w:tc><w:p><w:bookmarkEnd w:id="2"/><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#
    ));
    let bytes = build_zip_docx(&doc_xml, &[]);
    let report = inspect_docx_body_structure_bytes(&bytes).unwrap();

    assert_eq!(report.total_top_level_children, 6);
    assert_eq!(report.children.len(), 6);
    assert_eq!(report.children[0].kind, DocxBodyChildKind::Other);
    assert_eq!(report.children[0].anchor_block_id, None);
    assert_eq!(report.children[0].preview_text, "SDT Banner");
    assert_eq!(report.children[1].field_keys, ["client_name"]);
    assert_eq!(report.children[1].section_index, 1);
    assert!(report.children[1].has_section_break);
    assert_eq!(report.children[2].section_index, 2);
    assert!(report.children[2..4].iter().all(|child| child.contains_toc));
    assert_eq!(report.children[3].anchor_block_id, None);
    assert_eq!(report.children[4].anchor_block_id.as_deref(), Some("odp3"));
    assert!(!report.children[4].contains_toc);
    assert_eq!(report.children[4].field_keys, ["ContractNo"]);
    assert_eq!(report.children[5].kind, DocxBodyChildKind::Table);
    assert_eq!(report.children[5].preview_text, "Cell");
    assert!(report.cut_boundaries[0].allowed);
    // Cut 2 is between child 1 (_GoBack id=1) and child 2 -> _GoBack unreferenced so cut 2 IS allowed!
    assert!(report.cut_boundaries[2].allowed);
    // Cut 3 is inside multi-paragraph TOC complex field -> MUST be disabled!
    assert!(!report.cut_boundaries[3].allowed);
    assert!(report.cut_boundaries[3]
        .disabled_reason
        .as_deref()
        .unwrap()
        .contains("复杂域"));
    // Cut 5 cuts KeepCross bookmark between child 4 and child 5 -> MUST be disabled!
    assert!(!report.cut_boundaries[5].allowed);
    assert!(report.cut_boundaries[5]
        .disabled_reason
        .as_deref()
        .unwrap()
        .contains("KeepCross"));

    // Only 1 real TOC spanning children [2, 4); literal "TOC overview" in child 4 must NOT trigger!
    assert_eq!(report.toc_notices.len(), 1);
    assert_eq!(report.toc_notices[0].code, "StaleToc");
    assert_eq!(report.toc_notices[0].range.start_child_idx, 2);
    assert_eq!(report.toc_notices[0].range.end_child_idx_exclusive, 4);

    // odp<n> skips child 0 (<w:sdt>), so child 1 -> odp0, child 2..3 (TOC) -> odp1, child 4 -> odp3, child 5 (<w:tbl>) -> odp4!
    assert_eq!(
        report.cut_boundaries[0].anchor_block_id.as_deref(),
        Some("odp0")
    );
    assert_eq!(
        report.cut_boundaries[1].anchor_block_id.as_deref(),
        Some("odp0")
    );
    assert_eq!(
        report.cut_boundaries[4].anchor_block_id.as_deref(),
        Some("odp3")
    );
    assert_eq!(
        report.cut_boundaries[5].anchor_block_id.as_deref(),
        Some("odp4")
    );
    assert_eq!(report.cut_boundaries[6].anchor_block_id, None);
    let toc_group = report.groups.iter().find(|g| g.contains_toc).unwrap();
    assert_eq!(toc_group.anchor_block_id.as_deref(), Some("odp1"));
    let h1_group = report
        .groups
        .iter()
        .find(|g| g.heading_level == Some(1))
        .unwrap();
    assert_eq!(h1_group.anchor_block_id.as_deref(), Some("odp3"));

    // Trailing inline sectPr paragraph stays at end of cover group so IndependentPage flows naturally.
    assert!(report.groups[0].has_section_break);
    assert_eq!(report.groups[0].range.end_child_idx_exclusive, 2);

    // Fields summary detects {{client_name}} & DOCPROPERTY ContractNo.
    assert!(report
        .fields_summary
        .placeholder_keys
        .contains(&"client_name".to_string()));
    assert!(report
        .fields_summary
        .docproperty_keys
        .contains(&"ContractNo".to_string()));

    // Encrypted OLE2 rejection.
    let mut ole = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    ole.resize(64, 0);
    let enc_err = inspect_docx_body_structure_bytes(&ole).unwrap_err();
    assert!(enc_err.contains("[ENCRYPTED_DOCX]"));
}

#[test]
fn test_od_header_footer_and_rel_target_paths_preserved_by_sanitizer_and_body_structure() {
    use super::sanitizer::sanitize_dotx_bytes;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>Body text</w:t></w:r></w:p>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rIdOd1"/>
      <w:headerReference w:type="first" r:id="rIdCustomHdr"/>
      <w:footerReference w:type="default" r:id="rIdOd2"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdOd1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="odHeader1.xml"/>
  <Relationship Id="rIdCustomHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="customCoverHdr.xml"/>
  <Relationship Id="rIdOd2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="odFooter1.xml"/>
</Relationships>"#;
    let od_hdr = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/><w:p><w:r><w:t>Baked Header</w:t></w:r></w:p></w:hdr>"#;
    let custom_hdr = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Custom Header</w:t></w:r></w:p></w:hdr>"#;
    let od_ftr = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Baked Footer</w:t></w:r></w:p></w:ftr>"#;

    let archive = build_zip_docx(
        doc_xml,
        &[
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/odHeader1.xml", od_hdr),
            ("word/customCoverHdr.xml", custom_hdr),
            ("word/odFooter1.xml", od_ftr),
        ],
    );

    let sanitized = sanitize_dotx_bytes(&archive).expect("sanitize baked odHeader/odFooter dotx");
    assert!(sanitized.headers.contains_key("word/odHeader1.xml"));
    assert!(sanitized.headers.contains_key("word/customCoverHdr.xml"));
    assert!(sanitized.footers.contains_key("word/odFooter1.xml"));
    assert!(!sanitized.headers["word/odHeader1.xml"].contains("_GoBack"));

    // Body structure inspection also scans word/odHeader* and word/odFooter* bookmarks cleanly.
    let report = inspect_docx_body_structure_bytes(&archive).expect("inspect body structure");
    assert!(report.total_top_level_children >= 1);
}

#[test]
fn excluded_sect_pr_segment_inherits_margins_pg_sz_hf_and_pg_num_restart_for_kept_zones_and_slot() {
    let hdr1 = r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>SEC1_HDR</w:t></w:r></w:p></w:hdr>"#;
    let ftr1 = r#"<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>SEC1_FTR</w:t></w:r></w:p></w:ftr>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>"#;

    // Case 1: Excluded non-trailing prefix [0..1) holds full sectPr (margins, pgSz, HF, pgNumType restart),
    // kept fixed child 1 has minimal sectPr (only w:type nextPage), and body slot [2..3) has bare trailing sectPr.
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1800" w:right="1600" w:bottom="1800" w:left="1600" w:header="720" w:footer="720" w:gutter="0"/><w:pgNumType w:fmt="decimal" w:start="1"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_PREFACE</w:t></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>KEPT_FIXED_INTRO</w:t></w:r></w:p>
    <w:p><w:r><w:t>BODY_PROSE</w:t></w:r></w:p>
    <w:sectPr><w:type w:val="nextPage"/></w:sectPr>
  </w:body>
</w:document>"#;

    let archive = build_zip_docx(
        doc_xml,
        &[
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/header1.xml", hdr1),
            ("word/footer1.xml", ftr1),
        ],
    );

    let shell = sanitize_source_word_bytes_with_mode(
        &archive,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 3,
            excluded_ranges: vec![crate::models::BodyChildRange {
                start_child_idx: 0,
                end_child_idx_exclusive: 1,
            }],
        },
    )
    .expect("excluded prefix sectPr inheritance");

    assert!(!shell.prefix_xml.contains("EXCLUDED_PREFACE"));
    assert!(shell.prefix_xml.contains("KEPT_FIXED_INTRO"));
    assert!(shell.prefix_xml.contains(r#"r:id="rIdH1""#));
    assert!(shell.prefix_xml.contains(r#"r:id="rIdF1""#));
    assert!(shell.prefix_xml.contains(r#"w:w="12240""#));
    assert!(shell.prefix_xml.contains(r#"w:top="1800""#));
    assert!(shell.prefix_xml.contains(r#"w:start="1""#));

    // Verify strict CT_SectPr child order on inherited prefix sectPr:
    // headerReference -> footerReference -> type -> pgSz -> pgMar -> pgNumType
    let p_hdr = shell.prefix_xml.find("w:headerReference").unwrap();
    let p_ftr = shell.prefix_xml.find("w:footerReference").unwrap();
    let p_type = shell.prefix_xml.find("<w:type").unwrap();
    let p_sz = shell.prefix_xml.find("<w:pgSz").unwrap();
    let p_mar = shell.prefix_xml.find("<w:pgMar").unwrap();
    let p_num = shell.prefix_xml.find("<w:pgNumType").unwrap();
    assert!(p_hdr < p_ftr && p_ftr < p_type && p_type < p_sz && p_sz < p_mar && p_mar < p_num);

    // Case 2: Excluded prefix directly precedes body slot (no kept prefix), trailing sectPr is bare ->
    // slot_sect_pr_xml and sect_pr_xml inherit margins, pgSz, HF, and pgNumType restart!
    let doc_direct_slot = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="16838" w:h="11906"/><w:pgMar w:top="2100" w:right="1500" w:bottom="2100" w:left="1500"/><w:pgNumType w:fmt="upperRoman" w:start="3"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_SEC</w:t></w:r></w:p>
    <w:p><w:r><w:t>BODY_PROSE</w:t></w:r></w:p>
    <w:sectPr/>
  </w:body>
</w:document>"#;
    let archive2 = build_zip_docx(
        doc_direct_slot,
        &[
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/header1.xml", hdr1),
        ],
    );
    let shell2 = sanitize_source_word_bytes_with_mode(
        &archive2,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
            excluded_ranges: vec![crate::models::BodyChildRange {
                start_child_idx: 0,
                end_child_idx_exclusive: 1,
            }],
        },
    )
    .expect("slot inherits from preceding excluded sectPr");
    assert!(shell2.slot_sect_pr_xml.contains(r#"r:id="rIdH1""#));
    assert!(shell2.slot_sect_pr_xml.contains(r#"w:w="16838""#));
    assert!(shell2.slot_sect_pr_xml.contains(r#"w:top="2100""#));
    assert!(shell2.slot_sect_pr_xml.contains(r#"w:start="3""#));
    assert!(shell2.sect_pr_xml.contains(r#"w:top="2100""#));
    assert!(shell2.headers.contains_key("word/header1.xml"));
}

#[test]
fn inspect_body_structure_emits_section_semantics_sdt_toc_and_natural_cut_diagnostics() {
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Title"/><w:sectPr><w:headerReference w:type="default" r:id="rIdCover"/><w:pgNumType w:fmt="upperRoman" w:start="1"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>
    <w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:t>1. Intro .... 1</w:t></w:r></w:p></w:sdtContent></w:sdt>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:bookmarkStart w:id="10" w:name="TblBm"/><w:r><w:t>Ch1</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:bookmarkEnd w:id="10"/><w:r><w:t>TblCell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.com" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Link Part 1</w:t></w:r></w:p>
    <w:p><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>Link Part 2</w:t></w:r></w:p>
    <w:sectPr><w:headerReference w:type="default" r:id="rIdBody"/><w:footerReference w:type="default" r:id="rIdBodyFtr"/><w:pgNumType w:fmt="decimal" w:start="1"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let bytes = build_zip_docx(doc_xml, &[]);
    let report = inspect_docx_body_structure_bytes(&bytes).unwrap();

    // 1. SDT TOC detection + DocxTocNotice recommendation & static warning
    assert_eq!(report.contains_toc, Some(true));
    assert_eq!(report.toc_notices.len(), 1);
    assert_eq!(report.toc_notices[0].code, "StaleToc");
    assert_eq!(
        report.toc_notices[0].default_action.as_deref(),
        Some("convert_dynamic")
    );
    assert_eq!(
        report.toc_notices[0].static_warning.as_deref(),
        Some("静态目录页码不会随新文档更新")
    );
    assert!(report.groups[1].contains_toc);

    // 2. <w:sectPr> section semantics on groups & boundaries (with zero middle-dot)
    assert_eq!(report.groups[0].section_index, Some(1));
    assert_eq!(report.groups[0].section_break_after, Some(true));
    assert_eq!(
        report.groups[0].page_number_format.as_deref(),
        Some("upperRoman")
    );
    assert_eq!(report.groups[0].page_number_restart, Some(1));

    let sec_boundary = &report.cut_boundaries[1];
    assert!(sec_boundary.allowed);
    assert_eq!(sec_boundary.section_break_at_boundary, Some(true));
    assert_eq!(sec_boundary.section_index_after, Some(2));
    assert_eq!(sec_boundary.page_number_format.as_deref(), Some("decimal"));
    assert_eq!(sec_boundary.page_number_restart, Some(1));
    assert_eq!(sec_boundary.header_footer_changed, Some(true));
    let summary = sec_boundary.section_change_summary.as_deref().unwrap();
    assert!(summary.contains("页码重启"));
    assert!(summary.contains("独立页眉页脚"));
    assert!(!summary.contains('·'));

    // 3. Natural-language cut constraints + nearestLegalCutIndex
    // Cut 3 is between child 2 and child 3 (table) crossed by TblBm -> 表格需整体保留
    assert!(!report.cut_boundaries[3].allowed);
    assert!(report.cut_boundaries[3]
        .disabled_reason
        .as_deref()
        .unwrap()
        .contains("表格需整体保留"));
    assert_eq!(report.cut_boundaries[3].nearest_legal_cut_index, Some(2));

    // Cut 5 is inside multi-paragraph HYPERLINK complex field -> 跨超链接不可拆
    assert!(!report.cut_boundaries[5].allowed);
    assert!(report.cut_boundaries[5]
        .disabled_reason
        .as_deref()
        .unwrap()
        .contains("跨超链接不可拆"));
    assert_eq!(report.cut_boundaries[5].nearest_legal_cut_index, Some(4));

    // 4. Single continuous body constraint still rejects overlapping excluded range
    let err = extract_body_regions_with_stories(
        doc_xml,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 6,
            excluded_ranges: vec![crate::models::BodyChildRange {
                start_child_idx: 3,
                end_child_idx_exclusive: 4,
            }],
        },
        &[],
    )
    .unwrap_err();
    assert_eq!(err, "当前版本支持单一连续正文区，多正文区将在后续版本开放");
}
