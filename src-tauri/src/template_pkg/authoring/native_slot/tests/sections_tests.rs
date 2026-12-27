use super::*;

const LANDSCAPE: &str = concat!(
    r#"<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>"#,
    r#"<w:pgMar w:top="900" w:bottom="900" w:left="1080" w:right="1080"/></w:sectPr>"#,
);
const RESTART: &str = concat!(
    r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>"#,
    r#"<w:pgNumType w:start="7"/><w:titlePg/></w:sectPr>"#,
);

// One text-bearing closing paragraph, one ordinary editable paragraph,
// one empty closing paragraph and finally some fixed trailing content.
fn edges(first: &str, active: &str) -> (String, String) {
    let prefix = format!("<w:p><w:pPr>{first}</w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>");
    let suffix = format!("<w:p><w:pPr>{active}</w:pPr></w:p>{TAIL}");
    (prefix, suffix)
}

#[test]
fn fixed_carriers_keep_the_middle_section_and_physical_order_through_both_packages() {
    for (first, active) in [(LANDSCAPE, RESTART), (RESTART, LANDSCAPE)] {
        let (prefix, suffix) = edges(first, active);
        let bytes = source(&format!("{prefix}{BODY}{suffix}"));
        let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
        let v2 = writing(&shell);
        let v3 = master(&v2);
        let reopened = open(&v3).unwrap();
        assert_eq!(reopened.blocks, vec![paragraph("middle")]);
        assert_eq!(reopened.writing_bytes, v2);
        let (detached, entry) = validate_managed_odtpl_bytes(&reopened.writing_bytes).unwrap();
        assert_eq!(entry.slot_meta.as_ref(), Some(&shell.slot_meta));
        for checked in [&shell, &reopened.shell, &detached] {
            assert_eq!(checked.slot_meta.kind, TemplateSlotKind::BodyTag);
            assert!(checked.slot_meta.source_selection.is_none());
            assert_eq!(checked.slot_meta.slot_section_index, 1);
            assert_eq!(
                checked.slot_meta.prefix_flow,
                Some(TemplateSlotFlowMode::IndependentPage)
            );
            assert!(!checked.slot_had_inline_sect_pr);
            assert_eq!(checked.slot_sect_pr_xml, active);
            assert_eq!(checked.sect_pr_xml, SECTION);
            assert_eq!(checked.prefix_xml, prefix);
            assert_eq!(checked.suffix_xml, suffix);
        }
        for package in [&v2, &v3] {
            let parts = read_parts(package).unwrap();
            let doc = xml(&parts, DOC).unwrap();
            assert!(doc.contains(&format!("<w:body>{prefix}<w:sdt>")));
            assert!(doc.contains(&format!("</w:sdt>{suffix}{SECTION}</w:body>")));
            assert_eq!(doc.matches("od:body").count(), 1);
            assert_eq!(doc.matches("<w:sectPr").count(), 3);
            assert_eq!(doc.matches("<w:pgNumType").count(), 1);
            assert!(!doc.contains("Editable"));
        }
    }
}

#[test]
fn a_selected_carrier_cannot_be_consumed_even_inside_a_longer_range() {
    let (prefix, suffix) = edges(LANDSCAPE, RESTART);
    let bytes = source(&format!("{prefix}{BODY}{suffix}"));
    native_slot(&bytes, 1, 2).unwrap();
    for (start, end) in [(0, 1), (0, 2), (2, 3), (1, 3), (2, 4), (1, 4)] {
        assert!(
            native_slot(&bytes, start, end).is_err(),
            "accepted [{start},{end})"
        );
    }
}

#[test]
fn a_fresh_hash_cannot_move_the_active_section_or_insert_a_synthetic_carrier() {
    let (prefix, suffix) = edges(LANDSCAPE, RESTART);
    let (shell, _) = native_slot(&source(&format!("{prefix}{BODY}{suffix}")), 1, 2).unwrap();
    for mutate in [
        |s: &mut SanitizedDotxShell| s.slot_sect_pr_xml = LANDSCAPE.into(),
        |s: &mut SanitizedDotxShell| s.slot_sect_pr_xml = SECTION.into(),
        |s: &mut SanitizedDotxShell| s.slot_meta.slot_section_index = 0,
        |s: &mut SanitizedDotxShell| s.slot_had_inline_sect_pr = true,
    ] {
        let mut changed = shell.clone();
        mutate(&mut changed);
        assert!(validate(&changed).is_err());
        // writing() computes a new shell hash for this exact mutation.
        let forged = writing(&changed);
        assert!(validate_managed_odtpl_bytes(&forged).is_err());
        assert!(encode_master(&forged, vec![paragraph("middle")], None, None, vec![]).is_err());
    }
}

#[test]
fn retained_notes_equations_and_navigation_do_not_become_writing_content() {
    let section = concat!(
        r#"<w:sectPr><w:footnotePr><w:numFmt w:val="decimalEnclosedCircleChinese"/>"#,
        r#"<w:numRestart w:val="eachPage"/></w:footnotePr>"#,
        r#"<w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/>"#,
        r#"<w:formProt w:val="0"/></w:sectPr>"#
    );
    let equation = concat!(
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
        r#"<w:r><w:instrText>EQ \o(\s\up 6(n),\s\do 4(-2))</w:instrText></w:r>"#,
        r#"<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#
    );
    let points = r#"<w:bookmarkStart w:id="42" w:name="_123"/><w:bookmarkEnd w:id="42"/>"#;
    let prefix = format!("<w:p><w:pPr>{section}</w:pPr></w:p>");
    let suffix = format!("{points}{equation}{TAIL}");
    let xml = format!("{prefix}{BODY}{suffix}");
    let (shell, _) = native_slot(&source(&xml), 1, 2).unwrap();
    let reopened = open(&master(&writing(&shell))).unwrap();
    assert_eq!(reopened.shell.prefix_xml, prefix);
    assert_eq!(reopened.shell.suffix_xml, suffix);
    assert_eq!(reopened.blocks, vec![paragraph("middle")]);
    assert!(native_slot(&source(&xml), 4, 5).is_err());
    for (from, to) in [
        ("EQ ", "INCLUDETEXT "),
        ("numRestart", "footnoteReference"),
        ("eachPage", "forged"),
        ("continuous", "arbitrary"),
        ("formProt w:val=\"0\"", "formProt w:val=\"1\""),
        (
            "</w:footnotePr>",
            "<w:numRestart w:val=\"eachPage\"/></w:footnotePr>",
        ),
        ("</w:instrText>", "<w:tab/></w:instrText>"),
    ] {
        assert!(
            native_slot(&source(&xml.replace(from, to)), 1, 2).is_err(),
            "{to}"
        );
    }
}
