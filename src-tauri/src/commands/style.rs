use crate::docx_compiler;
use crate::docx_inspector;
use crate::models::{DotxTemplateEntry, StyleProfile};
use crate::od_format::{self, OdTemplateDotxWrite};
use crate::style_store;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

fn app_styles_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("styles"))
}

pub(crate) fn app_templates_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("templates"))
}

pub(crate) enum OwnedOdDotxWrite {
    InheritExisting,
    Clear,
    Embed(Vec<u8>),
}

impl OwnedOdDotxWrite {
    pub(crate) fn as_borrow(&self) -> OdTemplateDotxWrite<'_> {
        match self {
            OwnedOdDotxWrite::InheritExisting => OdTemplateDotxWrite::InheritExisting,
            OwnedOdDotxWrite::Clear => OdTemplateDotxWrite::Clear,
            OwnedOdDotxWrite::Embed(b) => OdTemplateDotxWrite::Embed(b.as_slice()),
        }
    }
}

pub(crate) fn resolve_native_shell_for_export(
    templates_dir: Option<&Path>,
    style_id: &str,
    native_template_id: Option<&str>,
    od_path: Option<&Path>,
) -> Result<Option<Vec<u8>>, String> {
    template_pkg::resolve_native_shell_bytes(templates_dir, style_id, native_template_id, || {
        od_path
            .filter(|p| p.is_file())
            .and_then(|p| od_format::load_od_template_dotx(p).ok().flatten())
    })
}

pub(crate) fn resolve_od_dotx_write_mode(
    templates_dir: Option<&Path>,
    snapshot_id: &str,
    native_template_id: Option<&str>,
) -> OwnedOdDotxWrite {
    if let Some(raw) = native_template_id {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return OwnedOdDotxWrite::Clear;
        }
        if let Some(dir) = templates_dir {
            if let Ok(Some(bytes)) = template_pkg::load_dotx_bytes(dir, trimmed) {
                return OwnedOdDotxWrite::Embed(bytes);
            }
        }
        return OwnedOdDotxWrite::InheritExisting;
    }

    if let Some(dir) = templates_dir {
        if let Ok(Some(bytes)) = template_pkg::load_dotx_bytes(dir, snapshot_id) {
            if let Ok(entry) = template_pkg::read_dotx_entry_from_bytes(&bytes) {
                if entry.source_kind == "external_dotx" {
                    return OwnedOdDotxWrite::Embed(bytes);
                }
            }
        }
    }
    OwnedOdDotxWrite::InheritExisting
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

fn list_dotx_templates_inner(
    styles_dir: &Path,
    templates_dir: &Path,
) -> Result<Vec<DotxTemplateEntry>, String> {
    let _ = template_pkg::migrate_ods_dir_to_dotx(styles_dir, templates_dir, |profile| {
        docx_compiler::build_builtin_shell_seed(profile)
    });

    if !templates_dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut files: Vec<PathBuf> = fs::read_dir(templates_dir)
        .map_err(|e| format!("读取母版模板目录失败: {e}"))?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|x| x.to_str())
                    .map(|x| x.eq_ignore_ascii_case("dotx"))
                    .unwrap_or(false)
        })
        .collect();
    files.sort();

    let fallback = preset_gov_gbt9704();
    let mut entries = Vec::new();
    for path in files {
        let Ok(meta_fs) = fs::metadata(&path) else {
            continue;
        };
        if meta_fs.len() > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
            continue;
        }
        let Ok(raw_bytes) = fs::read(&path) else {
            continue;
        };
        let hint = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("template");
        match docx_inspector::import_or_refresh_dotx_package(
            &raw_bytes,
            &fallback,
            hint,
            Some(templates_dir),
            Some(&path),
            None,
        ) {
            Ok((clean_bytes, entry)) => {
                if entry.shell_refreshed == Some(true) {
                    let _ =
                        template_pkg::save_dotx_template(templates_dir, &entry.id, &clean_bytes);
                }
                entries.push(entry);
            }
            Err(_) => continue,
        }
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    Ok(entries)
}

#[tauri::command]
pub async fn list_dotx_templates(app: tauri::AppHandle) -> Result<Vec<DotxTemplateEntry>, String> {
    let styles_dir = app_styles_dir(&app)?;
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || list_dotx_templates_inner(&styles_dir, &templates_dir))
        .await
        .map_err(|e| format!("读取 .dotx 母版列表任务失败: {e}"))?
}

#[tauri::command]
pub async fn import_dotx_template(
    app: tauri::AppHandle,
    source_path: String,
    name_override: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&source_path);
        let meta = fs::metadata(src).map_err(|e| format!("读取 .dotx 模板文件失败: {e}"))?;
        if !meta.is_file() {
            return Err("指定的 .dotx 路径不是普通文件".to_string());
        }
        if meta.len() > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
            return Err("安全拦截：导入 .dotx 模板文件超过 8 MiB 上限".to_string());
        }
        let raw = fs::read(src).map_err(|e| format!("读取 .dotx 文件失败: {e}"))?;
        let name_hint = src
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("导入母版");
        let (clean_bytes, entry) = docx_inspector::import_or_refresh_dotx_package(
            &raw,
            &preset_gov_gbt9704(),
            name_hint,
            Some(&templates_dir),
            Some(src),
            name_override.as_deref(),
        )?;
        template_pkg::save_dotx_template(&templates_dir, &entry.id, &clean_bytes)?;
        Ok(entry)
    })
    .await
    .map_err(|e| format!("导入 .dotx 母版任务失败: {e}"))?
}

#[tauri::command]
pub async fn delete_dotx_template(
    app: tauri::AppHandle,
    template_id: String,
) -> Result<bool, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        template_pkg::delete_dotx_template(&templates_dir, &template_id)
    })
    .await
    .map_err(|e| format!("删除 .dotx 母版任务失败: {e}"))?
}

#[tauri::command]
pub async fn install_embedded_dotx_from_od(
    app: tauri::AppHandle,
    od_path: String,
    overwrite: Option<bool>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let od = Path::new(&od_path);
        let raw_dotx = od_format::load_od_template_dotx(od)?
            .ok_or_else(|| "当前 .od 文档未内嵌原生态 .dotx 母版".to_string())?;
        let hint = od
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("内嵌母版");
        let (clean_bytes, entry) = docx_inspector::import_or_refresh_dotx_package(
            &raw_dotx,
            &preset_gov_gbt9704(),
            hint,
            Some(&templates_dir),
            None,
            None,
        )?;
        let existing = template_pkg::load_dotx_bytes(&templates_dir, &entry.id)?;
        if existing.is_none() || overwrite.unwrap_or(true) {
            template_pkg::save_dotx_template(&templates_dir, &entry.id, &clean_bytes)?;
        }
        Ok(entry)
    })
    .await
    .map_err(|e| format!("安装 .od 内嵌母版任务失败: {e}"))?
}

#[tauri::command]
pub async fn update_dotx_heading_numbering_mode(
    app: tauri::AppHandle,
    template_id: String,
    mode: String,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let trimmed = mode.trim();
        if trimmed != "native" && trimmed != "suppress" && trimmed != "none" {
            return Err("非法标题编号模式，仅支持 native / suppress / none".to_string());
        }
        let raw_bytes = template_pkg::load_dotx_bytes(&templates_dir, &template_id)?
            .ok_or_else(|| format!("未找到母版模板: {template_id}"))?;
        let shell = template_pkg::sanitize_dotx_bytes(&raw_bytes)?;
        let mut meta = shell
            .existing_meta
            .clone()
            .ok_or_else(|| "母版缺少内部元数据，请重新导入后再设置".to_string())?;
        if let Some(ref mut dn) = meta.double_numbering {
            dn.recommended_choice = trimmed.to_string();
        }
        let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
        template_pkg::save_dotx_template(&templates_dir, &template_id, &clean_bytes)?;
        template_pkg::read_dotx_entry_from_bytes(&clean_bytes)
    })
    .await
    .map_err(|e| format!("更新母版标题编号策略失败: {e}"))?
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

    #[test]
    fn test_e02_t06_list_dotx_templates_migrates_ods_and_resolves_shell() {
        let tmp = TempTestDir::new("onedoc_cmd_dotx_migrate");
        let styles_dir = tmp.path().join("styles");
        let templates_dir = tmp.path().join("templates");
        let mut custom = preset_gov_gbt9704();
        custom.id = "custom-ods-1".to_string();
        custom.name = "旧版定制公文".to_string();
        custom.category = "custom".to_string();
        style_store::save_installed_style(&styles_dir, &custom).unwrap();
        let ods_file = styles_dir.join("custom-ods-1.ods");
        assert!(ods_file.is_file());

        let listed = list_dotx_templates_inner(&styles_dir, &templates_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "custom-ods-1");
        assert_eq!(listed[0].source_kind, "ods_migrated");
        assert!(templates_dir.join("custom-ods-1.dotx").is_file());
        // Non-destructive: original .ods file MUST still exist on disk
        assert!(ods_file.is_file());

        // Resolve via explicit native_template_id works even for ods_migrated; auto mode stays Classic
        let resolved_explicit = resolve_native_shell_for_export(
            Some(&templates_dir),
            "custom-ods-1",
            Some("custom-ods-1"),
            None,
        )
        .unwrap();
        assert!(resolved_explicit.is_some());
        let resolved_optout =
            resolve_native_shell_for_export(Some(&templates_dir), "custom-ods-1", Some(""), None)
                .unwrap();
        assert!(resolved_optout.is_none());
    }
}
