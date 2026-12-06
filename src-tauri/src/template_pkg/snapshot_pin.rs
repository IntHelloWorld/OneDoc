use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::common::fs_io::atomic_write;

use super::package::{load_dotx_bytes, read_dotx_entry_from_bytes, validate_template_id};
use super::MAX_DOTX_ARCHIVE_BYTES;

pub const PINNED_DIR_NAME: &str = "_pinned";
pub const MAX_PINNED_SNAPSHOTS: usize = 32;
pub const PINNED_HASH_MISMATCH_ERR: &str = "已钉死的母版快照版本已变更，请先确认升级模板后再操作";

fn normalize_shell_hash(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 16 || trimmed.len() > 128 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("无效的母版快照哈希值".to_string());
    }
    Ok(trimmed.to_ascii_lowercase())
}

fn pinned_snapshot_path(templates_dir: &Path, template_id: &str, normalized_hash: &str) -> PathBuf {
    let hash16 = &normalized_hash[..16];
    templates_dir
        .join(PINNED_DIR_NAME)
        .join(format!("{template_id}__{hash16}.dotx"))
}

fn prune_pinned_snapshots(pinned_dir: &Path, preserve_path: &Path) {
    let Ok(entries) = fs::read_dir(pinned_dir) else {
        return;
    };
    let mut files: Vec<(u128, String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path == preserve_path || !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.to_ascii_lowercase().ends_with(".dotx") {
            continue;
        }
        let mtime_ms = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis());
        files.push((mtime_ms, name.to_string(), path));
    }
    let max_other = MAX_PINNED_SNAPSHOTS.saturating_sub(1);
    if files.len() <= max_other {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, _, stale_path) in files.into_iter().skip(max_other) {
        let _ = fs::remove_file(stale_path);
    }
}

/// Persists a verified `.dotx` snapshot into `templates_dir/_pinned/<id>__<hash16>.dotx`
/// and prunes older snapshots so `_pinned/` never holds more than 32 entries.
pub fn pin_dotx_snapshot(
    templates_dir: &Path,
    template_id: &str,
    shell_hash: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let valid_id = validate_template_id(template_id)?;
    let norm_hash = normalize_shell_hash(shell_hash)?;
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err("模板快照体积超过 8 MiB 安全上限".to_string());
    }
    let decoded = read_dotx_entry_from_bytes(bytes)?;
    if decoded.id != valid_id || !decoded.shell_hash.eq_ignore_ascii_case(&norm_hash) {
        return Err("待钉死的母版快照校验失败：模板 ID 或哈希不匹配".to_string());
    }

    let pinned_dir = templates_dir.join(PINNED_DIR_NAME);
    fs::create_dir_all(&pinned_dir).map_err(|e| format!("创建模板快照缓存目录失败: {e}"))?;
    let target = pinned_snapshot_path(templates_dir, valid_id, &norm_hash);
    atomic_write(&target, bytes)?;
    prune_pinned_snapshots(&pinned_dir, &target);
    Ok(target)
}

/// Loads a previously pinned `.dotx` snapshot matching `(template_id, expected_shell_hash)`
/// and verifies the decoded snapshot's ID and live `shell_hash`.
pub fn load_pinned_dotx_snapshot(
    templates_dir: &Path,
    template_id: &str,
    expected_shell_hash: &str,
) -> Result<Option<Vec<u8>>, String> {
    let valid_id = validate_template_id(template_id)?;
    let norm_hash = normalize_shell_hash(expected_shell_hash)?;
    let target = pinned_snapshot_path(templates_dir, valid_id, &norm_hash);
    if !target.exists() {
        return Ok(None);
    }
    let meta = fs::metadata(&target).map_err(|e| format!("读取钉死母版快照元数据失败: {e}"))?;
    if meta.len() > MAX_DOTX_ARCHIVE_BYTES {
        return Err("已钉死的母版快照体积超过 8 MiB 上限".to_string());
    }
    let bytes = fs::read(&target).map_err(|e| format!("读取钉死母版快照失败: {e}"))?;
    let entry = read_dotx_entry_from_bytes(&bytes)?;
    if entry.id != valid_id || !entry.shell_hash.eq_ignore_ascii_case(&norm_hash) {
        return Err("已缓存的母版快照哈希校验失败，请重新确认或导入模板".to_string());
    }
    Ok(Some(bytes))
}

/// Resolves active `.dotx` NativeShell archive bytes using strict version pinning priority:
/// 1. Embedded `.od` snapshot first (matching `target_id` and `expected_shell_hash` if specified)
/// 2. Pinned verified cache (`templates_dir/_pinned/<id>__<hash16>.dotx`) when `expected_shell_hash` is set
/// 3. Global library (`templates_dir/<id>.dotx`), failing fast on `expected_shell_hash` mismatch.
pub fn resolve_native_shell_bytes_pinned<F>(
    templates_dir: Option<&Path>,
    style_id: &str,
    native_template_id: Option<&str>,
    expected_shell_hash: Option<&str>,
    load_od_dotx: F,
) -> Result<Option<Vec<u8>>, String>
where
    F: FnOnce() -> Result<Option<Vec<u8>>, String>,
{
    if let Some(raw) = native_template_id {
        if raw.trim().is_empty() {
            return Ok(None);
        }
    }

    let explicit_native_id = native_template_id.map(str::trim).filter(|s| !s.is_empty());
    let target_id = explicit_native_id.unwrap_or_else(|| style_id.trim());
    if target_id.is_empty() {
        return Ok(None);
    }

    let expected_hash = expected_shell_hash
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let mut saw_od_hash_mismatch = false;
    if let Some(od_bytes) = load_od_dotx()? {
        if let Ok(entry) = read_dotx_entry_from_bytes(&od_bytes) {
            if entry.id == target_id {
                match expected_hash.as_deref() {
                    None => return Ok(Some(od_bytes)),
                    Some(exp) if entry.shell_hash.eq_ignore_ascii_case(exp) => {
                        return Ok(Some(od_bytes));
                    }
                    Some(_) => {
                        saw_od_hash_mismatch = true;
                    }
                }
            }
        }
    }

    if let (Some(dir), Some(exp)) = (templates_dir, expected_hash.as_deref()) {
        if let Some(pinned_bytes) = load_pinned_dotx_snapshot(dir, target_id, exp)? {
            return Ok(Some(pinned_bytes));
        }
    }

    if let Some(dir) = templates_dir {
        if let Some(lib_bytes) = load_dotx_bytes(dir, target_id)? {
            let lib_entry = read_dotx_entry_from_bytes(&lib_bytes)?;
            if let Some(exp) = expected_hash.as_deref() {
                if lib_entry.shell_hash.eq_ignore_ascii_case(exp) {
                    return Ok(Some(lib_bytes));
                }
                return Err(PINNED_HASH_MISMATCH_ERR.to_string());
            }
            if explicit_native_id.is_some()
                || lib_entry.source_kind == "external_dotx"
                || lib_entry.source_kind == "onedoc_saved"
            {
                return Ok(Some(lib_bytes));
            }
            return Ok(None);
        }
    }

    if expected_hash.is_some() {
        if saw_od_hash_mismatch {
            return Err(PINNED_HASH_MISMATCH_ERR.to_string());
        }
        return Err(
            "未找到与当前文档钉死版本匹配的母版快照，请先确认升级或重新导入模板".to_string(),
        );
    }

    Ok(None)
}
