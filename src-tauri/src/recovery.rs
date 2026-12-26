use crate::common::crypto::{current_iso_utc, sha256_hex};
use crate::common::fs_io::atomic_write;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) mod multi_body;

pub const MAX_RECOVERY_XML_BYTES: usize = 20 * 1024 * 1024; // 20 MiB
const MAX_RECOVERY_FILE_BYTES: u64 = 24 * 1024 * 1024; // 24 MiB JSON envelope cap

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDraft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub doc_id: String,
    pub xml: String,
    #[serde(default)]
    pub saved_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_revision: Option<u64>,
}

fn trim_non_empty(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

/// Detect Windows-style paths (drive letters, UNC/verbatim prefixes, or Windows host excluding POSIX `/...`),
/// aligned with `src/lib/pathUtils.ts` `isWindowsStylePath`.
fn is_windows_style_path(p: &str) -> bool {
    if p.starts_with('/') && !p.starts_with("//") {
        return false;
    }
    let bytes = p.as_bytes();
    let has_drive = bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || matches!(bytes[2], b'\\' | b'/'));
    has_drive || p.starts_with(r"\\") || p.starts_with("//") || cfg!(target_os = "windows")
}

/// Normalize a file path exclusively for deterministic SHA-256 recovery-key derivation,
/// aligned with `src/lib/pathUtils.ts` `normalizeFsPath`.
fn normalize_recovery_path_key(raw: &str) -> String {
    let p = raw.trim();
    if is_windows_style_path(p) {
        let mut clean = p.replace('\\', "/");
        if clean
            .get(..8)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("//?/unc/"))
        {
            clean = format!("//{}", &clean[8..]);
        } else if let Some(rest) = clean.strip_prefix("//?/") {
            clean = rest.to_string();
        }
        let is_drive_root =
            clean.len() == 3 && clean.as_bytes()[0].is_ascii_alphabetic() && &clean[1..] == ":/";
        if clean.len() > 1 && !is_drive_root && clean != "//" {
            let trimmed = clean.trim_end_matches('/');
            if !trimmed.is_empty() {
                clean = trimmed.to_string();
            }
        }
        clean.to_lowercase()
    } else if p.len() > 1 {
        let stripped = p.trim_end_matches('/');
        if stripped.is_empty() {
            "/".to_string()
        } else {
            stripped.to_string()
        }
    } else {
        p.to_string()
    }
}

fn draft_file_for_key(recovery_dir: &Path, kind: &str, raw_key: &str) -> PathBuf {
    let key_material = if kind == "path" {
        normalize_recovery_path_key(raw_key)
    } else {
        raw_key.to_string()
    };
    let digest = sha256_hex(key_material.as_bytes());
    recovery_dir.join(format!("{kind}_{}.json", &digest[..32]))
}

fn candidate_draft_paths(
    recovery_dir: &Path,
    file_path: Option<&str>,
    doc_id: Option<&str>,
) -> Vec<PathBuf> {
    let mut out = Vec::with_capacity(2);
    if let Some(p) = trim_non_empty(file_path) {
        out.push(draft_file_for_key(recovery_dir, "path", &p));
    }
    if let Some(id) = trim_non_empty(doc_id) {
        out.push(draft_file_for_key(recovery_dir, "doc", &id));
    }
    out
}

/// Atomically persist an `.od` crash-recovery draft under `recovery_dir`.
/// Filenames are derived exclusively via SHA-256 hex digests, eliminating path-traversal
/// and Windows reserved-name hazards while keeping draft storage isolated under `<app_data_dir>/recovery/`.
pub fn save_recovery_draft_in_dir(
    recovery_dir: &Path,
    draft: &RecoveryDraft,
) -> Result<RecoveryDraft, String> {
    let doc_id = draft.doc_id.trim();
    if doc_id.is_empty() {
        return Err("保存恢复草稿失败：docId 不能为空".to_string());
    }
    if draft.xml.trim().is_empty() {
        return Err("保存恢复草稿失败：xml 内容不能为空".to_string());
    }
    if draft.xml.len() > MAX_RECOVERY_XML_BYTES {
        return Err("保存恢复草稿失败：xml 内容超过 20MB 上限".to_string());
    }

    if draft
        .disk_revision
        .as_ref()
        .is_some_and(|hash| hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("恢复草稿的磁盘版本无效".into());
    }
    let norm_path = trim_non_empty(draft.path.as_deref());
    let saved_at = trim_non_empty(Some(&draft.saved_at)).unwrap_or_else(current_iso_utc);
    let base_updated_at = trim_non_empty(draft.base_updated_at.as_deref());

    let normalized = RecoveryDraft {
        disk_revision: draft.disk_revision.clone(),
        path: norm_path.clone(),
        doc_id: doc_id.to_string(),
        xml: draft.xml.clone(),
        saved_at,
        base_updated_at,
        edit_revision: draft.edit_revision,
    };

    let target = match norm_path.as_deref() {
        Some(p) => draft_file_for_key(recovery_dir, "path", p),
        None => draft_file_for_key(recovery_dir, "doc", doc_id),
    };

    let mut json = serde_json::to_string_pretty(&normalized)
        .map_err(|e| format!("序列化恢复草稿失败: {e}"))?;
    json.push('\n');
    atomic_write(&target, json.as_bytes())?;

    Ok(normalized)
}

/// Load a crash-recovery draft matching `file_path` (preferred) or `doc_id` fallback.
/// Rejects oversized or corrupted draft JSON explicitly instead of silently swallowing errors.
pub fn load_recovery_draft_in_dir(
    recovery_dir: &Path,
    file_path: Option<&str>,
    doc_id: Option<&str>,
) -> Result<Option<RecoveryDraft>, String> {
    let candidates = candidate_draft_paths(recovery_dir, file_path, doc_id);
    if candidates.is_empty() {
        return Err("加载恢复草稿失败：必须提供 filePath 或 docId".to_string());
    }

    for candidate in candidates {
        if !candidate.exists() {
            continue;
        }
        let meta = fs::metadata(&candidate).map_err(|e| format!("读取恢复草稿元信息失败: {e}"))?;
        if !meta.is_file() {
            return Err("恢复草稿路径不是有效文件".to_string());
        }
        if meta.len() > MAX_RECOVERY_FILE_BYTES {
            return Err("安全拦截：恢复草稿文件超过 24MB 上限".to_string());
        }
        let bytes = fs::read(&candidate).map_err(|e| format!("读取恢复草稿文件失败: {e}"))?;
        let draft: RecoveryDraft =
            serde_json::from_slice(&bytes).map_err(|e| format!("恢复草稿 JSON 格式损坏: {e}"))?;
        if draft.doc_id.trim().is_empty() || draft.xml.trim().is_empty() {
            return Err("恢复草稿缺少必需的 docId 或 xml 字段".to_string());
        }
        return Ok(Some(draft));
    }

    Ok(None)
}

/// Remove crash-recovery drafts matching `file_path` and/or `doc_id`.
/// Returns `Ok(true)` if at least one draft file was removed, `Ok(false)` if none existed.
pub fn clear_recovery_draft_in_dir(
    recovery_dir: &Path,
    file_path: Option<&str>,
    doc_id: Option<&str>,
) -> Result<bool, String> {
    let candidates = candidate_draft_paths(recovery_dir, file_path, doc_id);
    if candidates.is_empty() {
        return Err("清理恢复草稿失败：必须提供 filePath 或 docId".to_string());
    }

    let mut removed = false;
    for candidate in candidates {
        match fs::remove_file(&candidate) {
            Ok(()) => removed = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("删除恢复草稿文件失败: {e}")),
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;

    fn sample_draft(path: Option<&str>, doc_id: &str, xml: &str) -> RecoveryDraft {
        RecoveryDraft {
            path: path.map(ToOwned::to_owned),
            doc_id: doc_id.to_string(),
            xml: xml.to_string(),
            saved_at: "2026-11-29T16:00:00Z".to_string(),
            base_updated_at: Some("2026-11-29T15:55:00Z".to_string()),
            disk_revision: Some("a".repeat(64)),
            edit_revision: Some(7),
        }
    }

    #[test]
    fn test_od4_save_load_overwrite_and_clear_by_path_and_doc_id() {
        let dir = TempTestDir::new("onedoc_recovery_crud");
        let rec_dir = dir.path().join("recovery");

        // 1. Save unsaved draft (docId only)
        let d_unsaved = RecoveryDraft {
            path: None,
            doc_id: "doc-unsaved-1".to_string(),
            xml: "<od-doc version=\"1\"><p>v1</p></od-doc>".to_string(),
            saved_at: String::new(), // auto-populated UTC
            base_updated_at: None,
            disk_revision: None,
            edit_revision: None,
        };
        let saved_unsaved = save_recovery_draft_in_dir(&rec_dir, &d_unsaved).unwrap();
        assert!(!saved_unsaved.saved_at.is_empty());
        assert!(saved_unsaved.saved_at.ends_with('Z'));

        let loaded = load_recovery_draft_in_dir(&rec_dir, None, Some("doc-unsaved-1"))
            .unwrap()
            .expect("expected unsaved draft");
        assert_eq!(loaded, saved_unsaved);

        // 2. Save path-bound draft; path takes precedence over docId fallback on load
        let d_path_1 = sample_draft(
            Some(r"C:\workspace\report.od"),
            "doc-unsaved-1",
            "<od-doc version=\"1\"><p>path-v1</p></od-doc>",
        );
        save_recovery_draft_in_dir(&rec_dir, &d_path_1).unwrap();

        let d_path_2 = sample_draft(
            Some(r"C:\workspace\report.od"),
            "doc-unsaved-1",
            "<od-doc version=\"1\"><p>path-v2</p></od-doc>",
        );
        let saved_path_2 = save_recovery_draft_in_dir(&rec_dir, &d_path_2).unwrap();

        let loaded_path = load_recovery_draft_in_dir(
            &rec_dir,
            Some(r"C:\workspace\report.od"),
            Some("doc-unsaved-1"),
        )
        .unwrap()
        .expect("expected path draft");
        assert_eq!(loaded_path, saved_path_2);

        // Ensure atomic_write left zero .tmp files
        let entries: Vec<String> = fs::read_dir(&rec_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(entries.iter().all(|name| !name.ends_with(".tmp")));
        assert_eq!(entries.len(), 2);

        // 3. Clear removes BOTH path and docId drafts in one call
        let removed = clear_recovery_draft_in_dir(
            &rec_dir,
            Some(r"C:\workspace\report.od"),
            Some("doc-unsaved-1"),
        )
        .unwrap();
        assert!(removed);
        assert!(load_recovery_draft_in_dir(
            &rec_dir,
            Some(r"C:\workspace\report.od"),
            Some("doc-unsaved-1")
        )
        .unwrap()
        .is_none());

        // Second clear is idempotent and returns false
        let removed_again = clear_recovery_draft_in_dir(
            &rec_dir,
            Some(r"C:\workspace\report.od"),
            Some("doc-unsaved-1"),
        )
        .unwrap();
        assert!(!removed_again);
    }

    #[test]
    fn test_od4_traversal_reserved_names_validation_and_corrupt_json_fail_fast() {
        let dir = TempTestDir::new("onedoc_recovery_sec");
        let rec_dir = dir.path().join("recovery");

        // Path traversal & Windows reserved names are hashed strictly inside recovery_dir
        let nasty = sample_draft(
            Some(r"..\..\Windows\System32\CON"),
            "../CON",
            "<od-doc version=\"1\"><p>safe</p></od-doc>",
        );
        save_recovery_draft_in_dir(&rec_dir, &nasty).unwrap();
        let files: Vec<PathBuf> = fs::read_dir(&rec_dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(files.len(), 1);
        assert!(files[0].starts_with(&rec_dir));
        assert!(files[0]
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("path_"));

        // Validation errors (fail fast, no silent fallback)
        assert!(
            save_recovery_draft_in_dir(&rec_dir, &sample_draft(None, "   ", "<od-doc/>")).is_err()
        );
        assert!(save_recovery_draft_in_dir(&rec_dir, &sample_draft(None, "d1", "   ")).is_err());
        let huge_xml = "x".repeat(MAX_RECOVERY_XML_BYTES + 1);
        assert!(
            save_recovery_draft_in_dir(&rec_dir, &sample_draft(None, "d1", &huge_xml)).is_err()
        );
        assert!(load_recovery_draft_in_dir(&rec_dir, None, None).is_err());
        assert!(clear_recovery_draft_in_dir(&rec_dir, Some("  "), None).is_err());

        // Corrupt JSON file must return explicit error
        let corrupt_target = draft_file_for_key(&rec_dir, "doc", "corrupt-doc");
        fs::write(&corrupt_target, b"{not-valid-json").unwrap();
        let err = load_recovery_draft_in_dir(&rec_dir, None, Some("corrupt-doc")).unwrap_err();
        assert!(err.contains("JSON"));
    }

    #[test]
    fn test_od4_recovery_draft_json_omits_none_fields() {
        let minimal = RecoveryDraft {
            path: None,
            doc_id: "doc-min".to_string(),
            xml: "<od-doc version=\"1\"/>".to_string(),
            saved_at: "2026-11-29T16:00:00Z".to_string(),
            base_updated_at: None,
            disk_revision: None,
            edit_revision: None,
        };
        let raw = serde_json::to_string(&minimal).unwrap();
        assert!(!raw.contains("null"));
        assert!(!raw.contains("path"));
        assert!(!raw.contains("baseUpdatedAt"));
        assert!(!raw.contains("editRevision"));
    }

    #[test]
    fn test_od4_windows_path_variants_share_same_hash_key_across_save_load_clear() {
        let dir = TempTestDir::new("onedoc_recovery_win_norm");
        let rec_dir = dir.path().join("recovery");

        // Save under Windows verbatim path
        let draft = sample_draft(
            Some(r"\\?\C:\Workspace\Report.od"),
            "doc-win-norm",
            "<od-doc version=\"1\"><p>win-norm</p></od-doc>",
        );
        save_recovery_draft_in_dir(&rec_dir, &draft).unwrap();

        // Load under lowercase forward-slash path -> MUST hit the exact same file
        let loaded = load_recovery_draft_in_dir(&rec_dir, Some("c:/workspace/report.od"), None)
            .unwrap()
            .expect("expected draft via normalized lowercase slash path");
        assert_eq!(loaded.xml, draft.xml);

        // Overwrite under uppercase backslash path -> MUST overwrite same file (still 1 file on disk)
        let draft_v2 = sample_draft(
            Some(r"C:\WORKSPACE\REPORT.OD"),
            "doc-win-norm",
            "<od-doc version=\"1\"><p>win-norm-v2</p></od-doc>",
        );
        save_recovery_draft_in_dir(&rec_dir, &draft_v2).unwrap();
        let file_count = fs::read_dir(&rec_dir).unwrap().count();
        assert_eq!(
            file_count, 1,
            "all Windows path variants must map to 1 file"
        );

        // Clear under mixed-case backslash path -> MUST remove the single draft cleanly
        let removed =
            clear_recovery_draft_in_dir(&rec_dir, Some(r"C:\WORKSPACE\report.od"), None).unwrap();
        assert!(removed);
        assert!(
            load_recovery_draft_in_dir(&rec_dir, Some(r"\\?\C:\Workspace\Report.od"), None)
                .unwrap()
                .is_none()
        );

        // UNC verbatim equivalence & POSIX case-sensitivity check
        assert_eq!(
            normalize_recovery_path_key(r"\\?\UNC\Server\Share\Doc.od"),
            normalize_recovery_path_key("//server/share/doc.od")
        );
        assert_ne!(
            normalize_recovery_path_key("/tmp/Report.od"),
            normalize_recovery_path_key("/tmp/report.od")
        );
    }
}
