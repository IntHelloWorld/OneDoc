use super::*;
use crate::models::{
    DotxMetadata, DotxRoleMap, FixedZoneFieldAction as Action, FixedZoneFieldLabel,
    FixedZoneTextView,
};
use crate::template_pkg::{sanitize_dotx_bytes, write_sanitized_dotx_bytes, ONEDOC_META_VERSION};

fn view(shell: &SanitizedDotxShell) -> FixedZoneTextView {
    build_fixed_zone_text_view(
        shell,
        "library_template",
        None,
        Some("tpl-main"),
        None,
        None,
        true,
        None,
    )
    .unwrap()
}

fn label(key: &str, name: &str) -> FixedZoneFieldLabel {
    FixedZoneFieldLabel {
        field_key: key.into(),
        label: name.into(),
    }
}

#[test]
fn source_offsets_link_blank_and_second_row_and_replay_without_touching_the_first_row() {
    let blank = r#"<w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">   </w:t></w:r></w:p>"#;
    let row = r#"<w:tr><w:tc><w:p><w:r><w:t>相同</w:t></w:r></w:p></w:tc></w:tr>"#;
    let shell = make_shell(&format!("{blank}<w:tbl>{row}{row}</w:tbl>"), "", vec![]);
    let original = view(&shell);
    let blank_op = select(&original.paragraphs[0], "   ", 0, "party");
    let second = select(&original.paragraphs[2], "相同", 0, "party");
    assert_eq!(original.paragraphs[2].row_index, Some(1));
    let out = apply_field_rewrites_to_shell(
        &shell,
        &[blank_op, second.clone()],
        &[label("party", "委托方")],
    )
    .unwrap();
    assert_eq!(out.fields.len(), 1);
    assert_eq!(out.fields[0].label, "委托方");
    assert_eq!(out.new_shell.prefix_xml.matches("{{party}}").count(), 2);
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:u w:val="single"/></w:rPr><w:t xml:space="preserve">{{party}}"#));
    assert!(out.new_shell.prefix_xml.contains(&format!("<w:tbl>{row}")));
    let partial = apply_field_rewrites_to_shell(&shell, &[second], &[]).unwrap();
    assert!(partial.new_shell.prefix_xml.contains(blank));
    let reset = apply_field_rewrites_to_shell(&shell, &[], &[]).unwrap();
    assert_eq!(reset.new_shell.prefix_xml, shell.prefix_xml);
    assert_eq!(reset.shell_hash, compute_shell_hash(&shell));
}

#[test]
fn split_date_uses_source_scalar_offsets_and_unchanged_month_and_day_runs() {
    let tail = r#"<w:r><w:rPr><w:i/></w:rPr><w:t>年20月20日。</w:t></w:r>"#;
    let date = format!(
        r#"<w:p><w:r><w:t>📅</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>20</w:t></w:r><w:r><w:t>20</w:t></w:r>{tail}</w:p>"#
    );
    let shell = make_shell(&date, "", vec![]);
    let op = select(&view(&shell).paragraphs[0], "2020", 0, "year");
    assert_eq!((op.char_start, op.char_end), (1, 5));
    let out = apply_field_rewrites_to_shell(&shell, std::slice::from_ref(&op), &[]).unwrap();
    assert_eq!(
        view(&out.new_shell).paragraphs[0].text,
        "📅{{year}}年20月20日。"
    );
    assert!(out.new_shell.prefix_xml.contains(tail));
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:b/></w:rPr><w:t xml:space="preserve">{{year}}"#));
    let mut stale = op.clone();
    stale.expected_selected_text = "2018".into();
    assert!(apply_field_rewrites_to_shell(&shell, &[op, stale], &[]).is_err());
    assert!(shell.prefix_xml.contains(&date));
}

#[test]
fn insert_cell_requires_a_visible_empty_origin_and_preserves_merged_grid_and_paragraph_style() {
    let prefix = concat!(
        r#"<w:p/><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p w:rsidR="AB" /></w:tc>"#,
        r#"<w:tc><w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:b/></w:rPr></w:pPr></w:p></w:tc></w:tr>"#,
        r#"<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p/><w:p><w:r><w:t>已有文字</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#
    );
    let shell = make_shell(prefix, "", vec![]);
    let v = view(&shell);
    assert_eq!(
        v.paragraphs
            .iter()
            .filter(|p| p.insertable_cell == Some(true))
            .count(),
        2
    );
    let mut first = select(&v.paragraphs[0], "", 0, "first");
    assert!(apply_field_rewrites_to_shell(&shell, &[first.clone()], &[]).is_err());
    first.action = Some(Action::InsertCell);
    let mut second = select(&v.paragraphs[1], "", 0, "second");
    second.action = Some(Action::InsertCell);
    let out = apply_field_rewrites_to_shell(&shell, &[first.clone(), second], &[]).unwrap();
    let xml = &out.new_shell.prefix_xml;
    assert!(xml.contains(r#"<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>"#));
    assert!(xml.contains(
        r#"<w:p w:rsidR="AB" ><w:r><w:t xml:space="preserve">{{first}}</w:t></w:r></w:p>"#
    ));
    assert!(
        xml.contains(r#"</w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{{second}}"#)
    );
    assert!(xml.contains(r#"<w:tcPr><w:vMerge/></w:tcPr><w:p/>"#));
    for para_index in [0, 3, 4, 5] {
        let bad = FixedZoneFieldRewriteOp {
            para_index,
            ..first.clone()
        };
        assert!(apply_field_rewrites_to_shell(&shell, &[bad], &[]).is_err());
    }
}

#[test]
fn saved_tokens_require_exact_actions_and_an_explicit_safe_literal_or_empty_decision() {
    let shell = make_shell(
        r#"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A{{pa</w:t></w:r><w:r><w:t>rty}} B{{party}}</w:t></w:r></w:p>"#,
        "",
        vec![],
    );
    let p = &view(&shell).paragraphs[0];
    for raw in ["{{party}}", "A{{party}}", "party"] {
        let bad = select(p, raw, 0, "other");
        assert!(apply_field_rewrites_to_shell(&shell, &[bad], &[]).is_err());
    }
    let mut rename = select(p, "{{party}}", 1, "other");
    rename.action = Some(Action::Rename);
    let mut replace = select(p, "{{party}}", 0, "party");
    replace.action = Some(Action::Replace);
    assert!(
        apply_field_rewrites_to_shell(&shell, &[rename.clone(), replace.clone()], &[]).is_err()
    );
    for literal in ["{{body}}", "｛｛key｝｝", "\0", "abc\n"] {
        replace.replacement_text = Some(literal.to_string());
        assert!(apply_field_rewrites_to_shell(&shell, &[replace.clone()], &[]).is_err());
    }
    replace.replacement_text = Some(" <&> ".to_string());
    let out = apply_field_rewrites_to_shell(
        &shell,
        &[replace.clone(), rename],
        &[label("other", "另一项")],
    )
    .unwrap();
    assert_eq!(out.fields.len(), 1);
    assert_eq!(out.fields[0].label, "另一项");
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:b/></w:rPr><w:t xml:space="preserve"> &lt;&amp;&gt; </w:t>"#));
    assert_eq!(view(&out.new_shell).paragraphs[0].text, "A <&>  B{{other}}");
    replace.replacement_text = Some(String::new());
    let out = apply_field_rewrites_to_shell(&shell, &[replace.clone()], &[]).unwrap();
    assert_eq!(view(&out.new_shell).paragraphs[0].text, "A B{{party}}");
    replace.field_key = "wrong".into();
    assert!(apply_field_rewrites_to_shell(&shell, &[replace], &[]).is_err());
}

#[test]
fn explicit_replacement_must_not_capture_an_adjacent_saved_marker() {
    let shell = make_shell("<w:p><w:r><w:t>{{a}}{{b}}</w:t></w:r></w:p>", "", vec![]);
    let mut op = select(&view(&shell).paragraphs[0], "{{a}}", 0, "a");
    op.action = Some(Action::Replace);
    for replacement in ["{", "｛", "{｛body｝}"] {
        op.replacement_text = Some(replacement.into());
        assert!(apply_field_rewrites_to_shell(&shell, std::slice::from_ref(&op), &[]).is_err());
    }
    op.replacement_text = Some(String::new());
    let out = apply_field_rewrites_to_shell(&shell, &[op], &[]).unwrap();
    assert_eq!(view(&out.new_shell).paragraphs[0].text, "{{b}}");
}

#[test]
fn non_ascii_saved_marker_uses_the_same_machine_key_in_view_and_registry() {
    let shell = make_shell(
        "<w:p><w:r><w:t>🌙{{ 合同名 }}</w:t></w:r></w:p>",
        "",
        vec![],
    );
    let v = view(&shell);
    let token = &v.paragraphs[0].existing_tokens[0];
    assert_eq!(token.field_key, v.fields[0].key);
    assert_eq!(token.char_start, 1);
    let mut op = select(&v.paragraphs[0], &token.raw_token, 0, &token.field_key);
    op.action = Some(Action::Replace);
    op.replacement_text = Some("新文字".into());
    let out = apply_field_rewrites_to_shell(&shell, &[op], &[]).unwrap();
    assert!(out.fields.is_empty());
    assert_eq!(view(&out.new_shell).paragraphs[0].text, "🌙新文字");
}

#[test]
fn logical_choice_group_is_validated_and_replaced_in_every_representation() {
    let p = r#"<w:p><w:r><w:t>{{same}}</w:t></w:r></w:p>"#;
    let alt = format!(
        r#"<mc:AlternateContent><mc:Choice Requires="wps">{p}</mc:Choice><mc:Choice Requires="v">{p}</mc:Choice><mc:Fallback>{p}</mc:Fallback></mc:AlternateContent>"#
    );
    let shell = make_shell(&alt, "", vec![]);
    let v = view(&shell);
    assert_eq!(v.paragraphs.len(), 3);
    assert!(v
        .paragraphs
        .iter()
        .all(|p| p.canonical_para_index == Some(0)));
    let mut op = select(&v.paragraphs[2], "{{same}}", 0, "same");
    op.action = Some(Action::Replace);
    op.replacement_text = Some("确认".into());
    let out = apply_field_rewrites_to_shell(&shell, &[op.clone()], &[]).unwrap();
    assert!(out.fields.is_empty());
    assert_eq!(out.new_shell.prefix_xml.matches("确认").count(), 3);
    let mut clear = op.clone();
    clear.replacement_text = Some(String::new());
    let blank = apply_field_rewrites_to_shell(&shell, &[clear], &[]).unwrap();
    let projected = view(&blank.new_shell);
    assert_eq!(projected.paragraphs.len(), 3);
    assert!(projected.paragraphs.iter().all(|p| p.text.is_empty()
        && p.insertable_cell.is_none()
        && p.canonical_para_index == Some(0)));
    assert!(projected.fields.is_empty());
    let other = FixedZoneFieldRewriteOp {
        para_index: 0,
        replacement_text: Some("冲突".into()),
        ..op.clone()
    };
    assert!(apply_field_rewrites_to_shell(&shell, &[op.clone(), other], &[]).is_err());
    let bad = make_shell(&alt.replacen("{{same}}", "{{diff}}", 1), "", vec![]);
    assert!(apply_field_rewrites_to_shell(&bad, &[op], &[])
        .unwrap_err()
        .contains("ALT_CONTENT_UNPAIRED"));
}

#[test]
fn display_labels_survive_package_roundtrip_and_cannot_bind_foreign_custom_properties() {
    let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{{party}} / {{party}}</w:t></w:r></w:p><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#;
    let bytes = build_zip_bytes(&[("word/document.xml", doc)]);
    let source =
        sanitize_source_word_bytes_with_mode(&bytes, SlotExtractionRequest::AutoStrict).unwrap();
    for invalid in [
        vec![label("unknown", "other")],
        vec![label("party", "   ")],
        vec![label("party", "A"), label("party", "B")],
    ] {
        assert!(apply_field_rewrites_to_shell(&source, &[], &invalid).is_err());
    }
    let projected =
        apply_field_rewrites_to_shell(&source, &[], &[label("party", "Company")]).unwrap();
    let names = crate::template_pkg::doc_props::allowed_field_prop_names(&projected.fields);
    assert!(names.contains("party"));
    assert!(!names.contains("Company"));
    let meta = DotxMetadata {
        template_id: "tpl-party".into(),
        shell_hash: projected.shell_hash,
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json"))
            .unwrap(),
        role_map: DotxRoleMap::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(source.slot_meta),
        fields: Some(projected.fields),
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let package = write_sanitized_dotx_bytes(&projected.new_shell, &meta).unwrap();
    let reopened = sanitize_dotx_bytes(&package).unwrap();
    assert_eq!(view(&reopened).fields[0].label, "Company");
    let mut unlink = select(&view(&reopened).paragraphs[0], "{{party}}", 1, "separate");
    unlink.action = Some(Action::Rename);
    let out = apply_field_rewrites_to_shell(&reopened, &[unlink], &[]).unwrap();
    assert_eq!(out.fields[0].label, "Company");
    assert_eq!(out.fields[1].label, "separate");
    assert_eq!(reopened.fields[0].label, "Company");
}
