use super::*;

const START: &str = r#"<w:bookmarkStart w:id="0" w:name="_Hlk123456789"/>"#;
const END: &str = r#"<w:bookmarkEnd w:id="0"/>"#;
const CURSOR: &str = r#"<w:bookmarkStart w:name="_GoBack" w:id="1"/>"#;
const CLOSE: &str = r#"<w:bookmarkEnd w:id="1"/>"#;
const TEXT: &str = "<w:r><w:t>Sample</w:t></w:r>";

fn tag(xml: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    let Event::Empty(e) = reader.read_event().unwrap() else {
        panic!("test needs an empty marker");
    };
    attributes(&e)
}

#[test]
fn navigation_ranges_can_span_paragraphs_and_end_at_body_level() {
    let edge = format!("<w:p><w:pPr/>{START}{TEXT}</w:p>{END}");
    let cursor = format!("<w:p>{CURSOR}{CLOSE}</w:p>");
    validate(&edge, &cursor).unwrap();
    validate("", &format!("{edge}{cursor}")).unwrap();
    let nested = format!("<w:p>{START}{TEXT}</w:p>{cursor}<w:p>{TEXT}{END}</w:p>");
    validate(&nested, "").unwrap();
    let spelled = nested.replace(r#"w:id="0""#, r#"w:id="03""#);
    validate("", &spelled).unwrap();
}

#[test]
fn marker_attributes_are_literal_and_only_word_navigation_names_are_accepted() {
    tag(START).unwrap();
    tag(END).unwrap();
    tag(CURSOR).unwrap();
    for bad in [
        START.replace("w:bookmarkStart", "v:bookmarkStart"),
        START.replace("w:bookmarkStart", "w:x:bookmarkStart"),
        START.replace("w:name", "x:name"),
        START.replace("w:id", "w:x:id"),
        START.replace("w:id", r#"w:id="2" w:id"#),
        START.replace("w:id", r#"w:colFirst="1" w:id"#),
        START.replace("w:id", r#"xmlns:w="urn:other" w:id"#),
        START.replace(r#"w:id="0""#, ""),
        END.replace("w:id", r#"w:name="_GoBack" w:id"#),
        r#"<w:bookmarkStart w:id="0"/>"#.into(),
    ] {
        assert!(tag(&bad).is_err(), "{bad}");
    }
    for id in [
        "",
        "-1",
        "+2",
        " 3",
        "0 ",
        "&#48;",
        "1.0",
        "2147483647",
        "4294967296",
    ] {
        assert!(tag(&END.replace('0', id)).is_err(), "{id}");
    }
    for name in [
        "",
        "_goback",
        "_GoBack2",
        "_Hlk",
        "_hlk1",
        "_Hlk1x",
        "_Hlk&#49;",
        "_Toc123",
        "_Ref123",
        "Summary",
        "_Hlk1234567890123456789012345678901234567",
    ] {
        assert!(
            tag(&START.replace("_Hlk123456789", name)).is_err(),
            "{name}"
        );
    }
}

#[test]
fn ranges_cannot_cross_the_slot_overlap_improperly_or_reuse_identities() {
    let edge = format!("<w:p>{START}{END}</w:p>");
    assert!(validate(&format!("<w:p>{START}</w:p>"), END).is_err());
    for bad in [
        format!("<w:p>{END}{START}</w:p>"),
        format!("<w:p>{START}{CURSOR}{END}{CLOSE}</w:p>"),
        format!("<w:p>{START}{END}{END}</w:p>"),
        format!("<w:p>{START}{CLOSE}</w:p>"),
        format!("<w:p>{START}{}</w:p>", END.replace('0', "00")),
        edge.repeat(2),
    ] {
        assert!(validate(&bad, "").is_err(), "{bad}");
    }
    for duplicate in [
        edge.replace("_Hlk123456789", "_GoBack"),
        edge.replace(r#"w:id="0""#, r#"w:id="1""#),
        edge.replace("_Hlk123456789", "_GoBack")
            .replace(r#"w:id="0""#, r#"w:id="00""#),
    ] {
        assert!(validate(&edge, &duplicate).is_err(), "{duplicate}");
    }
}

#[test]
fn marks_cannot_contain_content_or_move_into_nested_structure() {
    for bad in [
        format!("{START}<w:p/>{END}"),
        format!("<w:p><w:r>{START}{END}</w:r></w:p>"),
        format!("<w:p><w:pPr>{START}{END}</w:pPr></w:p>"),
        format!("<w:tbl><w:tr><w:tc><w:p>{START}{END}</w:p></w:tc></w:tr></w:tbl>"),
        format!("<w:p xmlns:w=\"urn:other\">{START}{END}</w:p>"),
        format!(
            "<w:p>{}{END}</w:p>",
            START.replace("/>", ">bad</w:bookmarkStart>")
        ),
        format!(
            "<w:p>{START}{}</w:p>",
            END.replace("/>", "><w:r/></w:bookmarkEnd>")
        ),
    ] {
        assert!(validate("", &bad).is_err(), "{bad}");
    }
}

#[test]
fn a_reference_from_either_edge_excludes_a_navigation_mark() {
    let mark = format!("<w:p>{CURSOR}{CLOSE}</w:p>");
    for reference in [
        r#"<w:hyperlink w:anchor="_goback"/>"#,
        r#"<w:fldSimple w:instr="PAGEREF _GoB&#97;ck"/>"#,
        r#"<w:fldSimple w:instr="HYPERLINK \l &quot;_GoBack&quot;"/>"#,
        concat!(
            r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
            "<w:r><w:instrText>RE</w:instrText></w:r>",
            "<w:r><w:instrText>F _GoBack</w:instrText></w:r>",
            r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#,
        ),
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
    ] {
        let field = format!("<w:p>{reference}</w:p>");
        assert!(validate(&mark, &field).is_err(), "{reference}");
        assert!(
            validate("", &format!("{field}{mark}")).is_err(),
            "{reference}"
        );
    }
}
