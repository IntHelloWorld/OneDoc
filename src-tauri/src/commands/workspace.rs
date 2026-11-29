use crate::models::{FileTreeNode, WorkspaceFileContent};
use crate::workspace;
use crate::workspace::search::WorkspaceSearchHit;
use crate::workspace::watcher::{WorkspaceWatchStatus, WorkspaceWatcherManager};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn scan_workspace(root_path: String) -> Result<Vec<FileTreeNode>, String> {
    tokio::task::spawn_blocking(move || workspace::scan_workspace(&root_path))
        .await
        .map_err(|e| format!("扫描工作区任务失败: {e}"))?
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

#[tauri::command]
pub fn read_workspace_file(path: String) -> Result<WorkspaceFileContent, String> {
    workspace::read_workspace_file(&path)
}

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    workspace::read_text_file(&path)
}

#[tauri::command]
pub fn write_text_file(
    path: String,
    content: String,
    create_new: Option<bool>,
) -> Result<(), String> {
    workspace::write_text_file_with_options(&path, &content, create_new.unwrap_or(false))
}

#[tauri::command]
pub fn read_file_base64(path: String) -> Result<String, String> {
    workspace::read_file_base64(&path)
}

#[tauri::command]
pub fn delete_workspace_file(workspace_root: String, file_path: String) -> Result<(), String> {
    workspace::delete_workspace_file(&workspace_root, &file_path)
}

#[tauri::command]
pub fn create_sample_workspace(target_dir: String) -> Result<String, String> {
    workspace::create_sample_workspace(&target_dir)
}

#[tauri::command]
pub async fn search_workspace(
    root_path: String,
    query: String,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    tokio::task::spawn_blocking(move || {
        workspace::search::search_workspace(&root_path, &query, max_results, case_sensitive)
    })
    .await
    .map_err(|e| format!("工作区检索任务失败: {e}"))?
}
