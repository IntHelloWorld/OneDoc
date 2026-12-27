use super::*;
use crate::models::TableGrid;
use serde_json::{json, Value};

fn layout(body: Value) -> Value {
    let mut entry = json!({"id":"rules-1","name":"Rules"});
    entry
        .as_object_mut()
        .unwrap()
        .extend(body.as_object().unwrap().clone());
    entry
}

#[test]
fn border_suppression_is_a_zero_width_edge_override_only() {
    let none = json!({"size":0, "suppression":"none"});
    let legacy = json!({"size":0, "color":"#000000"});
    let source = json!([layout(json!({
        "borders":{"insideH":none, "insideV":legacy},
        "rowDefaults":{"cell":{"borders":{"top":none, "bottom":legacy}}},
        "rows":[{"row":1,"style":{"cell":{"borders":{"top":legacy, "bottom":none}}}}],
        "cells":[{"row":1,"col":0,"style":{"borders":{"bottom":{"size":4}}}}]
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    let edges = |row, col| layouts[0].cell_style(row, col).borders.unwrap();
    assert_eq!(edges(0, 0).top.unwrap().word_value().unwrap(), "none");
    assert_eq!(edges(1, 0).top.unwrap().word_value().unwrap(), "nil");
    assert_eq!(edges(1, 1).bottom.unwrap().word_value().unwrap(), "none");
    assert_eq!(edges(1, 0).bottom.unwrap().word_value().unwrap(), "single");
    for invalid in [
        json!({"size":0, "suppression":null}),
        json!({"size":0, "suppression":false}),
        json!({"size":0, "suppression":{"none":null}}),
        json!({"size":0, "suppression":"nil"}),
        json!({"size":0, "suppression":"None"}),
        json!({"size":2, "suppression":"none"}),
        json!({"suppression":"none"}),
    ] {
        for settings in [
            json!({"borders":{"insideH":invalid}}),
            json!({"rowDefaults":{"cell":{"borders":{"bottom":invalid}}}}),
            json!({"cells":[{"row":0,"col":0,"style":{"borders":{"left":invalid}}}]}),
        ] {
            let input = json!([layout(settings)]);
            assert!(deserialize_layouts(&input).is_err(), "{input}");
            assert!(parse_table_layout_override(&input).is_err(), "{input}");
        }
    }
}

#[test]
fn placement_indent_and_cell_marks_are_strict_optional_records() {
    let source = json!([layout(json!({
        "indentTwips":31680,
        "rowDefaults":{"placement":"right","cell":{"mark":{"ascii":"Base","sizeHalfPt":28}}},
        "rows":[{"row":1,"style":{"placement":"center"}}],
        "cells":[{"row":1,"col":0,"style":{"mark":{"eastAsia":"Other"}}}]
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    let style = &layouts[0];
    assert_eq!(style.row_style(0).placement.as_deref(), Some("right"));
    assert_eq!(style.row_style(1).placement.as_deref(), Some("center"));
    assert_eq!(style.cell_style(1, 1).mark.unwrap().size_half_pt, Some(28));
    assert_eq!(style.cell_style(1, 0).mark.unwrap().size_half_pt, None);
    for extra in [
        json!({"indentTwips":null}),
        json!({"indentTwips":-1}),
        json!({"indentTwips":31681}),
        json!({"rowDefaults":{"placement":null}}),
        json!({"rowDefaults":{"placement":"justify"}}),
        json!({"rowDefaults":{"cell":{"mark":null}}}),
        json!({"rowDefaults":{"cell":{"mark":{}}}}),
        json!({"rowDefaults":{"cell":{"mark":{"ascii":"A,B"}}}}),
        json!({"rowDefaults":{"cell":{"mark":{"sizeHalfPt":401}}}}),
        json!({"rowDefaults":{"cell":{"mark":{"text":"not formatting"}}}}),
    ] {
        assert!(deserialize_layouts(&json!([layout(extra)])).is_err());
    }
}

#[test]
fn preferred_cell_widths_require_an_unmerged_rectangular_fixed_grid() {
    let source = json!([layout(json!({
        "columnTwips":[500,500],"preferredCellTwips":[400,600],"fixed":true
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    for extra in [
        json!({"columnTwips":null}),
        json!({"inheritAlignment":null}),
        json!({"inheritCellAlignment":null}),
        json!({"inheritCellAlignment":"false"}),
        json!({"autoTextColor":"true"}),
        json!({"fixed":false}),
        json!({"widthTwips":1100}),
        json!({"preferredCellTwips":[500,500]}),
        json!({"preferredCellTwips":[400,601]}),
        json!({"preferredCellTwips":[1000]}),
        json!({"preferredCellTwips":[0,1000]}),
        json!({"preferredCellTwips":null}),
        json!({"preferredCellTwips":[400,600.1]}),
    ] {
        let mut bad = source.clone();
        bad[0]
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(deserialize_layouts(&bad).is_err());
    }
    for extra in [
        json!({"rows":[{"row":1,"before":1}]}),
        json!({"cells":[{"row":0,"col":0,"colSpan":2}]}),
        json!({"cells":[{"row":0,"col":0,"rowSpan":2}]}),
    ] {
        let mut grid = extra;
        grid["layoutRef"] = json!("rules-1");
        let grid: TableGrid = serde_json::from_value(grid).unwrap();
        assert!(resolve_table_layout(Some(&layouts), &grid, 2).is_err());
    }
}

#[test]
fn cell_spacing_inherits_each_property_and_rejects_bad_wire_values() {
    let source = json!([layout(json!({
        "rowDefaults":{"cell":{"beforeTwips":10,"afterTwips":31680,"line":{"rule":"auto","value":300}}},
        "rows":[{"row":1,"style":{"cell":{"beforeTwips":0}}}],
        "cells":[{"row":1,"col":0,"style":{"line":{"rule":"exact","value":560}}}]
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    assert_eq!(
        serde_json::to_value(layouts[0].cell_style(1, 0)).unwrap(),
        json!({"beforeTwips":0,"afterTwips":31680,"line":{"rule":"exact","value":560}})
    );
    for bad in [
        json!({"beforeTwips":null}),
        json!({"afterTwips":-1}),
        json!({"afterTwips":31681}),
        json!({"line":null}),
        json!({"line":["exact",560]}),
        json!({"line":{"rule":"exact"}}),
        json!({"line":{"rule":"auto","value":0}}),
        json!({"line":{"rule":"exact","value":31681}}),
        json!({"line":{"rule":"other","value":1}}),
        json!({"line":{"rule":"auto","value":1,"raw":true}}),
    ] {
        let input = json!([layout(json!({"rowDefaults":{"cell":bad}}))]);
        assert!(deserialize_layouts(&input).is_err(), "{bad}");
    }
}

#[test]
fn reusable_layout_round_trip_rejects_data_and_invalid_formatting() {
    let source = json!([layout(json!({
        "columnTwips":[200,400], "reuse":{"bodyRows":2,"columns":2,"runs":[
            {"row":0,"col":1,"bold":false,"typography":{"sizeHalfPt":23}},
            {"row":2,"col":0,"color":"#123456"}
        ]}
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    for extra in [
        json!({"text":"SECRET"}),
        json!({"fieldRef":"old"}),
        json!({"id":"cell"}),
        json!({"src":"assets/private"}),
        json!({"typography":{"text":"SECRET"}}),
        json!({"color":"abc"}),
        json!({"row":3}),
        json!({"bold":null}),
        json!({"col":2}),
    ] {
        let mut bad = source.clone();
        bad[0]["reuse"]["runs"][0]
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(deserialize_layouts(&bad).is_err(), "{extra}");
    }
    for invalid in [
        json!(null),
        json!([2, 2]),
        json!({"columns":3,"bodyRows":2}),
        json!({"columns":2,"bodyRows":4096}),
        json!({"columns":2,"bodyRows":2,"runs":[]}),
        json!({"columns":2,"bodyRows":2,"runs":[{"row":0,"col":1}]}),
        json!({"columns":2,"bodyRows":2,"runs":[[0,0,true]]}),
    ] {
        let mut bad = source.clone();
        bad[0]["reuse"] = invalid;
        assert!(deserialize_layouts(&bad).is_err(), "{bad}");
    }
}

#[test]
fn table_layout_cascade_keeps_zeroes_false_flags_and_independent_fills() {
    let source = json!([layout(json!({
        "widthTwips":0, "columnTwips":[1,31679], "fixed":false, "repeatHeader":false,
        "compactAfter":true, "margins":{"right":0}, "borders":{"insideH":{"size":0}},
        "rowDefaults":{
            "heightTwips":31680, "heightRule":"atLeast", "cantSplit":true,
            "cell":{
                "margins":{"top":5,"right":10},
                "borders":{"left":{"size":96,"color":"#ff0000"},"right":{"size":2}},
                "fill":"#ffffff", "paragraphFill":"#ABCD12", "verticalAlign":"center",
                "align":"justify", "wordWrap":true,"autoSpaceDE":true, "overflowPunct":false
            }
        },
        "rows":[{"row":2,"style":{"heightTwips":0, "cantSplit":false,"cell":{
            "margins":{"right":0,"bottom":8},"borders":{"left":{"size":0}},
            "paragraphFill":"none","align":"left","autoSpaceDN":false
        }}}],
        "cells":[
            {"row":2,"col":0,"style":{
                "margins":{"top":0},"borders":{"top":{"size":8,"color":"auto"}},
                "fill":"none","wordWrap":false,"autoSpaceDE":false
            }},
            {"row":4095,"col":63,"style":{"fill":"#000000"}}
        ]
    }))]);
    let items = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&items).unwrap(), source);
    let item = &items[0];
    assert_eq!(item.row_style(1).height_twips, Some(31680));
    let row = item.row_style(2);
    assert_eq!(row.height_twips, Some(0));
    assert_eq!(row.height_rule.as_deref(), Some("atLeast"));
    assert_eq!(row.cant_split, Some(false));
    assert_eq!(item.cell_style(2, 1).fill.as_deref(), Some("#ffffff"));
    assert_eq!(
        item.cell_style(1, 0).paragraph_fill.as_deref(),
        Some("#ABCD12")
    );
    assert_eq!(
        serde_json::to_value(item.cell_style(2, 0)).unwrap(),
        json!({
            "margins":{"top":0,"right":0,"bottom":8},
            "borders":{"top":{"size":8,"color":"auto"},"left":{"size":0},"right":{"size":2}},
            "fill":"none","paragraphFill":"none","verticalAlign":"center","align":"left",
            "wordWrap":false,"autoSpaceDE":false,"autoSpaceDN":false,"overflowPunct":false
        })
    );
}

#[test]
fn cell_end_mark_weight_inherits_until_explicitly_set_or_cleared() {
    let source = json!([layout(json!({
        "rowDefaults":{"cell":{"endMarkBold":true}},
        "rows":[{"row":1,"style":{"cell":{"endMarkBold":false}}}],
        "cells":[
            {"row":0,"col":0,"style":{"endMarkBold":false}},
            {"row":1,"col":0,"style":{"endMarkBold":true}},
            {"row":1,"col":1,"style":{"align":"left"}}
        ]
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    let grid = &layouts[0];
    assert_eq!(grid.cell_style(0, 1).end_mark_bold, Some(true));
    assert_eq!(grid.cell_style(0, 0).end_mark_bold, Some(false));
    assert_eq!(grid.cell_style(1, 0).end_mark_bold, Some(true));
    assert_eq!(grid.cell_style(1, 1).end_mark_bold, Some(false));
    assert_eq!(TableLayout::default().cell_style(0, 0).end_mark_bold, None);
}

#[test]
fn cell_end_mark_italic_overrides_do_not_change_the_script_settings() {
    let source = json!([layout(json!({
        "rowDefaults":{"cell":{"endMarkItalic":true,"mark":{"italicCs":"off","boldCs":"inherit"}}},
        "rows":[{"row":1,"style":{"cell":{"endMarkItalic":false}}}],
        "cells":[{"row":1,"col":0,"style":{"endMarkItalic":true}}]
    }))]);
    let layouts = deserialize_layouts(&source).unwrap().unwrap();
    assert_eq!(serde_json::to_value(&layouts).unwrap(), source);
    let grid = &layouts[0];
    assert_eq!(grid.cell_style(0, 0).end_mark_italic, Some(true));
    assert_eq!(grid.cell_style(1, 0).end_mark_italic, Some(true));
    assert_eq!(grid.cell_style(1, 1).end_mark_italic, Some(false));
    assert_eq!(grid.cell_style(1, 1).mark, grid.cell_style(0, 0).mark);
    assert_eq!(
        TableLayout::default().cell_style(0, 0).end_mark_italic,
        None
    );
}

#[test]
fn table_layout_definitions_reject_ambiguous_or_unsafe_records() {
    let invalid = [
        json!({}),
        json!({"id":"bad id","widthTwips":5}),
        json!({"id":"a".repeat(65),"fixed":true}),
        json!({"name":"\u{feff}Title","fixed":true}),
        json!({"name":"Title ","fixed":true}),
        json!({"name":"Ta\nble","fixed":true}),
        json!({"name":"x".repeat(65),"fixed":true}),
        json!({"widthTwips":-1}),
        json!({"widthTwips":31681}),
        json!({"widthTwips":1.5}),
        json!({"columnTwips":[]}),
        json!({"columnTwips":[0]}),
        json!({"columnTwips":[31680,1]}),
        json!({"columnTwips":vec![10;65]}),
        json!({"fixed":0}),
        json!({"compactAfter":null}),
        json!({"margins":{}}),
        json!({"margins":{"top":null}}),
        json!({"margins":{"bottom":31681}}),
        json!({"margins":[1,2,3,4]}),
        json!({"borders":{}}),
        json!({"borders":{"left":{}}}),
        json!({"borders":{"insideH":{"size":1}}}),
        json!({"borders":{"top":{"size":97}}}),
        json!({"borders":{"right":{"size":3,"color":"none"}}}),
        json!({"borders":{"bottom":[2]}}),
        json!({"rowDefaults":{}}),
        json!({"rowDefaults":{"heightTwips":31681}}),
        json!({"rowDefaults":{"heightRule":"default"}}),
        json!({"rowDefaults":{"cell":{}}}),
        json!({"rowDefaults":{"cell":{"fill":"auto"}}}),
        json!({"rowDefaults":{"cell":{"paragraphFill":"#012"}}}),
        json!({"rowDefaults":{"cell":{"verticalAlign":"middle"}}}),
        json!({"rowDefaults":{"cell":{"align":"auto"}}}),
        json!({"rowDefaults":{"cell":{"autoSpaceDe":true}}}),
        json!({"rowDefaults":{"cell":{"wordWrap":null}}}),
        json!({"rowDefaults":{"cell":{"endMarkBold":null,"align":"left"}}}),
        json!({"rowDefaults":{"cell":{"endMarkItalic":null,"align":"left"}}}),
        json!({"rows":[{"row":0,"style":{"cell":{"endMarkItalic":0}}}]}),
        json!({"cells":[{"row":0,"col":0,"style":{"endMarkItalic":"true"}}]}),
        json!({"rowDefaults":{"cell":{"mark":{"italicCs":"2"}}}}),
        json!({"rowDefaults":{"cell":{"mark":{"boldCs":null}}}}),
        json!({"rows":[{"row":0,"style":{"cell":{"endMarkBold":1}}}]}),
        json!({"cells":[{"row":0,"col":0,"style":{"endMarkBold":"false"}}]}),
        json!({"rowDefaults":{"cell":{"borders":{"insideV":{"size":4}}}}}),
        json!({"rows":[]}),
        json!({"rows":[{"row":4096,"style":{"cantSplit":false}}]}),
        json!({"rows":[{"row":0,"style":{}}]}),
        json!({"rows":[[0,{"cantSplit":true}]]}),
        json!({"cells":[]}),
        json!({"cells":[{"row":0,"col":64,"style":{"fill":"none"}}]}),
        json!({"cells":[{"row":0,"col":0,"style":{"xml":"<w:shd/>"}}]}),
        json!({"cells":[{"row":0,"col":0,"style":{"align":"left"}},{"row":0,"col":0,"style":{"align":"right"}}]}),
        json!({"rows":[{"row":1,"style":{"heightTwips":1}},{"row":0,"style":{"heightTwips":0}}]}),
        json!({"xml":"<w:tblPr/>","fixed":true}),
    ];
    for body in invalid {
        let source = json!([layout(body)]);
        assert!(deserialize_layouts(&source).is_err(), "{source}");
    }
    let item = layout(json!({"widthTwips":0}));
    for source in [
        json!(null),
        json!([]),
        json!([item, item]),
        json!([["id", "Name", 0]]),
    ] {
        assert!(deserialize_layouts(&source).is_err(), "{source}");
    }
}

#[test]
fn table_layout_enforces_counts_and_resolves_only_explicit_grid_references() {
    let mut entries: Vec<_> = (0..32)
        .map(|n| layout(json!({"id":n.to_string(),"widthTwips":1})))
        .collect();
    let layouts = deserialize_layouts(&json!(entries)).unwrap().unwrap();
    entries.push(layout(json!({"id":"extra","fixed":true})));
    assert!(deserialize_layouts(&json!(entries)).is_err());
    let grid = TableGrid::default();
    assert!(resolve_table_layout(Some(&layouts), &grid, 2)
        .unwrap()
        .is_none());
    let selected = TableGrid {
        layout_ref: Some("1".into()),
        ..Default::default()
    };
    assert!(resolve_table_layout(None, &selected, 1).is_err());
    assert!(resolve_table_layout(Some(&layouts), &selected, 2).is_err());
    assert_eq!(
        resolve_table_layout(Some(&layouts), &selected, 1).unwrap(),
        Some(&layouts[1])
    );

    let mut cells: Vec<_> = (0..4097)
        .map(|n| json!({"row":n/64,"col":n%64,"style":{"fill":"none"}}))
        .collect();
    let mut source = json!([layout(json!({"cells":cells}))]);
    assert!(deserialize_layouts(&source).is_err());
    cells.pop();
    source[0]["cells"] = json!(cells);
    assert!(deserialize_layouts(&source).is_ok());
}
