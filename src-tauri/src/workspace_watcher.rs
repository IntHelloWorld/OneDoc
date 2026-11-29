use notify::event::ModifyKind;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::VecDeque;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

pub const WORKSPACE_CHANGED_EVENT: &str = "workspace-changed";
pub const WORKSPACE_WATCH_ERROR_EVENT: &str = "workspace-watch-error";

const DEBOUNCE_DELAY_MS: u64 = 250;
const DEBOUNCE_MAX_WAIT_MS: u64 = 1000;
const MAX_TREE_COMPONENTS: usize = 7;
const ERROR_CHANNEL_CAPACITY: usize = 16;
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

#[derive(Debug, Clone)]
struct NotifyWatchError {
    kind: &'static str,
    message: String,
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

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

#[cfg(target_os = "windows")]
fn strip_prefix_case_insensitive(path: &Path, root: &Path) -> Option<PathBuf> {
    let path_comps: Vec<Component<'_>> = path
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let root_comps: Vec<Component<'_>> = root
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    if path_comps.len() < root_comps.len() {
        return None;
    }
    for (pc, rc) in path_comps.iter().zip(root_comps.iter()) {
        let p_str = pc.as_os_str().to_string_lossy().to_lowercase();
        let r_str = rc.as_os_str().to_string_lossy().to_lowercase();
        if p_str != r_str {
            return None;
        }
    }
    let mut rel = PathBuf::new();
    for pc in &path_comps[root_comps.len()..] {
        rel.push(pc.as_os_str());
    }
    Some(rel)
}

fn relative_to_root(raw_root: &Path, canonical_root: &Path, path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(canonical_root) {
        return Some(rel.to_path_buf());
    }
    if let Ok(rel) = path.strip_prefix(raw_root) {
        return Some(rel.to_path_buf());
    }

    let clean_path = strip_verbatim_prefix(path);
    let clean_canon = strip_verbatim_prefix(canonical_root);
    let clean_raw = strip_verbatim_prefix(raw_root);

    if let Ok(rel) = clean_path.strip_prefix(&clean_canon) {
        return Some(rel.to_path_buf());
    }
    if let Ok(rel) = clean_path.strip_prefix(&clean_raw) {
        return Some(rel.to_path_buf());
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(rel) = strip_prefix_case_insensitive(&clean_path, &clean_canon) {
            return Some(rel);
        }
        if let Some(rel) = strip_prefix_case_insensitive(&clean_path, &clean_raw) {
            return Some(rel);
        }
    }

    None
}

pub(crate) fn should_trigger_refresh(
    raw_root: &Path,
    canonical_root: &Path,
    event: &Event,
) -> bool {
    if event.need_rescan() {
        return true;
    }

    match event.kind {
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)) | EventKind::Other => {
            return false
        }
        _ => {}
    }

    let is_structural = matches!(
        event.kind,
        EventKind::Create(_)
            | EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Name(_))
            | EventKind::Any
    );

    if event.paths.is_empty() {
        return is_structural;
    }

    for p in &event.paths {
        let Some(rel) = relative_to_root(raw_root, canonical_root, p) else {
            continue;
        };

        if rel.as_os_str().is_empty() {
            if is_structural {
                return true;
            }
            continue;
        }

        let mut comp_count = 0usize;
        let mut ignored = false;
        for comp in rel.components() {
            if let Component::Normal(os) = comp {
                comp_count += 1;
                if comp_count > MAX_TREE_COMPONENTS {
                    ignored = true;
                    break;
                }
                let name = os.to_string_lossy();
                if crate::workspace::should_ignore(&name) {
                    ignored = true;
                    break;
                }
            }
        }
        if ignored {
            continue;
        }

        if p.is_file() && crate::workspace::detect_kind(p).is_none() {
            continue;
        }

        return true;
    }

    false
}

struct WatchLoopParams {
    watch_id: u64,
    root_path: String,
    changed_rx: mpsc::Receiver<()>,
    error_rx: mpsc::Receiver<NotifyWatchError>,
    debounce: Duration,
    max_wait: Duration,
    on_event: WatchEventSink,
    state_ref: Arc<Mutex<WatcherState>>,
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

fn spawn_watch_event_loop(params: WatchLoopParams) -> JoinHandle<()> {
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

struct ActiveWatch {
    id: u64,
    #[cfg(test)]
    canonical_root: PathBuf,
    root_path: String,
    _watcher: RecommendedWatcher,
    task: JoinHandle<()>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TerminatedWatchRecord {
    state: &'static str,
    root_path: String,
    reason: Option<String>,
}

#[derive(Default)]
struct WatcherState {
    generation: u64,
    pending_id: Option<u64>,
    active: Option<ActiveWatch>,
    terminated: VecDeque<(u64, TerminatedWatchRecord)>,
}

impl WatcherState {
    fn record_terminated(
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

struct PendingWatchBuild {
    #[cfg(test)]
    canonical_root: PathBuf,
    watcher: RecommendedWatcher,
    changed_rx: mpsc::Receiver<()>,
    error_rx: mpsc::Receiver<NotifyWatchError>,
}

fn build_os_watcher(root: PathBuf) -> Result<PendingWatchBuild, String> {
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
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;
    use notify::event::Flag;
    use notify::event::{AccessKind, CreateKind, DataChange, MetadataKind, RemoveKind, RenameMode};

    #[test]
    fn test_should_trigger_refresh_filters_ignored_and_unsupported() {
        let tmp_dir = TempTestDir::new("onedoc_watcher_filter_test");
        let tmp = tmp_dir.path();
        let canonical = fs::canonicalize(tmp).unwrap_or_else(|_| tmp.to_path_buf());

        // Create some real files on disk to verify `p.is_file()` handling
        let doc_md = tmp.join("note.md");
        let doc_od = tmp.join("plan.od");
        let doc_docx = tmp.join("spec.docx");
        let doc_pdf = tmp.join("ref.pdf");
        let doc_txt = tmp.join("memo.txt");
        let doc_json = tmp.join("meta.json");
        let log_file = tmp.join("debug.log");
        fs::write(&doc_md, "# hello").unwrap();
        fs::write(&doc_od, "od").unwrap();
        fs::write(&doc_docx, "docx").unwrap();
        fs::write(&doc_pdf, "pdf").unwrap();
        fs::write(&doc_txt, "txt").unwrap();
        fs::write(&doc_json, "{}").unwrap();
        fs::write(&log_file, "log").unwrap();

        let dotted_dir = tmp.join("v1.2");
        fs::create_dir_all(&dotted_dir).unwrap();

        // Supported docs trigger
        for path in [&doc_md, &doc_od, &doc_docx, &doc_pdf, &doc_txt, &doc_json] {
            let ev = Event::new(EventKind::Create(CreateKind::File)).add_path(path.clone());
            assert!(
                should_trigger_refresh(tmp, &canonical, &ev),
                "expected {:?} to trigger",
                path
            );
        }

        // Directories (including dotted names like v1.2) trigger
        let dir_ev = Event::new(EventKind::Create(CreateKind::Folder)).add_path(dotted_dir.clone());
        assert!(should_trigger_refresh(tmp, &canonical, &dir_ev));
        let del_dir_ev =
            Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(tmp.join("deleted_v1.2"));
        assert!(should_trigger_refresh(tmp, &canonical, &del_dir_ev));

        // Ignored folders & dotfiles do NOT trigger
        for ignored_path in [
            tmp.join(".git").join("index"),
            tmp.join(".onedoc").join("sessions").join("s1.jsonl"),
            tmp.join("node_modules").join("pkg").join("readme.md"),
            tmp.join("target").join("debug").join("out.txt"),
            tmp.join(".hidden.md"),
            tmp.join("package-lock.json"),
        ] {
            let ev = Event::new(EventKind::Create(CreateKind::File)).add_path(ignored_path.clone());
            assert!(
                !should_trigger_refresh(tmp, &canonical, &ev),
                "expected {:?} to be ignored",
                ignored_path
            );
        }

        // Access & Metadata events do NOT trigger
        let access_ev = Event::new(EventKind::Access(AccessKind::Any)).add_path(doc_md.clone());
        assert!(!should_trigger_refresh(tmp, &canonical, &access_ev));
        let meta_ev = Event::new(EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)))
            .add_path(doc_md.clone());
        assert!(!should_trigger_refresh(tmp, &canonical, &meta_ev));

        // Unsupported existing file (.log) does NOT trigger
        let log_ev =
            Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any))).add_path(log_file);
        assert!(!should_trigger_refresh(tmp, &canonical, &log_ev));

        // Deleted supported file triggers
        let deleted_md = tmp.join("removed.md");
        let del_ev = Event::new(EventKind::Remove(RemoveKind::File)).add_path(deleted_md);
        assert!(should_trigger_refresh(tmp, &canonical, &del_ev));

        // Depth > MAX_TREE_COMPONENTS (7) ignored
        let deep = tmp
            .join("a")
            .join("b")
            .join("c")
            .join("d")
            .join("e")
            .join("f")
            .join("g")
            .join("too_deep.md");
        let deep_ev = Event::new(EventKind::Create(CreateKind::File)).add_path(deep);
        assert!(!should_trigger_refresh(tmp, &canonical, &deep_ev));

        // Rename event triggers
        let rename_ev = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(tmp.join("old.md"))
            .add_path(tmp.join("new.md"));
        assert!(should_trigger_refresh(tmp, &canonical, &rename_ev));

        // Flag::Rescan always triggers even with ignored path
        let rescan_ev = Event::new(EventKind::Other)
            .add_path(tmp.join(".git").join("HEAD"))
            .set_flag(Flag::Rescan);
        assert!(should_trigger_refresh(tmp, &canonical, &rescan_ev));

        // Root modify without structural change does not trigger
        let root_mod_ev =
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(canonical.clone());
        assert!(!should_trigger_refresh(tmp, &canonical, &root_mod_ev));

        // Windows verbatim prefix & case-insensitive prefix matching
        #[cfg(target_os = "windows")]
        {
            let lower_raw = PathBuf::from(tmp.to_string_lossy().to_lowercase());
            let upper_file = PathBuf::from(format!(
                "{}\\CASE_TEST.MD",
                tmp.to_string_lossy().to_uppercase()
            ));
            let win_ev = Event::new(EventKind::Create(CreateKind::File)).add_path(upper_file);
            assert!(should_trigger_refresh(&lower_raw, &canonical, &win_ev));
        }
    }

    #[tokio::test]
    async fn test_real_watcher_detects_create_delete_and_releases_handle() {
        let tmp_dir = TempTestDir::new("onedoc_real_watcher_test");
        let tmp = tmp_dir.path();
        let root_str = tmp.to_string_lossy().to_string();

        let (changed_tx, mut changed_rx) = mpsc::unbounded_channel::<WorkspaceChangedPayload>();
        let (error_tx, mut error_rx) = mpsc::unbounded_channel::<WorkspaceWatchErrorPayload>();

        let sink: WatchEventSink = Arc::new(move |ev| match ev {
            WorkspaceWatchEvent::Changed(payload) => changed_tx
                .send(payload)
                .map_err(|e| format!("send changed test event failed: {e}")),
            WorkspaceWatchEvent::Error(payload) => error_tx
                .send(payload)
                .map_err(|e| format!("send error test event failed: {e}")),
        });

        let manager = WorkspaceWatcherManager::default();
        let watch_id = manager
            .watch_with_sink_and_timing(
                root_str.clone(),
                sink,
                Duration::from_millis(50),
                Duration::from_millis(200),
            )
            .await
            .expect("start real watcher");
        assert_eq!(manager.active_count(), 1);

        // Give the OS watcher a brief moment to settle
        tokio::time::sleep(Duration::from_millis(50)).await;

        // Ignored folder writes should NOT emit
        let sessions_dir = tmp.join(".onedoc").join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        fs::write(sessions_dir.join("s1.jsonl"), "{}\n").unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;
        assert!(
            changed_rx.try_recv().is_err(),
            "writing inside .onedoc/sessions must not trigger workspace refresh"
        );
        assert!(
            error_rx.try_recv().is_err(),
            "expected zero notify errors while ignoring dotfiles"
        );

        // Creating a markdown file MUST trigger changed event and appear in scan_workspace
        let md_path = tmp.join("hello.md");
        fs::write(&md_path, "# Hello").unwrap();
        let create_payload = tokio::time::timeout(Duration::from_secs(2), changed_rx.recv())
            .await
            .expect("timed out waiting for create notification")
            .expect("notification channel closed");
        assert_eq!(create_payload.watch_id, watch_id);
        assert_eq!(create_payload.root_path, root_str);
        assert!(
            error_rx.try_recv().is_err(),
            "expected zero notify errors on file creation"
        );
        let tree_after_create =
            crate::workspace::scan_workspace(&root_str).expect("scan after create");
        assert!(
            tree_after_create.iter().any(|n| n.name == "hello.md"),
            "scan_workspace must contain hello.md after create"
        );

        // Drain any trailing coalesced event before testing deletion
        tokio::time::sleep(Duration::from_millis(120)).await;
        while changed_rx.try_recv().is_ok() {}

        // Deleting the markdown file MUST trigger changed event and disappear from scan_workspace
        fs::remove_file(&md_path).unwrap();
        let delete_payload = tokio::time::timeout(Duration::from_secs(2), changed_rx.recv())
            .await
            .expect("timed out waiting for delete notification")
            .expect("notification channel closed");
        assert_eq!(delete_payload.watch_id, watch_id);
        assert_eq!(delete_payload.root_path, root_str);
        assert!(
            error_rx.try_recv().is_err(),
            "expected zero notify errors on file deletion"
        );
        let tree_after_delete =
            crate::workspace::scan_workspace(&root_str).expect("scan after delete");
        assert!(
            !tree_after_delete.iter().any(|n| n.name == "hello.md"),
            "scan_workspace must not contain hello.md after delete"
        );

        // Stopping by watch_id must release directory handle cleanly
        assert!(manager.stop_by_id(watch_id));
        assert_eq!(manager.active_count(), 0);
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(tmp).expect("failed to remove watched dir after stop_by_id");
    }

    #[tokio::test]
    async fn test_watcher_lifecycle_switch_invalid_strict_mode_and_inflight_stop() {
        let dir_a = TempTestDir::new("onedoc_lifecycle_a");
        let dir_b = TempTestDir::new("onedoc_lifecycle_b");
        let dir_c = TempTestDir::new("onedoc_lifecycle_c");
        let dir_d = TempTestDir::new("onedoc_lifecycle_d");
        let missing_dir = dir_b.path().join("nonexistent_subdir");

        let (changed_tx, mut changed_rx) = mpsc::unbounded_channel::<WorkspaceChangedPayload>();
        let (error_tx, mut error_rx) = mpsc::unbounded_channel::<WorkspaceWatchErrorPayload>();
        let make_sink = || -> WatchEventSink {
            let ctx = changed_tx.clone();
            let etx = error_tx.clone();
            Arc::new(move |ev| match ev {
                WorkspaceWatchEvent::Changed(p) => ctx.send(p).map_err(|e| e.to_string()),
                WorkspaceWatchEvent::Error(p) => etx.send(p).map_err(|e| e.to_string()),
            })
        };

        let manager = WorkspaceWatcherManager::default();

        // 1. Start watching A
        let root_a = dir_a.path().to_string_lossy().to_string();
        let id_a = manager
            .watch_with_sink_and_timing(
                root_a.clone(),
                make_sink(),
                Duration::from_millis(40),
                Duration::from_millis(160),
            )
            .await
            .expect("watch A");
        assert_eq!(manager.active_count(), 1);
        assert_eq!(
            manager.active_info().map(|(id, _, r)| (id, r)),
            Some((id_a, root_a.clone()))
        );

        // 2. Switch A -> B: old A handle must be released, active must be B with newer token
        let root_b = dir_b.path().to_string_lossy().to_string();
        let id_b = manager
            .watch_with_sink_and_timing(
                root_b.clone(),
                make_sink(),
                Duration::from_millis(40),
                Duration::from_millis(160),
            )
            .await
            .expect("watch B");
        assert!(id_b > id_a);
        assert_eq!(manager.active_count(), 1);
        assert_eq!(
            manager.active_info().map(|(id, _, r)| (id, r)),
            Some((id_b, root_b.clone()))
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir_a.path()).expect("old dir A handle must be released after switch");

        // 3. StrictMode / out-of-order stale unwatch(id_a) must NOT stop active watcher B
        assert!(
            !manager.stop_by_id(id_a),
            "stale watch_id must not stop newer active watcher"
        );
        assert_eq!(manager.active_count(), 1);
        assert_eq!(
            manager.active_info().map(|(id, _, r)| (id, r)),
            Some((id_b, root_b.clone()))
        );

        // Verify B is still actively delivering events
        fs::write(dir_b.path().join("still_alive.md"), "# alive").unwrap();
        let ev_b = tokio::time::timeout(Duration::from_secs(2), changed_rx.recv())
            .await
            .expect("watcher B must remain alive after stale unwatch")
            .expect("channel open");
        assert_eq!(ev_b.watch_id, id_b);
        assert_eq!(ev_b.root_path, root_b);
        assert!(error_rx.try_recv().is_err());

        // 4. Switch B -> invalid path: must fail AND stop old watcher B (active count == 0, handle released)
        let invalid_err = manager
            .watch_with_sink_and_timing(
                missing_dir.to_string_lossy().to_string(),
                make_sink(),
                Duration::from_millis(40),
                Duration::from_millis(160),
            )
            .await
            .expect_err("watching invalid dir must return Err");
        assert!(invalid_err.contains("[WORKSPACE_NOT_FOUND]"));
        assert_eq!(
            manager.active_count(),
            0,
            "failed watch switch must not leave old watcher running"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir_b.path())
            .expect("old dir B handle must be released after switching to invalid path");

        // 5. Stop before in-flight start completes: cancelled build must NOT register and must release handle
        let pending_id = manager.reserve_watch_slot();
        let built_c = build_os_watcher(dir_c.path().to_path_buf()).expect("build watcher C");
        assert!(
            manager.stop_by_id(pending_id),
            "stop_by_id must cancel matching in-flight watch"
        );
        let committed_c = manager.commit_watch_slot(
            pending_id,
            dir_c.path().to_string_lossy().to_string(),
            built_c,
            Duration::from_millis(40),
            Duration::from_millis(160),
            make_sink(),
        );
        assert!(
            !committed_c,
            "cancelled in-flight watcher must not be committed"
        );
        assert_eq!(manager.active_count(), 0);
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir_c.path())
            .expect("cancelled in-flight dir C handle must be released");

        // 6. StrictMode remount same path: superseded in-flight watcher must not overwrite newer watcher D
        let stale_pending_id = manager.reserve_watch_slot();
        let stale_built_d = build_os_watcher(dir_d.path().to_path_buf()).expect("stale build D");
        let root_d = dir_d.path().to_string_lossy().to_string();
        let fresh_id_d = manager
            .watch_with_sink_and_timing(
                root_d.clone(),
                make_sink(),
                Duration::from_millis(40),
                Duration::from_millis(160),
            )
            .await
            .expect("fresh watch D");
        assert!(fresh_id_d > stale_pending_id);
        let committed_stale = manager.commit_watch_slot(
            stale_pending_id,
            root_d.clone(),
            stale_built_d,
            Duration::from_millis(40),
            Duration::from_millis(160),
            make_sink(),
        );
        assert!(
            !committed_stale,
            "superseded in-flight watcher must not overwrite fresh watcher"
        );
        assert_eq!(manager.active_count(), 1);
        assert_eq!(
            manager.active_info().map(|(id, _, r)| (id, r)),
            Some((fresh_id_d, root_d))
        );

        assert!(manager.stop_by_id(fresh_id_d));
        assert_eq!(manager.active_count(), 0);
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir_d.path()).expect("dir D handle must be released");
    }

    #[tokio::test]
    async fn test_watch_loop_emits_notify_errors_and_detaches_on_emit_failure() {
        let dir = TempTestDir::new("onedoc_watch_error_loop_test");
        let root_str = dir.path().to_string_lossy().to_string();

        // Part A: notify error must be emitted as WorkspaceWatchEvent::Error, NOT Changed
        let (event_tx, mut event_rx) = mpsc::unbounded_channel::<WorkspaceWatchEvent>();
        let (_changed_tx, changed_rx) = mpsc::channel::<()>(1);
        let (error_tx, error_rx) = mpsc::channel::<NotifyWatchError>(4);
        let state_ref = Arc::new(Mutex::new(WatcherState::default()));

        let loop_task = spawn_watch_event_loop(WatchLoopParams {
            watch_id: 42,
            root_path: root_str.clone(),
            changed_rx,
            error_rx,
            debounce: Duration::from_millis(30),
            max_wait: Duration::from_millis(100),
            on_event: Arc::new(move |ev| event_tx.send(ev).map_err(|e| e.to_string())),
            state_ref: Arc::clone(&state_ref),
        });

        error_tx
            .send(NotifyWatchError {
                kind: "permission",
                message: "permission denied".to_string(),
            })
            .await
            .unwrap();

        let emitted = tokio::time::timeout(Duration::from_secs(1), event_rx.recv())
            .await
            .expect("timed out waiting for error event")
            .expect("event channel closed");
        assert_eq!(
            emitted,
            WorkspaceWatchEvent::Error(WorkspaceWatchErrorPayload {
                root_path: root_str.clone(),
                watch_id: 42,
                kind: "permission".to_string(),
                message: "permission denied".to_string(),
            })
        );
        loop_task.abort();

        // Part B: when sink returns Err, watcher must log & detach (not silently stay zombie)
        let manager = WorkspaceWatcherManager::default();
        let failing_sink: WatchEventSink =
            Arc::new(|_| Err("simulated app.emit IPC failure".to_string()));
        let watch_id = manager
            .watch_with_sink_and_timing(
                root_str.clone(),
                failing_sink,
                Duration::from_millis(30),
                Duration::from_millis(100),
            )
            .await
            .expect("watch with failing sink");
        assert_eq!(manager.active_count(), 1);
        assert_eq!(manager.active_info().map(|(id, _, _)| id), Some(watch_id));

        // Trigger a real change so sink gets invoked and fails
        fs::write(dir.path().join("trigger.md"), "# trigger").unwrap();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while manager.active_count() > 0 && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(
            manager.active_count(),
            0,
            "watcher must detach after emit failure so handle is not leaked"
        );
        let detached_status = manager.get_status(watch_id);
        assert!(!detached_status.active);
        assert_eq!(detached_status.state, "detached_emit_error");
        assert_eq!(
            detached_status.root_path.as_deref(),
            Some(root_str.as_str())
        );
        assert!(detached_status
            .reason
            .as_deref()
            .is_some_and(|r| r.contains("simulated app.emit IPC failure")));

        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir.path())
            .expect("watched directory handle must be released after emit failure detach");
    }

    #[tokio::test]
    async fn test_cancelled_or_superseded_watch_returns_err_and_reports_watch_status() {
        let dir_a = TempTestDir::new("onedoc_watch_cancel_a");
        let dir_b = TempTestDir::new("onedoc_watch_cancel_b");
        let file_not_dir = dir_a.path().join("plain.txt");
        fs::write(&file_not_dir, "hi").unwrap();

        let manager = WorkspaceWatcherManager::default();
        let noop_sink: WatchEventSink = Arc::new(|_| Ok(()));

        // 1. Watching a plain file returns [NOT_A_DIRECTORY]
        let non_dir_err = manager
            .watch_with_sink_and_timing(
                file_not_dir.to_string_lossy().to_string(),
                Arc::clone(&noop_sink),
                Duration::from_millis(30),
                Duration::from_millis(100),
            )
            .await
            .expect_err("watching a file must return Err");
        assert!(
            non_dir_err.starts_with("[NOT_A_DIRECTORY]"),
            "expected [NOT_A_DIRECTORY], got: {non_dir_err}"
        );

        // 2. When a newer watch supersedes an in-flight build, the older watch MUST return Err (never Ok(id))
        let (entered_tx, entered_rx) = tokio::sync::oneshot::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let manager_bg = manager.clone();
        let root_a = dir_a.path().to_string_lossy().to_string();
        let sink_a = Arc::clone(&noop_sink);
        let root_a_for_task = root_a.clone();
        let task_a = tokio::spawn(async move {
            manager_bg
                .watch_with_builder(
                    root_a_for_task,
                    sink_a,
                    Duration::from_millis(30),
                    Duration::from_millis(100),
                    move |p| {
                        let _ = entered_tx.send(());
                        let _ = release_rx.recv();
                        build_os_watcher(p)
                    },
                )
                .await
        });

        // Wait until watch A is inside blocking build_os_watcher (non-blocking await so tokio drives task_a!)
        tokio::time::timeout(Duration::from_secs(2), entered_rx)
            .await
            .expect("timed out waiting for watch A to enter builder")
            .expect("entered channel closed");

        // Start watch B while watch A is still building -> supersedes A's pending slot
        let root_b = dir_b.path().to_string_lossy().to_string();
        let id_b = manager
            .watch_with_sink_and_timing(
                root_b.clone(),
                Arc::clone(&noop_sink),
                Duration::from_millis(30),
                Duration::from_millis(100),
            )
            .await
            .expect("watch B must succeed");

        // Release watch A's builder -> commit_watch_slot returns false -> MUST return Err!
        release_tx.send(()).unwrap();
        let res_a = task_a.await.expect("join watch A task");
        let err_a = res_a.expect_err("superseded watch must return Err, never Ok(watch_id)");
        assert!(
            err_a.starts_with("[WATCHER_CANCELLED]"),
            "expected [WATCHER_CANCELLED], got: {err_a}"
        );

        // Verify A's directory handle was dropped immediately
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(dir_a.path())
            .expect("superseded watch A must drop dir handle immediately");

        // 3. Verify get_status transitions: active -> stopped -> unknown
        let status_b = manager.get_status(id_b);
        assert!(status_b.active);
        assert_eq!(status_b.state, "active");
        assert_eq!(status_b.root_path.as_deref(), Some(root_b.as_str()));
        assert_eq!(status_b.reason, None);

        assert!(manager.stop_by_id(id_b));
        let status_b_stopped = manager.get_status(id_b);
        assert!(!status_b_stopped.active);
        assert_eq!(status_b_stopped.state, "stopped");
        assert_eq!(status_b_stopped.root_path.as_deref(), Some(root_b.as_str()));

        let unknown_status = manager.get_status(999_999);
        assert!(!unknown_status.active);
        assert_eq!(unknown_status.state, "unknown");
        assert_eq!(unknown_status.root_path, None);
    }
}
