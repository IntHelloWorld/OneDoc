use super::*;
use serde_json::json;

fn cell(text: &str, col_span: usize, row_span: usize) -> PhysicalTableCell {
    PhysicalTableCell {
        col_span,
        row_span,
        paragraphs: text.contains('\n'),
        runs: vec![TextRun::plain(text)],
    }
}

fn row(before: usize, after: usize, cells: Vec<PhysicalTableCell>) -> PhysicalTableRow {
    PhysicalTableRow {
        before,
        after,
        cells,
    }
}

#[test]
fn physical_cells_expand_to_word_continuations_with_the_original_span() {
    let (grid, dense) = TableGrid::from_physical(vec![
        row(
            0,
            0,
            vec![cell("A", 1, 1), cell("B\nC", 2, 3), cell("D", 1, 1)],
        ),
        row(1, 1, vec![]),
        row(0, 0, vec![cell("E", 1, 1), cell("F", 1, 1)]),
        row(0, 0, vec![cell("G", 2, 1), cell("H", 2, 1)]),
    ])
    .unwrap();
    assert_eq!(
        serde_json::to_value(&grid).unwrap(),
        json!({
            "rows":[{"row":1,"before":1,"after":1}],
            "cells":[
                {"row":0,"col":1,"colSpan":2,"rowSpan":3,"paragraphs":true},
                {"row":3,"col":0,"colSpan":2},
                {"row":3,"col":2,"colSpan":2},
            ]
        })
    );
    assert!(dense[1].iter().all(Vec::is_empty));
    assert_eq!(dense[2][3], vec![TextRun::plain("F")]);
    let headers = ["A", "B\nC", "", "D"].map(String::from);
    let body = [["", "", "", ""], ["E", "", "", "F"], ["G", "", "H", ""]]
        .map(|row| row.map(String::from).to_vec());
    let layout = grid
        .expand(&headers, &body, Some(&dense[0]), Some(&dense[1..]))
        .unwrap();
    use TableSlot::{Continuation, Covered, Omitted, Origin};
    let merged = Origin {
        col_span: 2,
        row_span: 3,
        paragraphs: true,
    };
    let cont = Continuation { col_span: 2 };
    assert_eq!(layout[0].slots, [SINGLE, merged, Covered, SINGLE]);
    assert_eq!(layout[1].slots, [Omitted, cont, Covered, Omitted]);
    assert_eq!(layout[2].slots, [SINGLE, cont, Covered, SINGLE]);
    assert_eq!((layout[1].before, layout[1].after), (1, 1));
}

#[test]
fn physical_reader_rejects_overruns_gaps_omitted_origins_and_overlaps() {
    let plain = cell("", 1, 1);
    let (explicit, _) = TableGrid::from_physical(vec![row(0, 0, vec![plain.clone()])]).unwrap();
    assert_eq!(explicit, TableGrid::default());
    let middle = row(0, 0, vec![plain.clone(), cell("B", 1, 2), plain.clone()]);
    for rows in [
        vec![],
        vec![row(0, 0, vec![cell("A", 0, 1)])],
        vec![row(0, 0, vec![cell("A", 2, 0)])],
        vec![row(0, 0, vec![cell("A", 1, 2)])],
        vec![row(usize::MAX, 1, vec![plain.clone()])],
        vec![row(0, 0, vec![cell("A", usize::MAX, 1), plain.clone()])],
        vec![middle.clone(), row(0, 0, vec![cell("", 2, 1)])],
        vec![middle.clone(), row(0, 0, vec![plain.clone()])],
        vec![middle.clone(), row(2, 0, vec![plain.clone()])],
        vec![middle.clone(), row(0, 2, vec![plain.clone()])],
        vec![middle.clone(), row(0, 0, vec![plain.clone(); 3])],
        vec![middle, row(1, 2, vec![])],
    ] {
        assert!(TableGrid::from_physical(rows).is_err());
    }
}

#[test]
fn dimensions_are_bounded_before_allocating_the_rectangular_grid() {
    for (height, width) in [
        (0, 1),
        (1, 0),
        (4097, 1),
        (1, 65),
        (1025, 64),
        (usize::MAX, usize::MAX),
    ] {
        assert!(check_dimensions(height, width).is_err());
    }
    check_dimensions(4096, 16).unwrap();
    check_dimensions(1024, 64).unwrap();
    let too_many = vec![row(0, 0, vec![cell("X", 64, 1)]); 1025];
    assert!(TableGrid::from_physical(too_many).is_err());
}

#[test]
fn grid_properties_must_be_typed_sparse_sorted_and_unambiguous() {
    let origin = json!({"row":0, "col":0, "colSpan":2});
    let second = json!({"row":1, "col":1, "colSpan":2});
    let offset = json!({"row":1, "before":1});
    let body = vec![vec![String::new(); 3]; 2];
    for spec in [
        json!({"rows":[], "cells":[origin]}),
        json!({"rows":[offset], "cells":[]}),
        json!({"rows":[offset], "other":0}),
        json!({"rows":[offset,offset]}),
        json!({"rows":[offset,{"row":0,"after":1}]}),
        json!({"rows":[{"row":1}]}),
        json!({"rows":[{"row":1,"before":null}]}),
        json!({"rows":[{"row":1,"before":0}]}),
        json!({"rows":[{"row":1,"after":1,"before":2}]}),
        json!({"rows":[{"row":2,"after":1}]}),
        json!({"cells":[origin, origin]}),
        json!({"cells":[second, origin]}),
        json!({"cells":[origin, {"row":0,"col":1,"rowSpan":2}]}),
        json!({"rows":[offset],"cells":[{"row":0,"col":0,"rowSpan":2}]}),
        json!({"cells":[{"row":0,"col":0}]}),
        json!({"cells":[{"row":0,"col":0,"rowSpan":1}]}),
        json!({"cells":[{"row":0,"col":0,"colSpan":0}]}),
        json!({"cells":[{"row":0,"col":0,"colSpan":2.5}]}),
        json!({"cells":[{"row":0,"col":0,"colSpan":null}]}),
        json!({"cells":[{"row":0,"col":1,"colSpan":usize::MAX}]}),
        json!({"cells":[{"row":1,"col":0,"rowSpan":2}]}),
        json!({"cells":[{"row":1,"col":3,"rowSpan":2}]}),
        json!({"cells":[{"row":1,"col":2,"continuation":true}]}),
        json!({"cells":[{"row":0,"col":0,"colSpan":2,"paragraphs":false}]}),
        json!({"cells":[{"row":0,"col":0,"paragraphs":true}]}),
    ] {
        if let Ok(grid) = serde_json::from_value::<TableGrid>(spec.clone()) {
            assert!(grid.expand(&[], &body, None, None).is_err(), "{spec}");
        }
    }
}

#[test]
fn dense_values_must_match_their_runs_and_keep_covered_slots_empty() {
    let (grid, dense) = TableGrid::from_physical(vec![
        row(0, 0, vec![cell("H", 1, 2), cell("I", 1, 1)]),
        row(0, 0, vec![cell("A\nB", 1, 1)]),
    ])
    .unwrap();
    let headers = ["H".into(), "I".into()];
    let body = vec![vec!["".into(), "A\nB".into()]];
    assert!(grid.expand(&headers, &body, None, None).is_ok());
    assert!(grid.expand(&headers, &body, Some(&[]), None).is_err());
    assert!(grid.expand(&headers, &body, None, Some(&[])).is_err());
    assert!(grid.expand(&headers, &body, None, Some(&[vec![]])).is_err());
    let mut stale = body.clone();
    stale[0][1] = "X\nB".into();
    assert!(grid
        .expand(&headers, &stale, None, Some(&dense[1..]))
        .is_err());
    stale[0][1] = "X\r\nB".into();
    assert!(grid.expand(&headers, &stale, None, None).is_err());
    stale[0][0] = "hidden".into();
    stale[0][1] = "A\nB".into();
    assert!(grid.expand(&headers, &stale, None, None).is_err());
    stale[0].pop();
    assert!(grid.expand(&headers, &stale, None, None).is_err());
    let mut rich = dense[1..].to_vec();
    rich[0][0].push(TextRun::plain(""));
    assert!(grid.expand(&headers, &body, None, Some(&rich)).is_err());
    let mut math = dense[0].clone();
    math[0][0].math = Some(crate::models::MathKind::Omml);
    assert!(grid.expand(&headers, &body, Some(&math), None).is_err());
}

#[test]
fn paragraph_split_preserves_blank_lines_and_styles_across_run_boundaries() {
    let bold = |text| TextRun {
        bold: Some(true),
        ..TextRun::plain(text)
    };
    let split = split_cell_paragraphs(&[bold("\nA\n\nB"), TextRun::plain("C\n")]);
    assert_eq!(
        split,
        vec![
            vec![],
            vec![bold("A")],
            vec![],
            vec![bold("B"), TextRun::plain("C")],
            vec![]
        ]
    );
}
