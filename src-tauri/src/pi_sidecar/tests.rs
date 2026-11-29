use super::events::tag_sidecar_event_instance_id;
use super::process::{resolve_sidecar_entry_from_candidates, SpawnedSidecar};
use super::*;
use crate::test_support::TempTestDir;
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::process::Command;

#[test]
fn test_resolve_sidecar_entry_from_repo_and_src_tauri() {
    let tmp = TempTestDir::new("onedoc_sidecar_resolve_test");
    let entry = tmp
        .path()
        .join("agent-sidecar")
        .join("dist")
        .join("server.js");
    std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
    std::fs::write(&entry, "// test").unwrap();

    let src_tauri_dir = tmp.path().join("src-tauri");
    std::fs::create_dir_all(&src_tauri_dir).unwrap();

    let found_from_root = resolve_sidecar_entry_from_candidates(Some(tmp.path()), None, None);
    assert_eq!(found_from_root.as_deref(), Some(entry.as_path()));

    let found_from_tauri = resolve_sidecar_entry_from_candidates(Some(&src_tauri_dir), None, None);
    assert_eq!(found_from_tauri.as_deref(), Some(entry.as_path()));
}

#[test]
fn test_tag_sidecar_event_instance_id_covers_tool_and_agent_events() {
    let mut tool_req = serde_json::json!({
        "type": "tool_call_request",
        "callId": "call-1",
        "name": "od_tree",
        "args": {}
    });
    tag_sidecar_event_instance_id(&mut tool_req, 7);
    assert_eq!(tool_req.get("instanceId").and_then(|v| v.as_u64()), Some(7));
    assert_eq!(
        tool_req.get("sidecarInstanceId").and_then(|v| v.as_u64()),
        Some(7)
    );

    let mut agent_ev = serde_json::json!({
        "type": "state",
        "sessionId": "sess-1"
    });
    tag_sidecar_event_instance_id(&mut agent_ev, 9);
    assert_eq!(agent_ev.get("instanceId").and_then(|v| v.as_u64()), Some(9));
    assert_eq!(
        agent_ev.get("sidecarInstanceId").and_then(|v| v.as_u64()),
        Some(9)
    );
}

#[test]
fn test_sidecar_instance_id_monotonic_and_exit_event_isolation() {
    let mut inner = SidecarInner::default();

    let id1 = inner.begin_instance("/tmp/server.js".to_string());
    assert_eq!(id1, 1);
    assert!(inner.running);

    inner.last_error = Some("stderr diagnostic".to_string());
    let ev1 = inner.mark_instance_exited(id1, "stdout EOF".to_string());
    assert_eq!(
        ev1,
        Some(PiSidecarExitEvent {
            instance_id: 1,
            reason: "stdout EOF".to_string(),
            last_error: Some("stderr diagnostic".to_string()),
        })
    );
    assert!(!inner.running);

    // Duplicate EOF for the same instance must NOT emit twice
    assert_eq!(
        inner.mark_instance_exited(id1, "duplicate EOF".to_string()),
        None
    );

    // Restart allocates strictly higher instance_id and clears stale error
    let id2 = inner.begin_instance("/tmp/server.js".to_string());
    assert_eq!(id2, 2);
    assert!(inner.running);
    assert_eq!(inner.last_error, None);

    // Late exit notification from older instance 1 must NOT clobber running instance 2
    assert_eq!(
        inner.mark_instance_exited(id1, "late EOF".to_string()),
        None
    );
    assert!(inner.running);
    assert_eq!(inner.instance_id, 2);

    // Exit for instance 2 emits cleanly and clears running state
    let ev2 = inner.mark_instance_exited(id2, "process exited".to_string());
    assert_eq!(
        ev2,
        Some(PiSidecarExitEvent {
            instance_id: 2,
            reason: "process exited".to_string(),
            last_error: None,
        })
    );
    assert!(!inner.running);
}

#[tokio::test]
async fn test_concurrent_start_serialized_without_clobbering_child() {
    let manager = PiSidecarManager::default();
    let spawn_count = Arc::new(AtomicUsize::new(0));

    let mut handles = Vec::new();
    for _ in 0..4 {
        let mgr = manager.clone();
        let counter = spawn_count.clone();
        handles.push(tokio::spawn(async move {
            mgr.start_serialized(move || async move {
                counter.fetch_add(1, Ordering::SeqCst);
                // Simulate slow process startup to force contention on lifecycle_lock
                tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                let node_bin =
                    std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());
                let mut cmd = Command::new(&node_bin);
                cmd.arg("-e")
                    .arg("setTimeout(() => {}, 10000)")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);
                let mut child = cmd.spawn().map_err(|e| format!("spawn node failed: {e}"))?;
                let stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
                let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
                let stderr = child.stderr.take().ok_or_else(|| "no stderr".to_string())?;
                Ok(SpawnedSidecar {
                    child,
                    stdin,
                    stdout,
                    stderr,
                    entry_path: "/mock/server.js".to_string(),
                })
            })
            .await
        }));
    }

    let mut started_io_count = 0usize;
    for h in handles {
        let outcome = h.await.unwrap().unwrap();
        assert!(outcome.status.running);
        assert_eq!(outcome.status.instance_id, 1);
        if outcome.io_handles.is_some() {
            started_io_count += 1;
        }
    }

    assert_eq!(
        spawn_count.load(Ordering::SeqCst),
        1,
        "Concurrent start calls must spawn exactly one child process"
    );
    assert_eq!(started_io_count, 1);

    manager.stop().await.unwrap();
    let final_status = manager.status().await;
    assert!(!final_status.running);
}

fn spawn_mock_node(script: &str) -> Result<SpawnedSidecar, String> {
    let node_bin = std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());
    let mut cmd = Command::new(&node_bin);
    cmd.arg("-e")
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("spawn node failed: {e}"))?;
    let stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
    let stderr = child.stderr.take().ok_or_else(|| "no stderr".to_string())?;
    Ok(SpawnedSidecar {
        child,
        stdin,
        stdout,
        stderr,
        entry_path: "/mock/server.js".to_string(),
    })
}

#[tokio::test]
async fn test_expected_instance_id_rejects_exited_and_mismatched_without_auto_restart() {
    let manager = PiSidecarManager::default();
    let spawn_count = Arc::new(AtomicUsize::new(0));

    // 1. Start instance #1 that stays alive reading stdin and echoing to stdout.
    let c1 = spawn_count.clone();
    let out1 = manager
        .start_serialized(move || async move {
            c1.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node(
                "process.stdin.on('data', d => process.stdout.write(d)); setTimeout(() => {}, 10000);",
            )
        })
        .await
        .unwrap();
    assert_eq!(out1.status.instance_id, 1);
    assert_eq!(spawn_count.load(Ordering::SeqCst), 1);

    // Matching expected_instance_id = Some(1) succeeds without spawning.
    let c_unused = spawn_count.clone();
    let ok_res = manager
        .resolve_send_target(Some(1), move || async move {
            c_unused.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node("setTimeout(() => {}, 10000)")
        })
        .await;
    let target1 = ok_res.target.expect("matching instance #1 must succeed");
    assert_eq!(target1.instance_id, 1);
    assert_eq!(spawn_count.load(Ordering::SeqCst), 1);

    // Mismatched expected_instance_id = Some(2) fails BEFORE writing and NEVER spawns.
    let c_mismatch = spawn_count.clone();
    let mismatch_res = manager
        .resolve_send_target(Some(2), move || async move {
            c_mismatch.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node("setTimeout(() => {}, 10000)")
        })
        .await;
    let mismatch_err = mismatch_res
        .target
        .err()
        .expect("mismatched instance must fail");
    assert!(
        mismatch_err.contains("[SIDECAR_INSTANCE_MISMATCH]"),
        "unexpected error: {mismatch_err}"
    );
    assert_eq!(
        spawn_count.load(Ordering::SeqCst),
        1,
        "expected_instance_id mismatch must NEVER trigger auto-restart"
    );

    // 2. Stop instance #1 -> expected_instance_id = Some(1) must reject WITHOUT auto-restarting!
    manager.stop().await.unwrap();
    let c_after_stop = spawn_count.clone();
    let exited_res = manager
        .resolve_send_target(Some(1), move || async move {
            c_after_stop.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node("setTimeout(() => {}, 10000)")
        })
        .await;
    let exited_err = exited_res
        .target
        .err()
        .expect("exited instance #1 must fail");
    assert!(
        exited_err.contains("[SIDECAR_INSTANCE_MISMATCH]"),
        "unexpected error: {exited_err}"
    );
    assert_eq!(
        spawn_count.load(Ordering::SeqCst),
        1,
        "exited expected_instance_id must NEVER trigger auto-restart"
    );

    // 3. Start instance #2 -> expected_instance_id = Some(1) must STILL fail and NEVER write to #2!
    let c2 = spawn_count.clone();
    let out2 = manager
        .start_serialized(move || async move {
            c2.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node("setTimeout(() => {}, 10000)")
        })
        .await
        .unwrap();
    assert_eq!(out2.status.instance_id, 2);

    let c_stale = spawn_count.clone();
    let stale_res = manager
        .resolve_send_target(Some(1), move || async move {
            c_stale.fetch_add(1, Ordering::SeqCst);
            spawn_mock_node("setTimeout(() => {}, 10000)")
        })
        .await;
    let stale_err = stale_res
        .target
        .err()
        .expect("stale instance #1 must fail when #2 is active");
    assert!(stale_err.contains("[SIDECAR_INSTANCE_MISMATCH]"));
    assert_eq!(spawn_count.load(Ordering::SeqCst), 2);

    manager.stop().await.unwrap();
}

#[test]
fn test_emitted_exit_instances_bounded_and_deduplicates_evicted_ids() {
    let mut inner = SidecarInner::default();
    for i in 1..=100u64 {
        let id = inner.begin_instance("/tmp/server.js".to_string());
        assert_eq!(id, i);
        let ev = inner.mark_instance_exited(id, format!("exit {i}"));
        assert!(ev.is_some());
        assert!(inner.emitted_exit_instances.len() <= MAX_TRACKED_EXITED_INSTANCES);
    }
    // Evicted old IDs must still be deduplicated via watermark
    assert_eq!(
        inner.mark_instance_exited(1, "duplicate evicted".to_string()),
        None
    );
    assert_eq!(
        inner.mark_instance_exited(30, "duplicate evicted".to_string()),
        None
    );
    // Recent retained IDs must also be deduplicated
    assert_eq!(
        inner.mark_instance_exited(100, "duplicate recent".to_string()),
        None
    );
    // Next monotonic ID succeeds cleanly
    let id101 = inner.begin_instance("/tmp/server.js".to_string());
    assert_eq!(id101, 101);
    assert!(inner
        .mark_instance_exited(id101, "exit 101".to_string())
        .is_some());
}

#[tokio::test]
async fn test_stop_distinguishes_already_exited_child_without_error() {
    let manager = PiSidecarManager::default();
    let out = manager
        .start_serialized(|| async { spawn_mock_node("process.exit(0)") })
        .await
        .unwrap();
    assert_eq!(out.status.instance_id, 1);
    tokio::time::sleep(std::time::Duration::from_millis(120)).await;

    manager.stop().await.unwrap();
    let status = manager.status().await;
    assert!(!status.running);
    assert_eq!(
        status.last_error, None,
        "Stopping an already-exited child must NOT record a stop failure"
    );
}

#[tokio::test]
async fn test_stop_returns_err_bounded_and_preserves_live_child_on_kill_failure() {
    let manager = PiSidecarManager::default();
    let out = manager
        .start_serialized(|| async { spawn_mock_node("setTimeout(() => {}, 30000)") })
        .await
        .unwrap();
    assert_eq!(out.status.instance_id, 1);

    let started = std::time::Instant::now();
    let res = manager
        .stop_with_options(std::time::Duration::from_millis(80), |_child| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "simulated start_kill EPERM",
            ))
        })
        .await;
    let elapsed = started.elapsed();

    let err = res.expect_err("stop() must return Err when kill fails and child stays alive");
    assert!(
        err.contains("[SIDECAR_STOP_FAILED]"),
        "expected [SIDECAR_STOP_FAILED] marker, got: {err}"
    );
    assert!(
        elapsed < std::time::Duration::from_millis(1000),
        "stop() must return promptly without unbounded child.wait().await (took {elapsed:?})"
    );

    // lifecycle_lock MUST be released immediately (no deadlock!)
    assert!(
        manager.lifecycle_lock.try_lock().is_ok(),
        "lifecycle_lock must be immediately acquirable after failed stop()"
    );

    // Live child handle & running=true MUST be preserved
    {
        let guard = manager.inner.lock().await;
        assert!(
            guard.child.is_some(),
            "live child handle must be put back into inner.child"
        );
        assert!(
            guard.stdin.is_some(),
            "live stdin handle must be preserved alongside live child"
        );
    }
    let status = manager.status().await;
    assert!(
        status.running,
        "running must remain true while child is still alive"
    );
    assert!(
        status
            .last_error
            .as_deref()
            .unwrap_or("")
            .contains("[SIDECAR_STOP_FAILED]"),
        "last_error must record stop failure, got: {:?}",
        status.last_error
    );

    // Real stop() must subsequently succeed and cleanly reap the surviving process
    manager.stop().await.unwrap();
    let final_status = manager.status().await;
    assert!(!final_status.running);
}

#[tokio::test]
async fn test_stop_returns_err_bounded_and_preserves_live_child_on_wait_timeout() {
    let manager = PiSidecarManager::default();
    let out = manager
        .start_serialized(|| async { spawn_mock_node("setTimeout(() => {}, 30000)") })
        .await
        .unwrap();
    assert_eq!(out.status.instance_id, 1);

    let started = std::time::Instant::now();
    // Simulate a kill call that returns Ok(()) while the child refuses to exit within timeout
    let res = manager
        .stop_with_options(std::time::Duration::from_millis(60), |_child| Ok(()))
        .await;
    let elapsed = started.elapsed();

    let err = res.expect_err("stop() must return Err when bounded wait times out on live child");
    assert!(
        err.contains("[SIDECAR_STOP_FAILED]"),
        "expected [SIDECAR_STOP_FAILED] marker, got: {err}"
    );
    assert!(
        elapsed >= std::time::Duration::from_millis(45)
            && elapsed < std::time::Duration::from_millis(1500),
        "stop() wait must be bounded around configured timeout (took {elapsed:?})"
    );

    // lifecycle_lock MUST be released immediately (no deadlock!)
    assert!(
        manager.lifecycle_lock.try_lock().is_ok(),
        "lifecycle_lock must be immediately acquirable after timed-out stop()"
    );

    {
        let guard = manager.inner.lock().await;
        assert!(
            guard.child.is_some(),
            "surviving child handle must be restored after bounded wait timeout"
        );
    }
    let status = manager.status().await;
    assert!(status.running);
    assert!(status
        .last_error
        .as_deref()
        .unwrap_or("")
        .contains("[SIDECAR_STOP_FAILED]"));

    // Clean up the surviving child via real stop()
    manager.stop().await.unwrap();
    let final_status = manager.status().await;
    assert!(!final_status.running);
}
