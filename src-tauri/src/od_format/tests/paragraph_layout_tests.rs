use super::super::*;
use super::helpers::{simple_para_doc, write_raw_od_zip};
use crate::models::{DocBlock, ParagraphLayout, StyleProfile};
use crate::style_store::{
    apply_style_overrides, compute_style_hash, presets::preset_modern_report,
    validate_style_profile,
};
use crate::test_support::TempTestDir;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use zip::CompressionMethod;

fn layouts() -> Value {
    json!([
        {"id":"body","name":"Equation","line":{"rule":"exact","value":405},
         "beforeTwips":0,"afterTwips":31680,"leftTwips":-31680,"leftChars":0,
         "rightTwips":31680,"rightChars":-105,"firstLineTwips":0,"firstLineChars":120,
         "keepNext":false,"keepLines":true,"widowControl":false,"snapToGrid":false,
         "align":"justify","textAlignment":"center","fill":"#aAcC09",
         "tabStopsTwips":[0, 135, 31680],"adjustRightInd":false,"overflowPunct":true,
         "wordWrap":false,"autoSpaceDE":true,"autoSpaceDN":false,
         "mark":{"ascii":"Arial","hAnsi":"Calibri","eastAsia":"宋体","sizeHalfPt":21,"snapToGrid":false}},
        {"id":"open","name":"Opening","line":{"rule":"atLeast","value":1},
         "hangingTwips":15,"hangingChars":0,"fill":"none"},
        {"id":"space","name":"Blank","line":{"rule":"auto","value":31680}},
        {"id":"reset","name":"No grid","snapToGrid":false}
    ])
}

fn overrides() -> BTreeMap<String, Value> {
    BTreeMap::from([
        ("/paragraphLayouts".into(), layouts()),
        (
            "/headingLayouts".into(),
            json!([{"id":"h","name":"Heading","level":1,"paragraphLayoutRef":"open"}]),
        ),
    ])
}

#[test]
fn line_based_spacing_requires_integral_units_and_preserves_explicit_zero() {
    for valid in [
        json!({"id":"p","name":"Sparse","beforeLines":0}),
        json!({"id":"p","name":"Max","afterLines":31680,"afterTwips":60}),
        json!({"id":"p","name":"Inherited","beforeTwips":240}),
    ] {
        let layout: ParagraphLayout = serde_json::from_value(valid.clone()).unwrap();
        assert_eq!(serde_json::to_value(layout).unwrap(), valid);
    }
    for key in ["beforeLines", "afterLines"] {
        for invalid in [
            json!(null),
            json!("100"),
            json!(false),
            json!(1.5),
            json!(-1),
            json!(31681),
        ] {
            let mut layout = json!({"id":"p","name":"Spacing","beforeTwips":0});
            layout[key] = invalid;
            assert!(serde_json::from_value::<ParagraphLayout>(layout).is_err());
        }
    }
}

#[test]
fn paragraph_layout_bottom_rule_requires_exact_units_and_fields() {
    let border = json!({"style":"single","sizeEighthPt":96,"spacePt":0,"color":"#0011AA"});
    let valid = json!({"id":"r","name":"Rule","bottomBorder":border});
    let layout: ParagraphLayout = serde_json::from_value(valid.clone()).unwrap();
    assert_eq!(serde_json::to_value(layout).unwrap(), valid);
    for invalid in [
        json!(null),
        json!([]),
        json!(["single", 6, 1, "#000000"]),
        json!({"style":"single","color":"#000000"}),
        json!({"style":"single","sizeEighthPt":6,"spacePt":1,"color":"#000000","raw":1}),
        json!({"style":"double","sizeEighthPt":6,"spacePt":1,"color":"#000000"}),
        json!({"style":"single","sizeEighthPt":97,"spacePt":1,"color":"#000000"}),
        json!({"style":"single","sizeEighthPt":6,"spacePt":32,"color":"#000000"}),
        json!({"style":"single","sizeEighthPt":6,"spacePt":0,"color":"#abc"}),
    ] {
        let mut item = valid.clone();
        item["bottomBorder"] = invalid;
        assert!(serde_json::from_value::<ParagraphLayout>(item).is_err());
    }
}

#[test]
fn paragraph_layout_odxml_decodes_both_empty_forms_and_keeps_direct_options() {
    let xml = r#"<od-doc><p align="left" indent="false" layoutRef="body">A<math>x</math></p><p layoutref="space"/><p layoutRef="space"></p><p>Default</p></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(blocks.len(), 4);
    let normalized = blocks_to_od_xml(&blocks);
    assert!(normalized
        .contains(r#"<p align="left" indent="false" layoutRef="body">A<math>x</math></p>"#));
    assert_eq!(
        normalized.matches(r#"<p layoutRef="space"></p>"#).count(),
        2
    );
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
    let wire = serde_json::to_value(&blocks).unwrap();
    assert_eq!(wire[0]["layoutRef"], "body");
    assert!(wire[3].get("layoutRef").is_none());
    assert_eq!(
        serde_json::from_value::<Vec<DocBlock>>(wire).unwrap(),
        blocks
    );

    for bad in [
        r#"<p layoutRef=""/>"#,
        r#"<p layoutRef="a/b">x</p>"#,
        r#"<p layoutRef="one" layoutref="two"/>"#,
        r#"<table><tr><td><p layoutRef="x"/></td></tr></table>"#,
        r#"<blockquote><p layoutRef="x">Quoted</p></blockquote>"#,
        r#"<p><b layoutRef="x">Bold</b></p>"#,
    ] {
        assert!(
            od_xml_to_blocks(&format!("<od-doc>{bad}</od-doc>")).is_err(),
            "{bad}"
        );
    }
    for id in [
        json!(null),
        json!("A.B"),
        json!(""),
        json!("a".repeat(65)),
        json!(2),
    ] {
        let block = json!({"type":"paragraph","id":"p","runs":[],"layoutRef":id});
        assert!(serde_json::from_value::<DocBlock>(block).is_err());
        let heading =
            json!([{"id":"h","level":1,"name":"A","afterTwips":0,"paragraphLayoutRef":id}]);
        assert!(apply_style_overrides(
            &preset_modern_report(),
            &BTreeMap::from([("/headingLayouts".into(), heading)])
        )
        .is_err());
    }
}

#[test]
fn page_break_layout_round_trips_both_forms_and_rejects_content_only_when_styled() {
    let xml = concat!(
        r#"<od-doc><od-page-break layoutRef="body"/>"#,
        r#"<od-page-break layoutref="space"> &#32;<![CDATA[ ]]><!-- gap -->"#,
        "\t\r\n</od-page-break><od-page-break>legacy</od-page-break><p>After</p></od-doc>"
    );
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(blocks.len(), 4);
    let normalized = blocks_to_od_xml(&blocks);
    assert!(normalized.contains(concat!(
        "  <od-page-break layoutRef=\"body\" />\n",
        "  <od-page-break layoutRef=\"space\" />\n",
        "  <od-page-break />\n  <p>After</p>"
    )));
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
    let wire = json!(blocks);
    assert_eq!(wire[0]["type"], "page_break");
    assert_eq!(wire[0]["layoutRef"], "body");
    assert!(wire[2].get("layoutRef").is_none());
    assert_eq!(
        serde_json::from_value::<Vec<DocBlock>>(wire).unwrap(),
        blocks
    );
    for id in [json!(null), json!(true), json!(""), json!("a/b")] {
        let bad = json!({"type":"page_break","id":"b","layoutRef":id});
        assert!(serde_json::from_value::<DocBlock>(bad).is_err());
    }
    for bad in [
        r#"<od-page-break layoutRef=""/>"#,
        r#"<od-page-break layoutRef="a/b"/>"#,
        r#"<od-page-break layoutRef="a" layoutref="b"/>"#,
        r#"<p><od-page-break layoutRef="body"/></p>"#,
        r#"<od-page-break layoutRef="body">text</od-page-break>"#,
        r#"<od-page-break layoutRef="body">&#160;</od-page-break>"#,
        r#"<od-page-break layoutRef="body"><![CDATA[text]]></od-page-break>"#,
        r#"<od-page-break layoutRef="body"><p/></od-page-break>"#,
        r#"<od-page-break layoutRef="body"><b></b></od-page-break>"#,
    ] {
        assert!(
            od_xml_to_blocks(&format!("<od-doc>{bad}</od-doc>")).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn page_break_layout_and_mark_weight_survive_save_and_block_a_missing_reference() {
    let dir = TempTestDir::new("page-break-layout");
    let path = dir.path().join("break.od");
    let base = preset_modern_report();
    let mut doc = simple_para_doc("doc", "Report", &base.id, "2026-12-19T00:00:00Z", "body");
    let xml =
        r#"<od-doc><od-page-break layoutRef="reset"/><od-page-break layoutRef="bold"/></od-doc>"#;
    doc.blocks = od_xml_to_blocks(xml).unwrap().0;
    let layouts = json!([
        {"id":"reset", "name":"Reset", "endMarkBold":false},
        {"id":"bold", "name":"Bold", "endMarkBold":true},
    ]);
    let change = BTreeMap::from([("/paragraphLayouts".into(), layouts.clone())]);
    let (style, warnings) = apply_style_overrides(&base, &change).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(json!(style.paragraph_layouts), layouts);
    style.validate_layout_references(&doc.blocks).unwrap();
    assert!(base
        .validate_layout_references(&doc.blocks)
        .unwrap_err()
        .contains("reset"));
    let saved = write_od_file(&path, &doc, &base, &change, None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.document.blocks, doc.blocks);
    assert_eq!(loaded.doc_overrides, change);
    let before = std::fs::read(&path).unwrap();
    assert!(write_od_file(&path, &doc, &base, &BTreeMap::new(), None).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);

    // A damaged package can be opened for repair without dropping the breaks.
    write_raw_od_zip(
        &path,
        CompressionMethod::Stored,
        &[
            (
                "manifest.json",
                &serde_json::to_vec(&saved.manifest).unwrap(),
            ),
            ("style.json", &serde_json::to_vec(&base).unwrap()),
            ("doc.xml", xml.as_bytes()),
        ],
    );
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.error.is_none());
    assert_eq!(loaded.document.blocks, doc.blocks);
    assert!(loaded.warnings.iter().any(|w| w.contains("reset")));
}

#[test]
fn paragraph_layout_rejects_invalid_fields_at_profile_and_override_boundaries() {
    let base = preset_modern_report();
    let mut wire = serde_json::to_value(&base).unwrap();
    assert!(wire.get("paragraphLayouts").is_none());
    wire["paragraphLayouts"] = json!([]);
    assert!(serde_json::from_value::<StyleProfile>(wire.clone()).is_err());

    let mut invalid = vec![
        json!(null),
        json!({}),
        json!([["x", "Label", 1]]),
        json!([{"id":"a","name":"Empty"}]),
        json!([{"id":"a","name":"X","afterTwips":0},{"id":"a","name":"Y","keepNext":true}]),
        json!((0..513)
            .map(|i| json!({"id":i.to_string(),"name":i.to_string(),"keepNext":true}))
            .collect::<Vec<_>>()),
    ];
    for (key, value) in [
        ("id", json!("bad id")),
        ("name", json!(" name")),
        ("name", json!("a\u{85}b")),
        ("name", json!("词".repeat(65))),
        ("name", json!("\u{feff}A")),
        ("leftChars", json!(-31681)),
        ("rightTwips", json!(31681)),
        ("firstLineTwips", json!(-1)),
        ("hangingTwips", json!(31681)),
        ("afterTwips", json!(1.25)),
        ("line", json!({"rule":"auto","value":0})),
        ("line", json!({"rule":"exact","value":31681})),
        ("line", json!({"rule":"fixed","value":1})),
        ("line", json!({"rule":"exact","value":55,"extra":true})),
        ("line", json!(["exact", 55])),
        ("align", json!("both")),
        ("align", json!({"center":null})),
        ("textAlignment", json!("left")),
        ("snapToGrid", json!(null)),
        ("wordWrap", json!(1)),
        ("autoSpaceDe", json!(true)),
        ("fill", json!("red")),
        ("fill", json!("#1234gg")),
        ("tabStopsTwips", json!([])),
        ("tabStopsTwips", json!([1, 1])),
        ("tabStopsTwips", json!([3, 2])),
        ("tabStopsTwips", json!([31681])),
        ("tabStopsTwips", json!((0..33).collect::<Vec<_>>())),
        ("mark", json!({})),
        ("mark", json!({"sizeHalfPt":401})),
        ("mark", json!({"ascii":"A;"})),
        ("mark", json!({"bold":true})),
        ("endMarkBold", json!(null)),
        ("endMarkBold", json!(1)),
        ("endMarkBold", json!("false")),
        ("xml", json!("<p/>")),
    ] {
        let mut item = json!({"id":"a","name":"Example","keepNext":false});
        item[key] = value;
        invalid.push(json!([item]));
    }
    for left in ["firstLineTwips", "firstLineChars"] {
        for right in ["hangingTwips", "hangingChars"] {
            invalid.push(json!([{"id":"x","name":"Example",(left):0,(right):0}]));
        }
    }
    for value in invalid {
        wire["paragraphLayouts"] = value.clone();
        assert!(
            serde_json::from_value::<StyleProfile>(wire.clone()).is_err(),
            "{value}"
        );
        let overrides = BTreeMap::from([("/paragraphLayouts".into(), value.clone())]);
        assert!(apply_style_overrides(&base, &overrides).is_err(), "{value}");
    }
}

#[test]
fn paragraph_layout_overrides_resolve_both_lists_and_clear_without_leaving_empty_arrays() {
    let base = preset_modern_report();
    let (mut style, warnings) = apply_style_overrides(&base, &overrides()).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(json!(style.paragraph_layouts), layouts());
    assert_ne!(compute_style_hash(&style), compute_style_hash(&base));
    let clear = BTreeMap::from([("/paragraphLayouts".into(), json!([]))]);
    assert!(apply_style_overrides(&style, &clear).is_err());
    style.heading_layouts = None;
    let (cleared, warnings) = apply_style_overrides(&style, &clear).unwrap();
    assert!(warnings.is_empty());
    assert!(json!(cleared).get("paragraphLayouts").is_none());
    assert_eq!(compute_style_hash(&cleared), compute_style_hash(&base));
    let mut item: ParagraphLayout = serde_json::from_value(layouts()[0].clone()).unwrap();
    item.hanging_twips = Some(0);
    style.paragraph_layouts = Some(vec![item]);
    assert!(validate_style_profile(&style).is_err());
}

#[test]
fn paragraph_layout_save_reopen_and_repair_keep_user_data_and_protect_existing_file() {
    let dir = TempTestDir::new("paragraph-layout");
    let path = dir.path().join("body.od");
    let base = preset_modern_report();
    let mut doc = simple_para_doc("doc", "Report", &base.id, "2026-12-19T00:00:00Z", "body");
    let xml = r#"<od-doc><p layoutRef="body">Example</p><p layoutRef="space"/><h1 layoutRef="h">Title</h1></od-doc>"#;
    doc.blocks = od_xml_to_blocks(xml).unwrap().0;
    let saved = write_od_file(&path, &doc, &base, &overrides(), None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    assert_eq!(loaded.document.blocks, doc.blocks);
    assert_eq!(loaded.doc_overrides, overrides());

    let (style, _) = apply_style_overrides(&base, &overrides()).unwrap();
    write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert_eq!(json!(loaded.template_snapshot.paragraph_layouts), layouts());
    let before = std::fs::read(&path).unwrap();
    for invalid in [
        json!([]),
        json!(null),
        json!([{"id":"open","name":"Only heading base","keepNext":false}]),
    ] {
        let change = BTreeMap::from([("/paragraphLayouts".into(), invalid)]);
        assert!(write_od_file(&path, &doc, &style, &change, None).is_err());
    }
    assert_eq!(std::fs::read(&path).unwrap(), before);

    // Simulate a missing definition in an externally edited package.
    let mut broken = style.clone();
    broken.paragraph_layouts = None;
    assert!(validate_style_profile(&broken).is_err());
    let repair = BTreeMap::from([("/paragraphLayouts".into(), layouts())]);
    let (effective, warnings) = apply_style_overrides(&broken, &repair).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(json!(effective), json!(style));
    write_od_file(&path, &doc, &broken, &repair, None).unwrap();
    let reopened = read_od_file(&path).unwrap();
    assert_eq!(reopened.doc_overrides, repair);
    assert_eq!(reopened.document.blocks, doc.blocks);
    assert!(reopened.warnings.is_empty(), "{:?}", reopened.warnings);
    for snapshot in [&base, &broken] {
        write_raw_od_zip(
            &path,
            CompressionMethod::Stored,
            &[
                (
                    "manifest.json",
                    &serde_json::to_vec(&saved.manifest).unwrap(),
                ),
                ("style.json", &serde_json::to_vec(snapshot).unwrap()),
                ("doc.xml", xml.as_bytes()),
            ],
        );
        let loaded = read_od_file(&path).unwrap();
        assert!(loaded.error.is_none());
        assert_eq!(loaded.document.blocks, doc.blocks);
        assert!(
            loaded.warnings.iter().any(|w| w.contains("段落版式")),
            "{:?}",
            loaded.warnings
        );
        let before = std::fs::read(&path).unwrap();
        assert!(write_od_file(&path, &loaded.document, snapshot, &BTreeMap::new(), None).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        write_od_file(&path, &loaded.document, &style, &BTreeMap::new(), None).unwrap();
        assert!(read_od_file(&path).unwrap().warnings.is_empty());
    }
}
