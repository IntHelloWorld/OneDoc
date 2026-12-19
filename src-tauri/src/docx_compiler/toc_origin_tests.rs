use super::*;
use crate::docx_compiler::body_emitter::{BlockEmissionSpan, BodyZoneRanges, EmissionLedger};
use crate::docx_compiler::bookmarks::inject_preview_bookmarks_into_doc_xml;

const BREAK: &str = "<w:p><w:pPr><w:sectPr/></w:pPr></w:p>";
const RESTART: &str = r#"<w:sectPr><w:pgNumType w:start="7"/></w:sectPr>"#;
const CONTINUE: &str =
    r#"<w:sectPr><w:type w:val="continuous"/><w:pgNumType w:fmt="decimal"/></w:sectPr>"#;

#[test]
fn section_probe_and_destination_straddle_a_leading_page_break() {
    let xml = format!(
        r#"<w:document><w:body>{BREAK}<w:p><w:pPr/><w:r><w:br w:type="page"/></w:r><w:r><w:t>Title</w:t></w:r></w:p>{RESTART}</w:body></w:document>"#
    );
    let targets = BTreeMap::from([(1, "live".to_string())]);
    let mut origins = BTreeMap::new();
    let pages = linked_origins(
        xml.as_bytes(),
        &targets,
        [("row".into(), 1)].into_iter(),
        Some(&mut origins),
    )
    .unwrap();
    assert_eq!(pages[0].physical_origin.as_ref(), Some(&origins[&1]));
    let (out, _) =
        crate::docx_compiler::bookmarks::inject_toc_targets(xml.as_bytes(), &targets, &origins, 1)
            .unwrap();
    let out = String::from_utf8(out).unwrap();
    let page_break = out.find("<w:br").unwrap();
    assert!(out.find(&origins[&1]).unwrap() < page_break);
    assert!(out.find(r#"w:name="live""#).unwrap() > page_break);
    assert!(out.find(r#"w:name="live""#).unwrap() < out.find("Title").unwrap());
}

#[test]
fn follows_continued_numbering_back_to_the_last_real_restart() {
    let mut prefix = vec![
        BREAK.to_string(),
        r#"<w:bookmarkStart w:id="1" w:name="a"/>"#.to_string(),
        "<w:p/>".to_string(),
        r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#.to_string(),
        format!("<w:p><w:pPr>{RESTART}</w:pPr></w:p>"),
        "<w:p/>".to_string(),
    ];
    assert!(matches!(
        resolve_origin(&prefix, CONTINUE).unwrap(),
        NativeTocOrigin::Retained {
            child: 2,
            start: 7,
            ..
        }
    ));
    assert!(matches!(
        resolve_origin(&prefix, RESTART).unwrap(),
        NativeTocOrigin::Retained {
            child: 5,
            start: 7,
            ..
        }
    ));
    prefix.pop();
    assert_eq!(
        resolve_origin(&prefix, RESTART).unwrap(),
        NativeTocOrigin::Editable(7)
    );
    prefix.remove(0);
    assert_eq!(
        resolve_origin(&prefix, CONTINUE).unwrap(),
        NativeTocOrigin::Document(7)
    );
}

#[test]
fn page_breaks_and_tracked_properties_do_not_start_new_sections() {
    let prefix = vec![r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#.to_string()];
    assert_eq!(
        resolve_origin(&prefix, RESTART).unwrap(),
        NativeTocOrigin::Document(7)
    );
    let history = format!("<w:sectPr><w:sectPrChange>{RESTART}</w:sectPrChange></w:sectPr>");
    assert_eq!(
        resolve_origin(&prefix, &history).unwrap(),
        NativeTocOrigin::Document(1)
    );
    assert!(resolve_origin(
        &prefix,
        r#"<w:sectPr><w:pgNumType w:start="x"/></w:sectPr>"#
    )
    .is_err());
    assert_eq!(
        resolve_origin(&[BREAK.into(), "<w:p/>".into()], CONTINUE).unwrap(),
        NativeTocOrigin::Document(1)
    );
}

#[test]
fn locates_live_section_breaks_inside_controls_and_ignores_other_stories() {
    let control = format!("<w:sdt><w:sdtContent>{BREAK}</w:sdtContent></w:sdt>");
    let prefix = vec![
        BREAK.to_string(),
        "<w:p/>".to_string(),
        control,
        "<w:p/>".to_string(),
        format!("<w:tbl><w:tr><w:tc>{BREAK}</w:tc></w:tr></w:tbl>"),
        format!("<w:p><w:r><w:txbxContent>{BREAK}</w:txbxContent></w:r></w:p>"),
        format!("<w:p><w:pPr><w:pPrChange>{BREAK}</w:pPrChange></w:pPr></w:p>"),
    ];
    assert!(matches!(
        resolve_origin(&prefix, RESTART).unwrap(),
        NativeTocOrigin::Retained {
            child: 3,
            start: 7,
            ..
        }
    ));
    let ambiguous = format!("<w:sdt><w:sdtContent>{BREAK}<w:p/></w:sdtContent></w:sdt>");
    assert!(resolve_origin(&[ambiguous, "<w:p/>".into()], RESTART).is_err());
}

fn staged_xml(child: &str, origin: Option<(usize, &str)>) -> Result<String, String> {
    let ledger = EmissionLedger {
        zones: BodyZoneRanges {
            prefix_range: 0..2,
            editable_range: 2..3,
            suffix_range: 3..3,
        },
        spans: vec![BlockEmissionSpan {
            block_id: "h".to_string(),
            kind: "heading".to_string(),
            elem_range: 2..3,
            anchor_elem: Some(2),
        }],
    };
    let xml = format!("<w:document><w:body>{BREAK}{child}<w:p/></w:body></w:document>");
    let bytes = inject_preview_bookmarks_into_doc_xml(xml.as_bytes(), &ledger, 17, origin)?;
    Ok(String::from_utf8(bytes).unwrap())
}

#[test]
fn only_probe_mode_adds_a_single_paired_marker_in_the_first_table_cell() {
    let name = block_bookmark_name("test-origin");
    let table =
        "<w:tbl><w:tr><w:tc><w:p><w:pPr/><w:r/></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    let preview = staged_xml(table, None).unwrap();
    assert!(!preview.contains(&name));
    assert!(preview.contains(table));
    let measured = staged_xml(table, Some((1, &name))).unwrap();
    let pair = format!(r#"<w:bookmarkStart w:id="17" w:name="{name}"/><w:bookmarkEnd w:id="17"/>"#);
    assert!(measured.contains(&format!("<w:tc><w:p><w:pPr/>{pair}<w:r/>")));
    assert_eq!(measured.matches(&name).count(), 1);
    assert!(measured.contains(&block_bookmark_name("h")));
    assert_eq!(
        measured.matches("w:bookmarkStart").count(),
        measured.matches("w:bookmarkEnd").count()
    );
}

#[test]
fn refuses_unsafe_placement_or_existing_bookmark_collision() {
    let name = block_bookmark_name("test-origin");
    let existing = format!(
        r#"<w:p><w:bookmarkStart w:id="1" w:name="{name}"/><w:bookmarkEnd w:id="1"/></w:p>"#
    );
    assert!(staged_xml(&existing, Some((1, &name))).is_err());
    assert!(staged_xml("<w:tbl/>", Some((1, &name))).is_err());
    assert!(staged_xml("<w:p/>", Some((2, &name))).is_err());
    assert!(staged_xml("<w:p/>", Some((1, &block_bookmark_name("h")))).is_err());
}
