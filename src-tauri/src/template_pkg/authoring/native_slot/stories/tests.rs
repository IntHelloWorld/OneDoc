use super::*;
use crate::ooxml::spec::PKG_RELS_NS;
use crate::template_pkg::{
    authoring::{xml_part, Parts},
    package::serialize_dotx_zip_entries,
    sanitizer::source_shell,
    SlotExtractionRequest,
};
use zip::CompressionMethod;

const FOOTER: &str = "word/footer1.xml";
const REFERENCE: &str = r#"<w:footerReference w:type="default" r:id="f"/>"#;
const PAGE: &str = concat!(
    r#"<w:fldSimple w:instr="PAGE"><w:r><w:rPr><w:sz w:val="28"/></w:rPr>"#,
    r#"<w:t>2</w:t></w:r></w:fldSimple>"#,
);

fn fixture() -> (Vec<SafeZipEntry>, SanitizedDotxShell) {
    let mut parts = Parts::new();
    let section = format!("<w:sectPr>{REFERENCE}</w:sectPr>");
    let doc = format!(
        r#"<w:document xmlns:w="{W_NS}" xmlns:r="{REL_NS}"><w:body><w:p/><w:p/>{section}</w:body></w:document>"#
    );
    xml_part(&mut parts, "word/document.xml", doc.into_bytes());
    let rels = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}"><Relationship Id="f" Type="{REL_NS}/footer" Target="footer1.xml"/></Relationships>"#
    );
    xml_part(&mut parts, RELS, rels.into_bytes());
    let story = format!(
        r#"<?xml version='1.0' encoding='UTF-8' standalone='yes'?>
<w:ftr xmlns:w="{W_NS}"><w:p><w:pPr><w:spacing w:lineRule="exact" w:line="560" w:before="0" w:after="0"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b w:val="0"/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve"> - </w:t></w:r>{PAGE}</w:p></w:ftr>"#
    );
    xml_part(&mut parts, FOOTER, story.into_bytes());
    let bytes = serialize_dotx_zip_entries(&parts, true).unwrap();
    let shell = source_shell(&bytes, SlotExtractionRequest::user_range(1, 2), None).unwrap();
    let entries = parts
        .into_iter()
        .map(|(name, (bytes, _))| SafeZipEntry {
            name,
            bytes,
            compression: CompressionMethod::Stored,
            is_dir: false,
        })
        .collect();
    (entries, shell)
}

#[test]
fn live_page_survives_but_sanitizer_or_relationship_loss_is_rejected() {
    let (entries, shell) = fixture();
    check_original(&entries, &shell).unwrap();
    validate(&shell).unwrap();
    assert!(shell.footers[FOOTER].contains(PAGE));
    for replacement in ["", r#"<w:r><w:t>2</w:t></w:r>"#] {
        let mut changed = shell.clone();
        changed.footers.insert(
            FOOTER.into(),
            shell.footers[FOOTER].replace(PAGE, replacement),
        );
        assert!(check_original(&entries, &changed).is_err());
    }
    let mut changed = shell.clone();
    changed.doc_rels.clear();
    assert!(check_original(&entries, &changed).is_err());
    assert!(validate(&changed).is_err());
    changed = shell.clone();
    changed.footers.clear();
    assert!(check_original(&entries, &changed).is_err());
    assert!(validate(&changed).is_err());
}

#[test]
fn direct_slot_requires_consistent_story_kind_ownership_and_inventory() {
    let (_, shell) = fixture();
    for (kind, target) in [
        ("header", "footer1.xml"),
        ("footer", "header1.xml"),
        ("footer", "missing.xml"),
        ("footer", "//word/footer1.xml"),
    ] {
        let mut wrong = shell.clone();
        wrong.doc_rels[0].rel_type = format!("{REL_NS}/{kind}");
        wrong.doc_rels[0].target = target.into();
        assert!(validate(&wrong).is_err());
    }
    let mut duplicate = shell.clone();
    duplicate.doc_rels.extend(shell.doc_rels.clone());
    assert!(validate(&duplicate).is_err());
    let mut orphan = shell.clone();
    orphan
        .footers
        .insert("word/footer2.xml".into(), shell.footers[FOOTER].clone());
    assert!(validate(&orphan).is_err());
    for refs in [
        String::new(),
        format!("{REFERENCE}{REFERENCE}"),
        REFERENCE.replace("default", "odd"),
        REFERENCE.replace("footer", "header"),
    ] {
        let mut wrong = shell.clone();
        wrong.sect_pr_xml = format!("<w:sectPr>{refs}</w:sectPr>");
        assert!(validate(&wrong).is_err());
    }
}

#[test]
fn reopened_stories_reject_hidden_content_wrong_roots_external_and_nested_fields() {
    let (_, shell) = fixture();
    let story = &shell.footers[FOOTER];
    for bad in [
        story.replace(W_NS, "urn:other"),
        story.replace("w:ftr", "w:hdr"),
        story.replace("w:sz ", "w:x:sz "),
        story.replace("<w:b ", r#"<w:vanish/><w:b "#),
        story.replace("PAGE", "PAGE INCLUDEPICTURE"),
        story.replace("PAGE", "TIME"),
        story.replace("PAGE", "PA&#x47;E \\* LINK"),
        story.replace("w:instr", r#"w:fldLock="true" w:instr"#),
        story.replace(
            PAGE,
            &format!(r#"<w:fldSimple w:instr="PAGE">{PAGE}</w:fldSimple>"#),
        ),
        story.replace(">2<", ">Include<"),
        story.replace(">2<", ">{</w:t><w:t>{<"),
        story.replace("<w:r>", r#"<w:r xmlns:w="urn:other">"#),
        story.replace("<w:r>", r#"<w:r r:id="i">"#),
        format!("{story}<w:ftr/>"),
    ] {
        let mut wrong = shell.clone();
        wrong.footers.insert(FOOTER.into(), bad.clone());
        assert!(validate(&wrong).is_err(), "{bad}");
    }
}
