use super::super::{compile_docx_bytes, compile_docx_with_ledger};
use super::slot_assembly_tests::{make_doc, read_docx_part};
use crate::models::DocBlock;
use crate::style_store::presets::preset_modern_report;
use serde_json::json;

fn table() -> DocBlock {
    serde_json::from_value(json!({
        "type":"table","id":"t","caption":"Measured","headers":["A\n\nB","","C","D"],
        "headerRuns":[[{"text":"A","bold":true},{"text":"\n\nB"}],[],[{"text":"C"}],[{"text":"D"}]],
        "rows":[["","","**literal**\nnext",""],["","","",""],["","Tail & end","",""]],
        "colWidths":[1.0,2.0,3.0,4.0],
        "grid":{
            "rows":[{"row":1,"after":1},{"row":2,"after":2},{"row":3,"before":1,"after":1}],
            "cells":[{"row":0,"col":0,"colSpan":2,"rowSpan":3,"paragraphs":true},{"row":3,"col":1,"colSpan":2}]
        }
    })).unwrap()
}

#[test]
fn table_grid_uses_physical_cells_across_header_and_offset_rows() {
    let style = preset_modern_report();
    let doc = make_doc(&style, vec![table()]);
    let out = compile_docx_bytes(&doc, &style).unwrap();
    let xml = read_docx_part(&out, "word/document.xml");
    let tbl = xml
        .split_once("<w:tbl>")
        .unwrap()
        .1
        .split_once("</w:tbl>")
        .unwrap()
        .0;
    assert_eq!(tbl.matches("<w:gridCol ").count(), 4);
    assert_eq!(tbl.matches("<w:tr>").count(), 4);
    assert_eq!(tbl.matches("<w:tc>").count(), 7);
    assert_eq!(tbl.matches(r#"<w:gridSpan w:val="2"/>"#).count(), 4);
    assert_eq!(tbl.matches(r#"<w:vMerge w:val="restart"/>"#).count(), 1);
    assert_eq!(tbl.matches(r#"<w:vMerge w:val="continue"/>"#).count(), 2);
    assert_eq!(tbl.matches("<w:gridBefore ").count(), 1);
    assert_eq!(tbl.matches("<w:gridAfter ").count(), 3);
    assert_eq!(tbl.matches("<w:wBefore ").count(), 1);
    assert_eq!(tbl.matches("<w:wAfter ").count(), 3);
    let widths = tbl
        .split(r#"<w:gridCol w:w=""#)
        .skip(1)
        .map(|s| s.split_once('"').unwrap().0.parse::<usize>().unwrap())
        .collect::<Vec<_>>();
    let cells = tbl
        .split("<w:tc>")
        .skip(1)
        .map(|x| x.split_once("</w:tc>").unwrap().0)
        .collect::<Vec<_>>();
    for i in [0, 3, 5] {
        assert!(cells[i].contains(&format!(r#"<w:tcW w:w="{}""#, widths[0] + widths[1])));
    }
    assert!(cells[6].contains(&format!(r#"<w:tcW w:w="{}""#, widths[1] + widths[2])));
    assert_eq!(cells[0].matches("<w:p>").count(), 3);
    assert!(cells[0].contains("<w:b/>"));
    assert_eq!(tbl.matches(">A</w:t>").count(), 1);
    assert_eq!(tbl.matches(">B</w:t>").count(), 1);
    assert!(cells[4].contains(">**literal**</w:t>"));
    assert_eq!(tbl.matches("<w:br/>").count(), 1);
    assert!(cells[6].contains("Tail &amp; end"));
}

#[test]
fn table_grid_does_not_move_adjacent_redline_anchors() {
    let style = preset_modern_report();
    let mut second = table();
    if let DocBlock::Table { id, caption, .. } = &mut second {
        *id = "second".into();
        *caption = None;
    }
    let doc = make_doc(&style, vec![table(), second]);
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    assert_eq!(ledger.spans[0].elem_range, 0..3);
    assert_eq!(ledger.spans[1].elem_range, 3..5);
    assert_eq!(ledger.spans[1].anchor_elem, Some(3));
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert_eq!(xml.matches("</w:tbl><w:p>").count(), 2);
}

#[test]
fn table_grid_compilation_rechecks_hidden_text_even_for_internal_documents() {
    let style = preset_modern_report();
    let mut invalid = table();
    if let DocBlock::Table { rows, .. } = &mut invalid {
        rows[0][0] = "hidden".into();
    }
    let doc = make_doc(&style, vec![invalid]);
    assert!(compile_docx_bytes(&doc, &style).is_err());
}
