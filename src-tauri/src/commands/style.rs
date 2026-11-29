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
pub fn list_installed_styles(app: tauri::AppHandle) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    style_store::list_installed_styles(&dir)
}

#[tauri::command]
pub fn save_installed_style(
    app: tauri::AppHandle,
    profile: StyleProfile,
) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    style_store::save_installed_style(&dir, &profile)
}

#[tauri::command]
pub fn delete_installed_style(app: tauri::AppHandle, style_id: String) -> Result<bool, String> {
    let dir = app_styles_dir(&app)?;
    style_store::delete_installed_style(&dir, &style_id)
}

#[tauri::command]
pub fn export_style_ods(profile: StyleProfile, target_path: String) -> Result<String, String> {
    style_store::export_style_ods(&profile, Path::new(&target_path))
}

#[tauri::command]
pub fn import_style_ods(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    style_store::import_style_ods(&dir, Path::new(&source_path))
}

#[tauri::command]
pub fn migrate_legacy_styles(
    app: tauri::AppHandle,
    legacy_profiles: Vec<StyleProfile>,
    workspace_root: Option<String>,
) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    let ws = workspace_root
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    style_store::migrate_legacy_styles(&dir, legacy_profiles, ws)
}
