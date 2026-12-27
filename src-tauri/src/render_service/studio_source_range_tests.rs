use super::*;
use crate::models::{
    DocBlock, DocDocument, StudioWordBox, StudioWordLine, StudioWordMapPage, StudioWordRange,
    TextRun,
};
use crate::style_store::presets::preset_modern_report;
use uuid::Uuid;

#[path = "studio_source_regions_tests.rs"]
mod native_regions;

#[test]
fn source_first_keeps_only_an_in_memory_snapshot_and_structural_metadata() {
    let tmp = crate::test_support::TempTestDir::new("source-open");
    let (_, _, bytes) = fixture();
    let path = tmp.path().join("test.docx");
    std::fs::write(&path, &bytes).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let session = manager
        .open_source_range_session(crate::models::OpenStudioSourceRequest {
            source_file_path: path.to_string_lossy().into_owned(),
            source_first: true,
            base_profile: preset_modern_report(),
        })
        .unwrap();
    std::fs::remove_file(&path).unwrap();
    manager
        .with_fields(&session.session_id, 0, |fields| {
            assert!(fields.current(None).is_err());
            assert!(crate::render_service::studio_authoring::prepare(
                fields,
                preset_modern_report(),
                None,
                None
            )
            .is_err());
            Ok(())
        })
        .unwrap();
    let wire = serde_json::to_value(&session).unwrap();
    for private in ["importedDoc", "sourceRenderPath", "sourceFilePath"] {
        assert!(wire.get(private).is_none());
    }
    assert_eq!(
        manager.get_source_bytes(&session.session_id).unwrap(),
        bytes
    );
}

#[test]
fn source_selection_rejects_an_unreferenced_embedded_package() {
    use std::io::{Cursor, Write};
    let (_, _, bytes) = fixture();
    let mut zip = zip::ZipWriter::new_append(Cursor::new(bytes)).unwrap();
    zip.start_file(
        "word/media/hidden.dat",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(b"PK\x03\x04payload").unwrap();
    let malicious = zip.finish().unwrap().into_inner();
    assert!(
        crate::render_service::studio_page_input::check_range_source(&malicious)
            .unwrap_err()
            .contains("hidden.dat")
    );
}

fn line(i: usize) -> StudioWordLine {
    let start = i as i32 * 5;
    StudioWordLine {
        bounds: StudioWordBox {
            x: 0.,
            y: 0.,
            width: 10.,
            height: 10.,
        },
        range: StudioWordRange {
            story: 1,
            start,
            end: start + 5,
            text: "text\r".into(),
            positions: None,
            owner: Some(StudioWordOwner {
                child_index: i,
                block_id: format!("source:{i}"),
                paragraph_start: start,
                paragraph_end: start + 5,
                zone: StudioWordZone::Source,
                marks: vec![],
                unit: Some(StudioWordUnit {
                    ordinal: i,
                    kind: Kind::Paragraph,
                    picture_count: 0,
                    generated_prefix: None,
                    trailing_spacer: false,
                }),
            }),
        },
        line_type: 0,
        rectangle: 1,
    }
}

fn page(lines: Vec<StudioWordLine>) -> StudioWordMapPage {
    StudioWordMapPage {
        page_number: 1,
        lines,
        cells: vec![],
        pictures: vec![],
    }
}

fn fixture() -> (Request, SourcePrint, Vec<u8>) {
    let request = Request {
        session_id: "source-test".into(),
        revision: 7,
        field_revision: 0,
        generation: Uuid::new_v4().to_string(),
        input_sha256: "1".repeat(64),
        pdf_sha256: "2".repeat(64),
        children: vec![1, 2],
        retain: false,
        retained: vec![],
    };
    let doc = DocDocument {
        id: "sample".into(),
        title: "title".into(),
        style_profile_id: "modern-report".into(),
        fields: None,
        updated_at: "".into(),
        blocks: (0..4)
            .map(|n| DocBlock::Paragraph {
                id: format!("b-{n}"),
                runs: vec![TextRun::plain("text")],
                artwork: None,
                indent: None,
                align: None,
                layout_ref: None,
            })
            .collect(),
    };
    let bytes = crate::docx_compiler::compile_docx_bytes(&doc, &preset_modern_report()).unwrap();
    let print = SourcePrint {
        pending: Default::default(),
        environment: "3".repeat(64),
        input: request.input_sha256.clone(),
        pdf: request.pdf_sha256.clone(),
        members: members(&StudioWordLayout {
            page_count: 1,
            pages: vec![page((0..4).map(line).collect())],
        }),
    };
    (request, print, bytes)
}

#[test]
fn reviews_all_physical_members_and_rejects_split_or_displaced_content() {
    let (mut req, mut print, bytes) = fixture();
    let mut report = inspect_native_boundaries(&bytes).unwrap();
    let review = print.check(&req, &report).unwrap();
    assert_eq!(
        review,
        Review {
            review_id: review.review_id.clone(),
            start_child_idx: 1,
            end_child_idx_exclusive: 3,
            total_children: 4,
            tables: 0,
            regions: vec![],
        }
    );
    report.children[2].kind = DocxBodyChildKind::Table;
    assert!(print.check(&req, &report).is_err());
    print.members.get_mut(&2).unwrap().unit.kind = Kind::Table;
    assert_eq!(print.check(&req, &report).unwrap().tables, 1);
    for indexes in [
        vec![],
        vec![0, 1, 2, 3],
        vec![2, 1],
        vec![1, 3],
        vec![1, 1],
        vec![usize::MAX],
    ] {
        req.children = indexes;
        assert!(print.check(&req, &report).is_err());
    }
    req.children = vec![1, 2];
    for i in [1, 3] {
        report.cut_boundaries[i].allowed = false;
        assert!(print.check(&req, &report).is_err());
        report.cut_boundaries[i].allowed = true;
    }
    report.children[1].has_section_break = true;
    assert!(print.check(&req, &report).is_err());
    report.children[1].has_section_break = false;
    print.members.get_mut(&2).unwrap().unit.ordinal += 1;
    assert!(print.check(&req, &report).is_err());
}

#[test]
fn requires_every_line_and_anchor_from_the_same_source() {
    let (req, mut print, bytes) = fixture();
    let report = inspect_native_boundaries(&bytes).unwrap();
    let mut a = line(1);
    a.range.end = 7;
    let mut b = line(1);
    b.range.start = 7;
    let mut next = page(vec![b, line(2)]);
    next.page_number = 2;
    let mut layout = StudioWordLayout {
        page_count: 2,
        pages: vec![page(vec![a]), next],
    };
    print.members = members(&layout);
    assert!(print.check(&req, &report).is_ok());
    layout.pages.remove(0);
    print.members = members(&layout);
    assert!(print.check(&req, &report).is_err());
    for case in 0..5 {
        let mut first = line(1);
        let owner = first.range.owner.as_mut().unwrap();
        match case {
            0 => owner.zone = StudioWordZone::Editable,
            1 => owner.unit.as_mut().unwrap().picture_count = 1,
            2 => owner.unit.as_mut().unwrap().kind = Kind::Boundary,
            3 => owner.block_id = "source:3".into(),
            _ => first.range.story = 2,
        }
        print.members = members(&StudioWordLayout {
            page_count: 1,
            pages: vec![page(vec![first, line(2)])],
        });
        assert!(print.check(&req, &report).is_err());
    }
}

fn tiny_source() -> Vec<u8> {
    use std::io::{Cursor, Write};
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (part, xml) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        (
            "word/document.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:strike/></w:rPr><w:t>Cover</w:t></w:r></w:p><w:p><w:r><w:t>text</w:t></w:r></w:p><w:p><w:r><w:t>text</w:t></w:r></w:p><w:p><w:r><w:t>End</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>"#,
        ),
    ] {
        archive
            .start_file(part, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(xml.as_bytes()).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn source_session(bytes: Vec<u8>) -> (TemplateStudioSessionManager, StudioFields, Request) {
    let (req, print, _) = fixture();
    let manager = TemplateStudioSessionManager::default();
    let mut fields = StudioFields::new(&req.session_id, bytes, None, None);
    fields.source_first = true;
    let entry = StudioSessionEntry {
        session_dir: None,
        fields: fields.clone(),
        base_profile: preset_modern_report(),
        base_role_map: Default::default(),
        double_numbering: None,
        page_request: Some((7, Uuid::parse_str(&req.generation).unwrap())),
        direct_print: None,
        source_print: Some(Arc::new(print)),
        highest_revision: 0,
        completed_revision: 0,
        last_engine: None,
    };
    manager
        .inner
        .lock()
        .unwrap()
        .sessions
        .insert(req.session_id.clone(), entry);
    (manager, fields, req)
}

fn numbered_source(instruction: &str) -> Vec<u8> {
    use std::io::{Cursor, Write};
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    let r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let mime = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    let footer = format!(
        r#"<w:ftr xmlns:w="{w}"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:r><w:t>NativeOnly</w:t></w:r><w:fldSimple w:instr="{instruction}"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>"#
    );
    let doc = format!(
        r#"<w:document xmlns:w="{w}" xmlns:r="{r}"><w:body>
        <w:p><w:pPr><w:ind w:firstLineChars="200" w:firstLine="400"/></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>
        <w:p><w:r><w:t>text</w:t></w:r></w:p><w:p><w:r><w:t>text</w:t></w:r></w:p>
        <w:p><w:r><w:t>End</w:t></w:r></w:p>
        <w:sectPr><w:footerReference w:type="default" r:id="f"/><w:footerReference w:type="first" r:id="first"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#
    );
    let types = format!(
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/word/document.xml" ContentType="{mime}.document.main+xml"/>
        <Override PartName="/word/styles.xml" ContentType="{mime}.styles+xml"/>
        <Override PartName="/word/footer1.xml" ContentType="{mime}.footer+xml"/>
        <Override PartName="/word/footer2.xml" ContentType="{mime}.footer+xml"/></Types>"#
    );
    let rels = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="f" Type="{r}/footer" Target="footer1.xml"/><Relationship Id="first" Type="{r}/footer" Target="footer2.xml"/><Relationship Id="s" Type="{r}/styles" Target="styles.xml"/></Relationships>"#
    );
    let styles = format!(
        r#"<w:styles xmlns:w="{w}"><w:style w:type="paragraph" w:styleId="Base"/><w:style w:type="paragraph" w:styleId="Footer"><w:basedOn w:val="Base"/></w:style></w:styles>"#
    );
    for (part, xml) in [
        ("[Content_Types].xml", types),
        ("word/document.xml", doc),
        ("word/_rels/document.xml.rels", rels),
        ("word/styles.xml", styles),
        (
            "word/footer2.xml",
            footer.replace("NativeOnly", "DormantOnly"),
        ),
        ("word/footer1.xml", footer),
    ] {
        archive
            .start_file(part, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(xml.as_bytes()).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

#[test]
fn live_and_dormant_footers_stay_native_across_publication_and_replay() {
    use crate::models::{ConfirmStudioSourceRangeRequest, StudioDirectDraft};
    use crate::render_service::studio_authoring::{compile, prepare};
    use std::io::{Cursor, Read};
    assert!(crate::template_pkg::authoring::native_slot(&numbered_source("DATE"), 1, 3).is_err());
    let (manager, fields, req) = source_session(numbered_source("PAGE"));
    let mut profile = preset_modern_report();
    profile.id = "tpl-native-story".into();
    let changes = manager
        .confirm_studio_source_range(ConfirmStudioSourceRangeRequest {
            review: manager.review_studio_source_range(req.clone()).unwrap(),
            source: req,
            effective_profile: profile.clone(),
            heading_numbering_mode: None,
        })
        .unwrap();
    let saved = prepare(&fields, profile.clone(), None, Some(changes.clone())).unwrap();
    let master = crate::template_pkg::authoring::open(&saved.bytes).unwrap();
    check_native_reopen(&manager, &master.entry, &saved.bytes);
    let proof = compile(
        &fields,
        StudioDirectDraft {
            effective_profile: profile,
            changes: Some(changes),
            heading_numbering_mode: None,
        },
        StudioPageMode::Starting,
        None,
    )
    .unwrap();
    assert_eq!(proof.doc.blocks.len(), 2);
    assert!(proof.shell.prefix_xml.contains("w:firstLineChars"));
    let mut zip = zip::ZipArchive::new(Cursor::new(proof.bytes)).unwrap();
    for (part, secret) in [
        ("word/footer1.xml", "NativeOnly"),
        ("word/footer2.xml", "DormantOnly"),
    ] {
        assert!(!serde_json::to_string(&proof.settings)
            .unwrap()
            .contains(secret));
        assert!(!serde_json::to_string(&master.entry.profile)
            .unwrap()
            .contains(secret));
        let mut xml = String::new();
        zip.by_name(part).unwrap().read_to_string(&mut xml).unwrap();
        assert_eq!(xml, master.shell.footers[part]);
        assert!(xml.contains(secret));
        assert_eq!(xml.matches(r#"w:instr="PAGE""#).count(), 1);
    }
}

#[test]
fn confirmed_span_is_session_bound_replayable_and_keeps_native_ends() {
    use crate::models::{
        ConfirmStudioSourceRangeRequest, StudioDirectDraft, StudioDirectOperation,
    };
    use crate::render_service::studio_authoring::{compile, prepare};
    let (manager, fields, req) = source_session(tiny_source());
    let check = || ConfirmStudioSourceRangeRequest {
        source: req.clone(),
        review: manager.review_studio_source_range(req.clone()).unwrap(),
        effective_profile: preset_modern_report(),
        heading_numbering_mode: None,
    };
    let cancelled = check();
    let discard = |r: &ConfirmStudioSourceRangeRequest| {
        manager
            .discard_studio_source_range(
                &r.source.session_id,
                r.source.field_revision,
                &r.review.review_id,
            )
            .unwrap()
    };
    discard(&cancelled);
    assert!(manager.confirm_studio_source_range(cancelled).is_err());
    let late = check();
    let orphan = manager.confirm_studio_source_range(late.clone()).unwrap();
    let old = check();
    discard(&late);
    assert!(prepare(&fields, preset_modern_report(), None, Some(orphan)).is_err());
    let current = check();
    let confirm = |r| manager.confirm_studio_source_range(r);
    assert!(confirm(old).is_err());
    let mut wrong = current.clone();
    wrong.review.total_children += 1;
    assert!(confirm(wrong).is_err());
    let mut wrong = current.clone();
    wrong.source.children.pop();
    assert!(confirm(wrong).is_err());
    let mut wrong = current.clone();
    wrong.source.pdf_sha256.push('1');
    assert!(confirm(wrong).is_err());
    let mut wrong = current.clone();
    wrong.heading_numbering_mode = Some("unknown".into());
    assert!(confirm(wrong).is_err());
    let mut changes = confirm(current.clone()).unwrap();
    assert!(confirm(current).is_err());
    assert!(changes.operations.is_empty());
    let other = StudioFields::new("other", tiny_source(), None, None);
    assert!(prepare(&other, preset_modern_report(), None, Some(changes.clone())).is_err());
    let mut drift = preset_modern_report();
    drift.typography.body.color = "FF0000".into();
    assert!(prepare(&fields, drift, None, Some(changes.clone())).is_err());
    let mut spoof = changes.clone();
    spoof.base_hash.push('1');
    assert!(prepare(&fields, preset_modern_report(), None, Some(spoof)).is_err());
    let mut publication = preset_modern_report();
    publication.id = "tpl-source-reopen".into();
    publication.name = "Reviewed text".into();
    let prepared = prepare(&fields, publication, None, Some(changes.clone())).unwrap();
    let master = crate::template_pkg::authoring::open(&prepared.bytes).unwrap();
    check_native_reopen(&manager, &master.entry, &prepared.bytes);
    assert_eq!(master.blocks.len(), 2);
    assert!(!master
        .shell
        .settings_xml
        .as_deref()
        .unwrap()
        .contains("compatibilityMode"));
    assert!(!master
        .shell
        .styles_xml
        .as_deref()
        .unwrap()
        .contains("docDefaults"));
    assert!(master.shell.prefix_xml.contains("w:strike"));
    assert!(master.shell.suffix_xml.contains("End"));
    let make_draft = |changes| StudioDirectDraft {
        effective_profile: preset_modern_report(),
        changes: Some(changes),
        heading_numbering_mode: None,
    };
    let wire = serde_json::to_value(make_draft(changes.clone())).unwrap();
    let draft: StudioDirectDraft = serde_json::from_value(wire).unwrap();
    let proof = compile(&fields, draft, StudioPageMode::Starting, None).unwrap();
    assert_eq!(proof.doc.blocks.len(), 2);
    let mut unsupported = changes.clone();
    unsupported.operations.push(StudioDirectOperation::SetPage {
        page: Box::new(preset_modern_report().page),
        header_footer: Box::new(preset_modern_report().header_footer),
    });
    assert!(prepare(&fields, preset_modern_report(), None, Some(unsupported)).is_err());
    let mut block = master.blocks[0].clone();
    let DocBlock::Paragraph { runs, .. } = &mut block else {
        panic!()
    };
    runs[0].text = "updated".into();
    changes.operations.push(StudioDirectOperation::Update {
        index: 0,
        id: block.id().into(),
        block: Box::new(block.clone()),
    });
    let edited = compile(
        &fields,
        make_draft(changes),
        StudioPageMode::Authoring,
        None,
    )
    .unwrap();
    assert_eq!(edited.doc.blocks[0], block);
    assert_eq!(edited.shell.prefix_xml, master.shell.prefix_xml);
    assert_eq!(edited.shell.suffix_xml, master.shell.suffix_xml);
}

fn check_native_reopen(
    manager: &TemplateStudioSessionManager,
    entry: &crate::models::DotxTemplateEntry,
    bytes: &[u8],
) {
    let root = crate::test_support::TempTestDir::new("native-slot-library");
    std::fs::write(root.path().join(format!("{}.dotx", entry.id)), bytes).unwrap();
    let info = manager
        .open_library_session(
            root.path().to_owned(),
            crate::models::OpenStudioLibrarySessionRequest {
                template_id: entry.id.clone(),
                expected_revision: entry.template_revision.clone().unwrap(),
                expected_shell_hash: entry.shell_hash.clone(),
            },
        )
        .unwrap();
    manager
        .with_fields(&info.session_id, 0, |fields| {
            use crate::render_service::studio_authoring::prepare;
            let mut profile = entry.profile.clone();
            prepare(fields, profile.clone(), None, None)?;
            let choice = &entry.double_numbering.as_ref().unwrap().recommended_choice;
            let other = if choice == "suppress" {
                "native"
            } else {
                "suppress"
            };
            assert!(prepare(fields, profile.clone(), Some(other), None).is_err());
            profile.page.margin_top_mm += 1.;
            assert!(prepare(fields, profile, None, None).is_err());
            Ok(())
        })
        .unwrap();
}

#[test]
fn stale_or_replaced_reference_cannot_be_reviewed() {
    let (req, print, bytes) = fixture();
    let manager = TemplateStudioSessionManager::default();
    let entry = StudioSessionEntry {
        session_dir: None,
        fields: StudioFields::new(&req.session_id, bytes, None, None),
        base_profile: preset_modern_report(),
        base_role_map: Default::default(),
        double_numbering: None,
        page_request: Some((7, Uuid::parse_str(&req.generation).unwrap())),
        direct_print: None,
        source_print: Some(Arc::new(print)),
        highest_revision: 0,
        completed_revision: 0,
        last_engine: None,
    };
    manager
        .inner
        .lock()
        .unwrap()
        .sessions
        .insert(req.session_id.clone(), entry);
    assert!(manager.review_studio_source_range(req.clone()).is_ok());
    for case in 0..6 {
        let mut other = req.clone();
        match case {
            0 => other.session_id.push('1'),
            1 => other.revision += 1,
            2 => other.generation.push('1'),
            3 => other.field_revision += 1,
            4 => other.input_sha256.push('1'),
            _ => other.pdf_sha256.push('1'),
        }
        assert!(manager.review_studio_source_range(other).is_err());
    }
    manager
        .inner
        .lock()
        .unwrap()
        .sessions
        .get_mut(&req.session_id)
        .unwrap()
        .source_print = None;
    assert!(manager.review_studio_source_range(req).is_err());
}
