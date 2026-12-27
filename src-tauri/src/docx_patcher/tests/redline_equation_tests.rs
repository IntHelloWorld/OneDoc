use super::super::export_docx_redline;
use super::helpers::assert_valid_xml;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

#[test]
fn paragraph_layout_redline_keeps_text_edits_but_rejects_format_changes_before_write() {
    let dir = TempTestDir::new("redline_layout");
    let path = dir.path().join("out.docx");
    let mut style = preset_gov_gbt9704();
    style.paragraph_layouts = Some(serde_json::from_value(serde_json::json!([
        {"id":"body","name":"Body","line":{"rule":"exact","value":405},"mark":{"sizeHalfPt":23},"tabStopsTwips":[720,1440]},
        {"id":"extra","name":"Extra","beforeTwips":20}
    ])).unwrap());
    style.heading_layouts = Some(
        serde_json::from_value(serde_json::json!([
            {"id":"chapter","name":"Chapter","level":1,"paragraphLayoutRef":"body"}
        ]))
        .unwrap(),
    );
    let doc = |layout: Option<&str>, heading: Option<&str>, text: &str| DocDocument {
        id: "layout".into(),
        title: "Body".into(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-19T00:00:00Z".into(),
        blocks: vec![
            DocBlock::Heading {
                id: "h".into(),
                level: 1,
                text: "Title".into(),
                numbered: None,
                num_prefix: None,
                runs: None,
                layout_ref: heading.map(str::to_owned),
            },
            DocBlock::Paragraph {
                id: "p".into(),
                runs: vec![TextRun::plain(text)],
                indent: None,
                align: None,
                layout_ref: layout.map(str::to_owned),
                artwork: None,
            },
        ],
    };
    let base = doc(Some("body"), Some("chapter"), "Label\tOld");
    let export =
        |next| export_docx_redline(&base, &next, &style, &path.to_string_lossy(), None, None);
    fs::write(&path, b"original").unwrap();
    for proposed in [
        doc(None, Some("chapter"), "Old"),
        doc(Some("extra"), Some("chapter"), "New"),
        doc(Some("body"), None, "Old"),
    ] {
        assert!(export(proposed).unwrap_err().contains("段落版式"));
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
    export(doc(Some("body"), Some("chapter"), "Label\tNew")).unwrap();
    let mut zip = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "redline layout");
    assert_eq!(xml.matches("<w:tabs>").count(), 2);
    assert_eq!(xml.matches("<w:tab ").count(), 4);
    assert_eq!(xml.matches("<w:tab/>").count(), 1);
    assert!(!xml.contains('\t'));
    let body = xml.split_once("</w:p>").unwrap().1;
    assert_eq!(
        super::super::xml_helpers::extract_plain_text_from_p_xml(body),
        "Label\tNew"
    );
    assert_eq!(xml.matches(r#"w:line="405""#).count(), 2);
    assert!(xml.contains("<w:ins ") && xml.contains("<w:del "));
}

#[test]
fn styled_page_break_redline_requires_unchanged_assignment_before_write() {
    let dir = TempTestDir::new("redline_styled_break");
    let path = dir.path().join("out.docx");
    let mut style = preset_gov_gbt9704();
    style.paragraph_layouts = Some(
        serde_json::from_value(serde_json::json!([
            {"id":"turn","name":"Turn","beforeTwips":147,"endMarkBold":true},
            {"id":"other","name":"Other","beforeTwips":22}
        ]))
        .unwrap(),
    );
    let doc = |id: &str, layout: Option<&str>| DocDocument {
        id: "breaks".into(),
        title: "Breaks".into(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-19T00:00:00Z".into(),
        blocks: vec![
            paragraph("intro", vec![TextRun::plain("Intro")]),
            DocBlock::PageBreak {
                id: id.into(),
                layout_ref: layout.map(str::to_owned),
            },
        ],
    };
    let export = |old: &DocDocument, new: &DocDocument| {
        export_docx_redline(old, new, &style, &path.to_string_lossy(), None, None)
    };
    let base = doc("b", Some("turn"));
    let mut absent = base.clone();
    absent.blocks.pop();
    fs::write(&path, b"original").unwrap();
    for other in [
        doc("b", Some("other")),
        doc("fresh", Some("other")),
        doc("b", None),
        absent,
    ] {
        for (old, new) in [(&base, &other), (&other, &base)] {
            assert!(export(old, new).unwrap_err().contains("分页符段落版式"));
            assert_eq!(fs::read(&path).unwrap(), b"original");
        }
    }
    export(&base, &doc("fresh", Some("turn"))).unwrap();
    let mut zip = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "redline styled break");
    assert_eq!(xml.matches(r#"w:before="147""#).count(), 1);
    assert_eq!(xml.matches(r#"<w:br w:type="page""#).count(), 1);
    assert!(!xml.contains("<w:ins ") && !xml.contains("<w:del "));
}

#[test]
fn emphasis_resets_are_not_flattened_into_inherited_text_in_redline() {
    let dir = TempTestDir::new("redline_resets");
    let path = dir.path().join("out.docx");
    for mark in ["bold", "italic"] {
        let reset = serde_json::from_value(serde_json::json!({"text":"x", (mark):false})).unwrap();
        let after = paragraph("p", vec![reset]);
        let before = paragraph("p", vec![TextRun::plain("x")]);
        assert!(export(&path, vec![before], vec![after])
            .unwrap_err()
            .contains("行内排版"));
        assert!(!path.exists());
    }
}

#[test]
fn run_typography_only_edits_stop_redline_before_writing() {
    let dir = TempTestDir::new("redline_fonts");
    let path = dir.path().join("out.docx");
    fs::write(&path, b"original").unwrap();
    let run: TextRun =
        serde_json::from_str(r#"{"text":"x","typography":{"spacingTwips":0}}"#).unwrap();
    let custom = paragraph("p", vec![run]);
    let plain = paragraph("p", vec![TextRun::plain("x")]);
    let err = export(&path, vec![custom.clone()], vec![plain]).unwrap_err();
    assert!(err.contains("行内排版"));
    assert_eq!(fs::read(&path).unwrap(), b"original");
    export(&path, vec![custom.clone()], vec![custom]).unwrap();
}

fn math(expression: &str) -> TextRun {
    TextRun::equation(expression.to_string()).unwrap()
}

fn paragraph(id: &str, runs: Vec<TextRun>) -> DocBlock {
    DocBlock::Paragraph {
        artwork: None,
        id: id.into(),
        layout_ref: None,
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
fn picture_layout_redline_preserves_an_unchanged_picture_and_stops_lossy_edits() {
    let dir = TempTestDir::new("redline_picture");
    let path = dir.path().join("out.docx");
    let picture = |text: &str, offset: i32| {
        serde_json::from_value::<DocBlock>(serde_json::json!({
            "id":"pic", "type":"image","caption":"Caption",
            "src":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "layout":{"widthEmu":200001,"heightEmu":300002,"text":text,
                "anchor":{"xEmu":offset,"yEmu":0,"horizontal":"column","vertical":"paragraph",
                    "wrap":"topAndBottom","zIndex":1}}
        })).unwrap()
    };
    let before = picture("Host text", 0);
    let old = paragraph("p", vec![TextRun::plain("original")]);
    let new = paragraph("p", vec![TextRun::plain("edited")]);
    export(
        &path,
        vec![before.clone(), old.clone()],
        vec![before.clone(), new],
    )
    .unwrap();
    let output = fs::read(&path).unwrap();
    let mut zip = ZipArchive::new(std::io::Cursor::new(&output)).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "redline picture");
    assert!(xml.contains("<wp:anchor") && xml.contains("Host text"));
    assert!(xml.contains("Caption") && xml.contains("<w:ins "));
    let mut legacy = before.clone();
    if let DocBlock::Image { layout, .. } = &mut legacy {
        *layout = None;
    }
    for (a, b) in [
        (vec![before.clone()], vec![picture("Host text", 1)]),
        (vec![before.clone()], vec![picture("New text", 0)]),
        (vec![before.clone()], vec![legacy.clone()]),
        (vec![legacy], vec![before.clone()]),
        (vec![old.clone()], vec![old.clone(), before.clone()]),
        (vec![old.clone(), before], vec![old]),
    ] {
        let error = export(&path, a, b).unwrap_err();
        assert!(
            error.contains("精确版式图片") && error.contains("普通 DOCX"),
            "{error}"
        );
        assert_eq!(fs::read(&path).unwrap(), output);
    }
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
        grid: None,
        row_runs: (!header).then(|| vec![vec![vec![digit.clone()]]]),
    };
    assert!(export(&out, vec![table(true)], vec![table(false)])
        .unwrap_err()
        .contains("上标"));
    assert!(!out.exists());
}

#[test]
fn table_grid_tracks_each_paragraph_but_never_applies_edits_to_a_different_cell() {
    let dir = TempTestDir::new("redline_grid");
    let out = dir.path().join("result.docx");
    let table = |text: &str| {
        serde_json::from_value::<DocBlock>(serde_json::json!({
        "type":"table","id":"grid","headers":[], "rows":[["stay\n".to_string()+text,""],["",""]],
        "grid":{"cells":[{"row":0,"col":0,"colSpan":2,"rowSpan":2,"paragraphs":true}]}
    })).unwrap()
    };
    let before = vec![
        table("old"),
        paragraph("tail", vec![TextRun::plain("tail")]),
    ];
    let after = vec![
        table("new\nextra"),
        paragraph("tail", vec![TextRun::plain("tail")]),
    ];
    export(&out, before, after).unwrap();
    let bytes = fs::read(&out).unwrap();
    let mut zip = ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "grid redline");
    let (cells, tail) = xml.split_once("</w:tbl>").unwrap();
    assert_eq!(cells.matches("<w:vMerge ").count(), 2);
    for value in ["stay", "old", "new", "extra", "<w:ins ", "<w:del "] {
        assert!(cells.contains(value), "{value}: {cells}");
    }
    assert!(tail.contains("tail"));
    let mut other = table("old");
    if let DocBlock::Table {
        grid: Some(ref mut g),
        ..
    } = other
    {
        g.cells[0].row_span = None;
    }
    assert!(export(&out, vec![table("old")], vec![other])
        .unwrap_err()
        .contains("表格网格"));
    assert_eq!(fs::read(&out).unwrap(), bytes);
}

#[test]
fn table_grid_rejects_unpaired_revisions_before_rewriting_rich_or_replacement_text() {
    let dir = TempTestDir::new("unpaired_grid");
    let out = dir.path().join("changes.docx");
    let grid = || {
        serde_json::from_value::<DocBlock>(serde_json::json!({
            "type":"table","id":"same","headers":[],"rows":[["AB",""]],
            "rowRuns":[[[{"text":"A"},{"text":"B","bold":true}],[]]],
            "grid":{"cells":[{"row":0,"col":0,"colSpan":2}]}
        }))
        .unwrap()
    };
    let text = || paragraph("same", vec![TextRun::plain("replacement")]);
    let anchor = || paragraph("anchor", vec![TextRun::plain("anchor")]);
    for (before, after) in [
        (vec![grid()], vec![text()]),
        (vec![text()], vec![grid()]),
        (vec![anchor(), grid()], vec![anchor()]),
        (vec![anchor()], vec![anchor(), grid()]),
    ] {
        let error = export(&out, before, after).unwrap_err();
        assert!(
            error.contains("网格表格") && error.contains("普通 DOCX"),
            "{error}"
        );
        assert!(!out.exists());
    }
}

#[test]
fn named_grid_first_insertion_keeps_the_proposed_text_role_and_adjacent_content() {
    let dir = TempTestDir::new("redline_blank_cell");
    let out = dir.path().join("result.docx");
    let mut style = preset_gov_gbt9704();
    style.typography.table_cell.font_zh = "CellTypeface".into();
    style.typography.table_cell.size_pt = 9.0;
    style.typography.table_cell.color = "#128456".into();
    style.table_layouts = Some(
        serde_json::from_value(serde_json::json!([{
            "id":"t","name":"Two columns","columnTwips":[1800,1800],"compactAfter":true
        }]))
        .unwrap(),
    );
    let doc = |text: &str| DocDocument {
        id: "edited".into(),
        title: "Grid".into(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-01-01T00:00:00Z".into(),
        blocks: vec![
            serde_json::from_value(serde_json::json!({
                "type":"table", "id":"grid", "headers":[], "grid":{"layoutRef":"t"},
                "rows":[[text,"adjacent"]]
            }))
            .unwrap(),
            paragraph("p", vec![TextRun::plain("tail")]),
        ],
    };
    export_docx_redline(
        &doc(""),
        &doc("entered"),
        &style,
        &out.to_string_lossy(),
        None,
        None,
    )
    .unwrap();
    let mut zip = ZipArchive::new(File::open(out).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "named grid insertion");
    let (first, rest) = xml.split_once("</w:tc>").unwrap();
    let insertion = first
        .split_once("<w:ins ")
        .unwrap()
        .1
        .split_once("</w:ins>")
        .unwrap()
        .0;
    for value in ["entered", "CellTypeface", r#"<w:sz w:val="18""#, "128456"] {
        assert!(insertion.contains(value), "{value} in {insertion}");
    }
    assert!(rest.contains("adjacent") && rest.contains("tail"));
    assert!(!rest.contains("<w:ins "));
    let (_, following) = rest.split_once("</w:tbl>").unwrap();
    let (separator, tail) = following.split_once("</w:p>").unwrap();
    assert!(separator.contains(r#"w:line="1" w:lineRule="exact""#));
    assert!(separator.ends_with("<w:rPr><w:vanish/></w:rPr></w:pPr>"));
    assert!(tail.contains("tail"));
    assert_eq!(xml.matches("<w:vanish").count(), 1);
}

#[test]
fn artwork_changes_never_replace_or_drop_unchanged_drawing_runs() {
    let style = preset_gov_gbt9704();
    let dir = TempTestDir::new("artwork_redline");
    let path = dir.path().join("art.docx");
    let make = |x: i32| {
        DocDocument {
        id:"doc".into(),title:"Drawing".into(),style_profile_id:style.id.clone(),fields:None,updated_at:String::new(),
        blocks:vec![serde_json::from_value(serde_json::json!({"type":"paragraph","id":"p","runs":[{"text":"Host"}],"artwork":{"kind":"wrap","shapes":[{"xEmu":x,"yEmu":0,"widthEmu":40000,"heightEmu":50000,"zIndex":1}]}})).unwrap()]
    }
    };
    let original = make(0);
    let export = |proposed: &DocDocument| {
        export_docx_redline(
            &original,
            proposed,
            &style,
            &path.to_string_lossy(),
            None,
            None,
        )
    };
    export(&original).unwrap();
    let before = fs::read(&path).unwrap();
    let mut archive = ZipArchive::new(File::open(&path).unwrap()).unwrap();
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert!(xml.contains("w10:wrap"));
    drop(archive);
    assert!(export(&make(100)).unwrap_err().contains("静态绘图"));
    assert_eq!(fs::read(&path).unwrap(), before);
}
