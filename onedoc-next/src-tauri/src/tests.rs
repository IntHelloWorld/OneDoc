use super::*;
use document::Document;
use serde_json::{json, Value};
use template::Template;

fn document_value() -> Value {
    let (_, sample) = workspace::initial_documents().unwrap();
    serde_json::to_value(sample).unwrap()
}

fn parse_document(value: Value) -> Result<Document, String> {
    let document: Document = validation::decode(&serde_json::to_vec(&value).unwrap())?;
    document.validate()?;
    Ok(document)
}

#[test]
fn independent_snapshots_leave_every_block_and_the_empty_draft_unchanged() {
    let (empty, sample) = workspace::initial_documents().unwrap();
    assert!(empty.blocks.is_empty());
    assert!(!sample.blocks.is_empty());
    let template_bytes = serde_json::to_vec(&sample.template).unwrap();
    assert!(!String::from_utf8_lossy(&template_bytes).contains("水质监测"));
    let mut template: Template = validation::decode(&template_bytes).unwrap();
    template.validate().unwrap();
    assert_eq!(template, sample.template);
    template.groups.title.size_pt = 18.0;
    template.numbering.headings = template::Outline::Chinese;
    template.page.left_mm = 30;
    let restyled = Document {
        template,
        ..sample.clone()
    };
    let loaded = parse_document(serde_json::to_value(restyled).unwrap()).unwrap();
    assert_eq!(loaded.blocks, sample.blocks);
    assert_ne!(loaded.template, sample.template);
    assert_eq!(sample.template, empty.template);
}

#[test]
fn formats_and_versions_cannot_cross_or_silently_drop_new_fields() {
    let mut document = document_value();
    let template = document["template"].clone();
    assert!(parse_document(template).is_err());
    assert!(serde_json::from_value::<Template>(document.clone()).is_err());
    for (key, value) in [
        ("version", json!(2)),
        ("format", json!("od")),
        ("other", json!(true)),
    ] {
        let mut bad = document.clone();
        bad[key] = value.clone();
        assert!(parse_document(bad).is_err(), "{key}");
        let mut bad = document.clone();
        bad["template"][key] = value;
        assert!(parse_document(bad).is_err(), "template {key}");
    }
    document["template"]["groups"]["body"]["font"]["sizePt"] = json!(12.25);
    assert!(parse_document(document).is_err());
}

#[test]
fn reject_invalid_layout_and_malformed_text() {
    for (pointer, value) in [
        ("/name", json!(" ")),
        ("/name", json!("\u{feff}prefix")),
        ("/template/page", json!(["a4", 25, 25, 25, 25])),
        ("/template/numbering", json!(["decimal", true, true])),
        ("/template/groups/title/align", json!({"left":null})),
        ("/id", json!("../outside")),
        ("/template/review/heading1", json!("ready")),
        ("/template/page/topMm", json!(65535)),
        ("/template/groups/title/cjk", json!("")),
        ("/template/groups/body/lineSpacing", json!(0)),
        ("/template/numbering/tables", Value::Null),
        ("/blocks/0/text", json!("invalid\u{0}character")),
    ] {
        let mut doc = document_value();
        *doc.pointer_mut(pointer).unwrap() = value;
        assert!(parse_document(doc).is_err(), "{pointer}");
    }
    let mut doc = document_value();
    doc["template"]["page"]["leftMm"] = json!(100);
    doc["template"]["page"]["rightMm"] = json!(100);
    assert!(parse_document(doc).is_err());
}

#[test]
fn reject_unknown_roles_duplicate_ids_titles_and_ambiguous_shapes() {
    for block in [
        json!({"type":"heading","id":"h","text":"test","level":4}),
        json!({"type":"paragraph","id":"title","text":"duplicate"}),
        json!({"type":"title","id":"other","text":"second"}),
        json!({"type":"paragraph","id":"p","text":"text","font":"Arial"}),
        json!({"type":"table","id":"t","rows":[["A","B"],["1"]],"caption":""}),
        json!({"type":"table","id":"t","rows":[["A"]],"caption":""}),
        json!({"type":"list","id":"l","ordered":true,"items":[]}),
        json!({"type":"image","id":"x","caption":"","src":"https://example.org"}),
        json!({"type":"drawing","id":"x"}),
    ] {
        let mut doc = document_value();
        doc["blocks"].as_array_mut().unwrap().push(block);
        assert!(parse_document(doc).is_err());
    }
}

#[test]
fn image_bytes_survive_roundtrip_with_no_disk_or_url_reference() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let images: Value =
        validation::decode(include_bytes!("../../tests/contracts/images.json")).unwrap();
    let mut doc = document_value();
    doc["blocks"] = images["blocks"].clone();
    let pixels = STANDARD
        .decode(doc["blocks"][0]["data"].as_str().unwrap())
        .unwrap();
    let parsed = parse_document(doc.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), doc);
    for value in [
        json!(""),
        json!("?"),
        json!(STANDARD.encode(&pixels[..pixels.len() - 12])),
    ] {
        let mut bad = doc.clone();
        bad["blocks"][0]["data"] = value;
        assert!(parse_document(bad).is_err());
    }
    let data = STANDARD
        .decode(doc["blocks"][1]["data"].as_str().unwrap())
        .unwrap();
    let mut truncated = doc.clone();
    truncated["blocks"][1]["data"] = json!(STANDARD.encode(&data[..data.len() - 2]));
    assert!(parse_document(truncated).is_err());
    doc["blocks"][0]["mime"] = json!("image/jpeg");
    assert!(parse_document(doc).is_err());
}

#[test]
fn reject_duplicate_members_and_excessive_empty_structures() {
    let mut doc = document_value();
    let duplicate = serde_json::to_string(&doc).unwrap().replacen(
        "\"version\":1",
        "\"version\":2,\"version\":1",
        1,
    );
    assert!(validation::decode::<Document>(duplicate.as_bytes()).is_err());

    let rows = vec![vec![""; 63]; 1000];
    doc["blocks"] = json!([
        { "type":"table", "id":"t1", "rows":rows, "caption":"" },
        { "type":"table", "id":"t2", "rows":rows, "caption":"" },
    ]);
    assert!(parse_document(doc).is_err());
}
