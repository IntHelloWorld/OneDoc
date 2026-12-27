use super::*;
use crate::models::{
    DocBlock, DocDocument, StudioWordBox, StudioWordLine, StudioWordMapPage, StudioWordRange,
    TextRun,
};
use crate::style_store::presets::preset_modern_report;
use uuid::Uuid;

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
            assert!(fields.direct_draft_id().is_err());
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
    assert_eq!(
        print.check(&req, &report).unwrap(),
        Review {
            start_child_idx: 1,
            end_child_idx_exclusive: 3,
            total_children: 4,
            tables: 0,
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
