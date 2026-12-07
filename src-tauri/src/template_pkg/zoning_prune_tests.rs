use super::body_regions::{extract_body_regions_with_stories, SlotExtractionRequest};
use super::body_structure::inspect_docx_body_structure_bytes;
use super::sanitizer::sanitize_source_word_bytes_with_mode;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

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
    let shell = sanitize_source_word_bytes_with_mode(
        &bytes,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        },
    )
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
    let err = extract_body_regions_with_stories(
        &cross_doc,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        },
        &[],
    )
    .expect_err("w:hyperlink/@w:anchor (case-insensitive) referencing _GoBack must reject cut");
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
            SlotExtractionRequest::UserTopLevelRange {
                start_child_idx: 1,
                end_child_idx_exclusive: 2,
            },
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
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        },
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
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        },
    )
    .unwrap();
    assert!(collision_shell.prefix_xml.contains("KeepMe"));
    assert!(collision_shell.prefix_xml.contains(r#"w:id="7""#));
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
