use super::package::{
    build_builtin_dotx_from_parts, save_dotx_template, validate_template_id, BuiltinShellSeed,
};
use crate::models::{OdStyleFile, StyleProfile};
use std::fs;
use std::path::Path;

const MAX_ODS_BYTES: u64 = 5 * 1024 * 1024;

fn parse_legacy_ods_profile(bytes: &[u8]) -> Option<StyleProfile> {
    if bytes.is_empty()
        || (bytes.len() as u64) > MAX_ODS_BYTES
        || bytes.starts_with(b"PK\x03\x04")
        || bytes.starts_with(b"PK\x05\x06")
        || bytes.starts_with(b"PK\x07\x08")
        || bytes.contains(&0u8)
    {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let parsed: OdStyleFile = serde_json::from_str(trimmed).ok()?;
    if parsed.format != "onedoc-style" || parsed.schema_version < 1 {
        return None;
    }
    validate_template_id(&parsed.profile.id).ok()?;
    Some(parsed.profile)
}

/// One-time non-destructive migration from `<app_data_dir>/styles/*.ods` (v1 JSON)
/// to `<app_data_dir>/templates/*.dotx` (`sourceKind = "ods_migrated"`).
/// Preserves existing `.ods` files for read compatibility and never overwrites existing `.dotx` files.
pub fn migrate_ods_dir_to_dotx<F>(
    styles_dir: &Path,
    templates_dir: &Path,
    mut build_seed: F,
) -> Result<Vec<String>, String>
where
    F: FnMut(&StyleProfile) -> Result<BuiltinShellSeed, String>,
{
    if !styles_dir.is_dir() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(styles_dir).map_err(|e| format!("读取 .ods 样式目录失败: {e}"))?;
    let mut migrated_ids = Vec::new();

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
            if meta.len() > MAX_ODS_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Some(profile) = parse_legacy_ods_profile(&bytes) else {
            continue;
        };

        let target = templates_dir.join(format!("{}.dotx", profile.id));
        if target.exists() {
            continue;
        }

        let seed = build_seed(&profile)?;
        let dotx_bytes = build_builtin_dotx_from_parts(seed, "ods_migrated", None)?;
        save_dotx_template(templates_dir, &profile.id, &dotx_bytes)?;
        migrated_ids.push(profile.id);
    }

    migrated_ids.sort();
    Ok(migrated_ids)
}
