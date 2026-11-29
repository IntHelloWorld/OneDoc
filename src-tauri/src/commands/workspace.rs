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
pub async fn read_workspace_file(path: String) -> Result<WorkspaceFileContent, String> {
    tokio::task::spawn_blocking(move || workspace::read_workspace_file(&path))
        .await
        .map_err(|e| format!("读取工作区文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || workspace::read_text_file(&path))
        .await
        .map_err(|e| format!("读取文本文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn write_text_file(
    path: String,
    content: String,
    create_new: Option<bool>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        workspace::write_text_file_with_options(&path, &content, create_new.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("写入文本文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_file_base64(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || workspace::read_file_base64(&path))
        .await
        .map_err(|e| format!("读取文件 Base64 任务失败: {e}"))?
}

#[tauri::command]
pub async fn delete_workspace_file(
    workspace_root: String,
    file_path: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        workspace::delete_workspace_file(&workspace_root, &file_path)
    })
    .await
    .map_err(|e| format!("删除工作区文件任务失败: {e}"))?
}

#[tauri::command]
pub async fn create_sample_workspace(target_dir: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || workspace::create_sample_workspace(&target_dir))
        .await
        .map_err(|e| format!("创建示例工作区任务失败: {e}"))?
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;

    #[tokio::test]
    async fn test_async_workspace_io_commands_roundtrip_and_errors() {
        let tmp = TempTestDir::new("onedoc_cmd_workspace_async");
        let root = tmp.path().to_string_lossy().to_string();
        let file = tmp.path().join("note.md");
        let file_str = file.to_string_lossy().to_string();

        write_text_file(file_str.clone(), "第一行内容".to_string(), Some(true))
            .await
            .expect("create_new write should succeed");
        let conflict = write_text_file(file_str.clone(), "覆盖".to_string(), Some(true)).await;
        assert!(conflict.is_err(), "create_new on existing file must error");

        let txt = read_text_file(file_str.clone()).await.unwrap();
        assert_eq!(txt, "第一行内容");

        let ws_file = read_workspace_file(file_str.clone()).await.unwrap();
        assert_eq!(ws_file.content, "第一行内容");

        let b64 = read_file_base64(file_str.clone()).await.unwrap();
        assert!(!b64.is_empty());

        delete_workspace_file(root.clone(), file_str.clone())
            .await
            .expect("delete inside workspace should succeed");
        assert!(!file.exists());

        let sample_dir = tmp.path().join("sample").to_string_lossy().to_string();
        let created = create_sample_workspace(sample_dir).await.unwrap();
        assert!(std::path::Path::new(&created).is_dir());
    }
}
