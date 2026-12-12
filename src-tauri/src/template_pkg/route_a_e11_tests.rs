use super::body_regions::{extract_body_regions, SlotExtractionRequest};
use super::net_budget::estimate_odtpl_net_budget;
use super::package::write_sanitized_dotx_bytes;
use super::sanitizer::{sanitize_source_word_bytes_with_mode, SanitizedDotxShell};
use super::shell_hash::compute_shell_hash;
use super::ONEDOC_META_VERSION;
use crate::models::{BodyChildRange, DotxMetadata, DotxRoleMap, StudioZoneSelection};
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MINIMAL_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xB6, 0x0D,
    0x24, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

fn wrap_doc(body_inner: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
        xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
        xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
        xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
        xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">\
        <w:body>{body_inner}</w:body></w:document>"
    )
}

fn make_docx(extra: &[(&str, &[u8])]) -> Vec<u8> {
    let ct_extras: String = extra
        .iter()
        .filter_map(|(name, _)| {
            if name.starts_with("word/header") {
                Some(format!(
                    r#"<Override PartName="/{name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>"#
                ))
            } else if name.starts_with("word/footer") {
                Some(format!(
                    r#"<Override PartName="/{name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>"#
                ))
            } else {
                None
            }
        })
        .collect();
    let ct = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>{ct_extras}</Types>"#
    );
    let root_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let styles = br#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;

    let mut cur = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(ct.as_bytes()).unwrap();
        zip.start_file("_rels/.rels", opts).unwrap();
        zip.write_all(root_rels).unwrap();
        zip.start_file("word/styles.xml", opts).unwrap();
        zip.write_all(styles).unwrap();
        for (name, bytes) in extra {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }
    cur.into_inner()
}

#[test]
fn studio_zone_selection_deserializes_without_excluded_ranges_and_omits_empty() {
    let legacy_json = r#"{"mode":"userTopLevelRange","startChildIdx":1,"endChildIdxExclusive":3}"#;
    let parsed: StudioZoneSelection = serde_json::from_str(legacy_json).unwrap();
    assert_eq!(
        parsed,
        StudioZoneSelection::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 3,
            excluded_ranges: vec![],
        }
    );
    let serialized = serde_json::to_value(&parsed).unwrap();
    assert!(serialized.get("excludedRanges").is_none());
}

#[test]
fn excluded_ranges_reject_discontinuous_body_overlap() {
    let doc = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>P0</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>B1</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>B2</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>B3</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#,
    ));

    let err = extract_body_regions(
        &doc,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 4,
            excluded_ranges: vec![BodyChildRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 3,
            }],
        },
    )
    .expect_err("overlapping excluded_ranges must reject split body");
    assert_eq!(err, "当前版本支持单一连续正文区，多正文区将在后续版本开放");
}

#[test]
fn excluded_ranges_physically_prune_and_preserve_sect_pr_and_hf_propagation() {
    let doc = wrap_doc(concat!(
        // 0: kept cover without inline sectPr
        r#"<w:p><w:r><w:t>KEEP_COVER</w:t></w:r></w:p>"#,
        // 1: excluded item carrying inline sectPr closing cover section + dead excluded-only header/footer (overridden at child 2)
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdDeadExclHdr"/><w:footerReference w:type="default" r:id="rIdDeadExclFtr"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_PRE_BREAK</w:t></w:r></w:p>"#,
        // 2: excluded item at start of section 2 carrying headerReference rIdExclHdr (survives via propagation to child 3)
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdExclHdr"/><w:footerReference w:type="default" r:id="rIdExclFtr"/><w:pgSz w:w="16838" w:h="11906"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_SEC_WITH_HF</w:t></w:r></w:p>"#,
        // 3: kept TOC paragraph with inline sectPr lacking headerReference (should inherit rIdExclHdr/Ftr)
        r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>KEEP_TOC_BOX</w:t></w:r></w:p>"#,
        // 4..6: two-section body slot where child 4's header is exclusively in removed interior body section (never slot_sect_pr_xml? Wait: slot_sect_pr_xml picks child 4, while child 5's header is dead removed body sectPr!)
        r#"<w:p><w:r><w:t>BODY_PROSE_STRIP</w:t></w:r></w:p>"#,
        // 5: kept suffix paragraph without inline sectPr
        r#"<w:p><w:r><w:t>KEEP_SUFFIX</w:t></w:r></w:p>"#,
        // 6: excluded trailing clip carrying final sectPr for suffix
        r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_TRAILING</w:t></w:r></w:p>"#,
        // 7: extra excluded clip after child 6's closing section carrying header2/footer2
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdBodyOnlyHdr"/><w:footerReference w:type="default" r:id="rIdBodyOnlyFtr"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_DEAD_END</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#,
    ));

    let hdr_keep = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:t>KEPT_HDR</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdKeptImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>"#;
    let hdr_keep_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdKeptImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/kept_hdr.png"/><Relationship Id="rIdOrphanImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/orphan_in_kept_hdr.png"/></Relationships>"#;
    let ftr_keep = br#"<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>KEPT_FTR</w:t></w:r></w:p></w:ftr>"#;
    let hdr_body = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:t>BODY_ONLY_HDR</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdBodyHdrImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>"#;
    let hdr_body_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdBodyHdrImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body_hdr.png"/></Relationships>"#;
    let ftr_body = br#"<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>BODY_ONLY_FTR</w:t></w:r></w:p></w:ftr>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
      <Relationship Id="rIdExclHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
      <Relationship Id="rIdExclFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
      <Relationship Id="rIdBodyOnlyHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
      <Relationship Id="rIdBodyOnlyFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>
    </Relationships>"#;

    let bytes = make_docx(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/header1.xml", hdr_keep),
        ("word/_rels/header1.xml.rels", hdr_keep_rels),
        ("word/footer1.xml", ftr_keep),
        ("word/header2.xml", hdr_body),
        ("word/_rels/header2.xml.rels", hdr_body_rels),
        ("word/footer2.xml", ftr_body),
        ("word/media/kept_hdr.png", MINIMAL_PNG),
        ("word/media/orphan_in_kept_hdr.png", MINIMAL_PNG),
        ("word/media/body_hdr.png", MINIMAL_PNG),
    ]);

    let shell = sanitize_source_word_bytes_with_mode(
        &bytes,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 4,
            end_child_idx_exclusive: 5,
            excluded_ranges: vec![
                BodyChildRange {
                    start_child_idx: 1,
                    end_child_idx_exclusive: 3,
                },
                BodyChildRange {
                    start_child_idx: 6,
                    end_child_idx_exclusive: 8,
                },
            ],
        },
    )
    .expect("route A extraction with excluded ranges");

    assert!(shell.prefix_xml.contains("KEEP_COVER"));
    assert!(shell.prefix_xml.contains("KEEP_TOC_BOX"));
    assert!(shell.prefix_xml.contains("<w:p><w:pPr><w:sectPr"));
    assert!(shell.prefix_xml.contains(r#"rIdExclHdr"#));
    assert!(shell.prefix_xml.contains(r#"rIdExclFtr"#));
    assert!(!shell.prefix_xml.contains("EXCLUDED_PRE_BREAK"));
    assert!(!shell.prefix_xml.contains("EXCLUDED_SEC_WITH_HF"));
    assert!(!shell.prefix_xml.contains("BODY_PROSE_STRIP"));

    assert!(shell.suffix_xml.contains("KEEP_SUFFIX"));
    assert!(!shell.suffix_xml.contains("EXCLUDED_TRAILING"));
    assert!(!shell.suffix_xml.contains("EXCLUDED_DEAD_END"));
    assert!(shell.sect_pr_xml.contains(r#"w:w="12240""#));

    assert!(shell.headers.contains_key("word/header1.xml"));
    assert!(shell.footers.contains_key("word/footer1.xml"));
    assert!(!shell.headers.contains_key("word/header2.xml"));
    assert!(!shell.footers.contains_key("word/footer2.xml"));
    assert!(shell.media.contains_key("word/media/kept_hdr.png"));
    assert!(!shell
        .media
        .contains_key("word/media/orphan_in_kept_hdr.png"));
    assert!(!shell.media.contains_key("word/media/body_hdr.png"));
    assert_eq!(shell.slot_meta.slot_section_index, 2);
}

#[test]
fn net_budget_estimator_reports_ok_warning_and_exceeded_without_failing() {
    let base_doc = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>Cover</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>Body</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#,
    ));
    let base_bytes = make_docx(&[("word/document.xml", base_doc.as_bytes())]);
    let mut shell =
        sanitize_source_word_bytes_with_mode(&base_bytes, SlotExtractionRequest::user_range(1, 2))
            .unwrap();

    let ok_report = estimate_odtpl_net_budget(&shell, None);
    assert_eq!(ok_report.status, "ok");
    assert!(ok_report.warnings.is_empty());
    assert!(ok_report.estimated_archive_bytes < 8 * 1024 * 1024);
    assert!(ok_report.estimated_entry_count < 64);

    // Build deterministic incompressible pseudo-random bytes >= 80% of 8 MiB
    let mut big_blob = vec![0u8; 6_800_000];
    let mut seed: u32 = 0x1234_5678;
    for b in &mut big_blob {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *b = (seed >> 24) as u8;
    }
    shell
        .media
        .insert("word/media/large_cover.png".to_string(), big_blob);
    let warn_report = estimate_odtpl_net_budget(&shell, None);
    assert_eq!(warn_report.status, "warning");
    assert!(!warn_report.warnings.is_empty());
    assert_eq!(
        warn_report.largest_media_paths.first().map(String::as_str),
        Some("word/media/large_cover.png")
    );

    // Exceed 64 entries and 8 MiB -> status = "exceeded" without returning Err
    shell.media.insert(
        "word/media/extra_huge.png".to_string(),
        vec![42u8; 2_000_000],
    );
    for idx in 1..=60 {
        shell.media.insert(
            format!("word/media/tile_{idx:02}.png"),
            MINIMAL_PNG.to_vec(),
        );
    }
    let exceeded = estimate_odtpl_net_budget(&shell, None);
    assert_eq!(exceeded.status, "exceeded");
    assert!(exceeded.estimated_archive_bytes > 8 * 1024 * 1024);
    assert!(exceeded.estimated_entry_count > 64);
    assert!(exceeded.warnings.len() >= 2);
}

fn make_test_meta(shell: &SanitizedDotxShell) -> DotxMetadata {
    let profile: crate::models::StyleProfile =
        serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap();
    DotxMetadata {
        template_id: "tpl-route-a-test".to_string(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile,
        role_map: DotxRoleMap::default(),
        fonts: Vec::new(),
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    }
}

fn unzip_odtpl_entries(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut arc = ZipArchive::new(Cursor::new(bytes)).expect("valid odtpl zip");
    let mut out = BTreeMap::new();
    for i in 0..arc.len() {
        let mut f = arc.by_index(i).unwrap();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        out.insert(f.name().to_string(), buf);
    }
    out
}

#[test]
fn fully_excluded_suffix_inherits_excluded_prefix_hf_into_slot_and_sect_pr() {
    let doc = wrap_doc(concat!(
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdPrefixExclHdr"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>EXCLUDED_PREFIX</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>BODY_PROSE_STRIP</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>EXCLUDED_SUFFIX_NO_SECT</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#,
    ));
    let hdr_xml = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:t>PREFIX_EXCL_HDR</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdPreImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>"#;
    let hdr_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPreImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/prefix_hdr.png"/></Relationships>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdPrefixExclHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>"#;

    let bytes = make_docx(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/header1.xml", hdr_xml),
        ("word/_rels/header1.xml.rels", hdr_rels),
        ("word/media/prefix_hdr.png", MINIMAL_PNG),
    ]);

    let mode = SlotExtractionRequest::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 2,
        excluded_ranges: vec![
            BodyChildRange {
                start_child_idx: 0,
                end_child_idx_exclusive: 1,
            },
            BodyChildRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 3,
            },
        ],
    };
    let regions = extract_body_regions(&doc, mode.clone()).unwrap();
    assert!(!regions.slot_meta.has_suffix);
    assert!(regions.suffix_xml.is_empty());
    assert!(regions.slot_sect_pr_xml.contains("rIdPrefixExclHdr"));
    assert!(regions.trailing_sect_pr_xml.contains("rIdPrefixExclHdr"));

    let shell = sanitize_source_word_bytes_with_mode(&bytes, mode).unwrap();
    assert!(shell.suffix_xml.is_empty());
    assert!(shell.slot_sect_pr_xml.contains("rIdPrefixExclHdr"));
    assert!(shell.sect_pr_xml.contains("rIdPrefixExclHdr"));
    assert!(shell.headers.contains_key("word/header1.xml"));
    assert!(shell.media.contains_key("word/media/prefix_hdr.png"));

    let meta = make_test_meta(&shell);
    let odtpl = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let entries = unzip_odtpl_entries(&odtpl);
    let saved_doc = String::from_utf8_lossy(entries.get("word/document.xml").unwrap());
    assert!(saved_doc.contains("rIdPrefixExclHdr"));
    assert!(!saved_doc.contains("EXCLUDED_PREFIX"));
    assert!(!saved_doc.contains("BODY_PROSE_STRIP"));
    assert!(!saved_doc.contains("EXCLUDED_SUFFIX_NO_SECT"));
    assert!(entries.contains_key("word/header1.xml"));
    assert!(entries.contains_key("word/media/prefix_hdr.png"));
}

#[test]
fn fully_excluded_suffix_drops_excluded_appendix_sect_pr_and_header_media() {
    let hdr_body = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:t>BODY_HDR</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdBodyImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>"#;
    let hdr_body_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdBodyImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body_hdr.png"/></Relationships>"#;
    let hdr_app = br#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:t>APPENDIX_HDR</w:t><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdAppImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>"#;
    let hdr_app_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdAppImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/appendix_hdr.png"/></Relationships>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
      <Relationship Id="rIdBodyHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
      <Relationship Id="rIdAppendixHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
    </Relationships>"#;

    // Subcase A: body slot has no inline sectPr; first excluded suffix child closes the body section before excluded appendix
    let doc_excl_closes_body = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>KEEP_COVER</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>BODY_PROSE_STRIP</w:t></w:r></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdBodyHdr"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>EXCL_CLOSE_BODY</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>EXCL_APPENDIX</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdAppendixHdr"/><w:pgSz w:w="16838" w:h="11906"/></w:sectPr>"#,
    ));
    let bytes_a = make_docx(&[
        ("word/document.xml", doc_excl_closes_body.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/header1.xml", hdr_body),
        ("word/_rels/header1.xml.rels", hdr_body_rels),
        ("word/header2.xml", hdr_app),
        ("word/_rels/header2.xml.rels", hdr_app_rels),
        ("word/media/body_hdr.png", MINIMAL_PNG),
        ("word/media/appendix_hdr.png", MINIMAL_PNG),
    ]);
    let shell_a = sanitize_source_word_bytes_with_mode(
        &bytes_a,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
            excluded_ranges: vec![BodyChildRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 4,
            }],
        },
    )
    .unwrap();
    assert!(shell_a.suffix_xml.is_empty());
    assert!(shell_a.sect_pr_xml.contains("rIdBodyHdr"));
    assert!(!shell_a.sect_pr_xml.contains("rIdAppendixHdr"));
    assert!(!shell_a.slot_sect_pr_xml.contains("rIdAppendixHdr"));
    assert!(!shell_a.sect_pr_xml.contains(r#"w:w="16838""#));

    let meta_a = make_test_meta(&shell_a);
    let odtpl_a = write_sanitized_dotx_bytes(&shell_a, &meta_a).unwrap();
    let entries_a = unzip_odtpl_entries(&odtpl_a);
    let saved_doc_a = String::from_utf8_lossy(entries_a.get("word/document.xml").unwrap());
    assert!(saved_doc_a.contains("rIdBodyHdr"));
    assert!(!saved_doc_a.contains("rIdAppendixHdr"));
    assert!(!saved_doc_a.contains("EXCL_CLOSE_BODY"));
    assert!(!saved_doc_a.contains("EXCL_APPENDIX"));
    assert!(!saved_doc_a.contains("BODY_PROSE_STRIP"));
    assert!(entries_a.contains_key("word/header1.xml"));
    assert!(entries_a.contains_key("word/media/body_hdr.png"));
    assert!(!entries_a.contains_key("word/header2.xml"));
    assert!(!entries_a.contains_key("word/media/appendix_hdr.png"));

    // Subcase B: body slot ends with inline sectPr, followed by excluded appendix + rIdAppendixHdr
    let doc_slot_closes_body = wrap_doc(concat!(
        r#"<w:p><w:r><w:t>KEEP_COVER</w:t></w:r></w:p>"#,
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdBodyHdr"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>BODY_WITH_INLINE_SECT</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>EXCL_APPENDIX</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdAppendixHdr"/><w:pgSz w:w="16838" w:h="11906"/></w:sectPr>"#,
    ));
    let bytes_b = make_docx(&[
        ("word/document.xml", doc_slot_closes_body.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/header1.xml", hdr_body),
        ("word/_rels/header1.xml.rels", hdr_body_rels),
        ("word/header2.xml", hdr_app),
        ("word/_rels/header2.xml.rels", hdr_app_rels),
        ("word/media/body_hdr.png", MINIMAL_PNG),
        ("word/media/appendix_hdr.png", MINIMAL_PNG),
    ]);
    let shell_b = sanitize_source_word_bytes_with_mode(
        &bytes_b,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
            excluded_ranges: vec![BodyChildRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 3,
            }],
        },
    )
    .unwrap();
    assert!(shell_b.suffix_xml.is_empty());
    assert!(shell_b.sect_pr_xml.contains("rIdBodyHdr"));
    assert!(!shell_b.sect_pr_xml.contains("rIdAppendixHdr"));
    assert!(!shell_b.slot_sect_pr_xml.contains("rIdAppendixHdr"));

    let meta_b = make_test_meta(&shell_b);
    let odtpl_b = write_sanitized_dotx_bytes(&shell_b, &meta_b).unwrap();
    let entries_b = unzip_odtpl_entries(&odtpl_b);
    let saved_doc_b = String::from_utf8_lossy(entries_b.get("word/document.xml").unwrap());
    assert!(saved_doc_b.contains("rIdBodyHdr"));
    assert!(!saved_doc_b.contains("rIdAppendixHdr"));
    assert!(!entries_b.contains_key("word/header2.xml"));
    assert!(!entries_b.contains_key("word/media/appendix_hdr.png"));
}
