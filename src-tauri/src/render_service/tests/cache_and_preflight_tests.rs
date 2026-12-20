use super::super::cache::{build_cache_key_material, hash_cache_key, RenderCache};
use super::super::protocol::{OLE2_MAGIC, ZIP_LOCAL_MAGIC};
use super::super::state::RenderServiceConfig;
use super::super::transport::EngineProber;
use super::super::*;
use super::helpers::*;
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[tokio::test]
async fn test_cache_hit_and_external_docx_forces_fields_none_and_rejects_ole2() {
    let tmp = TempTestDir::new("onedoc_rs_cache_ext");
    let (spawner, stats) = ScriptedSpawner::new(vec![
        Behavior::Success {
            delay_ms: 5,
            pages: 4,
            office_pids: vec![77_001],
        },
        Behavior::Success {
            delay_ms: 5,
            pages: 5,
            office_pids: vec![77_001],
        },
    ]);
    let events: Arc<Mutex<Vec<RenderProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let ev_sink = events.clone();
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().join("cache"), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        Some(Arc::new(move |ev| ev_sink.lock().unwrap().push(ev))),
        RenderServiceConfig::default(),
    );

    let style = preset_modern_report();
    let doc = sample_doc("doc-cache", "同一输入两次调用");
    let req = RenderDocxPdfRequest {
        doc_key: "od:doc-cache".to_string(),
        request_id: Some(1),
        docx_path: None,
        doc: Some(doc.clone()),
        style: Some(style.clone()),
        workspace_root: None,
        od_path: None,
        native_template_id: None,
        native_shell_hash: None,
        native_template_revision: None,
        heading_numbering_mode: None,
        markup: Some(RenderMarkupMode::Final),
        fields: Some(RenderFieldsMode::Toc),
        engine: None,
        timeout_ms: Some(1_000),
    };
    let first = mgr.render_docx_pdf(req.clone()).await.unwrap();
    assert!(first.ok && !first.cached);
    let second = mgr.render_docx_pdf(req).await.unwrap();
    assert!(second.ok && second.cached);
    assert_eq!(first.pdf_path, second.pdf_path);
    assert_eq!(second.pages, Some(4));

    // External .docx must force fields: None even if caller passes Toc.
    let ext_docx = tmp.path().join("external.docx");
    fs::write(&ext_docx, minimal_docx_bytes("ext")).unwrap();

    // Corrupt ZIP header-only external .docx must fail fast during bookmark staging.
    let bad_zip_docx = tmp.path().join("corrupt-zip.docx");
    let mut bad_zip = ZIP_LOCAL_MAGIC.to_vec();
    bad_zip.extend_from_slice(b"dummy-ooxml-payload");
    fs::write(&bad_zip_docx, &bad_zip).unwrap();
    let bad_zip_err = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "docx:bad-zip".to_string(),
            request_id: Some(10),
            docx_path: Some(bad_zip_docx.to_string_lossy().to_string()),
            doc: None,
            style: None,
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(1_000),
        })
        .await
        .unwrap_err();
    assert!(!bad_zip_err.is_empty());

    let ext_res = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "docx:ext".to_string(),
            request_id: Some(2),
            docx_path: Some(ext_docx.to_string_lossy().to_string()),
            doc: None,
            style: None,
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: Some(RenderMarkupMode::All),
            fields: Some(RenderFieldsMode::Toc),
            engine: None,
            timeout_ms: Some(1_000),
        })
        .await
        .unwrap();
    assert!(ext_res.ok && !ext_res.cached);
    {
        let execs = stats.executed_requests.lock().unwrap();
        assert_eq!(execs.len(), 2);
        assert_eq!(execs[0].fields, Some(RenderFieldsMode::Toc));
        assert_eq!(execs[1].fields, Some(RenderFieldsMode::None));
        assert_eq!(execs[1].markup, Some(RenderMarkupMode::All));
    }

    // OLE2 encrypted header must fail preflight before touching worker.
    let enc_docx = tmp.path().join("encrypted.docx");
    let mut ole2 = OLE2_MAGIC.to_vec();
    ole2.extend_from_slice(b"encrypted-content");
    fs::write(&enc_docx, &ole2).unwrap();
    let enc_err = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "docx:enc".to_string(),
            request_id: Some(3),
            docx_path: Some(enc_docx.to_string_lossy().to_string()),
            doc: None,
            style: None,
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(1_000),
        })
        .await
        .unwrap_err();
    assert!(enc_err.contains("[ENCRYPTED_DOCX]"));
    assert_eq!(stats.executed_requests.lock().unwrap().len(), 2);
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|e| e.stage == RenderStage::Completed && e.cached == Some(true)));
}

#[tokio::test]
async fn test_worker_explicit_failure_degrades_gracefully_and_emits_failed_stage() {
    let tmp = TempTestDir::new("onedoc_rs_fail");
    let (spawner, _stats) =
        ScriptedSpawner::new(vec![Behavior::Fail("模拟 COM 密码拒开".to_string())]);
    let events: Arc<Mutex<Vec<RenderProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let ev_sink = events.clone();
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        Some(Arc::new(move |ev| ev_sink.lock().unwrap().push(ev))),
        RenderServiceConfig::default(),
    );

    let res = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:fail".to_string(),
            request_id: Some(99),
            docx_path: None,
            doc: Some(sample_doc("d-fail", "fail-case")),
            style: Some(preset_modern_report()),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(1_000),
        })
        .await
        .unwrap();

    assert!(!res.ok);
    assert_eq!(res.degraded_to_approx, Some(true));
    assert_eq!(res.needs_user_open_in_word, None);
    assert!(res.error.as_deref().unwrap().contains("模拟 COM 密码拒开"));
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|e| e.stage == RenderStage::Failed));
}

#[test]
fn test_lru_cache_eviction_and_key_uniqueness() {
    let tmp = TempTestDir::new("onedoc_rs_lru");
    let cache = RenderCache::with_limits(tmp.path().to_path_buf(), 256, 2);

    let k1 = hash_cache_key(&build_cache_key_material(
        "h1",
        RenderEngineKind::Word,
        "16",
        "fp",
        RenderMarkupMode::Final,
        RenderFieldsMode::None,
    ));
    let k2 = hash_cache_key(&build_cache_key_material(
        "h2",
        RenderEngineKind::Wps,
        "12",
        "fp",
        RenderMarkupMode::Final,
        RenderFieldsMode::None,
    ));
    let k3 = hash_cache_key(&build_cache_key_material(
        "h3",
        RenderEngineKind::Word,
        "16",
        "fp",
        RenderMarkupMode::All,
        RenderFieldsMode::Toc,
    ));
    assert_ne!(k1, k2);
    assert_ne!(k1, k3);

    cache
        .put(
            &k1,
            &minimal_pdf_bytes("1"),
            Some(1),
            RenderEngineKind::Word,
            Some("16"),
        )
        .unwrap();
    cache
        .put(
            &k2,
            &minimal_pdf_bytes("2"),
            Some(2),
            RenderEngineKind::Wps,
            Some("12"),
        )
        .unwrap();
    // Touch k1 so k2 becomes least-recently-used.
    assert!(cache.lookup(&k1).is_some());
    cache
        .put(
            &k3,
            &minimal_pdf_bytes("3"),
            Some(3),
            RenderEngineKind::Word,
            Some("16"),
        )
        .unwrap();

    assert!(cache.lookup(&k1).is_some());
    assert!(
        cache.lookup(&k2).is_none(),
        "LRU entry k2 should be evicted"
    );
    assert!(cache.lookup(&k3).is_some());

    let leftover_tmp = fs::read_dir(cache.dir())
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().ends_with(".tmp"));
    assert!(!leftover_tmp);
}

#[tokio::test]
async fn test_early_cancel_preflight_error_and_no_engine_emit_terminal_progress_events() {
    struct SlowProber {
        delay_ms: u64,
        engines: Vec<DetectedRenderEngine>,
    }
    impl EngineProber for SlowProber {
        fn probe(&self) -> Vec<DetectedRenderEngine> {
            if self.delay_ms > 0 {
                std::thread::sleep(Duration::from_millis(self.delay_ms));
            }
            self.engines.clone()
        }
        fn font_fingerprint(&self) -> String {
            "fp-slow".to_string()
        }
    }

    // 1. Cancel during pre-worker Compiling stage emits RenderStage::Cancelled.
    {
        let tmp = TempTestDir::new("onedoc_rs_early_cancel");
        let (spawner, _stats) = ScriptedSpawner::new(vec![]);
        let events: Arc<Mutex<Vec<RenderProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_sink = events.clone();
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            Arc::new(SlowProber {
                delay_ms: 40,
                engines: word_prober().probe(),
            }),
            Some(Arc::new(move |ev| ev_sink.lock().unwrap().push(ev))),
            RenderServiceConfig::default(),
        );
        let m1 = mgr.clone();
        let style = preset_modern_report();
        let doc = sample_doc("d-ec", "early-cancel");
        let h = tokio::spawn(async move {
            m1.render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:early-cancel".to_string(),
                request_id: Some(77),
                docx_path: None,
                doc: Some(doc),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap()
        });
        tokio::time::sleep(Duration::from_millis(10)).await;
        let cancel_res = mgr.cancel_render("od:early-cancel", Some(77));
        assert!(cancel_res.cancelled_active);
        let res = h.await.unwrap();
        assert_eq!(res.cancelled, Some(true));
        let recorded = events.lock().unwrap();
        assert!(
            recorded
                .iter()
                .any(|e| e.doc_key == "od:early-cancel" && e.stage == RenderStage::Cancelled),
            "expected terminal Cancelled progress event after early active cancel"
        );
    }

    // 2. Preflight error after Compiling (e.g. OLE2 encrypted file) emits RenderStage::Failed.
    {
        let tmp = TempTestDir::new("onedoc_rs_preflight_fail_ev");
        let (spawner, _stats) = ScriptedSpawner::new(vec![]);
        let events: Arc<Mutex<Vec<RenderProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_sink = events.clone();
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().join("cache"), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            Some(Arc::new(move |ev| ev_sink.lock().unwrap().push(ev))),
            RenderServiceConfig::default(),
        );
        let enc_path = tmp.path().join("locked.docx");
        fs::write(&enc_path, OLE2_MAGIC).unwrap();
        let err = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "docx:locked".to_string(),
                request_id: Some(78),
                docx_path: Some(enc_path.to_string_lossy().to_string()),
                doc: None,
                style: None,
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap_err();
        assert!(err.contains("[ENCRYPTED_DOCX]"));
        let recorded = events.lock().unwrap();
        assert!(
            recorded
                .iter()
                .any(|e| e.doc_key == "docx:locked" && e.stage == RenderStage::Failed),
            "expected terminal Failed progress event after preflight error"
        );
    }

    // 3. Missing engines degrades and emits RenderStage::Failed rather than stranding at Compiling.
    {
        let tmp = TempTestDir::new("onedoc_rs_no_engine_ev");
        let (spawner, _stats) = ScriptedSpawner::new(vec![]);
        let events: Arc<Mutex<Vec<RenderProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_sink = events.clone();
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            Arc::new(FakeProber { engines: vec![] }),
            Some(Arc::new(move |ev| ev_sink.lock().unwrap().push(ev))),
            RenderServiceConfig::default(),
        );
        let res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:no-eng".to_string(),
                request_id: Some(79),
                docx_path: None,
                doc: Some(sample_doc("d-ne", "no-eng")),
                style: Some(preset_modern_report()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(!res.ok && res.degraded_to_approx == Some(true));
        let recorded = events.lock().unwrap();
        assert!(recorded
            .iter()
            .any(|e| e.doc_key == "od:no-eng" && e.stage == RenderStage::Failed));
    }
}
