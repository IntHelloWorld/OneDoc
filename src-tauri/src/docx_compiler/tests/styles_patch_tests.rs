use super::super::styles_patch::patch_single_style_xml;
use super::super::*;
use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{
    make_doc, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml,
};
use crate::models::{DocBlock, DotxRoleMap};
use crate::style_store::presets::preset_modern_report;

#[test]
fn single_property_edits_do_not_flatten_the_parent_or_other_measurement_units() {
    let raw = concat!(
        r#"<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/>"#,
        r#"<w:pPr><w:keepLines/><w:spacing w:beforeLines="125" w:afterAutospacing="1" w:lineRule="auto" w:line="360"/>"#,
        r#"<w:ind w:leftChars="205" w:right="250" w:hanging="42" w:hangingChars="15"/></w:pPr></w:style>"#
    );
    let mut base = preset_modern_report().typography.body;
    base.line_spacing_rule = "multiple".into();
    base.line_spacing_value = 1.5;
    base.bold = false;
    let mut edited = base.clone();
    edited.line_spacing_value = 0.8;
    let out = patch_single_style_xml(raw, &base, &edited, false).unwrap();
    assert_eq!(out, raw.replace(r#"w:line="360""#, r#"w:line="192""#));

    let mut edited = base.clone();
    edited.bold = true;
    let out = patch_single_style_xml(raw, &base, &edited, false).unwrap();
    assert_eq!(
        out,
        raw.replace("</w:style>", "<w:rPr><w:b/><w:bCs/></w:rPr></w:style>")
    );

    let mut edited = base.clone();
    edited.space_before_pt = base.space_before_pt + 1.0;
    edited.first_line_indent_chars = 1.75;
    let out = patch_single_style_xml(raw, &base, &edited, false).unwrap();
    for preserved in [
        r#"w:leftChars="205""#,
        r#"w:right="250""#,
        r#"w:afterAutospacing="1""#,
        r#"w:line="360""#,
        r#"w:firstLineChars="175""#,
    ] {
        assert!(out.contains(preserved), "{out}");
    }
    assert!(!out.contains("w:hanging"));
    assert!(!out.contains("w:beforeLines"));
    assert!(!out.contains("w:after="));
    assert!(!out.contains("w:rPr"));
}

#[test]
fn script_specific_font_edits_replace_only_the_conflicting_theme() {
    let raw = concat!(
        r#"<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr>"#,
        r#"<w:rFonts w:hint="eastAsia" w:asciiTheme="minorHAnsi" w:hAnsiTheme="majorAscii" w:cs="C &amp; S" w:cstheme="majorBidi" w:eastAsiaTheme="minorEastAsia"/>"#,
        r#"<w:lang w:val="en-US"/></w:rPr></w:style>"#
    );
    let base = preset_modern_report().typography.body;
    let mut edited = base.clone();
    edited.font_zh = "甲 & 乙".into();
    let out = patch_single_style_xml(raw, &base, &edited, false).unwrap();
    assert_eq!(
        out,
        raw.replace(
            r#"w:eastAsiaTheme="minorEastAsia""#,
            r#"w:eastAsia="甲 &amp; 乙""#
        )
    );
    let mut edited = base.clone();
    edited.font_en = "A&B".into();
    let out = patch_single_style_xml(raw, &base, &edited, false).unwrap();
    for kept in [
        r#"w:ascii="A&amp;B""#,
        r#"w:hAnsi="A&amp;B""#,
        r#"w:eastAsiaTheme="minorEastAsia""#,
        r#"w:cs="C &amp; S""#,
        r#"w:cstheme="majorBidi""#,
    ] {
        assert!(out.contains(kept), "{out}");
    }
    assert!(!out.contains("w:asciiTheme"));
    assert!(!out.contains("w:hAnsiTheme"));
}

#[test]
fn sub_single_line_spacing_reaches_the_document_and_style_definitions() {
    let mut profile = preset_modern_report();
    profile.typography.body.line_spacing_rule = "multiple".into();
    profile.typography.body.line_spacing_value = 0.8;
    let doc = make_doc(&profile, vec![para_block("p", "Short line")]);
    let bytes = compile_docx_bytes(&doc, &profile).unwrap();
    for part in ["word/document.xml", "word/styles.xml"] {
        let out = read_docx_part(&bytes, part);
        assert!(out.contains(r#"w:line="192" w:lineRule="auto""#), "{part}");
    }
}

#[test]
fn saved_shell_splits_only_the_edited_role_for_a_document_override() {
    let source = wrap_document_xml(concat!(
        r#"<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>"#,
        "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>",
        r#"<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>Signature</w:t></w:r></w:p>"#,
        "<w:sectPr/>"
    ));
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
    ]);
    let mut base = preset_modern_report();
    base.typography.h1 = base.typography.body.clone();
    let (clean, _) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw, &base, "Shared", None, None, None,
    )
    .unwrap();
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&clean).unwrap();
    let meta = shell.existing_meta.as_mut().unwrap();
    meta.profile = base.clone();
    meta.role_map = DotxRoleMap {
        body: Some("Normal".into()),
        h1: Some("Normal".into()),
        ..Default::default()
    };
    let original_map = meta.role_map.clone();
    let original_xml = shell.styles_xml.clone().unwrap();
    let doc = make_doc(
        &base,
        vec![
            DocBlock::Heading {
                id: "h1".into(),
                text: "Section".into(),
                level: 1,
                runs: None,
                layout_ref: None,
                numbered: None,
                num_prefix: None,
            },
            para_block("b", "Body"),
        ],
    );
    for heading_changed in [true, false] {
        let mut effective = base.clone();
        let target = if heading_changed {
            &mut effective.typography.h1
        } else {
            &mut effective.typography.body
        };
        target.size_pt = 21.5;
        target.color = "#AABBCC".into();
        let out = compile_docx_with_sanitized_shell_and_options(
            &doc,
            &effective,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let document = read_docx_part(&out, "word/document.xml");
        let styles = read_docx_part(&out, "word/styles.xml");
        assert!(document.contains(&shell.prefix_xml));
        assert!(document.contains(&shell.suffix_xml));
        let derived = if heading_changed {
            "OneDocHeading1"
        } else {
            "OneDocBody"
        };
        let paragraph = |text: &str| document.split("</w:p>").find(|p| p.contains(text)).unwrap();
        let (changed, unchanged) = if heading_changed {
            ("Section", "Body")
        } else {
            ("Body", "Section")
        };
        assert!(paragraph(changed).contains(&format!(r#"w:pStyle w:val="{derived}""#)));
        assert!(paragraph(unchanged).contains(r#"w:pStyle w:val="Normal""#));
        assert!(styles.contains(original_xml.split("</w:styles>").next().unwrap()));
        let derived_xml = styles
            .split(&format!(r#"w:styleId="{derived}""#))
            .nth(1)
            .unwrap();
        assert!(derived_xml.contains(r#"<w:basedOn w:val="Normal"/>"#));
        assert!(derived_xml.contains(r#"<w:sz w:val="43"/>"#));
        assert!(derived_xml.contains(r#"<w:color w:val="AABBCC"/>"#));
        assert!(!derived_xml.contains("w:rFonts"));
        assert_eq!(shell.existing_meta.as_ref().unwrap().role_map, original_map);
        assert_eq!(shell.styles_xml.as_ref().unwrap(), &original_xml);
    }
    let mut both = base.clone();
    both.typography.body.size_pt = 17.0;
    both.typography.h1.size_pt = 21.0;
    let out = compile_docx_with_sanitized_shell_and_options(
        &doc,
        &both,
        &shell,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let styles = read_docx_part(&out, "word/styles.xml");
    let document = read_docx_part(&out, "word/document.xml");
    assert!(styles.contains(original_xml.split("</w:styles>").next().unwrap()));
    assert!(document.contains(&shell.prefix_xml));
    assert!(document.contains(&shell.suffix_xml));
    assert!(document.contains(r#"w:pStyle w:val="OneDocHeading1""#));
    assert!(document.contains(r#"w:pStyle w:val="OneDocBody""#));

    // A single mapped role can still share its style with a fixed story.
    shell.existing_meta.as_mut().unwrap().role_map.h1 = None;
    let out = compile_docx_with_sanitized_shell_and_options(
        &doc,
        &both,
        &shell,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let styles = read_docx_part(&out, "word/styles.xml");
    let document = read_docx_part(&out, "word/document.xml");
    assert!(styles.contains(original_xml.split("</w:styles>").next().unwrap()));
    assert!(document.contains(&shell.prefix_xml));
    assert!(document.contains(&shell.suffix_xml));
    assert!(document.contains(r#"w:pStyle w:val="OneDocBody""#));
}
