use super::*;
#[path = "studio_source_examples_tests.rs"]
mod native_examples;
#[path = "studio_source_fields_tests.rs"]
mod native_fields;
use crate::docx_compiler::BookmarkInjectionMode;
use crate::models::{
    ConfirmStudioSourceRangeRequest, MultiBodyScope, StudioDirectDraft, StudioDirectOperation,
};
use crate::od_format;
use crate::render_service::{
    multi_body_word::WordProjection,
    studio_authoring::{compile, multi_body, prepare},
};
use crate::template_pkg::{authoring, compute_template_revision};
use crate::test_support::TempTestDir;
use std::io::{Cursor, Read, Write};

const BODY: &str = "<w:p><w:r><w:t>same</w:t></w:r></w:p>";
const FIXED: &str = "<w:p><w:r><w:rPr><w:strike/></w:rPr><w:t>Instruction</w:t></w:r></w:p>";
const MARKERS: &str = r#"<w:bookmarkStart w:id="42" w:name="_123"/><w:bookmarkEnd w:id="42"/>"#;
const EQUATION: &str = concat!(
    r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
    r#"<w:r><w:instrText>EQ \o(\s\up 6(n),\s\do 4(-2))</w:instrText></w:r>"#,
    r#"<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#
);
const TABLE: &str = concat!(
    r#"<w:tbl><w:tblPr><w:tblBorders><w:top w:val="double" w:sz="8"/></w:tblBorders></w:tblPr>"#,
    r#"<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>"#,
    r#"<w:tr><w:tc><w:p><w:r><w:t>Signature</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
);
const CARRIER: &str = concat!(
    r#"<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="1200"/></w:tabs><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>"#,
    r#"<w:pgNumType w:start="7"/></w:sectPr></w:pPr><w:r><w:t>First</w:t><w:tab/><w:t>section</w:t></w:r></w:p>"#,
);

fn part(bytes: &[u8], name: &str) -> String {
    let mut pkg = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut xml = String::new();
    pkg.by_name(name).unwrap().read_to_string(&mut xml).unwrap();
    xml
}

fn source(body: &str) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let ct = part(&tiny_source(), "[Content_Types].xml");
    let document = format!(
        r#"<w:document xmlns:w="{}"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#,
        crate::ooxml::spec::W_NS
    );
    for (name, xml) in [("[Content_Types].xml", ct), ("word/document.xml", document)] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn window(manager: &TemplateStudioSessionManager, req: &mut Request, index: usize) {
    select(manager, req, index..index + 1);
}

fn select(
    manager: &TemplateStudioSessionManager,
    req: &mut Request,
    range: std::ops::Range<usize>,
) {
    req.revision += 1;
    let generation = Uuid::new_v4();
    req.generation = generation.to_string();
    req.pdf_sha256 = format!("{:064x}", req.revision);
    req.children = range.clone().collect();
    let mut guard = manager.inner.lock().unwrap();
    let entry = guard.sessions.get_mut(&req.session_id).unwrap();
    entry.page_request = Some((req.revision, generation));
    entry.source_print = Some(Arc::new(SourcePrint {
        input: req.input_sha256.clone(),
        pdf: req.pdf_sha256.clone(),
        members: members(&StudioWordLayout {
            page_count: 1,
            pages: vec![page(range.map(line).collect())],
        }),
        pending: Default::default(),
        environment: "3".repeat(64),
    }));
}

fn approval(source: Request, review: Review) -> ConfirmStudioSourceRangeRequest {
    ConfirmStudioSourceRangeRequest {
        source,
        review,
        effective_profile: preset_modern_report(),
        heading_numbering_mode: None,
    }
}

fn approve(body: &str, left: usize, right: usize) -> (StudioFields, StudioDirectDraft) {
    let (manager, fields, mut req) = source_session(source(body));
    window(&manager, &mut req, right);
    req.retain = true;
    let retained = manager.review_studio_source_range(req.clone()).unwrap();
    req.retained.push(retained.review_id);
    req.retain = false;
    window(&manager, &mut req, left);
    let review = manager.review_studio_source_range(req.clone()).unwrap();
    assert_eq!(review.regions.len(), 2);
    assert_eq!(review.regions[0].start_child_idx, left);
    assert_eq!(review.regions[1].start_child_idx, right);
    let approval = approval(req, review);
    let changes = manager
        .confirm_studio_source_range(approval.clone())
        .unwrap();
    assert!(manager.confirm_studio_source_range(approval).is_err());
    (
        fields,
        StudioDirectDraft {
            effective_profile: preset_modern_report(),
            changes: Some(changes),
            heading_numbering_mode: None,
        },
    )
}

#[test]
fn native_regions_require_distinct_live_handles_and_exact_review_of_the_complete_set() {
    let (manager, _, mut req) = source_session(source(&format!("{BODY}{FIXED}{BODY}")));
    let review = |request: &Request| manager.review_studio_source_range(request.clone());
    req.children.clear();
    assert!(review(&req).is_err());
    req.retain = true;
    assert!(review(&req).is_err());
    req.children = vec![2];
    let right = review(&req).unwrap();
    assert!(manager
        .confirm_studio_source_range(approval(req.clone(), right.clone()))
        .is_err());
    req.retained.push(right.review_id.clone());
    for selection in [vec![2], vec![1], vec![1, 2]] {
        req.children = selection;
        assert!(review(&req).unwrap_err().contains("相邻"));
    }
    window(&manager, &mut req, 0);
    let left = review(&req).unwrap();
    req.retain = false;
    req.children.clear();
    let single = review(&req).unwrap();
    assert!(single.regions.is_empty());
    assert_eq!(single.start_child_idx, 2);
    req.retained.push(left.review_id.clone());
    let combined = review(&req).unwrap();
    assert_eq!(combined.start_child_idx, 0);
    assert_eq!(combined.regions.len(), 2);
    let confirm = |request: &Request, review: &Review| {
        manager.confirm_studio_source_range(approval(request.clone(), review.clone()))
    };
    let mut forged = combined.clone();
    forged.regions.pop();
    assert!(confirm(&req, &forged).is_err());
    let mut forged = req.clone();
    forged.retained.reverse();
    assert!(confirm(&forged, &combined).is_err());
    let mut forged = req.clone();
    forged.children = vec![0];
    assert!(confirm(&forged, &combined).is_err());
    manager
        .discard_studio_source_range(&req.session_id, 0, &combined.review_id)
        .unwrap();
    assert!(confirm(&req, &combined).is_err());
    let again = review(&req).unwrap();
    window(&manager, &mut req, 0);
    req.children.clear();
    assert!(confirm(&req, &again).is_err());
    let reviewed = review(&req).unwrap();
    let accepted = confirm(&req, &reviewed).unwrap();
    assert!(accepted.source_range.is_some());
    assert_eq!(accepted.source_region_count, Some(2));
    let next = review(&req).unwrap();
    manager
        .discard_studio_source_range(&req.session_id, 0, &left.review_id)
        .unwrap();
    assert!(confirm(&req, &next).is_err());
    assert!(review(&req).is_err());
}

#[test]
fn native_regions_keep_fixed_projections_immutable_during_replay() {
    let (fields, draft) = approve(&format!("{BODY}{FIXED}{BODY}"), 0, 2);
    let before = compile(&fields, draft.clone(), StudioPageMode::Authoring, None).unwrap();
    for count in [None, Some(1), Some(3)] {
        let mut forged = draft.clone();
        forged.changes.as_mut().unwrap().source_region_count = count;
        assert!(compile(&fields, forged, StudioPageMode::Authoring, None).is_err());
    }
    let mut edited = draft.clone();
    let update = |index: usize| {
        let mut block = before.doc.blocks[index].clone();
        let DocBlock::Paragraph { runs, .. } = &mut block else {
            panic!()
        };
        runs[0].text = "Change".into();
        StudioDirectOperation::Update {
            index,
            id: block.id().into(),
            block: Box::new(block),
        }
    };
    edited.changes.as_mut().unwrap().operations.push(update(0));
    let modified = compile(&fields, edited.clone(), StudioPageMode::Authoring, None).unwrap();
    assert!(part(&modified.bytes, "word/document.xml").contains("Change"));
    assert_eq!(before.owners, modified.owners);
    edited.changes.as_mut().unwrap().operations.push(update(1));
    assert!(compile(&fields, edited, StudioPageMode::Authoring, None).is_err());
    let restored = compile(&fields, draft, StudioPageMode::Authoring, None).unwrap();
    assert_eq!(before.doc.blocks, restored.doc.blocks);
    assert_eq!(before.owners, restored.owners);
}

#[test]
fn native_regions_keep_a_single_original_between_identical_writers_in_every_output() {
    for (body, left, right) in [
        (format!("{BODY}{FIXED}{BODY}"), 0, 2),
        (format!("{BODY}{MARKERS}{EQUATION}{FIXED}{BODY}"), 0, 5),
        (
            format!("{TABLE}{BODY}{FIXED}{CARRIER}{TABLE}{BODY}{TABLE}"),
            1,
            5,
        ),
    ] {
        let (fields, draft) = approve(&body, left, right);
        for view in [
            StudioPageMode::Authoring,
            StudioPageMode::Complete,
            StudioPageMode::Starting,
        ] {
            let result = compile(&fields, draft.clone(), view, None).unwrap();
            let xml = part(&result.bytes, "word/document.xml");
            assert_eq!(xml.matches("Instruction").count(), 1);
            assert_eq!(xml.matches("<w:strike").count(), 1);
            assert_eq!(xml.matches(">same<").count(), 2);
            assert!(xml.find(">same<").unwrap() < xml.find("Instruction").unwrap());
            assert!(xml.rfind(">same<").unwrap() > xml.find("Instruction").unwrap());
            assert_eq!(
                xml.matches("<w:tbl>").count(),
                body.matches("<w:tbl>").count()
            );
            assert_eq!(
                xml.matches("<w:sectPr>").count(),
                1 + body.matches("<w:sectPr>").count()
            );
        }
        let mut profile = preset_modern_report();
        profile.id = "tpl-native-regions".into();
        let prepared = prepare(&fields, profile, None, draft.changes.clone()).unwrap();
        let bytes = &prepared.bytes;
        assert!(part(bytes, "customXml/item1.xml").contains("urn:onedoc:template:v5"));
        assert!(!part(bytes, "word/document.xml").contains(">same<"));
        assert!(authoring::open(bytes).is_err());
        let master = multi_body::open_master(bytes, &compute_template_revision(bytes)).unwrap();
        let instance = master
            .initialize_writing("Example", "2026-01-01T00:00:00Z")
            .unwrap();
        let dir = TempTestDir::new("native-regions");
        let path = dir.path().join("detached.od");
        let saved = od_format::seed_multi_body(
            &path,
            &instance.initial,
            &instance.snapshot,
            &instance.revision,
        )
        .unwrap();
        let read = od_format::open_multi_body(&path).unwrap();
        assert_eq!(read.writing_revision(), saved.writing_revision());
        assert!(od_format::read_od_file(&path).is_err());
        let payload = read
            .editor_payload("detached.od", read.doc(), read.assets())
            .unwrap();
        assert_eq!(payload.manifest.schema_version, 2);
        assert_eq!(
            payload.manifest.required_capabilities.unwrap(),
            ["multi-body-v1", "native-regions-v1"]
        );
        let mut changed = read.doc().clone();
        let mut scope = MultiBodyScope::default();
        for i in [left, right] {
            let block = &mut changed.blocks[i];
            let DocBlock::Paragraph { runs, .. } = block else {
                panic!()
            };
            runs[0].text = if i == left {
                "Left ".repeat(600)
            } else {
                "Right".into()
            };
            scope
                .owner_ids
                .push(read.policy().block_owner_id(block.id()).unwrap());
        }
        let revised = read
            .save(&path, &path, &changed, read.assets(), &scope)
            .unwrap();
        let output = WordProjection::new(&revised, revised.doc(), revised.assets(), 1)
            .unwrap()
            .finish(BookmarkInjectionMode::Disabled)
            .unwrap();
        let xml = part(&output.docx, "word/document.xml");
        if body.contains(MARKERS) {
            assert!(xml.contains(&format!("{MARKERS}{EQUATION}{FIXED}")));
            assert_eq!(xml.matches(MARKERS).count(), 1);
            let preview = WordProjection::new(&revised, revised.doc(), revised.assets(), 2)
                .unwrap()
                .finish(BookmarkInjectionMode::Preview)
                .unwrap();
            assert!(part(&preview.docx, "word/document.xml").contains(MARKERS));
            assert_eq!(preview.placement.blocks[1].anchor_child, None);
            assert_eq!(preview.placement.blocks[2].anchor_child, None);
            assert_eq!(preview.placement.blocks[3].anchor_child, Some(3));
        }
        assert_eq!(xml.matches(FIXED).count(), 1);
        assert!(xml.find("Left ").unwrap() < xml.find(FIXED).unwrap());
        assert!(xml.find(FIXED).unwrap() < xml.find("Right").unwrap());
        assert_eq!(xml.matches(TABLE).count(), body.matches(TABLE).count());
        assert_eq!(xml.matches(CARRIER).count(), body.matches(CARRIER).count());
        assert_eq!(
            output.placement.section_properties.len(),
            1 + body.matches(CARRIER).count()
        );
        if body.contains(CARRIER) {
            assert_eq!(output.placement.blocks[3].section, 0);
            assert_eq!(output.placement.blocks[4].section, 1);
            let crate::models::DocBlock::Paragraph { runs, .. } = &revised.doc().blocks[3] else {
                panic!()
            };
            assert_eq!(runs[0].text, "First section");
        }
        let copy = revised
            .save(
                &path,
                &dir.path().join("copy.od"),
                revised.doc(),
                revised.assets(),
                &Default::default(),
            )
            .unwrap();
        assert_ne!(copy.doc().id, revised.doc().id);
        assert_ne!(copy.writing_revision(), revised.writing_revision());
    }
}

fn make_master() -> Vec<u8> {
    let (fields, draft) = approve(&format!("{BODY}{FIXED}{BODY}"), 0, 2);
    let mut profile = preset_modern_report();
    profile.id = "tpl-native-regions".into();
    prepare(&fields, profile, None, draft.changes)
        .unwrap()
        .bytes
}

#[test]
fn native_regions_reopen_from_pinned_library_and_republish_with_owners_intact() {
    let original = make_master();
    let library = TempTestDir::new("native-regions-library");
    let revision = compute_template_revision(&original);
    let master = multi_body::open_master(&original, &revision).unwrap();
    let entry = master.entry();
    assert_eq!(entry.source_kind, "multibody_master");
    assert_eq!(
        entry.slot_meta.as_ref().unwrap().kind,
        crate::models::TemplateSlotKind::BodyTag
    );
    authoring::multi_body::library::install(library.path(), &entry.id, &original).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let info = manager
        .open_library_session(
            library.path().to_owned(),
            crate::models::OpenStudioLibrarySessionRequest {
                template_id: entry.id.clone(),
                expected_revision: revision,
                expected_shell_hash: entry.shell_hash.clone(),
            },
        )
        .unwrap();
    manager
        .with_fields(&info.session_id, 0, |fields| {
            let mut profile = entry.profile.clone();
            profile.id = "tpl-native-regions-copy".into();
            let saved = prepare(fields, profile.clone(), None, None)?;
            let copy =
                multi_body::open_master(&saved.bytes, &compute_template_revision(&saved.bytes))?;
            assert_eq!(copy.body(), master.body());
            assert_eq!(copy.entry().id, profile.id);
            profile.page.margin_left_mm += 1.;
            assert!(prepare(fields, profile, None, None).is_err());
            Ok(())
        })
        .unwrap();
}

fn replace(bytes: &[u8], part: &str, before: &str, after: &str) -> Vec<u8> {
    let mut input = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut result = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut replaced = false;
    for i in 0..input.len() {
        let mut file = input.by_index(i).unwrap();
        if file.name() != part {
            result.raw_copy_file(file).unwrap();
            continue;
        }
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(file.compression())
            .last_modified_time(file.last_modified().unwrap());
        result.start_file(part, options).unwrap();
        assert!(text.contains(before));
        result
            .write_all(text.replace(before, after).as_bytes())
            .unwrap();
        replaced = true;
    }
    assert!(replaced);
    result.finish().unwrap().into_inner()
}

#[test]
fn native_regions_reject_downgraded_or_mixed_packages_at_each_boundary() {
    let bytes = make_master();
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let instance = master
        .initialize_writing("Example", "2026-01-01T00:00:00Z")
        .unwrap();
    for (before, after) in [
        ("urn:onedoc:template:v5", "urn:onedoc:template:v4"),
        ("native-regions-v1", "inline-fields-v1"),
        ("nativeRegionsDigest", "unusedDigest"),
        ("metaVersion=\"5\"", "metaVersion=\"4\""),
    ] {
        let mutated = replace(&bytes, "customXml/item1.xml", before, after);
        assert!(multi_body::open_master(&mutated, &compute_template_revision(&mutated)).is_err());
        let mutated = replace(&instance.snapshot, "customXml/item1.xml", before, after);
        assert!(multi_body::verify_writing(
            &mutated,
            &compute_template_revision(&mutated),
            &instance.initial.doc,
            &instance.initial.assets
        )
        .is_err());
    }
    for package in [&bytes, &instance.snapshot] {
        assert!(crate::template_pkg::validate_managed_odtpl_bytes(package).is_err());
        assert!(authoring::open(package).is_err());
    }
    let dir = TempTestDir::new("native-regions-tamper");
    let path = dir.path().join("example.od");
    od_format::seed_multi_body(
        &path,
        &instance.initial,
        &instance.snapshot,
        &instance.revision,
    )
    .unwrap();
    let original = std::fs::read(&path).unwrap();
    for (part, before, after) in [
        (
            "manifest.json",
            r#""schemaVersion": 2"#,
            r#""schemaVersion": 1"#,
        ),
        ("manifest.json", "native-regions-v1", "inline-fields-v1"),
        ("doc.xml", "Instruction", "Other"),
    ] {
        std::fs::write(&path, replace(&original, part, before, after)).unwrap();
        assert!(od_format::open_multi_body(&path).is_err());
        assert!(od_format::read_od_file(&path).is_err());
    }
}

#[test]
fn native_regions_validate_target_scope_and_stale_saves_before_replacement() {
    let bytes = make_master();
    let master = multi_body::open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let instance = master
        .initialize_writing("Example", "2026-01-01T00:00:00Z")
        .unwrap();
    let dir = TempTestDir::new("native-regions-edit");
    let path = dir.path().join("example.od");
    let file = od_format::seed_multi_body(
        &path,
        &instance.initial,
        &instance.snapshot,
        &instance.revision,
    )
    .unwrap();
    let initial = std::fs::read(&path).unwrap();
    let base = file.doc();
    let owner = file.policy().block_owner_id(base.blocks[0].id()).unwrap();
    let scope = MultiBodyScope {
        owner_ids: vec![owner.clone()],
        ..Default::default()
    };
    let target = |next: &crate::models::DocDocument| {
        od_format::validate_multi_body_source(
            file.policy(),
            base,
            next,
            od_format::MultiBodySource::Owner(&owner),
        )
    };
    let edit = |index: usize| {
        let mut d = base.clone();
        let DocBlock::Paragraph { runs, .. } = &mut d.blocks[index] else {
            panic!()
        };
        runs[0].text = "Proposal".into();
        d
    };
    let mut moved = base.clone();
    moved.blocks.swap(0, 2);
    for forged in [edit(1), edit(2), moved] {
        assert!(target(&forged).is_err());
        assert!(file.check_frame(&forged, file.assets(), &scope).is_err());
        assert!(file
            .save(&path, &path, &forged, file.assets(), &scope)
            .is_err());
        assert_eq!(std::fs::read(&path).unwrap(), initial);
    }
    let proposed = edit(0);
    target(&proposed).unwrap();
    let saved = file
        .save(&path, &path, &proposed, file.assets(), &scope)
        .unwrap();
    let live = std::fs::read(&path).unwrap();
    assert_ne!(live, initial);
    assert!(file
        .save(&path, &path, &proposed, file.assets(), &scope)
        .err()
        .unwrap()
        .contains("OD_REVISION_CONFLICT"));
    assert_eq!(std::fs::read(&path).unwrap(), live);
    assert_eq!(saved.writing_revision(), file.writing_revision());
}
