use super::*;

#[test]
fn source_structural_order_skips_bookmarks_but_keeps_opaque_holes_and_anchor_counts() {
    use crate::models::StudioWordUnitKind as Kind;
    let source = document(
        r#"
      <w:p/><w:bookmarkEnd w:id="4"/><w:p><w:fldSimple w:instr="TIME"/></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:anchor/></w:drawing></mc:Choice>
        <mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent>
        <w:drawing><wp:anchor/></w:drawing><w:t>hi</w:t></w:r></w:p>
      <w:tbl><w:tblGrid><w:gridCol w:w="200"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>
      <w:p><w:pPr><w:sectPr/></w:pPr></w:p>
      <w:p><w:r><w:pict/></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p>"#,
    );
    let ps = &source.segments[0];
    assert_eq!(ps[0].unit().unwrap().ordinal, 0);
    assert!(ps[1].unit().is_none());
    let owner = ps[2].owner(50, 55, Some(&[52, 53, 54]));
    assert_eq!(owner.child_index, 3);
    assert_eq!(owner.zone, StudioWordZone::Source);
    let wire = serde_json::to_value(owner).unwrap();
    assert_eq!(
        wire["unit"],
        serde_json::json!({"ordinal":2,"kind":"paragraph","pictureCount":2})
    );
    let table = source.tables[0].owner(55, 60);
    let unit = table.unit.unwrap();
    assert_eq!((unit.ordinal, unit.kind), (3, Kind::Table));
    let tail = &source.segments[1];
    assert_eq!(tail[0].unit().unwrap().kind, Kind::Boundary);
    assert!(tail[1].unit().is_none());
    let last = tail[2].unit().unwrap();
    assert_eq!((last.ordinal, last.kind), (6, Kind::Boundary));
}

fn projected(blocks: serde_json::Value) -> (Projection, Source) {
    let doc: crate::models::DocDocument = serde_json::from_value(serde_json::json!({
        "id":"doc","title":"Map","styleProfileId":"modern-report","updatedAt":"now","blocks":blocks
    }))
    .unwrap();
    let (bytes, ledger) = crate::docx_compiler::compile_docx_with_ledger(
        &doc,
        &crate::style_store::presets::preset_modern_report(),
        None,
        None,
    )
    .unwrap();
    let xml = crate::ooxml::package::DocxPackage::from_snapshot(&bytes)
        .unwrap()
        .read_xml("word/document.xml")
        .unwrap()
        .unwrap();
    let mut altered = ledger.clone();
    altered.spans[0].block_id = "different".into();
    assert!(Projection::new(&bytes, &doc, altered).is_err());
    (
        Projection::new(&bytes, &doc, ledger).unwrap(),
        Source::parse(&xml).unwrap(),
    )
}

#[test]
fn editable_ordinals_follow_ledger_even_after_generated_children() {
    use crate::models::StudioWordUnitKind as Kind;
    let (proof, source) = projected(serde_json::json!([
        {"type":"table","id":"with-caption","caption":"top","headers":["a"],"rows":[["b"]]},
        {"type":"paragraph","id":"next","runs":[{"text":"hi"}]},
        {"type":"table","id":"table","headers":["a"],"rows":[["b"]]}
    ]));
    let mut layout = sample_layout();
    let line = &mut layout.pages[0].lines[0];
    let [spacer, p] = source.segments[1].as_slice() else {
        panic!("Expected the table's generated spacer followed by the actual paragraph");
    };
    let mut generated = sample_layout();
    let range = &mut generated.pages[0].lines[0].range;
    range.text = "\r".into();
    range.end = 8;
    range.owner = Some(spacer.owner(7, 8, None));
    proof.bind(&mut generated);
    assert!(generated.pages[0].lines[0].range.owner.is_none());
    assert!(p.child > 1);
    line.range.owner = Some(p.owner(7, 10, None));
    let mut tampered = layout.clone();
    tampered.pages[0].lines[0]
        .range
        .owner
        .as_mut()
        .unwrap()
        .unit
        .as_mut()
        .unwrap()
        .ordinal += 1;
    proof.bind(&mut tampered);
    assert!(tampered.pages[0].lines[0]
        .range
        .owner
        .as_ref()
        .unwrap()
        .unit
        .is_none());
    proof.bind(&mut layout);
    let owner = layout.pages[0].lines[0].range.owner.as_ref().unwrap();
    assert_eq!(owner.block_id, "next");
    assert_eq!(owner.unit.as_ref().unwrap().ordinal, 1);
    for (index, t) in source.tables.iter().enumerate() {
        let mut layout = sample_layout();
        let row = &mut layout.pages[0].lines[0];
        row.line_type = 1;
        row.range.owner = Some(t.owner(4, 103));
        proof.bind(&mut layout);
        let owner = layout.pages[0].lines[0].range.owner.as_ref().unwrap();
        assert_eq!((owner.paragraph_start, owner.paragraph_end), (4, 103));
        if index == 0 {
            assert!(owner.unit.is_none());
        } else {
            let unit = owner.unit.as_ref().unwrap();
            assert_eq!((unit.ordinal, unit.kind), (2, Kind::Table));
        }
    }
}

#[test]
fn grid_cells_verify_every_paragraph_and_only_the_origin_in_the_word_story() {
    use crate::models::StudioWordCell;
    let (proof, source) = projected(serde_json::json!([{
        "type":"table","id":"form","headers":[],
        "rows":[["","","A\n\n📝\n"],["","","Z"]],
        "grid":{"cells":[
            {"row":0,"col":0,"colSpan":2,"rowSpan":2},
            {"row":0,"col":2,"paragraphs":true}
        ]}
    }]));
    let table = &source.tables[0];
    assert_eq!(table.cells.len(), 3);
    let mut layout = sample_layout();
    let bounds = layout.pages[0].lines[0].bounds.clone();
    for (i, text) in ["\r\x07", "A\r\r📝\r\r\x07", "Z\r\x07"]
        .into_iter()
        .enumerate()
    {
        let cell = &table.cells[i];
        let start = 10 + 20 * i as i32;
        let end = start + text.encode_utf16().count() as i32 - 1;
        let mut owner = cell.owner(table.child, start, end, text, None).unwrap();
        owner.unit = Some(table.unit());
        layout.pages[0].cells.push(StudioWordCell {
            bounds: bounds.clone(),
            table: 1,
            cell: i + 1,
            row: cell.row,
            col: cell.col,
            span: cell.span,
            row_span: cell.row_span,
            range: StudioWordRange {
                story: 1,
                start,
                end,
                text: text.into(),
                positions: None,
                owner: Some(owner),
            },
        });
    }
    for issue in 0..7 {
        let mut invalid = layout.clone();
        let cell = &mut invalid.pages[0].cells[1];
        match issue {
            0 => cell.range.text = "A\r📝\r\r\r\x07".into(),
            1 => cell.range.text = "A\n\n📝\n\r\x07".into(),
            2 => cell.range.start += 1,
            3 => cell.col = 2,
            4 => cell.row_span = 2,
            5 => cell.range.story = 2,
            6 => cell.range.positions = Some(vec![-1; 8]),
            _ => unreachable!(),
        }
        proof.bind(&mut invalid);
        assert!(invalid.pages[0].cells[1].range.owner.is_none());
    }
    proof.bind(&mut layout);
    for cell in &layout.pages[0].cells {
        let owner = cell.range.owner.as_ref().unwrap();
        assert_eq!(owner.block_id, "form");
        assert_eq!(owner.unit.as_ref().unwrap().ordinal, 0);
        assert_eq!(owner.marks.last().unwrap().kind, Mark::Cell);
    }
    let multi = layout.pages[0].cells[1].range.owner.as_ref().unwrap();
    assert_eq!(
        multi.marks.iter().map(|m| m.kind).collect::<Vec<_>>(),
        [Mark::Paragraph, Mark::Empty, Mark::Paragraph, Mark::Cell]
    );
}

#[test]
fn only_picture_hosts_with_verified_word_extent_supply_structural_witnesses() {
    use crate::models::{StudioWordPicture, StudioWordPictureKind as Image, StudioWordUnitKind};
    let mut image = serde_json::json!({
        "type":"image","id":"art",
        "src":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAI0lEQVR4nGP4z8DwHwwZ/v//D+GA0H8GY4b/M2fOhMjQVgEAPnZHuagrOeYAAAAASUVORK5CYII="
    });
    for kind in [Image::Inline, Image::Floating] {
        if kind == Image::Floating {
            image["layout"] = serde_json::json!({
                "widthEmu":912345,"heightEmu":1345678,
                "anchor":{"xEmu":10,"yEmu":20,"horizontal":"column","vertical":"paragraph",
                    "wrap":"topAndBottom","zIndex":387,"allowOverlap":false}
            });
        }
        let (proof, source) = projected(serde_json::json!([image]));
        let mut layout = sample_layout();
        let page = &mut layout.pages[0];
        let line = &mut page.lines[0];
        line.range.end = 9;
        line.range.text = if kind == Image::Inline { "/\r" } else { "\r" }.into();
        line.range.positions = (kind == Image::Floating).then_some(vec![8]);
        line.range.owner = Some(source.segments[0][0].owner(7, 9, line.range.positions.as_deref()));
        page.pictures.push(StudioWordPicture {
            bounds: line.bounds.clone(),
            story: 1,
            start: 7,
            end: 8,
            owner: line.range.owner.clone(),
            kind,
            centered: false,
        });
        let mut wrong = layout.clone();
        wrong.pages[0].lines[0].range.text = "h\r".into();
        wrong.pages[0].pictures[0].start += 1;
        proof.bind(&mut wrong);
        assert!(wrong.pages[0].lines[0].range.owner.is_none());
        assert!(wrong.pages[0].pictures[0].owner.is_none());
        proof.bind(&mut layout);
        let page = &layout.pages[0];
        let host = page.lines[0].range.owner.as_ref().unwrap();
        assert_eq!(page.pictures[0].owner.as_ref(), Some(host));
        let unit = host.unit.as_ref().unwrap();
        assert_eq!(
            (unit.kind, unit.picture_count),
            (StudioWordUnitKind::Picture, 1)
        );
        assert_eq!(host.block_id, "art");
    }
    image["layout"]["text"] = "hi".into();
    let (proof, source) = projected(serde_json::json!([image]));
    let mut layout = sample_layout();
    let line = &mut layout.pages[0].lines[0];
    line.range.end = 11;
    line.range.positions = Some(vec![8, 9, 10]);
    line.range.owner = Some(source.segments[0][0].owner(7, 11, line.range.positions.as_deref()));
    proof.bind(&mut layout);
    assert!(layout.pages[0].lines[0].range.owner.is_none());
}

#[test]
fn only_exact_compiler_spacer_and_adjacent_measured_member_bridge_one_cp() {
    let (proof, source) = projected(serde_json::json!([
        {"type":"paragraph","id":"before","runs":[{"text":"hi"}]},
        {"type":"table","id":"table","headers":["a"],"rows":[["b"]]},
        {"type":"paragraph","id":"after","runs":[{"text":"hi"}]}
    ]));
    let [spacer, following] = source.segments[1].as_slice() else {
        panic!()
    };
    assert!(spacer.table_spacer);
    for gap in [None, Some(0), Some(1), Some(2)] {
        let mut layout = sample_layout();
        let lines = &mut layout.pages[0].lines;
        let mut row = lines[0].clone();
        lines[0].range.owner = Some(source.segments[0][0].owner(7, 10, None));
        row.line_type = 1;
        row.range.start = 10;
        row.range.end = 20;
        row.range.owner = Some(source.tables[0].owner(10, 20));
        lines.push(row);
        if let Some(gap) = gap {
            let start = 20 + gap;
            let mut after = lines[0].clone();
            after.range.start = start;
            after.range.end = start + 3;
            after.range.owner = Some(following.owner(start, start + 3, None));
            lines.push(after);
        }
        proof.bind(&mut layout);
        let owner = layout.pages[0].lines[1].range.owner.as_ref().unwrap();
        let unit = owner.unit.as_ref().unwrap();
        assert_eq!(unit.ordinal, 1);
        assert_eq!(unit.trailing_spacer, gap == Some(1));
        let value = serde_json::to_value(unit).unwrap();
        assert_eq!(value.get("trailingSpacer").is_some(), gap == Some(1));
    }
    let near = document(
        r#"<w:p><w:pPr><w:spacing w:before="0" w:after="120" w:line="240"/></w:pPr><w:r><w:tab/></w:r></w:p>"#,
    );
    assert!(!near.segments[0][0].table_spacer);
}
