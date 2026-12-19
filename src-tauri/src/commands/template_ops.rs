use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::Manager;
use uuid::Uuid;

use crate::common::fs_io::atomic_write;
use crate::docx_compiler;
use crate::docx_inspector;
use crate::models::{
    DotxMetadata, DotxTemplateEntry, SaveAsTemplateRequest, TemplateEditCopySessionInfo,
    TemplateReloadDiff, TemplateSkeleton, TemplateSnippet,
};
use crate::od_format;
use crate::template_pkg::{self, ONEDOC_META_VERSION, SUPPORTED_SKELETON_VERSION};

use super::style::app_templates_dir;

#[derive(Debug, Clone)]
struct StagedReloadCandidate {
    token: String,
    clean_bytes: Vec<u8>,
    entry: DotxTemplateEntry,
}

#[derive(Debug, Clone)]
struct EditCopySessionRecord {
    template_id: String,
    base_dotx_bytes: Vec<u8>,
    base_entry: DotxTemplateEntry,
    base_template_revision: String,
    base_existed_in_library: bool,
    edit_copy_path: PathBuf,
    initial_file_sha256: String,
    staged_candidate: Option<StagedReloadCandidate>,
}

#[derive(Clone, Default)]
pub struct TemplateEditSessionManager {
    sessions: Arc<Mutex<HashMap<String, EditCopySessionRecord>>>,
}

impl TemplateEditSessionManager {
    pub fn stop_sync(&self) {
        if let Ok(mut guard) = self.sessions.lock() {
            for (_, rec) in guard.drain() {
                let _ = fs::remove_file(&rec.edit_copy_path);
            }
        }
    }
}

fn app_template_edits_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("template-edits"))
}

fn open_path_externally(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法在外部应用中打开编辑副本: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法在外部应用中打开编辑副本: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("无法在外部应用中打开编辑副本: {e}"))?;
    }
    Ok(())
}

pub(crate) fn export_dotx_edit_copy_inner(
    templates_dir: &Path,
    edit_root_dir: &Path,
    sessions: &TemplateEditSessionManager,
    template_id: &str,
    od_path: Option<&Path>,
    expected_shell_hash: Option<&str>,
    open_externally: bool,
) -> Result<TemplateEditCopySessionInfo, String> {
    let valid_id = template_pkg::validate_template_id(template_id)?;
    let base_dotx_bytes = template_pkg::resolve_native_shell_bytes_pinned(
        Some(templates_dir),
        valid_id,
        Some(valid_id),
        expected_shell_hash,
        || match od_path.filter(|p| p.is_file()) {
            Some(p) => od_format::load_od_template_dotx(p),
            None => Ok(None),
        },
    )?
    .ok_or_else(|| format!("未找到模板 {valid_id} 的母版快照"))?;

    let base_entry = template_pkg::read_dotx_entry_from_bytes(&base_dotx_bytes)?;
    let base_template_revision = template_pkg::compute_template_revision(&base_dotx_bytes);
    let base_existed_in_library = templates_dir.join(format!("{valid_id}.dotx")).is_file();
    let docx_bytes = template_pkg::build_editable_docx_from_dotx(&base_dotx_bytes)?;

    fs::create_dir_all(edit_root_dir).map_err(|e| format!("创建模板编辑副本目录失败: {e}"))?;
    let session_id = format!("edit-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let edit_copy_path = edit_root_dir.join(format!("{valid_id}-{session_id}.docx"));
    atomic_write(&edit_copy_path, &docx_bytes)?;

    let (_, initial_file_sha256, mtime_raw) =
        template_pkg::check_office_lock_and_read_copy(&edit_copy_path)?;
    let initial_mtime_ms = u64::try_from(mtime_raw).unwrap_or(u64::MAX);

    if open_externally {
        open_path_externally(&edit_copy_path)?;
    }

    let info = TemplateEditCopySessionInfo {
        session_id: session_id.clone(),
        template_id: base_entry.id.clone(),
        template_name: base_entry.name.clone(),
        base_shell_hash: base_entry.shell_hash.clone(),
        base_template_revision: Some(base_template_revision.clone()),
        edit_copy_path: edit_copy_path.to_string_lossy().to_string(),
        initial_file_sha256: initial_file_sha256.clone(),
        initial_mtime_ms,
    };

    let record = EditCopySessionRecord {
        template_id: base_entry.id.clone(),
        base_dotx_bytes,
        base_entry,
        base_template_revision,
        base_existed_in_library,
        edit_copy_path,
        initial_file_sha256,
        staged_candidate: None,
    };

    let mut guard = sessions
        .sessions
        .lock()
        .map_err(|_| "模板编辑会话状态锁已损坏".to_string())?;
    guard.insert(session_id, record);
    Ok(info)
}

#[tauri::command]
pub async fn export_dotx_edit_copy(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, TemplateEditSessionManager>,
    template_id: String,
    od_path: Option<String>,
    expected_shell_hash: Option<String>,
    open_externally: Option<bool>,
) -> Result<TemplateEditCopySessionInfo, String> {
    let templates_dir = app_templates_dir(&app)?;
    let edit_root_dir = app_template_edits_dir(&app)?;
    let sessions_mgr = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        let od = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        export_dotx_edit_copy_inner(
            &templates_dir,
            &edit_root_dir,
            &sessions_mgr,
            &template_id,
            od.as_deref(),
            expected_shell_hash.as_deref(),
            open_externally.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| format!("导出模板编辑副本任务失败: {e}"))?
}

pub(crate) fn reload_dotx_edit_copy_inner(
    templates_dir: &Path,
    sessions: &TemplateEditSessionManager,
    session_id: &str,
    current_doc_fields: Option<&HashMap<String, String>>,
) -> Result<TemplateReloadDiff, String> {
    let (template_id, base_dotx_bytes, base_entry, edit_copy_path, initial_sha) = {
        let guard = sessions
            .sessions
            .lock()
            .map_err(|_| "模板编辑会话状态锁已损坏".to_string())?;
        let rec = guard
            .get(session_id)
            .ok_or_else(|| format!("未找到活动模板编辑会话: {session_id}"))?;
        (
            rec.template_id.clone(),
            rec.base_dotx_bytes.clone(),
            rec.base_entry.clone(),
            rec.edit_copy_path.clone(),
            rec.initial_file_sha256.clone(),
        )
    };

    let (edited_bytes, file_sha256, _) =
        template_pkg::check_office_lock_and_read_copy(&edit_copy_path)?;
    if file_sha256 == initial_sha {
        return Err(
            "编辑副本尚未检测到保存变更，请先在 Word/WPS 中修改并保存后再点击「重新读取」"
                .to_string(),
        );
    }

    let (clean_bytes, candidate_entry) = docx_inspector::import_or_refresh_dotx_package(
        &edited_bytes,
        &base_entry.profile,
        &base_entry.name,
        Some(templates_dir),
        Some(&edit_copy_path),
        Some(&base_entry.name),
    )?;
    if candidate_entry.id != template_id {
        return Err(format!(
            "读取到的编辑副本不属于当前母版（期望 {}，实际 {}），已拒绝加载",
            template_id, candidate_entry.id
        ));
    }

    let candidate_token = format!("cand-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let diff = docx_inspector::compute_template_reload_diff(
        session_id,
        &candidate_token,
        &base_dotx_bytes,
        &base_entry,
        &clean_bytes,
        &candidate_entry,
        current_doc_fields,
    )?;

    let mut guard = sessions
        .sessions
        .lock()
        .map_err(|_| "模板编辑会话状态锁已损坏".to_string())?;
    let rec = guard
        .get_mut(session_id)
        .ok_or_else(|| format!("模板编辑会话已取消或不存在: {session_id}"))?;
    rec.staged_candidate = Some(StagedReloadCandidate {
        token: candidate_token,
        clean_bytes,
        entry: candidate_entry,
    });
    Ok(diff)
}

#[tauri::command]
pub async fn reload_dotx_edit_copy(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, TemplateEditSessionManager>,
    session_id: String,
    current_doc_fields: Option<HashMap<String, String>>,
) -> Result<TemplateReloadDiff, String> {
    let templates_dir = app_templates_dir(&app)?;
    let sessions_mgr = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        reload_dotx_edit_copy_inner(
            &templates_dir,
            &sessions_mgr,
            &session_id,
            current_doc_fields.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("重新读取模板编辑副本任务失败: {e}"))?
}

pub(crate) fn commit_dotx_upgrade_inner(
    templates_dir: &Path,
    sessions: &TemplateEditSessionManager,
    session_id: &str,
    candidate_token: &str,
    expected_base_shell_hash: &str,
    expected_base_revision: Option<&str>,
    apply_to_library: bool,
) -> Result<DotxTemplateEntry, String> {
    let (
        base_dotx_bytes,
        base_entry,
        base_template_revision,
        base_existed_in_library,
        edit_copy_path,
        cand,
    ) = {
        let guard = sessions
            .sessions
            .lock()
            .map_err(|_| "模板编辑会话状态锁已损坏".to_string())?;
        let rec = guard
            .get(session_id)
            .ok_or_else(|| format!("未找到活动模板编辑会话: {session_id}"))?;
        if !rec
            .base_entry
            .shell_hash
            .eq_ignore_ascii_case(expected_base_shell_hash.trim())
        {
            return Err("模板基础快照版本校验不一致，请重新读取差异后再确认升级".to_string());
        }
        if let Some(exp_rev) = expected_base_revision
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !rec.base_template_revision.eq_ignore_ascii_case(exp_rev) {
                return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.to_string());
            }
        }
        let staged = rec
            .staged_candidate
            .clone()
            .ok_or_else(|| "尚未重新读取候选模板变更，无法提交升级".to_string())?;
        if staged.token != candidate_token.trim() {
            return Err("候选升级令牌无效或已过期，请重新读取编辑副本后再确认".to_string());
        }
        (
            rec.base_dotx_bytes.clone(),
            rec.base_entry.clone(),
            rec.base_template_revision.clone(),
            rec.base_existed_in_library,
            rec.edit_copy_path.clone(),
            staged,
        )
    };

    template_pkg::with_template_write_lock(&base_entry.id, || {
        if apply_to_library {
            match template_pkg::load_dotx_bytes(templates_dir, &base_entry.id)? {
                Some(disk_bytes) => {
                    if !template_pkg::compute_template_revision(&disk_bytes)
                        .eq_ignore_ascii_case(&base_template_revision)
                    {
                        return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.to_string());
                    }
                }
                None if base_existed_in_library => {
                    return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.to_string());
                }
                None => {}
            }
        }

        // Preserve old snapshot in _pinned before updating so un-upgraded docs remain reproducible.
        template_pkg::pin_dotx_snapshot(
            templates_dir,
            &base_entry.id,
            &base_entry.shell_hash,
            &base_dotx_bytes,
        )?;
        template_pkg::pin_dotx_snapshot(
            templates_dir,
            &cand.entry.id,
            &cand.entry.shell_hash,
            &cand.clean_bytes,
        )?;
        if apply_to_library {
            template_pkg::save_dotx_template(templates_dir, &cand.entry.id, &cand.clean_bytes)?;
        }
        Ok(())
    })?;

    if let Ok(mut guard) = sessions.sessions.lock() {
        guard.remove(session_id);
    }
    let _ = fs::remove_file(&edit_copy_path);
    Ok(cand.entry)
}

#[tauri::command]
pub async fn commit_dotx_upgrade(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, TemplateEditSessionManager>,
    session_id: String,
    candidate_token: String,
    expected_base_shell_hash: String,
    apply_to_library: Option<bool>,
    expected_base_revision: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    let sessions_mgr = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        commit_dotx_upgrade_inner(
            &templates_dir,
            &sessions_mgr,
            &session_id,
            &candidate_token,
            &expected_base_shell_hash,
            expected_base_revision.as_deref(),
            apply_to_library.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| format!("确认提交模板升级任务失败: {e}"))?
}

pub(crate) fn cancel_dotx_edit_copy_inner(
    sessions: &TemplateEditSessionManager,
    session_id: &str,
) -> Result<bool, String> {
    let removed = {
        let mut guard = sessions
            .sessions
            .lock()
            .map_err(|_| "模板编辑会话状态锁已损坏".to_string())?;
        guard.remove(session_id)
    };
    if let Some(rec) = removed {
        let _ = fs::remove_file(&rec.edit_copy_path);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn cancel_dotx_edit_copy(
    sessions: tauri::State<'_, TemplateEditSessionManager>,
    session_id: String,
) -> Result<bool, String> {
    let sessions_mgr = sessions.inner().clone();
    tokio::task::spawn_blocking(move || cancel_dotx_edit_copy_inner(&sessions_mgr, &session_id))
        .await
        .map_err(|e| format!("取消模板编辑会话任务失败: {e}"))?
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_dotx_template_payload_inner(
    templates_dir: &Path,
    template_id: &str,
    skeleton: Option<TemplateSkeleton>,
    clear_skeleton: bool,
    snippets: Option<Vec<TemplateSnippet>>,
    clear_snippets: bool,
    expected_revision: Option<&str>,
) -> Result<DotxTemplateEntry, String> {
    let valid_id = template_pkg::validate_template_id(template_id)?;
    template_pkg::validate_template_payload(skeleton.as_ref(), snippets.as_deref())?;

    template_pkg::with_template_write_lock(valid_id, || {
        let raw_bytes =
            template_pkg::verify_disk_template_cas(templates_dir, valid_id, expected_revision)?
                .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?;
        let shell = template_pkg::sanitize_dotx_bytes(&raw_bytes)?;
        let mut meta = shell
            .existing_meta
            .clone()
            .ok_or_else(|| "模板缺少内部元数据，无法更新扩展内容".to_string())?;

        if clear_skeleton {
            meta.skeleton = None;
        } else if let Some(next_skel) = skeleton {
            meta.skeleton = Some(next_skel);
        }

        if clear_snippets {
            meta.snippets = None;
        } else if let Some(next_snips) = snippets {
            meta.snippets = Some(next_snips);
        }

        template_pkg::validate_template_payload(meta.skeleton.as_ref(), meta.snippets.as_deref())?;
        let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
        let entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
        template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean_bytes)?;
        template_pkg::save_dotx_template(templates_dir, valid_id, &clean_bytes)?;
        Ok(entry)
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn update_dotx_template_payload(
    app: tauri::AppHandle,
    template_id: String,
    skeleton: Option<TemplateSkeleton>,
    clear_skeleton: Option<bool>,
    snippets: Option<Vec<TemplateSnippet>>,
    clear_snippets: Option<bool>,
    expected_revision: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        update_dotx_template_payload_inner(
            &templates_dir,
            &template_id,
            skeleton,
            clear_skeleton.unwrap_or(false),
            snippets,
            clear_snippets.unwrap_or(false),
            expected_revision.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("更新模板内容配置任务失败: {e}"))?
}

fn non_empty_vec<T: Clone>(items: &[T]) -> Option<Vec<T>> {
    if items.is_empty() {
        None
    } else {
        Some(items.to_vec())
    }
}

pub(crate) fn save_document_as_dotx_template_inner(
    templates_dir: &Path,
    request: SaveAsTemplateRequest,
) -> Result<DotxTemplateEntry, String> {
    let trimmed_name = request.name.trim();
    if trimmed_name.is_empty() {
        return Err("模板名称不能为空".to_string());
    }
    let category = match request.category.trim() {
        "gov" | "academic" | "business" | "custom" => request.category.trim().to_string(),
        "" => "custom".to_string(),
        other => other.to_string(),
    };
    let skeleton = request
        .include_skeleton_blocks
        .map(|blocks| TemplateSkeleton {
            version: SUPPORTED_SKELETON_VERSION,
            blocks,
        });
    let snippets = request.include_snippets;
    template_pkg::validate_template_payload(skeleton.as_ref(), snippets.as_deref())?;

    let minted_id = format!("tpl-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let mut profile = request.style_profile.clone();
    profile.id = minted_id.clone();
    profile.name = trimmed_name.to_string();
    profile.category = category;
    profile.description = request
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("由当前文档另存的样式模板《{trimmed_name}》"));
    profile.schema_version = Some(profile.schema_version.unwrap_or(1).max(1));
    crate::style_store::validate_style_profile(&profile)?;

    let od_path = request
        .source_od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(Path::new);
    let source_shell = if request
        .source_native_template_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || od_path.is_some_and(|p| p.is_file())
    {
        template_pkg::resolve_native_shell_bytes_pinned(
            Some(templates_dir),
            &request.style_profile.id,
            request.source_native_template_id.as_deref(),
            request.source_native_shell_hash.as_deref(),
            || match od_path.filter(|p| p.is_file()) {
                Some(p) => od_format::load_od_template_dotx(p),
                None => Ok(None),
            },
        )?
    } else {
        None
    };

    let mut bake_warnings = Vec::new();
    let clean_bytes = if let Some(base_dotx_bytes) = source_shell {
        // Structure-only shell: embedded template.dotx holds only fixed zones & {{field}} markers;
        // customer filled field values live separately in document data and are never copied here.
        let mut shell = template_pkg::sanitize_dotx_bytes(&base_dotx_bytes)?;
        shell.existing_item_id = None;
        shell.doc_props_custom.template_id = None;
        shell.doc_props_custom.shell_hash = None;
        shell.doc_props_custom.meta_version = None;
        let existing_role_map = shell.existing_meta.as_ref().map(|m| m.role_map.clone());
        let existing_double_num = shell
            .existing_meta
            .as_ref()
            .and_then(|m| m.double_numbering.clone());
        let base_fallback = shell
            .existing_meta
            .as_ref()
            .map(|m| m.profile.clone())
            .unwrap_or_else(crate::style_store::presets::preset_gov_gbt9704);
        let inspected_before =
            docx_inspector::inspect_sanitized_dotx_shell(&shell, &base_fallback, trimmed_name)?;
        let bake_base = shell
            .existing_meta
            .as_ref()
            .map(|m| m.profile.clone())
            .unwrap_or_else(|| inspected_before.profile.clone());
        let initial_role_map =
            existing_role_map.unwrap_or_else(|| inspected_before.role_map.clone());
        let bake_request = docx_compiler::TemplateBakeRequest {
            base_profile: &bake_base,
            effective_profile: &profile,
            role_map: &initial_role_map,
            conflict_strategy: docx_compiler::SharedStyleConflictStrategy::SplitDerived,
        };
        let bake_outcome = docx_compiler::bake_style_into_shell(&mut shell, &bake_request)?;
        bake_warnings = bake_outcome.warnings;
        let inspected_after =
            docx_inspector::inspect_sanitized_dotx_shell(&shell, &profile, trimmed_name)?;
        let mut numbering = existing_double_num.unwrap_or(inspected_after.double_numbering);
        bake_request.record_heading_indent_edits(&mut numbering);
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let meta = DotxMetadata {
            template_id: minted_id.clone(),
            shell_hash,
            meta_version: ONEDOC_META_VERSION,
            source_kind: "external_dotx".to_string(),
            profile,
            role_map: bake_outcome.updated_role_map,
            fonts: if inspected_after.fonts.is_empty() {
                shell.fonts.clone()
            } else {
                inspected_after.fonts
            },
            double_numbering: Some(numbering),
            slot_meta: Some(shell.slot_meta.clone()),
            fields: non_empty_vec(&shell.fields),
            diagnostics: non_empty_vec(&shell.diagnostics),
            custom_xml_item_id: None,
            skeleton,
            snippets,
        };
        template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?
    } else {
        let seed = docx_compiler::build_builtin_shell_seed(&profile)?;
        template_pkg::build_builtin_dotx_from_parts_with_payload(
            seed,
            "external_dotx",
            None,
            skeleton,
            snippets,
        )?
    };

    let mut entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
    entry.warnings.extend(bake_warnings);
    template_pkg::with_template_write_lock(&minted_id, || {
        template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean_bytes)?;
        template_pkg::save_dotx_template(templates_dir, &minted_id, &clean_bytes)?;
        Ok(())
    })?;
    Ok(entry)
}

#[tauri::command]
pub async fn save_document_as_dotx_template(
    app: tauri::AppHandle,
    request: SaveAsTemplateRequest,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        save_document_as_dotx_template_inner(&templates_dir, request)
    })
    .await
    .map_err(|e| format!("另存为文档模板任务失败: {e}"))?
}

#[cfg(test)]
#[path = "template_ops_tests.rs"]
mod tests;
