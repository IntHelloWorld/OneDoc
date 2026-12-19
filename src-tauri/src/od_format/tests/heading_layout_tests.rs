use super::super::*;
use super::helpers::simple_para_doc;
use crate::models::{DocBlock, StyleProfile};
use crate::style_store::{
    apply_style_overrides, compute_style_hash, presets::preset_modern_report,
};
use crate::test_support::TempTestDir;
use serde_json::json;
use std::collections::BTreeMap;

fn custom_style() -> StyleProfile {
    let mut style = preset_modern_report();
    style.heading_layouts = Some(
        serde_json::from_value(json!([
            {"id":"open_1","name":"Opening","level":1,"beforeTwips":21,"afterTwips":0}
        ]))
        .unwrap(),
    );
    style
}

#[test]
fn heading_layout_odxml_round_trip_survives_renumbering_without_generated_ids() {
    let xml = r#"<od-doc><h1 numbered="true" layoutRef="open_1">Sample</h1><h1>Next</h1></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    let normalized = blocks_to_od_xml(&blocks);
    assert!(normalized.contains(r#"<h1 numbered="true" layoutRef="open_1">Sample</h1>"#));
    assert!(normalized.contains("<h1>Next</h1>"));
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
    let mut style = custom_style();
    style.numbering.enabled = true;
    style.numbering.h1_pattern = "{n1}.".into();
    let (renumbered, changes) =
        crate::numbering::renumber_document_headings(&blocks, &style.numbering, true);
    assert!(!changes.is_empty());
    assert_eq!(
        serde_json::to_value(&renumbered[0]).unwrap()["layoutRef"],
        "open_1"
    );
    assert!(serde_json::to_value(&renumbered[1])
        .unwrap()
        .get("layoutRef")
        .is_none());
    let empty = od_xml_to_blocks(r#"<od-doc><h1 layoutref="open_1"/></od-doc>"#)
        .unwrap()
        .0;
    assert!(blocks_to_od_xml(&empty).contains(r#"<h1 layoutRef="open_1"></h1>"#));
}

#[test]
fn heading_layout_odxml_and_ipc_reject_bad_references() {
    for tag in [
        r#"<h1 layoutRef=""/>"#,
        r#"<h2 layoutRef="x" layoutRef="y">Title</h2>"#,
        r#"<h1 layoutRef="ok" layoutref="second"/>"#,
        r#"<h1 layoutRef="bad/path"/>"#,
        r#"<od-title layoutRef="open_1"/>"#,
        r#"<p><h1 layoutRef="open_1">Nested</h1></p>"#,
    ] {
        assert!(
            od_xml_to_blocks(&format!("<od-doc>{tag}</od-doc>")).is_err(),
            "{tag}"
        );
    }
    for id in [
        json!(""),
        json!("bad/id"),
        json!(null),
        json!("x".repeat(65)),
    ] {
        let heading = json!({"type":"heading","id":"h","text":"Title","level":1,"layoutRef":id});
        assert!(serde_json::from_value::<DocBlock>(heading).is_err());
    }
}

#[test]
fn heading_layout_definitions_reject_ambiguous_or_invalid_geometry() {
    let preset = preset_modern_report();
    let mut value = serde_json::to_value(&preset).unwrap();
    assert!(value.get("headingLayouts").is_none());
    let layout = json!({"id":"x","name":"Layout","level":1,"beforeTwips":0});
    for invalid in [
        json!(null),
        json!([layout, layout]),
        json!([layout, {"id":"y","name":"Layout","level":1,"afterTwips":1}]),
        json!([{"id":"x","name":"Layout","level":1}]),
        json!([{"id":"x","name":"Layout","level":1,"leftTwips":-31681}]),
        json!([{"id":"x","name":"Layout","level":1,"hangingTwips":-1}]),
        json!([{"id":"x","name":"Layout","level":1,"beforeTwips":0.5}]),
        json!([{"id":"x","name":"Layout","level":1,"afterTwips":31681}]),
        json!([{"id":"x","name":"Layout","level":1,"afterTwips":null,"beforeTwips":1}]),
        json!([{"id":"x","name":"Layout","level":0,"afterTwips":1}]),
        json!([{"id":"x","name":"Layout","level":1,"afterTwips":1,"xml":"raw"}]),
        json!([{"id":"x","name":" Layout","level":1,"afterTwips":1}]),
        json!([{"id":"x","name":"A\nB","level":1,"afterTwips":1}]),
        json!([{"id":"bad id","name":"Layout","level":1,"afterTwips":1}]),
        json!((0..65)
            .map(|i| json!({"id":i.to_string(),"name":i.to_string(),"level":1,"afterTwips":1}))
            .collect::<Vec<_>>()),
    ] {
        value["headingLayouts"] = invalid.clone();
        assert!(
            serde_json::from_value::<StyleProfile>(value.clone()).is_err(),
            "{invalid}"
        );
        assert!(apply_style_overrides(
            &preset,
            &BTreeMap::from([("/headingLayouts".into(), invalid)])
        )
        .is_err());
    }
}

#[test]
fn heading_layout_od_save_validates_effective_layouts_and_preserves_previous_document() {
    let tmp = TempTestDir::new("heading-layout");
    let path = tmp.path().join("document.od");
    let style = custom_style();
    let base = preset_modern_report();
    assert_ne!(compute_style_hash(&style), compute_style_hash(&base));
    let mut doc = simple_para_doc("doc", "Document", &style.id, "2026-12-19T00:00:00Z", "Text");
    doc.blocks = od_xml_to_blocks(r#"<od-doc><h1 layoutRef="open_1">Opening</h1></od-doc>"#)
        .unwrap()
        .0;
    let overrides = BTreeMap::from([("/headingLayouts".into(), json!(style.heading_layouts))]);
    write_od_file(&path, &doc, &base, &overrides, None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.document.blocks, doc.blocks);
    let (effective, _) =
        apply_style_overrides(&loaded.template_snapshot, &loaded.doc_overrides).unwrap();
    assert_eq!(effective.heading_layouts, style.heading_layouts);
    write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert_eq!(
        loaded.template_snapshot.heading_layouts,
        style.heading_layouts
    );
    assert!(loaded.doc_xml.contains(r#"layoutRef="open_1""#));
    let before = std::fs::read(&path).unwrap();
    let clear = BTreeMap::from([("/headingLayouts".into(), json!([]))]);
    assert!(write_od_file(&path, &doc, &style, &clear, None).is_err());
    if let DocBlock::Heading { level, .. } = &mut doc.blocks[0] {
        *level = 2;
    }
    assert!(write_od_file(&path, &doc, &style, &BTreeMap::new(), None).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn save_reopen_and_rename_styled_heading_without_saving_stale_runs() {
    let tmp = TempTestDir::new("styled-heading");
    let path = tmp.path().join("document.od");
    let style = custom_style();
    let mut doc = simple_para_doc("doc", "Document", &style.id, "2026-12-19T00:00:00Z", "Text");
    for name in ["引言", "附录"] {
        let xml = format!(
            r#"<od-doc><h1 layoutRef="open_1"><num>1. </num>{name}<i>18 pt</i></h1></od-doc>"#
        );
        doc.blocks = od_xml_to_blocks(&xml).unwrap().0;
        write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
        let loaded = read_od_file(&path).unwrap();
        assert_eq!(loaded.document.blocks, doc.blocks);
        assert_eq!(
            extract_od_plain_lines(&path).unwrap(),
            vec![format!("1. {name}18 pt")]
        );
    }
    let before = std::fs::read(&path).unwrap();
    let DocBlock::Heading { text, .. } = &mut doc.blocks[0] else {
        panic!()
    };
    *text = "Stale".into();
    assert!(write_od_file(&path, &doc, &style, &BTreeMap::new(), None).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
}
