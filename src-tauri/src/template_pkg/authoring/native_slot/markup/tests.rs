use super::*;

fn paragraph(properties: &str) -> String {
    format!("<w:p><w:pPr>{properties}</w:pPr></w:p>")
}

fn table(properties: &str) -> String {
    format!(
        r#"<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/>{properties}</w:tblPr><w:tblGrid><w:gridCol w:w="3450"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"#
    )
}

#[test]
fn retains_native_indents_rules_and_table_look_without_synthesizing_runs() {
    let rule = paragraph(concat!(
        r#"<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="C00000"/></w:pBdr>"#,
        r#"<w:spacing w:lineRule="exact" w:line="560" w:before="240" w:after="0"/>"#,
        r#"<w:ind w:firstLineChars="200" w:firstLine="400"/>"#
    ));
    let look = table(concat!(
        r#"<w:tblLook w:firstColumn="1" w:firstRow="1" w:lastColumn="0""#,
        r#" w:lastRow="0" w:noHBand="0" w:noVBand="1" w:val="04A0"/>"#
    ));
    check(&format!("{rule}{look}{rule}"), false).unwrap();
    for bad in [
        rule.replace("400", "-1"),
        rule.replace("200", "31681"),
        rule.replace("firstLineChars", "hangingChars"),
        rule.replace("w:firstLineChars", "xmlns:firstLineChars"),
        rule.replace("w:sz=\"12\"", "w:sz=\"97\""),
        rule.replace("bottom", "insideH"),
        rule.replace("w:val=\"single\"", ""),
        paragraph("<w:pBdr/>"),
        paragraph("<w:ind/>"),
        look.replace("04A0", "04A1"),
        look.replace("04A0", "04G0"),
        look.replace("04A0", "A0"),
        look.replace("04A0", "00A0"),
        look.replace("firstColumn", "lastRow"),
        look.replace("w:firstColumn", "r:id"),
        look.replace("w:firstColumn", "xmlns:firstColumn"),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn a_story_reference_needs_one_typed_slot_on_the_section() {
    let footer = r#"<w:footerReference w:type="default" r:id="rId9"/>"#;
    let section = format!(
        r#"<w:sectPr w:rsidR="00AA00FF" w:rsidRPr="0000000A" w:rsidSect="0000000B"><w:headerReference w:type="default" r:id="h1"/><w:headerReference r:id="first" w:type="first"/>{footer}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#
    );
    check(&section, true).unwrap();
    assert!(check(&section, false).is_err());
    assert!(check(&paragraph(footer), false).is_err());
    for bad in [
        section.replace("00AA00FF", "00ZZ00FF"),
        section.replace("0000000A", "0"),
        section.replace("rsidSect", "unknown"),
        section.replace(footer, &footer.repeat(2)),
        section.replace("r:id=\"rId9\"", ""),
        section.replace("r:id", "w:id"),
        section.replace("r:id", "xmlns:id"),
        section.replace("rId9", "../footer"),
        section.replace("rId9", "rel&#57;"),
        section.replace("rId9", ""),
        section.replace("w:type=\"default\"", ""),
        section.replace("w:type=\"first\"", r#"w:type="default""#),
        section.replace("w:type=\"first\"", r#"w:type="other""#),
        section.replace("w:pgSz", "w:pgSz r:id=\"footer\""),
        section.replace(
            "w:footerReference",
            r#"w:footerReference xmlns:r="urn:other""#,
        ),
    ] {
        assert!(check(&bad, true).is_err(), "accepted {bad}");
    }
}
