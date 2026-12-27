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

fn start(id: usize, name: &str) -> String {
    format!(r#"<w:bookmarkStart w:id="{id}" w:name="{name}"/>"#)
}

fn end(id: usize) -> String {
    format!(r#"<w:bookmarkEnd w:id="{id}"/>"#)
}

#[test]
fn shared_destinations_can_close_out_of_order_only_at_the_same_insertion_point() {
    let a = start(41, "_Toc12345678");
    let b = start(42, "_Hlt87654321");
    let c = start(43, "_Toc87654321");
    let (end_a, end_b, end_c) = (end(41), end(42), end(43));
    let group = format!("<w:p>{b}{a}{c}{end_b}{TEXT}{end_a}{end_c}</w:p>");
    validate(&group, "").unwrap();
    validate("", &format!("<w:p>{a}{c}{TEXT}</w:p>{end_a}{end_c}")).unwrap();
    for bad in [
        format!("<w:p>{a}{TEXT}{c}{end_a}{end_c}</w:p>"),
        format!("<w:p>{a}</w:p><w:p>{c}{end_a}{end_c}</w:p>"),
        format!("<w:p>{b}{a}{TEXT}{end_b}{end_a}</w:p>"),
        format!("<w:p>{a}{CURSOR}{end_a}{CLOSE}</w:p>"),
        format!("<w:p>{a}{c}{end_a}{end_a}</w:p>"),
        group.replace("_Toc87654321", "_Toc12345678"),
        group.replace("_Toc87654321", "_Ref87654321"),
    ] {
        assert!(validate(&bad, "").is_err());
    }
    assert!(validate(&format!("<w:p>{a}{c}</w:p>"), &format!("{end_a}{end_c}")).is_err());
}

#[test]
fn body_points_have_no_text_or_structure_and_cannot_cross_an_edge() {
    let a = start(45, "_123");
    let b = start(46, "_456");
    let (ea, eb) = (end(45), end(46));
    validate("", &format!("<w:p/>{a}{b}{ea}{eb}<w:p/>")).unwrap();
    assert!(validate(&a, &ea).is_err());
    for bad in [
        format!("{a}{TEXT}{ea}"),
        format!("{a}<w:p/>{ea}"),
        format!("{a}x{ea}"),
        format!("<w:p>{a}{ea}</w:p>"),
        format!("{a}{b}{ea}"),
        format!("{a}{ea}{ea}"),
        format!("{a}{b}{ea}{eb}").replace("_456", "_123"),
    ] {
        assert!(validate(&bad, "").is_err());
    }
}

#[test]
fn named_marks_are_bounded_unreferenced_points_or_local_cell_labels() {
    let inside = |p: &str| format!("<w:tbl><w:tr><w:tc>{p}</w:tc></w:tr></w:tbl>");
    let cell = start(50, "\u{5355}\u{5143}7");
    let user = start(51, "reportDestination");
    let link = start(52, "OLE_LINK17");
    let (a, b, c) = (end(50), end(51), end(52));
    let edge = inside(&format!("<w:p>{cell}{TEXT}{a}</w:p>"));
    let other = format!("<w:p>{user}{b}{link}{TEXT}{c}</w:p>");
    validate(&edge, &other).unwrap();
    let duplicate = format!("<w:p>{}{}</w:p>", start(61, "reportDESTINATION"), end(61));
    assert!(validate(&other, &duplicate).is_err());
    for bad in [
        inside(&format!("<w:p>{cell}</w:p><w:p>{a}</w:p>")),
        inside(&format!("<w:p>{cell}{TEXT}</w:p>")) + &inside(&format!("<w:p>{a}</w:p>")),
        inside(&format!("<w:p>{link}{TEXT}{c}</w:p>")),
        edge.replace("<w:tc>", "<w:tc xmlns:w=\"wrong\">"),
        format!("<w:p>{user}{TEXT}{b}</w:p>"),
        format!("<w:p>{link}{TEXT}</w:p><w:p>{c}</w:p>"),
        format!(r#"{other}<w:p><w:hyperlink w:anchor="reportDestination"/></w:p>"#),
    ] {
        assert!(validate("", &bad).is_err());
    }
    for name in [
        "bad name8",
        "0Label",
        "wrong-id2",
        "odPreview23",
        "odtoc123",
        "OLE_LINKinvalid",
        "alpha&#52;",
        "_123name",
        "_Ref12345678",
        "_Toc4294967296",
        &"A1".repeat(21),
    ] {
        assert!(tag(&start(59, name)).is_err(), "{name}");
    }
}
