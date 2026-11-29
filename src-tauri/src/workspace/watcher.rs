use super::watcher_loop::{
    build_os_watcher, spawn_watch_event_loop, PendingWatchBuild, WatchLoopParams,
};
use notify::RecommendedWatcher;
use serde::Serialize;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::task::JoinHandle;

pub const WORKSPACE_CHANGED_EVENT: &str = "workspace-changed";
pub const WORKSPACE_WATCH_ERROR_EVENT: &str = "workspace-watch-error";

const DEBOUNCE_DELAY_MS: u64 = 250;
const DEBOUNCE_MAX_WAIT_MS: u64 = 1000;
const MAX_TERMINATED_WATCH_HISTORY: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedPayload {
    pub root_path: String,
    pub watch_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWatchErrorPayload {
    pub root_path: String,
    pub watch_id: u64,
    pub kind: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWatchStatus {
    pub watch_id: u64,
    pub active: bool,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceWatchEvent {
    Changed(WorkspaceChangedPayload),
    Error(WorkspaceWatchErrorPayload),
}

pub type WatchEventSink = Arc<dyn Fn(WorkspaceWatchEvent) -> Result<(), String> + Send + Sync>;

pub(super) struct ActiveWatch {
    pub(super) id: u64,
    #[cfg(test)]
    canonical_root: PathBuf,
    pub(super) root_path: String,
    pub(super) _watcher: RecommendedWatcher,
    task: JoinHandle<()>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TerminatedWatchRecord {
    state: &'static str,
    root_path: String,
    reason: Option<String>,
}

#[derive(Default)]
pub(super) struct WatcherState {
    generation: u64,
    pending_id: Option<u64>,
    pub(super) active: Option<ActiveWatch>,
    terminated: VecDeque<(u64, TerminatedWatchRecord)>,
}

impl WatcherState {
    pub(super) fn record_terminated(
        &mut self,
        watch_id: u64,
        state: &'static str,
        root_path: String,
        reason: Option<String>,
    ) {
        if self.terminated.len() >= MAX_TERMINATED_WATCH_HISTORY {
            self.terminated.pop_front();
        }
        self.terminated.push_back((
            watch_id,
            TerminatedWatchRecord {
                state,
                root_path,
                reason,
            },
        ));
    }
}

#[derive(Clone, Default)]
pub struct WorkspaceWatcherManager {
    inner: Arc<Mutex<WatcherState>>,
}

impl WorkspaceWatcherManager {
    fn reserve_watch_slot(&self) -> u64 {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.generation += 1;
        let my_id = state.generation;
        state.pending_id = Some(my_id);
        if let Some(prev) = state.active.take() {
            let prev_id = prev.id;
            let prev_root = prev.root_path.clone();
            prev.task.abort();
            drop(prev._watcher);
            state.record_terminated(
                prev_id,
                "superseded",
                prev_root,
                Some("已被新的工作区监听替代".to_string()),
            );
        }
        my_id
    }

    fn clear_pending_if_matches(&self, watch_id: u64) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.pending_id == Some(watch_id) {
            state.pending_id = None;
        }
    }

    fn commit_watch_slot(
        &self,
        my_id: u64,
        root_path: String,
        built: PendingWatchBuild,
        debounce: Duration,
        max_wait: Duration,
        on_event: WatchEventSink,
    ) -> bool {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.generation != my_id || state.pending_id != Some(my_id) {
            drop(built.watcher);
            return false;
        }
        state.pending_id = None;

        let task = spawn_watch_event_loop(WatchLoopParams {
            watch_id: my_id,
            root_path: root_path.clone(),
            changed_rx: built.changed_rx,
            error_rx: built.error_rx,
            debounce,
            max_wait,
            on_event,
            state_ref: Arc::clone(&self.inner),
        });

        state.active = Some(ActiveWatch {
            id: my_id,
            #[cfg(test)]
            canonical_root: built.canonical_root,
            root_path,
            _watcher: built.watcher,
            task,
        });
        true
    }

    pub async fn watch_with_sink(
        &self,
        root_path: String,
        on_event: WatchEventSink,
    ) -> Result<u64, String> {
        self.watch_with_sink_and_timing(
            root_path,
            on_event,
            Duration::from_millis(DEBOUNCE_DELAY_MS),
            Duration::from_millis(DEBOUNCE_MAX_WAIT_MS),
        )
        .await
    }

    async fn watch_with_sink_and_timing(
        &self,
        root_path: String,
        on_event: WatchEventSink,
        debounce: Duration,
        max_wait: Duration,
    ) -> Result<u64, String> {
        self.watch_with_builder(root_path, on_event, debounce, max_wait, build_os_watcher)
            .await
    }

    async fn watch_with_builder<F>(
        &self,
        root_path: String,
        on_event: WatchEventSink,
        debounce: Duration,
        max_wait: Duration,
        builder: F,
    ) -> Result<u64, String>
    where
        F: FnOnce(PathBuf) -> Result<PendingWatchBuild, String> + Send + 'static,
    {
        // Stop any existing watcher BEFORE validating the new path so failed switches never leave zombie handles.
        let my_id = self.reserve_watch_slot();
        let root_for_watch = PathBuf::from(&root_path);

        let build_res = tokio::task::spawn_blocking(move || builder(root_for_watch))
            .await
            .map_err(|e| format!("[WATCHER_ERROR] 启动文件监听任务失败: {e}"));

        let built = match build_res {
            Ok(Ok(built)) => built,
            Ok(Err(err)) => {
                self.clear_pending_if_matches(my_id);
                return Err(err);
            }
            Err(err) => {
                self.clear_pending_if_matches(my_id);
                return Err(err);
            }
        };

        if !self.commit_watch_slot(my_id, root_path, built, debounce, max_wait, on_event) {
            return Err("[WATCHER_CANCELLED] 文件监听启动已被取消或被新监听替代".to_string());
        }
        Ok(my_id)
    }

    pub async fn watch(&self, app: AppHandle, root_path: String) -> Result<u64, String> {
        let sink: WatchEventSink = Arc::new(move |event| match event {
            WorkspaceWatchEvent::Changed(payload) => app
                .emit(WORKSPACE_CHANGED_EVENT, payload)
                .map_err(|e| format!("发射 {WORKSPACE_CHANGED_EVENT} 事件失败: {e}")),
            WorkspaceWatchEvent::Error(payload) => app
                .emit(WORKSPACE_WATCH_ERROR_EVENT, payload)
                .map_err(|e| format!("发射 {WORKSPACE_WATCH_ERROR_EVENT} 事件失败: {e}")),
        });
        self.watch_with_sink(root_path, sink).await
    }

    pub fn get_status(&self, watch_id: u64) -> WorkspaceWatchStatus {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.active.as_ref().is_some_and(|a| a.id == watch_id) {
            let task_finished = state.active.as_ref().is_some_and(|a| a.task.is_finished());
            if !task_finished {
                let root_path = state.active.as_ref().map(|a| a.root_path.clone());
                return WorkspaceWatchStatus {
                    watch_id,
                    active: true,
                    state: "active".to_string(),
                    root_path,
                    reason: None,
                };
            }
            if let Some(active) = state.active.take() {
                let dead_root = active.root_path.clone();
                drop(active._watcher);
                let reason = "监听事件循环已意外退出，后端已摘除句柄".to_string();
                state.record_terminated(
                    watch_id,
                    "detached_task_exited",
                    dead_root.clone(),
                    Some(reason.clone()),
                );
                return WorkspaceWatchStatus {
                    watch_id,
                    active: false,
                    state: "detached_task_exited".to_string(),
                    root_path: Some(dead_root),
                    reason: Some(reason),
                };
            }
        }

        if let Some((_, rec)) = state
            .terminated
            .iter()
            .rev()
            .find(|(id, _)| *id == watch_id)
        {
            return WorkspaceWatchStatus {
                watch_id,
                active: false,
                state: rec.state.to_string(),
                root_path: Some(rec.root_path.clone()),
                reason: rec.reason.clone(),
            };
        }

        WorkspaceWatchStatus {
            watch_id,
            active: false,
            state: "unknown".to_string(),
            root_path: None,
            reason: Some("未找到对应的活跃监听会话".to_string()),
        }
    }

    pub fn stop_by_id(&self, watch_id: u64) -> bool {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.active.as_ref().is_some_and(|a| a.id == watch_id) {
            state.generation += 1;
            if let Some(active) = state.active.take() {
                let stopped_root = active.root_path.clone();
                active.task.abort();
                drop(active._watcher);
                state.record_terminated(
                    watch_id,
                    "stopped",
                    stopped_root,
                    Some("监听已停止".to_string()),
                );
            }
            return true;
        }
        if state.pending_id == Some(watch_id) {
            state.generation += 1;
            state.pending_id = None;
            return true;
        }
        false
    }

    pub fn stop_sync(&self) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.generation += 1;
        state.pending_id = None;
        if let Some(active) = state.active.take() {
            let stopped_id = active.id;
            let stopped_root = active.root_path.clone();
            active.task.abort();
            drop(active._watcher);
            state.record_terminated(
                stopped_id,
                "stopped",
                stopped_root,
                Some("监听已停止".to_string()),
            );
        }
    }

    #[cfg(test)]
    fn active_count(&self) -> usize {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        usize::from(state.active.is_some())
    }

    #[cfg(test)]
    fn active_info(&self) -> Option<(u64, PathBuf, String)> {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state
            .active
            .as_ref()
            .map(|a| (a.id, a.canonical_root.clone(), a.root_path.clone()))
    }
}

#[tauri::command]
pub async fn watch_workspace(
    app: AppHandle,
    manager: State<'_, WorkspaceWatcherManager>,
    root_path: String,
) -> Result<u64, String> {
    manager.watch(app, root_path).await
}

#[tauri::command]
pub async fn unwatch_workspace(
    manager: State<'_, WorkspaceWatcherManager>,
    watch_id: u64,
) -> Result<bool, String> {
    Ok(manager.stop_by_id(watch_id))
}

#[tauri::command]
pub async fn get_workspace_watch_status(
    manager: State<'_, WorkspaceWatcherManager>,
    watch_id: u64,
) -> Result<WorkspaceWatchStatus, String> {
    Ok(manager.get_status(watch_id))
}

#[cfg(test)]
#[path = "watcher_tests.rs"]
mod tests;
