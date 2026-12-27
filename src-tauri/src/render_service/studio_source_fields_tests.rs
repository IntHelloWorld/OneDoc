use super::*;
use crate::models::{StudioFieldCell, StudioFieldDefinition, StudioFieldOccurrence};
use std::collections::BTreeMap;

const PARAGRAPH: &str =
    r#"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>🚩 &amp; PROOF / Tail</w:t></w:r></w:p>"#;
const GRID: &str = concat!(
    r#"<w:tbl><w:tblPr><w:tblBorders><w:top w:val="double" w:sz="8"/></w:tblBorders></w:tblPr>"#,
    r#"<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>"#,
    r#"<w:tr><w:tc><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>SAMPLE</w:t></w:r></w:p></w:tc>"#,
    r#"<w:tc><w:p/></w:tc></w:tr><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>"#,
    r#"<w:p><w:r><w:t>Other cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
);

fn key(i: usize) -> String {
    format!("f_{i:032x}")
}

fn bind(
    blocks: &[DocBlock],
    n: usize,
    index: usize,
    cell: Option<(usize, usize)>,
    start: usize,
    proof: &str,
) -> StudioDirectOperation {
    let id = blocks[index].id().to_string();
    StudioDirectOperation::Bind {
        index,
        id: id.clone(),
        expected: proof.into(),
        occurrence: StudioFieldOccurrence {
            occurrence_id: format!("o_{n:032x}"),
            key: key(n),
            block_id: id,
            cell: cell.map(|(row, col)| StudioFieldCell { row, col }),
            start,
            end: start + proof.encode_utf16().count(),
        },
        definition: Some(StudioFieldDefinition {
            key: key(n),
            label: format!("Label{n}"),
            initial: (n == 1).then(|| "Initial".into()),
        }),
    }
}

fn marked() -> (StudioFields, StudioDirectDraft) {
    let (fields, mut draft) = approve(&format!("{BODY}{PARAGRAPH}{GRID}{BODY}"), 0, 3);
    let before = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    let blocks = &before.doc.blocks;
    assert!(
        matches!(&blocks[2], DocBlock::Table{headers, rows,grid:Some(_),..} if headers.is_empty() && rows[0]==["SAMPLE",""])
    );
    draft.changes.as_mut().unwrap().operations.extend([
        bind(blocks, 1, 1, None, 5, "PROOF"),
        bind(blocks, 2, 2, Some((0, 0)), 0, "SAMPLE"),
        bind(blocks, 3, 2, Some((0, 1)), 0, ""),
    ]);
    (fields, draft)
}

fn master_bytes(fields: &StudioFields, draft: StudioDirectDraft) -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = "tpl-native-fields".into();
    prepare(fields, profile, None, draft.changes).unwrap().bytes
}

#[test]
fn native_fields_proofs_detach_fill_and_export_only_the_permitted_text() {
    let (fields, draft) = marked();
    let preview = |mode| {
        part(
            &compile(&fields, draft.clone(), mode, None).unwrap().bytes,
            "word/document.xml",
        )
    };
    let original = preview(StudioPageMode::Authoring);
    assert!(original.contains("🚩 &amp; PROOF / Tail") && original.contains(">SAMPLE<"));
    let proof = preview(StudioPageMode::Complete);
    assert!(proof.contains("PROOF") && proof.contains("SAMPLE") && proof.contains("Label3"));
    assert!(!proof.contains("Initial"));
    let start = preview(StudioPageMode::Starting);
    assert!(start.contains("Initial"));
    assert!(!start.contains("PROOF") && !start.contains("SAMPLE") && !start.contains("Label3"));
    let bytes = master_bytes(&fields, draft);
    let raw = part(&bytes, "word/document.xml");
    assert!(raw.contains(PARAGRAPH) && raw.contains(GRID));
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    assert_eq!(master.body().form.as_ref().unwrap().occurrences.len(), 3);
    let instance = master
        .initialize_writing("Example", "2026-01-01T00:00:00Z")
        .unwrap();
    let dir = TempTestDir::new("native-fields");
    let path = dir.path().join("detached.od");
    od_format::seed_multi_body(
        &path,
        &instance.initial,
        &instance.snapshot,
        &instance.revision,
    )
    .unwrap();
    let read = od_format::open_multi_body(&path).unwrap();
    let payload = read
        .editor_payload("detached.od", read.doc(), read.assets())
        .unwrap();
    assert_eq!(
        payload.manifest.required_capabilities.unwrap(),
        ["multi-body-v1", "native-regions-v1", "inline-fields-v1"]
    );
    let container = std::fs::read(&path).unwrap();
    for xml in [
        part(&container, "doc.xml"),
        part(&instance.snapshot, "word/document.xml"),
        part(&instance.snapshot, "customXml/item1.xml"),
    ] {
        assert!(!xml.contains("PROOF") && !xml.contains("SAMPLE"));
    }
    let mut filled = read.doc().clone();
    assert_eq!(filled.fields.as_ref().unwrap()[&key(1)], "Initial");
    filled.fields = Some(BTreeMap::from([
        (key(1), "A&B".into()),
        (key(2), "<Text>".into()),
        (key(3), " Blank ".into()),
    ]));
    let scope = MultiBodyScope {
        field_keys: vec![key(1), key(2), key(3)],
        ..Default::default()
    };
    assert!(read
        .check_frame(&filled, read.assets(), &Default::default())
        .is_err());
    let mut spoofed = filled.clone();
    let DocBlock::Table { rows, .. } = &mut spoofed.blocks[2] else {
        panic!()
    };
    rows[1][0] = "Forgery".into();
    assert!(read
        .save(&path, &path, &spoofed, read.assets(), &scope)
        .is_err());
    assert_eq!(std::fs::read(&path).unwrap(), container);
    let saved = read
        .save(&path, &path, &filled, read.assets(), &scope)
        .unwrap();
    let copy = saved
        .save(
            &path,
            &dir.path().join("copy.od"),
            saved.doc(),
            saved.assets(),
            &Default::default(),
        )
        .unwrap();
    let reopened = od_format::open_multi_body(&dir.path().join("copy.od")).unwrap();
    assert_eq!(reopened.doc().fields, filled.fields);
    assert_ne!(copy.doc().id, filled.id);
    let output = WordProjection::new(&reopened, reopened.doc(), reopened.assets(), 1)
        .unwrap()
        .finish(BookmarkInjectionMode::Disabled)
        .unwrap();
    let printed = part(&output.docx, "word/document.xml");
    for expected in [
        "🚩 &amp; ",
        "A&amp;B",
        " / Tail",
        "&lt;Text&gt;",
        " Blank ",
        "Other cell",
        "<w:b/>",
        "<w:i/>",
        r#"<w:top w:val="double" w:sz="8"/>"#,
    ] {
        assert!(printed.contains(expected), "{expected}");
    }
    assert_eq!(printed.matches("<w:tbl>").count(), 1);
    assert_eq!(printed.matches("<w:tc>").count(), 3);
    assert_eq!(printed.matches(">same<").count(), 2);
    assert!(!printed.contains("PROOF") && !printed.contains("SAMPLE"));
}

#[test]
fn native_fields_fill_one_cell_between_growing_regions_without_rewriting_a_floating_table() {
    let floating = TABLE.replace(
        "<w:tblPr>",
        r#"<w:tblPr><w:tblpPr w:horzAnchor="page" w:vertAnchor="text" w:tblpX="420" w:tblpY="800" w:leftFromText="12" w:rightFromText="30"/>"#,
    );
    let body = format!("{BODY}{FIXED}{GRID}{floating}{BODY}");
    let (fields, mut draft) = approve(&body, 0, 4);
    let author = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    draft.changes.as_mut().unwrap().operations.push(bind(
        &author.doc.blocks,
        2,
        2,
        Some((0, 0)),
        0,
        "SAMPLE",
    ));
    let bytes = master_bytes(&fields, draft);
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let instance = master
        .initialize_writing("Proposal", "2026-01-01T00:00:00Z")
        .unwrap();
    let dir = TempTestDir::new("native-proposal");
    let path = dir.path().join("proposal.od");
    let file = od_format::seed_multi_body(
        &path,
        &instance.initial,
        &instance.snapshot,
        &instance.revision,
    )
    .unwrap();
    let mut edited = file.doc().clone();
    let mut scope = MultiBodyScope {
        field_keys: vec![key(2)],
        ..Default::default()
    };
    edited.fields = Some(BTreeMap::from([(key(2), "A & B".into())]));
    let introduction = "Detailed introduction. ".repeat(60);
    for (index, text) in [(0, introduction.as_str()), (4, "Research plan")] {
        let block = &mut edited.blocks[index];
        scope
            .owner_ids
            .push(file.policy().block_owner_id(block.id()).unwrap());
        let DocBlock::Paragraph { runs, .. } = block else {
            panic!()
        };
        runs[0].text = text.into();
    }
    file.save(&path, &path, &edited, file.assets(), &scope)
        .unwrap();
    let reopened = od_format::open_multi_body(&path).unwrap();
    let output = WordProjection::new(&reopened, reopened.doc(), reopened.assets(), 1)
        .unwrap()
        .finish(BookmarkInjectionMode::Disabled)
        .unwrap();
    let xml = part(&output.docx, "word/document.xml");
    assert_eq!(xml.matches("<w:tbl>").count(), 2);
    assert!(!xml.contains("SAMPLE") && !xml.contains(">same<"));
    let filled_grid = GRID.replace(
        "<w:t>SAMPLE</w:t>",
        r#"<w:t xml:space="preserve">A &amp; B</w:t>"#,
    );
    assert_eq!(xml.matches("A &amp; B").count(), 1);
    let mut remaining = xml.as_str();
    for fragment in [
        introduction.trim_end(),
        FIXED,
        &filled_grid,
        &floating,
        ">Research plan<",
    ] {
        assert_eq!(xml.matches(fragment).count(), 1);
        remaining = remaining.split_once(fragment).unwrap().1;
    }
}

#[test]
fn native_fields_require_one_host_per_key_and_whole_cell_origins() {
    let (fields, draft) = marked();
    let base = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    let blocks = &base.doc.blocks;
    let attempt = |op| {
        let mut changed = draft.clone();
        changed.changes.as_mut().unwrap().operations.push(op);
        compile(&fields, changed, StudioPageMode::Authoring, None)
    };
    let mut linked = bind(blocks, 4, 2, Some((1, 0)), 0, "Other cell");
    if let StudioDirectOperation::Bind {
        definition,
        occurrence,
        ..
    } = &mut linked
    {
        *definition = None;
        occurrence.key = key(1);
    }
    for bad in [
        linked,
        bind(blocks, 4, 0, None, 0, "same"),
        bind(blocks, 4, 1, None, 13, "Tail"),
        bind(blocks, 4, 2, Some((1, 0)), 0, "Other"),
        bind(blocks, 4, 2, Some((1, 1)), 0, ""),
        bind(blocks, 4, 2, Some((2, 0)), 0, ""),
        bind(blocks, 4, 2, Some((1, 0)), 0, "Stale cell"),
        bind(blocks, 4, 1, None, 0, ""),
    ] {
        assert!(attempt(bad).is_err());
    }
    let valid = attempt(bind(blocks, 4, 2, Some((1, 0)), 0, "Other cell")).unwrap();
    assert_eq!(valid.form.unwrap().occurrences.len(), 4);
    let mut update = draft.clone();
    let ops = &mut update.changes.as_mut().unwrap().operations;
    ops.push(StudioDirectOperation::EditField {
        index: 1,
        id: blocks[1].id().into(),
        occurrence_id: format!("o_{:032x}", 1),
        definition: StudioFieldDefinition {
            key: key(1),
            label: "New name".into(),
            initial: None,
        },
    });
    let edited = compile(&fields, update.clone(), StudioPageMode::Authoring, None).unwrap();
    assert!(edited
        .form
        .unwrap()
        .definitions
        .iter()
        .any(|d| d.label == "New name"));
    update
        .changes
        .as_mut()
        .unwrap()
        .operations
        .push(StudioDirectOperation::Unbind {
            index: 1,
            id: blocks[1].id().into(),
            occurrence_id: format!("o_{:032x}", 1),
        });
    let unbound = compile(&fields, update, StudioPageMode::Starting, None).unwrap();
    let xml = part(&unbound.bytes, "word/document.xml");
    assert!(xml.contains("PROOF") && !xml.contains("SAMPLE"));
    let unchanged = compile(&fields, draft, StudioPageMode::Authoring, None).unwrap();
    assert_eq!(unchanged.form, base.form);
    assert_eq!(unchanged.doc.blocks, base.doc.blocks);
}

#[test]
fn native_fields_refuse_range_and_capability_tampering() {
    let (fields, draft) = marked();
    let bytes = master_bytes(&fields, draft);
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let instance = master
        .initialize_writing("Example", "2026-01-01T00:00:00Z")
        .unwrap();
    for (member, from, to) in [
        ("customXml/item1.xml", "inline-fields-v1", "unknown-v1"),
        ("word/document.xml", "PROOF", "CHANGED"),
    ] {
        let mutant = replace(&bytes, member, from, to);
        assert!(multi_body::open_master(&mutant, &compute_template_revision(&mutant)).is_err());
    }
    for (member, from, to) in [
        ("customXml/item1.xml", "inline-fields-v1", "unknown-v1"),
        (
            "word/document.xml",
            r#"<w:t xml:space="preserve"></w:t>"#,
            "<w:t>Forged</w:t>",
        ),
    ] {
        let mutant = replace(&instance.snapshot, member, from, to);
        assert!(multi_body::verify_writing(
            &mutant,
            &compute_template_revision(&mutant),
            &instance.initial.doc,
            &instance.initial.assets
        )
        .is_err());
    }
    let mut changed = instance.initial.doc.clone();
    let DocBlock::Paragraph { runs, .. } = &mut changed.blocks[1] else {
        panic!()
    };
    runs.swap(0, 1);
    assert!(multi_body::verify_writing(
        &instance.snapshot,
        &instance.revision,
        &changed,
        &instance.initial.assets
    )
    .is_err());
}

#[test]
fn native_fields_keep_earlier_whole_table_paragraph_views_read_only() {
    let (fields, draft) = approve(&format!("{BODY}{TABLE}{BODY}"), 0, 2);
    let bytes = master_bytes(&fields, draft);
    let mut package =
        authoring::multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let block = &mut package.body.owners[1].blocks[0];
    *block = DocBlock::Paragraph {
        id: block.id().into(),
        runs: vec![crate::models::TextRun::plain("Signature")],
        artwork: None,
        indent: Some(false),
        align: None,
        layout_ref: None,
    };
    let legacy = multi_body::build_master(&package.shell_bytes, &package.body).unwrap();
    let reopened = multi_body::open_master(&legacy, &compute_template_revision(&legacy)).unwrap();
    let instance = reopened
        .initialize_writing("Example", "2026-01-01T00:00:00Z")
        .unwrap();
    assert!(matches!(
        instance.initial.doc.blocks[1],
        DocBlock::Paragraph { .. }
    ));
    assert!(part(&instance.snapshot, "word/document.xml").contains(TABLE));
    let block = &package.body.owners[1].blocks[0];
    package.body.form=Some(serde_json::from_value(serde_json::json!({
        "definitions":[{"key":key(1),"label":"Invalid"}],
        "occurrences":[{"occurrenceId":format!("o_{:032x}",1),"key":key(1),"blockId":block.id(),"start":0,"end":9}]
    })).unwrap());
    assert!(multi_body::build_master(&package.shell_bytes, &package.body).is_err());
}
