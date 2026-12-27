use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{
    make_doc, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml,
};
use crate::docx_compiler::{
    compile_docx_bytes, compile_docx_with_ledger, compile_docx_with_sanitized_shell_and_options,
    NativeShellCompileOptions,
};
use crate::models::{DocBlock, StyleProfile};
use crate::style_store::presets::preset_modern_report;
use serde_json::json;

fn style() -> StyleProfile {
    let mut style = preset_modern_report();
    style.table.style = "zebra".into();
    style.table.repeat_header = true;
    style.table.header_bg = "#112299".into();
    style.table.zebra_bg = "#AABBCC".into();
    style.table.header_text_color = "#EEFFFF".into();
    style.typography.table_header.color = "#102030".into();
    style.typography.table_cell.font_zh = "CellFont".into();
    style.typography.table_cell.size_pt = 9.0;
    style.typography.table_cell.line_spacing_rule = "multiple".into();
    style.typography.table_cell.line_spacing_value = 1.0;
    style.table_layouts = Some(serde_json::from_value(json!([
        {
            "id":"narrow", "name":"Narrow", "columnTwips":[95,655,430,150],
            "fixed":true, "compactAfter":true, "repeatHeader":false,
            "margins":{"left":0,"right":25},
            "borders":{"top":{"size":8,"color":"auto"},"insideH":{"size":4},"insideV":{"size":0}},
            "rowDefaults":{"heightTwips":341,"cantSplit":true,"cell":{
                "margins":{"left":50,"bottom":12}, "borders":{"left":{"size":6,"color":"#FF4422"}},
                "wordWrap":false, "overflowPunct":false,"autoSpaceDE":false,"autoSpaceDN":false
            }},
            "rows":[
                {"row":0,"style":{"heightRule":"exact","cantSplit":false,"cell":{
                    "verticalAlign":"bottom","paragraphFill":"#FAFAFA","align":"justify"
                }}},
                {"row":1,"style":{"heightTwips":0,"heightRule":"auto","cell":{
                    "fill":"#C0C0C0","borders":{"top":{"size":12}},"margins":{"right":15}
                }}}
            ],
            "cells":[
                {"row":0,"col":0,"style":{"fill":"#F1F2F3","align":"right"}},
                {"row":0,"col":2,"style":{"paragraphFill":"none"}},
                {"row":1,"col":0,"style":{"margins":{"left":0},"borders":{"left":{"size":0}}}},
                {"row":1,"col":2,"style":{"fill":"none","autoSpaceDE":true}}
            ]
        },
        {"id":"weighted","name":"Weighted","widthTwips":507,"fixed":false},
        {"id":"auto","name":"Auto","widthTwips":0,"compactAfter":false},
        {"id":"tiny","name":"Tiny","widthTwips":87}
    ])).unwrap());
    style
}

fn table(id: &str, layout: &str) -> DocBlock {
    serde_json::from_value(json!({
        "type":"table", "id":id, "headers":["Head\nPart","","Item","Count"],
        "headerRuns":[[{"text":"Head\nPart"}],[],[{"text":"Item","color":"#993322"}],[{"text":"Count"}]],
        "rows":[["","","value",""],["","Tail","",""]],
        "colWidths":[1.0,4.0,2.0,3.0], "colAligns":["left","right","left","left"],
        "grid":{"layoutRef":layout,
            "rows":[{"row":1,"after":1},{"row":2,"before":1}],
            "cells":[
                {"row":0,"col":0,"colSpan":2,"rowSpan":2,"paragraphs":true},
                {"row":2,"col":1,"colSpan":2}
            ]
        }
    })).unwrap()
}

fn render(style: &StyleProfile, block: DocBlock) -> String {
    let bytes = compile_docx_bytes(&make_doc(style, vec![block]), style).unwrap();
    read_docx_part(&bytes, "word/document.xml")
}

fn inner<'a>(xml: &'a str, tag: &str) -> &'a str {
    xml.split_once(&format!("<w:{tag}>"))
        .unwrap()
        .1
        .split_once(&format!("</w:{tag}>"))
        .unwrap()
        .0
}

fn grid_widths(xml: &str) -> Vec<u16> {
    inner(xml, "tblGrid")
        .split(r#"<w:gridCol w:w=""#)
        .skip(1)
        .map(|col| col.split_once('"').unwrap().0.parse().unwrap())
        .collect()
}

#[test]
fn reusable_tables_extend_body_rules_keep_outer_edges_and_print_new_caption() {
    let mut profile = style();
    profile.table_layouts = Some(
        serde_json::from_value(json!([{
            "id":"orders","name":"Orders","widthTwips":4000,"repeatHeader":true,
            "reuse":{"columns":3,"bodyRows":2},
            "rows":[
                {"row":0,"style":{"cell":{"fill":"#135796","align":"center"}}},
                {"row":1,"style":{"heightTwips":470,"cell":{"paragraphFill":"#CAFEAB"}}},
                {"row":2,"style":{"cell":{"borders":{"bottom":{"size":18}}}}}
            ],
            "cells":[{"row":1,"col":1,"style":{"align":"right","fill":"#113377"}}]
        }]))
        .unwrap(),
    );
    let block = serde_json::from_value(json!({
        "type":"table","id":"fresh","grid":{"layoutRef":"orders"},"caption":"Current figures",
        "headers":["Item","Cost","Qty","Total"],
        "rows":[["Book","2","3","6"],["Paper","4","2","8"],["Pen","6","1","6"]]
    }))
    .unwrap();
    let xml = render(&profile, block);
    assert!(xml.find("Current figures").unwrap() < xml.find("<w:tbl>").unwrap());
    let tbl = inner(&xml, "tbl");
    assert_eq!(grid_widths(tbl), [1000, 1000, 1000, 1000]);
    assert_eq!(tbl.matches("135796").count(), 4);
    assert_eq!(tbl.matches("113377").count(), 4);
    assert_eq!(tbl.matches("CAFEAB").count(), 8);
    assert_eq!(tbl.matches(r#"w:sz="18""#).count(), 4);
    assert_eq!(tbl.matches("w:tblHeader").count(), 1);
}

#[test]
fn zero_width_cell_rules_emit_only_the_selected_word_value() {
    let mut profile = style();
    profile.table_layouts = Some(
        serde_json::from_value(json!([{
            "id":"edges", "name":"Edges",
            "borders":{"insideH":{"size":0,"suppression":"none","color":"auto"}},
            "rowDefaults":{"cell":{"borders":{"left":{"size":0,"suppression":"none"}}}},
            "rows":[{"row":1,"style":{"cell":{"borders":{"left":{"size":0,"color":"#996633"}}}}}],
            "cells":[{"row":1,"col":2,"style":{"borders":{"left":{"size":0,"suppression":"none"}}}}]
        }]))
        .unwrap(),
    );
    let xml = render(&profile, table("t", "edges"));
    let tbl = inner(&xml, "tbl");
    assert_eq!(inner(tbl, "tblBorders"), r#"<w:insideH w:val="none"/>"#);
    let cells: Vec<_> = tbl
        .split("<w:tc>")
        .skip(1)
        .map(|c| inner(c, "tcBorders"))
        .collect();
    assert_eq!(cells.len(), 7);
    for (i, edge) in cells.iter().enumerate() {
        // Only the first physical cell of the second row (a vertical
        // continuation) inherits the legacy zero-width row rule.
        let expected = if i == 3 { "nil" } else { "none" };
        assert_eq!(*edge, format!(r#"<w:left w:val="{expected}"/>"#));
    }
}

#[test]
fn named_layout_retains_narrow_offsets_spans_and_independent_row_options() {
    let xml = render(&style(), table("t", "narrow"));
    let tbl = inner(&xml, "tbl");
    assert_eq!(grid_widths(tbl), [95, 655, 430, 150]);
    assert!(tbl.contains(r#"<w:tblW w:w="0" w:type="auto"/>"#));
    assert!(tbl.contains(r#"<w:tblLayout w:type="fixed"/>"#));
    assert_eq!(tbl.matches(r#"<w:tcW w:w="750" w:type="dxa"/>"#).count(), 2);
    assert!(tbl.contains(r#"<w:tcW w:w="1085" w:type="dxa"/>"#));
    assert!(tbl.contains(r#"<w:wBefore w:w="95" w:type="dxa"/>"#));
    assert!(tbl.contains(r#"<w:wAfter w:w="150" w:type="dxa"/>"#));
    assert_eq!(
        inner(tbl, "tblCellMar"),
        r#"<w:left w:w="0" w:type="dxa"/><w:right w:w="25" w:type="dxa"/>"#
    );
    let borders = inner(tbl, "tblBorders");
    assert!(borders.contains(r#"<w:top w:val="single" w:sz="8" w:space="0" w:color="auto"/>"#));
    assert!(borders.contains(r#"<w:insideH w:val="single" w:sz="4""#));
    assert!(borders.contains(r#"<w:insideV w:val="nil"/>"#));
    assert!(!borders.contains("w:bottom"));
    assert_eq!(tbl.matches("<w:tblHeader").count(), 1);
    let rows: Vec<_> = tbl
        .split("<w:tr>")
        .skip(1)
        .map(|row| inner(row, "trPr"))
        .collect();
    assert!(rows[0].contains(r#"<w:tblHeader w:val="0"/>"#));
    assert!(rows[0].contains(r#"<w:cantSplit w:val="0"/>"#));
    assert!(rows[0].contains(r#"<w:trHeight w:val="341" w:hRule="exact"/>"#));
    assert!(rows[1].contains(r#"<w:cantSplit w:val="1"/>"#));
    assert!(rows[1].contains(r#"<w:trHeight w:val="0" w:hRule="auto"/>"#));
    assert!(rows[2].contains(r#"<w:trHeight w:val="341"/>"#));
}

#[test]
fn named_layout_formats_blank_cells_and_continuations_and_separates_fills() {
    let xml = render(&style(), table("t", "narrow"));
    let tbl = inner(&xml, "tbl");
    let cells: Vec<_> = tbl
        .split("<w:tc>")
        .skip(1)
        .map(|cell| cell.split_once("</w:tc>").unwrap().0)
        .collect();
    assert_eq!(cells.len(), 7);
    assert!(inner(cells[0], "tcPr").contains(r#"w:fill="F1F2F3""#));
    assert_eq!(cells[0].matches(r#"w:fill="FAFAFA""#).count(), 2);
    assert_eq!(cells[0].matches(r#"<w:jc w:val="right"/>"#).count(), 2);
    assert!(cells[0].contains(r#"<w:vAlign w:val="bottom"/>"#));
    assert!(cells[0].contains(r#"<w:color w:val="102030"/>"#));
    assert!(inner(cells[1], "pPr").contains(r#"<w:shd w:val="nil"/>"#));
    assert!(inner(cells[1], "pPr").contains(r#"<w:jc w:val="both"/>"#));
    assert!(inner(cells[1], "r").contains(r#"<w:color w:val="993322"/>"#));
    let continuation = inner(cells[3], "tcPr");
    assert!(continuation.contains(r#"<w:vMerge w:val="continue"/>"#));
    assert!(continuation.contains(r#"w:fill="C0C0C0""#));
    assert!(continuation.contains(r#"<w:top w:val="single" w:sz="12""#));
    assert!(continuation.contains(r#"<w:left w:val="nil"/>"#));
    assert!(!continuation.contains("FF4422"));
    let margins = inner(continuation, "tcMar");
    for (side, width) in [("left", 0), ("bottom", 12), ("right", 15)] {
        assert!(margins.contains(&format!(r#"<w:{side} w:w="{width}" w:type="dxa"/>"#)));
    }
    assert!(inner(cells[4], "tcPr").contains(r#"<w:shd w:val="nil"/>"#));
    assert!(cells[4].contains(r#"w:color="FF4422""#));
    assert!(cells[4].contains(r#"<w:autoSpaceDE w:val="1"/>"#));
    assert!(cells[5].contains(r#"<w:jc w:val="right"/>"#));
    for cell in [cells[3], cells[6]] {
        assert!(!cell.contains("<w:r>"));
        assert!(!cell.contains("<w:vAlign"));
        let p = inner(cell, "pPr");
        for flag in ["wordWrap", "overflowPunct", "autoSpaceDE", "autoSpaceDN"] {
            assert!(p.contains(&format!(r#"<w:{flag} w:val="0"/>"#)));
        }
        assert!(p.contains(r#"w:line="240" w:lineRule="auto""#));
        let mark = inner(p, "rPr");
        assert!(mark.contains(r#"w:eastAsia="CellFont""#));
        assert!(mark.contains(r#"<w:sz w:val="18"/>"#));
    }
    for legacy in ["AABBCC", "112299", "EEFFFF"] {
        assert!(!tbl.contains(legacy));
    }
}

#[test]
fn cell_end_weight_only_changes_the_final_mark_even_in_an_empty_continuation() {
    let mut style = style();
    style.typography.table_header.bold = false;
    style.typography.table_cell.bold = true;
    let original = render(&style, table("t", "narrow"));
    let rules = style.table_layouts.as_mut().unwrap()[0]
        .cells
        .as_mut()
        .unwrap();
    rules[0].style.end_mark_bold = Some(true);
    rules[2].style.end_mark_bold = Some(false);
    let changed = render(&style, table("t", "narrow"));

    fn visible_runs(xml: &str) -> Vec<&str> {
        inner(xml, "tbl")
            .split("<w:r>")
            .skip(1)
            .map(|run| run.split_once("</w:r>").unwrap().0)
            .collect()
    }
    assert_eq!(visible_runs(&original), visible_runs(&changed));
    let mut cells = inner(&changed, "tbl").split("<w:tc>").skip(1);
    let head = cells.next().unwrap();
    let (first, last) = head.split_once("</w:p>").unwrap();
    assert_eq!(
        first,
        inner(&original, "tc").split_once("</w:p>").unwrap().0
    );
    assert!(inner(last, "pPr").contains("<w:b/><w:bCs/>"));
    assert!(!inner(last, "r").contains("<w:b"));
    let continuation = cells.nth(2).unwrap();
    assert!(continuation.contains(r#"<w:vMerge w:val="continue"/>"#));
    assert!(!continuation.contains("<w:r>"));
    let mark = inner(continuation, "rPr");
    assert!(mark.contains(r#"<w:b w:val="0"/><w:bCs w:val="0"/>"#));
    assert!(mark.contains(r#"w:eastAsia="CellFont""#));
    assert!(inner(cells.next().unwrap(), "pPr").contains("<w:b/><w:bCs/>"));
}

#[test]
fn weighted_width_respects_small_totals_and_existing_unreferenced_grids() {
    let style = style();
    let weighted = render(&style, table("w", "weighted"));
    assert!(weighted.contains(r#"<w:tblW w:w="507" w:type="dxa"/>"#));
    assert!(weighted.contains(r#"<w:tblLayout w:type="autofit"/>"#));
    assert_eq!(grid_widths(&weighted), [51, 203, 101, 152]);
    let single = serde_json::from_value(json!({
        "type":"table","id":"s","headers":[],"rows":[["Small"]],"grid":{"layoutRef":"tiny"}
    }))
    .unwrap();
    assert_eq!(grid_widths(&render(&style, single)), [87]);
    let auto = render(&style, table("t", "auto"));
    assert!(auto.contains(r#"<w:tblW w:w="0" w:type="auto"/>"#));
    let tbl = inner(&auto, "tbl");
    for tag in [
        "tblLayout",
        "tblBorders",
        "tblHeader",
        "tblCellMar",
        "cantSplit",
        "trHeight",
        "tcBorders",
        "shd",
        "vAlign",
    ] {
        assert!(!tbl.contains(&format!("<w:{tag}")));
    }
    assert!(auto.contains(r#"w:after="120" w:line="240""#));
    let mut plain = table("t", "auto");
    if let DocBlock::Table {
        grid: Some(grid), ..
    } = &mut plain
    {
        grid.layout_ref = None;
    }
    let legacy = render(&style, plain.clone());
    assert_eq!(grid_widths(&legacy), grid_widths(&auto));
    assert!(legacy.contains(r#"w:fill="112299""#));
    assert!(legacy.contains(r#"w:fill="AABBCC""#));
    let mut without_layouts = style.clone();
    without_layouts.table_layouts = None;
    assert_eq!(render(&without_layouts, plain), legacy);
}

#[test]
fn compact_table_separators_preserve_caption_adjacent_and_following_redline_ranges() {
    let style = style();
    let mut captioned = table("a", "narrow");
    if let DocBlock::Table { caption, .. } = &mut captioned {
        *caption = Some("Caption".into());
    }
    let doc = make_doc(
        &style,
        vec![
            captioned,
            table("b", "narrow"),
            para_block("after", "Following"),
            table("last", "narrow"),
        ],
    );
    let (bytes, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    assert_eq!(ledger.zones.editable_range, 0..8);
    assert_eq!(ledger.spans.len(), 4);
    for (span, expected) in ledger.spans.iter().zip([0..3, 3..5, 5..6, 6..8]) {
        assert_eq!(span.anchor_elem, Some(expected.start));
        assert_eq!(span.elem_range, expected);
    }
    let xml = read_docx_part(&bytes, "word/document.xml");
    let compact = concat!(
        r#"</w:tbl><w:p><w:pPr><w:snapToGrid w:val="0"/>"#,
        r#"<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>"#,
    );
    let visible = format!("{compact}</w:pPr></w:p>");
    let hidden = format!("{compact}<w:rPr><w:vanish/></w:rPr></w:pPr></w:p>");
    assert_eq!(xml.matches(compact).count(), 3);
    assert!(xml.contains(&format!("{visible}<w:tbl>")));
    assert!(xml.contains(&format!("{hidden}<w:p>")));
    assert!(xml.contains(&format!("{visible}<w:sectPr")));
    assert_eq!(xml.matches("<w:vanish").count(), 1);
    assert!(xml.contains(">Following</w:t>"));
}

#[test]
fn compact_separator_stays_visible_before_page_and_section_breaks() {
    let style = style();
    let doc = make_doc(
        &style,
        vec![
            table("first", "narrow"),
            DocBlock::PageBreak {
                id: "page".into(),
                layout_ref: None,
            },
            para_block("next", "Next page"),
            table("second", "narrow"),
            serde_json::from_value(json!({"type":"section_break","id":"section"})).unwrap(),
            para_block("last", "Next section"),
        ],
    );
    let xml = read_docx_part(
        &compile_docx_bytes(&doc, &style).unwrap(),
        "word/document.xml",
    );
    assert_eq!(xml.matches(r#"w:line="1" w:lineRule="exact""#).count(), 2);
    assert!(!xml.contains("<w:vanish"));
}

#[test]
fn ordinary_separators_keep_their_spacing_before_text() {
    let style = style();
    let plain = serde_json::from_value(json!({
        "type":"table", "id":"plain", "headers":[], "rows":[["Value"]]
    }))
    .unwrap();
    for block in [
        plain,
        table("omitted", "weighted"),
        table("disabled", "auto"),
    ] {
        let doc = make_doc(&style, vec![block, para_block("after", "Following")]);
        let xml = read_docx_part(
            &compile_docx_bytes(&doc, &style).unwrap(),
            "word/document.xml",
        );
        assert!(xml.contains(concat!(
            r#"</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="120" w:line="240"/>"#,
            "</w:pPr></w:p><w:p>"
        )));
        assert!(!xml.contains("<w:vanish"));
    }
}

#[test]
fn inherited_cell_justification_retains_column_overrides_and_blank_mark_ink() {
    let mut style = style();
    style.typography.table_header.align = "right".into();
    style.typography.table_cell.align = "center".into();
    let table = serde_json::from_value(json!({
        "id":"t","type":"table","grid":{"layoutRef":"grid"},
        "headers":["A","B",""],"rows":[["x","y","z"]],"colAligns":["right"]
    }))
    .unwrap();
    let doc = make_doc(&style, vec![table]);
    for inherited in [true, false] {
        style.table_layouts = Some(
            serde_json::from_value(json!([{
                "id":"grid","name":"Grid","inheritAlignment":true,
                "inheritCellAlignment":inherited,"autoTextColor":true,
                "cells":[
                    {"row":0,"col":0,"style":{"align":"left"}},
                    {"row":0,"col":2,"style":{"fill":"#222222"}}
                ]
            }]))
            .unwrap(),
        );
        let bytes = compile_docx_bytes(&doc, &style).unwrap();
        let xml = read_docx_part(&bytes, "word/document.xml");
        let cells: Vec<_> = xml
            .split("<w:tc>")
            .skip(1)
            .map(|c| inner(c, "pPr"))
            .collect();
        assert_eq!(cells.len(), 6);
        assert!(cells[0].contains(r#"<w:jc w:val="left"/>"#));
        assert_eq!(cells[1].contains(r#"<w:jc w:val="right"/>"#), !inherited);
        assert_eq!(cells[2].contains("<w:jc "), !inherited);
        assert!(cells[2].contains(r#"<w:color w:val="FFFFFF"/>"#));
        assert!(cells[0].contains(r#"<w:color w:val="000000"/>"#));
        assert!(cells[3].contains(r#"<w:jc w:val="right"/>"#));
        assert_eq!(cells[4].contains(r#"<w:jc w:val="center"/>"#), !inherited);
    }
}

#[test]
fn named_cell_spacing_merges_role_defaults_once_and_respects_native_inheritance() {
    use crate::docx_compiler::table_layout::write_cell_paragraph;
    use crate::ooxml::xml_writer::{finish_writer, new_writer};
    let style = style();
    let cell = serde_json::from_value(json!({"beforeTwips":0})).unwrap();
    for mapped in [true, false] {
        let role = (!mapped).then_some(&style.typography.table_cell);
        let mut w = new_writer();
        write_cell_paragraph(&mut w, &cell, role, None, true, Some("#000000"), false).unwrap();
        let xml = String::from_utf8(finish_writer(w).unwrap()).unwrap();
        assert!(!xml.contains("<w:jc"));
        assert_eq!(xml.matches("<w:color ").count(), 1);
        assert!(xml.contains(r#"<w:color w:val="000000"/>"#));
        assert_eq!(xml.contains("<w:rFonts"), !mapped);
        assert_eq!(xml.matches("<w:spacing ").count(), 1);
        assert!(xml.contains(r#"w:before="0""#));
        assert_eq!(xml.contains("w:after="), !mapped);
        assert_eq!(xml.contains(r#"w:line="240" w:lineRule="auto""#), !mapped);
    }
}

#[test]
fn named_layout_keeps_native_table_bindings_and_manual_unbound_typography() {
    let source = wrap_document_xml("<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p><w:sectPr/>");
    let styles = std::str::from_utf8(minimal_styles_xml()).unwrap().replace(
        "</w:styles>",
        r#"<w:style w:type="table" w:styleId="Grid"><w:name w:val="Sample"/></w:style></w:styles>"#,
    );
    let raw = write_test_dotx(&[
        ("word/document.xml", source.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ]);
    let mut style = style();
    style.typography.table_header.bold = false;
    let rules = style.table_layouts.as_mut().unwrap()[0]
        .cells
        .as_mut()
        .unwrap();
    rules[0].style.end_mark_bold = Some(true);
    rules[0].style.mark = Some(crate::models::RunTypography {
        highlight: Some(crate::models::RunHighlight::None),
        ..Default::default()
    });
    rules[1].style.end_mark_bold = Some(false);
    let (clean, _) = crate::docx_inspector::import_or_refresh_dotx_package(
        &raw, &style, "Test", None, None, None,
    )
    .unwrap();
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&clean).unwrap();
    let heading = serde_json::from_value(json!({
        "type":"heading","id":"h","text":"Next topic","level":1
    }))
    .unwrap();
    let doc = make_doc(&style, vec![table("t", "narrow"), heading]);
    for mapped in [false, true] {
        let meta = shell.existing_meta.as_mut().unwrap();
        meta.profile = style.clone();
        meta.role_map.table = mapped.then(|| "Grid".into());
        let out = compile_docx_with_sanitized_shell_and_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        let xml = read_docx_part(&out, "word/document.xml");
        let tbl = inner(&xml, "tbl");
        assert_eq!(tbl.contains(r#"<w:tblStyle w:val="Grid"/>"#), mapped);
        assert_eq!(tbl.contains(r#"w:eastAsia="CellFont""#), !mapped);
        assert_eq!(tbl.contains("<w:spacing"), !mapped);
        assert!(tbl.contains(r#"w:fill="F1F2F3""#));
        assert!(tbl.contains(r#"w:fill="FAFAFA""#));
        assert!(tbl.contains(r#"<w:color w:val="993322"/>"#));
        assert!(tbl.contains(r#"<w:wordWrap w:val="0"/>"#));
        assert_eq!(grid_widths(tbl), [95, 655, 430, 150]);
        let (first, last) = inner(tbl, "tc").split_once("</w:p>").unwrap();
        assert_eq!(inner(first, "pPr").contains("<w:rPr>"), !mapped);
        assert!(inner(last, "pPr").contains("<w:b/><w:bCs/>"));
        let reset = r#"<w:highlight w:val="none"/>"#;
        assert_eq!(tbl.matches(reset).count(), 1);
        assert!(inner(last, "pPr").contains(reset));
        assert!(!inner(last, "r").contains("<w:b/>"));
        let next = tbl.split_once("</w:tc>").unwrap().1;
        assert!(inner(next, "pPr").contains(r#"<w:b w:val="0"/><w:bCs w:val="0"/>"#));
        assert!(!inner(next, "r").contains("<w:bCs"));
        let (_, tail) = xml.split_once("</w:tbl>").unwrap();
        let (separator, heading) = tail.split_once("</w:p>").unwrap();
        assert!(separator.ends_with("<w:rPr><w:vanish/></w:rPr></w:pPr>"));
        assert!(heading.contains("Next topic"));
        assert_eq!(xml.matches("<w:vanish").count(), 1);
    }
}

#[test]
fn compiler_rejects_unresolved_or_incompatible_layout_references() {
    let mut style = style();
    let mut incompatible = table("x", "narrow");
    if let DocBlock::Table {
        headers,
        header_runs,
        rows,
        grid,
        ..
    } = &mut incompatible
    {
        headers.truncate(1);
        *header_runs = None;
        rows.clear();
        let grid = grid.as_mut().unwrap();
        grid.rows.clear();
        grid.cells.clear();
    }
    for block in [table("t", "missing"), incompatible] {
        assert!(compile_docx_bytes(&make_doc(&style, vec![block]), &style).is_err());
    }
    style.table_layouts.as_mut().unwrap()[0].width_twips = Some(32_000);
    let doc = make_doc(&style, vec![table("t", "weighted")]);
    assert!(compile_docx_bytes(&doc, &style).is_err());
}
