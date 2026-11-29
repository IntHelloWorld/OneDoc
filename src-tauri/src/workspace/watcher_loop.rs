use super::rules::should_trigger_refresh;
use super::watcher::{
    WatchEventSink, WatcherState, WorkspaceChangedPayload, WorkspaceWatchErrorPayload,
    WorkspaceWatchEvent,
};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

const ERROR_CHANNEL_CAPACITY: usize = 16;

#[derive(Debug, Clone)]
pub(super) struct NotifyWatchError {
    pub(super) kind: &'static str,
    pub(super) message: String,
}

fn classify_notify_error(err: &notify::Error) -> &'static str {
    match &err.kind {
        notify::ErrorKind::PathNotFound | notify::ErrorKind::WatchNotFound => "not_found",
        notify::ErrorKind::Io(io_err) => match io_err.kind() {
            std::io::ErrorKind::NotFound => "not_found",
            std::io::ErrorKind::PermissionDenied => "permission",
            _ => "io_error",
        },
        _ => "watcher",
    }
}

fn format_watch_io_error(prefix: &str, err: &std::io::Error) -> String {
    let code = match err.kind() {
        std::io::ErrorKind::NotFound => "WORKSPACE_NOT_FOUND",
        std::io::ErrorKind::PermissionDenied => "PERMISSION_DENIED",
        _ => "IO_ERROR",
    };
    format!("[{code}] {prefix}: {err}")
}

pub(super) struct WatchLoopParams {
    pub(super) watch_id: u64,
    pub(super) root_path: String,
    pub(super) changed_rx: mpsc::Receiver<()>,
    pub(super) error_rx: mpsc::Receiver<NotifyWatchError>,
    pub(super) debounce: Duration,
    pub(super) max_wait: Duration,
    pub(super) on_event: WatchEventSink,
    pub(super) state_ref: Arc<Mutex<WatcherState>>,
}

fn detach_on_emit_failure(
    state_ref: &Arc<Mutex<WatcherState>>,
    watch_id: u64,
    root_path: &str,
    emit_err: &str,
) {
    eprintln!(
        "[OneDoc][workspace-watcher] emit failed for watch_id={watch_id} root={root_path}: {emit_err}"
    );
    let mut state = state_ref.lock().unwrap_or_else(|e| e.into_inner());
    if state.active.as_ref().is_some_and(|a| a.id == watch_id) {
        if let Some(active) = state.active.take() {
            let detached_root = active.root_path.clone();
            drop(active._watcher);
            state.record_terminated(
                watch_id,
                "detached_emit_error",
                detached_root,
                Some(format!("监听事件推送失败，后端已自动摘除句柄: {emit_err}")),
            );
        }
    }
}

pub(super) fn spawn_watch_event_loop(params: WatchLoopParams) -> JoinHandle<()> {
    let WatchLoopParams {
        watch_id,
        root_path,
        mut changed_rx,
        mut error_rx,
        debounce,
        max_wait,
        on_event,
        state_ref,
    } = params;

    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                maybe_err = error_rx.recv() => {
                    let Some(err_info) = maybe_err else {
                        return;
                    };
                    let payload = WorkspaceWatchErrorPayload {
                        root_path: root_path.clone(),
                        watch_id,
                        kind: err_info.kind.to_string(),
                        message: err_info.message,
                    };
                    if let Err(emit_err) = on_event(WorkspaceWatchEvent::Error(payload)) {
                        detach_on_emit_failure(&state_ref, watch_id, &root_path, &emit_err);
                        return;
                    }
                }
                maybe_changed = changed_rx.recv() => {
                    if maybe_changed.is_none() {
                        return;
                    }
                    let start = tokio::time::Instant::now();
                    let mut should_emit_changed = true;
                    loop {
                        let elapsed = start.elapsed();
                        if elapsed >= max_wait {
                            break;
                        }
                        let remaining_max = max_wait.saturating_sub(elapsed);
                        let wait_dur = debounce.min(remaining_max);
                        tokio::select! {
                            biased;
                            maybe_err = error_rx.recv() => {
                                let Some(err_info) = maybe_err else {
                                    should_emit_changed = false;
                                    break;
                                };
                                let payload = WorkspaceWatchErrorPayload {
                                    root_path: root_path.clone(),
                                    watch_id,
                                    kind: err_info.kind.to_string(),
                                    message: err_info.message,
                                };
                                if let Err(emit_err) = on_event(WorkspaceWatchEvent::Error(payload)) {
                                    detach_on_emit_failure(&state_ref, watch_id, &root_path, &emit_err);
                                    return;
                                }
                            }
                            next_changed = changed_rx.recv() => {
                                match next_changed {
                                    Some(()) => continue,
                                    None => {
                                        should_emit_changed = false;
                                        break;
                                    }
                                }
                            }
                            () = tokio::time::sleep(wait_dur) => {
                                break;
                            }
                        }
                    }
                    if !should_emit_changed {
                        return;
                    }
                    let payload = WorkspaceChangedPayload {
                        root_path: root_path.clone(),
                        watch_id,
                    };
                    if let Err(emit_err) = on_event(WorkspaceWatchEvent::Changed(payload)) {
                        detach_on_emit_failure(&state_ref, watch_id, &root_path, &emit_err);
                        return;
                    }
                }
            }
        }
    })
}

pub(super) struct PendingWatchBuild {
    #[cfg(test)]
    pub(super) canonical_root: PathBuf,
    pub(super) watcher: RecommendedWatcher,
    pub(super) changed_rx: mpsc::Receiver<()>,
    pub(super) error_rx: mpsc::Receiver<NotifyWatchError>,
}

pub(super) fn build_os_watcher(root: PathBuf) -> Result<PendingWatchBuild, String> {
    let meta = fs::metadata(&root).map_err(|e| format_watch_io_error("工作区目录不可访问", &e))?;
    if !meta.is_dir() {
        return Err("[NOT_A_DIRECTORY] 监听目标不是有效目录".to_string());
    }
    let canonical_root = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());

    let (changed_tx, changed_rx) = mpsc::channel::<()>(1);
    let (error_tx, error_rx) = mpsc::channel::<NotifyWatchError>(ERROR_CHANNEL_CAPACITY);
    let raw_for_cb = root.clone();
    let canon_for_cb = canonical_root.clone();

    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| match res {
            Ok(ev) => {
                if should_trigger_refresh(&raw_for_cb, &canon_for_cb, &ev) {
                    match changed_tx.try_send(()) {
                        Ok(())
                        | Err(mpsc::error::TrySendError::Full(()))
                        | Err(mpsc::error::TrySendError::Closed(())) => {}
                    }
                }
            }
            Err(err) => {
                let info = NotifyWatchError {
                    kind: classify_notify_error(&err),
                    message: format!("文件监听运行期错误: {err}"),
                };
                if let Err(send_err) = error_tx.try_send(info) {
                    eprintln!(
                        "[OneDoc][workspace-watcher] failed to enqueue notify error: {send_err}"
                    );
                }
            }
        },
        Config::default(),
    )
    .map_err(|e| format!("[WATCHER_ERROR] 初始化文件监听器失败: {e}"))?;

    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| format!("[WATCHER_ERROR] 监听工作区目录失败: {e}"))?;

    Ok(PendingWatchBuild {
        #[cfg(test)]
        canonical_root,
        watcher,
        changed_rx,
        error_rx,
    })
}
