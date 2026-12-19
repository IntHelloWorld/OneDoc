use super::super::*;
use super::helpers::{simple_para_doc, write_raw_od_zip};
use crate::models::{DocBlock, StyleProfile};
use crate::style_store::{
    apply_style_overrides, compute_style_hash, presets::preset_modern_report,
};
use crate::test_support::TempTestDir;
use serde_json::json;
use std::collections::BTreeMap;
use zip::CompressionMethod;

const SOURCE: &str = r#"<od-doc>
<table data-layout-ref="small_1" data-col-widths="1,2"><tr><td/><td>**literal**</td></tr></table>
<table data-layout-ref="small_1"><tr><th colspan="2">Header</th></tr><tr><td><p/><p>B</p></td><td/></tr></table>
<table><tr><td>Legacy</td></tr></table><p>After</p>
</od-doc>"#;

fn profile() -> StyleProfile {
    let mut style = preset_modern_report();
    style.table_layouts = Some(
        serde_json::from_value(json!([{
            "id":"small_1","name":"Small","columnTwips":[170,1810],"margins":{"left":0},
            "rowDefaults":{"cell":{"fill":"#ffeedd","paragraphFill":"none"}},
            "cells":[{"row":1,"col":0,"style":{"align":"right"}}]
        }]))
        .unwrap(),
    );
    style
}

#[test]
fn table_layout_ref_creates_a_literal_grid_and_round_trips_without_a_marker() {
    let (blocks, warnings) = od_xml_to_blocks(SOURCE).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let value = serde_json::to_value(&blocks).unwrap();
    assert_eq!(value[0]["grid"], json!({"layoutRef":"small_1"}));
    assert_eq!(value[1]["grid"]["layoutRef"], "small_1");
    assert_eq!(value[1]["grid"]["cells"][0]["colSpan"], 2);
    assert!(value[2].get("grid").is_none());
    assert_eq!(
        serde_json::from_value::<Vec<DocBlock>>(value).unwrap(),
        blocks
    );

    let xml = blocks_to_od_xml(&blocks);
    assert!(
        xml.contains(r#"<table data-layout-ref="small_1" data-col-widths="1,2">"#),
        "{xml}"
    );
    assert_eq!(xml.matches("data-layout-ref").count(), 2);
    assert!(!xml.contains("data-grid="));
    assert_eq!(od_xml_to_blocks(&xml).unwrap().0, blocks);
    let redundant = SOURCE.replace("data-layout-ref", r#"data-grid="true" DATA-LAYOUT-REF"#);
    assert_eq!(od_xml_to_blocks(&redundant).unwrap().0, blocks);
}

#[test]
fn table_layout_ref_rejects_misplaced_invalid_or_untyped_values() {
    for body in [
        r#"<p data-layout-ref="x">T</p>"#,
        r#"<p><table data-layout-ref="x"><tr><td/></tr></table></p>"#,
        r#"<table data-layout-ref="x"/>"#,
        r#"<table data-layout-ref="x"></table>"#,
        r#"<table layoutRef="x"><tr><td/></tr></table>"#,
        r#"<table><tr data-layout-ref="x"><td/></tr></table>"#,
        r#"<table data-layout-ref="x" DATA-LAYOUT-REF="y"><tr><td/></tr></table>"#,
        r#"<table data-layout-ref=""><tr><td/></tr></table>"#,
        r#"<table data-layout-ref="bad/id"><tr><td/></tr></table>"#,
        r#"<table data-layout-ref="x"><tr><td/></tr><tr><td/><td/></tr></table>"#,
    ] {
        assert!(
            od_xml_to_blocks(&format!("<od-doc>{body}</od-doc>")).is_err(),
            "{body}"
        );
    }
    for grid in [
        json!(["x"]),
        json!({"layoutRef":null}),
        json!({"layoutRef":1}),
        json!({"layoutRef":" wrong"}),
        json!({"layoutRef":"x".repeat(65)}),
        json!({"layout_ref":"x"}),
        json!({"layoutRef":"x","widthTwips":10}),
    ] {
        let block = json!({"type":"table","id":"t","headers":[],"rows":[[""]],"grid":grid});
        assert!(serde_json::from_value::<DocBlock>(block).is_err(), "{grid}");
    }
}

#[test]
fn table_layout_overrides_are_whole_array_replacements_with_an_explicit_clear() {
    let preset = preset_modern_report();
    let mut raw = serde_json::to_value(&preset).unwrap();
    assert!(raw.get("tableLayouts").is_none());
    for invalid in [
        json!(null),
        json!({}),
        json!([["x", "Name", 1]]),
        json!([{"id":"x","name":"Name","margins":{"top":null}}]),
        json!([{"id":"x","name":"Name","rows":[{"row":0,"style":{"heightTwips":31681}}]}]),
    ] {
        raw["tableLayouts"] = invalid.clone();
        assert!(
            serde_json::from_value::<StyleProfile>(raw.clone()).is_err(),
            "{invalid}"
        );
        let overrides = BTreeMap::from([("/tableLayouts".into(), invalid)]);
        assert!(apply_style_overrides(&preset, &overrides).is_err());
    }
    raw["tableLayouts"] = json!([]);
    assert!(serde_json::from_value::<StyleProfile>(raw).is_err());

    let style = profile();
    let clear = BTreeMap::from([("/tableLayouts".into(), json!([]))]);
    let (cleared, warnings) = apply_style_overrides(&style, &clear).unwrap();
    assert!(warnings.is_empty());
    assert!(cleared.table_layouts.is_none());
    assert_eq!(compute_style_hash(&cleared), compute_style_hash(&preset));
    assert_ne!(compute_style_hash(&style), compute_style_hash(&preset));
    let nested = BTreeMap::from([("/tableLayouts/0/fixed".into(), json!(true))]);
    let (unchanged, warnings) = apply_style_overrides(&style, &nested).unwrap();
    assert_eq!(warnings.len(), 1);
    assert_eq!(unchanged.table_layouts, style.table_layouts);
}

#[test]
fn table_layout_od_save_checks_effective_references_before_writing_and_allows_read_repair() {
    let tmp = TempTestDir::new("table-layout");
    let path = tmp.path().join("table.od");
    let base = preset_modern_report();
    let style = profile();
    let mut doc = simple_para_doc("doc", "Document", &style.id, "2026-12-19T00:00:00Z", "Text");
    doc.blocks = od_xml_to_blocks(SOURCE).unwrap().0;
    let overrides = BTreeMap::from([("/tableLayouts".into(), json!(style.table_layouts))]);
    write_od_file(&path, &doc, &base, &overrides, None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.document.blocks, doc.blocks);
    let (effective, _) =
        apply_style_overrides(&loaded.template_snapshot, &loaded.doc_overrides).unwrap();
    assert_eq!(effective.table_layouts, style.table_layouts);

    write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert_eq!(loaded.template_snapshot.table_layouts, style.table_layouts);
    let before = std::fs::read(&path).unwrap();
    for bad in [
        json!([]),
        json!(null),
        json!([{"id":"other","name":"Wrong","widthTwips":0}]),
        json!([{"id":"small_1","name":"Wrong","columnTwips":[200]}]),
        json!([{"id":"small_1","name":"Wrong","widthTwips":1}]),
    ] {
        let overrides = BTreeMap::from([("/tableLayouts".into(), bad)]);
        assert!(write_od_file(&path, &doc, &style, &overrides, None).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
    assert!(write_od_file(&path, &doc, &base, &BTreeMap::new(), None).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);

    let repair = tmp.path().join("repair.od");
    write_raw_od_zip(
        &repair,
        CompressionMethod::Stored,
        &[
            (
                "manifest.json",
                &serde_json::to_vec(&loaded.manifest).unwrap(),
            ),
            ("style.json", &serde_json::to_vec(&base).unwrap()),
            ("doc.xml", SOURCE.as_bytes()),
        ],
    );
    let loaded = read_od_file(&repair).unwrap();
    assert_eq!(loaded.document.blocks, doc.blocks);
    assert!(loaded.warnings.iter().any(|w| w.contains("small_1")));
}
