use super::ods_codec::{parse_ods_file, serialize_ods_file};
use super::validation::{
    is_builtin_style_id, sanitize_legacy_style_id, validate_style_id, validate_style_profile,
};
use super::{INVALID_ODS_ERROR, MAX_ODS_FILE_BYTES, ODS_SCHEMA_VERSION};
use crate::common::fs_io::atomic_write;
use crate::models::StyleProfile;
use std::fs;
use std::path::Path;
use uuid::Uuid;

pub fn list_installed_styles(styles_dir: &Path) -> Result<Vec<StyleProfile>, String> {
    if !styles_dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(styles_dir).map_err(|e| format!("读取模板库目录失败: {e}"))?;
    let mut profiles = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_ods = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("ods"))
            .unwrap_or(false);
        if !is_ods {
            continue;
        }
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > MAX_ODS_FILE_BYTES {
                continue;
            }
        }
        if let Ok(bytes) = fs::read(&path) {
            if let Ok(ods) = parse_ods_file(&bytes) {
                profiles.push(ods.profile);
            }
        }
    }
    profiles.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(profiles)
}

pub fn save_installed_style(
    styles_dir: &Path,
    profile: &StyleProfile,
) -> Result<StyleProfile, String> {
    validate_style_id(&profile.id)?;
    let bytes = serialize_ods_file(profile)?;
    let target = styles_dir.join(format!("{}.ods", profile.id));
    atomic_write(&target, &bytes)?;

    let mut saved = profile.clone();
    saved.schema_version = Some(saved.schema_version.unwrap_or(ODS_SCHEMA_VERSION).max(1));
    Ok(saved)
}

pub fn delete_installed_style(styles_dir: &Path, style_id: &str) -> Result<bool, String> {
    validate_style_id(style_id)?;
    let target = styles_dir.join(format!("{}.ods", style_id));
    if !target.exists() {
        return Ok(false);
    }
    fs::remove_file(&target).map_err(|e| format!("删除样式模板文件失败: {e}"))?;
    Ok(true)
}

pub fn export_style_ods(profile: &StyleProfile, target_path: &Path) -> Result<String, String> {
    let bytes = serialize_ods_file(profile)?;
    atomic_write(target_path, &bytes)?;
    Ok(target_path.to_string_lossy().to_string())
}

pub fn import_style_ods(styles_dir: &Path, source_path: &Path) -> Result<StyleProfile, String> {
    let meta = fs::metadata(source_path).map_err(|e| format!("无法读取模板文件: {e}"))?;
    if !meta.is_file() {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    if meta.len() > MAX_ODS_FILE_BYTES {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    let bytes = fs::read(source_path).map_err(|e| format!("读取模板文件失败: {e}"))?;
    let mut profile = parse_ods_file(&bytes)?.profile;

    // Protect built-in preset IDs from being shadowed on import
    if is_builtin_style_id(&profile.id) {
        let suffix = &Uuid::new_v4().to_string()[..6];
        profile.id = format!("custom-{}-{}", profile.id, suffix);
        profile.category = "custom".to_string();
        if !profile.name.ends_with("(导入)") {
            profile.name = format!("{} (导入)", profile.name);
        }
    }

    save_installed_style(styles_dir, &profile)
}

pub fn migrate_legacy_styles(
    styles_dir: &Path,
    legacy_profiles: Vec<StyleProfile>,
    workspace_root: Option<&Path>,
) -> Result<Vec<StyleProfile>, String> {
    let mut candidates = legacy_profiles;

    if let Some(root) = workspace_root {
        let legacy_dir = root.join(".onedoc").join("styles");
        if legacy_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&legacy_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let is_json = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.eq_ignore_ascii_case("json"))
                        .unwrap_or(false);
                    if !is_json || !path.is_file() {
                        continue;
                    }
                    if let Ok(raw) = fs::read_to_string(&path) {
                        if let Ok(profile) = serde_json::from_str::<StyleProfile>(&raw) {
                            candidates.push(profile);
                        }
                    }
                }
            }
        }
    }

    let mut migrated = Vec::new();
    for mut profile in candidates {
        if validate_style_id(&profile.id).is_err() {
            let Some(clean_id) = sanitize_legacy_style_id(&profile.id) else {
                continue;
            };
            profile.id = clean_id;
        }
        if validate_style_profile(&profile).is_err() {
            continue;
        }
        let target = styles_dir.join(format!("{}.ods", profile.id));
        if target.exists() {
            // Do not overwrite already-installed styles
            continue;
        }
        if let Ok(saved) = save_installed_style(styles_dir, &profile) {
            migrated.push(saved);
        }
    }

    Ok(migrated)
}
