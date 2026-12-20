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
fn rejects_unsupported_grid_and_property_changes_without_partial_layouts() {
    for bad in [
        TABLE.replace(r#"w:w="950""#, r#"w:w="949""#),
        TABLE.replace(r#"w:w="750""#, r#"w:w="0""#),
        TABLE.replace(r#"w:w="2000""#, r#"w:w="45000""#),
        TABLE.replace(r#"w:val="center""#, r#"w:val="left""#),
        TABLE.replace(r#"w:hRule="exact""#, r#"w:hRule="other""#),
        TABLE.replace(r#"w:val="single""#, r#"w:val="double""#),
        TABLE.replace(
            r#"w:fill="FFEEDD""#,
            r#"w:themeFill="accent1" w:fill="FFEEDD""#,
        ),
        TABLE.replace("<w:tblPr>", r#"<w:tblPr><w:tblStyle w:val="TableGrid"/>"#),
        TABLE.replace("<w:tblPr>", r#"<w:tblPr><w:tblW w:type="pct" w:w="5000"/>"#),
        TABLE.replace("<w:tcPr>", "<w:tcPr><w:noWrap/>"),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:pStyle w:val="Custom"/>"#),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:spacing w:after="60"/>"#),
        TABLE.replace("<w:pPr>", r#"<w:pPr><w:jc w:val="left"/>"#),
        TABLE.replace("Name </w:t></w:r></w:p>", "Name </w:t></w:r></w:p><w:p/>"),
    ] {
        let mut profile = preset_modern_report();
        let error = convert_body(&format!("{TABLE}{bad}"), &mut profile).unwrap_err();
        assert!(error.contains("第 2 项"), "{error}");
        assert!(profile.table_layouts.is_none());
    }
}
