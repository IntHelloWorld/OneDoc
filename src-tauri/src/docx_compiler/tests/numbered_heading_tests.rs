use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{make_doc, read_docx_part, wrap_document_xml, W_NS};
use crate::docx_compiler::compile_docx_bytes_with_native_shell;
use crate::models::{DocBlock, DotxMetadata, DotxRoleMap, StyleProfile};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{
    compute_shell_hash, sanitize_source_word_bytes_with_mode, write_sanitized_dotx_bytes,
    SlotExtractionRequest, ONEDOC_META_VERSION,
};

pub(super) fn manual_template(style: &StyleProfile) -> Vec<u8> {
    let source = wrap_document_xml(concat!(
        r#"<w:p><w:pPr><w:pStyle w:val="11"/><w:spacing w:beforeLines="100" w:after="75"/></w:pPr>"#,
        "<w:r><w:t>Fixed</w:t></w:r></w:p>",
        "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>"
    ));
    let mut styles = format!(r#"<w:styles xmlns:w="{W_NS}">"#);
    let mut numbering =
        format!(r#"<w:numbering xmlns:w="{W_NS}"><w:abstractNum w:abstractNumId="8">"#);
    for level in 1..=3 {
        let ilvl = level - 1;
        let sid = level * 11;
        let twips = 300 * level;
        styles.push_str(&format!(
            r#"<w:style w:type="paragraph" w:styleId="{sid}"><w:name w:val="heading {level}"/>
            <w:pPr><w:numPr><w:ilvl w:val="{ilvl}"/><w:numId w:val="8"/></w:numPr>
            <w:spacing w:before="450" w:after="210"/></w:pPr></w:style>"#
        ));
        numbering.push_str(&format!(
            r#"<w:lvl w:ilvl="{ilvl}"><w:numFmt w:val="decimal"/><w:pStyle w:val="{sid}"/>
            <w:lvlText w:val="%{level}."/><w:pPr><w:ind w:left="{twips}" w:hanging="{twips}"/></w:pPr></w:lvl>"#
        ));
    }
    styles.push_str("</w:styles>");
    numbering.push_str(
        r#"</w:abstractNum><w:num w:numId="8"><w:abstractNumId w:val="8"/></w:num></w:numbering>"#,
    );
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
    ]);
    let shell =
        sanitize_source_word_bytes_with_mode(&raw, SlotExtractionRequest::AutoStrict).unwrap();
    let role_map = DotxRoleMap::default();
    let (report, fonts) =
        crate::docx_inspector::inspect_studio_shell_safety(&shell, style, &role_map);
    assert_eq!(report.affected_roles.len(), 3);
    let meta = DotxMetadata {
        template_id: style.id.clone(),
        shell_hash: compute_shell_hash(&shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: style.clone(),
        role_map,
        fonts,
        double_numbering: Some(report),
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    write_sanitized_dotx_bytes(&shell, &meta).unwrap()
}

fn export(template: &[u8], style: &StyleProfile, mode: &str) -> Vec<u8> {
    let blocks = [1, 2, 3, 4, 1]
        .into_iter()
        .enumerate()
        .map(|(index, level)| DocBlock::Heading {
            id: format!("h{index}"),
            level,
            text: format!("Title{index}"),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(level != 4),
        })
        .collect();
    let doc = make_doc(style, blocks);
    compile_docx_bytes_with_native_shell(&doc, style, template, Some(mode), None, None).unwrap()
}

fn paragraph(xml: &str, index: usize) -> &str {
    xml.split("</w:p>")
        .find(|p| p.contains(&format!("Title{index}")))
        .unwrap()
}

const ZERO: &str = r#"<w:ind w:firstLineChars="0" w:firstLine="0"/>"#;

#[test]
fn native_levels_inherit_hanging_indents_while_spacing_remains_role_scoped() {
    let mut style = preset_modern_report();
    style.numbering.enabled = false;
    let template = manual_template(&style);
    style.typography.h1.space_before_pt = 6.5;
    style.typography.h1.space_after_pt = 0.0;
    style.typography.h2.space_after_pt = 8.0;
    style.typography.h3.space_after_pt = 8.0;
    let out = export(&template, &style, "native");
    let xml = read_docx_part(&out, "word/document.xml");
    let fixed = xml.split("</w:p>").find(|p| p.contains("Fixed")).unwrap();
    assert!(fixed.contains(r#"w:beforeLines="100" w:after="75""#));
    let numbering = read_docx_part(&out, "word/numbering.xml");
    for (index, level) in [(0, 1), (1, 2), (2, 3), (4, 1)] {
        let p = paragraph(&xml, index);
        let sid = 11 * level;
        let indent = 300 * level;
        assert!(p.contains(&format!(r#"<w:pStyle w:val="{sid}"/>"#)));
        assert!(p.contains(&format!(">Title{index}</w:t>")));
        assert!(!p.contains("<w:ind"), "{p}");
        assert!(numbering.contains(&format!(r#"w:left="{indent}" w:hanging="{indent}""#)));
        if level == 1 {
            assert!(p.contains(r#"w:before="130" w:after="0""#));
        } else {
            assert!(p.contains(r#"w:after="160""#));
        }
    }
    assert!(paragraph(&xml, 3).contains(ZERO));
    let suppressed = read_docx_part(&export(&template, &style, "suppress"), "word/document.xml");
    assert!(paragraph(&suppressed, 0).contains(ZERO));
    assert!(paragraph(&suppressed, 0).contains(r#"<w:numId w:val="0"/>"#));
}

#[test]
fn native_indent_edits_preserve_positive_values_and_explicit_zero_per_level() {
    let mut style = preset_modern_report();
    style.typography.h1.first_line_indent_chars = 1.0;
    let template = manual_template(&style);
    style.typography.h1.first_line_indent_chars = 0.0;
    style.typography.h2.first_line_indent_chars = 1.5;
    let xml = read_docx_part(&export(&template, &style, "native"), "word/document.xml");
    assert!(paragraph(&xml, 0).contains(ZERO));
    assert!(paragraph(&xml, 4).contains(ZERO));
    assert!(paragraph(&xml, 1).contains(r#"w:firstLineChars="150""#));
    assert!(!paragraph(&xml, 2).contains("<w:ind"));
}

#[test]
fn bound_level_keeps_sparse_spacing_and_clears_indent_at_paragraph_precedence() {
    let mut style = preset_modern_report();
    style.typography.h2.first_line_indent_chars = 1.0;
    let raw = manual_template(&style);
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&raw).unwrap();
    let mut meta = shell.existing_meta.take().unwrap();
    meta.role_map.h2 = Some("22".into());
    let template = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let unchanged = read_docx_part(&export(&template, &style, "native"), "word/document.xml");
    assert!(!paragraph(&unchanged, 1).contains("<w:ind"));
    assert!(!paragraph(&unchanged, 1).contains("<w:spacing"));
    style.typography.h2.first_line_indent_chars = 0.0;
    let out = export(&template, &style, "native");
    let xml = read_docx_part(&out, "word/document.xml");
    let p = paragraph(&xml, 1);
    assert!(p.contains(r#"<w:pStyle w:val="22"/>"#));
    assert!(p.contains(ZERO));
    assert!(!p.contains("<w:spacing"));
    assert!(!paragraph(&xml, 0).contains("<w:ind"));
}

#[test]
fn opting_out_of_a_native_list_affects_only_the_current_heading() {
    let mut style = preset_modern_report();
    style.numbering.enabled = false;
    let template = manual_template(&style);
    let blocks = [Some(true), Some(false), Some(true), None]
        .into_iter()
        .enumerate()
        .map(|(index, numbered)| DocBlock::Heading {
            id: format!("h{index}"),
            level: 1,
            text: format!("Title{index}"),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered,
        })
        .collect();
    let doc = make_doc(&style, blocks);
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    for index in [0, 1, 2, 3] {
        let p = paragraph(&xml, index);
        assert!(p.contains(r#"<w:pStyle w:val="11"/>"#));
        assert!(p.contains(&format!(">Title{index}</w:t>")));
        if index == 1 {
            assert!(p.contains(r#"<w:numId w:val="0"/>"#));
            assert!(p.contains(ZERO));
        } else {
            assert!(!p.contains("<w:numPr"));
            assert!(!p.contains("<w:ind"));
        }
    }
}

fn layout_style() -> StyleProfile {
    let mut style = preset_modern_report();
    style.numbering.enabled = true;
    style.typography.h1.space_before_pt = 8.0;
    style.typography.h1.space_after_pt = 9.0;
    style.heading_layouts = Some(
        serde_json::from_value(serde_json::json!([
            {"id": "opening", "level": 1, "name": "Opening", "beforeTwips": 315, "afterTwips": 0},
            {"id": "label", "level": 2, "name": "Label", "leftTwips": 603, "hangingTwips": 597},
            {"id": "outdent", "level": 2, "name": "Outdent", "afterTwips": 0, "leftTwips": -17},
            {"id": "flush", "level": 2, "name": "Flush", "hangingTwips": 0}
        ]))
        .unwrap(),
    );
    style
}

fn heading(index: usize, level: u8, layout: Option<&str>) -> DocBlock {
    DocBlock::Heading {
        id: format!("h{index}"),
        level,
        text: format!("Title{index}"),
        num_prefix: None,
        numbered: Some(true),
        runs: None,
        layout_ref: layout.map(str::to_string),
    }
}

#[test]
fn named_heading_layout_reuses_detached_template_after_edits_and_reorder() {
    let template = manual_template(&layout_style());
    let (_, entry) = crate::template_pkg::validate_managed_odtpl_bytes(&template).unwrap();
    let style = entry.profile;
    let plain = heading(0, 1, None);
    let opening = heading(1, 1, Some("opening"));
    let label = heading(2, 2, Some("label"));
    let render = |blocks| {
        let doc = make_doc(&style, blocks);
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap()
    };
    let first = render(vec![plain.clone(), opening.clone(), label.clone()]);
    let reordered = render(vec![opening, heading(3, 1, None), label, plain]);
    for out in [&first, &reordered] {
        let xml = read_docx_part(out, "word/document.xml");
        let regular = paragraph(&xml, 0);
        let special = paragraph(&xml, 1);
        assert!(regular.contains(r#"w:before="160" w:after="180""#));
        assert!(special.contains(r#"w:before="315" w:after="0""#));
        for p in [regular, special] {
            assert!(p.contains(r#"<w:pStyle w:val="11"/>"#));
            assert!(!p.contains("<w:ind"));
            assert!(!p.contains("<w:numPr"));
        }
        let second = paragraph(&xml, 2);
        assert!(second.contains(r#"<w:ind w:left="603" w:hanging="597"/>"#));
        assert_eq!(second.matches("<w:ind").count(), 1);
        assert!(!second.contains("firstLine"));
        assert!(second.contains(">Title2</w:t>"));
        assert!(
            read_docx_part(out, "word/numbering.xml").contains(r#"w:left="600" w:hanging="600""#)
        );
    }
    let restored = render(vec![heading(1, 1, None), heading(2, 2, None)]);
    let xml = read_docx_part(&restored, "word/document.xml");
    assert!(paragraph(&xml, 1).contains(r#"w:before="160" w:after="180""#));
    assert!(!paragraph(&xml, 2).contains("<w:ind"));
}

#[test]
fn named_heading_layout_preserves_sparse_style_and_independent_zeroes() {
    let style = layout_style();
    let raw = manual_template(&style);
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&raw).unwrap();
    let mut meta = shell.existing_meta.take().unwrap();
    meta.role_map.h2 = Some("22".into());
    let template = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let doc = make_doc(
        &style,
        vec![
            heading(0, 2, Some("outdent")),
            heading(1, 2, Some("flush")),
            heading(2, 2, None),
        ],
    );
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let left = paragraph(&xml, 0);
    assert!(left.contains(r#"<w:spacing w:after="0"/><w:ind w:left="-17"/>"#));
    let reset = paragraph(&xml, 1);
    assert!(reset.contains(r#"<w:ind w:hanging="0"/>"#));
    assert!(!reset.contains("<w:spacing"));
    assert!(!paragraph(&xml, 2).contains("<w:ind"));
    assert_eq!(
        read_docx_part(&out, "word/styles.xml"),
        shell.styles_xml.unwrap()
    );
}

#[test]
fn named_heading_layout_builtin_keeps_numbering_and_reports_missing_or_wrong_level() {
    let mut style = layout_style();
    style.numbering.h1_pattern = "{n1}.".into();
    let blocks = vec![heading(0, 1, Some("opening")), heading(1, 1, None)];
    let doc = make_doc(&style, blocks);
    let bytes = crate::docx_compiler::compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert!(paragraph(&xml, 0).contains(r#"w:before="315" w:after="0""#));
    assert!(paragraph(&xml, 0).contains(">1."));
    assert!(paragraph(&xml, 1).contains(">2."));
    for id in ["unknown", "label"] {
        let doc = make_doc(&style, vec![heading(0, 1, Some(id))]);
        assert!(crate::docx_compiler::compile_docx_bytes(&doc, &style)
            .unwrap_err()
            .contains("标题版式"));
        assert!(compile_docx_bytes_with_native_shell(
            &doc,
            &style,
            &manual_template(&style),
            Some("native"),
            None,
            None
        )
        .unwrap_err()
        .contains("标题版式"));
    }
}

#[test]
fn named_heading_layout_rejects_dangling_template_payload_references() {
    let raw = manual_template(&layout_style());
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&raw).unwrap();
    let mut meta = shell.existing_meta.take().unwrap();
    meta.skeleton = Some(crate::models::TemplateSkeleton {
        version: 1,
        blocks: vec![heading(0, 1, Some("opening"))],
    });
    let bytes = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let entry = crate::template_pkg::read_dotx_entry_from_bytes(&bytes).unwrap();
    assert_eq!(entry.skeleton, meta.skeleton);
    meta.profile.heading_layouts = None;
    assert!(write_sanitized_dotx_bytes(&shell, &meta)
        .unwrap_err()
        .contains("标题版式"));
    meta.skeleton = None;
    meta.snippets = Some(vec![crate::models::TemplateSnippet {
        id: "snippet".into(),
        title: "Example".into(),
        description: None,
        blocks: vec![heading(1, 2, Some("label"))],
    }]);
    assert!(write_sanitized_dotx_bytes(&shell, &meta)
        .unwrap_err()
        .contains("标题版式"));
}

#[test]
fn heading_runs_keep_manual_formats_without_repeating_the_native_number() {
    use crate::models::TextRun;
    let mut style = preset_modern_report();
    style.numbering.enabled = false;
    let template = manual_template(&style);
    let mut tail = TextRun::plain("Test 18");
    tail.italic = Some(true);
    let doc = make_doc(
        &style,
        vec![DocBlock::Heading {
            id: "x".into(),
            level: 1,
            text: "Title1 Test 18".into(),
            runs: Some(vec![TextRun::plain("Title1 "), tail]),
            num_prefix: Some("999. ".into()),
            numbered: Some(true),
            layout_ref: None,
        }],
    );
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let title = paragraph(&xml, 1);
    assert!(title.contains(r#"<w:pStyle w:val="11""#));
    assert!(!title.contains("999."));
    let (before, after) = title.split_once("Title1 ").unwrap();
    assert!(!before.contains("<w:i/>"));
    assert!(after.contains("<w:i/>"));
    assert!(after.contains(">Test 18</w:t>"));
}

#[test]
fn superscript_resets_at_both_boundaries_in_native_profile_and_styleref_runs() {
    use crate::models::TextRun;
    let style = preset_modern_report();
    let mut raised = TextRun::plain("3");
    raised.superscript = Some(true);
    let runs = vec![TextRun::plain("m"), raised, TextRun::plain(" volume")];
    let doc = make_doc(
        &style,
        vec![DocBlock::Paragraph {
            artwork: None,
            layout_ref: None,
            id: "para".into(),
            runs: runs.clone(),
            indent: None,
            align: None,
        }],
    );
    let template = manual_template(&style);
    let out =
        compile_docx_bytes_with_native_shell(&doc, &style, &template, Some("native"), None, None)
            .unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let mut writer = crate::ooxml::xml_writer::new_writer();
    for run in &runs {
        super::super::style_builder::write_styleref_run(&mut writer, run, 10.0).unwrap();
    }
    let sparse = String::from_utf8(writer.into_inner().into_inner()).unwrap();
    for text in [&xml, &sparse] {
        let mark = r#"<w:vertAlign w:val="superscript"/>"#;
        assert_eq!(text.matches(mark).count(), 1, "{text}");
        let (before, after) = text.split_once(mark).unwrap();
        assert!(before.contains(">m</w:t>"));
        assert!(after.split_once("</w:r>").unwrap().0.contains(">3</w:t>"));
        assert!(after.contains("> volume</w:t>"));
    }
}
