use super::super::state::RenderServiceConfig;
use super::super::*;
use super::helpers::*;
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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
                native_shell_hash: None,
                native_template_revision: None,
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
            native_shell_hash: None,
            native_template_revision: None,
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
            native_shell_hash: None,
            native_template_revision: None,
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
                native_shell_hash: None,
                native_template_revision: None,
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
            native_shell_hash: None,
            native_template_revision: None,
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
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(5_000),
        })
        .await
        .unwrap()
    });

    tokio::time::timeout(Duration::from_secs(2), async {
        while mgr.tracked_office_pids().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("worker reported its current PID");
    let cancel_res = mgr.cancel_render("od:cancel", Some(11));
    assert!(cancel_res.cancelled_active);

    let render_res = tokio::time::timeout(Duration::from_secs(1), h)
        .await
        .expect("known PID cancels immediately")
        .unwrap();
    assert!(!render_res.ok);
    assert_eq!(render_res.cancelled, Some(true));
    assert_eq!(stats.kill_count.load(Ordering::SeqCst), 1);
    assert!(!mgr.get_render_engines().circuit_broken);
}

async fn cancel_during_activation(reconnect: bool, pid: Option<u32>, withhold: bool) {
    use super::super::transport::RenderSourceInput;
    use tokio::sync::Notify;
    use tokio::time::timeout;

    let tmp = TempTestDir::new("onedoc_cancel_activation");
    let begun = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let (spawner, stats) = ScriptedSpawner::new(vec![Behavior::Activating {
        begun: begun.clone(),
        release: release.clone(),
        reconnect,
        pid,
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
    let output = Arc::new(std::sync::OnceLock::new());
    let source = RenderSourceInput::PrebuiltDocxBytes {
        page_ticket: None,
        bytes: minimal_docx_bytes("activation"),
        writing_pages: Some(output.clone()),
    };
    let runner = mgr.clone();
    let task = tokio::spawn(async move {
        runner
            .enqueue_render_job(
                "od:activation".into(),
                Some(1),
                source,
                Some(RenderEngineKind::Word),
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                if withhold { 250 } else { 10_000 },
            )
            .await
            .unwrap()
    });
    timeout(Duration::from_secs(2), begun.notified())
        .await
        .unwrap();
    assert!(mgr.tracked_office_pids().is_empty());
    assert!(mgr.cancel_render("od:activation", Some(1)).cancelled_active);
    tokio::task::yield_now().await;
    if !withhold {
        release.notify_one();
    }
    let response = timeout(Duration::from_secs(2), task)
        .await
        .expect("stop on current ownership, response or original deadline")
        .unwrap();
    assert_eq!(response.cancelled, Some(true));
    assert!(!response.ok && response.pdf_path.is_none() && output.get().is_none());
    assert_eq!(stats.executed_requests.lock().unwrap().len(), 1);
    let expected: Vec<_> = pid.filter(|_| !withhold).into_iter().collect();
    assert_eq!(
        stats.killed_office_pids.lock().unwrap().as_slice(),
        &[expected]
    );
    assert!(!mgr.get_render_engines().circuit_broken);
}

#[tokio::test]
async fn cancel_waits_for_the_current_cold_or_reconnected_host_only() {
    cancel_during_activation(false, Some(95_003), false).await;
    cancel_during_activation(true, Some(95_004), false).await;
}

#[tokio::test]
async fn cancellation_discards_late_success_and_respects_original_timeout() {
    cancel_during_activation(false, None, false).await;
    cancel_during_activation(false, Some(95_005), true).await;
}

#[tokio::test]
async fn cancellation_in_the_reply_poll_wins_before_publication_or_failure() {
    for behavior in [
        Behavior::Success {
            delay_ms: 0,
            pages: 1,
            office_pids: vec![95_006],
        },
        Behavior::Fail("late failure".to_string()),
        Behavior::TransportError,
    ] {
        let tmp = TempTestDir::new("onedoc_cancel_reply");
        let (spawner, stats) = ScriptedSpawner::new(vec![behavior]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            RenderServiceConfig {
                max_consecutive_failures: 1,
            },
        );
        let owner = mgr.clone();
        *stats.before_reply.lock().unwrap() = Some(Box::new(move || {
            assert!(owner.cancel_render("od:reply", Some(1)).cancelled_active);
        }));
        let output = Arc::new(std::sync::OnceLock::new());
        let result = mgr
            .enqueue_render_job(
                "od:reply".into(),
                Some(1),
                super::super::transport::RenderSourceInput::PrebuiltDocxBytes {
                    page_ticket: None,
                    bytes: minimal_docx_bytes("cancelled reply"),
                    writing_pages: Some(output.clone()),
                },
                Some(RenderEngineKind::Word),
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                5_000,
            )
            .await
            .unwrap();
        assert_eq!(result.cancelled, Some(true));
        assert!(!result.ok && output.get().is_none());
        assert!(!mgr.get_render_engines().circuit_broken);
        assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 1);
    }
}

#[tokio::test]
async fn cancellation_before_dispatch_never_polls_worker_request() {
    let tmp = TempTestDir::new("onedoc_cancel_before_send");
    let (spawner, stats) = ScriptedSpawner::new(vec![]);
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    let manager = Arc::downgrade(&mgr.inner);
    *mgr.inner.progress_sink.lock().unwrap() = Some(Arc::new(move |event| {
        if event.stage == RenderStage::Rendering {
            let owner = RenderServiceManager {
                inner: manager.upgrade().unwrap(),
            };
            assert!(
                owner
                    .cancel_render(&event.doc_key, event.request_id)
                    .cancelled_active
            );
        }
    }));
    let result = mgr
        .enqueue_render_job(
            "od:notdispatched".into(),
            Some(1),
            super::super::transport::RenderSourceInput::PrebuiltDocxBytes {
                page_ticket: None,
                bytes: minimal_docx_bytes("never sent"),
                writing_pages: None,
            },
            Some(RenderEngineKind::Word),
            RenderMarkupMode::Final,
            RenderFieldsMode::None,
            5_000,
        )
        .await
        .unwrap();
    assert_eq!(result.cancelled, Some(true));
    assert!(stats.executed_requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn shutdown_preserves_owned_pids_until_concurrent_cancellation_takes_them() {
    let (spawner, stats) = ScriptedSpawner::new(vec![]);
    let killed: Arc<Mutex<Vec<Vec<u32>>>> = Arc::default();
    let record = killed.clone();
    let mgr = RenderServiceManager::with_deps_and_killer(
        None,
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        Arc::new(move |pids| record.lock().unwrap().push(pids.to_vec())),
        RenderServiceConfig::default(),
    );
    let inner = mgr.inner.clone();
    assert!(mgr.inner.set_worker_session_procs(
        Some(50_001),
        Some(Arc::new(move || {
            // Graceful wait sees that the dispatcher has taken the child.
            inner.kill_and_clear_session(&mut None);
            assert!(!inner.set_worker_session_procs(Some(50_002), None));
            true
        })),
    ));
    mgr.inner.procs.lock().unwrap().office_pids = vec![95_007];
    mgr.stop_sync();
    assert_eq!(*killed.lock().unwrap(), vec![vec![95_007]]);
    let late = mgr
        .enqueue_render_job(
            "od:after-stop".into(),
            Some(2),
            super::super::transport::RenderSourceInput::PrebuiltDocxBytes {
                page_ticket: None,
                bytes: minimal_docx_bytes("after shutdown"),
                writing_pages: None,
            },
            Some(RenderEngineKind::Word),
            RenderMarkupMode::Final,
            RenderFieldsMode::None,
            5_000,
        )
        .await
        .unwrap();
    assert_eq!(late.cancelled, Some(true));
    assert!(stats.executed_requests.lock().unwrap().is_empty());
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
