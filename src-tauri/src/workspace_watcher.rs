use notify::event::ModifyKind;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

pub const WORKSPACE_CHANGED_EVENT: &str = "workspace-changed";
const DEBOUNCE_DELAY_MS: u64 = 250;
const DEBOUNCE_MAX_WAIT_MS: u64 = 1000;
const MAX_TREE_COMPONENTS: usize = 7;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedPayload {
    pub root_path: String,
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
        EventKind::Access(_)
        | EventKind::Modify(ModifyKind::Metadata(_))
        | EventKind::Other => return false,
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

fn spawn_debounced_loop(
    mut rx: mpsc::Receiver<()>,
    debounce: Duration,
    max_wait: Duration,
    on_emit: Arc<dyn Fn() + Send + Sync>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        while rx.recv().await.is_some() {
            let start = tokio::time::Instant::now();
            loop {
                let elapsed = start.elapsed();
                if elapsed >= max_wait {
                    break;
                }
                let remaining_max = max_wait.saturating_sub(elapsed);
                let wait_dur = debounce.min(remaining_max);
                match tokio::time::timeout(wait_dur, rx.recv()).await {
                    Ok(Some(())) => continue,
                    Ok(None) => return,
                    Err(_) => break,
                }
            }
            on_emit();
        }
    })
}

struct ActiveWatch {
    canonical_root: PathBuf,
    root_path: String,
    _watcher: RecommendedWatcher,
    task: JoinHandle<()>,
}

#[derive(Default)]
struct WatcherState {
    generation: u64,
    active: Option<ActiveWatch>,
}

#[derive(Clone, Default)]
pub struct WorkspaceWatcherManager {
    inner: Arc<Mutex<WatcherState>>,
}

impl WorkspaceWatcherManager {
    pub async fn watch(&self, app: AppHandle, root_path: String) -> Result<(), String> {
        let root = PathBuf::from(&root_path);
        if !root.exists() || !root.is_dir() {
            return Err("工作区目录不存在".to_string());
        }
        let canonical_root = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());

        let my_gen = {
            let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(active) = &state.active {
                if active.canonical_root == canonical_root
                    && active.root_path == root_path
                    && !active.task.is_finished()
                {
                    return Ok(());
                }
            }
            state.generation += 1;
            if let Some(prev) = state.active.take() {
                prev.task.abort();
                drop(prev._watcher);
            }
            state.generation
        };

        let (tx, rx) = mpsc::channel::<()>(1);
        let raw_for_cb = root.clone();
        let canon_for_cb = canonical_root.clone();
        let root_for_watch = root.clone();

        let watcher = tokio::task::spawn_blocking(move || -> Result<RecommendedWatcher, String> {
            let mut watcher = RecommendedWatcher::new(
                move |res: notify::Result<Event>| match res {
                    Ok(ev) => {
                        if should_trigger_refresh(&raw_for_cb, &canon_for_cb, &ev) {
                            let _ = tx.try_send(());
                        }
                    }
                    Err(_) => {
                        let _ = tx.try_send(());
                    }
                },
                Config::default(),
            )
            .map_err(|e| format!("初始化文件监听器失败: {e}"))?;

            watcher
                .watch(&root_for_watch, RecursiveMode::Recursive)
                .map_err(|e| format!("监听工作区目录失败: {e}"))?;

            Ok(watcher)
        })
        .await
        .map_err(|e| format!("启动文件监听任务失败: {e}"))??;

        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.generation != my_gen {
            drop(watcher);
            return Ok(());
        }

        let emit_root = root_path.clone();
        let on_emit: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            let _ = app.emit(
                WORKSPACE_CHANGED_EVENT,
                WorkspaceChangedPayload {
                    root_path: emit_root.clone(),
                },
            );
        });

        let task = spawn_debounced_loop(
            rx,
            Duration::from_millis(DEBOUNCE_DELAY_MS),
            Duration::from_millis(DEBOUNCE_MAX_WAIT_MS),
            on_emit,
        );

        state.active = Some(ActiveWatch {
            canonical_root,
            root_path,
            _watcher: watcher,
            task,
        });

        Ok(())
    }

    pub fn stop_sync(&self) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.generation += 1;
        if let Some(active) = state.active.take() {
            active.task.abort();
            drop(active._watcher);
        }
    }
}

#[tauri::command]
pub async fn watch_workspace(
    app: AppHandle,
    manager: State<'_, WorkspaceWatcherManager>,
    root_path: String,
) -> Result<(), String> {
    manager.watch(app, root_path).await
}

#[tauri::command]
pub async fn unwatch_workspace(
    manager: State<'_, WorkspaceWatcherManager>,
) -> Result<(), String> {
    manager.stop_sync();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, DataChange, MetadataKind, RemoveKind, RenameMode};
    use notify::event::Flag;

    #[test]
    fn test_should_trigger_refresh_filters_ignored_and_unsupported() {
        let tmp = std::env::temp_dir().join("onedoc_watcher_filter_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let canonical = fs::canonicalize(&tmp).unwrap_or_else(|_| tmp.clone());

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
                should_trigger_refresh(&tmp, &canonical, &ev),
                "expected {:?} to trigger",
                path
            );
        }

        // Directories (including dotted names like v1.2) trigger
        let dir_ev = Event::new(EventKind::Create(CreateKind::Folder)).add_path(dotted_dir.clone());
        assert!(should_trigger_refresh(&tmp, &canonical, &dir_ev));
        let del_dir_ev =
            Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(tmp.join("deleted_v1.2"));
        assert!(should_trigger_refresh(&tmp, &canonical, &del_dir_ev));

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
                !should_trigger_refresh(&tmp, &canonical, &ev),
                "expected {:?} to be ignored",
                ignored_path
            );
        }

        // Access & Metadata events do NOT trigger
        let access_ev = Event::new(EventKind::Access(AccessKind::Any)).add_path(doc_md.clone());
        assert!(!should_trigger_refresh(&tmp, &canonical, &access_ev));
        let meta_ev =
            Event::new(EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)))
                .add_path(doc_md.clone());
        assert!(!should_trigger_refresh(&tmp, &canonical, &meta_ev));

        // Unsupported existing file (.log) does NOT trigger
        let log_ev =
            Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any))).add_path(log_file);
        assert!(!should_trigger_refresh(&tmp, &canonical, &log_ev));

        // Deleted supported file triggers
        let deleted_md = tmp.join("removed.md");
        let del_ev = Event::new(EventKind::Remove(RemoveKind::File)).add_path(deleted_md);
        assert!(should_trigger_refresh(&tmp, &canonical, &del_ev));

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
        assert!(!should_trigger_refresh(&tmp, &canonical, &deep_ev));

        // Rename event triggers
        let rename_ev = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(tmp.join("old.md"))
            .add_path(tmp.join("new.md"));
        assert!(should_trigger_refresh(&tmp, &canonical, &rename_ev));

        // Flag::Rescan always triggers even with ignored path
        let rescan_ev = Event::new(EventKind::Other)
            .add_path(tmp.join(".git").join("HEAD"))
            .set_flag(Flag::Rescan);
        assert!(should_trigger_refresh(&tmp, &canonical, &rescan_ev));

        // Root modify without structural change does not trigger
        let root_mod_ev =
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(canonical.clone());
        assert!(!should_trigger_refresh(&tmp, &canonical, &root_mod_ev));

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

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_real_watcher_detects_create_delete_and_releases_handle() {
        let tmp = std::env::temp_dir().join("onedoc_real_watcher_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let canonical = fs::canonicalize(&tmp).unwrap_or_else(|_| tmp.clone());

        let (tx, rx) = mpsc::channel::<()>(1);
        let (notify_tx, mut notify_rx) = mpsc::unbounded_channel::<()>();

        let raw_cb = tmp.clone();
        let canon_cb = canonical.clone();
        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| match res {
                Ok(ev) => {
                    if should_trigger_refresh(&raw_cb, &canon_cb, &ev) {
                        let _ = tx.try_send(());
                    }
                }
                Err(_) => {
                    let _ = tx.try_send(());
                }
            },
            Config::default(),
        )
        .expect("create watcher");

        watcher
            .watch(&tmp, RecursiveMode::Recursive)
            .expect("watch tmp");

        let on_emit: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            let _ = notify_tx.send(());
        });
        let task = spawn_debounced_loop(
            rx,
            Duration::from_millis(50),
            Duration::from_millis(200),
            on_emit,
        );

        // Give the OS watcher a brief moment to settle
        tokio::time::sleep(Duration::from_millis(50)).await;

        // Ignored folder writes should NOT emit
        let sessions_dir = tmp.join(".onedoc").join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        fs::write(sessions_dir.join("s1.jsonl"), "{}\n").unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;
        assert!(
            notify_rx.try_recv().is_err(),
            "writing inside .onedoc/sessions must not trigger workspace refresh"
        );

        // Creating a markdown file MUST trigger
        let md_path = tmp.join("hello.md");
        fs::write(&md_path, "# Hello").unwrap();
        tokio::time::timeout(Duration::from_secs(2), notify_rx.recv())
            .await
            .expect("timed out waiting for create notification")
            .expect("notification channel closed");

        // Drain any trailing coalesced event before testing deletion
        tokio::time::sleep(Duration::from_millis(120)).await;
        while notify_rx.try_recv().is_ok() {}

        // Deleting the markdown file MUST trigger
        fs::remove_file(&md_path).unwrap();
        tokio::time::timeout(Duration::from_secs(2), notify_rx.recv())
            .await
            .expect("timed out waiting for delete notification")
            .expect("notification channel closed");

        // Dropping watcher and aborting task must release directory handle
        task.abort();
        drop(watcher);
        tokio::time::sleep(Duration::from_millis(30)).await;
        fs::remove_dir_all(&tmp).expect("failed to remove watched dir after drop");
    }
}
