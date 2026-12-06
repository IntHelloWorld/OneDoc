use super::cache::{build_cache_key_material, hash_cache_key, RenderCache};
use super::engines::{
    build_detected_engines_list, build_engines_status, classify_docx_progid,
    extract_exe_path_from_command_line, resolve_effective_docx_progid, DocxHostPreference,
    EngineProbeInputs,
};
use super::protocol::{
    inspect_docx_magic_bytes, parse_worker_outbound_line, WorkerOutboundFrame, WorkerPidsEvent,
    WorkerRequest, WorkerResponse, OLE2_MAGIC, REJECT_PASSWORD_SENTINEL, ZIP_LOCAL_MAGIC,
};
use super::state::RenderServiceConfig;
use super::transport::{BoxFuture, EngineProber, ShutdownHandler, WorkerSession, WorkerSpawner};
use super::{
    DetectedRenderEngine, RenderDocxPdfRequest, RenderEngineKind, RenderFieldsMode,
    RenderMarkupMode, RenderProgressEvent, RenderServiceManager, RenderStage,
};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn minimal_pdf_bytes(marker: &str) -> Vec<u8> {
    format!("%PDF-1.4\n% {marker}\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n").into_bytes()
}

fn sample_doc(id: &str, text: &str) -> DocDocument {
    DocDocument {
        id: id.to_string(),
        title: "渲染测试文档".to_string(),
        style_profile_id: "modern-report".to_string(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun {
                text: text.to_string(),
                bold: None,
                italic: None,
                underline: None,
                code: None,
                color: None,
            }],
            align: None,
            indent: None,
        }],
    }
}

#[derive(Clone)]
enum Behavior {
    Success {
        delay_ms: u64,
        pages: u32,
        office_pids: Vec<u32>,
    },
    Hang {
        delay_ms: u64,
        office_pids: Vec<u32>,
    },
    Fail(String),
}

struct FakeProber {
    engines: Vec<DetectedRenderEngine>,
}

impl EngineProber for FakeProber {
    fn probe(&self) -> Vec<DetectedRenderEngine> {
        self.engines.clone()
    }
    fn font_fingerprint(&self) -> String {
        "fp-test-v1".to_string()
    }
}

fn word_prober() -> Arc<dyn EngineProber> {
    Arc::new(FakeProber {
        engines: vec![DetectedRenderEngine {
            kind: RenderEngineKind::Word,
            display_name: "Microsoft Word".to_string(),
            version: Some("16.0".to_string()),
            is_truth_grade: true,
            is_default_docx_host: true,
        }],
    })
}

#[derive(Default)]
struct FakeStats {
    spawn_count: AtomicUsize,
    executed_requests: Mutex<Vec<WorkerRequest>>,
    killed_office_pids: Mutex<Vec<Vec<u32>>>,
    kill_count: AtomicUsize,
    graceful_shutdown_calls: AtomicUsize,
    graceful_shutdown_succeeds: AtomicBool,
}

struct ScriptedSpawner {
    behaviors: Mutex<Vec<Behavior>>,
    stats: Arc<FakeStats>,
}

impl ScriptedSpawner {
    fn new(behaviors: Vec<Behavior>) -> (Arc<Self>, Arc<FakeStats>) {
        let stats = Arc::new(FakeStats::default());
        (
            Arc::new(Self {
                behaviors: Mutex::new(behaviors),
                stats: stats.clone(),
            }),
            stats,
        )
    }
}

struct ScriptedSession {
    worker_pid: u32,
    spawner: Arc<ScriptedSpawner>,
}

// Route spawn through Arc<ScriptedSpawner> so sessions pop from shared queue.
struct SharedScriptedSpawner(Arc<ScriptedSpawner>);

impl WorkerSpawner for SharedScriptedSpawner {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
        let idx = self.0.stats.spawn_count.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(Box::new(ScriptedSession {
            worker_pid: 50_000 + idx as u32,
            spawner: self.0.clone(),
        }))
    }
}

impl WorkerSession for ScriptedSession {
    fn worker_pid(&self) -> Option<u32> {
        Some(self.worker_pid)
    }

    fn shutdown_handler(&self) -> Option<ShutdownHandler> {
        let stats = self.spawner.stats.clone();
        Some(Arc::new(move || {
            stats.graceful_shutdown_calls.fetch_add(1, Ordering::SeqCst);
            stats.graceful_shutdown_succeeds.load(Ordering::SeqCst)
        }))
    }

    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
        Box::pin(async move {
            self.spawner
                .stats
                .executed_requests
                .lock()
                .unwrap()
                .push(req.clone());

            let behavior = {
                let mut list = self.spawner.behaviors.lock().unwrap();
                if list.is_empty() {
                    Behavior::Success {
                        delay_ms: 5,
                        pages: 1,
                        office_pids: vec![91_001],
                    }
                } else {
                    list.remove(0)
                }
            };

            let engine = req.engine.unwrap_or(RenderEngineKind::Word);
            match behavior {
                Behavior::Success {
                    delay_ms,
                    pages,
                    office_pids,
                } => {
                    on_pids(WorkerPidsEvent {
                        id: req.id,
                        event: "worker_pids".to_string(),
                        engine,
                        word_pid: office_pids.first().copied(),
                        pids: office_pids.clone(),
                    });
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let pdf_path = PathBuf::from(req.pdf_path.as_deref().unwrap());
                    fs::write(&pdf_path, minimal_pdf_bytes("ok")).unwrap();
                    Ok(WorkerResponse {
                        id: req.id,
                        ok: true,
                        pages: Some(pages),
                        ms: delay_ms,
                        engine,
                        engine_version: Some("16.0".to_string()),
                        word_pid: office_pids.first().copied(),
                        error: None,
                    })
                }
                Behavior::Hang {
                    delay_ms,
                    office_pids,
                } => {
                    on_pids(WorkerPidsEvent {
                        id: req.id,
                        event: "worker_pids".to_string(),
                        engine,
                        word_pid: office_pids.first().copied(),
                        pids: office_pids,
                    });
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    Err("unexpected wake from simulated hang".to_string())
                }
                Behavior::Fail(msg) => Ok(WorkerResponse {
                    id: req.id,
                    ok: false,
                    pages: None,
                    ms: 1,
                    engine,
                    engine_version: Some("16.0".to_string()),
                    word_pid: None,
                    error: Some(msg),
                }),
            }
        })
    }

    fn kill_session(&mut self, tracked_office_pids: &[u32]) {
        self.spawner.stats.kill_count.fetch_add(1, Ordering::SeqCst);
        self.spawner
            .stats
            .killed_office_pids
            .lock()
            .unwrap()
            .push(tracked_office_pids.to_vec());
    }
}

#[tokio::test]
async fn test_queue_coalescing_renders_only_first_and_last_of_ten_rapid_requests() {
    let tmp = TempTestDir::new("onedoc_rs_coalesce");
    let (spawner, stats) = ScriptedSpawner::new(vec![
        Behavior::Success {
            delay_ms: 80,
            pages: 1,
            office_pids: vec![70_001],
        },
        Behavior::Success {
            delay_ms: 10,
            pages: 2,
            office_pids: vec![70_001],
        },
    ]);
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let style = preset_modern_report();
    let mut handles = Vec::new();
    for i in 1..=10u64 {
        let m = mgr.clone();
        let doc = sample_doc("doc-1", &format!("版本 {i}"));
        let st = style.clone();
        handles.push(tokio::spawn(async move {
            m.render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:doc-1".to_string(),
                request_id: Some(i),
                docx_path: None,
                doc: Some(doc),
                style: Some(st),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: Some(RenderMarkupMode::Final),
                fields: Some(RenderFieldsMode::None),
                engine: None,
                timeout_ms: Some(2_000),
            })
            .await
            .unwrap()
        }));
        if i == 1 {
            // Let dispatcher start #1 so #2..#10 coalesce behind it.
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    let mut results = Vec::new();
    for h in handles {
        results.push(h.await.unwrap());
    }

    assert!(results[0].ok, "first request must execute and succeed");
    assert_eq!(results[0].pages, Some(1));
    for mid in &results[1..9] {
        assert!(!mid.ok);
        assert_eq!(mid.superseded, Some(true));
        assert_eq!(mid.cancelled, Some(true));
    }
    assert!(results[9].ok, "last request must execute and succeed");
    assert_eq!(results[9].pages, Some(2));
    assert_eq!(
        stats.executed_requests.lock().unwrap().len(),
        2,
        "only first and last changes should hit worker"
    );
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn test_timeout_watchdog_kills_word_pid_respawns_once_and_recovers_then_circuit_breaks() {
    let tmp = TempTestDir::new("onedoc_rs_watchdog");
    let (spawner, stats) = ScriptedSpawner::new(vec![
        Behavior::Hang {
            delay_ms: 2_000,
            office_pids: vec![88_101],
        },
        Behavior::Success {
            delay_ms: 5,
            pages: 3,
            office_pids: vec![88_102],
        },
        Behavior::Hang {
            delay_ms: 2_000,
            office_pids: vec![88_201],
        },
        Behavior::Hang {
            delay_ms: 2_000,
            office_pids: vec![88_202],
        },
        Behavior::Hang {
            delay_ms: 2_000,
            office_pids: vec![88_203],
        },
    ]);
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig {
            max_consecutive_failures: 3,
        },
    );
    let style = preset_modern_report();

    // 1. Timeout kills worker + office_pids and auto-respawns cleanly.
    let res1 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "doc-hang-1".to_string(),
            request_id: Some(1),
            docx_path: None,
            doc: Some(sample_doc("d1", "hang-1")),
            style: Some(style.clone()),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(80),
        })
        .await
        .unwrap();
    assert!(!res1.ok);
    assert_eq!(res1.degraded_to_approx, Some(true));
    assert_eq!(res1.needs_user_open_in_word, None);
    assert_eq!(stats.kill_count.load(Ordering::SeqCst), 1);
    assert_eq!(stats.killed_office_pids.lock().unwrap()[0], vec![88_101]);
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 2);

    // 2. Subsequent render recovers on auto-respawned worker and resets counter.
    let res2 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "doc-recover".to_string(),
            request_id: Some(2),
            docx_path: None,
            doc: Some(sample_doc("d2", "recover")),
            style: Some(style.clone()),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(500),
        })
        .await
        .unwrap();
    assert!(res2.ok);
    assert_eq!(res2.pages, Some(3));
    assert!(!mgr.get_render_engines().circuit_broken);

    // 3. Three consecutive timeouts trip circuit breaker.
    for idx in 3..=5u64 {
        let r = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: format!("doc-fail-{idx}"),
                request_id: Some(idx),
                docx_path: None,
                doc: Some(sample_doc("df", &format!("fail-{idx}"))),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(80),
            })
            .await
            .unwrap();
        assert!(!r.ok);
        assert_eq!(r.degraded_to_approx, Some(true));
        if idx == 5 {
            assert_eq!(r.needs_user_open_in_word, Some(true));
        }
    }

    let status = mgr.get_render_engines();
    assert!(status.circuit_broken);
    assert!(!status.available);
    assert!(status.active_engine.is_none());

    // 4. Fourth call fast-fails cleanly without hitting worker.
    let prev_execs = stats.executed_requests.lock().unwrap().len();
    let res6 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "doc-after-trip".to_string(),
            request_id: Some(6),
            docx_path: None,
            doc: Some(sample_doc("da", "after-trip")),
            style: Some(style),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(500),
        })
        .await
        .unwrap();
    assert!(!res6.ok);
    assert_eq!(res6.needs_user_open_in_word, Some(true));
    assert_eq!(stats.executed_requests.lock().unwrap().len(), prev_execs);
}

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
    let mut valid_zip = ZIP_LOCAL_MAGIC.to_vec();
    valid_zip.extend_from_slice(b"dummy-ooxml-payload");
    fs::write(&ext_docx, &valid_zip).unwrap();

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
async fn test_cancel_render_cancels_active_job_without_tripping_circuit() {
    let tmp = TempTestDir::new("onedoc_rs_cancel");
    let (spawner, stats) = ScriptedSpawner::new(vec![Behavior::Hang {
        delay_ms: 3_000,
        office_pids: vec![95_001],
    }]);
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig {
            max_consecutive_failures: 1,
        },
    );

    let m1 = mgr.clone();
    let style = preset_modern_report();
    let doc = sample_doc("doc-cancel", "cancellable");
    let h = tokio::spawn(async move {
        m1.render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:cancel".to_string(),
            request_id: Some(11),
            docx_path: None,
            doc: Some(doc),
            style: Some(style),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(5_000),
        })
        .await
        .unwrap()
    });

    tokio::time::sleep(Duration::from_millis(30)).await;
    let cancel_res = mgr.cancel_render("od:cancel", Some(11));
    assert!(cancel_res.cancelled_active);

    let render_res = h.await.unwrap();
    assert!(!render_res.ok);
    assert_eq!(render_res.cancelled, Some(true));
    assert_eq!(stats.kill_count.load(Ordering::SeqCst), 1);
    assert!(!mgr.get_render_engines().circuit_broken);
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

#[test]
fn test_engine_priority_hkcr_progid_protocol_guards_and_wps_pid_safety() {
    let wps_pref = build_detected_engines_list(&EngineProbeInputs {
        docx_progid: Some("KWps.Document.12".to_string()),
        word_installed: true,
        word_version: Some("16".to_string()),
        wps_installed: true,
        wps_version: Some("12.1".to_string()),
        libreoffice_path: Some(Path::new("/usr/bin/soffice").to_path_buf()),
        libreoffice_version: Some("24.8".to_string()),
    });
    assert_eq!(wps_pref[0].kind, RenderEngineKind::Wps);
    assert!(wps_pref[0].is_default_docx_host);
    assert!(wps_pref[0].is_truth_grade);
    assert!(!wps_pref[2].is_truth_grade);

    let lo_pref = build_detected_engines_list(&EngineProbeInputs {
        docx_progid: Some("LibreOffice.Docx".to_string()),
        word_installed: true,
        word_version: Some("16".to_string()),
        wps_installed: true,
        wps_version: Some("12.1".to_string()),
        libreoffice_path: Some(Path::new("/usr/bin/soffice").to_path_buf()),
        libreoffice_version: Some("24.8".to_string()),
    });
    assert_eq!(lo_pref[0].kind, RenderEngineKind::LibreOffice);
    assert!(lo_pref[0].is_default_docx_host);
    assert!(!lo_pref[0].is_truth_grade);

    assert_eq!(
        resolve_effective_docx_progid(None, Some("Word.Document.12"), Some("WPS.Docx.6"))
            .as_deref(),
        Some("Word.Document.12")
    );
    assert_eq!(
        resolve_effective_docx_progid(
            Some("KWps.Document.12"),
            Some("Word.Document.12"),
            Some("WPS.Docx.6")
        )
        .as_deref(),
        Some("KWps.Document.12")
    );
    assert_eq!(
        resolve_effective_docx_progid(Some("  "), Some(""), Some("Word.Document.12")).as_deref(),
        Some("Word.Document.12")
    );
    assert_eq!(
        classify_docx_progid(Some("Applications\\WINWORD.EXE")),
        DocxHostPreference::Word
    );
    assert_eq!(
        classify_docx_progid(Some("soffice.StarWriterDocument.6")),
        DocxHostPreference::LibreOffice
    );

    assert_eq!(
        extract_exe_path_from_command_line(
            r#""C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE" /n "%1""#
        )
        .as_deref(),
        Some(Path::new(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE"
        ))
    );
    assert_eq!(
        extract_exe_path_from_command_line(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE /Automation"
        )
        .as_deref(),
        Some(Path::new(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE"
        ))
    );
    assert_eq!(
        extract_exe_path_from_command_line(r"C:\wps\wps.exe").as_deref(),
        Some(Path::new(r"C:\wps\wps.exe"))
    );
    assert_eq!(extract_exe_path_from_command_line("   "), None);

    let none_status = build_engines_status(Vec::new(), false, None);
    assert!(!none_status.available);
    assert!(!none_status.truth_preview_supported);
    assert!(none_status.fallback_hint.is_some());

    assert_ne!(REJECT_PASSWORD_SENTINEL, "");
    assert!(inspect_docx_magic_bytes(&OLE2_MAGIC)
        .unwrap_err()
        .contains("[ENCRYPTED_DOCX]"));
    assert!(inspect_docx_magic_bytes(&ZIP_LOCAL_MAGIC).is_ok());

    let pid_line =
        r#"{"id":7,"event":"worker_pids","engine":"wps","wordPid":40100,"pids":[40100,40101]}"#;
    match parse_worker_outbound_line(pid_line).unwrap() {
        WorkerOutboundFrame::Pids(ev) => {
            assert_eq!(ev.engine, RenderEngineKind::Wps);
            assert_eq!(ev.pids, vec![40100, 40101]);
        }
        _ => panic!("expected WorkerOutboundFrame::Pids"),
    }

    #[cfg(target_os = "windows")]
    {
        use super::com_win::{select_newly_spawned_pids_for_image, ProcessSnapEntry};
        let pre = vec![ProcessSnapEntry {
            pid: 35_508,
            parent_pid: 1_000,
            exe_lower: "wps.exe".to_string(),
        }];
        let post = vec![
            pre[0].clone(),
            ProcessSnapEntry {
                pid: 40_100,
                parent_pid: 2_000,
                exe_lower: "wps.exe".to_string(),
            },
            ProcessSnapEntry {
                pid: 40_101,
                parent_pid: 40_100,
                exe_lower: "wps.exe".to_string(),
            },
        ];
        assert_eq!(
            select_newly_spawned_pids_for_image(&pre, &post, &["wps.exe"]),
            vec![40_100, 40_101]
        );
    }
}

#[tokio::test]
async fn test_stop_sync_retains_and_cleans_warm_office_pids_after_success_and_failure() {
    // Case 1: graceful shutdown succeeds after warm Success + Fail renders.
    {
        let tmp = TempTestDir::new("onedoc_rs_stop_graceful");
        let (spawner, stats) = ScriptedSpawner::new(vec![
            Behavior::Success {
                delay_ms: 5,
                pages: 1,
                office_pids: vec![88_901],
            },
            Behavior::Fail("模拟 warm Open 失败".to_string()),
        ]);
        stats
            .graceful_shutdown_succeeds
            .store(true, Ordering::SeqCst);
        let killed_by_fallback: Arc<Mutex<Vec<Vec<u32>>>> = Arc::new(Mutex::new(Vec::new()));
        let killer_ref = killed_by_fallback.clone();
        let mgr = RenderServiceManager::with_deps_and_killer(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            Arc::new(move |pids| killer_ref.lock().unwrap().push(pids.to_vec())),
            RenderServiceConfig::default(),
        );
        let style = preset_modern_report();
        let ok_res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:warm-1".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(sample_doc("d1", "warm-1")),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(ok_res.ok);
        assert_eq!(mgr.tracked_office_pids(), vec![88_901]);

        let fail_res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:warm-2".to_string(),
                request_id: Some(2),
                docx_path: None,
                doc: Some(sample_doc("d2", "warm-2")),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(!fail_res.ok);
        assert_eq!(
            mgr.tracked_office_pids(),
            vec![88_901],
            "warm office_pids must stay tracked after !resp.ok while worker remains warm"
        );

        mgr.stop_sync();
        assert_eq!(stats.graceful_shutdown_calls.load(Ordering::SeqCst), 1);
        assert!(mgr.tracked_office_pids().is_empty());
        assert!(killed_by_fallback.lock().unwrap().is_empty());
    }

    // Case 2: graceful shutdown fails/times out -> fallback kills retained warm office_pids + worker_pid.
    {
        let tmp = TempTestDir::new("onedoc_rs_stop_fallback");
        let (spawner, stats) = ScriptedSpawner::new(vec![Behavior::Success {
            delay_ms: 5,
            pages: 1,
            office_pids: vec![88_902, 88_903],
        }]);
        stats
            .graceful_shutdown_succeeds
            .store(false, Ordering::SeqCst);
        let killed_by_fallback: Arc<Mutex<Vec<Vec<u32>>>> = Arc::new(Mutex::new(Vec::new()));
        let killer_ref = killed_by_fallback.clone();
        let mgr = RenderServiceManager::with_deps_and_killer(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            Arc::new(move |pids| killer_ref.lock().unwrap().push(pids.to_vec())),
            RenderServiceConfig::default(),
        );
        let ok_res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:warm-fb".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(sample_doc("df", "warm-fb")),
                style: Some(preset_modern_report()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(ok_res.ok);
        assert_eq!(mgr.tracked_office_pids(), vec![88_902, 88_903]);

        mgr.stop_sync();
        assert_eq!(stats.graceful_shutdown_calls.load(Ordering::SeqCst), 1);
        assert!(mgr.tracked_office_pids().is_empty());
        assert_eq!(
            *killed_by_fallback.lock().unwrap(),
            vec![vec![88_902, 88_903], vec![50_001]]
        );
    }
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

#[tokio::test]
async fn test_od_compiled_render_uses_bound_dotx_native_shell_and_misses_cache_on_numbering_mode() {
    use std::io::{Cursor, Read};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipArchive, ZipWriter};

    let tmp = TempTestDir::new("onedoc_rs_dotx_native_shell");
    let cache_dir = tmp.path().join("render-cache");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    // Build minimal external .dotx with corporate header & native Heading1 numbering.
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr></w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum>
  <w:num w:numId="5"><w:abstractNumId w:val="5"/></w:num>
</w:numbering>"#
        .as_bytes();
    let hdr_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>CORP-DOTX-HEADER</w:t></w:r></w:p></w:hdr>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;

    let mut dotx_cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut dotx_cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in [
            ("word/document.xml", doc_xml.as_slice()),
            ("word/styles.xml", styles_xml.as_slice()),
            ("word/numbering.xml", numbering_xml),
            ("word/header1.xml", hdr_xml.as_slice()),
            ("word/_rels/document.xml.rels", doc_rels.as_slice()),
        ] {
            zip.start_file(name, opts).unwrap();
            std::io::Write::write_all(&mut zip, data).unwrap();
        }
        zip.finish().unwrap();
    }
    let base_profile = preset_modern_report();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &dotx_cursor.into_inner(),
        &base_profile,
        "CorpRender",
        None,
        None,
        None,
    )
    .unwrap();
    crate::template_pkg::save_dotx_template(&templates_dir, &entry.id, &clean_dotx).unwrap();

    // Capturing spawner snapshots the compiled temp .docx passed to the worker before cleanup.
    let captured_doc_xmls: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    struct CapturingSession {
        captured: Arc<Mutex<Vec<(String, String)>>>,
    }
    impl WorkerSession for CapturingSession {
        fn worker_pid(&self) -> Option<u32> {
            Some(55_100)
        }
        fn shutdown_handler(&self) -> Option<ShutdownHandler> {
            None
        }
        fn run_render<'a>(
            &'a mut self,
            req: WorkerRequest,
            _on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
        ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
            Box::pin(async move {
                let bytes = fs::read(req.docx_path.as_deref().unwrap()).unwrap();
                let mut arc = ZipArchive::new(Cursor::new(bytes)).unwrap();
                let mut doc_s = String::new();
                arc.by_name("word/document.xml")
                    .unwrap()
                    .read_to_string(&mut doc_s)
                    .unwrap();
                let mut hdr_s = String::new();
                arc.by_name("word/header1.xml")
                    .unwrap()
                    .read_to_string(&mut hdr_s)
                    .unwrap();
                self.captured.lock().unwrap().push((doc_s, hdr_s));
                fs::write(req.pdf_path.as_deref().unwrap(), minimal_pdf_bytes("ok")).unwrap();
                Ok(WorkerResponse {
                    id: req.id,
                    ok: true,
                    pages: Some(1),
                    ms: 5,
                    engine: RenderEngineKind::Word,
                    engine_version: Some("16.0".to_string()),
                    word_pid: Some(55_101),
                    error: None,
                })
            })
        }
        fn kill_session(&mut self, _tracked: &[u32]) {}
    }
    struct CapturingSpawner(Arc<Mutex<Vec<(String, String)>>>);
    impl WorkerSpawner for CapturingSpawner {
        fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
            Ok(Box::new(CapturingSession {
                captured: self.0.clone(),
            }))
        }
    }

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir, 1024 * 1024, 32)),
        Arc::new(CapturingSpawner(captured_doc_xmls.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    mgr.set_templates_dir(templates_dir);

    let mut eff = entry.profile.clone();
    eff.numbering.enabled = true;
    eff.numbering.h1_pattern = "{zh1}、".to_string();
    let doc = DocDocument {
        id: "doc-render-dotx".to_string(),
        title: "Render Dotx".to_string(),
        style_profile_id: entry.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总则".to_string(),
            num_prefix: None,
            numbered: Some(true),
        }],
    };

    let res1 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:dotx-render".to_string(),
            request_id: Some(1),
            docx_path: None,
            doc: Some(doc.clone()),
            style: Some(eff.clone()),
            workspace_root: None,
            od_path: None,
            native_template_id: Some(entry.id.clone()),
            heading_numbering_mode: Some("native".to_string()),
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res1.ok && !res1.cached);

    // Switching heading_numbering_mode -> suppress must change compiled .docx bytes and miss cache.
    let res2 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:dotx-render".to_string(),
            request_id: Some(2),
            docx_path: None,
            doc: Some(doc),
            style: Some(eff),
            workspace_root: None,
            od_path: None,
            native_template_id: Some(entry.id),
            heading_numbering_mode: Some("suppress".to_string()),
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res2.ok && !res2.cached);

    let snaps = captured_doc_xmls.lock().unwrap();
    assert_eq!(snaps.len(), 2);
    assert!(snaps[0].1.contains("CORP-DOTX-HEADER"));
    assert!(!snaps[0].0.contains("一、总则"));
    assert!(snaps[1].1.contains("CORP-DOTX-HEADER"));
    assert!(snaps[1].0.contains("一、总则"));
}

#[tokio::test]
async fn test_explicit_engine_override_and_per_engine_circuit_isolation() {
    let all_engines_prober: Arc<dyn EngineProber> = Arc::new(FakeProber {
        engines: vec![
            DetectedRenderEngine {
                kind: RenderEngineKind::Word,
                display_name: "Microsoft Word".to_string(),
                version: Some("16.0".to_string()),
                is_truth_grade: true,
                is_default_docx_host: true,
            },
            DetectedRenderEngine {
                kind: RenderEngineKind::Wps,
                display_name: "WPS Office".to_string(),
                version: Some("12.1".to_string()),
                is_truth_grade: true,
                is_default_docx_host: false,
            },
            DetectedRenderEngine {
                kind: RenderEngineKind::LibreOffice,
                display_name: "LibreOffice".to_string(),
                version: Some("24.8".to_string()),
                is_truth_grade: false,
                is_default_docx_host: false,
            },
        ],
    });

    // 1. Explicit engine override selects Wps & LibreOffice and isolates cache keys + office_pids.
    {
        let tmp = TempTestDir::new("onedoc_rs_engine_override");
        let (spawner, stats) = ScriptedSpawner::new(vec![
            Behavior::Success {
                delay_ms: 5,
                pages: 1,
                office_pids: vec![71_001],
            },
            Behavior::Success {
                delay_ms: 5,
                pages: 2,
                office_pids: vec![71_002],
            },
            Behavior::Success {
                delay_ms: 5,
                pages: 3,
                office_pids: Vec::new(),
            },
        ]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            all_engines_prober.clone(),
            None,
            RenderServiceConfig::default(),
        );
        let style = preset_modern_report();
        let doc = sample_doc("d-eng", "override");

        let r_default = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(doc.clone()),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_default.ok && !r_default.cached);
        assert_eq!(r_default.engine, Some(RenderEngineKind::Word));
        assert_eq!(mgr.tracked_office_pids(), vec![71_001]);

        let r_wps = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(2),
                docx_path: None,
                doc: Some(doc.clone()),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Wps),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_wps.ok && !r_wps.cached);
        assert_eq!(r_wps.engine, Some(RenderEngineKind::Wps));
        assert_ne!(r_default.pdf_path, r_wps.pdf_path);
        assert_eq!(mgr.tracked_office_pids(), vec![71_002]);

        let r_lo = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(3),
                docx_path: None,
                doc: Some(doc),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::LibreOffice),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_lo.ok && !r_lo.cached);
        assert_eq!(r_lo.engine, Some(RenderEngineKind::LibreOffice));
        assert!(
            mgr.tracked_office_pids().is_empty(),
            "switching to LibreOffice should clear stale COM office_pids"
        );

        let execs = stats.executed_requests.lock().unwrap();
        assert_eq!(execs.len(), 3);
        assert_eq!(execs[0].engine, Some(RenderEngineKind::Word));
        assert_eq!(execs[1].engine, Some(RenderEngineKind::Wps));
        assert_eq!(execs[2].engine, Some(RenderEngineKind::LibreOffice));
    }

    // 2. Unavailable explicit engine fails cleanly without silently falling back to Word.
    {
        let tmp = TempTestDir::new("onedoc_rs_missing_explicit");
        let (spawner, stats) = ScriptedSpawner::new(vec![]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        let res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:missing-wps".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(sample_doc("d-mw", "missing-wps")),
                style: Some(preset_modern_report()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Wps),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(!res.ok);
        assert_eq!(res.degraded_to_approx, Some(true));
        assert_eq!(res.engine, Some(RenderEngineKind::Wps));
        assert!(res.error.as_deref().unwrap().contains("WPS Office"));
        assert!(stats.executed_requests.lock().unwrap().is_empty());
    }

    // 3. Per-engine circuit breaker isolation: tripping Wps never blocks Word.
    {
        let tmp = TempTestDir::new("onedoc_rs_circuit_isolation");
        let (spawner, _stats) = ScriptedSpawner::new(vec![
            Behavior::Fail("wps err 1".to_string()),
            Behavior::Fail("wps err 2".to_string()),
            Behavior::Success {
                delay_ms: 5,
                pages: 2,
                office_pids: vec![72_001],
            },
        ]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            all_engines_prober,
            None,
            RenderServiceConfig {
                max_consecutive_failures: 2,
            },
        );
        let style = preset_modern_report();
        for idx in 1..=2u64 {
            let r = mgr
                .render_docx_pdf(RenderDocxPdfRequest {
                    doc_key: format!("od:wps-fail-{idx}"),
                    request_id: Some(idx),
                    docx_path: None,
                    doc: Some(sample_doc("d-wf", &format!("wf-{idx}"))),
                    style: Some(style.clone()),
                    workspace_root: None,
                    od_path: None,
                    native_template_id: None,
                    heading_numbering_mode: None,
                    markup: None,
                    fields: None,
                    engine: Some(RenderEngineKind::Wps),
                    timeout_ms: Some(1_000),
                })
                .await
                .unwrap();
            assert!(!r.ok);
            if idx == 2 {
                assert_eq!(r.needs_user_open_in_word, Some(true));
            }
        }

        // Default Word engine must still report available & render cleanly.
        assert!(!mgr.get_render_engines().circuit_broken);
        let r_word = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:word-healthy".to_string(),
                request_id: Some(3),
                docx_path: None,
                doc: Some(sample_doc("d-wh", "wh")),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Word),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_word.ok);
        assert_eq!(r_word.engine, Some(RenderEngineKind::Word));
    }
}
