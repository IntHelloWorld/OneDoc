mod common;
use onedoc_lib::docx_compiler::compile_docx_bytes;
use onedoc_lib::docx_inspector::import_docx_for_conversion;
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use onedoc_lib::od_format::{blocks_to_od_xml, od_xml_to_blocks};
use std::io::{Cursor, Read};
use zip::ZipArchive;

fn equation(t: &str) -> TextRun {
    TextRun::equation(t.to_string()).unwrap()
}

#[test]
fn inline_math_native_roundtrip_preserves_order_scripts_tabs_and_number() {
    let style = common::sample_gbt9704_style();
    let runs = vec![
        TextRun::plain("Before  "),
        equation(r"x=\sqrt{b^{2}−4ac}"),
        equation(r"\frac{p}{q}"),
        TextRun::plain("  and "),
        equation(r"\root{3}{t_{n}^{2}}"),
        TextRun::plain("\t(2.1)"),
    ];
    let doc = DocDocument {
        id: "math".into(),
        title: "Test".into(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-19T03:00:00Z".into(),
        fields: None,
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".into(),
            layout_ref: None,
            runs: runs.clone(),
            indent: None,
            align: None,
        }],
    };
    let text = blocks_to_od_xml(&doc.blocks);
    assert!(text.contains("</math><math>"));
    let (reopened, warnings) = od_xml_to_blocks(&text).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(reopened, doc.blocks);
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    common::assert_valid_xml(&xml, "inline equations");
    assert_eq!(xml.matches("<m:oMath ").count(), 3);
    assert_eq!(xml.matches("OneDoc.InlineMath").count(), 1);
    assert!(xml.contains("</m:oMath><w:sdt>"));
    assert!(xml.contains("<w:sdtContent><m:oMath "));
    for tag in ["<m:f>", "<m:rad>", "<m:sSup>", "<m:sSubSup>", "<w:tab/>"] {
        assert!(xml.contains(tag), "missing {tag}");
    }
    assert!(!xml.contains("OLEObject"));
    let dir = common::TempTestDir::new("inline-math");
    let path = dir.path().join("round.docx");
    std::fs::write(&path, &bytes).unwrap();
    let (imported, warnings) =
        import_docx_for_conversion(path.to_str().unwrap(), &style.id, None).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let DocBlock::Paragraph { runs: actual, .. } = &imported.blocks[0] else {
        panic!("equation host changed")
    };
    let project = |r: &TextRun| (r.math, r.text.clone());
    assert_eq!(
        actual.iter().map(project).collect::<Vec<_>>(),
        runs.iter().map(project).collect::<Vec<_>>()
    );
}

#[test]
fn inline_math_escaping_direct_children_and_literal_text() {
    let source = r#"<od-doc version="1"><p id="p1">x^{2}<math>a&lt;b &amp; c&gt;d</math> Z</p><ul id="l1"><li><math>y_{1}</math></li></ul></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(source).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let DocBlock::Paragraph { runs, .. } = &blocks[0] else {
        panic!("paragraph")
    };
    assert_eq!(
        *runs,
        vec![
            TextRun::plain("x^{2}"),
            equation("a<b & c>d"),
            TextRun::plain(" Z")
        ]
    );
    assert_eq!(
        od_xml_to_blocks(&blocks_to_od_xml(&blocks)).unwrap().0,
        blocks
    );
    for bad in [
        "<p><math/></p>",
        "<p><math>&#bad;</math></p>",
        "<p><math>&#x110000;</math></p>",
        "<math>x</math>",
        "<p><b><math>x</math></b></p>",
        "<p><math>z^</math></p>",
        "<p><math>1<br/>2</math></p>",
        "<p><math><m:oMath/></math></p>",
        "<p><math src=\"x\">x</math></p>",
        "<p><math><![CDATA[x]]></math></p>",
        "<p><math><!--input-->1</math></p>",
        "<ul><math>x</math></ul>",
        "<h1><math>x</math></h1>",
        "<table><tr><td><math>x</math></td></tr></table>",
    ] {
        let xml = format!(r#"<od-doc version="1">{bad}</od-doc>"#);
        assert!(od_xml_to_blocks(&xml).is_err(), "accepted {xml}");
    }
}
