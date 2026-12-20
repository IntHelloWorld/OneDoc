use super::super::protocol::WorkerOp;
use super::super::state::RenderServiceConfig;
use super::super::*;
use super::helpers::*;
use crate::common::crypto::sha256_hex;
use crate::models::{
    DocBlock, OpenStudioDraftSessionRequest, OpenStudioLibrarySessionRequest,
    RenderStudioPagesRequest, StudioDirectDraft, StudioPageDraft, StudioPageMode,
    StudioZoneSelection,
};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;
use std::sync::Arc;
use std::time::Duration;

struct Fixture {
    tmp: TempTestDir,
    render: RenderServiceManager,
    studio: TemplateStudioSessionManager,
    request: RenderStudioPagesRequest,
    stats: Arc<FakeStats>,
}

async fn setup(behaviors: Vec<Behavior>, missing_word: bool) -> Fixture {
    let tmp = TempTestDir::new("studio_pages");
    let (spawner, stats) = ScriptedSpawner::new(behaviors);
    let render = RenderServiceManager::with_deps(
        Some((tmp.path().join("cache"), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        if missing_word {
            Arc::new(FakeProber {
                engines: Vec::new(),
            })
        } else {
            word_prober()
        },
        None,
        RenderServiceConfig::default(),
    );
    let studio = TemplateStudioSessionManager::default();
    let path = tmp.path().join("reference.docx");
    fs::write(&path, minimal_docx_bytes("letter")).unwrap();
    let opened = studio
        .open_session(
            tmp.path(),
            &render,
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: path.to_string_lossy().into_owned(),
                role_map: None,
                base_profile: preset_modern_report(),
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    fs::remove_file(path).unwrap();
    let request = RenderStudioPagesRequest {
        session_id: opened.session_id,
        document_id: opened.source_doc_key,
        revision: 7,
        expected_field_revision: 0,
        mode: StudioPageMode::Reference,
        draft: None,
        direct_draft: None,
        map_pages: None,
        engine: "word".into(),
        timeout_ms: None,
    };
    Fixture {
        tmp,
        render,
        studio,
        request,
        stats,
    }
}

#[tokio::test]
async fn immutable_session_repaints_same_revision_and_leaves_no_cache() {
    let f = setup(vec![], false).await;
    let first = f
        .studio
        .render_pages(&f.render, f.request.clone())
        .await
        .unwrap();
    let second = f
        .studio
        .render_pages(&f.render, f.request.clone())
        .await
        .unwrap();
    assert_ne!(first.generation, second.generation);
    assert_eq!(first.input_sha256, second.input_sha256);
    assert_eq!(first.pdf_sha256, sha256_hex(&minimal_pdf_bytes("ok")));
    assert_eq!(first.environment_sha256, "a".repeat(64));
    assert_eq!(first.mode, StudioPageMode::Reference);
    assert_eq!(first.revision, 7);
    let execs = f.stats.executed_requests.lock().unwrap();
    assert_eq!(execs.len(), 2);
    for req in execs.iter() {
        assert_eq!(req.op, WorkerOp::StudioPages);
        assert_eq!(req.fields, Some(RenderFieldsMode::None));
        assert!(!std::path::Path::new(req.docx_path.as_ref().unwrap()).exists());
        assert!(!std::path::Path::new(req.pdf_path.as_ref().unwrap()).exists());
    }
    assert!(fs::read_dir(f.tmp.path().join("cache"))
        .unwrap()
        .all(|e| e.unwrap().path().is_dir()));
}

#[tokio::test]
async fn legacy_pages_refuse_unresolved_writing_occurrences_before_worker_dispatch() {
    let f = setup(vec![], false).await;
    let mut req = f.request;
    req.document_id = "legacy".into();
    req.mode = StudioPageMode::Authoring;
    let mut doc = sample_doc("legacy", "text");
    doc.blocks = serde_json::from_value(serde_json::json!([{
        "type":"paragraph","id":"host","runs":[
            {"text":"\u{fffc}","fieldRef":"o_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
        ]
    }]))
    .unwrap();
    req.draft = Some(Box::new(StudioPageDraft {
        doc,
        effective_profile: preset_modern_report(),
        role_map: None,
        heading_numbering_mode: None,
        zone_selection: Some(StudioZoneSelection::StyleOnly),
    }));
    assert!(f
        .studio
        .render_pages(&f.render, req)
        .await
        .unwrap_err()
        .contains("填写项"));
    assert!(f.stats.executed_requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn requires_matching_view_document_revision_and_explicit_draft() {
    let f = setup(vec![], false).await;
    let mut req = f.request;
    req.document_id = "other".into();
    assert!(f.studio.render_pages(&f.render, req.clone()).await.is_err());
    req.mode = StudioPageMode::Authoring;
    assert!(f.studio.render_pages(&f.render, req.clone()).await.is_err());
    req.draft = Some(Box::new(StudioPageDraft {
        doc: sample_doc("other", "draft"),
        effective_profile: preset_modern_report(),
        role_map: None,
        heading_numbering_mode: None,
        zone_selection: Some(StudioZoneSelection::StyleOnly),
    }));
    req.expected_field_revision = 1;
    assert!(f.studio.render_pages(&f.render, req.clone()).await.is_err());
    req.expected_field_revision = 0;
    req.engine = "wps".into();
    assert!(f.studio.render_pages(&f.render, req.clone()).await.is_err());
    req.engine = "word".into();
    for mode in [
        StudioPageMode::Authoring,
        StudioPageMode::Complete,
        StudioPageMode::Starting,
    ] {
        req.mode = mode;
        let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
        assert_eq!(page.mode, mode);
        assert_eq!(page.document_id, "other");
    }
    req.revision -= 1;
    assert!(f
        .studio
        .render_pages(&f.render, req)
        .await
        .unwrap_err()
        .contains("STALE"));
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn timeout_recovers_and_absent_word_does_not_substitute_another_engine() {
    let mut f = setup(
        vec![Behavior::Hang {
            delay_ms: 5_000,
            office_pids: vec![123],
        }],
        false,
    )
    .await;
    f.request.timeout_ms = Some(50);
    assert!(f
        .studio
        .render_pages(&f.render, f.request.clone())
        .await
        .unwrap_err()
        .contains("超时"));
    assert_eq!(
        f.stats.killed_office_pids.lock().unwrap().as_slice(),
        &[vec![123]]
    );
    f.request.timeout_ms = None;
    f.studio.render_pages(&f.render, f.request).await.unwrap();

    let f = setup(vec![], true).await;
    assert!(f
        .studio
        .render_pages(&f.render, f.request)
        .await
        .unwrap_err()
        .contains("Word"));
    assert!(f.stats.executed_requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn discard_completed_work_after_refresh_or_close() {
    for close in [false, true] {
        let f = setup(
            vec![Behavior::Success {
                delay_ms: 160,
                pages: 1,
                office_pids: vec![921],
            }],
            false,
        )
        .await;
        let render = f.render.clone();
        let studio = f.studio.clone();
        let request = f.request.clone();
        let job = tokio::spawn(async move { studio.render_pages(&render, request).await });
        tokio::time::timeout(Duration::from_secs(5), async {
            while f.stats.executed_requests.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .unwrap();
        if close {
            let dir = f.studio.session_dir_of(&f.request.session_id).unwrap();
            f.studio
                .close_session(&f.render, &f.request.session_id)
                .unwrap();
            assert!(!dir.exists());
        } else {
            f.studio.render_pages(&f.render, f.request).await.unwrap();
        }
        assert!(job.await.unwrap().unwrap_err().contains("STALE"));
    }
}

#[tokio::test]
async fn page_requests_reject_duplicates_before_queuing_or_accepting_stale_worker_output() {
    let f = setup(vec![], false).await;
    let mut request = f.request;
    for pages in [
        vec![],
        vec![0],
        vec![1, 2, 1],
        vec![1, 2, 3, 4, 5, 6],
        vec![u32::MAX],
    ] {
        request.map_pages = Some(pages);
        assert!(f
            .studio
            .render_pages(&f.render, request.clone())
            .await
            .unwrap_err()
            .contains("页码"));
    }
    assert!(f.stats.executed_requests.lock().unwrap().is_empty());
    request.map_pages = Some(vec![3, 1]);
    // The legacy worker fixture returns a PDF only. The manager must never
    // pair it with a map retained from a previous request.
    assert!(f
        .studio
        .render_pages(&f.render, request)
        .await
        .unwrap_err()
        .contains("映射"));
    let execs = f.stats.executed_requests.lock().unwrap();
    assert_eq!(execs[0].op, WorkerOp::StudioPages);
    assert_eq!(execs[0].map_pages.as_ref().unwrap(), &[3, 1]);
}

fn direct(mut request: RenderStudioPagesRequest) -> RenderStudioPagesRequest {
    request.document_id = studio_session::studio_draft_doc_key(&request.session_id);
    request.mode = StudioPageMode::Authoring;
    request.direct_draft = Some(Box::new(StudioDirectDraft {
        effective_profile: preset_modern_report(),
        changes: None,
        heading_numbering_mode: Some("suppress".into()),
    }));
    request
}

#[tokio::test]
async fn direct_pages_print_only_pinned_content_and_reject_mixed_inputs() {
    let f = setup(vec![], false).await;
    let reference = f
        .studio
        .render_pages(&f.render, f.request.clone())
        .await
        .unwrap();
    let req = direct(f.request);
    let json = serde_json::to_value(&req).unwrap();
    assert!(json.get("draft").is_none());
    assert!(json["directDraft"].get("doc").is_none());
    for key in ["doc", "roleMap", "zoneSelection", "ordinaryBlocks"] {
        let mut bad = json.clone();
        bad["directDraft"][key] = serde_json::json!({});
        assert!(serde_json::from_value::<RenderStudioPagesRequest>(bad).is_err());
    }
    for key in ["draft", "directDraft", "zoneSelection"] {
        let mut bad = json.clone();
        bad[key] = serde_json::Value::Null;
        assert!(serde_json::from_value::<RenderStudioPagesRequest>(bad).is_err());
    }
    let page = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_eq!(page.mode, StudioPageMode::Authoring);
    assert!(reference.direct_content.is_none());
    assert!(serde_json::to_value(&reference)
        .unwrap()
        .get("directContent")
        .is_none());
    assert!(page.direct_content.is_some());
    assert_eq!(page.document_id, req.document_id);
    assert_ne!(page.input_sha256, reference.input_sha256);

    let mut bad = Vec::new();
    for mode in [
        StudioPageMode::Reference,
        StudioPageMode::Complete,
        StudioPageMode::Starting,
    ] {
        bad.push(RenderStudioPagesRequest {
            mode,
            ..req.clone()
        });
    }
    bad.push(RenderStudioPagesRequest {
        document_id: reference.document_id,
        ..req.clone()
    });
    bad.push(RenderStudioPagesRequest {
        expected_field_revision: 1,
        ..req.clone()
    });
    bad.push(RenderStudioPagesRequest {
        revision: req.revision - 1,
        ..req.clone()
    });
    let mut mixed = req.clone();
    mixed.draft = Some(Box::new(StudioPageDraft {
        doc: sample_doc(&req.document_id, "forged"),
        effective_profile: preset_modern_report(),
        role_map: None,
        heading_numbering_mode: None,
        zone_selection: Some(StudioZoneSelection::StyleOnly),
    }));
    bad.push(mixed.clone());
    mixed.direct_draft = None;
    bad.push(mixed);
    let mut invalid = req.clone();
    invalid
        .direct_draft
        .as_mut()
        .unwrap()
        .heading_numbering_mode = Some("unknown".into());
    bad.push(invalid);
    let mut invalid = req.clone();
    invalid
        .direct_draft
        .as_mut()
        .unwrap()
        .effective_profile
        .page
        .width_mm = 0.0;
    bad.push(invalid);
    for candidate in bad {
        assert!(f.studio.render_pages(&f.render, candidate).await.is_err());
    }
    f.studio
        .with_fields(&req.session_id, 0, |fields| {
            f.studio.publish_fields(fields, None, None, false)
        })
        .unwrap();
    let replay = RenderStudioPagesRequest {
        expected_field_revision: 1,
        ..req
    };
    assert!(f.studio.render_pages(&f.render, replay).await.is_err());
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn direct_edits_use_the_pinned_word_baseline_and_never_queue_a_stale_plan() {
    let f = setup(vec![], false).await;
    let mut req = direct(f.request);
    let first = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    let observed = first.direct_content.unwrap();
    assert_eq!(observed.base_hash.len(), 64);
    assert!(observed
        .base_hash
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
    let mut block = observed.blocks[0].clone();
    let DocBlock::Paragraph { runs, .. } = &mut block else {
        panic!("expected a paragraph")
    };
    runs[0].text = "重复  中文".into();
    let id = block.id().to_string();
    req.revision += 1;
    let draft = req.direct_draft.as_mut().unwrap();
    draft.effective_profile.name = "Edited".into();
    draft.changes = Some(crate::models::StudioDirectChanges {
        base_hash: observed.base_hash.clone(),
        operations: vec![crate::models::StudioDirectOperation::Update {
            index: 0,
            id,
            block: Box::new(block.clone()),
        }],
    });
    let updated = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_ne!(updated.input_sha256, first.input_sha256);
    let changed = updated.direct_content.unwrap();
    assert_eq!(changed.blocks[0], block);
    assert_eq!(changed.base_hash, observed.base_hash);
    req.revision += 1;
    let changes = req.direct_draft.as_mut().unwrap().changes.take().unwrap();
    let undo = f.studio.render_pages(&f.render, req.clone()).await.unwrap();
    assert_eq!(undo.direct_content, Some(observed));
    let another = setup(vec![], false).await;
    let mut forged = direct(another.request);
    forged.direct_draft.as_mut().unwrap().changes = Some(changes);
    assert!(another
        .studio
        .render_pages(&another.render, forged)
        .await
        .unwrap_err()
        .contains("STUDIO_PAGE_STALE"));
    assert!(another.stats.executed_requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn direct_library_pages_reject_legacy_sessions_and_external_replacement() {
    let f = setup(
        vec![Behavior::Success {
            delay_ms: 200,
            pages: 1,
            office_pids: vec![42],
        }],
        false,
    )
    .await;
    let dir = f.tmp.path();
    let mut profile = preset_modern_report();
    profile.id = "tpl-page-test".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let legacy =
        crate::template_pkg::build_builtin_dotx_from_parts(seed, "external_dotx", None).unwrap();
    let legacy_entry = crate::template_pkg::read_dotx_entry_from_bytes(&legacy).unwrap();
    let path = dir.join(format!("{}.dotx", profile.id));
    let open = |entry: &crate::models::DotxTemplateEntry| {
        let info = f
            .studio
            .open_library_session(
                dir.into(),
                OpenStudioLibrarySessionRequest {
                    template_id: entry.id.clone(),
                    expected_revision: entry.template_revision.clone().unwrap(),
                    expected_shell_hash: entry.shell_hash.clone(),
                },
            )
            .unwrap();
        let mut req = direct(RenderStudioPagesRequest {
            session_id: info.session_id,
            ..f.request.clone()
        });
        req.direct_draft.as_mut().unwrap().effective_profile = entry.profile.clone();
        req
    };
    fs::write(&path, &legacy).unwrap();
    assert!(f
        .studio
        .render_pages(&f.render, open(&legacy_entry))
        .await
        .is_err());
    let prepared = f
        .studio
        .with_fields(&f.request.session_id, 0, |fields| {
            studio_authoring::prepare(fields, profile, None, None)
        })
        .unwrap();
    fs::write(&path, &prepared.bytes).unwrap();
    let request = open(&prepared.master.entry);
    let studio = f.studio.clone();
    let render = f.render.clone();
    let retry = request.clone();
    let job = tokio::spawn(async move { studio.render_pages(&render, request).await });
    tokio::time::timeout(Duration::from_secs(5), async {
        while f.stats.executed_requests.lock().unwrap().is_empty() && !job.is_finished() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    if job.is_finished() {
        panic!("Expected a pending print, got {:?}", job.await);
    }
    fs::write(&path, &legacy).unwrap();
    assert!(job
        .await
        .unwrap()
        .unwrap_err()
        .contains("TEMPLATE_CAS_CONFLICT"));
    assert!(f
        .studio
        .render_pages(&f.render, retry)
        .await
        .unwrap_err()
        .contains("TEMPLATE_CAS_CONFLICT"));
    assert_eq!(f.stats.executed_requests.lock().unwrap().len(), 1);
    assert_eq!(fs::read(&path).unwrap(), legacy);
}
