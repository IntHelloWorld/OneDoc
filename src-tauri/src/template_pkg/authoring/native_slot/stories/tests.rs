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

const COMPLEX: &str = concat!(
    r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
    r#"<w:r><w:instrText>PA</w:instrText></w:r>"#,
    r#"<w:r><w:instrText xml:space="preserve">GE   \* MERGEFORMAT </w:instrText></w:r>"#,
    r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r>"#,
    r#"<w:r w:rsidR="00000011"><w:rPr><w:noProof/><w:lang w:val="zh-CN"/></w:rPr><w:t>1</w:t></w:r>"#,
    r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#,
);

fn gallery() -> String {
    let control = concat!(
        r#"<w:sdt><w:sdtPr><w:id w:val="-42"/><w:docPartObj>"#,
        r#"<w:docPartGallery w:val="Page Numbers (Bottom of Page)"/>"#,
        r#"<w:docPartUnique/></w:docPartObj></w:sdtPr>"#,
        r#"<w:sdtEndPr><w:rPr><w:sz w:val="21"/></w:rPr></w:sdtEndPr>"#,
        r#"<w:sdtContent><w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr>"#,
    );
    format!(
        r#"<w:ftr xmlns:w="{W_NS}">{control}{COMPLEX}</w:p></w:sdtContent></w:sdt><w:p/></w:ftr>"#
    )
}

#[test]
fn complex_page_code_and_result_must_balance_in_one_paragraph_and_safe_control() {
    let story = gallery();
    grammar::check(&story, "ftr").unwrap();
    for bad in [
        story.replace("PA</w:instrText>", "PAGEREF </w:instrText>"),
        story.replace("MERGEFORMAT", "MERGEFORMAT \\h"),
        story.replace("separate", "begin"),
        story.replace("begin", "end"),
        story.replace("end\"", "separate\""),
        story.replace(
            "w:fldCharType=\"end\"",
            "w:fldCharType=\"end\" w:dirty=\"1\"",
        ),
        story.replace("</w:r><w:r>", "</w:r></w:p><w:p><w:r>"),
        story.replace("PA</w:instrText>", "PA</w:instrText><w:t>x</w:t>"),
        story.replace(">1<", ">1X<"),
        story.replace(COMPLEX, ""),
        story.replace(COMPLEX, &format!("{COMPLEX}{PAGE}")),
        story.replace("<w:docPartUnique/>", r#"<w:dataBinding w:xpath="any"/>"#),
        story.replace("<w:sdtPr>", r#"<w:sdtPr><w:tag w:val="od:body"/>"#),
        story.replace("Page Numbers (Bottom of Page)", "Other"),
    ] {
        assert!(grammar::check(&bad, "ftr").is_err(), "{bad}");
    }
}

#[test]
fn inline_story_ownership_includes_shared_and_dormant_references_but_no_slot_mirror() {
    let (_, mut shell) = fixture();
    shell.footers.insert(FOOTER.into(), gallery());
    for (id, num) in [("a", 1), ("b", 2), ("c", 3)] {
        let target = format!("header{num}.xml");
        let story = format!(
            r#"<w:hdr xmlns:w="{W_NS}"><w:p w:rsidRDefault="AABB1122" w:rsidP="11223344"><w:pPr><w:pStyle w:val="Heading"/><w:rPr><w:szCs w:val="21"/></w:rPr></w:pPr><w:r w:rsidRPr="11223344"><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t>{id}</w:t></w:r><w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r></w:p></w:hdr>"#
        );
        shell.headers.insert(format!("word/{target}"), story);
        shell.doc_rels.push(SanitizedRel {
            id: id.into(),
            target,
            rel_type: format!("{REL_NS}/header"),
        });
    }
    let carrier = format!(
        r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="a"/>{REFERENCE}</w:sectPr></w:pPr></w:p>"#
    );
    shell.sect_pr_xml=r#"<w:sectPr><w:headerReference w:type="default" r:id="b"/><w:headerReference w:type="first" r:id="c"/></w:sectPr>"#.into();
    shell.slot_sect_pr_xml = shell.sect_pr_xml.clone();
    shell.prefix_xml = carrier.clone();
    validate(&shell).unwrap();
    shell.prefix_xml.clear();
    shell.suffix_xml = format!("{carrier}{carrier}");
    shell.slot_sect_pr_xml = format!(
        r#"<w:sectPr><w:headerReference w:type="default" r:id="a"/>{REFERENCE}</w:sectPr>"#
    );
    validate(&shell).unwrap();
    for prefix in [
        String::new(),
        carrier.replace("r:id=\"a\"", "r:id=\"f\""),
        carrier.replace(REFERENCE, &format!("{REFERENCE}{REFERENCE}")),
        carrier.replace(REFERENCE, ""),
    ] {
        let mut changed = shell.clone();
        changed.suffix_xml = prefix;
        assert!(validate(&changed).is_err());
    }
    shell.headers.remove("word/header3.xml");
    assert!(validate(&shell).is_err());
}

const W14: &str = "http://schemas.microsoft.com/office/word/2010/wordml";
const FRAME: &str =
    r#"<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="7"/>"#;

#[test]
fn framed_page_without_cache_preserves_styles_indents_tabs_and_empty_paragraphs() {
    let xml = format!(
        r#"<w:ftr xmlns:w="{W_NS}" xmlns:w14="{W14}">
<w:p w14:paraId="000000AF" w14:textId="77777777"><w:pPr><w:pStyle w:val="Footer"/>{FRAME}
<w:ind w:firstLineChars="530" w:firstLine="900"/><w:rPr><w:rStyle w:val="Digits"/></w:rPr></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r>
<w:r><w:rPr><w:rStyle w:val="Digits"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr><w:instrText> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:pPr><w:tabs><w:tab w:val="clear" w:pos="240"/><w:tab w:val="center" w:pos="410"/></w:tabs>
<w:ind w:left="12" w:right="32"/></w:pPr><w:r><w:tab/></w:r></w:p><w:p/></w:ftr>"#
    );
    grammar::check(&xml, "ftr").unwrap();
    for bad in [
        xml.replace(W14, "urn:other"),
        xml.replace("000000AF", "80000000"),
        xml.replace("<w:p/>", r#"<w:p w14:paraId="000000af"/>"#),
        xml.replace("w:rStyle w:val", "w:rStyle w:other"),
        xml.replace("Digits", "a/b"),
        xml.replace("w:firstLineChars=", "w:hanging="),
        xml.replace("900", "31681"),
        xml.replace("410", "0240"),
        xml.replace("clear", "bar"),
        xml.replace("<w:tab/>", r#"<w:tab w:pos="10"/>"#),
        xml.replace("w:wrap=", r#"w:hRule="exact" w:wrap="#),
        xml.replace("around", "none"),
        xml.replace(FRAME, ""),
        xml.replace(" PAGE ", " TIME "),
        xml.replace("</w:instrText>", "</w:instrText><w:t>1</w:t>"),
        xml.replace(r#"<w:fldChar w:fldCharType="end"/>"#, ""),
    ] {
        assert!(grammar::check(&bad, "ftr").is_err(), "{bad}");
    }
}

const SNAPSHOT: &str = r#"<w:pPrChange w:id="27" w:author="Editor" w:date="2024-02-29T01:23:45Z"><w:pPr><w:pStyle w:val="Header"/></w:pPr></w:pPrChange>"#;

#[test]
fn only_matching_passive_header_revision_survives_the_original_story_check() {
    let xml = format!(
        r#"<w:hdr xmlns:w="{W_NS}" xmlns:w14="{W14}">
<w:p w14:paraId="000000B7" w14:textId="11111111"><w:pPr><w:pStyle w:val="Header"/>
<w:pBdr><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:pBdr>{SNAPSHOT}</w:pPr></w:p></w:hdr>"#
    );
    assert_eq!(header(&xml).unwrap(), xml);
    let declaration = format!(r#"<?xml version="1.0" encoding="UTF-8"?>{xml}"#);
    assert!(header(&declaration).unwrap().ends_with(&xml));
    assert!(header(&xml.replace("pPrChange", "sectPrChange")).is_err());
    let (mut entries, mut shell) = fixture();
    let path = "word/header1.xml";
    let rels = entries.iter_mut().find(|e| e.name == RELS).unwrap();
    rels.bytes = std::str::from_utf8(&rels.bytes)
        .unwrap()
        .replace("footer", "header")
        .into_bytes();
    let part = entries.iter_mut().find(|e| e.name == FOOTER).unwrap();
    part.name = path.into();
    part.bytes = xml.as_bytes().to_vec();
    shell.doc_rels[0].rel_type = format!("{REL_NS}/header");
    shell.doc_rels[0].target = "header1.xml".into();
    shell.sect_pr_xml = shell.sect_pr_xml.replace("footer", "header");
    shell.footers.clear();
    shell.headers.insert(path.into(), xml.clone());
    validate(&shell).unwrap();
    check_original(&entries, &shell).unwrap();
    shell.headers.insert(path.into(), xml.replace(SNAPSHOT, ""));
    assert!(check_original(&entries, &shell).is_err());
    for bad in [
        xml.replace("2024-", "2023-"),
        xml.replace("01:23", "24:23"),
        xml.replace("Editor", " "),
        xml.replace("w:id=", r#"r:id="x" w:id="#),
        xml.replace("27", "-1"),
        xml.replace("none", "single"),
        xml.replace("w:bottom", "w:top"),
        xml.replace(SNAPSHOT, &SNAPSHOT.replace("Header", "Different")),
        xml.replace(
            SNAPSHOT,
            &SNAPSHOT.replace("<w:pPr>", r#"<w:pPr xmlns:w="urn:foreign">"#),
        ),
        xml.replace(
            SNAPSHOT,
            &SNAPSHOT.replace("</w:pPr>", "<w:r><w:t>x</w:t></w:r></w:pPr>"),
        ),
        xml.replace(
            SNAPSHOT,
            &SNAPSHOT.replace("</w:pPr>", "<w:sectPr/></w:pPr>"),
        ),
        xml.replace(
            SNAPSHOT,
            &SNAPSHOT.replace("</w:pPr>", "<w:pPrChange/></w:pPr>"),
        ),
        xml.replace(SNAPSHOT, &format!("{SNAPSHOT}<w:jc w:val=\"left\"/>")),
        xml.replace(SNAPSHOT, &format!("{SNAPSHOT}{SNAPSHOT}")),
    ] {
        shell.headers.insert(path.into(), bad.clone());
        assert!(validate(&shell).is_err(), "{bad}");
    }
    assert!(grammar::check(&xml.replace("w:hdr", "w:ftr"), "ftr").is_err());
}

fn boxed_footer() -> String {
    format!(
        r##"<w:ftr xmlns:w="{W_NS}" xmlns:w14="{W14}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word">
<w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:r><w:pict w14:anchorId="A000002B">
<v:rect id="Number3" o:spid="_x0000_s1099" style="position:absolute;left:0;text-align:left;margin-top:0;margin-left:0;width:2in;height:1in;z-index:2048;mso-wrap-style:none;mso-position-horizontal:center;mso-position-horizontal-relative:margin" filled="f" fillcolor="#AABBCC" stroked="f">
<v:fill color2="#887766"/><v:textbox style="mso-fit-shape-to-text:t" inset="0,0,0,0">
<w:txbxContent><w:p w14:paraId="0000010F"><w:pPr><w:snapToGrid w:val="0"/><w:rPr><w:rFonts w:hint="eastAsia"/><w:sz w:val="21"/></w:rPr></w:pPr>
{COMPLEX}</w:p></w:txbxContent></v:textbox><w10:wrap anchorx="margin"/></v:rect>
</w:pict></w:r></w:p></w:ftr>"##
    )
}

#[test]
fn passive_page_rectangle_rejects_other_shapes_external_sources_and_mixed_content() {
    let xml = boxed_footer();
    let (_, mut shell) = fixture();
    for valid in [xml.clone(), xml.replace("left:0;text-align:left;", "")] {
        shell.footers.insert(FOOTER.into(), valid);
        validate(&shell).unwrap();
    }
    for bad in [
        xml.replace("urn:schemas-microsoft-com:vml", "urn:other"),
        xml.replace("xmlns:w10=", "xmlns:other="),
        xml.replace("xmlns:o=", "xmlns:other="),
        xml.replace("w14:anchorId", "anchorId"),
        xml.replace("A000002B", "nothex"),
        xml.replace("v:rect", "v:shape"),
        xml.replace("v:rect", "w:v:rect"),
        xml.replace("<v:rect ", r#"<v:rect href="file:///blocked" "#),
        xml.replace("o:spid=", "o:relid="),
        xml.replace("2048", "2048;left:0"),
        xml.replace("2in", "url(file:///blocked)"),
        xml.replace("2in", "0in"),
        xml.replace("margin-top:0", r"margin-top:0;mso-next-textbox:#shape"),
        xml.replace(
            "fit-shape-to-text:t",
            "fit-shape-to-text:t;visibility:hidden",
        ),
        xml.replace("<v:fill ", r#"<v:fill src="file:///blocked" "#),
        xml.replace("<v:textbox ", "<v:imagedata/><v:textbox "),
        xml.replace("<w:txbxContent>", r#"<w:txbxContent xmlns:w="urn:other">"#),
        xml.replace("</v:textbox>", "</v:textbox><o:OLEObject/>"),
        xml.replace("</w:txbxContent>", "<w:p/></w:txbxContent>"),
        xml.replace(r#"<w10:wrap anchorx="margin"/>"#, ""),
        xml.replace("</w:pict>", "</w:pict><w:t>x</w:t>"),
        xml.replace("</w:pict></w:r>", "</w:pict></w:r><w:r><w:t>x</w:t></w:r>"),
        xml.replace(COMPLEX, &format!("<w:r><w:t>x</w:t></w:r>{COMPLEX}")),
        xml.replace(COMPLEX, ""),
        xml.replace(COMPLEX, PAGE),
        xml.replace(COMPLEX, &format!("{COMPLEX}{COMPLEX}")),
        xml.replace("MERGEFORMAT", "MERGEFORMAT INCLUDEPICTURE"),
        xml.replace(">1<", "><"),
        xml.replace(">1<", ">12345678901<"),
        xml.replace(">1<", ">three<"),
    ] {
        shell.footers.insert(FOOTER.into(), bad.clone());
        assert!(validate(&shell).is_err(), "{bad}");
    }
    assert!(grammar::check(&xml.replace("w:ftr", "w:hdr"), "hdr").is_err());
}
