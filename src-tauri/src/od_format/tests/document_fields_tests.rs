use super::super::*;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use std::collections::BTreeMap;

#[test]
fn test_od_xml_fields_codec_prescan_warnings_and_container_roundtrip() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <od-fields id="p1">
    <od-field id="p1" key="  dept  ">信息中心 &amp; 办公室</od-field>
    <od-field key="">ignored</od-field>
    <od-field>missing_key</od-field>
    <od-field key="nested">keep<b>drop</b></od-field>
    <unknown-sibling>skip_me</unknown-sibling>
    <od-field key="blank"/>
    <od-field key="dept">终审办公室</od-field>
  </od-fields>
  <p>正文首段</p>
</od-doc>
"#;

    let parsed = od_xml_to_document(xml).expect("od_xml_to_document should succeed");
    assert_eq!(parsed.blocks.len(), 1);
    match &parsed.blocks[0] {
        DocBlock::Paragraph { id, .. } => assert_eq!(id, "p1"),
        other => panic!("expected paragraph, got {other:?}"),
    }
    assert_eq!(
        parsed.fields.get("dept").map(String::as_str),
        Some("终审办公室")
    );
    assert_eq!(
        parsed.fields.get("nested").map(String::as_str),
        Some("keep")
    );
    assert_eq!(parsed.fields.get("blank").map(String::as_str), Some(""));
    assert_eq!(parsed.fields.len(), 3);
    assert!(
        parsed.warnings.len() >= 4,
        "warnings: {:?}",
        parsed.warnings
    );

    // Self-closing <od-fields/> is tolerated with zero warnings and emits no <od-fields>
    let self_closing = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<od-doc version=\"1\">\n  <od-fields/>\n  <p id=\"p2\">段落</p>\n</od-doc>\n";
    let empty_parsed = od_xml_to_document(self_closing).expect("self-closing od-fields");
    assert!(empty_parsed.fields.is_empty());
    assert!(empty_parsed.warnings.is_empty());
    let serialized_empty = document_to_od_xml(&empty_parsed.blocks, None);
    assert!(!serialized_empty.contains("<od-fields"));

    // Container round-trip normalizes whitespace keys & preserves non-empty fields
    let tmp = TempTestDir::new("od_fields_container_rt");
    let od_path = tmp.path().join("with-fields.od");
    let style = sample_gbt9704_style();
    let mut raw_fields = BTreeMap::new();
    raw_fields.insert("   ".to_string(), "drop".to_string());
    raw_fields.insert("  signer ".to_string(), "张三".to_string());
    raw_fields.insert("doc_no".to_string(), "2026-01".to_string());

    let doc = DocDocument {
        id: "doc-with-fields".to_string(),
        title: "带字段文档".to_string(),
        style_profile_id: style.id.clone(),
        fields: Some(raw_fields),
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("正文内容")],
            align: None,
            indent: None,
        }],
    };

    let save_res = write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(tmp.path()))
        .expect("write_od_file with fields");
    assert!(save_res.doc_xml.contains("<od-fields>"));
    assert!(save_res
        .doc_xml
        .contains("<od-field key=\"doc_no\">2026-01</od-field>"));
    assert!(save_res
        .doc_xml
        .contains("<od-field key=\"signer\">张三</od-field>"));
    assert!(!save_res.doc_xml.contains("drop"));

    let opened = read_od_file(&od_path).expect("read_od_file with fields");
    assert!(opened.error.is_none());
    let expected_fields = BTreeMap::from([
        ("doc_no".to_string(), "2026-01".to_string()),
        ("signer".to_string(), "张三".to_string()),
    ]);
    assert_eq!(opened.document.fields.as_ref(), Some(&expected_fields));
}
