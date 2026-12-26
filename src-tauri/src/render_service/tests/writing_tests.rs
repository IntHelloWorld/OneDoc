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
