use super::helpers::{assert_all_xml_valid, read_zip_string, write_test_dotx};
use super::slot_assembly_tests::{make_doc, wrap_document_xml};
use crate::docx_compiler::*;
use crate::models::{DocBlock, DotxMetadata, FieldCacheHints};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{
    compute_shell_hash, sanitize_dotx_bytes, sanitize_source_word_bytes_with_mode,
    write_sanitized_dotx_bytes, SlotExtractionRequest, ONEDOC_META_VERSION,
};
use std::collections::BTreeMap;
use std::io::Cursor;
use std::sync::OnceLock;
use zip::ZipArchive;

#[path = "prefix_toc_tests.rs"]
mod prefix_tests;

const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Overview"><w:name w:val="Overview"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Fixed"><w:name w:val="Fixed"/><w:basedOn w:val="Overview"/></w:style>
<w:style w:type="paragraph" w:styleId="Contents"><w:name w:val="TOC Heading"/></w:style>
<w:style w:type="paragraph" w:styleId="Top"><w:name w:val="toc 1"/></w:style>
<w:style w:type="paragraph" w:styleId="Sub"><w:name w:val="toc 2"/></w:style>
<w:style w:type="character" w:styleId="Link"><w:name w:val="Hyperlink"/></w:style>
</w:styles>"#;
const CONTENTS: &str = r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>
<w:sdtContent>
<w:p><w:pPr><w:pStyle w:val="Contents"/></w:pPr><w:r><w:t>Old contents</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Top"/><w:tabs><w:tab w:val="right" w:pos="8660" w:leader="dot"/></w:tabs></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-2" \h \z \u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:hyperlink w:anchor="_Toc999"><w:r><w:rPr><w:rStyle w:val="Link"/></w:rPr><w:t>Old label</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>997</w:t></w:r></w:hyperlink></w:p>
<w:p><w:pPr><w:pStyle w:val="Sub"/><w:tabs><w:tab w:val="left" w:pos="970"/><w:tab w:val="right" w:pos="8660" w:leader="hyphen"/></w:tabs></w:pPr>
<w:r><w:t>9</w:t><w:tab/><w:t>Old numbered</w:t><w:tab/><w:t>998</w:t></w:r></w:p>
<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>"#;

fn fixture() -> (StyleProfile, Vec<u8>) {
    let occupied = format!("odtoc1{}", &block_bookmark_name("aa")[2..])
        .to_uppercase()
        .replacen('O', "&#79;", 1);
    let source = wrap_document_xml(&format!(
        r#"
<w:p><w:pPr><w:sectPr/></w:pPr></w:p>
<w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:bookmarkStart w:id="&#56;7" w:name="{occupied}"/><w:r><w:rPr><w:shd w:fill="EEEEDD"/></w:rPr><w:t>Fixed &amp; live</w:t></w:r><w:bookmarkEnd w:id="&#56;7"/></w:p>
<w:p><w:pPr><w:pStyle w:val="Fixed"/><w:outlineLvl w:val="9"/></w:pPr><w:r><w:t>No outline</w:t></w:r></w:p>
{CONTENTS}
<w:p><w:bookmarkStart w:id="6" w:name="_Toc999"/><w:r><w:t>Removed heading</w:t></w:r><w:bookmarkEnd w:id="6"/></w:p>
<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Appendix</w:t></w:r></w:p>
<w:sectPr><w:pgNumType w:start="6"/></w:sectPr>"#
    ));
    let bytes = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", STYLES.as_bytes()),
    ]);
    let shell =
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::user_range(3, 5))
            .unwrap();
    store_template(&shell)
}

fn store_template(shell: &crate::template_pkg::SanitizedDotxShell) -> (StyleProfile, Vec<u8>) {
    assert!(shell.slot_meta.native_toc.is_some());
    let mut style = preset_modern_report();
    style.numbering.enabled = false;
    let meta = DotxMetadata {
        template_id: "native-contents".into(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: style.clone(),
        role_map: Default::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let output = write_sanitized_dotx_bytes(shell, &meta).unwrap();
    let mut archive = ZipArchive::new(Cursor::new(output.clone())).unwrap();
    for part in ["customXml/item1.xml", "word/document.xml"] {
        let xml = read_zip_string(&mut archive, part);
        for removed in [
            "Old contents",
            "Old label",
            "Old numbered",
            "Removed heading",
            "_Toc999",
        ] {
            assert!(!xml.contains(removed));
        }
    }
    (style, output)
}

fn heading(id: &str, level: u8, text: &str) -> DocBlock {
    DocBlock::Heading {
        id: id.into(),
        level,
        text: text.into(),
        num_prefix: (level == 2).then(|| "2.1 ".into()),
        numbered: None,
        runs: None,
        layout_ref: None,
    }
}

fn doc(style: &StyleProfile) -> DocDocument {
    make_doc(
        style,
        vec![
            DocBlock::Toc {
                id: "index".into(),
                title: Some("Fresh & live".into()),
                max_level: Some(2),
            },
            heading("aa", 1, "Repeat"),
            heading("bb", 2, "Repeat"),
            heading("cc", 3, "Deep"),
        ],
    )
}

fn links(xml: &str) -> Vec<&str> {
    xml.split("<w:hyperlink w:anchor=\"")
        .skip(1)
        .map(|s| s.split('"').next().unwrap())
        .collect()
}

#[test]
fn clean_manually_zoned_shell_rebuilds_only_live_links_across_revisions() {
    let (style, bytes) = fixture();
    let mut doc = doc(&style);
    let compile = |doc: &DocDocument| {
        let bytes = compile_docx_with_native_shell_and_options(
            doc,
            &style,
            &bytes,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_all_xml_valid(&mut archive);
        read_zip_string(&mut archive, "word/document.xml")
    };
    let before = compile(&doc);
    assert!(before.contains(r#"<w:pStyle w:val="Contents"/>"#));
    assert!(before.contains("Fresh &amp; live"));
    assert_eq!(before.matches("No outline").count(), 1);
    assert_eq!(before.matches("Fixed &amp; live").count(), 2);
    assert_eq!(before.matches("Appendix").count(), 2);
    assert_eq!(before.matches("Deep").count(), 1);
    assert_eq!(before.matches("Repeat").count(), 4);
    assert!(before.contains(r#"w:pos="970""#));
    assert!(before.contains(r#"w:pos="8660" w:leader="hyphen""#));
    assert!(before.contains(r#"<w:rStyle w:val="Link"/>"#));
    assert!(!before.contains("<w:webHidden/>"));
    assert_eq!(
        before
            .matches(r#"<w:tab w:val="right" w:pos="8660""#)
            .count(),
        4
    );
    assert!(before.contains(">2.1</w:t></w:r><w:r><w:tab/>"));
    assert!(before.contains(r#"w:dirty="true""#));
    assert!(before.contains(r#"<w:bookmarkStart w:id="88" w:name="odtoc1"#));
    let targets = links(&before);
    assert_eq!(targets.len(), 4);
    assert_ne!(targets[1], targets[2]);
    assert_eq!(
        targets[1],
        format!("odtoc1{}1", &block_bookmark_name("aa")[2..])
    );
    for target in &targets {
        assert!(!is_onedoc_block_bookmark_name(target));
        assert_eq!(before.matches(&format!(r#"w:name="{target}""#)).count(), 1);
        assert_eq!(
            before.matches(&format!(" PAGEREF {target} \\h ")).count(),
            1
        );
    }
    doc.blocks[1] = heading("aa", 2, "Renamed");
    doc.blocks.remove(2);
    doc.blocks.push(heading("dd", 1, "New"));
    let after = compile(&doc);
    assert_eq!(after.matches("Renamed").count(), 2);
    assert!(after
        .split("</w:p>")
        .find(|p| p.contains("Renamed"))
        .unwrap()
        .contains(r#"w:val="Sub""#));
    assert_eq!(after.matches(">New<").count(), 2);
    assert!(!after.contains("Repeat") && !after.contains(targets[2]));
    assert_eq!(links(&after)[1], targets[1]);
    assert_eq!(links(&after).len(), 4);
}

#[test]
fn origins_and_cached_pages_include_retained_targets() {
    let (style, bytes) = fixture();
    let shell = sanitize_dotx_bytes(&bytes).unwrap();
    let doc = doc(&style);
    let probe = OnceLock::new();
    let (measured, _) = compile_docx_with_sanitized_shell_and_ledger_with_options(
        &doc,
        &style,
        &shell,
        None,
        None,
        &NativeShellCompileOptions {
            bookmark_mode: BookmarkInjectionMode::Preview,
            ..Default::default()
        },
        Some(&probe),
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(measured)).unwrap();
    let xml = read_zip_string(&mut archive, "word/document.xml");
    let NativeTocOrigin::Linked(pages) = probe.get().unwrap() else {
        panic!("lost linked targets")
    };
    let targets = links(&xml);
    assert_eq!(pages.len(), 4);
    for (i, p) in pages.iter().enumerate() {
        assert_eq!(p.destination, targets[i]);
        assert_eq!(p.printed_start, 6);
        assert_eq!(p.physical_origin.as_deref(), Some(targets[0]));
    }
    let hints = FieldCacheHints {
        heading_pages: pages
            .iter()
            .enumerate()
            .map(|(i, p)| (p.key.clone(), 6 + i))
            .collect::<BTreeMap<_, _>>(),
        total_pages: Some(9),
        converged: true,
    };
    let final_bytes = compile_docx_with_native_shell_and_options(
        &doc,
        &style,
        &bytes,
        None,
        None,
        &NativeShellCompileOptions {
            field_cache_hints: Some(&hints),
            ..Default::default()
        },
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(final_bytes)).unwrap();
    let output = read_zip_string(&mut archive, "word/document.xml");
    assert_eq!(links(&output), targets);
    assert!(!output.contains("w:dirty") && !output.contains(&block_bookmark_name("aa")));
    for (i, segment) in output.split("<w:hyperlink ").skip(1).enumerate() {
        assert!(segment
            .split("</w:hyperlink>")
            .next()
            .unwrap()
            .contains(&format!(">{}</w:t>", 6 + i)));
    }
}

#[test]
fn explicit_false_matches_the_body_for_managed_and_literal_numbering() {
    let (mut style, bytes) = fixture();
    let mut doc = doc(&style);
    let DocBlock::Heading { numbered, .. } = &mut doc.blocks[2] else {
        panic!()
    };
    *numbered = Some(false);
    for enabled in [false, true] {
        style.numbering.enabled = enabled;
        let bytes = compile_docx_with_native_shell_and_options(
            &doc,
            &style,
            &bytes,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let xml = read_zip_string(&mut archive, "word/document.xml");
        let entry = xml
            .split("<w:hyperlink ")
            .nth(3)
            .unwrap()
            .split("</w:hyperlink>")
            .next()
            .unwrap();
        let body = xml.rsplit_once("</w:hyperlink>").unwrap().1;
        assert_eq!(entry.contains(">2.1<"), !enabled);
        assert_eq!(
            entry.matches("<w:tab/>").count(),
            if enabled { 1 } else { 2 }
        );
        assert_eq!(body.contains(">2.1 Repeat<"), !enabled);
    }
}

#[test]
fn retained_title_uses_the_new_field_value_and_no_stale_cache() {
    let (style, bytes) = fixture();
    let mut shell = sanitize_dotx_bytes(&bytes).unwrap();
    shell.slot_meta = shell.managed_slot_meta().clone();
    shell.prefix_xml = shell
        .prefix_xml
        .replace("Fixed &amp; live", "{{work_title}}");
    let fields = BTreeMap::from([("work_title".to_owned(), "Live value".to_owned())]);
    let bytes = compile_docx_with_sanitized_shell_and_options(
        &doc(&style),
        &style,
        &shell,
        None,
        None,
        &NativeShellCompileOptions {
            field_values: Some(&fields),
            ..Default::default()
        },
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let xml = read_zip_string(&mut archive, "word/document.xml");
    assert_eq!(xml.matches("Live value").count(), 2);
    assert!(!xml.contains("Fixed &amp; live"));
    assert!(xml
        .split("<w:hyperlink ")
        .nth(1)
        .unwrap()
        .split("</w:hyperlink>")
        .next()
        .unwrap()
        .contains("Live value"));
}

#[test]
fn inherited_hiding_never_turns_into_a_visible_contents_row() {
    let (style, bytes) = fixture();
    let mut shell = sanitize_dotx_bytes(&bytes).unwrap();
    shell.slot_meta = shell.managed_slot_meta().clone();
    let extra = r#"
        <w:style w:type="character" w:styleId="AliasSecret"><w:rPr><x:vanish xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="AliasChild"><x:basedOn xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:val="Secret"/></w:style>
        <w:style w:type="paragraph" w:styleId="Secret"><w:rPr><w:vanish/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Secret"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
        <w:style w:type="character" w:styleId="Web"><w:rPr><w:webHidden/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="WebChild"><w:basedOn w:val="Web"/></w:style>
    "#;
    shell.styles_xml = Some(
        shell
            .styles_xml
            .as_ref()
            .unwrap()
            .replace("</w:styles>", &format!("{extra}</w:styles>")),
    );
    shell.prefix_xml.push_str(r#"
        <w:p><w:pPr><w:pStyle w:val="AliasChild"/><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Alias parent</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:r><w:rPr><w:rStyle w:val="AliasSecret"/></w:rPr><w:t>Alias hidden</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:r><w:rPr><x:rStyle xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:val="Web"/></w:rPr><w:t>Alias reference</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Child"/><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Private paragraph</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:r><w:t>Public part</w:t></w:r><w:r><w:rPr><w:rStyle w:val="WebChild"/></w:rPr><w:t>Private run</w:t></w:r></w:p>
    "#);
    let output = compile_docx_with_sanitized_shell_and_options(
        &doc(&style),
        &style,
        &shell,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(output)).unwrap();
    let xml = read_zip_string(&mut archive, "word/document.xml");
    for text in [
        "Private paragraph",
        "Private run",
        "Public part",
        "Alias parent",
        "Alias hidden",
        "Alias reference",
    ] {
        assert_eq!(xml.matches(text).count(), 1);
    }
    assert_eq!(links(&xml).len(), 4);
}

fn numbered_shell(style: &StyleProfile, bytes: &[u8]) -> crate::template_pkg::SanitizedDotxShell {
    let mut shell = sanitize_dotx_bytes(bytes).unwrap();
    shell.slot_meta = shell.managed_slot_meta().clone();
    let styles=shell.styles_xml.as_ref().unwrap().replace("</w:styles>",r#"
        <w:style w:type="paragraph" w:styleId="A"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="B"><w:name w:val="heading 2"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="7"/></w:numPr></w:pPr></w:style>
        </w:styles>"#);
    shell.styles_xml = Some(styles);
    shell.numbering_xml=Some(r#"<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="4">
            <w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:pStyle w:val="A"/><w:lvlText w:val="%1"/></w:lvl>
            <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="B"/><w:lvlText w:val="%1.%2"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="7"><w:abstractNumId w:val="4"/></w:num></w:numbering>"#.into());
    let (report, _) =
        crate::docx_inspector::inspect_studio_shell_safety(&shell, style, &Default::default());
    assert_eq!(report.affected_roles.len(), 2);
    shell.existing_meta.as_mut().unwrap().double_numbering = Some(report);
    shell
}

#[test]
fn native_counters_follow_the_current_body_despite_stale_or_missing_manual_numbers() {
    let (style, bytes) = fixture();
    let shell = numbered_shell(&style, &bytes);
    let mut doc = doc(&style);
    let compile = |doc: &DocDocument, mode: &str| {
        let bytes = compile_docx_with_sanitized_shell_and_options(
            doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions {
                heading_numbering_override: Some(mode),
                ..Default::default()
            },
        )
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        read_zip_string(&mut archive, "word/document.xml")
    };
    let a = compile(&doc, "native");
    assert!(a.contains(">3</w:t></w:r><w:r><w:tab/>"));
    assert!(a.contains(">3.1</w:t>") && !a.contains(">2.1"));
    let mut skip = heading("skip", 1, "Unnumbered");
    if let DocBlock::Heading {
        numbered,
        num_prefix,
        ..
    } = &mut skip
    {
        *numbered = Some(false);
        *num_prefix = Some("88 ".into());
    }
    doc.blocks.insert(1, heading("new", 1, "Added"));
    doc.blocks.insert(2, skip);
    let b = compile(&doc, "native");
    assert!(b.contains(">4.1</w:t>") && !b.contains(">88"));
    assert_eq!(b.matches(">Unnumbered<").count(), 2);
    doc.blocks.remove(1);
    let c = compile(&doc, "native");
    assert!(c.contains(">3.1</w:t>") && !c.contains(">4.1"));
    let plain = compile(&doc, "suppress");
    assert!(plain.contains(">2.1</w:t>") && plain.contains(">2.1 Repeat</w:t>"));
}

#[test]
fn unproven_native_counters_cannot_fall_back_to_old_numbers() {
    let (style, bytes) = fixture();
    for unsupported in ["upperRoman", "bullet"] {
        let mut shell = numbered_shell(&style, &bytes);
        shell.numbering_xml = Some(
            shell
                .numbering_xml
                .as_ref()
                .unwrap()
                .replace("decimal", unsupported),
        );
        let error = compile_docx_with_sanitized_shell_and_options(
            &doc(&style),
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions {
                heading_numbering_override: Some("native"),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(error.contains("原生标题列表"));
    }
}

#[test]
fn heading_runs_style_only_the_live_title_and_keep_contents_plain() {
    use crate::models::TextRun;
    let (style, template) = fixture();
    let mut doc = doc(&style);
    for label in ["重点 18 pt", "Renamed 24"] {
        let mut tail = TextRun::plain(label);
        tail.italic = Some(true);
        doc.blocks[1] = DocBlock::Heading {
            id: "aa".into(),
            level: 1,
            text: format!("Start {label}"),
            runs: Some(vec![TextRun::plain("Start "), tail]),
            num_prefix: None,
            numbered: Some(false),
            layout_ref: None,
        };
        let out = compile_docx_with_native_shell_and_options(
            &doc,
            &style,
            &template,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let xml = super::slot_assembly_tests::read_docx_part(&out, "word/document.xml");
        let rows = xml
            .split("</w:p>")
            .filter(|p| p.contains(label))
            .collect::<Vec<_>>();
        assert_eq!(rows.len(), 2);
        assert!(rows[0].contains(&format!("Start {label}")));
        assert!(!rows[0].contains("<w:i/>"));
        let (lead, tail) = rows[1].split_once("Start ").unwrap();
        assert!(!lead.contains("<w:i/>"));
        assert!(tail.contains("<w:i/>"));
        assert!(tail.contains(&format!(">{label}</w:t>")));
        assert_eq!(links(&xml).len(), 4);
    }
}

#[test]
fn direct_contents_use_live_word_counters_instead_of_cached_or_application_labels() {
    let (mut style, bytes) = fixture();
    let mut shell = numbered_shell(&style, &bytes);
    shell.slot_meta.native_toc = None;
    shell.slot_meta.has_prefix = false;
    shell.slot_meta.has_suffix = false;
    shell.prefix_xml.clear();
    shell.suffix_xml.clear();
    shell.existing_meta.as_mut().unwrap().source_kind =
        crate::template_pkg::authoring::WRITING.into();
    shell.numbering_xml = Some(
        shell
            .numbering_xml
            .take()
            .unwrap()
            .replace(r#"w:val="%1""#, r#"w:val="Article %1""#),
    );
    style.numbering.enabled = true;
    let mut draft = doc(&style);
    let compile = |doc: &DocDocument| {
        let probe = OnceLock::new();
        let (bytes, _) =
            compile_read_only_native_docx(doc, &style, &shell, Some("native"), None, &probe, None)
                .unwrap();
        let NativeTocOrigin::Linked(pages) = probe.into_inner().unwrap() else {
            panic!()
        };
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        (read_zip_string(&mut archive, "word/document.xml"), pages)
    };
    draft.blocks.insert(1, heading("early", 1, "First"));
    let (xml, labels) = compile(&draft);
    assert!(xml.contains(">Article 4 Repeat</w:t>"));
    assert_eq!(labels[1].native_prefix.as_deref(), Some("Article 4 "));
    assert!(xml.contains(">4.1 Repeat</w:t>"));
    draft.blocks.remove(1);
    let (xml, labels) = compile(&draft);
    assert_eq!(labels[0].native_prefix.as_deref(), Some("Article 3 "));
    assert!(xml.contains(">Article 3 Repeat</w:t>") && xml.contains(">3.1 Repeat</w:t>"));
    assert!(!xml.contains("Article 4") && !xml.contains(">2.1 Repeat"));
}
