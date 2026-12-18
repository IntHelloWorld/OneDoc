use super::*;
use crate::template_pkg::inspect_docx_body_structure_bytes;
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, ZipWriter};

fn archive(document: &str, parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, xml) in std::iter::once(("word/document.xml", document)).chain(parts.iter().copied())
    {
        zip.start_file(path, SimpleFileOptions::default()).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn document(body: &str, parts: &[(&str, &str)]) -> Vec<u8> {
    let xml = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>{body}</w:body></w:document>"#
    );
    archive(&xml, parts)
}

fn request(target: SourceFormatTarget) -> SourceFormatRequest {
    SourceFormatRequest {
        session_id: "test-1".into(),
        target,
        paragraph_index: None,
        run_index: None,
    }
}

fn body(child_idx: usize) -> SourceFormatRequest {
    request(SourceFormatTarget::Body { child_idx })
}

fn hf(section_index: usize, zone: &str, variant: &str) -> SourceFormatRequest {
    request(SourceFormatTarget::HeaderFooter {
        section_index,
        zone: zone.into(),
        variant: variant.into(),
    })
}

#[test]
fn original_child_and_run_indices_do_not_depend_on_excerpt_or_anchor() {
    let para = concat!(
        r#"<w:p><w:pPr><w:rPr><w:b/></w:rPr></w:pPr>"#,
        r#"<w:r><w:rPr><w:sz w:val="43"/></w:rPr><w:t>同名&amp;A</w:t></w:r>"#,
        r#"<w:hyperlink w:anchor="target"><w:r><w:rPr><w:sz w:val="27"/></w:rPr><w:t>同名&amp;A</w:t></w:r></w:hyperlink></w:p>"#,
    );
    let bytes = document(
        &[
            r#"<w:sdt><w:sdtContent><w:p/></w:sdtContent></w:sdt>"#,
            r#"<w:p><w:pPr><w:sectPr><w:docGrid w:linePitch="222"/></w:sectPr></w:pPr></w:p>"#,
            para,
            r#"<w:sectPr><w:docGrid w:linePitch="333"/></w:sectPr>"#,
        ]
        .concat(),
        &[],
    );
    let original = bytes.clone();
    let mut req = body(2);
    let all = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(all.report.part, "word/document.xml");
    assert_eq!(all.report.section_index, 2);
    assert_eq!(all.report.child_idx, Some(2));
    assert_eq!(all.report.run_index, None);
    assert!(!all.report.locked);
    assert_eq!(all.paragraph_xml, para);
    assert_eq!(all.run_xml.len(), 2);
    assert_eq!(all.report.runs[0].excerpt, "同名&A");
    assert_eq!(all.report.runs[1].excerpt, "同名&A");
    assert!(all.section_xml.unwrap().contains("333"));
    req.run_index = Some(1);
    let explicit = inspect_source_location(&bytes, &req).unwrap();
    assert!(explicit.report.locked);
    assert_eq!(explicit.report.run_index, Some(1));
    assert!(explicit.run_xml[1].contains(r#"w:val="27""#));
    assert!(!explicit.run_xml[1].contains("hyperlink"));
    assert!(explicit.report.properties.is_empty());
    assert_eq!(bytes, original);
}

#[test]
fn cell_path_and_style_follow_the_selected_nested_cell_including_empty_paragraphs() {
    let bytes = document(
        concat!(
            r#"<w:tbl><w:tblPr><w:tblStyle w:val="Outer"/></w:tblPr>"#,
            "<w:tr><w:tc><w:p/></w:tc></w:tr>",
            r#"<w:tr><w:tc><w:p/></w:tc><w:tc><w:tbl><w:tblPr><w:tblStyle w:val="Inner"/></w:tblPr>"#,
            "<w:tr><w:tc><w:p><w:r><w:t>____</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
            "<w:p><w:r><w:t>____</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
        ),
        &[],
    );
    let mut req = body(0);
    let empty = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(empty.report.paragraph_index, 0);
    assert_eq!(empty.paragraph_xml, "<w:p/>");
    assert_eq!(empty.table_style.as_deref(), Some("Outer"));
    assert!(empty.run_xml.is_empty());
    assert!(empty.section_xml.is_none());
    req.paragraph_index = Some(2);
    let nested = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(nested.report.paragraphs.len(), 4);
    assert_eq!(nested.table_style.as_deref(), Some("Inner"));
    let path: Vec<_> = nested.report.paragraphs[2]
        .cell_path
        .iter()
        .map(|c| (c.row, c.column))
        .collect();
    assert_eq!(path, [(1, 1), (0, 0)]);
    assert_eq!(nested.report.paragraphs[3].cell_path.len(), 1);
    req.paragraph_index = Some(3);
    let outer = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(outer.table_style.as_deref(), Some("Outer"));
}

#[test]
fn textboxes_are_separate_paragraphs_and_drawing_runs_do_not_shift_word_indices() {
    let bytes = document(
        concat!(
            "<w:p><w:r><w:drawing><a:p><a:r><a:t>Chart</a:t></a:r></a:p>",
            "<w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent>",
            "</w:drawing></w:r><w:r><w:t>Body</w:t></w:r></w:p>",
        ),
        &[],
    );
    let mut req = body(0);
    let context = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(context.report.paragraphs.len(), 2);
    assert_eq!(context.report.paragraphs[0].excerpt, "Body");
    assert_eq!(context.report.paragraphs[1].excerpt, "Box");
    assert_eq!(context.report.runs.len(), 2);
    assert_eq!(context.report.runs[1].excerpt, "Body");
    req.paragraph_index = Some(1);
    let textbox = inspect_source_location(&bytes, &req).unwrap();
    assert_eq!(textbox.run_xml, ["<w:r><w:t>Box</w:t></w:r>"]);
}

const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="head" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="sharedCover.xml"/>
    <Relationship Id="even" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>
</Relationships>"#;
const HEAD: &str =
    "<w:hdr><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Head</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:hdr>";

#[test]
fn selected_section_and_structure_tree_use_only_resolved_active_source_stories() {
    let bytes = document(
        concat!(
            r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="head"/><w:footerReference w:type="even" r:id="even"/></w:sectPr></w:pPr></w:p>"#,
            r#"<w:p/><w:sectPr><w:docGrid w:linePitch="379"/></w:sectPr>"#,
        ),
        &[
            ("word/_rels/document.xml.rels", RELS),
            ("word/sharedCover.xml", HEAD),
            (
                "word/settings.xml",
                "<w:settings><w:evenAndOddHeaders/></w:settings>",
            ),
            ("word/header1.xml", "<w:hdr><w:p/></w:hdr>"),
            (
                "word/footer2.xml",
                "<w:ftr><w:p><w:r><w:t>Foot</w:t></w:r></w:p></w:ftr>",
            ),
        ],
    );
    let tree = inspect_docx_body_structure_bytes(&bytes).unwrap();
    let scopes = &tree.header_footer_scopes;
    assert_eq!(scopes.len(), 4);
    assert!(scopes.iter().all(|s| s.part != "word/header1.xml"));
    let shared = scopes
        .iter()
        .find(|s| s.section_index == 2 && s.zone == "header")
        .unwrap();
    assert!(shared.link_to_previous && shared.locked);
    assert_eq!(shared.anchor_block_id.as_deref(), Some("odp1"));
    let location = inspect_source_location(&bytes, &hf(2, "header", "default")).unwrap();
    assert_eq!(location.report.part, shared.part);
    assert_eq!(location.report.section_index, 2);
    assert_eq!(location.report.shared_sections, [1, 2]);
    assert!(location.report.locked);
    assert!(location.section_xml.unwrap().contains("379"));
    assert_eq!(location.report.runs[0].excerpt, "Head");
    let footer = inspect_source_location(&bytes, &hf(2, "footer", "even")).unwrap();
    assert_eq!(footer.report.runs[0].excerpt, "Foot");
    assert!(!footer.report.locked);
    let wire = serde_json::to_value(&tree).unwrap();
    assert_eq!(
        wire["headerFooterScopes"][0]["syncSectionIndices"],
        serde_json::json!([1, 2])
    );
    assert!(!serde_json::to_string(&location.report)
        .unwrap()
        .contains(":null"));
}

#[test]
fn even_stories_use_the_relationship_settings_part_instead_of_an_orphan() {
    let rels = RELS.replace(
        "</Relationships>",
        r#"<Relationship Id="options" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="custom/options.xml"/></Relationships>"#,
    );
    let enabled = "<w:settings><w:evenAndOddHeaders/></w:settings>";
    let disabled = r#"<w:settings><w:evenAndOddHeaders w:val="off"/></w:settings>"#;
    for (actual, orphan, active) in [(enabled, disabled, true), (disabled, enabled, false)] {
        let bytes = document(
            r#"<w:p/><w:sectPr><w:footerReference w:type="even" r:id="even"/></w:sectPr>"#,
            &[
                ("word/_rels/document.xml.rels", &rels),
                ("word/settings.xml", orphan),
                ("word/custom/options.xml", actual),
                ("word/footer2.xml", "<w:ftr><w:p/></w:ftr>"),
            ],
        );
        let tree = inspect_docx_body_structure_bytes(&bytes).unwrap();
        let story = inspect_source_location(&bytes, &hf(1, "footer", "even")).unwrap();
        assert_eq!(tree.header_footer_scopes.len(), usize::from(active));
        assert_eq!(
            story.report.part,
            if active { "word/footer2.xml" } else { "" }
        );
    }
}

#[test]
fn unresolved_same_slot_references_stop_inheritance_without_guessing_stories() {
    let bytes = document(
        concat!(
            r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="head"/><w:headerReference w:type="first" r:id="head"/></w:sectPr></w:pPr></w:p>"#,
            r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="missing"/><w:titlePg/></w:sectPr></w:pPr></w:p>"#,
            r#"<w:p/><w:sectPr><w:headerReference w:type="default" r:id="head"/><w:headerReference w:type="default" r:id="head"/></w:sectPr>"#,
        ),
        &[
            ("word/_rels/document.xml.rels", RELS),
            ("word/sharedCover.xml", HEAD),
        ],
    );
    for req in [
        hf(1, "header", "first"),
        hf(2, "header", "default"),
        hf(3, "header", "default"),
    ] {
        let missing = inspect_source_location(&bytes, &req).unwrap();
        assert!(missing.report.part.is_empty());
        assert!(missing.report.paragraphs.is_empty());
        assert!(!missing.report.warnings.is_empty());
    }
    let first = inspect_source_location(&bytes, &hf(2, "header", "first")).unwrap();
    assert_eq!(first.report.part, "word/sharedCover.xml");
    assert_eq!(first.report.shared_sections, [1, 2]);
}

#[test]
fn field_markers_and_cached_text_across_body_children_remain_protected() {
    let bytes = document(
        concat!(
            r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>Cached</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>Plain</w:t></w:r></w:p>"#,
        ),
        &[],
    );
    for (index, locked) in [(0, true), (1, true), (2, false)] {
        assert_eq!(
            inspect_source_location(&bytes, &body(index))
                .unwrap()
                .report
                .locked,
            locked
        );
    }
}

#[test]
fn missing_paragraphs_are_reported_and_invalid_requests_fail_explicitly() {
    let bytes = document(
        r#"<w:bookmarkStart w:id="3" w:name="Start"/><w:p/><w:bookmarkEnd w:id="3"/>"#,
        &[],
    );
    let missing = inspect_source_location(&bytes, &body(0)).unwrap();
    assert!(missing.report.paragraphs.is_empty());
    assert!(!missing.report.warnings.is_empty());
    for req in [
        body(3),
        SourceFormatRequest {
            paragraph_index: Some(1),
            ..body(1)
        },
        SourceFormatRequest {
            run_index: Some(0),
            ..body(1)
        },
        hf(0, "header", "default"),
        hf(1, "word/document.xml", "default"),
        hf(1, "footer", "odd"),
    ] {
        assert!(inspect_source_location(&bytes, &req).is_err());
    }
    assert!(inspect_source_location(b"not a ZIP", &body(0)).is_err());
    for broken in [
        "<w:document><w:body><w:p/>",
        "<!DOCTYPE x><w:document><w:body/></w:document>",
        "<w:document><w:body><w:p><w:t>&xx;</w:t></w:p></w:body></w:document>",
    ] {
        assert!(inspect_source_location(&archive(broken, &[]), &body(0)).is_err());
    }
}
