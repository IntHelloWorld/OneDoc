mod common;
use onedoc_lib::docx_compiler::compile_docx_bytes;
use onedoc_lib::docx_inspector::import_docx_for_conversion;
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use onedoc_lib::od_format::{blocks_to_od_xml, od_xml_to_blocks};
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[test]
fn superscript_roundtrip_preserves_adjacent_and_separated_marks() {
    let source = r#"<od-doc version="1"><p id="p1">Volume m<sup>1</sup><sup>2</sup> - cm<sup>3</sup> and x<u><sup>4</sup></u> end</p></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(source).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let out = blocks_to_od_xml(&blocks);
    assert!(
        out.contains("m<sup>12</sup> - cm<sup>3</sup> and x<u><sup>4</sup></u> end"),
        "{out}"
    );
    assert_eq!(od_xml_to_blocks(&out).unwrap().0, blocks);
    let style = common::sample_gbt9704_style();
    let doc = DocDocument {
        id: "raised".into(),
        title: "Examples".into(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-19T03:00:00Z".into(),
        fields: None,
        blocks,
    };
    let bytes = compile_docx_bytes(&doc, &style).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&bytes)).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    common::assert_valid_xml(&xml, "raised text");
    assert_eq!(
        xml.matches(r#"<w:vertAlign w:val="superscript"/>"#).count(),
        3
    );
    assert!(!xml.contains("<m:oMath"));
    let dir = common::TempTestDir::new("raised");
    let path = dir.path().join("round.docx");
    std::fs::write(&path, &bytes).unwrap();
    let (imported, warnings) =
        import_docx_for_conversion(path.to_str().unwrap(), &style.id, None).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let DocBlock::Paragraph { runs, .. } = &imported.blocks[0] else {
        panic!("paragraph required")
    };
    let actual = runs
        .iter()
        .map(|r| (r.text.as_str(), r.superscript, r.underline))
        .collect::<Vec<_>>();
    assert_eq!(
        actual,
        [
            ("Volume m", None, None),
            ("12", Some(true), None),
            (" - cm", None, None),
            ("3", Some(true), None),
            (" and x", None, None),
            ("4", Some(true), Some(true)),
            (" end", None, None)
        ]
    );
}

#[test]
fn superscript_requires_true_or_omission_and_stays_outside_equations() {
    let plain = serde_json::to_string(&TextRun::plain("x")).unwrap();
    assert_eq!(plain, r#"{"text":"x"}"#);
    let json = r#"{"text":"x","superscript":true}"#;
    let run = serde_json::from_str::<TextRun>(json).unwrap();
    assert_eq!(serde_json::to_string(&run).unwrap(), json);
    for invalid in ["false", "null", "1", r#""true""#] {
        assert!(serde_json::from_str::<TextRun>(&json.replace("true", invalid)).is_err());
    }
    let mut equation = serde_json::to_value(TextRun::equation("x".into()).unwrap()).unwrap();
    equation["superscript"] = true.into();
    assert!(serde_json::from_value::<TextRun>(equation).is_err());
    for bad in ["<sup><math>x</math></sup>", "<math><sup>x</sup></math>"] {
        let xml = format!(r#"<od-doc version="1"><p>{bad}</p></od-doc>"#);
        assert!(od_xml_to_blocks(&xml).is_err());
    }
}
