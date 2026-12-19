use super::super::*;
use super::helpers::write_synthetic_docx;
use crate::models::{
    DocBlock, DotxRoleMap, TableSlot, MAX_TABLE_GRID_PARAGRAPHS, MAX_TABLE_GRID_SLOTS,
};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use serde_json::json;

fn document(body: &str) -> String {
    format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>{body}</w:body></w:document>"#
    )
}

const GRID: &str = r#"<w:tbl>
    <w:tblGrid><w:gridCol w:w="300"/><w:gridCol w:w="700"/><w:gridCol w:w="500"/><w:gridCol w:w="800"/></w:tblGrid>
    <w:tr>
        <w:tc><w:p><w:r><w:t>Left</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>
            <w:p><w:r><w:rPr><w:b/><w:spacing w:val="-3"/><w:vertAlign w:val="superscript"/><w:rPrChange w:id="4"><w:rPr><w:spacing w:val="42"/><w:vertAlign w:val="baseline"/></w:rPr></w:rPrChange></w:rPr><w:t>Title</w:t></w:r></w:p>
            <w:p/><w:p><w:r><w:t>Subtitle</w:t></w:r></w:p>
        </w:tc>
        <w:tc><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
        <w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="1"/></w:trPr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>
    </w:tr>
    <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:u w:val="single"/><w:color w:val="123456"/></w:rPr>
            <w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:vMerge w:val="continue"/><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> End </w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>
            <w:p/><w:p><w:r><w:t>Last</w:t></w:r></w:p><w:p/>
        </w:tc>
    </w:tr>
</w:tbl>"#;

#[test]
fn table_grid_import_preserves_physical_chain_offsets_rich_runs_and_blank_paragraphs() {
    let tmp = TempTestDir::new("word-grid");
    let path = tmp.path().join("grid.docx");
    write_synthetic_docx(&path, &[("word/document.xml", &document(GRID))]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        headers,
        rows,
        header_runs,
        row_runs,
        col_widths,
        grid: Some(grid),
        ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected one editable table");
    };
    assert_eq!(headers, &["Left", "Title\n\nSubtitle", "", "Right"]);
    assert_eq!(rows[0], ["", "", "", ""]);
    assert_eq!(rows[1], ["A\tB\nC", "", "", " End "]);
    assert_eq!(rows[2], ["", "", "\nLast\n", ""]);
    assert_eq!(col_widths.as_deref().unwrap(), [300., 700., 500., 800.]);
    assert_eq!(
        serde_json::to_value(grid).unwrap(),
        json!({
            "rows":[{"row":1,"before":1,"after":1}],
            "cells":[
                {"row":0,"col":1,"colSpan":2,"rowSpan":3,"paragraphs":true},
                {"row":3,"col":0,"colSpan":2},
                {"row":3,"col":2,"colSpan":2,"paragraphs":true}
            ]
        })
    );
    assert_eq!(header_runs.as_ref().unwrap()[1][0].bold, Some(true));
    assert_eq!(header_runs.as_ref().unwrap()[1][0].superscript, Some(true));
    assert_eq!(
        header_runs.as_ref().unwrap()[1].last().unwrap().superscript,
        None
    );
    assert_eq!(
        header_runs.as_ref().unwrap()[1][0]
            .typography
            .as_ref()
            .unwrap()
            .spacing_twips,
        Some(-3)
    );
    assert!(header_runs.as_ref().unwrap()[1]
        .last()
        .unwrap()
        .typography
        .is_none());
    let rich = row_runs.as_ref().unwrap();
    assert!(rich[0].iter().all(Vec::is_empty));
    assert_eq!(rich[1][0][0].underline, Some(true));
    assert_eq!(rich[1][0][0].color.as_deref(), Some("#123456"));
    assert_eq!(rich[1][3][0].italic, Some(true));

    let layout = grid
        .expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())
        .unwrap();
    let count = layout
        .iter()
        .flat_map(|r| &r.slots)
        .filter(|s| matches!(s, TableSlot::Origin { .. } | TableSlot::Continuation { .. }))
        .count();
    assert_eq!(count, GRID.matches("<w:tc>").count());
    assert_eq!(layout[2].slots[1], TableSlot::Continuation { col_span: 2 });
}

#[test]
fn direct_import_rejects_missing_misaligned_or_nonempty_vertical_continuations() {
    let tmp = TempTestDir::new("bad-vertical-merge");
    let path = tmp.path().join("bad.docx");
    let start = r#"<w:vMerge w:val="restart"/>"#;
    for bad in [
        GRID.replace(start, ""),
        GRID.replace("<w:vMerge/>", ""),
        GRID.replace("<w:vMerge/>", r#"<w:vMerge w:val="bogus"/>"#),
        GRID.replace("<w:vMerge/>", "<w:vMerge/><w:vMerge/>"),
        GRID.replace(
            "<w:vMerge/></w:tcPr><w:p/>",
            "<w:vMerge/></w:tcPr><w:p><w:r><w:t>hidden</w:t></w:r></w:p>",
        ),
        GRID.replace(
            "<w:vMerge/></w:tcPr><w:p/>",
            "<w:vMerge/></w:tcPr><w:p><w:r><w:noBreakHyphen/></w:r></w:p>",
        ),
        GRID.replace(
            "<w:vMerge/></w:tcPr><w:p/>",
            "<w:vMerge/></w:tcPr><w:p><w:r><w:softHyphen/></w:r></w:p>",
        ),
        GRID.replace(
            "<w:vMerge/></w:tcPr><w:p/>",
            "<w:vMerge/></w:tcPr><w:p/><w:p/>",
        ),
        GRID.replace(
            r#"<w:gridSpan w:val="2"/><w:vMerge/>"#,
            "<w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr>",
        ),
        GRID.replace(
            r#"<w:gridBefore w:val="1"/><w:gridAfter w:val="1"/>"#,
            r#"<w:gridAfter w:val="2"/>"#,
        ),
    ] {
        write_synthetic_docx(&path, &[("word/document.xml", &document(&bad))]);
        assert!(
            import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn editable_grid_rejects_invalid_counts_unsupported_objects_and_mixed_breaks() {
    let tmp = TempTestDir::new("bad-word-grid");
    let path = tmp.path().join("bad.docx");
    for bad in [
        GRID.replace(r#"<w:gridCol w:w="800"/>"#, ""),
        GRID.replace(r#"<w:gridSpan w:val="2"/>"#, "<w:gridSpan/>"),
        GRID.replace(r#"<w:gridSpan w:val="2"/>"#, r#"<w:gridSpan w:val="0"/>"#),
        GRID.replace(r#"<w:gridSpan w:val="2"/>"#, r#"<w:gridSpan w:val="65"/>"#),
        GRID.replace(
            r#"<w:gridBefore w:val="1"/>"#,
            r#"<w:gridBefore w:val="-1"/>"#,
        ),
        GRID.replace(r#"<w:gridBefore w:val="1"/>"#, ""),
        GRID.replace("<w:tcPr>", "<w:tcPr><w:hMerge/>"),
        GRID.replace(
            "<w:vMerge/></w:tcPr>",
            "<w:vMerge/></w:tcPr><w:t>hidden</w:t>",
        ),
        GRID.replace(
            "<w:tr>",
            r#"<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr></w:tr><w:tr>"#,
        ),
        GRID.replace("<w:t>Title</w:t>", "<w:t>Title</w:t><w:br/>"),
        GRID.replace("<w:t>Left</w:t>", "<w:drawing/>"),
        GRID.replace(
            "<w:t>Left</w:t>",
            "<w:t>Left</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p><w:r>",
        ),
    ] {
        write_synthetic_docx(&path, &[("word/document.xml", &document(&bad))]);
        assert!(
            import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn studio_reports_an_unsupported_grid_at_its_own_anchor_without_moving_the_next_table() {
    let tmp = TempTestDir::new("word-grid-review");
    let path = tmp.path().join("review.docx");
    let bad = GRID.replace(r#"<w:vMerge w:val="restart"/>"#, "");
    let xml = document(&format!(
        "<w:p/>{bad}{GRID}<w:p><w:r><w:t>After</w:t></w:r></w:p>"
    ));
    write_synthetic_docx(&path, &[("word/document.xml", &xml)]);
    let report = inspect_docx_conversion_losses(
        path.to_str().unwrap(),
        &preset_modern_report(),
        &DotxRoleMap::default(),
        Some(2),
    )
    .unwrap();
    let warning = report
        .diagnostics
        .iter()
        .find(|d| d.code == "UNSUPPORTED_TABLE_GRID")
        .unwrap();
    assert_eq!(warning.severity, "warning");
    assert!(warning.message.contains("未导入"));
    assert_eq!(warning.source_bookmark.as_deref(), Some("odp1"));
    assert!(warning.block_id.is_none());
    let ok = report
        .diagnostics
        .iter()
        .find(|d| d.code == "TABLE_GRID_IMPORTED")
        .unwrap();
    assert_eq!(ok.severity, "info");
    assert_eq!(ok.source_bookmark.as_deref(), Some("odp2"));
    assert!(!report
        .diagnostics
        .iter()
        .any(|d| d.code == "UNEVEN_TABLE_COLUMNS"));
    assert!(report
        .anchor_mappings
        .iter()
        .any(|m| m.source_anchor_id == "odp2" && !m.is_prefix_fixed && m.block_type == "table"));
    assert!(report
        .anchor_mappings
        .iter()
        .any(|m| m.source_anchor_id == "odp3" && m.block_type == "paragraph"));
    assert_eq!(
        report
            .doc
            .blocks
            .iter()
            .filter(|b| matches!(b, DocBlock::Table { grid: Some(_), .. }))
            .count(),
        1
    );
}

#[test]
fn simple_tables_keep_the_original_plain_text_and_ragged_row_behavior() {
    let tmp = TempTestDir::new("plain-table");
    let path = tmp.path().join("simple.docx");
    let xml = document(
        r#"<w:tbl><w:tr>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t> Header </w:t></w:r></w:p></w:tc>
        <w:tc><w:p/></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
    );
    write_synthetic_docx(&path, &[("word/document.xml", &xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        headers,
        rows,
        grid: None,
        header_runs: None,
        ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected one plain table");
    };
    assert_eq!(headers, &["Header", ""]);
    assert_eq!(rows[0], ["A", ""]);
}

#[test]
fn table_hyphens_keep_their_positions_in_plain_and_formatted_runs() {
    let tmp = TempTestDir::new("word-cell-hyphens");
    let path = tmp.path().join("hyphens.docx");
    let text = "<w:t>Pre</w:t><w:noBreakHyphen/><w:t>fix</w:t><w:softHyphen/><w:t>ed</w:t>";
    let grid = GRID.replace("<w:t>Title</w:t>", text);
    let body =
        format!("<w:tbl><w:tr><w:tc><w:p><w:r>{text}</w:r></w:p></w:tc></w:tr></w:tbl>{grid}");
    write_synthetic_docx(&path, &[("word/document.xml", &document(&body))]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        headers: plain,
        grid: None,
        ..
    }, DocBlock::Table {
        headers,
        header_runs: Some(rich),
        ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected simple and grid tables");
    };
    let expected = "Pre\u{2011}fix\u{ad}ed";
    assert_eq!(plain, &[expected]);
    assert_eq!(headers[1], format!("{expected}\n\nSubtitle"));
    assert_eq!(rich[1][0].text, expected);
    assert_eq!(rich[1][0].bold, Some(true));
}

#[test]
fn prior_table_properties_do_not_override_current_widths_offsets_or_cell_spans() {
    let tmp = TempTestDir::new("word-table-revisions");
    let path = tmp.path().join("revised.docx");
    let revised = GRID
        .replace(
            "</w:tblGrid>",
            r#"<w:tblGridChange w:id="1"><w:tblGrid><w:gridCol w:w="999"/></w:tblGrid></w:tblGridChange></w:tblGrid>"#,
        )
        .replace(
            "</w:trPr>",
            r#"<w:trPrChange w:id="2"><w:trPr><w:gridBefore w:val="2"/></w:trPr></w:trPrChange></w:trPr>"#,
        )
        .replacen(
            "</w:tcPr>",
            r#"<w:tcPrChange w:id="3"><w:tcPr><w:gridSpan w:val="3"/></w:tcPr></w:tcPrChange></w:tcPr>"#,
            1,
        );
    let read = |body: &str| {
        write_synthetic_docx(&path, &[("word/document.xml", &document(body))]);
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None)
            .unwrap()
            .blocks
    };
    assert_eq!(read(&revised), read(GRID));
}

fn check_rejected_table_before_editable_grid(path: &std::path::Path, bad: &str, reason: &str) {
    let xml = document(&format!("{bad}{GRID}"));
    write_synthetic_docx(path, &[("word/document.xml", &xml)]);
    let err =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap_err();
    assert!(err.contains(reason), "{err}");
    let review = inspect_docx_conversion_losses(
        path.to_str().unwrap(),
        &preset_modern_report(),
        &DotxRoleMap::default(),
        Some(1),
    )
    .unwrap();
    assert!(review.diagnostics.iter().any(|d| {
        d.code == "UNSUPPORTED_TABLE_GRID"
            && d.source_bookmark.as_deref() == Some("odp0")
            && d.message.contains(reason)
    }));
    assert!(review.anchor_mappings.iter().any(|m| {
        m.source_anchor_id == "odp1" && !m.is_prefix_fixed && m.block_type == "table"
    }));
    assert!(matches!(
        review.doc.blocks.as_slice(),
        [DocBlock::Table { grid: Some(_), .. }]
    ));
}

#[test]
fn plain_table_padding_limits_only_synthesized_cells() {
    let tmp = TempTestDir::new("word-table-padding");
    let path = tmp.path().join("ragged.docx");
    let header = "<w:tc/>".repeat(257);
    let short_rows = "<w:tr><w:tc/></w:tr>".repeat(MAX_TABLE_GRID_SLOTS / 256);
    let table = |extra: &str| format!("<w:tbl><w:tr>{header}</w:tr>{short_rows}{extra}</w:tbl>");
    let xml = document(&table(""));
    write_synthetic_docx(&path, &[("word/document.xml", &xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        rows, grid: None, ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected a plain table");
    };
    assert_eq!(rows.len() * 256, MAX_TABLE_GRID_SLOTS);
    assert!(rows.iter().all(|r| r.len() == 257));

    let one_more = format!("<w:tr>{}</w:tr>", "<w:tc/>".repeat(256));
    check_rejected_table_before_editable_grid(&path, &table(&one_more), "补齐");
}

#[test]
fn word_paragraph_budget_counts_empty_cells_and_resets_after_rejection() {
    let tmp = TempTestDir::new("word-table-paragraph-budget");
    let path = tmp.path().join("budget.docx");
    let table = |count| {
        format!(
            "<w:tbl><w:tr><w:tc/><w:tc>{}</w:tc></w:tr></w:tbl>",
            "<w:p/>".repeat(count)
        )
    };
    let xml = document(&table(MAX_TABLE_GRID_PARAGRAPHS - 1));
    write_synthetic_docx(&path, &[("word/document.xml", &xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        headers,
        grid: Some(_),
        ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected a grid with an empty first cell");
    };
    assert_eq!(headers[1].len(), MAX_TABLE_GRID_PARAGRAPHS - 2);
    check_rejected_table_before_editable_grid(&path, &table(MAX_TABLE_GRID_PARAGRAPHS), "段落总数");
}

#[test]
fn simple_cells_preserve_typography_even_when_another_slot_is_unsupported() {
    let tmp = TempTestDir::new("typed-simple");
    let path = tmp.path().join("table.docx");
    let xml = document(
        r#"<w:tbl>
        <w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hint="cs"/></w:rPr>
        <w:t xml:space="preserve"> A </w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:rPr><w:spacing w:val="-2"/></w:rPr>
        <w:t xml:space="preserve">   </w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t> B </w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>"#,
    );
    write_synthetic_docx(&path, &[("word/document.xml", &xml)]);
    let doc =
        import_docx_to_ast_with_mapping(path.to_str().unwrap(), "modern-report", None).unwrap();
    let [DocBlock::Table {
        grid: None,
        headers,
        rows,
        header_runs: Some(h),
        row_runs: Some(r),
        ..
    }] = doc.blocks.as_slice()
    else {
        panic!("expected a simple table with rich text")
    };
    assert_eq!(headers, &[" A "]);
    assert_eq!(rows, &[["   "], ["B"]]);
    assert_eq!(
        h[0][0].typography.as_ref().unwrap().ascii.as_deref(),
        Some("Arial")
    );
    assert_eq!(
        r[0][0][0].typography.as_ref().unwrap().spacing_twips,
        Some(-2)
    );
    assert_eq!(r[1][0][0].text, "B");
}
