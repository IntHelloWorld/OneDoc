use super::*;
use crate::render_service::multi_body::{build_master, open_master, MasterBody, MasterOwner};
use crate::render_service::multi_body_word::WordProjection;
use crate::template_pkg::{self, authoring, compute_template_revision};
use serde_json::json;

fn projection(linked: bool) -> WordProjection {
    let root = TempTestDir::new("writing-render");
    let seed = crate::docx_compiler::build_builtin_shell_seed(&preset_modern_report()).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, None).unwrap();
    let mut owners: Vec<_> = (1..=3)
        .map(|n| MasterOwner {
            id: format!("r_{n:032x}"),
            lineage_key: format!("l_{n:032x}"),
            fixed: n == 2,
            blocks: serde_json::from_value(if n == 2 {
                json!([{"type":"paragraph","id":"lock","runs":[{"text":"Frozen"}]}])
            } else {
                json!([{"type":"heading","id":format!("h{n}"),"level":1,"text":"Plan"}])
            })
            .unwrap(),
        })
        .collect();
    if linked {
        owners[0].blocks.insert(
            0,
            serde_json::from_value(
                json!({"type":"toc","id":"table","title":"Contents","maxLevel":1}),
            )
            .unwrap(),
        );
    }
    let body = MasterBody {
        owners,
        form: None,
        example_ids: vec![],
    };
    let bytes = build_master(&shell, &body).unwrap();
    let master = open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let a = master
        .initialize_writing("Draft", "2026-12-26T10:00:00Z")
        .unwrap();
    let source = crate::od_format::seed_multi_body(
        &root.path().join("x.od"),
        &a.initial,
        &a.snapshot,
        &a.revision,
    )
    .unwrap();
    WordProjection::new(&source, source.doc(), source.assets(), 3).unwrap()
}

fn manager(
    path: &Path,
    scripts: Vec<RoundPdfScript>,
    word: bool,
) -> (RenderServiceManager, Arc<TocScriptedSpawner>) {
    let worker = TocScriptedSpawner::new(scripts);
    let prober = if word {
        word_prober()
    } else {
        Arc::new(FakeProber { engines: vec![] })
    };
    let manager = RenderServiceManager::with_deps(
        Some((path.to_owned(), 4 * 1024 * 1024, 32)),
        Arc::new(SharedTocSpawner(worker.clone())),
        prober,
        None,
        RenderServiceConfig::default(),
    );
    (manager, worker)
}

fn measurement(source: &WordProjection) -> RoundPdfScript {
    let outlines: Vec<_> = source
        .outline()
        .iter()
        .zip([2, 4])
        .map(|(h, p)| {
            let name = format!("odtoc1{}", &block_bookmark_name(&h.block_id)[2..]);
            assert!(source.measurement_destinations().contains(name.as_str()));
            (name, p)
        })
        .collect();
    assert_eq!(outlines.len(), 2);
    RoundPdfScript {
        total_pages: 4,
        outlines,
    }
}

#[tokio::test]
async fn fresh_word_rounds_and_final_pdf_use_the_committed_bookmarks_only() {
    let source = projection(true);
    let script = measurement(&source);
    let root = TempTestDir::new("word-repeated");
    let (mgr, worker) = manager(root.path(), vec![script.clone()], true);
    let out = mgr
        .render_multi_body_word(source, "new".into(), true, || true)
        .await
        .unwrap();
    assert_eq!(out.pages, Some(4));
    assert!(out.bytes.starts_with(b"%PDF-"));
    assert_eq!(worker.calls(), 3);
    let inputs = worker.captured_inputs();
    for input in &inputs {
        assert_eq!(input.markup, Some(RenderMarkupMode::Final));
        assert_eq!(input.fields, Some(RenderFieldsMode::None));
        assert!(input.document_xml.contains(">Frozen</w:t>"));
        for (name, _) in &script.outlines {
            assert!(input.document_xml.contains(&format!("w:name=\"{name}\"")));
        }
    }
    let last = &inputs[2].document_xml;
    assert!(!last.contains("w:dirty=\"true\""));
    for page in [2, 4] {
        assert!(last.contains(&format!(">{page}</w:t>")));
    }
    assert_cache_dir_clean(root.path());
    mgr.stop_sync();
}

#[tokio::test]
async fn no_word_still_allows_unlinked_docx_only() {
    let root = TempTestDir::new("word-absent");
    let (mgr, worker) = manager(root.path(), vec![], false);
    let out = mgr
        .render_multi_body_word(projection(false), "simple".into(), false, || true)
        .await
        .unwrap();
    assert!(out.bytes.starts_with(b"PK"));
    assert_eq!(out.pages, None);
    for (linked, pdf) in [(false, true), (true, false), (true, true)] {
        assert!(mgr
            .render_multi_body_word(projection(linked), "missing".into(), pdf, || true)
            .await
            .is_err());
    }
    assert_eq!(worker.calls(), 0);
    assert_cache_dir_clean(root.path());
    mgr.stop_sync();
}

#[tokio::test]
async fn missing_and_duplicate_measurements_or_a_changed_final_page_fail_cleanly() {
    for mode in 0..4 {
        let source = projection(true);
        let first = measurement(&source);
        let mut bad = first.clone();
        match mode {
            0 => {
                bad.outlines.pop();
            }
            1 => bad
                .outlines
                .push((bad.outlines[1].0.to_ascii_uppercase(), 4)),
            2 => bad.total_pages += 1,
            _ => bad.outlines[1].1 -= 1,
        }
        let scripts = if mode < 2 {
            vec![bad]
        } else {
            vec![first.clone(), first, bad]
        };
        let root = TempTestDir::new("word-stale");
        let (mgr, worker) = manager(root.path(), scripts, true);
        assert!(
            mgr.render_multi_body_word(source, "invalid".into(), true, || true)
                .await
                .is_err(),
            "{mode}"
        );
        assert_eq!(worker.calls(), if mode < 2 { 1 } else { 3 });
        assert_cache_dir_clean(root.path());
        mgr.stop_sync();
    }
}

#[tokio::test]
async fn identical_docx_never_reuses_a_previous_pdf() {
    let root = TempTestDir::new("word-now");
    let scripts = [1, 3].map(|total_pages| RoundPdfScript {
        total_pages,
        outlines: vec![],
    });
    let (mgr, worker) = manager(root.path(), scripts.into(), true);
    let mut out = vec![];
    for i in 1..=2 {
        out.push(
            mgr.render_multi_body_word(projection(false), format!("print-{i}"), true, || true)
                .await
                .unwrap()
                .pages,
        );
    }
    assert_eq!(out, [Some(1), Some(3)]);
    let inputs = worker.captured_inputs();
    assert_eq!(inputs.len(), 2);
    assert_eq!(inputs[0].document_xml, inputs[1].document_xml);
    assert_cache_dir_clean(root.path());
    mgr.stop_sync();
}

#[tokio::test]
async fn superseded_word_job_does_not_schedule_later_rounds() {
    let source = projection(true);
    let root = TempTestDir::new("word-superseded");
    let (mgr, worker) = manager(root.path(), vec![measurement(&source)], true);
    let result = mgr
        .render_multi_body_word(source, "obsolete".into(), true, || worker.calls() == 0)
        .await;
    assert!(result.is_err());
    assert_eq!(worker.calls(), 1);
    assert_cache_dir_clean(root.path());
    mgr.stop_sync();
}

#[tokio::test]
async fn direct_contents_reinspect_the_verified_pagination_and_discard_stale_inputs() {
    use crate::models::{
        OpenStudioLibrarySessionRequest, RenderStudioPagesRequest, StudioDirectDraft,
        StudioPageMode,
    };
    let tmp = TempTestDir::new("direct-toc");
    let dir = tmp.path();
    let id = "b-cccccccccccccccccccccccccccccccc";
    let mut profile = preset_modern_report();
    profile.id = "tpl-pages".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, None).unwrap();
    let blocks = toc_doc(&[(id, "Summary", 1)]).blocks;
    let bytes = authoring::encode(&shell, blocks, None, None).unwrap();
    let entry = authoring::open(&bytes).unwrap().entry;
    fs::write(dir.join("tpl-pages.dotx"), &bytes).unwrap();
    let studio = TemplateStudioSessionManager::default();
    let session = studio
        .open_library_session(
            dir.into(),
            OpenStudioLibrarySessionRequest {
                template_id: entry.id,
                expected_revision: entry.template_revision.unwrap(),
                expected_shell_hash: entry.shell_hash,
            },
        )
        .unwrap();
    let mut request = RenderStudioPagesRequest {
        document_id: studio_session::studio_draft_doc_key(&session.session_id),
        session_id: session.session_id,
        revision: 2,
        expected_field_revision: 0,
        engine: "word".into(),
        timeout_ms: None,
        map_pages: None,
        window: None,
        mode: StudioPageMode::Authoring,
        draft: None,
        direct_draft: Some(Box::new(StudioDirectDraft {
            effective_profile: entry.profile,
            heading_numbering_mode: None,
            changes: None,
        })),
    };
    let destination = format!("odtoc1{}", &block_bookmark_name(id)[2..]);
    let (render, worker) = manager(
        &dir.join("cache"),
        vec![
            RoundPdfScript {
                total_pages: 5,
                outlines: vec![(destination.clone(), 3)],
            },
            RoundPdfScript {
                total_pages: 5,
                outlines: vec![(destination, 4)],
            },
        ],
        true,
    );
    let result = studio.render_pages(&render, request.clone()).await.unwrap();
    let direct = result.direct_content.unwrap();
    assert_eq!(direct.settings.printed_labels[id], "4");
    assert_eq!(worker.calls(), 4);
    let inputs = worker.captured_inputs();
    assert_eq!(inputs[2].document_xml, inputs[3].document_xml);
    assert!(inputs[3].document_xml.contains(">4</w:t>"));
    assert!(!inputs[3].document_xml.contains("w:dirty=\"true\""));
    let target = serde_json::from_value(json!({"sessionId":request.session_id,"target":{
        "kind":"direct","index":1,"id":id,"childIdx":4,
        "baseHash":direct.base_hash,"inputSha256":result.input_sha256,"draft":request.direct_draft
    }}))
    .unwrap();
    let inspect = || {
        studio.inspect_direct_format(&target, |bytes, normalized| {
            Ok(template_pkg::inspect_source_location(bytes, normalized)?.report)
        })
    };
    assert_eq!(inspect().unwrap().child_idx, Some(4));
    request.revision = 1;
    assert!(studio
        .render_pages(&render, request.clone())
        .await
        .unwrap_err()
        .contains("STUDIO_PAGE_STALE"));
    assert_eq!(worker.calls(), 4);
    let (missing, broken) = manager(
        &dir.join("cache2"),
        vec![RoundPdfScript {
            total_pages: 2,
            outlines: vec![],
        }],
        true,
    );
    request.revision = 3;
    assert!(studio.render_pages(&missing, request).await.is_err());
    assert_eq!(broken.calls(), 1);
    assert!(inspect().unwrap_err().contains("STUDIO_PAGE_STALE"));
    render.stop_sync();
    missing.stop_sync();
}

#[tokio::test]
async fn direct_proof_toc_keeps_the_same_destination_during_each_fresh_measurement() {
    use crate::models::{
        OpenStudioLibrarySessionRequest, RenderStudioPagesRequest, StudioDirectDraft,
        StudioPageMode,
    };
    let tmp = TempTestDir::new("direct-proof-toc");
    let dir = tmp.path();
    let mut profile = preset_modern_report();
    profile.id = "tpl-two-proofs".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, None).unwrap();
    let blocks = serde_json::from_value(json!([
        {"type":"toc","id":"contents","maxLevel":1},
        {"type":"paragraph","id":"sample","runs":[{"text":"PRIVATE_BODY"}]},
        {"type":"heading","id":"live","level":1,"text":"Live"}
    ]))
    .unwrap();
    let bytes =
        authoring::encode_master(&shell, blocks, None, None, vec!["sample".into()]).unwrap();
    let entry = authoring::open(&bytes).unwrap().entry;
    fs::write(dir.join("tpl-two-proofs.dotx"), &bytes).unwrap();
    let studio = TemplateStudioSessionManager::default();
    let session = studio
        .open_library_session(
            dir.into(),
            OpenStudioLibrarySessionRequest {
                template_id: entry.id,
                expected_revision: entry.template_revision.unwrap(),
                expected_shell_hash: entry.shell_hash,
            },
        )
        .unwrap();
    let mut request = RenderStudioPagesRequest {
        document_id: studio_session::studio_draft_doc_key(&session.session_id),
        session_id: session.session_id,
        revision: 0,
        expected_field_revision: 0,
        engine: "word".into(),
        timeout_ms: None,
        map_pages: None,
        window: None,
        mode: StudioPageMode::Complete,
        draft: None,
        direct_draft: Some(Box::new(StudioDirectDraft {
            effective_profile: entry.profile,
            heading_numbering_mode: None,
            changes: None,
        })),
    };
    let mut destinations = Vec::new();
    for (revision, mode, label) in [
        (1, StudioPageMode::Complete, 5),
        (2, StudioPageMode::Starting, 3),
        (3, StudioPageMode::Starting, 2),
    ] {
        request.revision = revision;
        request.mode = mode;
        let cache = dir.join(format!("cache-{revision}"));
        let (render, worker) = manager(
            &cache,
            vec![RoundPdfScript {
                total_pages: label,
                outlines: vec![("@first-linked-heading".into(), label)],
            }],
            true,
        );
        let result = studio.render_pages(&render, request.clone()).await.unwrap();
        assert!(result.direct_content.is_none() && result.layout.is_none());
        let inputs = worker.captured_inputs();
        assert_eq!(inputs.len(), 3);
        let target = |i: usize| {
            inputs[i]
                .document_xml
                .split(" PAGEREF ")
                .nth(1)
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .to_owned()
        };
        assert_eq!(target(0), target(1));
        assert_eq!(target(1), target(2));
        assert!(!destinations.contains(&target(0)));
        destinations.push(target(0));
        assert!(inputs[1].document_xml.contains(&format!(">{label}</w:t>")));
        assert_eq!(inputs[1].document_xml, inputs[2].document_xml);
        for input in inputs {
            assert_eq!(
                input.document_xml.contains("PRIVATE_BODY"),
                mode == StudioPageMode::Complete
            );
            assert_eq!(input.fields, Some(RenderFieldsMode::None));
        }
        assert_cache_dir_clean(&cache);
        render.stop_sync();
    }
}
