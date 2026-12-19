use super::super::ooxml_patch::scan_shell_max_ids;
use super::super::*;
use super::helpers::{assert_all_xml_valid, read_zip_string, write_test_dotx, TINY_PNG_B64};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_modern_report;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use zip::{CompressionMethod, ZipArchive};

#[derive(Debug, Clone)]
struct RecordedBookmark {
    name: String,
    id: String,
    pos: usize,
    inside_field: bool,
    table_row: Option<usize>,
    after_ppr: bool,
}

fn scan_doc_xml_bookmarks(doc_xml: &str) -> Vec<RecordedBookmark> {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();
    let mut field_depth = 0usize;
    let mut tbl_depth = 0usize;
    let mut tr_depth = 0usize;
    let mut next_tr_idx = 0usize;
    let mut cur_tr_idx = 0usize;
    let mut seen_ppr_end = false;
    let mut out = Vec::new();

    loop {
        let pos = reader.buffer_position() as usize;
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"fldChar" {
                    if let Some(t) = attr_val(e, "w:fldCharType") {
                        match t.trim() {
                            "begin" => field_depth += 1,
                            "end" => field_depth = field_depth.saturating_sub(1),
                            _ => {}
                        }
                    }
                } else if local == b"p" {
                    seen_ppr_end = false;
                } else if local == b"tbl" {
                    tbl_depth += 1;
                    if tbl_depth == 1 {
                        next_tr_idx = 0;
                    }
                } else if local == b"tr" && tbl_depth == 1 {
                    tr_depth += 1;
                    if tr_depth == 1 {
                        cur_tr_idx = next_tr_idx;
                        next_tr_idx += 1;
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"pPr" {
                    seen_ppr_end = true;
                } else if local == b"tbl" {
                    tbl_depth = tbl_depth.saturating_sub(1);
                } else if local == b"tr" && tbl_depth == 1 {
                    tr_depth = tr_depth.saturating_sub(1);
                }
            }
            Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"fldChar" {
                    if let Some(t) = attr_val(e, "w:fldCharType") {
                        match t.trim() {
                            "begin" => field_depth += 1,
                            "end" => field_depth = field_depth.saturating_sub(1),
                            _ => {}
                        }
                    }
                } else if local == b"pPr" {
                    seen_ppr_end = true;
                } else if local == b"bookmarkStart" {
                    if let (Some(id), Some(name)) = (attr_val(e, "w:id"), attr_val(e, "w:name")) {
                        out.push(RecordedBookmark {
                            name,
                            id,
                            pos,
                            inside_field: field_depth > 0,
                            table_row: (tbl_depth == 1 && tr_depth == 1).then_some(cur_tr_idx),
                            after_ppr: seen_ppr_end,
                        });
                    }
                }
            }
            Ok(_) => {}
            Err(e) => panic!("invalid xml: {e}"),
        }
        buf.clear();
    }
    out
}

fn build_all_13_blocks_doc() -> DocDocument {
    let style = preset_modern_report();
    let table_rows: Vec<Vec<String>> = (0..25)
        .map(|r| vec![format!("Row {r} Col A"), format!("Row {r} Col B")])
        .collect();
    DocDocument {
        id: "doc-bm-all-13".to_string(),
        title: "All 13 DocBlocks".to_string(),
        style_profile_id: style.id,
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sec_lead".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: None,
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: Some("Leading Header".to_string()),
                footer_text: None,
                label: None,
            },
            DocBlock::Title {
                id: "t1".to_string(),
                text: "Main Title".to_string(),
            },
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "Subtitle Line".to_string(),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("Contents".to_string()),
                max_level: Some(2),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "Chapter One".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p1".to_string(),
                runs: vec![TextRun::plain("Body paragraph text.")],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "list1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("Item 1")],
                    vec![TextRun::plain("Item 2")],
                ],
            },
            DocBlock::List {
                id: "list_empty".to_string(),
                ordered: false,
                items: vec![],
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("Note".to_string()),
                text: "Quoted paragraph".to_string(),
                variant: None,
            },
            DocBlock::CodeBlock {
                id: "code1".to_string(),
                language: Some("rust".to_string()),
                code: "fn main() {}".to_string(),
            },
            DocBlock::Table {
                id: "tbl25".to_string(),
                caption: Some("Long Table".to_string()),
                headers: vec!["Col A".to_string(), "Col B".to_string()],
                rows: table_rows,
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
            DocBlock::Table {
                id: "tbl_nocap".to_string(),
                caption: None,
                headers: vec!["H1".to_string()],
                rows: vec![vec!["R1".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
            DocBlock::Divider {
                id: "div1".to_string(),
                style: None,
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
                layout_ref: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("Tiny".to_string()),
                caption: Some("Fig 1".to_string()),
                width_mm: Some(25.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::SectionBreak {
                id: "sec_mid".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                layout_ref: None,
                id: "p_after_sec".to_string(),
                runs: vec![TextRun::plain("Landscape section body")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sec_tail".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: None,
                page_number_style: None,
                page_number_start: None,
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: None,
            },
        ],
    }
}

#[test]
fn test_bookmark_naming_and_predicate_contracts() {
    let expected_vectors = [
        ("", "od4oymiquy7qobjgx36tejs35z"),
        ("b1", "odpxew653mqqr6k6rhqvejup44"),
        ("block-1", "odrgq2tdtqt6then2liy533dkz"),
        ("章节-1", "odiew5vs7ts4cz4gic5xwxcrwj"),
        ("🚀", "od5o6awkdq5mzd6k3m76s4je6o"),
    ];
    let mut seen = HashSet::new();
    for (id, expected) in expected_vectors {
        let bm = block_bookmark_name(id);
        assert_eq!(bm, expected, "cross-language vector mismatch for {id:?}");
        assert_eq!(bm.len(), 26, "must be 26 chars for {id:?}: {bm}");
        assert!(bm.starts_with("od"), "must start with od: {bm}");
        assert!(!bm.starts_with('_'), "must never start with _: {bm}");
        assert!(
            bm[2..]
                .bytes()
                .all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7')),
            "invalid RFC4648 lower base32 char in {bm}"
        );
        assert!(bm.len() <= 40);
        assert!(is_onedoc_block_bookmark_name(&bm));
        assert!(seen.insert(bm.clone()), "collision for {id}");
        assert_eq!(bm, block_bookmark_name(id));

        let r10 = table_row_bookmark_name(id, 10);
        assert_eq!(r10, format!("{bm}r10"));
        assert!(r10.len() <= 40);
        assert!(is_onedoc_block_bookmark_name(&r10));
    }

    assert!(table_row_bookmark_name("x", 999_999).len() <= 40);

    // Negative predicate cases
    for bad in [
        "",
        "_Toc123456",
        "_Ref9988",
        "_GoBack",
        "user_bookmark",
        "odp0",
        "odp12",
        "od",
        "odaaaaaaaaaaaaaaaaaaaaaaa",     // 25 chars
        "odaaaaaaaaaaaaaaaaaaaaaaaaa",   // 27 chars no 'r'
        "odAAAAAAAAAAAAAAAAAAAAAAAA",    // uppercase
        "odaaaaaaaaaaaaaaaaaaaaaaa0",    // invalid base32 '0'
        "odaaaaaaaaaaaaaaaaaaaaaaa1",    // invalid base32 '1'
        "odaaaaaaaaaaaaaaaaaaaaaaa8",    // invalid base32 '8'
        "odaaaaaaaaaaaaaaaaaaaaaaaar",   // trailing 'r' without digits
        "odaaaaaaaaaaaaaaaaaaaaaaaara",  // non-digit after 'r'
        "odaaaaaaaaaaaaaaaaaaaaaaaa_10", // wrong sep
    ] {
        assert!(
            !is_onedoc_block_bookmark_name(bad),
            "predicate must reject {bad:?}"
        );
    }
}

#[test]
fn test_shell_id_scan_safe_next_bookmark_id() {
    let normal = scan_shell_max_ids(&[
        r#"<w:document><w:body><w:p><w:bookmarkStart w:id="5" w:name="u"/></w:p><w:sdt><w:sdtPr><w:id w:val="12"/></w:sdtPr></w:sdt></w:body></w:document>"#,
    ]);
    assert_eq!(normal.safe_next_bookmark_id(), 13);

    let empty = scan_shell_max_ids(&[""]);
    assert_eq!(empty.safe_next_bookmark_id(), 1);

    let near_i32_max = scan_shell_max_ids(&[
        r#"<w:document><w:body><w:p><w:bookmarkStart w:id="42" w:name="u"/></w:p><w:sdt><w:sdtPr><w:id w:val="2147400000"/></w:sdtPr></w:sdt></w:body></w:document>"#,
    ]);
    assert_eq!(near_i32_max.safe_next_bookmark_id(), 43);
}

#[test]
fn test_preview_bookmarks_cover_all_13_docblocks_and_table_stride() {
    let doc = build_all_13_blocks_doc();
    let style = preset_modern_report();
    let opts = BuiltinCompileOptions {
        compression: CompressionMethod::Deflated,
        bookmark_mode: BookmarkInjectionMode::Preview,
        ..Default::default()
    };
    let preview_bytes = compile_docx_bytes_with_options(&doc, &style, None, None, &opts).unwrap();
    let mut arc = ZipArchive::new(Cursor::new(preview_bytes)).unwrap();
    assert_all_xml_valid(&mut arc);

    let doc_xml = read_zip_string(&mut arc, "word/document.xml");
    let marks = scan_doc_xml_bookmarks(&doc_xml);
    assert!(
        marks.iter().all(|m| !m.inside_field),
        "no bookmark may enter <w:fldChar begin..end>: {marks:#?}"
    );
    let ids: HashSet<&str> = marks.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(
        ids.len(),
        marks.len(),
        "bookmark w:id values must be unique"
    );

    let by_name: HashMap<&str, &RecordedBookmark> =
        marks.iter().map(|m| (m.name.as_str(), m)).collect();

    for expected_id in [
        "sec_lead",
        "t1",
        "sub1",
        "toc1",
        "h1",
        "p1",
        "list1",
        "q1",
        "code1",
        "tbl25",
        "tbl_nocap",
        "div1",
        "pb1",
        "img1",
        "sec_mid",
        "p_after_sec",
        "sec_tail",
    ] {
        let bm = block_bookmark_name(expected_id);
        let rec = by_name
            .get(bm.as_str())
            .unwrap_or_else(|| panic!("missing bookmark for {expected_id} ({bm})"));
        assert!(
            doc_xml.contains(&format!(
                "w:name=\"{bm}\"/><w:bookmarkEnd w:id=\"{}\"/>",
                rec.id
            )),
            "bookmark {bm} must be zero-width pair"
        );
    }

    // SectionBreak rules: sec_lead -> t1 anchor, sec_mid -> p_after_sec anchor
    let sec_lead = by_name[block_bookmark_name("sec_lead").as_str()];
    let t1 = by_name[block_bookmark_name("t1").as_str()];
    assert!(
        sec_lead.pos.abs_diff(t1.pos) < 128,
        "leading section break must share title paragraph"
    );
    let sec_mid = by_name[block_bookmark_name("sec_mid").as_str()];
    let p_after = by_name[block_bookmark_name("p_after_sec").as_str()];
    assert!(
        sec_mid.pos.abs_diff(p_after.pos) < 128,
        "middle section break must attach to following block anchor"
    );

    // Table stride: row 0 primary + rows 10 and 20 (tbl25 has caption so body rows offset by +0 in <w:tr>: header row is tr 0, data row 0 is tr 1, stride tr 10 and tr 20)
    assert_eq!(
        by_name[block_bookmark_name("tbl25").as_str()].table_row,
        Some(0)
    );
    assert_eq!(
        by_name[table_row_bookmark_name("tbl25", 10).as_str()].table_row,
        Some(10)
    );
    assert_eq!(
        by_name[table_row_bookmark_name("tbl25", 20).as_str()].table_row,
        Some(20)
    );
    assert!(!by_name.contains_key(table_row_bookmark_name("tbl25", 5).as_str()));
    assert!(!by_name.contains_key(table_row_bookmark_name("tbl25", 15).as_str()));
    assert_eq!(
        by_name[block_bookmark_name("tbl_nocap").as_str()].table_row,
        Some(0)
    );

    // TOC heading has <w:pPr>, so bookmark sits after </w:pPr>
    assert!(by_name[block_bookmark_name("toc1").as_str()].after_ppr);

    // Solo SectionBreak-only document compiles cleanly without panic
    let solo = DocDocument {
        id: "solo-sec".to_string(),
        title: "Solo".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
        blocks: vec![DocBlock::SectionBreak {
            id: "only_sec".to_string(),
            break_type: None,
            orientation: None,
            page_number_style: None,
            page_number_start: None,
            different_first_page: None,
            header_text: None,
            footer_text: None,
            label: None,
        }],
    };
    let solo_bytes = compile_docx_bytes_with_options(&solo, &style, None, None, &opts).unwrap();
    assert!(!solo_bytes.is_empty());
}

#[test]
fn test_one_docx_literal_byte_equality_builtin_and_native_shell() {
    let doc = build_all_13_blocks_doc();
    let style = preset_modern_report();

    // BuiltinShell: Stored and Deflated
    for compression in [CompressionMethod::Stored, CompressionMethod::Deflated] {
        let export_bytes = compile_docx_bytes_with_options(
            &doc,
            &style,
            None,
            None,
            &BuiltinCompileOptions {
                compression,
                bookmark_mode: BookmarkInjectionMode::Disabled,
                ..Default::default()
            },
        )
        .unwrap();
        let preview_bytes = compile_docx_bytes_with_options(
            &doc,
            &style,
            None,
            None,
            &BuiltinCompileOptions {
                compression,
                bookmark_mode: BookmarkInjectionMode::Preview,
                ..Default::default()
            },
        )
        .unwrap();

        let export_xml = read_zip_string(
            &mut ZipArchive::new(Cursor::new(export_bytes.clone())).unwrap(),
            "word/document.xml",
        );
        assert!(scan_doc_xml_bookmarks(&export_xml).is_empty());

        let stripped = strip_od_bookmarks(&preview_bytes).unwrap();
        assert_eq!(
            stripped, export_bytes,
            "BuiltinShell strip_od_bookmarks(preview) must literally equal export ({compression:?})"
        );
    }

    // NativeShell with fixed prefix/suffix, _Toc*, user bookmarks, and complex field
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let dotx_doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:bookmarkStart w:id="7" w:name="_Toc12345"/><w:bookmarkEnd w:id="7"/><w:bookmarkStart w:id="8" w:name="user_prefix_bm"/><w:bookmarkEnd w:id="8"/><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>
    <w:p><w:bookmarkStart w:id="9" w:name="user_suffix_bm"/><w:bookmarkEnd w:id="9"/><w:r><w:t>Suffix</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", dotx_doc_xml),
        ("word/styles.xml", styles_xml),
    ]);

    let export_native = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &raw_dotx,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let preview_native = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &raw_dotx,
        None,
        None,
        &NativeShellCompileOptions {
            bookmark_mode: BookmarkInjectionMode::Preview,
            ..Default::default()
        },
    )
    .unwrap();

    let preview_xml = read_zip_string(
        &mut ZipArchive::new(Cursor::new(preview_native.clone())).unwrap(),
        "word/document.xml",
    );
    let native_marks = scan_doc_xml_bookmarks(&preview_xml);
    assert!(native_marks.iter().any(|m| m.name == "_Toc12345"));
    assert!(native_marks.iter().any(|m| m.name == "user_prefix_bm"));
    assert!(native_marks.iter().any(|m| m.name == "user_suffix_bm"));
    assert!(native_marks
        .iter()
        .any(|m| m.name == block_bookmark_name("h1")));
    assert!(native_marks
        .iter()
        .filter(|m| is_onedoc_block_bookmark_name(&m.name))
        .all(|m| m.id.parse::<u64>().unwrap() >= 10));

    let stripped_native = strip_od_bookmarks(&preview_native).unwrap();
    assert_eq!(
        stripped_native, export_native,
        "NativeShell strip_od_bookmarks(preview) must literally equal export"
    );
}

#[test]
fn bookmark_allocation_decodes_character_references_across_stories_once() {
    let doc = br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:bookmarkStart w:name="&#111;dp0" w:id="&#49;8"/><w:bookmarkEnd w:id="1&#56;"/></w:p>
    <w:p/><w:p/><w:p><w:bookmarkStart w:name="&amp;#111;dp3" w:id="3"/><w:bookmarkEnd w:id="3"/></w:p>
    </w:body></w:document>"#;
    let header = br#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:p><w:bookmarkStart w:id="&#x34;2" w:name="&#79;DP1"></w:bookmarkStart><w:bookmarkEnd w:id="4&#50;"/></w:p>
    </w:hdr>"#;
    let found = bookmarks_package::collect_existing_bookmarks(doc).unwrap();
    assert_eq!(found.max_id, 18);
    assert_eq!(
        found.names,
        HashSet::from(["odp0".into(), "&#111;dp3".into()])
    );
    let input = write_test_dotx(&[("word/document.xml", doc), ("word/header1.xml", header)]);
    let injected = inject_external_docx_paragraph_bookmarks(&input).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(injected)).unwrap();
    let xml = read_zip_string(&mut zip, "word/document.xml");
    assert!(xml.contains(r#"w:name="&#111;dp0" w:id="&#49;8""#));
    assert!(xml.contains(r#"w:name="&amp;#111;dp3""#));
    assert_eq!(
        read_zip_string(&mut zip, "word/header1.xml").as_bytes(),
        header
    );
    let injected: Vec<_> = scan_doc_xml_bookmarks(&xml)
        .into_iter()
        .filter(|b| b.name.starts_with("odp"))
        .map(|b| (b.name, b.id))
        .collect();
    assert_eq!(
        injected,
        [("odp2".into(), "43".into()), ("odp3".into(), "44".into())]
    );
}

#[test]
fn invalid_bookmark_attributes_are_rejected_before_allocation() {
    for xml in [
        r#"<w:bookmarkStart w:id="1" w:name="&unknown;"/>"#,
        r#"<w:bookmarkStart w:id="1" w:name="&#xD800;"/>"#,
        r#"<w:bookmarkStart w:id="1" w:name="&#1;"/>"#,
        r#"<w:bookmarkStart w:id="1" w:name="" />"#,
        r#"<w:bookmarkStart w:id="1"/>"#,
        r#"<w:bookmarkStart w:id="1" w:name="a" w:name="b"/>"#,
        r#"<w:bookmarkStart w:id="&#49;a" w:name="a"/>"#,
        r#"<w:bookmarkEnd w:id="&#x110000;"/>"#,
        r#"<w:bookmarkEnd w:id="-1"/>"#,
        r#"<w:bookmarkEnd w:id="2147483648"/>"#,
        r#"<w:bookmarkEnd/>"#,
    ] {
        assert!(
            bookmarks_package::collect_existing_bookmarks(xml.as_bytes()).is_err(),
            "{xml}"
        );
    }
}

#[test]
fn test_external_docx_streaming_bookmark_injection() {
    let ext_doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p/>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:t>Para 1</w:t></w:r>
    </w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell 0</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Cell Row1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>
    <w:p><w:r><w:t>Inside active complex field</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:p><w:bookmarkStart w:id="10" w:name="user_keep"/><w:bookmarkEnd w:id="10"/><w:bookmarkStart w:id="11" w:name="odp5"/><w:bookmarkEnd w:id="11"/><w:r><w:t>Existing</w:t></w:r></w:p>
    <w:sectPr/>
  </w:body>
</w:document>"#;

    let mut cur = Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut cur);
        let opts_doc = zip::write::SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated);
        z.start_file("word/document.xml", opts_doc).unwrap();
        std::io::Write::write_all(&mut z, ext_doc_xml).unwrap();
        let opts_bin = zip::write::SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .unix_permissions(0o640);
        z.start_file("word/media/pic.bin", opts_bin).unwrap();
        std::io::Write::write_all(&mut z, b"\x89PNGraw").unwrap();
        z.finish().unwrap();
    }
    let src_bytes = cur.into_inner();
    let injected = inject_external_docx_paragraph_bookmarks(&src_bytes).unwrap();

    let mut arc = ZipArchive::new(Cursor::new(injected.clone())).unwrap();
    assert_all_xml_valid(&mut arc);

    let bin_entry = arc.by_name("word/media/pic.bin").unwrap();
    assert_eq!(bin_entry.compression(), CompressionMethod::Stored);
    assert_eq!(bin_entry.unix_mode(), Some(0o100640));
    drop(bin_entry);

    let out_xml = read_zip_string(&mut arc, "word/document.xml");
    let marks = scan_doc_xml_bookmarks(&out_xml);
    let names: Vec<&str> = marks.iter().map(|m| m.name.as_str()).collect();
    assert!(names.contains(&"odp0"));
    assert!(names.contains(&"odp1"));
    assert!(names.contains(&"odp2"));
    assert!(names.contains(&"odp3"));
    assert!(
        !names.contains(&"odp4"),
        "active field interior para must be skipped"
    );
    assert_eq!(
        names.iter().filter(|&&n| n == "odp5").count(),
        1,
        "pre-existing odp5 must not be duplicated"
    );
    assert!(
        !names.contains(&"odp6"),
        "trailing sectPr must not be indexed"
    );
    assert!(names.contains(&"user_keep"));
    assert!(marks.iter().all(|m| !m.inside_field));
    assert!(marks.iter().find(|m| m.name == "odp1").unwrap().after_ppr);
    assert_eq!(
        marks.iter().find(|m| m.name == "odp2").unwrap().table_row,
        Some(0)
    );

    // strip_od_bookmarks must NOT remove external odp* or user bookmarks
    let after_strip = strip_od_bookmarks(&injected).unwrap();
    assert_eq!(after_strip, injected);
}
