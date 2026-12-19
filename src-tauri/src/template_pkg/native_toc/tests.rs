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
    assert_eq!(layout.title_style, "Title");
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
    layout.title_style = "NotDeclared".into();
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
