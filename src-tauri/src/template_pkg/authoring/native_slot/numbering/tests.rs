use super::*;

const LEVEL: &str = concat!(
    r#"<w:lvl w:ilvl="0" w:tentative="0"><w:start w:val="16"/>"#,
    r#"<w:numFmt w:val="decimal"/><w:suff w:val="nothing"/>"#,
    r#"<w:lvlText w:val="(%1)"/><w:lvlJc w:val="left"/></w:lvl>"#
);
const LIST: &str = r#"<w:num w:numId="8"><w:abstractNumId w:val="0"/></w:num>"#;
const PAIR: &str = r#"<w:numPr><w:ilvl w:val="0"/><w:numId w:val="8"/></w:numPr>"#;

fn paragraph(pair: &str) -> String {
    format!("<w:p><w:pPr>{pair}</w:pPr></w:p>")
}

fn numbering() -> String {
    format!(
        r#"<w:numbering xmlns:w="{W_NS}"><w:abstractNum w:abstractNumId="0"><w:nsid w:val="00E1A323"/><w:multiLevelType w:val="singleLevel"/><w:tmpl w:val="12345ABC"/>{LEVEL}</w:abstractNum>{LIST}</w:numbering>"#
    )
}

#[test]
fn unused_definitions_still_affect_the_next_available_list_identifier() {
    let unused = HashSet::new();
    check_references(&unused, Some(&numbering())).unwrap();
    for bad in [
        numbering().replace(r#"w:numId="8""#, r#"w:numId="18446744073709551615""#),
        numbering().replace(r#"w:abstractNumId="0""#, r#"w:abstractNumId="32768""#),
        numbering().replace(LIST, &LIST.repeat(2)),
        numbering().replace("w:numbering", "x:numbering").replace(
            "<x:numbering ",
            &format!(r#"<x:numbering xmlns:x="{W_NS}" "#),
        ),
        numbering().replace(
            r#"w:numId="8""#,
            r#"numId="18446744073709551615" w:numId="8""#,
        ),
        numbering().replace(
            r#"w:abstractNumId="0""#,
            r#"w:abstractNumId="0" abstractNumId="9""#,
        ),
    ] {
        assert!(check_references(&unused, Some(&bad)).is_err());
    }
}

#[test]
fn collect_both_sides_and_resolve_only_live_lists() {
    let mut ids = HashSet::new();
    for level in ["-1", "0", "8"] {
        let cancelled =
            format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="0"/></w:numPr>"#);
        collect(&paragraph(&cancelled), &mut ids).unwrap();
    }
    assert!(ids.is_empty());
    check_references(&ids, None).unwrap();
    collect(&paragraph(PAIR), &mut ids).unwrap();
    collect(
        &format!(
            "<w:tbl><w:tr><w:tc>{}</w:tc></w:tr></w:tbl>",
            paragraph(PAIR)
        ),
        &mut ids,
    )
    .unwrap();
    assert_eq!(ids, HashSet::from([(8, 0)]));
    assert_eq!(check_references(&ids, None).unwrap_err(), MISSING);
    check_references(&ids, Some(&numbering())).unwrap();

    let second = PAIR.replace("val=\"0\"", "val=\"1\"");
    collect(&paragraph(&second), &mut ids).unwrap();
    assert_eq!(
        check_references(&ids, Some(&numbering())).unwrap_err(),
        MISSING
    );
    let extra = LEVEL
        .replace("ilvl=\"0\"", "ilvl=\"1\"")
        .replace("(%1)", "%1.%2.");
    let multi = numbering()
        .replace("singleLevel", "multilevel")
        .replace(LEVEL, &format!("{LEVEL}{extra}"));
    check_references(&ids, Some(&multi)).unwrap();
    assert!(check_references(&ids, Some(&multi.replace(LEVEL, ""))).is_err());
}

#[test]
fn clearing_a_list_cannot_hide_an_invalid_pair() {
    for invalid in [
        PAIR.to_string(),
        paragraph(&PAIR.repeat(2)),
        paragraph(&PAIR.replace("val=\"0\"", "val=\"-1\"")),
        paragraph(&PAIR.replace("val=\"0\"", "val=\"9\"")),
        paragraph(&PAIR.replace("val=\"8\"", "val=\"32768\"")),
        paragraph(&PAIR.replace("val=\"8\"", "val=\"&#56;\"")),
        paragraph(&PAIR.replace("w:numId", "x:numId")),
        paragraph(&PAIR.replace("w:val", "xmlns:val")),
        paragraph(&PAIR.replace("w:numPr", "other:numPr")),
        paragraph(&PAIR.replace(r#"<w:ilvl w:val="0"/>"#, "")),
        paragraph(&PAIR.replace(r#"<w:numId w:val="8"/>"#, "")),
        paragraph(PAIR).replace("<w:pPr>", r#"<w:pPr xmlns:w="urn:other">"#),
    ] {
        assert!(
            collect(&invalid, &mut HashSet::new()).is_err(),
            "accepted {invalid}"
        );
    }
}

#[test]
fn reject_missing_duplicate_or_ambiguous_numbering_targets() {
    let required = HashSet::from([(8, 0)]);
    let xml = numbering();
    for bad in [
        xml.replace(W_NS, "urn:foreign"),
        xml.replace(LIST, ""),
        xml.replace(LIST, &LIST.repeat(2)),
        xml.replace(
            LIST,
            &format!("{LIST}{}", LIST.replace("numId=\"8\"", "numId=\"08\"")),
        ),
        xml.replace("numId=\"8\"", "numId=\"0\""),
        xml.replace("numId=\"8\"", "numId=\"9\""),
        xml.replace("w:numId", "xmlns:numId"),
        xml.replace("w:abstractNumId w:val=\"0\"", "w:abstractNumId w:val=\"9\""),
        xml.replace("</w:num>", r#"<w:abstractNumId w:val="0"/></w:num>"#),
        xml.replace(LEVEL, ""),
        xml.replace(LEVEL, &LEVEL.repeat(2)),
        xml.replace("ilvl=\"0\"", "ilvl=\"9\""),
        xml.replace("w:ilvl", "x:ilvl"),
        xml.replace("<w:lvl ", r#"<w:lvl xmlns:w="urn:foreign" "#),
        xml.replace("(%1)", "%2"),
        xml.replace("(%1)", "%0"),
        xml.replace("(%1)", "plain"),
        xml.replace("decimal", "bullet"),
        xml.replace(
            LEVEL,
            &format!(r#"<w:numStyleLink w:val="Linked"/>{LEVEL}"#),
        ),
        xml.replace(
            "</w:num>",
            r#"<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>"#,
        ),
        xml.replace(
            "</w:abstractNum>",
            &format!(
                r#"</w:abstractNum><w:abstractNum w:abstractNumId="0">{LEVEL}</w:abstractNum>"#
            ),
        ),
        xml.replace("</w:numbering>", ""),
        xml.repeat(2),
    ] {
        assert!(
            check_references(&required, Some(&bad)).is_err(),
            "accepted {bad}"
        );
    }
}
