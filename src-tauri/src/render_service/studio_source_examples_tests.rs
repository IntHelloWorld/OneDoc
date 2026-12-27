use super::*;
use crate::common::crypto::sha256_hex;
use crate::models::{StudioExampleAction as Action, StudioExampleChange};
use std::ops::Range;

const SAMPLE: &str = concat!(
    r#"<w:p><w:pPr><w:spacing w:after="120"/><w:ind w:firstLine="440"/><w:jc w:val="center"/></w:pPr>"#,
    "<w:r><w:t>EXAMPLE_ONLY</w:t></w:r></w:p>",
);
const FIXED_LABEL: &str = "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Keep: PROOF_ONLY</w:t></w:r></w:p>";
const LIVE: u8 = 207;
const PRIVATE: u8 = 29;

fn png(pixel: u8) -> Vec<u8> {
    let mut data = Vec::new();
    let mut writer = png::Encoder::new(&mut data, 1, 1).write_header().unwrap();
    writer.write_image_data(&[pixel]).unwrap();
    writer.finish().unwrap();
    data
}

// The first and last drawings intentionally share the exact source link.
// Only a later writing span owns the middle picture.
fn images(multiple: bool) -> Vec<u8> {
    let drawing = |id: &str| {
        format!(
            r#"<w:p><w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="360000"/><a:blip r:embed="{id}"/></wp:inline></w:drawing></w:r></w:p>"#
        )
    };
    let shared = drawing("rShared");
    let private = drawing("rPrivate");
    let body = if multiple {
        format!("{BODY}{shared}{FIXED_LABEL}{private}{SAMPLE}{shared}")
    } else {
        format!("{FIXED}{BODY}{shared}{private}{SAMPLE}{shared}")
    };
    let r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let document = format!(
        r#"<w:document xmlns:w="{}" xmlns:r="{r}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#,
        crate::ooxml::spec::W_NS
    );
    let rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rShared" Type="{r}/image" Target="media/shared.png"/><Relationship Id="rPrivate" Type="{r}/image" Target="media/private.png"/></Relationships>"#
    );
    let types = part(&tiny_source(), "[Content_Types].xml").replace(
        "</Types>",
        r#"<Default Extension="png" ContentType="image/png"/></Types>"#,
    );
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in [
        ("[Content_Types].xml", types.into_bytes()),
        ("word/document.xml", document.into_bytes()),
        ("word/_rels/document.xml.rels", rels.into_bytes()),
        ("word/media/shared.png", png(LIVE)),
        ("word/media/private.png", png(PRIVATE)),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn reviewed(
    bytes: Vec<u8>,
    first: Range<usize>,
    second: Option<Range<usize>>,
) -> (StudioFields, StudioDirectDraft) {
    let (manager, fields, mut req) = source_session(bytes);
    if let Some(span) = second {
        select(&manager, &mut req, span);
        req.retain = true;
        let review = manager.review_studio_source_range(req.clone()).unwrap();
        req.retained.push(review.review_id);
        req.retain = false;
    }
    select(&manager, &mut req, first);
    let review = manager.review_studio_source_range(req.clone()).unwrap();
    let changes = manager
        .confirm_studio_source_range(approval(req, review))
        .unwrap();
    (
        fields,
        StudioDirectDraft {
            effective_profile: preset_modern_report(),
            changes: Some(changes),
            heading_numbering_mode: None,
        },
    )
}

fn change(blocks: &[DocBlock], indices: Range<usize>, action: Action) -> StudioExampleChange {
    let index = indices.start;
    StudioExampleChange {
        index,
        id: blocks[index].id().into(),
        ids: blocks[indices].iter().map(|b| b.id().into()).collect(),
        action,
        unlock_ids: vec![],
        unbind_ids: vec![],
    }
}

fn append(draft: &mut StudioDirectDraft, change: StudioExampleChange) {
    draft
        .changes
        .as_mut()
        .unwrap()
        .operations
        .push(StudioDirectOperation::SetExamples(change));
}

fn save(fields: &StudioFields, draft: &StudioDirectDraft) -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = "tpl-native-examples".into();
    prepare(fields, profile, None, draft.changes.clone())
        .unwrap()
        .bytes
}

fn assert_clean(bytes: &[u8]) -> usize {
    let private = png(PRIVATE);
    let shared = png(LIVE);
    let hash = sha256_hex(&private);
    let mut count = 0;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    for i in 0..zip.len() {
        let mut member = zip.by_index(i).unwrap();
        let mut data = Vec::new();
        member.read_to_end(&mut data).unwrap();
        assert!(!member.name().contains(&hash[..16]));
        if data.starts_with(b"PK\x03\x04") {
            count += assert_clean(&data);
        } else if data == shared {
            count += 1;
        } else {
            assert_ne!(data, private);
            let text = String::from_utf8_lossy(&data);
            for term in [
                "EXAMPLE_ONLY",
                "PROOF_ONLY",
                "exampleIds",
                "rPrivate",
                "private.png",
                &hash[..16],
            ] {
                assert!(!text.contains(term), "{term} in {}", member.name());
            }
        }
    }
    count
}

#[test]
fn native_examples_project_a_styled_empty_owner_and_only_live_media() {
    let (fields, mut draft) = reviewed(images(true), 0..2, Some(3..6));
    let view = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    let blocks = &view.doc.blocks;
    assert_eq!(blocks.len(), 6);
    let key = format!("f_{:032x}", 1);
    let bind = StudioDirectOperation::Bind {
        index: 2,
        id: blocks[2].id().into(),
        expected: "PROOF_ONLY".into(),
        definition: Some(crate::models::StudioFieldDefinition {
            key: key.clone(),
            label: "Value".into(),
            initial: None,
        }),
        occurrence: crate::models::StudioFieldOccurrence {
            key: key.clone(),
            occurrence_id: format!("o_{:032x}", 1),
            block_id: blocks[2].id().into(),
            start: 6,
            end: 16,
            cell: None,
        },
    };
    draft.changes.as_mut().unwrap().operations.push(bind);
    append(&mut draft, change(blocks, 3..6, Action::Mark));
    let complete = compile(&fields, draft.clone(), StudioPageMode::Complete, None).unwrap();
    let xml = part(&complete.bytes, "word/document.xml");
    assert!(xml.contains("EXAMPLE_ONLY") && xml.contains("PROOF_ONLY"));
    assert_eq!(xml.matches("</w:drawing>").count(), 3);
    let start = compile(&fields, draft.clone(), StudioPageMode::Starting, None).unwrap();
    assert_eq!(assert_clean(&start.bytes), 1);
    assert_eq!(start.doc.blocks.len(), 4);
    let DocBlock::Paragraph {
        layout_ref,
        indent,
        align,
        ..
    } = &blocks[4]
    else {
        panic!()
    };
    assert!(layout_ref.is_some());
    let DocBlock::Paragraph {
        layout_ref: blank,
        indent: i,
        align: a,
        runs,
        ..
    } = &start.doc.blocks[3]
    else {
        panic!()
    };
    assert_eq!((blank, i, a), (layout_ref, indent, align));
    assert!(runs.is_empty());
    let bytes = save(&fields, &draft);
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    assert_eq!(master.entry().example_count, Some(3));
    let a = master
        .initialize_writing("First", "2026-01-01T00:00:00Z")
        .unwrap();
    let b = master
        .initialize_writing("Second", "2026-01-01T00:00:00Z")
        .unwrap();
    assert_ne!(a.initial.doc.id, b.initial.doc.id);
    assert_eq!(a.initial.assets.len(), 1);
    assert_eq!(assert_clean(&a.snapshot), 0);
    assert_eq!(assert_clean(&b.snapshot), 0);
    let tmp = TempTestDir::new("native-examples");
    let path = tmp.path().join("out.od");
    od_format::seed_multi_body(&path, &a.initial, &a.snapshot, &a.revision).unwrap();
    let read = od_format::open_multi_body(&path).unwrap();
    assert_eq!(assert_clean(&std::fs::read(&path).unwrap()), 1);
    let out = WordProjection::new(&read, read.doc(), read.assets(), 1)
        .unwrap()
        .finish(BookmarkInjectionMode::Disabled)
        .unwrap();
    assert_eq!(assert_clean(&out.docx), 1);
    let xml = part(&out.docx, "word/document.xml");
    assert!(xml.contains("Keep: ") && xml.contains("same"));
    assert_eq!(xml.matches("</w:drawing>").count(), 1);
    let mut filled = read.doc().clone();
    filled.fields = Some(std::collections::BTreeMap::from([(
        key.clone(),
        "First writer".into(),
    )]));
    let scope = MultiBodyScope {
        field_keys: vec![key],
        ..Default::default()
    };
    read.save(&path, &path, &filled, read.assets(), &scope)
        .unwrap();
    assert_eq!(
        od_format::open_multi_body(&path).unwrap().doc().fields,
        filled.fields
    );
    assert_eq!(assert_clean(&std::fs::read(&path).unwrap()), 1);
    assert!(b.initial.doc.fields.is_none());
    multi_body::verify_writing(&b.snapshot, &b.revision, &b.initial.doc, &b.initial.assets)
        .unwrap();
    let reopened = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    assert_eq!(reopened.body(), master.body());
    assert!(serde_json::to_string(reopened.body())
        .unwrap()
        .contains("EXAMPLE_ONLY"));
}

#[test]
fn native_examples_v3_restore_without_exposing_marks_or_private_media_to_writing() {
    let (fields, mut draft) = reviewed(images(false), 1..6, None);
    let view = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    let blocks = &view.doc.blocks;
    assert_eq!(blocks.len(), 5);
    append(&mut draft, change(blocks, 2..3, Action::Mark));
    append(&mut draft, change(blocks, 2..5, Action::Mark));
    let bytes = save(&fields, &draft);
    let master = authoring::open(&bytes).unwrap();
    assert_eq!(master.entry.example_count, Some(3));
    assert_eq!(master.example_ids, change(blocks, 2..5, Action::Mark).ids);
    let start = compile(&fields, draft.clone(), StudioPageMode::Starting, None).unwrap();
    assert_eq!(assert_clean(&start.bytes), 1);
    let mut doc = start.doc.clone();
    doc.id = "test-v3".into();
    doc.style_profile_id = master.entry.id.clone();
    doc.blocks.clear();
    let policy =
        crate::render_service::studio_authoring::initialize_writing(&mut doc, &master).unwrap();
    assert!(policy.is_none());
    assert_eq!(doc.blocks.len(), 2);
    let tmp = TempTestDir::new("native-single-examples");
    let path = tmp.path().join("single.od");
    let opts = od_format::OdWriteOptions {
        create_new: true,
        ..Default::default()
    };
    od_format::write_od_file_with_template(
        &path,
        &doc,
        &master.entry.profile,
        &Default::default(),
        &opts,
        od_format::OdTemplateDotxWrite::Embed(&master.writing_bytes),
    )
    .unwrap();
    assert_eq!(assert_clean(&std::fs::read(&path).unwrap()), 1);
    let read = od_format::read_od_file(&path).unwrap();
    assert_eq!(read.document.blocks.len(), 2);
    assert_eq!(read.assets.len(), 1);
    append(&mut draft, change(blocks, 2..5, Action::Restore));
    let restored = compile(&fields, draft, StudioPageMode::Starting, None).unwrap();
    assert!(part(&restored.bytes, "word/document.xml").contains("EXAMPLE_ONLY"));
    assert_eq!(restored.doc.blocks.len(), 5);
}

#[test]
fn native_slot_longer_body_keeps_letter_tables_and_thesis_numbering_in_order() {
    let doc = "word/document.xml";
    let numbered = numbered_source("PAGE");
    let original = part(&numbered, doc);
    let content = original
        .split_once("<w:body>")
        .unwrap()
        .1
        .split_once("<w:sectPr>")
        .unwrap()
        .0;
    let heading = TABLE.replace("Signature", "Letterhead");
    for (prefix, suffix) in [(heading.as_str(), TABLE), (FIXED, CARRIER)] {
        let input = replace(&numbered, doc, content, &format!("{prefix}{BODY}{suffix}"));
        let (fields, mut draft) = reviewed(input, 1..2, None);
        let master = authoring::open(&save(&fields, &draft)).unwrap();
        let mut paragraph = master.blocks[0].clone();
        let DocBlock::Paragraph { runs, .. } = &mut paragraph else {
            panic!()
        };
        let text = "Extended writing. ".repeat(80);
        runs[0].text = text.clone();
        draft
            .changes
            .as_mut()
            .unwrap()
            .operations
            .push(StudioDirectOperation::Update {
                index: 0,
                id: paragraph.id().into(),
                block: Box::new(paragraph),
            });
        let start = compile(&fields, draft, StudioPageMode::Starting, None).unwrap();
        let xml = part(&start.bytes, doc);
        assert_eq!(xml.matches(text.trim_end()).count(), 1);
        let (before, after) = xml.split_once(text.trim_end()).unwrap();
        assert!(before.contains(prefix) && after.contains(suffix));
        assert_eq!(xml.matches(prefix).count(), 1);
        assert_eq!(xml.matches(suffix).count(), 1);
        assert!(!xml.contains(">same<"));
        assert!(after.contains(r#"<w:footerReference w:type="default" r:id="f"/>"#));
        assert_eq!(
            part(&start.bytes, "word/footer1.xml"),
            part(&numbered, "word/footer1.xml")
        );
    }
}

#[test]
fn native_examples_v3_empty_slot_keeps_its_paragraph_and_no_sample_runs() {
    let (fields, mut draft) = reviewed(source(&format!("{FIXED}{SAMPLE}")), 1..2, None);
    let author = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    append(&mut draft, change(&author.doc.blocks, 0..1, Action::Mark));
    let start = compile(&fields, draft, StudioPageMode::Starting, None).unwrap();
    assert!(part(&start.bytes, "word/document.xml").contains("Instruction"));
    assert_eq!(assert_clean(&start.bytes), 0);
    let [DocBlock::Paragraph {
        runs,
        layout_ref: Some(layout),
        align,
        ..
    }] = start.doc.blocks.as_slice()
    else {
        panic!()
    };
    assert!(runs.is_empty());
    assert!(
        matches!(&author.doc.blocks[0],DocBlock::Paragraph{layout_ref:Some(source),align:original,..} if source==layout && align==original)
    );
}

#[test]
fn native_examples_reject_disallowed_operations_without_modifying_the_draft() {
    let multi = reviewed(
        source(&format!("{BODY}{FIXED}{FIXED_LABEL}{SAMPLE}{BODY}")),
        0..1,
        Some(3..5),
    );
    let single = reviewed(source(&format!("{FIXED}{BODY}{SAMPLE}")), 1..3, None);
    for (fields, draft) in [multi, single] {
        let view = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
        let blocks = &view.doc.blocks;
        let mut marked = draft.clone();
        append(&mut marked, change(blocks, 0..1, Action::Mark));
        let approved = save(&fields, &marked);
        let last = blocks.len() - 1;
        let mut unlock = change(blocks, last..last + 1, Action::Mark);
        unlock.unlock_ids = unlock.ids.clone();
        let mut unbind = change(blocks, last..last + 1, Action::Mark);
        unbind.unbind_ids.push(format!("o_{:032x}", 1));
        let mut forged = change(blocks, last..last + 1, Action::Mark);
        forged.index = 0;
        let mut stale = change(blocks, last..last + 1, Action::Mark);
        stale.ids[0] = "other".to_owned();
        stale.id = "other".to_owned();
        let mut bad = vec![
            unlock,
            unbind,
            forged,
            stale,
            change(blocks, 0..1, Action::Mark),
            change(blocks, 0..1, Action::Neutral),
            change(blocks, 0..1, Action::Remove),
            change(blocks, last..last + 1, Action::Restore),
        ];
        if view.owners.is_some() {
            bad.push(change(blocks, 1..2, Action::Mark));
            bad.push(change(blocks, 0..4, Action::Mark));
            // A forged save cannot bypass operation replay via a package
            // that would be valid in the older all-typed owner format.
            let mut opened = authoring::multi_body::open_master(
                &approved,
                &compute_template_revision(&approved),
            )
            .unwrap();
            for ids in [
                vec![blocks[1].id().to_string()],
                vec![blocks[4].id().to_string(), blocks[3].id().to_string()],
            ] {
                opened.body.example_ids = ids;
                opened.body.validate().unwrap();
                assert!(multi_body::build_master(&opened.shell_bytes, &opened.body).is_err());
            }
        }
        for op in bad {
            let mut changed = marked.clone();
            append(&mut changed, op);
            assert!(compile(&fields, changed, StudioPageMode::Authoring, None).is_err());
        }
        assert_eq!(save(&fields, &marked), approved);
        append(&mut marked, change(blocks, 0..1, Action::Restore));
        let restored = compile(&fields, marked, StudioPageMode::Authoring, None).unwrap();
        assert_eq!(restored.doc.blocks, *blocks);
        assert!(restored.example_ids.is_empty());
    }
}
