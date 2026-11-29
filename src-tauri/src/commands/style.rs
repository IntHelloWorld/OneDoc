use crate::models::StyleProfile;
use crate::style_store;
use std::path::{Path, PathBuf};
use tauri::Manager;

fn app_styles_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("styles"))
}

#[tauri::command]
pub async fn list_installed_styles(app: tauri::AppHandle) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    tokio::task::spawn_blocking(move || style_store::list_installed_styles(&dir))
        .await
        .map_err(|e| format!("读取已安装样式列表任务失败: {e}"))?
}

#[tauri::command]
pub async fn save_installed_style(
    app: tauri::AppHandle,
    profile: StyleProfile,
) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    tokio::task::spawn_blocking(move || style_store::save_installed_style(&dir, &profile))
        .await
        .map_err(|e| format!("保存样式配置任务失败: {e}"))?
}

#[tauri::command]
pub async fn delete_installed_style(
    app: tauri::AppHandle,
    style_id: String,
) -> Result<bool, String> {
    let dir = app_styles_dir(&app)?;
    tokio::task::spawn_blocking(move || style_store::delete_installed_style(&dir, &style_id))
        .await
        .map_err(|e| format!("删除样式配置任务失败: {e}"))?
}

#[tauri::command]
pub async fn export_style_ods(
    profile: StyleProfile,
    target_path: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        style_store::export_style_ods(&profile, Path::new(&target_path))
    })
    .await
    .map_err(|e| format!("导出 .ods 样式包任务失败: {e}"))?
}

#[tauri::command]
pub async fn import_style_ods(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        style_store::import_style_ods(&dir, Path::new(&source_path))
    })
    .await
    .map_err(|e| format!("导入 .ods 样式包任务失败: {e}"))?
}

#[tauri::command]
pub async fn migrate_legacy_styles(
    app: tauri::AppHandle,
    legacy_profiles: Vec<StyleProfile>,
    workspace_root: Option<String>,
) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(Path::new);
        style_store::migrate_legacy_styles(&dir, legacy_profiles, ws)
    })
    .await
    .map_err(|e| format!("迁移历史样式任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;

    #[tokio::test]
    async fn test_async_export_style_ods_offloads_to_blocking_pool() {
        let tmp = TempTestDir::new("onedoc_cmd_style_async");
        let ods_path = tmp.path().join("gbt9704.ods");
        let out = export_style_ods(preset_gov_gbt9704(), ods_path.to_string_lossy().to_string())
            .await
            .expect("export_style_ods should succeed");
        assert!(Path::new(&out).is_file());
    }
}
