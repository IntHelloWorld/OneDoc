use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{make_doc, read_docx_part, wrap_document_xml, W_NS};
use crate::docx_compiler::compile_docx_bytes_with_native_shell;
use crate::models::{DocBlock, DotxMetadata, DotxRoleMap, StyleProfile};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{
    compute_shell_hash, sanitize_source_word_bytes_with_mode, write_sanitized_dotx_bytes,
    SlotExtractionRequest, ONEDOC_META_VERSION,
};

fn manual_template(style: &StyleProfile) -> Vec<u8> {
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
