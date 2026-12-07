use crate::common::xml::{
    advance_to_matching_end, emit_raw_seq_item, emit_unmatched_text_segment,
    extract_first_rpr_and_text, extract_single_attr, flatten_text_atoms, has_direct_block_child,
    parse_run_into_items_with, parse_seq_container_with, split_text_el,
    transform_paragraph_or_inline_branch_with, transform_xml_fragment_with, XmlRunSeqItem,
};
use quick_xml::events::Event;
use quick_xml::Reader;

#[test]
fn advance_to_matching_end_handles_nested_and_unclosed_subtrees() {
    let xml = "<w:p><w:r><w:t>ok</w:t></w:r></w:p><w:p>next</w:p>";
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    match reader.read_event_into(&mut buf).unwrap() {
        Event::Start(_) => {}
        other => panic!("expected Start, got {other:?}"),
    }
    let end = advance_to_matching_end(&mut reader, &mut buf).unwrap();
    assert_eq!(&xml[..end], "<w:p><w:r><w:t>ok</w:t></w:r></w:p>");
    assert_eq!(&xml[end..], "<w:p>next</w:p>");

    let unclosed = "<w:p><w:r><w:t>dangling</w:t></w:r>";
    let mut bad_reader = Reader::from_str(unclosed);
    buf.clear();
    let _ = bad_reader.read_event_into(&mut buf).unwrap();
    assert!(advance_to_matching_end(&mut bad_reader, &mut buf).is_err());
}

#[test]
fn extract_single_attr_and_first_rpr_and_split_text_el() {
    assert_eq!(
        extract_single_attr(r#"<w:fldChar w:fldCharType="begin"/>"#, "w:fldCharType").as_deref(),
        Some("begin")
    );
    assert_eq!(
        extract_single_attr(r#"<fldSimple instr=" AUTHOR "/>"#, "w:instr").as_deref(),
        Some(" AUTHOR ")
    );
    assert_eq!(
        extract_single_attr(r#"<w:t xml:space="preserve">hi</w:t>"#, "w:fldCharType"),
        None
    );

    let fld_simple = concat!(
        r#"<w:fldSimple w:instr=" DOCPROPERTY title ">"#,
        r#"<w:r><w:rPr><w:color w:val="112233"/><w:b/></w:rPr><w:t>Old </w:t></w:r>"#,
        r#"<w:r><w:rPr><w:i/></w:rPr><w:t>A &amp; B</w:t></w:r>"#,
        r#"</w:fldSimple>"#
    );
    let (rpr, text) = extract_first_rpr_and_text(fld_simple);
    assert_eq!(
        rpr.as_deref(),
        Some(r#"<w:rPr><w:color w:val="112233"/><w:b/></w:rPr>"#)
    );
    assert_eq!(text, "Old A & B");

    let empty_rpr_xml = r#"<w:r><w:rPr/><w:t>Z</w:t></w:r>"#;
    assert_eq!(
        extract_first_rpr_and_text(empty_rpr_xml),
        (Some("<w:rPr/>".to_string()), "Z".to_string())
    );

    assert_eq!(
        split_text_el(r#"<w:t xml:space="preserve">A &lt; B</w:t>"#),
        (
            r#"<w:t xml:space="preserve">"#.to_string(),
            "A < B".to_string()
        )
    );
    assert_eq!(
        split_text_el(r#"<w:t xml:space="preserve"/>"#),
        (r#"<w:t xml:space="preserve">"#.to_string(), String::new())
    );
    assert_eq!(
        split_text_el("malformed"),
        ("<w:t>".to_string(), String::new())
    );
}

#[test]
fn has_direct_block_child_distinguishes_block_and_inline_branches() {
    assert!(has_direct_block_child("<w:p><w:r><w:t>x</w:t></w:r></w:p>"));
    assert!(has_direct_block_child("<w:tbl><w:tr/></w:tbl>"));
    assert!(has_direct_block_child("<w:sdt/>"));
    assert!(!has_direct_block_child(
        "<w:r><w:t>inline</w:t></w:r><w:bookmarkStart w:id=\"1\" w:name=\"b\"/>"
    ));
    // A <w:p> inside a drawing textbox is NOT a direct child of the branch.
    assert!(!has_direct_block_child(
        "<w:drawing><w:txbxContent><w:p><w:r><w:t>box</w:t></w:r></w:p></w:txbxContent></w:drawing>"
    ));
}

#[test]
fn parse_run_into_items_with_covers_single_multi_and_nested_containers() {
    let mut items = Vec::new();
    let mut nested = |frag: &str| Ok(frag.replace("OLD", "NEW"));

    parse_run_into_items_with(
        r#"<w:r><w:rPr><w:b/></w:rPr><w:t>hello</w:t></w:r>"#,
        &mut items,
        &mut nested,
    )
    .unwrap();
    parse_run_into_items_with(
        r#"<w:r><w:rPr><w:b/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>"#,
        &mut items,
        &mut nested,
    )
    .unwrap();
    parse_run_into_items_with(
        r#"<w:r><w:instrText xml:space="preserve"> TITLE </w:instrText></w:r>"#,
        &mut items,
        &mut nested,
    )
    .unwrap();
    parse_run_into_items_with(r#"<w:r/>"#, &mut items, &mut nested).unwrap();
    parse_run_into_items_with(
        concat!(
            r#"<w:r><w:rPr><w:i/></w:rPr>"#,
            r#"<w:fldChar w:fldCharType="begin"/>"#,
            r#"<w:instrText xml:space="preserve"> DOCPROPERTY k </w:instrText>"#,
            r#"<w:fldChar w:fldCharType="separate"/>"#,
            r#"<w:t>val &amp; 1</w:t>"#,
            r#"<w:fldChar w:fldCharType="end"/>"#,
            r#"<w:fldChar w:fldCharType="other"/>"#,
            r#"<w:drawing><w:txbxContent><w:p><w:r><w:t>OLD</w:t></w:r></w:p></w:txbxContent></w:drawing>"#,
            r#"<w:br/>"#,
            r#"</w:r>"#
        ),
        &mut items,
        &mut nested,
    )
    .unwrap();

    assert!(matches!(
        &items[0],
        XmlRunSeqItem::TextAtom {
            raw_if_whole_run: Some(_),
            text,
            ..
        } if text == "hello"
    ));
    assert!(matches!(
        &items[1],
        XmlRunSeqItem::FldBegin {
            rpr: Some(r),
            fld_char_xml,
            ..
        } if r == "<w:rPr><w:b/></w:rPr>" && fld_char_xml.contains("begin")
    ));
    assert!(matches!(
        &items[2],
        XmlRunSeqItem::InstrText { text, .. } if text == " TITLE "
    ));
    assert_eq!(items[3], XmlRunSeqItem::Barrier("<w:r/>".to_string()));
    assert!(matches!(&items[4], XmlRunSeqItem::FldBegin { .. }));
    assert!(matches!(
        &items[5],
        XmlRunSeqItem::InstrText { text, .. } if text == " DOCPROPERTY k "
    ));
    assert!(matches!(&items[6], XmlRunSeqItem::FldSeparate { .. }));
    assert!(matches!(
        &items[7],
        XmlRunSeqItem::TextAtom {
            raw_if_whole_run: None,
            text,
            ..
        } if text == "val & 1"
    ));
    assert!(matches!(&items[8], XmlRunSeqItem::FldEnd { .. }));
    assert!(matches!(
        &items[9],
        XmlRunSeqItem::Barrier(raw) if raw.contains("other")
    ));
    assert!(matches!(
        &items[10],
        XmlRunSeqItem::Barrier(raw) if raw.contains("<w:t>NEW</w:t>") && !raw.contains("OLD")
    ));
    assert!(matches!(
        &items[11],
        XmlRunSeqItem::Barrier(raw) if raw.contains("<w:br/>")
    ));

    let mut emitted = String::new();
    for item in &items {
        emit_raw_seq_item(item, &mut emitted);
    }
    assert!(emitted.contains("<w:t>val &amp; 1</w:t>"));
    assert!(emitted.contains("<w:r><w:rPr><w:b/></w:rPr><w:t>hello</w:t></w:r>"));
}

#[test]
fn parse_seq_container_and_flatten_and_emit_unmatched_text_segment() {
    let inner = concat!(
        r#"<w:pPr><w:jc w:val="center"/></w:pPr>"#,
        "   ",
        r#"<w:bookmarkStart w:id="1" w:name="bm"/>"#,
        r#"<w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t>甲方：</w:t></w:r>"#,
        r#"<w:proofErr w:type="spellStart"/>"#,
        r#"<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>____</w:t></w:r>"#,
        r#"<w:bookmarkEnd w:id="1"/>"#,
        r#"<w:r><w:t xml:space="preserve"> &amp; 乙方</w:t></w:r>"#,
        r#"<w:fldSimple w:instr=" TITLE "><w:r><w:rPr><w:b/></w:rPr><w:t>DocTitle</w:t></w:r></w:fldSimple>"#,
        r#"<w:fldSimple w:instr=" PAGE "/>"#,
        r#"<w:sdt><w:sdtContent><w:r><w:t>NEST</w:t></w:r></w:sdtContent></w:sdt>"#,
        "stray"
    );
    let mut nested = |frag: &str| Ok(frag.replace("NEST", "UPDATED"));
    let items = parse_seq_container_with(inner, &mut nested).unwrap();
    assert!(matches!(&items[0], XmlRunSeqItem::Barrier(_)));
    assert!(matches!(&items[1], XmlRunSeqItem::ProofErr(ws) if ws == "   "));
    assert!(matches!(&items[2], XmlRunSeqItem::Marker(_)));
    assert!(matches!(&items[3], XmlRunSeqItem::TextAtom { .. }));
    assert!(matches!(&items[4], XmlRunSeqItem::ProofErr(_)));
    assert!(matches!(&items[5], XmlRunSeqItem::TextAtom { .. }));
    assert!(matches!(&items[6], XmlRunSeqItem::Marker(_)));
    assert!(matches!(&items[7], XmlRunSeqItem::TextAtom { .. }));
    assert!(matches!(
        &items[8],
        XmlRunSeqItem::FldSimple {
            instr,
            first_rpr: Some(rpr),
            cached_text,
            ..
        } if instr == " TITLE " && rpr == "<w:rPr><w:b/></w:rPr>" && cached_text == "DocTitle"
    ));
    assert!(matches!(
        &items[9],
        XmlRunSeqItem::FldSimple { instr, cached_text, .. } if instr == " PAGE " && cached_text.is_empty()
    ));
    assert!(matches!(
        &items[10],
        XmlRunSeqItem::Barrier(s) if s.contains("UPDATED")
    ));
    assert_eq!(items[11], XmlRunSeqItem::Barrier("stray".to_string()));

    let (combined, atoms, item_pos) = flatten_text_atoms(&items);
    assert_eq!(combined, "甲方：____ & 乙方");
    assert_eq!(atoms.len(), 3);
    assert_eq!(item_pos[0], 0);
    assert_eq!(item_pos[4], "甲方：".len());
    assert_eq!(item_pos[6], "甲方：____".len());

    let slice_start = "甲方：".len() + 1;
    let slice_end = combined.len() - "乙方".len();
    let mut seg_out = String::new();
    emit_unmatched_text_segment(&atoms, &combined, slice_start, slice_end, &mut seg_out);
    assert_eq!(
        seg_out,
        concat!(
            r#"<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">___</w:t></w:r>"#,
            r#"<w:r><w:t xml:space="preserve"> &amp; </w:t></w:r>"#,
        )
    );

    let mut empty_out = String::new();
    emit_unmatched_text_segment(&atoms, &combined, 4, 4, &mut empty_out);
    assert!(empty_out.is_empty());
}

#[test]
fn transform_xml_fragment_with_handles_block_inline_and_nested_alt_content() {
    let xml = concat!(
        r#"<w:p><w:r><w:t>Head</w:t></w:r></w:p>"#,
        r#"<mc:AlternateContent>"#,
        r#"<mc:Choice Requires="wps"><w:drawing><w:txbxContent><w:p><w:r><w:t>BoxChoice</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice>"#,
        r#"<mc:Fallback><w:p><w:r><w:t>BoxFallback</w:t></w:r></w:p></mc:Fallback>"#,
        r#"</mc:AlternateContent>"#,
        r#"<w:p><w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>"#,
        r#"<w:p/>"#
    );

    let mut seen_texts = Vec::new();
    let out = transform_xml_fragment_with(xml, &mut |items| {
        let (combined, _, _) = flatten_text_atoms(&items);
        if !combined.is_empty() {
            seen_texts.push(combined);
        }
        let mut rebuilt = String::new();
        for item in &items {
            emit_raw_seq_item(item, &mut rebuilt);
        }
        Ok(rebuilt)
    })
    .unwrap();

    assert_eq!(out, xml);
    assert_eq!(seen_texts, vec!["Head", "BoxChoice", "BoxFallback", "Link"]);

    let single = transform_paragraph_or_inline_branch_with(
        r#"<w:p><w:r><w:t>A</w:t></w:r></w:p>"#,
        &mut |items| {
            let mut s = String::new();
            for it in &items {
                emit_raw_seq_item(it, &mut s);
            }
            Ok(s.replace(">A<", ">B<"))
        },
    )
    .unwrap();
    assert_eq!(single, r#"<w:p><w:r><w:t>B</w:t></w:r></w:p>"#);

    let err = transform_xml_fragment_with(r#"<w:p><w:r><w:t>x</w:t></w:r></w:p>"#, &mut |_| {
        Err::<String, String>("boom".to_string())
    })
    .unwrap_err();
    assert_eq!(err, "boom");
}
