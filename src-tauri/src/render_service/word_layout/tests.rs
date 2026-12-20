use super::source::{align, source_owner, Source};
use super::*;
use crate::models::StudioWordZone;
use crate::models::{
    StudioWordBox, StudioWordLine, StudioWordMapPage, StudioWordMarkKind as Mark, StudioWordRange,
};

fn document(body: &str) -> Source {
    Source::parse(&format!(
        "<w:document><w:body>{body}<w:sectPr/></w:body></w:document>"
    ))
    .unwrap()
}

#[test]
fn structural_marks_include_breaks_not_tab_stops_or_visual_wraps() {
    let mut source = document(
        r#"
        <w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs>
          <w:pageBreakBefore/></w:pPr><w:r><w:t>X 𝄞</w:t>
          <w:tab/><w:br/><w:br w:type="page"/><w:cr/><w:t>A</w:t></w:r></w:p>
        <w:p/><w:p><w:pPr><w:sectPr/></w:pPr></w:p>"#,
    );
    let ps = &mut source.segments[0];
    let text = "X 𝄞\t\x0b\x0c\rA\r\r\x0c"
        .encode_utf16()
        .collect::<Vec<_>>();
    assert!(align(ps, &text));
    assert_eq!(ps.len(), 3);
    let owner = ps[0].owner(17, 27, None);
    assert_eq!(
        owner
            .marks
            .iter()
            .map(|m| (m.kind, m.position))
            .collect::<Vec<_>>(),
        vec![
            (Mark::Before, 17),
            (Mark::Space, 18),
            (Mark::Tab, 21),
            (Mark::Line, 22),
            (Mark::Page, 23),
            (Mark::Line, 24),
            (Mark::Paragraph, 26),
        ]
    );
    assert_eq!(ps[1].owner(27, 28, None).marks[0].kind, Mark::Empty);
    assert_eq!(ps[2].owner(28, 29, None).marks[0].kind, Mark::Section);
}

#[test]
fn repeated_lines_resolve_by_occurrence_and_generated_text_is_opaque() {
    let mut source = document(
        r#"
        <w:p><w:r><w:t>echo</w:t></w:r></w:p>
        <w:bookmarkEnd w:id="1"/>
        <w:p><w:r><w:t>echo</w:t></w:r></w:p>
        <w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TIME</w:instrText></w:r></w:p>
        <w:p><w:r><w:t>different</w:t></w:r></w:p>"#,
    );
    let ps = &mut source.segments[0];
    let text = "echo\recho\r11:58\recho\r"
        .encode_utf16()
        .collect::<Vec<_>>();
    assert!(align(ps, &text));
    assert_eq!((ps[0].child, ps[0].offset), (0, 0));
    assert_eq!((ps[1].child, ps[1].offset), (2, 5));
    assert!(!ps[0].opaque && !ps[1].opaque && ps[2].opaque && ps[3].opaque);
    assert!(!align(ps, &text[..text.len() - 1]));
}

#[test]
fn drawing_and_symbol_placeholders_must_match_the_complete_paragraph() {
    let mut src = document(
        r#"
        <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>
        <w:p><w:r><w:drawing><wp:anchor/></w:drawing><w:t>text</w:t><w:sym w:char="F0FE"/></w:r></w:p>
        <w:p><w:r><w:sym/></w:r></w:p>"#,
    );
    let ps = &mut src.segments[0];
    let text = "/\rtext\u{f0fe}\r\t\r".encode_utf16().collect::<Vec<_>>();
    assert!(align(ps, &text));
    assert_eq!(ps[0].inline_position(80., 400., 100.), Some((230., true)));
    assert!(ps[0].inline == 1 && !ps[0].opaque);
    assert!(ps[1].floating.len() == 1 && !ps[1].opaque);
    assert!(ps[2].opaque);
}

#[test]
fn right_aligned_inline_position_uses_only_a_single_explicit_justification() {
    for (properties, position) in [
        (r#"<w:jc w:val="right"/>"#, Some((379.35, false))),
        (r#"<w:jc w:val="left"/>"#, None),
        (r#"<w:jc w:val="right"/><w:jc w:val="center"/>"#, None),
        (
            r#"<w:pPrChange><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>"#,
            None,
        ),
        ("", None),
    ] {
        let source = document(&format!(
            "<w:p><w:pPr>{properties}</w:pPr><w:r><w:drawing><wp:inline/></w:drawing></w:r></w:p>"
        ));
        let p = &source.segments[0][0];
        assert_eq!(p.inline_position(79.35, 400., 100.), position);
        assert_eq!(p.inline_position(79.35, 400., 450.), None);
    }
}

#[test]
fn horizontal_and_vertical_merges_keep_physical_origins_and_explicit_empty_cells() {
    let src = document(
        r#"
        <w:tbl>
          <w:tblGrid><w:gridCol w:w="200"/><w:gridCol w:w="400"/><w:gridCol w:w="600"/></w:tblGrid>
          <w:tr>
            <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>
              <w:p><w:r><w:t>A B</w:t></w:r></w:p></w:tc>
            <w:tc><w:p/></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>
            <w:tc><w:p><w:r><w:t>ok</w:t></w:r></w:p><w:p/></w:tc>
          </w:tr>
        </w:tbl>"#,
    );
    let table = &src.tables[0];
    assert!(!table.unsupported);
    assert_eq!(table.grid, [10., 20., 30.]);
    assert_eq!(table.cells.len(), 3);
    let first = &table.cells[0];
    assert_eq!(
        (first.row, first.col, first.span, first.row_span),
        (1, 1, 2, 2)
    );
    let owner = first
        .owner(0, 10, 16, "A B\x07", Some(&[10, 13, 14, 15]))
        .unwrap();
    assert_eq!(owner.marks[0].position, 13);
    assert_eq!(owner.marks[1].kind, Mark::Cell);
    assert_eq!(owner.marks[1].position, 15);
    assert!(first.owner(0, 10, 16, "unrelated\r\x07", None).is_none());
    let empty = table.cells[1]
        .owner(0, 16, 17, "\r\x07", Some(&[16, -1]))
        .unwrap();
    assert_eq!(empty.marks.len(), 1);
    assert_eq!(
        (empty.marks[0].kind, empty.marks[0].position),
        (Mark::Cell, 16)
    );
    let third = &table.cells[2];
    assert_eq!((third.row, third.col), (2, 3));
    let marks = third
        .owner(0, 18, 22, "ok\r\r\x07", Some(&[18, 19, 20, 21, -1]))
        .unwrap()
        .marks;
    assert_eq!((marks[0].kind, marks[0].position), (Mark::Paragraph, 20));
    assert_eq!((marks[1].kind, marks[1].position), (Mark::Cell, 21));
}

#[test]
fn malformed_table_grid_and_orphan_continuations_are_inspection_only() {
    for issue in [
        "<w:gridSpan w:val=\"0\"/>",
        "<w:gridSpan w:val=\"2\"/>",
        "<w:vMerge/>",
    ] {
        let source = document(&format!(
            r#"<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid>
            <w:tr><w:tc><w:tcPr>{issue}</w:tcPr><w:p/></w:tc></w:tr></w:tbl>"#
        ));
        assert!(source.tables[0].unsupported);
    }
}

fn sample_layout() -> StudioWordLayout {
    StudioWordLayout {
        page_count: 3,
        pages: vec![StudioWordMapPage {
            page_number: 2,
            cells: vec![],
            pictures: vec![],
            lines: vec![StudioWordLine {
                bounds: StudioWordBox {
                    x: 10.,
                    y: 25.,
                    width: 100.,
                    height: 13.5,
                },
                line_type: 0,
                rectangle: 1,
                range: StudioWordRange {
                    story: 1,
                    start: 7,
                    end: 10,
                    text: "hi\r".into(),
                    positions: None,
                    owner: Some(source_owner(0, 7, 10)),
                },
            }],
        }],
    }
}

#[test]
fn layout_dto_is_flat_zero_null_and_bound_to_requested_physical_pages() {
    let layout = sample_layout();
    let wire = serde_json::to_value(&layout).unwrap();
    let line = &wire["pages"][0]["lines"][0];
    assert_eq!(line["height"], 13.5);
    assert_eq!(line["start"], 7);
    assert_eq!(line["owner"]["blockId"], "source:0");
    assert_eq!(line["owner"]["paragraphEnd"], 10);
    assert!(line.get("positions").is_none());
    assert_eq!(
        serde_json::from_value::<StudioWordLayout>(wire).unwrap(),
        layout
    );
    assert!(bind_layout(None, None, None).unwrap().is_none());
    assert!(bind_layout(None, Some(layout.clone()), None).is_err());
    assert!(bind_layout(Some(&[2]), None, None).is_err());
    assert!(bind_layout(Some(&[1]), Some(layout.clone()), None).is_err());
    assert!(bind_layout(Some(&[2]), Some(layout), None).is_ok());
}

#[test]
fn bind_only_unique_compiler_spans_with_explicit_fixed_zones() {
    let doc=serde_json::from_value(serde_json::json!({
        "id":"studio-doc", "title":"Map", "styleProfileId":"modern-report", "updatedAt":"2026-12-18",
        "blocks":[{"type":"paragraph","id":"draft-block","runs":[{"text":"hi"}]}]
    })).unwrap();
    let (bytes, mut ledger) = crate::docx_compiler::compile_docx_with_ledger(
        &doc,
        &crate::style_store::presets::preset_modern_report(),
        None,
        None,
    )
    .unwrap();
    let proof = Projection::new(&bytes, &doc, ledger.clone()).unwrap();
    let layout = bind_layout(Some(&[2]), Some(sample_layout()), Some(&proof))
        .unwrap()
        .unwrap();
    let owner = layout.pages[0].lines[0].range.owner.as_ref().unwrap();
    assert_eq!(owner.zone, StudioWordZone::Editable);
    assert_eq!(owner.block_id, "draft-block");
    let mut altered = sample_layout();
    altered.pages[0].lines[0].range.text = "no\r".into();
    proof.bind(&mut altered);
    assert!(altered.pages[0].lines[0].range.owner.is_none());
    let mut duplicate = ledger.clone();
    duplicate.spans.push(duplicate.spans[0].clone());
    assert!(Projection::new(&bytes, &doc, duplicate).is_err());
    let mut shifted = sample_layout();
    shifted.pages[0].lines[0]
        .range
        .owner
        .as_mut()
        .unwrap()
        .paragraph_end += 1;
    proof.bind(&mut shifted);
    assert!(shifted.pages[0].lines[0].range.owner.is_none());
    ledger.zones.prefix_range = 0..1;
    ledger.zones.editable_range = 1..2;
    ledger.zones.suffix_range = 2..3;
    ledger.spans[0].elem_range = 1..2;
    let proof = Projection::new(&bytes, &doc, ledger).unwrap();
    for (index, zone) in [
        (0, Some(StudioWordZone::Prefix)),
        (1, None),
        (2, Some(StudioWordZone::Suffix)),
        (3, None),
    ] {
        let mut layout = sample_layout();
        layout.pages[0].lines[0].range.owner = Some(source_owner(index, 7, 10));
        proof.bind(&mut layout);
        assert_eq!(
            layout.pages[0].lines[0]
                .range
                .owner
                .as_ref()
                .map(|o| o.zone),
            zone
        );
    }
}

#[test]
fn nonlinear_positions_survive_hidden_controls_and_both_forms_of_cell_terminator() {
    let mut range = StudioWordRange {
        story: 1,
        start: 100,
        end: 105,
        text: "A B\x07".into(),
        positions: None,
        owner: None,
    };
    let cp_text = |cp: i32| Ok(["A", "", " ", "B", "\r\x07"][(cp - 100) as usize].to_owned());
    assert_eq!(
        positions(&range, true, cp_text).unwrap().unwrap(),
        [100, 102, 103, 104]
    );
    range.text = "A B\r\x07".into();
    assert_eq!(
        positions(&range, true, cp_text).unwrap().unwrap(),
        [100, 102, 103, 104, -1]
    );
    range.text = "AB!".into();
    assert_eq!(
        positions(&range, false, cp_text).unwrap().unwrap(),
        [-1, -1, -1]
    );
    range.text = "A B".into();
    range.end = 104;
    assert_eq!(
        positions(&range, false, cp_text).unwrap().unwrap(),
        [100, 102, 103]
    );
    range.text = "A B\r\x07".into();
    assert!(positions(&range, true, |_| panic!("linear cell"))
        .unwrap()
        .is_none());
    range.text = "𝄞 B".into();
    assert!(positions(&range, false, |_| panic!("linear UTF-16"))
        .unwrap()
        .is_none());
}

#[test]
fn floating_drawings_take_distinct_hidden_slots_and_signed_emu_offsets() {
    let source = document(
        r#"<w:p><w:r>
    <w:drawing><wp:anchor>
      <wp:positionH relativeFrom="column"><wp:posOffset>25400</wp:posOffset></wp:positionH>
      <wp:positionV relativeFrom="paragraph"><wp:posOffset>38100</wp:posOffset></wp:positionV>
      <wp:extent cx="50800" cy="63500"/>
    </wp:anchor></w:drawing>
    <w:drawing><wp:anchor>
      <wp:positionH relativeFrom="column"><wp:posOffset>-12700</wp:posOffset></wp:positionH>
      <wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV>
      <wp:extent cx="25400" cy="76200"/>
    </wp:anchor></w:drawing><w:t>hi</w:t></w:r></w:p>"#,
    );
    let p = &source.segments[0][0];
    let mut line = sample_layout().pages[0].lines.remove(0);
    line.range.end = 12;
    line.range.owner = Some(source_owner(0, 7, 12));
    line.range.positions = Some(vec![9, 10, 11]);
    let pictures = p.anchored_pictures(&line);
    assert_eq!(pictures.len(), 2);
    assert_eq!(
        (
            pictures[0].start,
            pictures[0].bounds.x,
            pictures[0].bounds.y
        ),
        (7, 12., 28.)
    );
    assert_eq!(
        (
            pictures[1].start,
            pictures[1].bounds.x,
            pictures[1].bounds.height
        ),
        (8, 9., 6.)
    );
    line.range.positions = Some(vec![8, 10, 11]);
    assert!(p.anchored_pictures(&line).is_empty());
}

#[test]
fn simple_fields_with_empty_cached_results_cannot_become_blank_paragraphs() {
    let mut s = document(r#"<w:p><w:fldSimple w:instr="PAGE"/></w:p><w:p/>"#);
    let ps = &mut s.segments[0];
    assert!(align(ps, &[13, 13]));
    assert!(ps[0].opaque && !ps[1].opaque);
}

#[test]
fn refuse_mirrored_or_spaced_cells_including_default_and_inherited_table_styles() {
    let table = |props: &str| {
        document(&format!(
            r#"<w:tbl><w:tblPr>{props}</w:tblPr>
        <w:tblGrid><w:gridCol w:w="400"/><w:gridCol w:w="400"/></w:tblGrid>
        <w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>"#
        ))
    };
    for props in [r#"<w:bidiVisual/>"#, r#"<w:tblCellSpacing w:w="20"/>"#] {
        assert!(table(props).tables[0].unsupported);
        let styles = format!(
            r#"<w:styles>
            <w:style w:type="table" w:styleId="base" w:default="1"><w:tblPr>{props}</w:tblPr></w:style>
            <w:style w:type="table" w:styleId="sub"><w:basedOn w:val="base"/></w:style>
        </w:styles>"#
        );
        for explicit in ["", r#"<w:tblStyle w:val="sub"/>"#] {
            let mut src = table(explicit);
            assert!(!src.tables[0].unsupported);
            grid::check_inherited(&styles, &mut src.tables).unwrap();
            assert!(src.tables[0].unsupported);
        }
    }
    let plain = table(r#"<w:bidiVisual w:val="0"/><w:tblCellSpacing w:w="0"/>"#);
    assert!(!plain.tables[0].unsupported);
    let mut drift = [0.; 2];
    assert!(grid::within_tolerance(&mut drift, 40.11, 40.));
    assert!(!grid::within_tolerance(&mut drift[1..], 39.89, 40.));
    assert!(grid::within_tolerance(&mut drift[..1], 40.01, 40.));
}

#[test]
fn direct_heading_authorizes_only_exact_emitted_prefix_with_verified_whole_unit() {
    let mut doc: crate::models::DocDocument = serde_json::from_value(serde_json::json!({
        "id":"doc","title":"Map","styleProfileId":"modern-report","updatedAt":"2026-12-18",
        "blocks":[{"type":"heading","id":"title","level":1,"text":"Alpha 𝄞"}]
    }))
    .unwrap();
    let mut style = crate::style_store::presets::preset_modern_report();
    style.numbering.enabled = true;
    let prefix = crate::numbering::compute_heading_display(&doc.blocks, &style.numbering)["title"]
        .prefix
        .clone();
    assert!(!prefix.is_empty());
    let (bytes, ledger) =
        crate::docx_compiler::compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    let i = ledger.spans[0].elem_range.start;
    let legacy = Projection::new(&bytes, &doc, ledger.clone()).unwrap();
    assert!(!legacy.verifies_child(0, i));
    let proof = Projection::new_direct(&bytes, &doc, ledger.clone(), &style).unwrap();
    assert!(proof.verifies_child(0, i));
    let xml = crate::ooxml::package::DocxPackage::from_snapshot(&bytes)
        .unwrap()
        .read_xml("word/document.xml")
        .unwrap()
        .unwrap();
    let source = Source::parse(&xml).unwrap();
    let p = source
        .segments
        .iter()
        .flatten()
        .find(|p| p.child == i)
        .unwrap();
    let text = format!("{prefix}Alpha 𝄞\r");
    let end = 7 + text.encode_utf16().count() as i32;
    let mut layout = sample_layout();
    let range = &mut layout.pages[0].lines[0].range;
    range.text = text;
    range.end = end;
    range.owner = Some(p.owner(7, end, None));
    let mut missing = layout.clone();
    missing.pages[0].lines[0].range.owner = Some(source_owner(i, 7, end));
    proof.bind(&mut missing);
    assert!(missing.pages[0].lines[0].range.owner.is_none());
    let mut wrong = layout.clone();
    wrong.pages[0].lines[0].range.text =
        wrong.pages[0].lines[0].range.text.replace("Alpha", "Omega");
    proof.bind(&mut wrong);
    assert!(wrong.pages[0].lines[0].range.owner.is_none());
    proof.bind(&mut layout);
    let owner = layout.pages[0].lines[0].range.owner.as_ref().unwrap();
    assert_eq!(owner.block_id, "title");
    assert_eq!(
        owner.unit.as_ref().unwrap().generated_prefix,
        Some(prefix.encode_utf16().count())
    );
    if let crate::models::DocBlock::Heading { text, .. } = &mut doc.blocks[0] {
        *text = format!("{prefix}Alpha 𝄞");
    }
    assert!(
        !Projection::new_direct(&bytes, &doc, ledger.clone(), &style)
            .unwrap()
            .verifies_child(0, i)
    );
    if let crate::models::DocBlock::Heading { text, .. } = &mut doc.blocks[0] {
        *text = "Omega 𝄞".into();
    }
    assert!(!Projection::new_direct(&bytes, &doc, ledger, &style)
        .unwrap()
        .verifies_child(0, i));
}

#[test]
fn emitted_captions_spacers_and_transformed_text_are_not_editable_draft_offsets() {
    let mut doc: crate::models::DocDocument = serde_json::from_value(serde_json::json!({
        "id":"doc","title":"Map","styleProfileId":"modern-report","updatedAt":"2026-12-18",
        "blocks":[
            {"type":"table","id":"table","caption":"hi","headers":["hi"],"rows":[["ok"]]},
            {"type":"paragraph","id":"tab","runs":[{"text":"h\ti"}]}
        ]
    }))
    .unwrap();
    let (bytes, ledger) = crate::docx_compiler::compile_docx_with_ledger(
        &doc,
        &crate::style_store::presets::preset_modern_report(),
        None,
        None,
    )
    .unwrap();
    let proof = Projection::new(&bytes, &doc, ledger.clone()).unwrap();
    assert!(ledger.spans[0].elem_range.len() >= 2);
    for index in ledger.spans[0].elem_range.clone() {
        let mut layout = sample_layout();
        layout.pages[0].lines[0].range.owner = Some(source_owner(index, 7, 10));
        proof.bind(&mut layout);
        assert!(layout.pages[0].lines[0].range.owner.is_none());
    }
    let index = ledger.spans[1].elem_range.start;
    let mut table = sample_layout();
    let line = &mut table.pages[0].lines[0];
    line.line_type = 1;
    line.range.owner = Some(source_owner(1, 7, 10));
    proof.bind(&mut table);
    assert_eq!(
        table.pages[0].lines[0]
            .range
            .owner
            .as_ref()
            .unwrap()
            .block_id,
        "table"
    );
    if let crate::models::DocBlock::Paragraph { runs, .. } = &mut doc.blocks[1] {
        runs[0].text = "h i".into();
    }
    let transformed = Projection::new(&bytes, &doc, ledger).unwrap();
    let mut layout = sample_layout();
    let line = &mut layout.pages[0].lines[0];
    line.range.owner = Some(source_owner(index, 7, 11));
    line.range.text = "h\ti\r".into();
    line.range.end = 11;
    transformed.bind(&mut layout);
    assert!(layout.pages[0].lines[0].range.owner.is_none());
}

#[test]
fn wrapped_rows_and_cells_cannot_supply_an_unchecked_grid_origin() {
    for row in [
        "<w:sdt><w:sdtContent><w:tr><w:tc><w:p/></w:tc></w:tr></w:sdtContent></w:sdt>",
        "<w:tr><w:sdt><w:sdtContent><w:tc><w:p/></w:tc></w:sdtContent></w:sdt></w:tr>",
    ] {
        let source = document(&format!(
            r#"<w:tbl><w:tblGrid><w:gridCol w:w="200"/></w:tblGrid>{row}</w:tbl>"#
        ));
        assert!(source.tables[0].unsupported);
    }
}

#[path = "unit_tests.rs"]
mod unit_tests;
