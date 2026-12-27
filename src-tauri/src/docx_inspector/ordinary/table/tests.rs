use super::*;
use crate::docx_compiler::compile_docx_bytes;
use crate::docx_inspector::convert_ordinary_content;
use crate::models::DocDocument;
use crate::style_store::presets::preset_modern_report;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const TABLE: &str = r#"<w:tbl>
<w:tblPr>
<w:tblW w:w="2950" w:type="dxa"/><w:jc w:val="center"/>
<w:tblBorders><w:top w:val="single" w:sz="8" w:color="123ABC"/><w:insideH w:val="nil"/></w:tblBorders>
<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="60" w:type="dxa"/></w:tblCellMar>
</w:tblPr>
<w:tblGrid><w:gridCol w:w="200"/><w:gridCol w:w="750"/><w:gridCol w:w="2000"/></w:tblGrid>
<w:tr><w:trPr><w:cantSplit w:val="0"/><w:trHeight w:val="410" w:hRule="exact"/><w:tblHeader/></w:trPr>
<w:tc><w:tcPr><w:tcW w:w="950" w:type="dxa"/><w:gridSpan w:val="2"/>
<w:tcBorders><w:bottom w:val="single" w:sz="6"/></w:tcBorders>
<w:shd w:val="clear" w:fill="FFEEDD"/><w:vAlign w:val="bottom"/></w:tcPr>
<w:p><w:pPr><w:jc w:val="right"/><w:wordWrap w:val="0"/></w:pPr>
<w:r><w:t xml:space="preserve"> Name </w:t></w:r></w:p></w:tc>
<w:tc><w:tcPr><w:tcMar><w:top w:w="15" w:type="dxa"/></w:tcMar></w:tcPr>
<w:p><w:pPr><w:shd w:val="clear" w:fill="AABBCC"/><w:jc w:val="both"/></w:pPr>
<w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:type="dxa" w:w="200"/></w:trPr>
<w:tc><w:p/></w:tc><w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>"#;

fn convert_body(body: &str, profile: &mut StyleProfile) -> Result<Vec<DocBlock>, String> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    write!(zip, r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}<w:sectPr/></w:body></w:document>"#).unwrap();
    convert_ordinary_content(&zip.finish().unwrap().into_inner(), profile)
}

#[test]
fn preserves_physical_grid_rules_and_exact_widths_through_export() {
    let mut profile = preset_modern_report();
    let blocks = convert_body(&format!("{TABLE}{TABLE}"), &mut profile).unwrap();
    let layouts = profile.table_layouts.as_ref().unwrap();
    assert_eq!(layouts.len(), 1);
    let layout = &layouts[0];
    assert_eq!(
        layout.column_twips.as_deref(),
        Some([200, 750, 2000].as_slice())
    );
    assert_eq!(layout.width_twips, Some(2950));
    assert_eq!(layout.fixed, Some(true));
    assert_eq!(layout.inherit_alignment, None);
    assert_eq!(layout.repeat_header, Some(true));
    assert_eq!(layout.row_style(0).cant_split, Some(false));
    assert_eq!(layout.cell_style(0, 0).align.as_deref(), Some("right"));
    assert_eq!(layout.cell_style(0, 2).align.as_deref(), Some("justify"));
    assert_eq!(layout.cell_style(0, 2).margins.unwrap().top, Some(15));
    assert_eq!(layout.cell_style(0, 0).fill.as_deref(), Some("#FFEEDD"));
    assert_eq!(
        layout.cell_style(0, 2).paragraph_fill.as_deref(),
        Some("#AABBCC")
    );
    for block in &blocks {
        let DocBlock::Table {
            grid: Some(grid),
            headers,
            rows,
            ..
        } = block
        else {
            panic!("expected a structured table");
        };
        assert_eq!(grid.layout_ref.as_ref(), Some(&layout.id));
        assert_eq!(headers, &[" Name ", "", "Value"]);
        assert_eq!(rows[0], ["", "", "100"]);
    }
    let doc = DocDocument {
        id: "doc".into(),
        title: "Table".into(),
        style_profile_id: profile.id.clone(),
        blocks,
        fields: None,
        updated_at: "2026-01-01T00:00:00Z".into(),
    };
    let bytes = compile_docx_bytes(&doc, &profile).unwrap();
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut text = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    for expected in [
        r#"<w:jc w:val="center"/>"#,
        r#"<w:gridCol w:w="200"/><w:gridCol w:w="750"/><w:gridCol w:w="2000"/>"#,
        r#"<w:tcW w:w="950" w:type="dxa"/>"#,
        r#"<w:wBefore w:w="200" w:type="dxa"/>"#,
        r#"<w:trHeight w:val="410" w:hRule="exact"/>"#,
        r#"<w:vAlign w:val="bottom"/>"#,
        r#"<w:wordWrap w:val="0"/>"#,
        r#"w:fill="FFEEDD""#,
        r#"w:color="123ABC""#,
    ] {
        assert_eq!(text.matches(expected).count(), 2, "{expected}");
    }
}

#[test]
fn supports_consistent_cell_widths_without_a_grid_and_plain_tables() {
    let single = r#"<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>"#;
    let mut profile = preset_modern_report();
    let blocks = convert_body(single, &mut profile).unwrap();
    assert_eq!(blocks.len(), 1);
    assert_eq!(
        profile.table_layouts.unwrap()[0].column_twips.as_deref(),
        Some([1800].as_slice())
    );
    let plain = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    convert_body(plain, &mut preset_modern_report()).unwrap();
}

#[test]
fn fixed_cell_preferences_must_be_complete_uniform_and_match_the_grid_total() {
    let row = r#"<w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="400"/></w:tcPr><w:p/></w:tc>
      <w:tc><w:tcPr><w:tcW w:type="dxa" w:w="600"/></w:tcPr><w:p/></w:tc></w:tr>"#;
    let grid = r#"<w:tblGrid><w:gridCol w:w="250"/><w:gridCol w:w="750"/></w:tblGrid>"#;
    let source = format!(
        r#"<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>{grid}{row}{row}</w:tbl>"#
    );
    let mut profile = preset_modern_report();
    convert_body(&source, &mut profile).unwrap();
    let layout = &profile.table_layouts.unwrap()[0];
    assert_eq!(layout.column_twips.as_deref(), Some([250, 750].as_slice()));
    assert_eq!(
        layout.preferred_cell_twips.as_deref(),
        Some([400, 600].as_slice())
    );
    for invalid in [
        source.replace("fixed", "autofit"),
        source.replace("400", "401"),
        source.replacen("400", "401", 1).replacen("600", "599", 1),
        source.replacen(
            row,
            "<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>",
            1,
        ),
        source.replace(grid, "").replacen("400", "401", 1),
    ] {
        assert!(convert_body(&invalid, &mut preset_modern_report()).is_err());
    }
}

#[test]
fn automatic_table_ink_uses_source_shading_and_keeps_explicit_colors() {
    let table = r#"<w:tbl><w:tr>
        <w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:shd w:fill="123456"/></w:tcPr><w:p><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>b</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:shd w:fill="123456"/></w:tcPr><w:p><w:pPr><w:shd w:fill="EEEEEE"/></w:pPr><w:r><w:t>c</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:color w:val="FFFFFF"/></w:rPr><w:t>d</w:t></w:r></w:p></w:tc>
        <w:tc><w:p/></w:tc>
        </w:tr></w:tbl>"#;
    let mut profile = preset_modern_report();
    profile.typography.table_header.color = "#FFFFFF".into();
    let mut blocks = convert_body(table, &mut profile).unwrap();
    let DocBlock::Table {
        headers,
        header_runs: Some(cells),
        ..
    } = &mut blocks[0]
    else {
        panic!()
    };
    headers[4] = "filled".into();
    cells[4] = vec![crate::models::TextRun::plain("filled")];
    let doc = DocDocument {
        id: "doc".into(),
        title: "Test".into(),
        style_profile_id: profile.id.clone(),
        blocks,
        fields: None,
        updated_at: "2026-12-27T00:00:00Z".into(),
    };
    let mut zip =
        ZipArchive::new(Cursor::new(compile_docx_bytes(&doc, &profile).unwrap())).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    let colors: Vec<_> = xml
        .split("<w:tc>")
        .skip(1)
        .map(|cell| {
            cell.split_once("<w:r>")
                .unwrap()
                .1
                .split_once(r#"<w:color w:val=""#)
                .unwrap()
                .1
                .split_once('"')
                .unwrap()
                .0
        })
        .collect();
    assert_eq!(colors, ["000000", "FFFFFF", "000000", "FFFFFF", "000000"]);
}

#[test]
fn preserves_independent_spacing_but_rejects_unsupported_units_and_different_paragraphs() {
    let cell = |content: &str| format!("<w:tbl><w:tr><w:tc>{content}</w:tc></w:tr></w:tbl>");
    let paragraph = |attrs: &str| format!("<w:p><w:pPr><w:spacing {attrs}/></w:pPr></w:p>");
    for (attrs, expected) in [
        (r#"w:after="60""#, serde_json::json!({"afterTwips":60})),
        (r#"w:before="0""#, serde_json::json!({"beforeTwips":0})),
        (
            r#"w:line="300""#,
            serde_json::json!({"line":{"rule":"auto","value":300}}),
        ),
        (
            r#"w:line="321" w:lineRule="atLeast""#,
            serde_json::json!({"line":{"rule":"atLeast","value":321}}),
        ),
    ] {
        let mut profile = preset_modern_report();
        convert_body(&cell(&paragraph(attrs).repeat(2)), &mut profile).unwrap();
        let style = profile.table_layouts.unwrap()[0].cell_style(0, 0);
        assert_eq!(serde_json::to_value(style).unwrap(), expected);
    }
    for attrs in [
        "",
        r#"w:before="31681""#,
        r#"w:line="0""#,
        r#"w:after="-1""#,
        r#"w:before="2.5""#,
        r#"w:beforeLines="1""#,
        r#"w:afterAutospacing="1""#,
        r#"w:lineRule="exact""#,
        r#"xmlns:line="440" w:lineRule="exact""#,
        r#"xmlns:w="urn:wrong" w:line="440""#,
        r#"x:line="440""#,
        r#"w:line="200" w:lineRule="bad""#,
        r#"w:after="0" w:after="1""#,
        r#"w:after="0"/><w:spacing w:after="0""#,
    ] {
        assert!(
            convert_body(&cell(&paragraph(attrs)), &mut preset_modern_report()).is_err(),
            "{attrs}"
        );
    }
    let mixed = cell(&(paragraph(r#"w:after="0""#) + "<w:p/>"));
    assert!(convert_body(&mixed, &mut preset_modern_report()).is_err());
    for name in ["tbl", "tr", "tc", "p", "pPr"] {
        let body = cell(&paragraph(r#"w:after="0""#)).replace(
            &format!("<w:{name}>"),
            &format!(r#"<w:{name} xmlns:w="urn:wrong">"#),
        );
        assert!(convert_body(&body, &mut preset_modern_report()).is_err());
    }
}

#[test]
fn rejects_unsupported_grid_and_property_changes_without_partial_layouts() {
    // Duplicate attributes are rejected during package preflight, before
    // the importer can assign a body-child index.
    let duplicate = TABLE.replace(r#"w:val="nil""#, r#"w:val="none" w:val="nil""#);
    assert!(convert_body(&duplicate, &mut preset_modern_report()).is_err());
    for bad in [
        TABLE.replace(r#"w:w="950""#, r#"w:w="949""#),
        TABLE.replace(r#"w:w="750""#, r#"w:w="0""#),
        TABLE.replace(r#"w:w="2000""#, r#"w:w="45000""#),
        TABLE.replace(r#"w:val="center""#, r#"w:val="left""#),
        TABLE.replace(r#"w:hRule="exact""#, r#"w:hRule="other""#),
        TABLE.replace(r#"w:val="single""#, r#"w:val="double""#),
        TABLE.replace(r#"w:val="nil""#, r#"w:val="none" w:sz="97""#),
        TABLE.replace(r#"w:val="nil""#, r#"w:val="none" w:space="1""#),
        TABLE.replace(r#"w:val="nil""#, r#"w:val="none" w:color="blue""#),
        TABLE.replace("<w:insideH ", r#"<w:insideH w:val="none"/><w:insideH "#),
        TABLE.replace(r#"w:val="nil""#, r#"w:val="None""#),
        TABLE.replace(r#"w:val="nil""#, r#"w:val="single" w:sz="0""#),
        TABLE.replace(
            r#"w:fill="FFEEDD""#,
            r#"w:themeFill="accent1" w:fill="FFEEDD""#,
        ),
        TABLE.replace("<w:tblPr>", r#"<w:tblPr><w:tblStyle w:val="TableGrid"/>"#),
        TABLE.replace("<w:tblPr>", r#"<w:tblPr><w:tblW w:type="pct" w:w="5000"/>"#),
        TABLE.replace("<w:tcPr>", "<w:tcPr><w:noWrap/>"),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:pStyle w:val="Custom"/>"#),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:spacing w:afterLines="60"/>"#),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:jc w:val="left"/>"#),
        TABLE.replace("Name </w:t></w:r></w:p>", "Name </w:t></w:r></w:p><w:p/>"),
    ] {
        let mut profile = preset_modern_report();
        let error = convert_body(&format!("{TABLE}{bad}"), &mut profile).unwrap_err();
        assert!(error.contains("第 2 项"), "{error}");
        assert!(profile.table_layouts.is_none());
    }
}
