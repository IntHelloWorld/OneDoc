use super::super::*;
use super::helpers::{assert_all_xml_valid, read_zip_string, write_test_dotx};
use crate::common::crypto::sha256_hex;
use crate::docx_inspector::import_or_refresh_dotx_package;
use crate::models::{DocBlock, DocDocument, FieldCacheHints, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use std::collections::BTreeMap;
use std::io::Cursor;
use zip::{CompressionMethod, ZipArchive};

fn make_toc_test_doc(include_toc: bool) -> DocDocument {
    let mut blocks = vec![DocBlock::Title {
        id: "ttl1".to_string(),
        text: "目录收敛样张".to_string(),
    }];
    if include_toc {
        blocks.push(DocBlock::Toc {
            id: "toc1".to_string(),
            title: Some("目 录".to_string()),
            max_level: Some(4),
        });
    }
    blocks.extend([
        DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "第一章 概述".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        DocBlock::Paragraph {
            artwork: None,
            layout_ref: None,
            id: "p1".to_string(),
            runs: vec![TextRun::plain("正文第一段")],
            indent: None,
            align: None,
        },
        DocBlock::Heading {
            id: "h2".to_string(),
            level: 2,
            text: "背景与目标".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        DocBlock::Heading {
            id: "h3".to_string(),
            level: 3,
            text: "技术路径".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        DocBlock::Heading {
            id: "h4".to_string(),
            level: 4,
            text: "补充说明".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
    ]);
    DocDocument {
        id: "doc-toc-hints".to_string(),
        title: "TOC Hints Test".to_string(),
        style_profile_id: "gov-gbt9704".to_string(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
        blocks,
    }
}

#[test]
fn test_builtin_toc_styles_and_field_cache_hints_dirty_update_fields_control() {
    let mut style = preset_gov_gbt9704();
    style.header_footer.different_odd_even = Some(true);
    let doc = make_toc_test_doc(true);

    // 1. Default (hints=None): TOC1..TOC4 styles exist, dirty="true" & updateFields present
    let bytes_none = compile_docx_bytes(&doc, &style).expect("compile default");
    let mut arc_none = ZipArchive::new(Cursor::new(bytes_none)).unwrap();
    assert_all_xml_valid(&mut arc_none);

    let styles_none = read_zip_string(&mut arc_none, "word/styles.xml");
    for lvl in 1..=4 {
        assert!(styles_none.contains(&format!("w:styleId=\"TOC{lvl}\"")));
        assert!(styles_none.contains(&format!("w:name w:val=\"toc {lvl}\"")));
    }
    let settings_none = read_zip_string(&mut arc_none, "word/settings.xml");
    assert!(settings_none.contains("<w:updateFields w:val=\"true\"/>"));
    assert!(settings_none.contains("<w:evenAndOddHeaders/>"));

    let doc_none = read_zip_string(&mut arc_none, "word/document.xml");
    assert!(doc_none.contains("w:fldCharType=\"begin\" w:dirty=\"true\""));
    for lvl in 1..=4 {
        assert!(doc_none.contains(&format!("<w:pStyle w:val=\"TOC{lvl}\"/>")));
    }

    // 2. Hints with converged=false: applies mapped pages & keeps dirty + updateFields
    let partial_hints = FieldCacheHints {
        heading_pages: BTreeMap::from([
            ("h1".to_string(), 2),
            ("h2".to_string(), 4),
            ("h3".to_string(), 6),
        ]),
        total_pages: Some(8),
        converged: false,
    };
    let bytes_unconv = compile_docx_bytes_with_options(
        &doc,
        &style,
        None,
        None,
        &BuiltinCompileOptions {
            compression: CompressionMethod::Deflated,
            bookmark_mode: BookmarkInjectionMode::Disabled,
            field_cache_hints: Some(&partial_hints),
        },
    )
    .unwrap();
    let mut arc_unconv = ZipArchive::new(Cursor::new(bytes_unconv)).unwrap();
    assert_all_xml_valid(&mut arc_unconv);
    assert!(read_zip_string(&mut arc_unconv, "word/settings.xml")
        .contains("<w:updateFields w:val=\"true\"/>"));
    let doc_unconv = read_zip_string(&mut arc_unconv, "word/document.xml");
    assert!(doc_unconv.contains("w:fldCharType=\"begin\" w:dirty=\"true\""));
    assert!(doc_unconv.contains(">2</w:t>"));
    assert!(doc_unconv.contains(">4</w:t>"));
    assert!(doc_unconv.contains(">6</w:t>"));

    // 3. Hints with converged=true: fills real pages, omits w:dirty="true" and <w:updateFields>
    let conv_hints = FieldCacheHints {
        heading_pages: BTreeMap::from([
            ("h1".to_string(), 3),
            ("h2".to_string(), 5),
            ("h3".to_string(), 7),
            ("h4".to_string(), 9),
        ]),
        total_pages: Some(10),
        converged: true,
    };
    let opts_conv = BuiltinCompileOptions {
        compression: CompressionMethod::Deflated,
        bookmark_mode: BookmarkInjectionMode::Disabled,
        field_cache_hints: Some(&conv_hints),
    };
    let bytes_conv_1 =
        compile_docx_bytes_with_options(&doc, &style, None, None, &opts_conv).unwrap();
    let bytes_conv_2 =
        compile_docx_bytes_with_options(&doc, &style, None, None, &opts_conv).unwrap();
    assert_eq!(sha256_hex(&bytes_conv_1), sha256_hex(&bytes_conv_2));

    let preview_conv = compile_docx_bytes_with_options(
        &doc,
        &style,
        None,
        None,
        &BuiltinCompileOptions {
            compression: CompressionMethod::Deflated,
            bookmark_mode: BookmarkInjectionMode::Preview,
            field_cache_hints: Some(&conv_hints),
        },
    )
    .unwrap();
    assert_eq!(strip_od_bookmarks(&preview_conv).unwrap(), bytes_conv_1);

    let mut arc_conv = ZipArchive::new(Cursor::new(bytes_conv_1)).unwrap();
    assert_all_xml_valid(&mut arc_conv);
    let settings_conv = read_zip_string(&mut arc_conv, "word/settings.xml");
    assert!(!settings_conv.contains("updateFields"));
    assert!(settings_conv.contains("<w:evenAndOddHeaders/>"));
    let doc_conv = read_zip_string(&mut arc_conv, "word/document.xml");
    assert!(!doc_conv.contains("w:dirty=\"true\""));
    assert!(doc_conv.contains("<w:fldChar w:fldCharType=\"begin\"/>"));
    assert!(doc_conv.contains(">3</w:t>"));
    assert!(doc_conv.contains(">5</w:t>"));
    assert!(doc_conv.contains(">7</w:t>"));
    assert!(doc_conv.contains(">9</w:t>"));
}

#[test]
fn test_native_shell_toc_style_reuse_injection_and_strip_update_fields() {
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="CorpNormal" w:default="1"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="CustomToc1"><w:name w:val="toc 1"/><w:basedOn w:val="CorpNormal"/></w:style>
  <w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="Custom Level Two TOC"/><w:basedOn w:val="CorpNormal"/></w:style>
  <w:style w:type="character" w:styleId="TOC3"><w:name w:val="CharConflict3"/></w:style>
</w:styles>"#;
    let settings_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:view w:val="print"/>
  <w:updateFields w:val="true"/>
  <w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word/2013/wordml" w:val="15"/></w:compat>
</w:settings>"#;
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>"#;

    let raw_dotx = write_test_dotx(&[
        ("word/document.xml", doc_xml),
        ("word/styles.xml", styles_xml),
        ("word/settings.xml", settings_xml),
        ("word/_rels/document.xml.rels", doc_rels),
    ]);
    let base_style = preset_gov_gbt9704();
    let (clean_dotx, entry) =
        import_or_refresh_dotx_package(&raw_dotx, &base_style, "NativeTocTpl", None, None, None)
            .unwrap();

    // 1. Non-TOC document leaves styles.xml byte-identical to sanitized template styles.xml
    let doc_no_toc = make_toc_test_doc(false);
    let bytes_no_toc = compile_docx_with_native_shell_and_options(
        &doc_no_toc,
        &entry.profile,
        &clean_dotx,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let mut arc_no_toc = ZipArchive::new(Cursor::new(bytes_no_toc)).unwrap();
    let styles_no_toc = read_zip_string(&mut arc_no_toc, "word/styles.xml");
    let clean_shell = crate::template_pkg::sanitize_dotx_bytes(&clean_dotx).unwrap();
    assert_eq!(
        styles_no_toc,
        clean_shell.styles_xml.unwrap(),
        "non-TOC document must leave NativeShell styles.xml byte-identical"
    );

    // 2. TOC document reuses CustomToc1 & TOC2, avoids character styleId TOC3 collision (allocates OneDocTOC3 & TOC4),
    // and strips pre-existing <w:updateFields w:val="true"/> when converged == true.
    let doc_with_toc = make_toc_test_doc(true);
    let conv_hints = FieldCacheHints {
        heading_pages: BTreeMap::from([
            ("h1".to_string(), 2),
            ("h2".to_string(), 3),
            ("h3".to_string(), 4),
            ("h4".to_string(), 5),
        ]),
        total_pages: Some(6),
        converged: true,
    };
    let bytes_toc_conv = compile_docx_with_native_shell_and_options(
        &doc_with_toc,
        &entry.profile,
        &clean_dotx,
        None,
        None,
        &NativeShellCompileOptions {
            field_cache_hints: Some(&conv_hints),
            ..Default::default()
        },
    )
    .unwrap();
    let mut arc_toc = ZipArchive::new(Cursor::new(bytes_toc_conv)).unwrap();
    assert_all_xml_valid(&mut arc_toc);

    let styles_toc = read_zip_string(&mut arc_toc, "word/styles.xml");
    assert_eq!(styles_toc.matches("w:styleId=\"CustomToc1\"").count(), 1);
    assert_eq!(styles_toc.matches("w:styleId=\"TOC2\"").count(), 1);
    assert!(styles_toc.contains("w:styleId=\"OneDocTOC3\""));
    assert!(styles_toc.contains("w:name w:val=\"toc 3\""));
    assert!(styles_toc.contains("w:styleId=\"TOC4\""));
    assert!(styles_toc.contains("w:name w:val=\"toc 4\""));
    assert!(styles_toc.contains("<w:basedOn w:val=\"CorpNormal\"/>"));
    assert!(!styles_toc.contains("w:styleId=\"TOC1\""));

    let settings_toc = read_zip_string(&mut arc_toc, "word/settings.xml");
    assert!(!settings_toc.contains("updateFields"));
    assert!(settings_toc.contains("<w:view w:val=\"print\"/>"));

    let doc_toc = read_zip_string(&mut arc_toc, "word/document.xml");
    assert!(!doc_toc.contains("w:dirty=\"true\""));
    assert!(doc_toc.contains("<w:pStyle w:val=\"CustomToc1\"/>"));
    assert!(doc_toc.contains("<w:pStyle w:val=\"TOC2\"/>"));
    assert!(doc_toc.contains("<w:pStyle w:val=\"OneDocTOC3\"/>"));
    assert!(doc_toc.contains("<w:pStyle w:val=\"TOC4\"/>"));
    assert!(doc_toc.contains(">2</w:t>"));
    assert!(doc_toc.contains(">3</w:t>"));
    assert!(doc_toc.contains(">4</w:t>"));
    assert!(doc_toc.contains(">5</w:t>"));
}
