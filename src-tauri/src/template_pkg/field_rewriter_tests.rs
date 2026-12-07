use super::field_rewriter::apply_field_rewrites_to_shell;
use super::fixed_zone_view::build_fixed_zone_text_view;
use super::sanitizer::SanitizedDotxShell;
use super::shell_hash::compute_shell_hash;
use super::xml_meta::DocPropsCustomState;
use crate::models::{
    FixedZoneAltBranch, FixedZoneAltPairingStatus, FixedZoneFieldRewriteOp, TemplateSlotKind,
    TemplateSlotMeta,
};
use std::collections::BTreeMap;

fn make_shell(
    prefix_body: &str,
    suffix_body: &str,
    headers: Vec<(&str, &str)>,
) -> SanitizedDotxShell {
    let mut header_map = BTreeMap::new();
    for (k, v) in headers {
        header_map.insert(k.to_string(), v.to_string());
    }
    let has_prefix = !prefix_body.is_empty();
    let has_suffix = !suffix_body.is_empty();
    SanitizedDotxShell {
        doc_root_attrs: Vec::new(),
        body_attrs: Vec::new(),
        prefix_xml: if has_prefix {
            format!("<w:body xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\" xmlns:v=\"urn:schemas-microsoft-com:vml\">{prefix_body}</w:body>")
        } else {
            String::new()
        },
        suffix_xml: if has_suffix {
            format!("<w:body xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">{suffix_body}</w:body>")
        } else {
            String::new()
        },
        slot_sect_pr_xml: String::new(),
        sect_pr_xml: String::new(),
        slot_had_inline_sect_pr: false,
        slot_meta: TemplateSlotMeta {
            kind: TemplateSlotKind::StyleOnly,
            prefix_flow: None,
            suffix_flow: None,
            has_prefix,
            has_suffix,
            slot_section_index: 0,
        },
        styles_xml: None,
        numbering_xml: None,
        settings_xml: None,
        font_table_xml: None,
        theme_entries: BTreeMap::new(),
        headers: header_map,
        footers: BTreeMap::new(),
        part_rels: BTreeMap::new(),
        doc_rels: Vec::new(),
        media: BTreeMap::new(),
        media_exts: BTreeMap::new(),
        fonts: Vec::new(),
        doc_props_custom: DocPropsCustomState::default(),
        existing_meta: None,
        existing_item_id: None,
        fields: Vec::new(),
        diagnostics: Vec::new(),
        warnings: Vec::new(),
    }
}

#[test]
fn rewrites_cross_run_blank_preserving_first_rpr_and_bookmarks() {
    let prefix = r#"<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:bookmarkStart w:id="7" w:name="bParty"/><w:r><w:rPr><w:b/></w:rPr><w:t>甲方：__</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>__（签字）</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>"#;
    let shell = make_shell(prefix, "", vec![]);
    let old_hash = compute_shell_hash(&shell);
    let view = build_fixed_zone_text_view(
        &shell,
        "studio_session",
        Some("sess-1"),
        None,
        Some(&old_hash),
        None,
        true,
        None,
    )
    .expect("view");

    assert_eq!(view.paragraphs.len(), 1);
    assert_eq!(view.paragraphs[0].text, "甲方：____（签字）");
    assert_eq!(view.candidates.len(), 1);
    let cand = &view.candidates[0];
    assert!(!cand.default_selected, "candidates must default unchecked");
    assert!(cand.can_auto_rewrite);
    assert_eq!(cand.matched_text, "____");
    assert_eq!(cand.suggested_key, "party_a");

    let op = FixedZoneFieldRewriteOp {
        part: cand.part.clone(),
        para_index: cand.para_index,
        char_start: cand.char_start,
        char_end: cand.char_end,
        occurrence_index: cand.occurrence_index,
        expected_selected_text: cand.matched_text.clone(),
        field_key: "party_a".to_string(),
    };
    let out = apply_field_rewrites_to_shell(&shell, &[op]).expect("rewrite succeeds");

    assert_ne!(out.shell_hash, old_hash);
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:bookmarkStart w:id="7" w:name="bParty"/>"#));
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:bookmarkEnd w:id="7"/>"#));
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">甲方：</w:t></w:r>"#));
    assert!(out.new_shell.prefix_xml.contains(
        r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{{party_a}}</w:t></w:r>"#
    ));
    assert!(out
        .new_shell
        .prefix_xml
        .contains(r#"<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">（签字）</w:t></w:r>"#));
    assert!(out.fields.iter().any(|f| f.key == "party_a"));
}

#[test]
fn disambiguates_duplicate_blanks_by_occurrence_and_rejects_mismatch() {
    let prefix = r#"<w:p><w:r><w:t>甲方：____ 乙方：____</w:t></w:r></w:p>"#;
    let shell = make_shell(prefix, "", vec![]);
    let view = build_fixed_zone_text_view(
        &shell,
        "library_template",
        None,
        Some("tpl-1"),
        None,
        None,
        true,
        None,
    )
    .expect("view");

    assert_eq!(view.candidates.len(), 2);
    assert_eq!(view.candidates[0].occurrence_index, 0);
    assert_eq!(view.candidates[1].occurrence_index, 1);

    // Target ONLY the second blank.
    let second = &view.candidates[1];
    let out = apply_field_rewrites_to_shell(
        &shell,
        &[FixedZoneFieldRewriteOp {
            part: second.part.clone(),
            para_index: second.para_index,
            char_start: second.char_start,
            char_end: second.char_end,
            occurrence_index: second.occurrence_index,
            expected_selected_text: "____".to_string(),
            field_key: "party_b".to_string(),
        }],
    )
    .expect("rewrite second instance only");

    let after_view = build_fixed_zone_text_view(
        &out.new_shell,
        "library_template",
        None,
        Some("tpl-1"),
        Some(&out.shell_hash),
        None,
        true,
        None,
    )
    .expect("view after");
    assert_eq!(
        after_view.paragraphs[0].text,
        "甲方：____ 乙方：{{party_b}}"
    );

    // Wrong occurrence index must fail fast.
    let err = apply_field_rewrites_to_shell(
        &shell,
        &[FixedZoneFieldRewriteOp {
            part: second.part.clone(),
            para_index: second.para_index,
            char_start: second.char_start,
            char_end: second.char_end,
            occurrence_index: 0,
            expected_selected_text: "____".to_string(),
            field_key: "party_b".to_string(),
        }],
    )
    .expect_err("mismatched occurrence should fail");
    assert!(err.contains("不一致"));
}

#[test]
fn detects_and_blocks_protected_spans_barriers_and_table_boundaries() {
    let prefix = concat!(
        r#"<w:p>"#,
        r#"<w:fldSimple w:instr="DOCPROPERTY Author"><w:r><w:t>【作者】</w:t></w:r></w:fldSimple>"#,
        r#"<w:hyperlink r:id="rId9"><w:r><w:t>____</w:t></w:r></w:hyperlink>"#,
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#,
        r#"<w:r><w:t>前缀</w:t><w:tab/><w:t>____</w:t></w:r>"#,
        r#"</w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>____</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>____</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#
    );
    let shell = make_shell(prefix, "", vec![]);
    let view =
        build_fixed_zone_text_view(&shell, "studio_session", None, None, None, None, true, None)
            .expect("view");

    assert_eq!(view.paragraphs.len(), 3);
    assert!(view.paragraphs[0].locked_spans.len() >= 4);
    assert!(view.paragraphs[1].in_table_cell);
    assert!(view.paragraphs[2].in_table_cell);

    // Candidates inside fldSimple & hyperlink must exist with can_auto_rewrite == false.
    let blocked: Vec<_> = view
        .candidates
        .iter()
        .filter(|c| !c.can_auto_rewrite)
        .collect();
    assert!(blocked.len() >= 2);
    assert!(blocked.iter().all(|c| c.blocked_reason.is_some()));

    // Attempting to rewrite across the tab barrier (e.g. "前缀\t____") must be rejected cleanly.
    let text0 = &view.paragraphs[0].text;
    let tab_pos = text0.find("前缀\t").expect("has prefix+tab");
    let c_start = text0[..tab_pos].chars().count();
    let c_end = c_start + "前缀\t____".chars().count();
    let err = apply_field_rewrites_to_shell(
        &shell,
        &[FixedZoneFieldRewriteOp {
            part: "prefix".to_string(),
            para_index: 0,
            char_start: c_start,
            char_end: c_end,
            occurrence_index: 0,
            expected_selected_text: "前缀\t____".to_string(),
            field_key: "bad_cross_tab".to_string(),
        }],
    )
    .expect_err("cross-barrier rewrite rejected");
    assert!(err.contains("受保护") || err.contains("非文本屏障"));
}

#[test]
fn syncs_paired_alternate_content_choice_and_fallback_transactionally() {
    let header_xml = concat!(
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml">"#,
        r#"<w:p><w:r><w:t>首页抬头</w:t></w:r></w:p>"#,
        r#"<mc:AlternateContent>"#,
        r#"<mc:Choice Requires="wps"><wps:txbx><w:txbxContent><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>文件编号：____</w:t></w:r></w:p></w:txbxContent></wps:txbx></mc:Choice>"#,
        r#"<mc:Fallback><v:textbox><w:txbxContent><w:p><w:r><w:t>文件编号：____</w:t></w:r></w:p></w:txbxContent></v:textbox></mc:Fallback>"#,
        r#"</mc:AlternateContent>"#,
        r#"</w:hdr>"#
    );
    let shell = make_shell("", "", vec![("word/header1.xml", header_xml)]);
    let view = build_fixed_zone_text_view(
        &shell,
        "studio_session",
        Some("sess-alt"),
        None,
        None,
        None,
        true,
        None,
    )
    .expect("view");

    // 3 paragraphs: para 0 normal header, para 1 Choice, para 2 Fallback.
    assert_eq!(view.paragraphs.len(), 3);
    assert_eq!(
        view.paragraphs[1].alt_branch,
        Some(FixedZoneAltBranch::Choice)
    );
    assert_eq!(
        view.paragraphs[1].alt_pairing_status,
        Some(FixedZoneAltPairingStatus::Paired)
    );
    assert_eq!(view.paragraphs[1].paired_para_index, Some(2));
    assert_eq!(
        view.paragraphs[2].alt_branch,
        Some(FixedZoneAltBranch::Fallback)
    );
    assert_eq!(
        view.paragraphs[2].alt_pairing_status,
        Some(FixedZoneAltPairingStatus::Paired)
    );

    // Paired Choice+Fallback deduplicates candidate to Choice only.
    assert_eq!(view.candidates.len(), 1);
    let cand = &view.candidates[0];
    assert_eq!(cand.para_index, 1);
    assert_eq!(cand.paired_para_index, Some(2));

    let out = apply_field_rewrites_to_shell(
        &shell,
        &[FixedZoneFieldRewriteOp {
            part: "word/header1.xml".to_string(),
            para_index: cand.para_index,
            char_start: cand.char_start,
            char_end: cand.char_end,
            occurrence_index: cand.occurrence_index,
            expected_selected_text: cand.matched_text.clone(),
            field_key: "doc_no".to_string(),
        }],
    )
    .expect("paired AlternateContent rewrite succeeds");

    let rewritten_hdr = out
        .new_shell
        .headers
        .get("word/header1.xml")
        .expect("header present");
    assert_eq!(rewritten_hdr.matches("{{doc_no}}").count(), 2);
    assert!(out
        .fields
        .iter()
        .any(|f| f.key == "doc_no" && f.has_fallback_coverage == Some(true)));
    assert!(!out
        .diagnostics
        .iter()
        .any(|d| d.code == "unsupported_alt_branch"));
    assert!(out.applied_items.iter().all(|a| a.paired_alt_branch_synced));
}

#[test]
fn rolls_back_whole_transaction_on_unpaired_alternate_content() {
    let prefix = r#"<w:p><w:r><w:t>日期：【日期】</w:t></w:r></w:p>"#;
    let header_xml = concat!(
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">"#,
        r#"<mc:AlternateContent>"#,
        r#"<mc:Choice Requires="wps"><wps:txbx><w:txbxContent><w:p><w:r><w:t>文号：____</w:t></w:r></w:p></w:txbxContent></wps:txbx></mc:Choice>"#,
        r#"</mc:AlternateContent>"#,
        r#"</w:hdr>"#
    );
    let shell = make_shell(prefix, "", vec![("word/header1.xml", header_xml)]);
    let view =
        build_fixed_zone_text_view(&shell, "studio_session", None, None, None, None, true, None)
            .expect("view");

    let alt_cand = view
        .candidates
        .iter()
        .find(|c| c.part == "word/header1.xml")
        .expect("alt candidate present");
    assert!(!alt_cand.can_auto_rewrite);
    assert_eq!(
        alt_cand.alt_pairing_status,
        Some(FixedZoneAltPairingStatus::Unpaired)
    );
    assert!(alt_cand
        .blocked_reason
        .as_deref()
        .unwrap_or("")
        .contains("在 Word 中微调固定区"));

    let valid_prefix_cand = view
        .candidates
        .iter()
        .find(|c| c.part == "prefix")
        .expect("prefix candidate");

    // Batch with 1 valid prefix op + 1 unpaired AlternateContent op must abort cleanly.
    let err = apply_field_rewrites_to_shell(
        &shell,
        &[
            FixedZoneFieldRewriteOp {
                part: "prefix".to_string(),
                para_index: valid_prefix_cand.para_index,
                char_start: valid_prefix_cand.char_start,
                char_end: valid_prefix_cand.char_end,
                occurrence_index: valid_prefix_cand.occurrence_index,
                expected_selected_text: valid_prefix_cand.matched_text.clone(),
                field_key: "date".to_string(),
            },
            FixedZoneFieldRewriteOp {
                part: "word/header1.xml".to_string(),
                para_index: alt_cand.para_index,
                char_start: alt_cand.char_start,
                char_end: alt_cand.char_end,
                occurrence_index: alt_cand.occurrence_index,
                expected_selected_text: alt_cand.matched_text.clone(),
                field_key: "doc_no".to_string(),
            },
        ],
    )
    .expect_err("must abort on unpaired AlternateContent");
    assert!(err.contains("[ALT_CONTENT_UNPAIRED]"), "err was: {err}");
    assert!(err.contains("在 Word 中微调固定区"));
}

#[test]
fn scans_all_heuristic_patterns_with_default_unchecked_and_rejects_reserved_keys() {
    let prefix = r#"<w:p><w:r><w:t>日期：20__年__月__日  编号：[文号]  单位：【单位名称】  备注：（    ）  斜杠：____/__/__</w:t></w:r></w:p>"#;
    let shell = make_shell(prefix, "", vec![]);
    let view =
        build_fixed_zone_text_view(&shell, "studio_session", None, None, None, None, true, None)
            .expect("view");

    assert!(view.candidates.len() >= 5);
    assert!(view.candidates.iter().all(|c| !c.default_selected));

    for bad_key in ["body", "甲方", "1num", ""] {
        let cand = &view.candidates[0];
        let res = apply_field_rewrites_to_shell(
            &shell,
            &[FixedZoneFieldRewriteOp {
                part: cand.part.clone(),
                para_index: cand.para_index,
                char_start: cand.char_start,
                char_end: cand.char_end,
                occurrence_index: cand.occurrence_index,
                expected_selected_text: cand.matched_text.clone(),
                field_key: bad_key.to_string(),
            }],
        );
        assert!(res.is_err(), "key `{bad_key}` must be rejected");
    }
}
