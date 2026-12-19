use super::*;
use crate::models::{
    DotxMetadata, DotxRoleMap, FixedZoneFieldAction as Action, FixedZoneFieldLabel,
    FixedZoneTextView,
};
use crate::ooxml::spec::W_NS;
use crate::template_pkg::{
    classify_fixed_zone_reload_fields, rebindable_title::KIND, sanitize_dotx_bytes,
    write_sanitized_dotx_bytes, ONEDOC_META_VERSION,
};
use std::io::Read;

const BEGIN: &str = r#"<w:r><w:rPr><w:i/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>"#;
const CODE: &str = concat!(
    r#"<w:r><w:instrText xml:space="preserve"> T</w:instrText></w:r>"#,
    r#"<w:r><w:instrText>ITLE  OldArgument  \* MERGEFORMAT</w:instrText></w:r>"#,
    r#"<w:r><w:instrText xml:space="preserve"> </w:instrText></w:r>"#
);
const SEP: &str = r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r>"#;
const RESULT: &str = r#"<w:r w:rsidR="ABCDEF12"><w:rPr><w:b/><w:color w:val="334455"/><w:u w:val="single"/></w:rPr><w:t>OldCache</w:t></w:r>"#;
const END: &str = r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#;
const SIMPLE: &str = r#"<w:fldSimple w:instr=" TITLE \* MERGEFORMAT "><w:r><w:rPr><w:i/></w:rPr><w:t>SecondCache</w:t></w:r></w:fldSimple>"#;
const EMPTY_STYLE: &str = r#"<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr></w:r>"#;

fn complex() -> String {
    format!("{BEGIN}{CODE}{SEP}{RESULT}{END}")
}
fn view(shell: &SanitizedDotxShell) -> FixedZoneTextView {
    build_fixed_zone_text_view(
        shell,
        "studio_session",
        Some("test"),
        None,
        None,
        None,
        true,
        None,
    )
    .unwrap()
}
fn mark(
    para: &crate::models::FixedZoneParaItem,
    text: &str,
    n: usize,
    key: &str,
) -> FixedZoneFieldRewriteOp {
    let mut op = select(para, text, n, key);
    op.action = Some(Action::Mark);
    op
}

#[test]
fn mark_only_the_chosen_occurrence_preserving_the_result_run_and_other_title_fields() {
    let title = complex();
    let first = format!(
        r#"<w:p><w:r><w:t>🌐OldCache</w:t></w:r>{EMPTY_STYLE}{title}{SIMPLE}<w:r><w:tab/></w:r></w:p>"#
    );
    let hdr = format!("<w:hdr><w:p>{title}</w:p></w:hdr>");
    let shell = make_shell(
        &first,
        &format!("<w:p>{title}</w:p>"),
        vec![("word/header1.xml", &hdr)],
    );
    let initial = view(&shell);
    let para = &initial.paragraphs[0];
    let spans = &para.locked_spans;
    assert_eq!(
        (spans[0].kind.as_str(), spans[0].label.as_str()),
        (KIND, "TITLE")
    );
    assert_eq!((spans[0].char_start, spans[0].char_end), (9, 17));
    assert_eq!(spans[1].kind, KIND);
    assert_eq!(initial.paragraphs[1].locked_spans[0].kind, KIND);
    assert_eq!(initial.paragraphs[2].locked_spans[0].kind, "complex_field");
    let op = mark(para, "OldCache", 1, "cover");
    let json = serde_json::to_value(&op).unwrap();
    assert_eq!(json["action"], "mark");
    let op: FixedZoneFieldRewriteOp = serde_json::from_value(json).unwrap();
    let out = apply_field_rewrites_to_shell(&shell, std::slice::from_ref(&op), &[]).unwrap();
    let replacement = RESULT.replace("<w:t>OldCache", r#"<w:t xml:space="preserve">{{cover}}"#);
    assert_eq!(
        out.new_shell.prefix_xml,
        shell.prefix_xml.replace(&title, &replacement)
    );
    assert_eq!(out.new_shell.suffix_xml, shell.suffix_xml);
    assert_eq!(out.new_shell.headers, shell.headers);
    assert!(out
        .fields
        .iter()
        .any(|f| f.key == "title" && f.source_kind == "core_property"));
    assert!(out
        .fields
        .iter()
        .any(|f| f.key == "cover" && f.source_kind == "placeholder"));
    let second = mark(&initial.paragraphs[1], "OldCache", 0, "appendix");
    let both = apply_field_rewrites_to_shell(&shell, &[op, second], &[]).unwrap();
    assert!(both.new_shell.suffix_xml.contains("{{appendix}}"));
    let reset = apply_field_rewrites_to_shell(&shell, &[], &[]).unwrap();
    assert_eq!(reset.new_shell.prefix_xml, shell.prefix_xml);
    assert_eq!(reset.shell_hash, compute_shell_hash(&shell));
}

#[test]
fn title_cache_rejects_nonexact_stale_implicit_and_self_referential_edits() {
    let shell = make_shell(
        &format!("<w:p><w:r><w:t>A</w:t></w:r>{}</w:p>", complex()),
        "",
        vec![],
    );
    let p = &view(&shell).paragraphs[0];
    let ok = mark(p, "OldCache", 0, "independent");
    let mut stale = ok.clone();
    stale.expected_selected_text = "Changed!".into();
    let mut moved = ok.clone();
    moved.occurrence_index = 1;
    let mut rename = ok.clone();
    rename.action = Some(Action::Rename);
    for invalid in [
        select(p, "OldCache", 0, "implicit"),
        mark(p, "Old", 0, "partial"),
        mark(p, "AOldCache", 0, "cross"),
        mark(p, "OldCache", 0, "TiTle"),
        mark(p, "OldCache", 0, "body"),
        stale,
        moved,
        rename,
    ] {
        assert!(apply_field_rewrites_to_shell(&shell, &[invalid], &[]).is_err());
    }
    assert!(apply_field_rewrites_to_shell(&shell, &[ok.clone(), ok], &[]).is_err());
    let adjacent = make_shell(
        &format!("<w:p><w:r><w:t>{{</w:t></w:r>{}</w:p>", complex()),
        "",
        vec![],
    );
    let bad = mark(&view(&adjacent).paragraphs[0], "OldCache", 0, "cover");
    assert!(apply_field_rewrites_to_shell(&adjacent, &[bad], &[]).is_err());
}

#[test]
fn unsupported_titles_stay_protected_even_with_an_explicit_mark() {
    let title = complex();
    let para = format!("<w:p>{title}</w:p>");
    for body in [
        para.replace(
            "w:fldCharType=\"begin\"",
            "w:fldLock=\"1\" w:fldCharType=\"begin\"",
        ),
        para.replace("OldArgument", "a b"),
        para.replace("MERGEFORMAT", "MERGEFORMAT \\unexpected"),
        para.replace("ITLE", "IME"),
        para.replace(END, ""),
        para.replace(SEP, &format!("{SEP}{SEP}")),
        para.replace(RESULT, &format!("{RESULT}{RESULT}")),
        para.replace("<w:t>OldCache", "<w:t>New</w:t><w:t>OldCache"),
        para.replace("<w:t>OldCache", "<w:tab/><w:t>OldCache"),
        para.replace("<w:b/>", "<w:rPrChange/>"),
        para.replace("<w:t>OldCache", "<w:t>{{OldCache}}"),
        para.replace(RESULT, &format!("<w:ins>{RESULT}</w:ins>")),
        para.replace("<w:p>", r#"<w:p xmlns:w="urn:fake">"#),
        format!(
            r#"<w:p><w:bookmarkStart w:id="1" w:name="mark"/>{title}<w:bookmarkEnd w:id="1"/></w:p>"#
        ),
        format!(
            r#"<w:p><w:bookmarkStart w:id="1" w:name="mark"/></w:p>{para}<w:p><w:bookmarkEnd w:id="1"/></w:p>"#
        ),
        format!("<w:p>{BEGIN}{CODE}{SEP}{title}{END}</w:p>"),
        format!("<w:p>{BEGIN}{CODE}{SEP}</w:p>{para}<w:p>{END}</w:p>"),
        format!("<w:sdt><w:sdtContent>{para}</w:sdtContent></w:sdt>"),
        format!("<w:tbl><w:tr><w:tc>{para}</w:tc></w:tr></w:tbl>"),
        format!(
            "<w:p>{}</w:p>",
            SIMPLE.replace("w:instr=", r#"w:fldLock="true" w:instr="#)
        ),
        format!(
            "<w:p>{}</w:p>",
            SIMPLE.replace("</w:fldSimple>", &format!("{RESULT}</w:fldSimple>"))
        ),
        format!(
            "<w:p>{}</w:p>",
            SIMPLE.replace("</w:fldSimple>", &format!("{title}</w:fldSimple>"))
        ),
    ] {
        let shell = make_shell(&body, "", vec![]);
        for p in view(&shell).paragraphs {
            for span in &p.locked_spans {
                assert_ne!(span.kind, KIND, "{body}");
                let op = mark(&p, &span.text, 0, "bad");
                assert!(
                    apply_field_rewrites_to_shell(&shell, &[op], &[]).is_err(),
                    "{body}"
                );
            }
        }
    }
    let hdr = format!("<w:hdr>{para}</w:hdr>");
    let shell = make_shell("", "", vec![("word/header1.xml", &hdr)]);
    let op = mark(&view(&shell).paragraphs[0], "OldCache", 0, "bad");
    assert!(apply_field_rewrites_to_shell(&shell, &[op], &[]).is_err());
}

#[test]
fn independent_fields_survive_detachment_reload_and_individual_rename_without_old_literals() {
    let doc = format!(
        r#"<w:document xmlns:w="{W_NS}"><w:body><w:p>{}</w:p><w:p>{SIMPLE}</w:p><w:p/><w:sectPr/></w:body></w:document>"#,
        complex()
    );
    let header = format!(
        r#"<w:hdr xmlns:w="{W_NS}"><w:p><w:fldSimple w:instr=" TITLE "><w:r><w:t>SharedHeader</w:t></w:r></w:fldSimple></w:p></w:hdr>"#
    );
    let bytes = build_zip_bytes(&[("word/document.xml", &doc), ("word/header1.xml", &header)]);
    let shell =
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::user_range(2, 3))
            .unwrap();
    let initial = view(&shell);
    let ops = [
        mark(&initial.paragraphs[0], "OldCache", 0, "line_one"),
        mark(&initial.paragraphs[1], "SecondCache", 0, "line_two"),
    ];
    let out = apply_field_rewrites_to_shell(
        &shell,
        &ops,
        &[FixedZoneFieldLabel {
            field_key: "line_one".into(),
            label: "First line".into(),
        }],
    )
    .unwrap();
    let meta = DotxMetadata {
        template_id: "tpl-independent".into(),
        shell_hash: out.shell_hash,
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json"))
            .unwrap(),
        role_map: DotxRoleMap::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(out.new_shell.slot_meta.clone()),
        fields: Some(out.fields),
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let package = write_sanitized_dotx_bytes(&out.new_shell, &meta).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(&package)).unwrap();
    for index in 0..archive.len() {
        let mut part = archive.by_index(index).unwrap();
        let mut text = String::new();
        part.read_to_string(&mut text).unwrap();
        for private in ["OldCache", "SecondCache", "OldArgument"] {
            assert!(
                !text.contains(private),
                "{} retained {private}",
                part.name()
            );
        }
    }
    let reopened = sanitize_dotx_bytes(&package).unwrap();
    let after = view(&reopened);
    assert_eq!(
        after
            .fields
            .iter()
            .find(|f| f.key == "line_one")
            .unwrap()
            .label,
        "First line"
    );
    assert!(reopened.headers["word/header1.xml"].contains("TITLE"));
    let diff = classify_fixed_zone_reload_fields(&out.new_shell, &reopened, None).unwrap();
    assert_eq!(diff.matched.len(), 3);
    assert!(diff.needs_relocation.is_empty() && diff.invalidated.is_empty());
    let mut rename = select(&after.paragraphs[0], "{{line_one}}", 0, "new_first");
    rename.action = Some(Action::Rename);
    let changed = apply_field_rewrites_to_shell(&reopened, &[rename], &[]).unwrap();
    assert!(changed.new_shell.prefix_xml.contains("{{new_first}}"));
    assert!(changed.new_shell.prefix_xml.contains("{{line_two}}"));
    assert_eq!(changed.new_shell.headers, reopened.headers);
}

#[test]
fn field_attribute_entities_are_decoded_before_accepting_a_title_instruction() {
    let field = |instruction: &str| {
        let xml = format!(
            r#"<w:p><w:fldSimple w:instr="{instruction}"><w:r><w:t>Cached</w:t></w:r></w:fldSimple></w:p>"#
        );
        make_shell(&xml, "", vec![])
    };
    for bad in [
        "TITLE &#x5c;bad",
        "TITLE &#123;private&#125;",
        "TITLE first&#x20;second",
        "TITLE &quot;open",
        "TITLE &#xFF5B;a&#xFF5D;",
    ] {
        let shell = field(bad);
        let para = &view(&shell).paragraphs[0];
        assert_eq!(para.locked_spans[0].kind, "fld_simple", "{bad}");
        assert!(
            apply_field_rewrites_to_shell(&shell, &[mark(para, "Cached", 0, "bad")], &[]).is_err()
        );
    }
    let shell = field("TITLE &quot;two words&quot; &#92;* MERGEFORMAT");
    assert_eq!(view(&shell).paragraphs[0].locked_spans[0].kind, KIND);
}

#[test]
fn hidden_outer_field_markers_cannot_authorize_nested_or_sibling_conversions() {
    let locked = r#"<w:r><w:fldChar w:fldCharType="begin" w:fldLock="true"/></w:r><w:r><w:instrText> IF 1 </w:instrText></w:r>"#;
    let hidden = format!("<w:hyperlink>{locked}{SEP}</w:hyperlink>");
    for inner in [
        format!("{hidden}{SIMPLE}{END}"),
        format!("{hidden}{}{END}", complex()),
        format!("{hidden}{END}{SIMPLE}"),
        format!("{locked}{SEP}{SIMPLE}{END}{SIMPLE}"),
        format!("{locked}{SEP}{}{END}{SIMPLE}", complex()),
    ] {
        let shell = make_shell(&format!("<w:p>{inner}</w:p>"), "", vec![]);
        let para = &view(&shell).paragraphs[0];
        assert!(para.locked_spans.iter().all(|s| s.kind != KIND));
        if para.text.contains("SecondCache") {
            let op = mark(para, "SecondCache", 0, "bad");
            assert!(apply_field_rewrites_to_shell(&shell, &[op], &[]).is_err());
        }
    }
}
