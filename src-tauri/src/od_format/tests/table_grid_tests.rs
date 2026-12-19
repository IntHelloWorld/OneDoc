use super::super::*;
use super::helpers::simple_para_doc;
use crate::models::{DocBlock, TextRun};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use serde_json::json;
use std::collections::BTreeMap;

const MIXED: &str = r#"<od-doc><table data-col-widths="1,2,3,4">
    <caption>Sample</caption>
    <thead>
      <tr><th colspan="2" rowspan="3"><p><b>A</b></p><p/><p>B</p></th><th>C</th><th>D</th></tr>
    </thead>
    <tbody>
      <tr data-grid-after="1"><td><i>E</i><br/>F</td></tr>
      <tr data-grid-after="2"/>
      <tr data-grid-before="1" data-grid-after="1"><td colspan="2">
        <p/> <p>Tail &amp; more</p> <p/>
      </td></tr>
    </tbody>
</table></od-doc>"#;

#[test]
fn grid_header_spans_body_and_keeps_offsets_blank_paragraphs_and_line_breaks() {
    let (blocks, warnings) = od_xml_to_blocks(MIXED).unwrap();
    assert!(warnings.is_empty());
    let table = &blocks[0];
    table.validate_table_grid().unwrap();
    let value = serde_json::to_value(table).unwrap();
    assert_eq!(value["headers"], json!(["A\n\nB", "", "C", "D"]));
    assert_eq!(
        value["rows"],
        json!([
            ["", "", "E\nF", ""],
            ["", "", "", ""],
            ["", "\nTail & more\n", "", ""],
        ])
    );
    assert_eq!(
        value["grid"],
        json!({
            "rows": [
                {"row": 1, "after": 1},
                {"row": 2, "after": 2},
                {"row": 3, "before": 1, "after": 1}
            ],
            "cells": [
                {"row": 0, "col": 0, "colSpan": 2, "rowSpan": 3, "paragraphs": true},
                {"row": 3, "col": 1, "colSpan": 2, "paragraphs": true}
            ]
        })
    );
    assert_eq!(value["headerRuns"][0][0], json!({"text":"A", "bold":true}));
    assert_eq!(value["headerRuns"][1], json!([]));
    assert_eq!(value["rowRuns"][1], json!([[], [], [], []]));
    assert_eq!(
        value["rowRuns"][0][2][0],
        json!({"text":"E", "italic":true})
    );
    assert_eq!(serde_json::from_value::<DocBlock>(value).unwrap(), *table);

    let xml = blocks_to_od_xml(&blocks);
    assert!(xml.contains(r#"<th colspan="2" rowspan="3"><p><b>A</b></p><p></p><p>B</p></th>"#));
    assert!(xml.contains(r#"<tr data-grid-after="1"><td><i>E</i><br/>F</td></tr>"#));
    assert!(xml.contains(r#"<tr data-grid-after="2"></tr>"#));
    assert!(xml.contains(r#"<tr data-grid-before="1" data-grid-after="1"><td colspan="2"><p></p><p>Tail &amp; more</p><p></p></td></tr>"#));
    assert_eq!(od_xml_to_blocks(&xml).unwrap().0, blocks);
}

#[test]
fn headerless_vertical_chain_keeps_all_empty_covered_rows() {
    let xml = r#"<od-doc><table><tr><td rowspan="3">A</td></tr><tr/><tr></tr></table></od-doc>"#;
    let blocks = od_xml_to_blocks(xml).unwrap().0;
    let value = serde_json::to_value(&blocks[0]).unwrap();
    assert_eq!(value["headers"], json!([]));
    assert_eq!(value["rows"], json!([["A"], [""], [""]]));
    assert_eq!(
        value["grid"],
        json!({"cells":[{"row":0,"col":0,"rowSpan":3}]})
    );
    let saved = blocks_to_od_xml(&blocks);
    assert_eq!(saved.matches("<tr></tr>").count(), 2);
    assert_eq!(saved.matches("<td").count(), 1);
    assert_eq!(od_xml_to_blocks(&saved).unwrap().0, blocks);
}

#[test]
fn paragraph_only_and_offset_only_tables_do_not_require_merges() {
    let xml = r#"<od-doc>
        <table><tr><td><p>First</p><p></p><p>Third</p></td></tr></table>
        <table><tr data-grid-before="1"><td/></tr><tr data-grid-after="1"><td>B</td></tr></table>
        <table><tr><th>H</th></tr><tr><td><p>Plain</p></td></tr></table>
    </od-doc>"#;
    let blocks = od_xml_to_blocks(xml).unwrap().0;
    let value = serde_json::to_value(&blocks).unwrap();
    assert_eq!(
        value[0]["grid"],
        json!({"cells":[{"row":0,"col":0,"paragraphs":true}]})
    );
    assert_eq!(
        value[1]["grid"],
        json!({"rows":[{"row":0,"before":1},{"row":1,"after":1}]})
    );
    assert!(value[2].get("grid").is_none());
    let saved = blocks_to_od_xml(&blocks);
    assert!(saved.contains("<p>First</p><p></p><p>Third</p>"));
    assert!(saved.contains("<td>Plain</td>"));
    assert_eq!(od_xml_to_blocks(&saved).unwrap().0, blocks);
}

#[test]
fn grid_edits_survive_od_package_save_and_reopen() {
    let tmp = TempTestDir::new("table-grid");
    let path = tmp.path().join("edited.od");
    let style = preset_modern_report();
    let mut doc = simple_para_doc("grid", "Table", &style.id, "2026-12-19T00:00:00Z", "");
    doc.blocks = od_xml_to_blocks(MIXED).unwrap().0;
    let DocBlock::Table {
        rows,
        row_runs: Some(rich),
        ..
    } = &mut doc.blocks[0]
    else {
        panic!("expected a rich grid");
    };
    rows[2][1] = "Before\nAfter".into();
    rich[2][1] = vec![TextRun {
        bold: Some(true),
        ..TextRun::plain(&rows[2][1])
    }];
    write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let reopened = read_od_file(&path).unwrap();
    assert!(reopened.warnings.is_empty(), "{:?}", reopened.warnings);
    assert!(reopened
        .doc_xml
        .contains("<p><b>Before</b></p><p><b>After</b></p>"));
    assert_eq!(reopened.doc_xml, blocks_to_od_xml(&doc.blocks));
    assert_eq!(
        reopened.doc_xml,
        blocks_to_od_xml(&reopened.document.blocks)
    );
    let actual = serde_json::to_value(&reopened.document.blocks[0]).unwrap();
    assert_eq!(actual["rows"][2][1], "Before\nAfter");
    assert_eq!(
        actual["grid"],
        serde_json::to_value(&doc.blocks[0]).unwrap()["grid"]
    );
}

#[test]
fn grid_odxml_rejects_ambiguous_or_unbounded_geometry_and_paragraphs() {
    for contents in [
        r#"<tr><td colspan="1"/></tr>"#,
        r#"<tr><td rowspan="0"/></tr>"#,
        r#"<tr><td colspan="02"/></tr>"#,
        r#"<tr><td colspan="+2"/></tr>"#,
        r#"<tr><td colspan="2" colspan="3"/></tr>"#,
        r#"<tr><td colspan="65"/></tr>"#,
        r#"<tr><td rowspan="4097"/></tr>"#,
        r#"<tr data-grid-before="0"><td/></tr>"#,
        r#"<tr colspan="2"><td/></tr>"#,
        r#"<tr><td data-grid-after="1"/></tr>"#,
        r#"<tr><td rowspan="2"/></tr>"#,
        r#"<tr><td colspan="2"/></tr><tr><td/></tr>"#,
        r#"<tr><td rowspan="2"/></tr><tr><td/></tr>"#,
        r#"<tr><td/><td rowspan="2"/></tr><tr><td colspan="2"/></tr>"#,
        r#"<tr><td rowspan="2"/><td/></tr><tr data-grid-before="1"><td/></tr>"#,
        r#"<tr><td/><td rowspan="2"/></tr><tr/>"#,
        r#"<tr><td colspan="2"/></tr><thead><tr><th/><th/></tr></thead>"#,
        r#"<tr>hidden<td colspan="2"/></tr>"#,
        r#"<tr><td><p>A<br/>B</p></td></tr>"#,
        r#"<tr><td><p>A</p><br/><p>B</p></td></tr>"#,
        r#"<tr><td><p>A</p>hidden</td></tr>"#,
        r#"<tr><td>hidden<p>B</p></td></tr>"#,
        r#"<tr><td><p>A&#10;B</p></td></tr>"#,
        r#"<tr><td><b><p>A</p></b></td></tr>"#,
        r#"<tr><td><p/><p><math>x</math></p></td></tr>"#,
        r#"<tr><td><table><tr><td/></tr></table></td></tr>"#,
    ] {
        let xml = format!("<od-doc><table>{contents}</table></od-doc>");
        assert!(od_xml_to_blocks(&xml).is_err(), "{contents}");
    }
    assert!(od_xml_to_blocks(r#"<od-doc><p rowspan="2">invalid</p></od-doc>"#).is_err());
}

#[test]
fn explicit_literal_grid_survives_after_the_last_split_is_removed() {
    let source =
        r#"<od-doc><table data-grid="true"><tr><td>**literal**</td></tr></table></od-doc>"#;
    let blocks = od_xml_to_blocks(source).unwrap().0;
    let saved = blocks_to_od_xml(&blocks);
    assert!(saved.contains(r#"<table data-grid="true">"#), "{saved}");
    assert_eq!(od_xml_to_blocks(&saved).unwrap().0, blocks);
    for bad in [
        r#"<od-doc><table data-grid="true"/></od-doc>"#.to_string(),
        source.replace("true", "false"),
        source.replace("<td>", r#"<td data-grid="true">"#),
        source.replace("<tr><td>**literal**</td></tr>", ""),
        source.replace("**literal**", &"<p/>".repeat(65537)),
    ] {
        assert!(od_xml_to_blocks(&bad).is_err());
    }
}

#[test]
fn table_grid_budget_includes_continuations_and_empty_paragraphs_on_the_wire() {
    let block = |n| {
        json!({"type":"table","id":"t1","headers":[],"rows":[["\n".repeat(n)],[""]],
      "grid":{"cells":[{"row":0,"col":0,"rowSpan":2,"paragraphs":true}]}})
    };
    assert!(serde_json::from_value::<DocBlock>(block(65_534)).is_ok());
    assert!(serde_json::from_value::<DocBlock>(block(65_535)).is_err());
}
