use super::numbered_heading_tests::manual_template;
use super::slot_assembly_tests::{make_doc, read_docx_part};
use crate::docx_compiler::{
    compile_builtin_dotx_bytes, compile_docx_bytes, compile_docx_bytes_with_native_shell,
    compile_docx_with_ledger,
};
use crate::models::{DocBlock, StyleProfile, TextRun};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{
    compute_shell_hash, validate_managed_odtpl_bytes, write_sanitized_dotx_bytes,
};
use serde_json::json;

fn style_with_layouts() -> StyleProfile {
    let mut style = preset_modern_report();
    let body = &mut style.typography.body;
    body.font_en = "Body Latin".into();
    body.size_pt = 11.0;
    body.line_spacing_rule = "auto".into();
    body.line_spacing_value = 1.5;
    body.space_before_pt = 5.0;
    body.space_after_pt = 6.0;
    body.first_line_indent_chars = 1.5;
    body.keep_with_next = Some(true);
    body.background_color = Some("#C0FFEE".into());
    style.paragraph_layouts = Some(serde_json::from_value(json!([
        {
            "id":"equation", "name":"Equation",
            "line":{"rule":"exact","value":360}, "beforeTwips":0, "afterTwips":0,
            "align":"right", "leftTwips":357, "leftChars":-1, "rightTwips":-18, "rightChars":0,
            "firstLineTwips":0, "keepNext":false, "keepLines":false, "widowControl":false,
            "wordWrap":false, "overflowPunct":false, "autoSpaceDE":false, "autoSpaceDN":false,
            "adjustRightInd":true, "snapToGrid":false, "textAlignment":"baseline",
            "fill":"none", "tabStopsTwips":[0,7176],
            "mark":{"ascii":"Mark & Co", "hAnsi":"Mark ANSI", "eastAsia":"Mark CJK", "hint":"eastAsia",
                    "sizeHalfPt":19,"spacingTwips":0,"snapToGrid":true}
        },
        {
            "id":"label", "name":"Label", "line":{"rule":"atLeast","value":321},
            "hangingTwips":360, "hangingChars":200, "afterTwips":0, "align":"justify",
            "fill":"#ffffff", "mark":{"sizeHalfPt":18, "snapToGrid":false}
        },
        {"id":"side","name":"Side","leftTwips":-5, "line":{"rule":"auto","value":277}},
        {"id":"flush","name":"Flush","firstLineChars":0}
    ])).unwrap());
    style
}

fn paragraph(id: &str, layout: Option<&str>, text: &str) -> DocBlock {
    DocBlock::Paragraph {
        artwork: None,
        id: id.to_string(),
        layout_ref: layout.map(str::to_string),
        indent: None,
        align: None,
        runs: if text.is_empty() {
            vec![]
        } else {
            vec![TextRun::plain(text)]
        },
    }
}

fn paragraphs(xml: &str) -> Vec<&str> {
    xml.split("<w:p>")
        .skip(1)
        .map(|p| p.split_once("</w:p>").unwrap().0)
        .collect()
}

fn page_break(id: &str, layout: Option<&str>) -> DocBlock {
    DocBlock::PageBreak {
        id: id.into(),
        layout_ref: layout.map(str::to_owned),
    }
}

fn check_break_marks(bytes: &[u8], bold: bool, full_mark: bool) {
    let xml = read_docx_part(bytes, "word/document.xml");
    let paragraphs = paragraphs(&xml);
    let first = paragraphs
        .iter()
        .position(|p| p.contains(">Visible</w:t>"))
        .unwrap();
    let p = &paragraphs[first..];
    let (props, visible) = p[1].split_once("</w:pPr>").unwrap();
    assert_eq!(visible, p[0].split_once("</w:pPr>").unwrap().1);
    assert!(!visible.contains("Mark &amp; Co"));
    assert_eq!(p[2], format!("{props}</w:pPr>"));
    let (break_props, run) = p[3].split_once("</w:pPr>").unwrap();
    assert_eq!(props, break_props);
    assert!(props.contains(r#"w:line="360" w:lineRule="exact""#));
    let mark = &props[props.find("<w:rPr>").unwrap()..];
    let weight = if bold {
        "<w:b/><w:bCs/>"
    } else {
        r#"<w:b w:val="0"/><w:bCs w:val="0"/>"#
    };
    assert!(mark.contains(weight), "{mark}");
    assert!(mark.contains(r#"w:ascii="Mark &amp; Co""#));
    assert!(mark.contains(r#"<w:sz w:val="19"/><w:szCs w:val="19"/>"#));
    assert!(mark.contains(r#"<w:snapToGrid w:val="1"/>"#));
    assert_eq!(mark.contains("<w:color"), full_mark);
    assert_eq!(run, format!(r#"<w:r>{mark}<w:br w:type="page"/></w:r>"#));
    assert_eq!(p[4], r#"<w:r><w:br w:type="page"/></w:r>"#);
}

#[test]
fn line_based_spacing_replaces_each_role_side_independently() {
    let mut style = style_with_layouts();
    style.paragraph_layouts = Some(
        serde_json::from_value(json!([
            {"id":"gap","name":"Gap","beforeLines":0,"afterLines":75,"afterTwips":180}
        ]))
        .unwrap(),
    );
    style.heading_layouts = Some(
        serde_json::from_value(json!([
            {"id":"opening","name":"Opening","level":1,"paragraphLayoutRef":"gap","afterTwips":0}
        ]))
        .unwrap(),
    );
    let doc = make_doc(
        &style,
        vec![
            paragraph("x", Some("gap"), "Body"),
            DocBlock::Heading {
                id: "h".into(),
                level: 1,
                text: "Title".into(),
                runs: None,
                numbered: None,
                num_prefix: None,
                layout_ref: Some("opening".into()),
            },
            page_break("b", Some("gap")),
            paragraph("plain", None, "Normal"),
        ],
    );
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    let p = paragraphs(&xml);
    for paragraph in [p[0], p[2]] {
        assert!(
            paragraph.contains(r#"<w:spacing w:after="180" w:beforeLines="0" w:afterLines="75""#)
        );
    }
    assert!(p[1].contains(r#"<w:spacing w:after="0" w:beforeLines="0""#));
    assert!(!p[1].contains("w:afterLines"));
    assert!(p[3].contains(r#"<w:spacing w:before="100" w:after="120""#));
    assert!(!p[3].contains("Lines="));
}

#[test]
fn bottom_rule_precedes_shading_and_overrides_only_the_assigned_paragraph() {
    let mut style = style_with_layouts();
    style.typography.body.border_bottom = Some(true);
    style.paragraph_layouts.as_mut().unwrap()[0].bottom_border = Some(
        serde_json::from_value(json!({
            "style":"single","sizeEighthPt":12,"spacePt":1,"color":"#cc0011"
        }))
        .unwrap(),
    );
    let doc = make_doc(
        &style,
        vec![
            paragraph("x", Some("equation"), "Edited"),
            paragraph("y", None, "Ordinary"),
        ],
    );
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    let p = paragraphs(&xml);
    assert_eq!(p[0].matches("<w:pBdr>").count(), 1);
    assert!(p[0].contains(r#"<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="CC0011"/></w:pBdr><w:shd"#));
    assert!(p[1].contains(r#"<w:bottom w:val="single" w:sz="6" w:space="4" w:color="CBD5E1"/>"#));
}

#[test]
fn page_break_and_paragraph_marks_share_geometry_and_weight_without_changing_text_or_ledger() {
    for bold in [false, true] {
        let mut style = style_with_layouts();
        style.typography.body.bold = !bold;
        style.paragraph_layouts.as_mut().unwrap()[0].end_mark_bold = Some(bold);
        let doc = make_doc(
            &style,
            vec![
                paragraph("plain", None, "Visible"),
                paragraph("named", Some("equation"), "Visible"),
                paragraph("blank", Some("equation"), ""),
                page_break("styled-break", Some("equation")),
                page_break("plain-break", None),
            ],
        );
        let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
        assert_eq!(ledger.spans.len(), 5);
        assert_eq!(ledger.spans[3].kind, "page_break");
        assert_eq!(ledger.spans[3].block_id, "styled-break");
        assert_eq!(ledger.spans[3].elem_range, 3..4);
        assert_eq!(ledger.spans[3].anchor_elem, Some(3));
        assert_eq!(ledger.spans[4].elem_range, 4..5);
        check_break_marks(&bytes, bold, false);
        for (template, full_mark) in [
            (
                compile_builtin_dotx_bytes(&style, "builtin_preset").unwrap(),
                false,
            ),
            (manual_template(&style), true),
        ] {
            let (_, entry) = validate_managed_odtpl_bytes(&template).unwrap();
            assert_eq!(entry.profile.paragraph_layouts, style.paragraph_layouts);
            let bytes = compile_docx_bytes_with_native_shell(
                &doc,
                &entry.profile,
                &template,
                None,
                None,
                None,
            )
            .unwrap();
            check_break_marks(&bytes, bold, full_mark);
        }
    }
}

#[test]
fn page_break_weight_alone_is_sparse_and_unknown_layout_blocks_export() {
    let mut style = style_with_layouts();
    style.paragraph_layouts = Some(
        serde_json::from_value(json!([
            {"id":"reset","name":"Reset", "endMarkBold":false}
        ]))
        .unwrap(),
    );
    let doc = make_doc(&style, vec![page_break("b", Some("reset"))]);
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    let reset = r#"<w:rPr><w:b w:val="0"/><w:bCs w:val="0"/></w:rPr>"#;
    assert_eq!(paragraphs(&xml)[0].matches(reset).count(), 2);

    let doc = make_doc(&style, vec![page_break("b", Some("missing"))]);
    assert!(compile_docx_bytes(&doc, &style)
        .unwrap_err()
        .contains("missing"));
    let template = manual_template(&style);
    assert!(
        compile_docx_bytes_with_native_shell(&doc, &style, &template, None, None, None)
            .unwrap_err()
            .contains("missing")
    );
}

#[test]
fn exact_line_overrides_direct_alignment_and_indent_without_moving_neighbors_or_anchors() {
    let style = style_with_layouts();
    let mut equation = paragraph("eq", Some("equation"), "x = y\t(1)");
    if let DocBlock::Paragraph { indent, align, .. } = &mut equation {
        *indent = Some(true);
        *align = Some("center".into());
    }
    let doc = make_doc(
        &style,
        vec![
            paragraph("a", None, "Default"),
            equation,
            paragraph("b", None, "Default"),
        ],
    );
    let (out, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let p = paragraphs(&xml);
    assert_eq!(p.len(), 3);
    assert_eq!(p[0], p[2]);
    assert!(p[0].contains(r#"<w:keepNext/><w:keepLines/>"#));
    assert!(p[0].contains(r#"w:fill="C0FFEE""#));
    assert!(p[0].contains(r#"w:before="100" w:after="120" w:line="360" w:lineRule="auto""#));
    for (i, span) in ledger.spans.iter().enumerate() {
        assert_eq!(span.elem_range, i..i + 1);
        assert_eq!(span.anchor_elem, Some(i));
    }
    let (props, runs) = p[1].split_once("</w:pPr>").unwrap();
    assert_eq!(
        props,
        concat!(
            r#"<w:pPr><w:pStyle w:val="Normal"/><w:keepNext w:val="0"/><w:keepLines w:val="0"/>"#,
            r#"<w:widowControl w:val="0"/><w:shd w:val="nil"/>"#,
            r#"<w:tabs><w:tab w:val="left" w:pos="0"/><w:tab w:val="left" w:pos="7176"/></w:tabs>"#,
            r#"<w:wordWrap w:val="0"/><w:overflowPunct w:val="0"/>"#,
            r#"<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:adjustRightInd/><w:snapToGrid w:val="0"/>"#,
            r#"<w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/>"#,
            r#"<w:ind w:left="357" w:leftChars="-1" w:right="-18" w:rightChars="0" w:firstLine="0"/>"#,
            r#"<w:jc w:val="right"/><w:textAlignment w:val="baseline"/>"#,
            r#"<w:rPr><w:rFonts w:ascii="Mark &amp; Co" w:hAnsi="Mark ANSI" w:eastAsia="Mark CJK" w:hint="eastAsia"/>"#,
            r#"<w:snapToGrid w:val="1"/><w:spacing w:val="0"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr>"#
        )
    );
    assert!(runs.contains(r#"w:ascii="Body Latin""#));
    assert!(runs.contains(r#"<w:sz w:val="22"/>"#));
    assert!(runs.contains(">x = y</w:t><w:tab/>"));
    assert!(!runs.contains("Mark"));
    let fonts = read_docx_part(&out, "word/fontTable.xml");
    for name in ["Mark &amp; Co", "Mark ANSI", "Mark CJK"] {
        assert!(fonts.contains(name));
    }

    let mut restored = doc;
    if let DocBlock::Paragraph { layout_ref, .. } = &mut restored.blocks[1] {
        *layout_ref = None;
    }
    let out = compile_docx_bytes(&restored, &style).unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let restored = paragraphs(&xml)[1];
    assert!(restored.contains(r#"<w:jc w:val="center"/>"#));
    assert!(restored.contains(r#"<w:ind w:firstLineChars="150" w:firstLine="330"/>"#));
    assert!(!restored.contains("<w:tabs>"));
}

#[test]
fn detached_style_bindings_keep_omitted_values_sparse_and_leave_styles_intact() {
    let template = compile_builtin_dotx_bytes(&style_with_layouts(), "builtin_preset").unwrap();
    let (shell, entry) = validate_managed_odtpl_bytes(&template).unwrap();
    let style = entry.profile;
    let doc = make_doc(
        &style,
        vec![
            paragraph("blank", Some("label"), ""),
            paragraph("follow", None, "Normal"),
            paragraph("side", Some("side"), "Auto"),
            paragraph("flush", Some("flush"), "Reset"),
        ],
    );
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, None, None, None).unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let p = paragraphs(&xml);
    assert_eq!(p.len(), 4);
    assert_eq!(
        p[0],
        concat!(
            r#"<w:pPr><w:pStyle w:val="Normal"/><w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/>"#,
            r#"<w:spacing w:after="0" w:line="321" w:lineRule="atLeast"/>"#,
            r#"<w:ind w:hangingChars="200" w:hanging="360"/><w:jc w:val="both"/>"#,
            r#"<w:rPr><w:snapToGrid w:val="0"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:pPr>"#
        )
    );
    assert!(p[1].starts_with(r#"<w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r>"#));
    assert!(p[2].contains(r#"<w:spacing w:line="277" w:lineRule="auto"/><w:ind w:left="-5"/>"#));
    assert!(p[3].contains(r#"<w:ind w:firstLineChars="0"/>"#));
    assert!(!p[3].contains("w:spacing"));
    assert_eq!(
        read_docx_part(&out, "word/styles.xml"),
        shell.styles_xml.unwrap()
    );
}

#[test]
fn native_left_tabs_override_matching_positions_without_clearing_other_stops() {
    let template = compile_builtin_dotx_bytes(&style_with_layouts(), "builtin_preset").unwrap();
    let (mut shell, entry) = validate_managed_odtpl_bytes(&template).unwrap();
    let original = shell.styles_xml.take().unwrap();
    let inherited = concat!(
        r#"<w:tabs><w:tab w:val="center" w:pos="720"/>"#,
        r#"<w:tab w:val="right" w:pos="7176"/></w:tabs>"#
    );
    let styles = original.replacen(
        "<w:keepNext/><w:keepLines/>",
        &format!("<w:keepNext/><w:keepLines/>{inherited}"),
        1,
    );
    assert!(styles.contains(inherited));
    shell.styles_xml = Some(styles.clone());
    let mut meta = shell.existing_meta.take().unwrap();
    meta.shell_hash = compute_shell_hash(&shell);
    let template = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let style = entry.profile;
    let doc = make_doc(
        &style,
        vec![
            paragraph("tabbed", Some("equation"), "a\tb"),
            paragraph("normal", None, "a\tb"),
        ],
    );
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, None, None, None).unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let p = paragraphs(&xml);
    assert!(p[0].contains(r#"<w:pStyle w:val="Normal"/>"#));
    assert!(p[0].contains(r#"<w:tab w:val="left" w:pos="7176"/>"#));
    assert!(!p[0].contains(r#"w:pos="720""#));
    assert!(!p[1].contains("<w:tabs>"));
    assert_eq!(read_docx_part(&out, "word/styles.xml"), styles);
}

#[test]
fn native_manual_headings_apply_level_metrics_after_the_shared_paragraph_layout() {
    let mut style = style_with_layouts();
    style.heading_layouts = Some(
        serde_json::from_value(json!([
            {"id":"derived", "name":"Derived", "level":1, "paragraphLayoutRef":"equation",
             "beforeTwips":111, "afterTwips":222, "leftTwips":0, "hangingTwips":0}
        ]))
        .unwrap(),
    );
    let template = manual_template(&style);
    let (_, entry) = validate_managed_odtpl_bytes(&template).unwrap();
    let style = entry.profile;
    let doc = make_doc(
        &style,
        vec![
            DocBlock::Heading {
                id: "h".into(),
                level: 1,
                layout_ref: Some("derived".into()),
                numbered: Some(true),
                text: "Topic".into(),
                num_prefix: None,
                runs: None,
            },
            paragraph("blank", Some("label"), ""),
            paragraph("second", Some("side"), "Body"),
        ],
    );
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let p = paragraphs(&xml);
    let title = p.iter().find(|p| p.contains(">Topic</w:t>")).unwrap();
    let props = title.split_once("</w:pPr>").unwrap().0;
    assert!(props.contains(r#"<w:pStyle w:val="11"/>"#));
    assert!(!props.contains("numPr"));
    assert!(props.contains(r#"<w:keepNext w:val="0"/><w:keepLines w:val="0"/>"#));
    assert!(props
        .contains(r#"<w:spacing w:before="111" w:after="222" w:line="360" w:lineRule="exact"/>"#));
    assert!(props.contains(r#"<w:ind w:left="0" w:right="-18" w:rightChars="0" w:hanging="0"/>"#));
    assert!(
        props.contains(r#"<w:textAlignment w:val="baseline"/><w:outlineLvl w:val="0"/><w:rPr>"#)
    );
    assert_eq!(props.matches("<w:rPr>").count(), 1);
    assert!(props.contains(r#"w:ascii="Mark &amp; Co""#));
    let blank = p
        .iter()
        .find(|p| p.contains(r#"w:lineRule="atLeast""#))
        .unwrap();
    assert!(blank.contains(r#"w:before="100" w:after="0""#));
    assert!(blank.contains(r#"w:ascii="Body Latin""#));
    assert!(blank.contains(r#"<w:sz w:val="18"/>"#));
    assert!(!blank.contains("<w:r>"));
    assert!(!blank.contains("firstLine"));
    let second = p.iter().find(|p| p.contains(">Body</w:t>")).unwrap();
    assert!(second.contains(r#"<w:ind w:left="-5" w:firstLineChars="150" w:firstLine="330"/>"#));
    assert!(!second.contains("Mark"));
}

#[test]
fn table_and_body_layouts_with_the_same_id_remain_independent_across_a_separator() {
    let mut style = style_with_layouts();
    style.typography.table_cell.line_spacing_rule = "auto".into();
    style.typography.table_cell.line_spacing_value = 1.0;
    style.table_layouts = Some(
        serde_json::from_value(json!([{
            "id":"equation", "name":"Single cell", "widthTwips":600, "compactAfter":true,
            "rowDefaults":{"cell":{"paragraphFill":"#123456"}}
        }]))
        .unwrap(),
    );
    let table = serde_json::from_value(json!({
        "type":"table", "id":"t", "headers":[], "rows":[["Cell"]],
        "grid":{"layoutRef":"equation"}
    }))
    .unwrap();
    let doc = make_doc(
        &style,
        vec![table, paragraph("eq", Some("equation"), "Formula")],
    );
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    assert_eq!(ledger.spans[0].elem_range, 0..2);
    assert_eq!(ledger.spans[1].elem_range, 2..3);
    let xml = read_docx_part(&bytes, "word/document.xml");
    let (table, following) = xml.split_once("</w:tbl>").unwrap();
    assert!(table.contains(r#"w:fill="123456""#));
    assert!(table.contains(r#"w:line="240" w:lineRule="auto""#));
    assert!(table.contains(r#"<w:ind w:firstLineChars="0" w:firstLine="0"/>"#));
    assert!(!table.contains("Mark &amp; Co"));
    let p = paragraphs(following);
    assert!(p[0].contains(r#"w:line="1" w:lineRule="exact""#));
    assert!(p[1].contains(r#"w:line="360" w:lineRule="exact""#));
    assert!(p[1].contains("Mark &amp; Co"));
    assert!(!following.contains("123456"));
}

#[test]
fn export_rejects_missing_paragraph_and_derived_references_even_when_unused() {
    let mut style = style_with_layouts();
    let template = manual_template(&style);
    let doc = make_doc(&style, vec![paragraph("a", Some("missing"), "")]);
    assert!(compile_docx_bytes(&doc, &style)
        .unwrap_err()
        .contains("missing"));
    assert!(
        compile_docx_bytes_with_native_shell(&doc, &style, &template, None, None, None)
            .unwrap_err()
            .contains("missing")
    );

    style.heading_layouts = Some(
        serde_json::from_value(json!([
            {"id":"unused","name":"Unused","level":2,"paragraphLayoutRef":"missing"}
        ]))
        .unwrap(),
    );
    let doc = make_doc(&style, vec![paragraph("b", None, "No override")]);
    assert!(compile_docx_bytes(&doc, &style)
        .unwrap_err()
        .contains("missing"));
    style.heading_layouts = None;
    style.paragraph_layouts.as_mut().unwrap()[0].tab_stops_twips = Some(vec![15, 10]);
    assert!(compile_docx_bytes(&doc, &style).is_err());
}

#[test]
fn named_blank_mark_is_identical_before_and_after_odxml_normalization() {
    let style = style_with_layouts();
    let mut edited = paragraph("edit", Some("label"), "");
    if let DocBlock::Paragraph { runs, .. } = &mut edited {
        runs.push(TextRun::plain(""));
    }
    let doc = make_doc(&style, vec![edited, paragraph("read", Some("label"), "")]);
    let (bytes, _) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    let p = paragraphs(&xml);
    assert_eq!(p.len(), 2);
    assert_eq!(p[0], p[1]);
    assert!(!p[0].contains("<w:r>"));
    assert!(p[0].contains(r#"<w:sz w:val="18"/>"#));
}
