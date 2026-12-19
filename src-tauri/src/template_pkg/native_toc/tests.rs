use super::*;
use crate::models::{DotxMetadata, DotxRoleMap};
use crate::template_pkg::{
    body_regions::SlotExtractionRequest, canonicalize_dotx_shell_doc_rels, compute_shell_hash,
    sanitize_dotx_bytes, sanitize_source_word_bytes_with_mode, write_sanitized_dotx_bytes,
    ONEDOC_META_VERSION,
};
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="TOC Heading"/></w:style>
<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>
<w:tab w:val="left" w:pos="700"/><w:tab w:val="right" w:pos="9100" w:leader="dot"/>
</w:tabs></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="First"><w:name w:val="toc 1"/><w:basedOn w:val="Base"/></w:style>
<w:style w:type="character" w:styleId="Link"><w:name w:val="Hyperlink"/></w:style>
</w:styles>"#;

const CONTROL: &str = r#"<w:sdt>
<w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>
<w:sdtContent>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Obsolete Title</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="First"/><w:tabs><w:tab w:val="right" w:pos="9200" w:leader="hyphen"/></w:tabs></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TO</w:instrText><w:instrText>C \h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>
<w:hyperlink w:anchor="obsoleteTarget"><w:r><w:rPr><w:rStyle w:val="Link"/></w:rPr><w:t>Obsolete A</w:t></w:r>
<w:r><w:tab/><w:fldChar w:fldCharType="begin"/><w:instrText> PAGEREF obsoleteTarget </w:instrText>
<w:fldChar w:fldCharType="separate"/><w:t>8765</w:t><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink></w:p>
<w:p><w:pPr><w:pStyle w:val="First"/></w:pPr>
<w:hyperlink w:anchor="obsoleteTarget2"><w:r><w:t>12</w:t><w:tab/><w:t>Obsolete B</w:t><w:tab/><w:t>7777</w:t></w:r></w:hyperlink></w:p>
<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
</w:sdtContent></w:sdt>"#;

fn document(control: &str) -> String {
    format!(
        r#"<w:document xmlns:w="{W_NS}"><w:body><w:p/>{control}<w:sectPr/></w:body></w:document>"#
    )
}

fn package(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for &(path, xml) in parts {
        zip.start_file(path, SimpleFileOptions::default()).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn shell() -> SanitizedDotxShell {
    let input = package(&[
        ("word/document.xml", &document(CONTROL)),
        ("word/styles.xml", STYLES),
    ]);
    let mut shell =
        sanitize_source_word_bytes_with_mode(&input, SlotExtractionRequest::user_range(1, 2))
            .unwrap();
    canonicalize_dotx_shell_doc_rels(&mut shell);
    shell
}

fn metadata(shell: &SanitizedDotxShell) -> DotxMetadata {
    DotxMetadata {
        template_id: "tpl-native-toc".into(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: serde_json::from_str(include_str!(
            "../../../tests/fixtures/ipc/style_profile.json"
        ))
        .unwrap(),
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

#[test]
fn manual_layout_round_trip_keeps_direct_and_inherited_tabs_without_cached_entries() {
    let shell = shell();
    let layout = shell.slot_meta.native_toc.as_ref().unwrap();
    assert_eq!(layout.title_style.as_deref(), Some("Title"));
    assert_eq!(layout.hyperlink_style.as_deref(), Some("Link"));
    let [plain, numbered] = layout.levels.as_slice() else {
        panic!("expected both formats")
    };
    assert_eq!(
        (plain.level, plain.numbered, plain.tabs.len()),
        (1, false, 1)
    );
    assert_eq!(plain.tabs[0].position, 9200);
    assert_eq!(plain.tabs[0].leader.as_deref(), Some("hyphen"));
    assert_eq!(
        (numbered.level, numbered.numbered, numbered.tabs.len()),
        (1, true, 2)
    );
    assert_eq!(numbered.tabs[0].position, 700);
    assert_eq!(numbered.tabs[1].position, 9100);
    assert_eq!(numbered.tabs[1].leader.as_deref(), Some("dot"));
    let bytes = write_sanitized_dotx_bytes(&shell, &metadata(&shell)).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    for path in ["word/document.xml", "customXml/item1.xml"] {
        let mut xml = String::new();
        zip.by_name(path).unwrap().read_to_string(&mut xml).unwrap();
        for removed in ["Obsolete", "obsoleteTarget", "8765", "7777", "PAGEREF"] {
            assert!(!xml.contains(removed), "{path} retained {removed}");
        }
    }
    let saved = sanitize_dotx_bytes(&bytes).unwrap();
    assert_eq!(saved.managed_slot_meta(), &shell.slot_meta);
    assert_eq!(compute_shell_hash(&saved), compute_shell_hash(&shell));
}

#[test]
fn only_one_complete_control_inside_the_selected_slot_qualifies() {
    let styles = read_styles(STYLES).unwrap();
    let xml = document(CONTROL);
    assert!(source::capture(&xml, 0..1, &styles).unwrap().is_none());
    assert!(
        source::capture(&document(&CONTROL.repeat(2)), 1..3, &styles)
            .unwrap()
            .is_none()
    );
    for input in [
        CONTROL.replace("Table of Contents", "Other"),
        CONTROL.replace(">C ", ">X "),
        CONTROL.replace("fldCharType=\"end\"", "fldCharType=\"separate\""),
        CONTROL.replace("w:pos=\"9200\"", "w:pos=\"-100\""),
        CONTROL.replace("<w:sdt>", "<w:sdt xmlns:w=\"urn:fake\">"),
        CONTROL.replace("<w:pStyle w:val=\"First\"/>", "<w:pStyle w:val=\"Title\"/>"),
    ] {
        assert!(source::capture(&document(&input), 1..2, &styles)
            .unwrap()
            .is_none());
    }
    let cycle = read_styles(&STYLES.replace("w:val=\"Base\"", "w:val=\"First\"")).unwrap();
    assert!(source::capture(&xml, 1..2, &cycle).unwrap().is_none());
}

#[test]
fn managed_metadata_rejects_invalid_layout_and_missing_style_references() {
    let shell = shell();
    let mut slot = shell.slot_meta.clone();
    let mut layout = slot.native_toc.take().unwrap();
    assert!(!serde_json::to_string(&slot).unwrap().contains("nativeToc"));
    let mut extra = serde_json::to_value(&layout).unwrap();
    extra["levels"][0]["heading"] = serde_json::json!("cached entry");
    assert!(serde_json::from_value::<NativeTocLayout>(extra).is_err());
    slot.source_selection = None;
    slot.native_toc = Some(layout.clone());
    assert!(validate(&slot).is_err());
    let mut invalid = layout.clone();
    invalid.levels[0].level = 10;
    assert!(!valid_layout(&invalid));
    invalid = layout.clone();
    invalid.levels[0].tabs[0].leader = Some("custom".into());
    assert!(!valid_layout(&invalid));
    invalid = layout.clone();
    invalid.levels.push(invalid.levels[0].clone());
    assert!(!valid_layout(&invalid));
    let mut meta = metadata(&shell);
    let target = meta.slot_meta.as_mut().unwrap();
    target.native_toc = Some(invalid);
    assert!(write_sanitized_dotx_bytes(&shell, &meta).is_err());
    layout.title_style = Some("NotDeclared".into());
    meta.slot_meta.as_mut().unwrap().native_toc = Some(layout);
    assert!(write_sanitized_dotx_bytes(&shell, &meta).is_err());

    // Check the reader independently of writer validation.
    let bytes = write_sanitized_dotx_bytes(&shell, &metadata(&shell)).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    let mut item = String::new();
    zip.by_name("customXml/item1.xml")
        .unwrap()
        .read_to_string(&mut item)
        .unwrap();
    for invalid in [
        item.replace("\"Title\"", "\"NotDeclared\""),
        item.replace("\"position\":9200", "\"position\":-1"),
    ] {
        assert_ne!(invalid, item);
        let bytes = package(&[
            ("word/document.xml", &document("<w:p/>")),
            ("word/styles.xml", STYLES),
            ("customXml/item1.xml", &invalid),
        ]);
        assert!(sanitize_dotx_bytes(&bytes)
            .unwrap_err()
            .contains(BAD_LAYOUT));
    }
}

// Child 0 is the cover, 1..4 the old field, 4 the section transition,
// 5 the editable paragraph and 6 the suffix. The second label is a cache
// with neither a matching bookmark nor a PAGEREF.
const FIELD: &str = r#"<w:p><w:pPr><w:pStyle w:val="First"/><w:spacing w:lineRule="auto" w:line="360" w:before="0" w:after="0"/></w:pPr>
<w:commentRangeStart w:id="8"/><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TO</w:instrText><w:instrText>C \o "1-3" \h \z \u </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> HYPERLINK \l "_TocA" </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>Obsolete label</w:t><w:tab/><w:fldChar w:fldCharType="begin"/><w:instrText> PAGEREF _TocA \h </w:instrText>
<w:fldChar w:fldCharType="separate"/><w:t>9999</w:t><w:fldChar w:fldCharType="end"/><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="First"/><w:spacing w:lineRule="auto" w:line="360" w:before="0" w:after="0"/></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> HYPERLINK \l "_Gone" </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>Obsolete second</w:t><w:tab/><w:t>8888</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r><w:commentRangeEnd w:id="8"/><w:r><w:commentReference w:id="8"/></w:r></w:p>"#;

const REST: &str = r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="10110" w:h="15110"/></w:sectPr></w:pPr></w:p>
<w:p><w:bookmarkStart w:name="_TocA" w:id="4"/><w:r><w:t>Editable</w:t></w:r><w:bookmarkEnd w:id="4"/></w:p>
<w:p><w:r><w:t>Suffix</w:t></w:r></w:p>"#;

fn prefix_package(body: &str) -> Vec<u8> {
    package(&[
        ("word/document.xml", &document(body)),
        ("word/styles.xml", STYLES),
    ])
}

fn prefix_shell(body: &str) -> Result<SanitizedDotxShell, String> {
    let mut shell = sanitize_source_word_bytes_with_mode(
        &prefix_package(body),
        SlotExtractionRequest::user_range(5, 6),
    )?;
    canonicalize_dotx_shell_doc_rels(&mut shell);
    Ok(shell)
}

#[test]
fn prefix_field_report_and_detached_shell_agree_without_retaining_old_results() {
    let xml = format!("{FIELD}{REST}");
    let report = crate::template_pkg::source_document::read_source_document(&prefix_package(&xml))
        .unwrap()
        .prefix_toc
        .unwrap();
    assert_eq!(report.range, 1..4);
    assert_eq!(report.rows.len(), 2);
    assert_eq!(report.rows[0].title, "Obsolete label");
    assert!(report.rows[0].has_page_ref);
    assert_eq!(report.rows[1].anchor, "_Gone");
    assert!(!report.rows[1].has_page_ref);
    let shell = prefix_shell(&xml).unwrap();
    let layout = shell.slot_meta.native_toc.as_ref().unwrap();
    assert_eq!(layout, &report.layout);
    assert_eq!(layout.prefix_max_level, Some(3));
    assert!(layout.title_style.is_none());
    let spacing = layout.levels[0].spacing.as_ref().unwrap();
    assert_eq!(
        (spacing.line, spacing.before, spacing.after),
        (360, Some(0), Some(0))
    );
    assert_eq!(shell.prefix_xml.matches(PREFIX_TOC_ANCHOR).count(), 1);
    assert!(
        shell.prefix_xml.find(PREFIX_TOC_ANCHOR).unwrap() < shell.prefix_xml.find("10110").unwrap()
    );
    assert!(shell.suffix_xml.contains("Suffix"));
    let bytes = write_sanitized_dotx_bytes(&shell, &metadata(&shell)).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    for path in ["word/document.xml", "customXml/item1.xml"] {
        let mut xml = String::new();
        zip.by_name(path).unwrap().read_to_string(&mut xml).unwrap();
        for obsolete in [
            "Obsolete",
            "_TocA",
            "_Gone",
            "9999",
            "8888",
            "PAGEREF",
            "Editable",
            "commentRange",
        ] {
            assert!(!xml.contains(obsolete), "{path} retained {obsolete}");
        }
    }
    let saved = sanitize_dotx_bytes(&bytes).unwrap();
    assert_eq!(saved.managed_slot_meta(), &shell.slot_meta);
    assert_eq!(compute_shell_hash(&saved), compute_shell_hash(&shell));
}

#[test]
fn complex_prefix_rejects_unproven_grammar_and_cuts() {
    for field in [
        FIELD.replace(r#"\u "#, r#"\t "custom" "#),
        FIELD.replace("1-3", "1-5"),
        FIELD.replace("PAGEREF _TocA", "PAGEREF _Other"),
        FIELD.replace("PAGEREF", "INCLUDETEXT"),
        FIELD.replacen("<w:r>", "<w:r><w:t>Other</w:t>", 1),
        FIELD.replace("8888", "Missing"),
        FIELD.replace("<w:tab/>", "<w:tab/><w:drawing/>"),
        FIELD.replace("<w:pPr>", "<w:pPr><w:sectPr/>"),
        FIELD.replace("<w:pPr>", "<w:pPr xmlns:w=\"urn:fake\">"),
        FIELD.replace(
            r#"w:commentReference w:id="8""#,
            r#"w:commentReference w:id="9""#,
        ),
        FIELD.replace(
            "<w:commentRangeEnd",
            "<w:r><w:t>After</w:t></w:r><w:commentRangeEnd",
        ),
        FIELD.replace("w:lineRule=\"auto\"", "w:lineRule=\"exact\""),
        FIELD.replace(
            r#"<w:p><w:r><w:fldChar w:fldCharType="end"/>"#,
            "<w:p><w:r>",
        ),
    ] {
        assert_ne!(field, FIELD);
        assert!(prefix_shell(&format!("{field}{REST}")).is_err(), "{field}");
    }
    let input = prefix_package(&format!("{FIELD}{REST}"));
    let exclude = |end| SlotExtractionRequest::UserTopLevelRange {
        start_child_idx: 5,
        end_child_idx_exclusive: 6,
        excluded_ranges: vec![crate::models::BodyChildRange {
            start_child_idx: 1,
            end_child_idx_exclusive: end,
        }],
    };
    for mode in [SlotExtractionRequest::user_range(2, 6), exclude(3)] {
        assert!(sanitize_source_word_bytes_with_mode(&input, mode).is_err());
    }
    for mode in [
        SlotExtractionRequest::user_range(1, 6),
        exclude(4),
        SlotExtractionRequest::StyleOnly,
    ] {
        let shell = sanitize_source_word_bytes_with_mode(&input, mode).unwrap();
        assert!(shell.slot_meta.native_toc.is_none());
        assert!(!shell.prefix_xml.contains(PREFIX_TOC_ANCHOR));
    }
}

#[test]
fn only_replaced_field_references_are_discarded() {
    let suffix =
        r#"<w:p><w:hyperlink w:anchor="_TocA"><w:r><w:t>Jump</w:t></w:r></w:hyperlink></w:p>"#;
    let body = format!("{FIELD}{REST}");
    assert!(prefix_shell(&format!("{body}{suffix}")).is_err());
    let hf = format!(
        r#"<w:hdr xmlns:w="{W_NS}"><w:p><w:fldSimple w:instr=" REF _TocA "/></w:p></w:hdr>"#
    );
    let package = package(&[
        ("word/document.xml", &document(&body)),
        ("word/styles.xml", STYLES),
        ("word/header1.xml", &hf),
    ]);
    assert!(sanitize_source_word_bytes_with_mode(
        &package,
        SlotExtractionRequest::user_range(5, 6)
    )
    .is_err());
    let fixed =
        r#"<w:p><w:bookmarkStart w:id="99" w:name="Live"/><w:bookmarkEnd w:id="99"/></w:p>"#;
    let link = suffix.replace("_TocA", "Live");
    let shell = prefix_shell(&format!("{body}{fixed}{link}")).unwrap();
    assert!(shell.suffix_xml.contains("w:anchor=\"Live\""));
    let duplicate = fixed.replace("99", "100");
    assert!(prefix_shell(&format!("{body}{fixed}{duplicate}{link}")).is_err());
    assert!(prefix_shell(&format!(
        "{body}{}{link}",
        fixed.replace("<w:bookmarkEnd w:id=\"99\"/>", "")
    ))
    .is_err());
}

#[test]
fn reserved_prefix_anchor_is_one_direct_clean_marker_with_exclusive_layout_metadata() {
    let body = format!("{FIELD}{REST}");
    let shell = prefix_shell(&body).unwrap();
    let marker = PREFIX_TOC_ANCHOR;
    let dirty = marker.replace("<w:sdtContent/>", "<w:sdtContent><w:p/></w:sdtContent>");
    for forged in [
        marker.to_owned(),
        marker.replace("od:toc", "OD&#x3a;TOC"),
        dirty.clone(),
    ] {
        assert!(prefix_shell(&format!("{body}{forged}")).is_err());
    }
    for replacement in [
        String::new(),
        marker.repeat(2),
        dirty,
        format!("<w:p>{marker}</w:p>"),
    ] {
        let mut changed = shell.clone();
        changed.prefix_xml = shell.prefix_xml.replace(marker, &replacement);
        assert!(write_sanitized_dotx_bytes(&changed, &metadata(&changed)).is_err());
    }
    let mut meta = metadata(&shell);
    meta.slot_meta.as_mut().unwrap().native_toc = None;
    assert!(write_sanitized_dotx_bytes(&shell, &meta).is_err());
    for i in 0..6 {
        let mut invalid = metadata(&shell);
        let layout = invalid
            .slot_meta
            .as_mut()
            .unwrap()
            .native_toc
            .as_mut()
            .unwrap();
        match i {
            0 => layout.title_style = Some("Title".into()),
            1 => layout.prefix_max_level = None,
            2 => layout.prefix_max_level = Some(5),
            3 => layout.levels[0].style_id = "Link".into(),
            4 => layout.levels[0].spacing.as_mut().unwrap().line = 0,
            _ => layout.levels[0].level = 4,
        }
        assert!(write_sanitized_dotx_bytes(&shell, &invalid).is_err());
    }

    let bytes = write_sanitized_dotx_bytes(&shell, &metadata(&shell)).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    let mut doc = String::new();
    let mut item = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc)
        .unwrap();
    zip.by_name("customXml/item1.xml")
        .unwrap()
        .read_to_string(&mut item)
        .unwrap();
    for tampered in [
        doc.replace(marker, ""),
        doc.replace(marker, &marker.repeat(2)),
        doc.replace("Suffix", "Changed"),
    ] {
        assert_ne!(tampered, doc);
        let bytes = package(&[
            ("word/document.xml", &tampered),
            ("word/styles.xml", STYLES),
            ("customXml/item1.xml", &item),
        ]);
        assert!(sanitize_dotx_bytes(&bytes).is_err());
    }
}

#[test]
fn retained_fields_require_proven_targets_in_body_and_other_stories() {
    let body = format!("{FIELD}{REST}");
    let simple = r#"<w:p><w:fldSimple w:instr=' NOTEREF Missing \h '/></w:p>"#;
    let complex = r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> noTE</w:instrText></w:r></w:p>
<w:p><w:r><w:instrText>Ref &quot;Missing&quot; \h </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r></w:p>"#;
    for field in [simple, complex] {
        let err = prefix_shell(&format!("{body}{field}")).unwrap_err();
        assert!(err.contains("书签引用"), "{err}");
        for (path, root) in [("word/header1.xml", "hdr"), ("word/footer1.xml", "ftr")] {
            let story = format!(r#"<w:{root} xmlns:w="{W_NS}">{field}</w:{root}>"#);
            let bytes = package(&[
                ("word/document.xml", &document(&body)),
                ("word/styles.xml", STYLES),
                (path, &story),
            ]);
            let err = sanitize_source_word_bytes_with_mode(
                &bytes,
                SlotExtractionRequest::user_range(5, 6),
            )
            .unwrap_err();
            assert!(err.contains("书签引用"), "{path}: {err}");
        }
        let mut shell = prefix_shell(&body).unwrap();
        shell.prefix_xml.push_str(field);
        assert!(write_sanitized_dotx_bytes(&shell, &metadata(&shell)).is_err());
    }
    // Other import modes retain their original policy.
    let plain = prefix_package(&format!("<w:p/>{simple}"));
    assert!(
        sanitize_source_word_bytes_with_mode(&plain, SlotExtractionRequest::user_range(1, 2))
            .is_ok()
    );
}

#[test]
fn retained_fields_distinguish_bookmark_names_from_note_marks_and_ambiguous_arguments() {
    let body = format!(
        r#"{FIELD}{REST}<w:p><w:bookmarkStart w:id="99" w:name="Live"/><w:bookmarkEnd w:id="99"/></w:p>"#
    );
    let input = |code: &str| format!(r#"{body}<w:p><w:fldSimple w:instr='{code}'/></w:p>"#);
    for code in [
        r"NOTEREF Live \h",
        r"FOOTREF Live",
        r"NOTEREF \h",
        r"REF Live Missing",
        r"PAGEREF Live \hidden",
        r"HYPERLINK \l Live \l Missing",
        r"INDEX \b Missing",
        r"SEQ Fig Missing",
        r"Missing",
    ] {
        assert!(prefix_shell(&input(code)).is_err(), "{code}");
    }
    for code in [
        r"REF Live \h",
        r"PAGEREF Live \h \* MERGEFORMAT",
        r"HYPERLINK \l Live",
        "PAGE",
        "NUMPAGES",
        r"TITLE \* MERGEFORMAT",
    ] {
        assert!(prefix_shell(&input(code)).is_ok(), "{code}");
    }
    let spoof = input("NOTEREF Missing").replace(
        "<w:fldSimple ",
        r#"<w:fldSimple xmlns:x="urn:other" x:instr="TITLE" "#,
    );
    assert!(prefix_shell(&spoof).is_err());
}

#[test]
fn prefix_validation_follows_surviving_header_and_inherited_footer_relationships() {
    // Field 0..3, cover 3, heading 4, section end 5 and appendix 6.
    let doc = format!(
        r#"<w:document xmlns:w="{W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>{FIELD}
<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="cover"/><w:footerReference w:type="default" r:id="foot"/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>
<w:p><w:bookmarkStart w:id="7" w:name="Heading"/><w:r><w:t>Chapter</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>
<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="main"/></w:sectPr></w:pPr><w:r><w:t>End</w:t></w:r></w:p>
<w:p><w:bookmarkStart w:id="8" w:name="Appendix"/><w:r><w:t>Tail</w:t></w:r><w:bookmarkEnd w:id="8"/></w:p>
<w:sectPr/></w:body></w:document>"#
    );
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="cover" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="customCoverHdr.xml"/>
<Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
<Relationship Id="foot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;
    let cover = format!(
        r#"<w:hdr xmlns:w="{W_NS}"><w:p><w:hyperlink w:anchor="Heading"><w:r><w:t>Heading</w:t></w:r></w:hyperlink></w:p></w:hdr>"#
    );
    let main = format!(r#"<w:hdr xmlns:w="{W_NS}"><w:p><w:r><w:t>Main</w:t></w:r></w:p></w:hdr>"#);
    let footer = format!(
        r#"<w:ftr xmlns:w="{W_NS}"><w:p><w:fldSimple w:instr=" REF Appendix "/></w:p></w:ftr>"#
    );
    let sanitize = |start, foot: &str| {
        let bytes = package(&[
            ("word/document.xml", &doc),
            ("word/styles.xml", STYLES),
            ("word/_rels/document.xml.rels", rels),
            ("word/customCoverHdr.xml", &cover),
            ("word/header2.xml", &main),
            ("word/footer1.xml", foot),
        ]);
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::user_range(start, 6))
    };

    let shell = sanitize(3, &footer).unwrap();
    assert!(shell.prefix_xml.contains(PREFIX_TOC_ANCHOR));
    assert!(!shell.headers.contains_key("word/customCoverHdr.xml"));
    assert!(shell.headers.contains_key("word/header2.xml"));
    assert!(shell.footers["word/footer1.xml"].contains("REF Appendix"));

    // The cover header now survives, while its destination is still removed.
    assert!(sanitize(4, &footer).unwrap_err().contains("书签引用"));
    // The inherited footer survives even if the cover header disappears.
    assert!(sanitize(3, &footer.replace("Appendix", "Heading"))
        .unwrap_err()
        .contains("书签引用"));
}

#[test]
fn removing_a_referenced_bookmark_cannot_redirect_to_a_same_named_survivor() {
    let body = format!("{FIELD}{REST}");
    for name in ["_TocA", "_TOCA"] {
        let other = format!(
            r#"<w:p><w:bookmarkStart w:id="99" w:name="{name}"/><w:r><w:t>Other</w:t></w:r><w:bookmarkEnd w:id="99"/>
<w:fldSimple w:instr=' HYPERLINK \l {name} '/></w:p>"#
        );
        for original in ["_TocA", "_Toc&#x41;", "_Toc&#65;"] {
            let source = REST.replace("_TocA", original);
            let error = prefix_shell(&format!("{FIELD}{source}{other}")).unwrap_err();
            assert!(error.contains("书签引用"), "{error}");
        }
        let malformed = REST.replace("_TocA", "_Toc&undefined;");
        assert!(prefix_shell(&format!("{FIELD}{malformed}{other}")).is_err());
        // The old TOC row is discarded, so an unrelated live destination is safe.
        assert!(prefix_shell(&format!("{body}{}", other.replace(name, "Independent"))).is_ok());
    }
}

#[test]
fn bookmark_aliases_cannot_redirect_a_link_or_leave_half_of_a_removed_pair() {
    let alias = r#"xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" x:name="_TocA" x:id="&#52;""#;
    let source = REST.replace(r#"w:name="_TocA" w:id="4""#, alias);
    let other = r#"<w:p><w:bookmarkStart w:id="99" w:name="_TocA"/><w:r><w:t>Other</w:t></w:r><w:bookmarkEnd w:id="99"/><w:fldSimple w:instr=' HYPERLINK \l _TocA '/></w:p>"#;
    assert!(prefix_shell(&format!("{FIELD}{source}{other}"))
        .unwrap_err()
        .contains("书签引用"));
    let duplicate = source.replace(alias, &format!(r#"{alias} w:name="Other""#));
    assert!(prefix_shell(&format!("{FIELD}{duplicate}")).is_err());
    let junk =
        r#"<w:p><w:bookmarkStart w:id="&#55;" w:name="_GoBack"/><w:bookmarkEnd w:id="7"/></w:p>"#;
    let shell = prefix_shell(&format!("{FIELD}{REST}{junk}")).unwrap();
    assert!(!shell.suffix_xml.contains("bookmarkStart"));
    assert!(!shell.suffix_xml.contains("bookmarkEnd"));
}

#[test]
fn prefix_contents_consolidation_preserves_original_title_and_post_field_addresses() {
    let title =
        r#"<w:p><w:fldSimple w:instr=" TITLE "><w:r><w:t>Cache</w:t></w:r></w:fldSimple></w:p>"#;
    let body = format!("{title}{FIELD}{title}{REST}");
    let input = prefix_package(&body);
    let zone = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 7,
        end_child_idx_exclusive: 8,
        excluded_ranges: Vec::new(),
    };
    let shell =
        sanitize_source_word_bytes_with_mode(&input, SlotExtractionRequest::from(&zone)).unwrap();
    let view = crate::template_pkg::fixed_zone_view::build_fixed_zone_text_view_with_context(
        &shell,
        "studio_session",
        Some("test"),
        None,
        None,
        None,
        true,
        None,
        Some(&input),
        Some(&zone),
    )
    .unwrap();
    let positions: Vec<_> = view
        .paragraphs
        .iter()
        .filter(|p| p.text == "Cache")
        .map(|p| p.source_child_idx)
        .collect();
    assert_eq!(positions, [Some(1), Some(5)]);
}
