use super::super::export_docx_redline;
use super::helpers::assert_valid_xml;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

fn math(expression: &str) -> TextRun {
    TextRun::equation(expression.to_string()).unwrap()
}

fn paragraph(id: &str, runs: Vec<TextRun>) -> DocBlock {
    DocBlock::Paragraph {
        id: id.into(),
        runs,
        indent: None,
        align: None,
    }
}

fn list(equation: TextRun, text: &str) -> DocBlock {
    DocBlock::List {
        id: "list".into(),
        ordered: true,
        items: vec![vec![TextRun::plain(text)], vec![equation]],
    }
}

fn export(path: &Path, before: Vec<DocBlock>, after: Vec<DocBlock>) -> Result<String, String> {
    let style = preset_gov_gbt9704();
    let doc = |blocks| DocDocument {
        id: "redline-equations".into(),
        title: "Equations".into(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-01-01T00:00:00Z".into(),
        blocks,
    };
    export_docx_redline(
        &doc(before),
        &doc(after),
        &style,
        &path.to_string_lossy(),
        None,
        None,
    )
}

#[test]
fn changed_added_and_deleted_math_blocks_never_create_or_overwrite_the_destination() {
    let dir = TempTestDir::new("redline_math_edits");
    let out = dir.path().join("redline.docx");
    let plain = || paragraph("p", vec![TextRun::plain("keep")]);
    let formula = || paragraph("eq", vec![TextRun::plain("before "), math("x")]);
    for (before, after) in [
        (vec![plain()], vec![plain(), formula()]),
        (vec![plain(), formula()], vec![plain()]),
        (vec![plain()], vec![plain(), list(math("x"), "first")]),
        (vec![plain(), list(math("x"), "first")], vec![plain()]),
    ] {
        let error = export(&out, before, after).unwrap_err();
        assert!(
            error.contains("行内公式") && error.contains("第 2 个"),
            "{error}"
        );
        assert!(!out.exists());
    }

    fs::write(&out, b"existing").unwrap();
    for (before, after) in [
        (
            formula(),
            paragraph("eq", vec![TextRun::plain("before "), math("y")]),
        ),
        (
            formula(),
            paragraph("eq", vec![TextRun::plain("after "), math("x")]),
        ),
        (list(math("x"), "first"), list(math("x"), "changed")),
        (list(math("x"), "first"), list(math("y"), "first")),
    ] {
        let error = export(&out, vec![before], vec![after]).unwrap_err();
        assert!(
            error.contains("行内公式") && error.contains("普通 DOCX"),
            "{error}"
        );
        assert_eq!(fs::read(&out).unwrap(), b"existing");
    }
}

#[test]
fn same_display_text_does_not_hide_equation_changes_in_anchors_or_alignment_gaps() {
    let dir = TempTestDir::new("redline_math_shape");
    let out = dir.path().join("redline.docx");
    for (before, after) in [
        (
            paragraph("p", vec![TextRun::plain("x")]),
            paragraph("p", vec![math("x")]),
        ),
        (
            paragraph("a", vec![math("x")]),
            paragraph("b", vec![TextRun::plain("x")]),
        ),
        (
            paragraph("p", vec![math("xy")]),
            paragraph("p", vec![math("x"), math("y")]),
        ),
        (list(TextRun::plain("x"), "first"), list(math("x"), "first")),
    ] {
        let error = export(&out, vec![before], vec![after]).unwrap_err();
        assert!(error.contains("行内公式"), "{error}");
        assert!(!out.exists());
    }
}

#[test]
fn unchanged_equations_survive_other_revisions_in_original_order_even_when_ids_change() {
    let dir = TempTestDir::new("redline_math_preserved");
    let out = dir.path().join("redline.docx");
    let blocks = |id, text: &str| {
        vec![
            paragraph(id, vec![math(r"\sqrt{x^{2}}"), TextRun::plain(" (1)")]),
            paragraph("edit", vec![TextRun::plain(text)]),
            list(math(r"\frac{a}{b}"), "first"),
        ]
    };
    export(&out, blocks("old", "old text"), blocks("new", "new text")).unwrap();
    let mut zip = ZipArchive::new(File::open(out).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "redline math");
    assert_eq!(xml.matches("<m:oMath ").count(), 2);
    let root = xml.find("<m:rad>").unwrap();
    let fraction = xml.find("<m:f>").unwrap();
    assert!(root < fraction);
    assert!(xml[root..fraction].contains("<m:sSup>"));
    assert!(xml[root..fraction].contains("<w:ins "));
    assert!(xml[root..fraction].contains("<w:del "));
}

#[test]
fn superscript_only_change_blocks_lossy_tracked_output_before_writing() {
    let dir = TempTestDir::new("redline_superscript");
    let out = dir.path().join("changes.docx");
    let plain = || paragraph("p", vec![TextRun::plain("m2")]);
    let mut digit = TextRun::plain("2");
    digit.superscript = Some(true);
    let raised = || paragraph("p", vec![TextRun::plain("m"), digit.clone()]);
    for (before, after) in [(plain(), raised()), (raised(), plain())] {
        assert!(export(&out, vec![before], vec![after])
            .unwrap_err()
            .contains("上标"));
        assert!(!out.exists());
    }
    export(&out, vec![raised()], vec![raised()]).unwrap();
}

#[test]
fn superscript_move_between_identical_header_and_body_text_is_tracked() {
    let dir = TempTestDir::new("redline_superscript_cell");
    let out = dir.path().join("changes.docx");
    let mut digit = TextRun::plain("2");
    digit.superscript = Some(true);
    let table = |header: bool| DocBlock::Table {
        id: "table".into(),
        caption: None,
        headers: vec!["2".into()],
        rows: vec![vec!["2".into()]],
        col_aligns: None,
        col_widths: None,
        header_runs: header.then(|| vec![vec![digit.clone()]]),
        row_runs: (!header).then(|| vec![vec![vec![digit.clone()]]]),
    };
    assert!(export(&out, vec![table(true)], vec![table(false)])
        .unwrap_err()
        .contains("上标"));
    assert!(!out.exists());
}
