use std::path::{Path, PathBuf};
use uuid::Uuid;

#[path = "template_studio_helpers.rs"]
pub(super) mod helpers;

use self::helpers::{
    bake_existing_shell_bytes, bake_sanitized_shell_to_dotx, build_fresh_dotx_from_profile,
    empty_builtin_audit_report, parse_conflict_strategy, parse_heading_numbering_mode,
    read_source_file_for_audit, resolve_next_skeleton, resolve_next_snippets, resolve_od_lookup_id,
    upgrade_od_file_with_embedded_template,
};
use super::style::app_templates_dir;
use crate::common::fs_io::atomic_write;
use crate::docx_compiler;
use crate::models::{
    DocxBodyStructureReport, OdPackagePayload, OpenStudioDraftSessionRequest,
    RenderStudioDraftPdfRequest, RenderStudioDraftPdfResult, StudioDraftSessionInfo,
    StudioTemplateSaveRequest, StudioTemplateSaveResult, StyleProfile, TemplateLeakAuditReport,
    TemplateLeakAuditRequest,
};
use crate::od_format;
use crate::render_service::{RenderServiceManager, TemplateStudioSessionManager};
use crate::style_store;
use crate::style_store::presets::{preset_gov_gbt9704, preset_modern_report};
use crate::template_pkg;
use tauri::{AppHandle, Manager, State};

#[cfg(test)]
pub(crate) fn audit_dotx_template_leak_inner(
    templates_dir: &Path,
    request: TemplateLeakAuditRequest,
) -> Result<TemplateLeakAuditReport, String> {
    audit_dotx_template_leak_with_override_inner(templates_dir, request, None)
}

pub(super) fn audit_dotx_template_leak_with_override_inner(
    templates_dir: &Path,
    request: TemplateLeakAuditRequest,
    override_shell: Option<template_pkg::SanitizedDotxShell>,
) -> Result<TemplateLeakAuditReport, String> {
    let source_file = request
        .source_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let template_id = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let source_od_path = request
        .source_od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(shell) = override_shell {
        return Ok(
            super::template_studio_fields::build_session_override_leak_report(
                &shell,
                template_id,
                source_file,
                request.draft_skeleton.as_ref(),
            ),
        );
    }

    if let Some(file_str) = source_file {
        let (bytes, shell) =
            read_source_file_for_audit(Path::new(file_str), request.zone_selection.as_ref())?;
        let tpl_id = shell.existing_meta.as_ref().map(|m| m.template_id.clone());
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let rev = template_pkg::compute_template_revision(&bytes);
        return Ok(template_pkg::scan_template_leak_audit(
            &shell,
            tpl_id.as_deref(),
            Some(&shell_hash),
            Some(&rev),
            request.draft_skeleton.as_ref(),
        ));
    }

    if let Some(tid) = template_id {
        template_pkg::validate_template_id(tid)?;
    }

    let od_payload: Option<OdPackagePayload> = if let Some(od_str) = source_od_path {
        let p = Path::new(od_str);
        if !p.is_file() {
            return Err(format!("未找到指定的 .od 文档: {od_str}"));
        }
        if template_id.is_none() {
            Some(od_format::read_od_file(p)?)
        } else {
            None
        }
    } else {
        None
    };

    if template_id.is_none() && source_od_path.is_none() {
        return Err("必须提供待审查的模板 ID、文档路径或源模板文件路径".to_string());
    }

    let od_inferred_id = od_payload
        .as_ref()
        .and_then(resolve_od_lookup_id)
        .map(str::to_string);
    let lookup_id = template_id.or(od_inferred_id.as_deref());
    let style_id = lookup_id.unwrap_or("");
    let od_path_opt = source_od_path.map(Path::new);

    let resolved_bytes = template_pkg::resolve_native_shell_bytes_by_revision(
        Some(templates_dir),
        style_id,
        lookup_id,
        request.expected_shell_hash.as_deref(),
        request.expected_revision.as_deref(),
        || match od_path_opt.filter(|p| p.is_file()) {
            Some(p) => od_format::load_od_template_dotx(p),
            None => Ok(None),
        },
    )?;

    if let Some(bytes) = resolved_bytes {
        let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
        let tpl_id = shell
            .existing_meta
            .as_ref()
            .map(|m| m.template_id.clone())
            .or_else(|| lookup_id.map(str::to_string));
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let rev = template_pkg::compute_template_revision(&bytes);
        return Ok(template_pkg::scan_template_leak_audit(
            &shell,
            tpl_id.as_deref(),
            Some(&shell_hash),
            Some(&rev),
            request.draft_skeleton.as_ref(),
        ));
    }

    if let Some(tid) = lookup_id {
        if style_store::is_builtin_style_id(tid) {
            return Ok(empty_builtin_audit_report(
                tid,
                request.draft_skeleton.as_ref(),
            ));
        }
        return Err(format!("未找到模板 {tid} 的母版快照"));
    }

    if let Some(payload) = od_payload {
        if style_store::is_builtin_style_id(&payload.manifest.template_id) {
            return Ok(empty_builtin_audit_report(
                &payload.manifest.template_id,
                request.draft_skeleton.as_ref(),
            ));
        }
        return Err(format!(
            "未找到模板 {} 的母版快照",
            payload.manifest.template_id
        ));
    }

    Err("未找到可用于泄露审查的母版快照".to_string())
}

async fn resolve_word_source_path_if_legacy(
    render_mgr: &RenderServiceManager,
    raw_path: &str,
) -> Result<Option<PathBuf>, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let path = PathBuf::from(trimmed);
    let ext_lower = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext_lower.as_str(), "docm" | "dotm") {
        return Err(format!(
            "安全拦截：禁止审查或导入含宏模板/文档 (.{ext_lower})，请另存为无宏 .dotx / .docx"
        ));
    }
    if matches!(ext_lower.as_str(), "doc" | "dot") {
        let meta =
            std::fs::metadata(&path).map_err(|e| format!("无法读取 Word 文件 {trimmed}: {e}"))?;
        if !meta.is_file() {
            return Err(format!("指定路径不是普通文件: {trimmed}"));
        }
        if meta.len() > template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
            return Err("安全拦截：源 Word 文档体积超过 32 MiB 上限".to_string());
        }
        let converted = render_mgr.ensure_docx_from_word_file(&path).await?;
        return Ok(Some(converted.docx_path));
    }
    Ok(None)
}

#[tauri::command]
pub async fn inspect_docx_body_structure(
    app: tauri::AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    source_file_path: String,
) -> Result<DocxBodyStructureReport, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    let trimmed = source_file_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("请提供有效的 Word 文档路径 (.docx / .dotx / .doc / .dot)".to_string());
    }
    let ext_lower = Path::new(&trimmed)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext_lower.as_str(), "docm" | "dotm") {
        return Err(format!(
            "安全拦截：禁止解析含宏文档 (.{ext_lower})，请另存为无宏 .docx / .dotx"
        ));
    }
    if !matches!(ext_lower.as_str(), "docx" | "dotx" | "doc" | "dot") {
        return Err("不支持的文档结构分析格式，仅支持 .docx、.dotx、.doc 或 .dot".to_string());
    }
    let effective_path = match resolve_word_source_path_if_legacy(&render_mgr, &trimmed).await? {
        Some(p) => p,
        None => PathBuf::from(&trimmed),
    };
    tokio::task::spawn_blocking(move || {
        template_pkg::inspect_docx_body_structure_file(&effective_path)
    })
    .await
    .map_err(|e| format!("Word 文档结构解析任务失败: {e}"))?
}

#[tauri::command]
pub async fn audit_dotx_template_leak(
    app: tauri::AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    mut request: TemplateLeakAuditRequest,
) -> Result<TemplateLeakAuditReport, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    if let Some(ref src_path) = request.source_file_path {
        if let Some(converted) = resolve_word_source_path_if_legacy(&render_mgr, src_path).await? {
            request.source_file_path = Some(converted.to_string_lossy().to_string());
        }
    }
    let override_shell = super::template_studio_fields::extract_session_override(
        &studio_mgr,
        request.session_id.as_deref(),
        request.zone_selection.as_ref(),
    )?;
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        audit_dotx_template_leak_with_override_inner(&templates_dir, request, override_shell)
    })
    .await
    .map_err(|e| format!("模板泄露审查任务失败: {e}"))?
}

#[cfg(test)]
pub(crate) fn save_studio_template_inner(
    templates_dir: &Path,
    request: StudioTemplateSaveRequest,
) -> Result<StudioTemplateSaveResult, String> {
    save_studio_template_with_override_inner(templates_dir, request, None)
}

pub(super) fn save_studio_template_with_override_inner(
    templates_dir: &Path,
    request: StudioTemplateSaveRequest,
    mut override_shell: Option<template_pkg::SanitizedDotxShell>,
) -> Result<StudioTemplateSaveResult, String> {
    if !request.apply_to_library && !request.upgrade_current_document {
        return Err("请至少选择「保存到模板库」或「升级当前文档」之一".to_string());
    }
    let trimmed_name = request.name.trim();
    if trimmed_name.is_empty() {
        return Err("模板名称不能为空".to_string());
    }
    let heading_mode = parse_heading_numbering_mode(request.heading_numbering_mode.as_deref())?;
    let conflict_strategy =
        parse_conflict_strategy(request.shared_style_conflict_strategy.as_deref())?;
    let clear_skeleton = request.clear_skeleton.unwrap_or(false);
    let clear_snippets = request.clear_snippets.unwrap_or(false);
    template_pkg::validate_template_payload(
        request.skeleton.as_ref(),
        request.snippets.as_deref(),
    )?;

    let req_tid = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if request.apply_to_library {
        if let Some(tid) = req_tid {
            if style_store::is_builtin_style_id(tid) {
                return Err(
                    "[BUILTIN_READONLY] 内置预设模板仅允许另存为新模板，禁止就地覆盖".to_string(),
                );
            }
        }
    }

    let orig_profile_id = request.effective_profile.id.trim().to_string();
    let mut profile = request.effective_profile.clone();
    profile.name = trimmed_name.to_string();
    profile.category = match request.category.trim() {
        "" => "custom".to_string(),
        other => other.to_string(),
    };
    if let Some(desc) = request
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        profile.description = desc.to_string();
    } else if profile.description.trim().is_empty() {
        profile.description = format!("模板工作室保存模板《{trimmed_name}》");
    }
    profile.schema_version = Some(profile.schema_version.unwrap_or(1).max(1));
    style_store::validate_style_profile(&profile)?;

    let next_overrides = request.next_doc_overrides.clone().unwrap_or_default();
    if !next_overrides.is_empty() {
        style_store::apply_style_overrides(&profile, &next_overrides)?;
    }

    let active_od_path_str = request
        .active_od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let od_snapshot_pair = if request.upgrade_current_document {
        let od_str = active_od_path_str
            .ok_or_else(|| "升级当前文档模式必须提供有效的 activeOdPath".to_string())?;
        let p = Path::new(od_str);
        if !p.is_file() {
            return Err(format!("未找到待升级的 .od 文档: {od_str}"));
        }
        Some((p.to_path_buf(), od_format::read_od_file(p)?))
    } else {
        None
    };

    let src_file_opt = request
        .source_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (clean_bytes, entry, outcome) = if request.apply_to_library {
        if let Some(tid) = req_tid {
            // Mode A in-place update of existing custom template (including re-zoning when sourceFilePath is present)
            let valid_id = template_pkg::validate_template_id(tid)?;
            let exp_rev = request
                .expected_revision
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    format!(
                        "{} 就地更新模板库必须提供 expectedRevision 乐观锁版本",
                        template_pkg::TEMPLATE_CAS_CONFLICT_CODE
                    )
                })?;
            profile.id = valid_id.to_string();

            template_pkg::with_template_write_lock(valid_id, || {
                let old_bytes =
                    template_pkg::verify_disk_template_cas(templates_dir, valid_id, Some(exp_rev))?
                        .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?;
                let old_entry = template_pkg::read_dotx_entry_from_bytes(&old_bytes)?;
                let (clean_bytes, entry, outcome) = if let Some(src_file) = src_file_opt {
                    let old_shell = template_pkg::sanitize_dotx_bytes(&old_bytes)?;
                    let mut src_shell = match override_shell.take() {
                        Some(cached) => cached,
                        None => {
                            read_source_file_for_audit(
                                Path::new(src_file),
                                request.zone_selection.as_ref(),
                            )?
                            .1
                        }
                    };
                    src_shell.existing_item_id = old_shell.existing_item_id;
                    let preserved_skeleton = resolve_next_skeleton(
                        old_entry.skeleton.clone(),
                        request.skeleton.clone(),
                        clear_skeleton,
                    );
                    let preserved_snippets = resolve_next_snippets(
                        old_entry.snippets.clone(),
                        request.snippets.clone(),
                        clear_snippets,
                    );
                    bake_sanitized_shell_to_dotx(
                        src_shell,
                        valid_id,
                        &profile,
                        None,
                        request.role_map.as_ref().or(Some(&old_entry.role_map)),
                        heading_mode.as_deref(),
                        preserved_skeleton,
                        false,
                        preserved_snippets,
                        false,
                        false,
                        Some(old_entry.source_kind.as_str()),
                        conflict_strategy,
                    )?
                } else {
                    bake_existing_shell_bytes(
                        &old_bytes,
                        valid_id,
                        &profile,
                        None,
                        request.role_map.as_ref(),
                        heading_mode.as_deref(),
                        request.skeleton.clone(),
                        clear_skeleton,
                        request.snippets.clone(),
                        clear_snippets,
                        false,
                        None,
                        conflict_strategy,
                    )?
                };
                template_pkg::pin_dotx_snapshot(
                    templates_dir,
                    &old_entry.id,
                    &old_entry.shell_hash,
                    &old_bytes,
                )?;
                template_pkg::pin_dotx_snapshot(
                    templates_dir,
                    &entry.id,
                    &entry.shell_hash,
                    &clean_bytes,
                )?;
                template_pkg::save_dotx_template(templates_dir, valid_id, &clean_bytes)?;
                Ok((clean_bytes, entry, outcome))
            })?
        } else {
            // Save-as-new template
            let minted_id = format!("tpl-{}", &Uuid::new_v4().simple().to_string()[..8]);
            profile.id = minted_id.clone();

            let (clean_bytes, entry, outcome) = if let Some(cached_shell) = override_shell.take() {
                bake_sanitized_shell_to_dotx(
                    cached_shell,
                    &minted_id,
                    &profile,
                    None,
                    request.role_map.as_ref(),
                    heading_mode.as_deref(),
                    request.skeleton.clone(),
                    clear_skeleton,
                    request.snippets.clone(),
                    clear_snippets,
                    true,
                    Some("external_dotx"),
                    conflict_strategy,
                )?
            } else if let Some(src_file) = src_file_opt {
                let (_, shell) = read_source_file_for_audit(
                    Path::new(src_file),
                    request.zone_selection.as_ref(),
                )?;
                bake_sanitized_shell_to_dotx(
                    shell,
                    &minted_id,
                    &profile,
                    None,
                    request.role_map.as_ref(),
                    heading_mode.as_deref(),
                    request.skeleton.clone(),
                    clear_skeleton,
                    request.snippets.clone(),
                    clear_snippets,
                    true,
                    Some("external_dotx"),
                    conflict_strategy,
                )?
            } else {
                let src_od = active_od_path_str.map(Path::new).filter(|p| p.is_file());
                let src_native_id = request
                    .source_native_template_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let mut od_inferred_id: Option<String> = None;
                if src_native_id.is_none() {
                    if let Some((_, ref od_payload)) = od_snapshot_pair {
                        od_inferred_id = resolve_od_lookup_id(od_payload).map(str::to_string);
                    } else if let Some(od_p) = src_od {
                        let od_payload = od_format::read_od_file(od_p)?;
                        od_inferred_id = resolve_od_lookup_id(&od_payload).map(str::to_string);
                    }
                }
                let lookup_native_id = src_native_id.or(od_inferred_id.as_deref());
                let lookup_style_id = lookup_native_id
                    .or_else(|| (!orig_profile_id.is_empty()).then_some(orig_profile_id.as_str()))
                    .unwrap_or("");

                let source_bytes = if lookup_native_id.is_some() || src_od.is_some() {
                    template_pkg::resolve_native_shell_bytes_pinned(
                        Some(templates_dir),
                        lookup_style_id,
                        lookup_native_id,
                        request.source_native_shell_hash.as_deref(),
                        || match src_od {
                            Some(p) => od_format::load_od_template_dotx(p),
                            None => Ok(None),
                        },
                    )?
                } else {
                    None
                };

                if let Some(base_bytes) = source_bytes {
                    bake_existing_shell_bytes(
                        &base_bytes,
                        &minted_id,
                        &profile,
                        None,
                        request.role_map.as_ref(),
                        heading_mode.as_deref(),
                        request.skeleton.clone(),
                        clear_skeleton,
                        request.snippets.clone(),
                        clear_snippets,
                        true,
                        Some("external_dotx"),
                        conflict_strategy,
                    )?
                } else {
                    build_fresh_dotx_from_profile(
                        &profile,
                        "external_dotx",
                        if clear_skeleton {
                            None
                        } else {
                            request.skeleton.clone()
                        },
                        if clear_snippets {
                            None
                        } else {
                            request.snippets.clone()
                        },
                    )?
                }
            };

            template_pkg::with_template_write_lock(&minted_id, || {
                template_pkg::pin_dotx_snapshot(
                    templates_dir,
                    &entry.id,
                    &entry.shell_hash,
                    &clean_bytes,
                )?;
                template_pkg::save_dotx_template(templates_dir, &minted_id, &clean_bytes)?;
                Ok(())
            })?;
            (clean_bytes, entry, outcome)
        }
    } else {
        // Mode B only: upgrade current .od without writing templates_dir/<id>.dotx
        let (ref od_path, ref od_payload) = od_snapshot_pair
            .as_ref()
            .ok_or_else(|| "升级当前文档失败：缺少目标 .od 上下文".to_string())?;
        let target_id = req_tid
            .or_else(|| {
                request
                    .source_native_template_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| resolve_od_lookup_id(od_payload).unwrap_or(""));
        let resolved_id = if target_id.is_empty() {
            format!("tpl-{}", &Uuid::new_v4().simple().to_string()[..8])
        } else {
            template_pkg::validate_template_id(target_id)?.to_string()
        };
        profile.id = resolved_id.clone();

        let source_bytes = template_pkg::resolve_native_shell_bytes_by_revision(
            Some(templates_dir),
            &resolved_id,
            Some(&resolved_id),
            request.source_native_shell_hash.as_deref(),
            request.expected_revision.as_deref(),
            || od_format::load_od_template_dotx(od_path),
        )?;

        let (clean_bytes, entry, outcome) = if let Some(base_bytes) = source_bytes {
            bake_existing_shell_bytes(
                &base_bytes,
                &resolved_id,
                &profile,
                Some(&od_payload.template_snapshot),
                request.role_map.as_ref(),
                heading_mode.as_deref(),
                request.skeleton.clone(),
                clear_skeleton,
                request.snippets.clone(),
                clear_snippets,
                false,
                None,
                conflict_strategy,
            )?
        } else {
            let src_kind = if style_store::is_builtin_style_id(&resolved_id) {
                "builtin_preset"
            } else {
                "external_dotx"
            };
            build_fresh_dotx_from_profile(
                &profile,
                src_kind,
                if clear_skeleton {
                    None
                } else {
                    request.skeleton.clone()
                },
                if clear_snippets {
                    None
                } else {
                    request.snippets.clone()
                },
            )?
        };

        template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean_bytes)?;
        (clean_bytes, entry, outcome)
    };

    if let Some((ref od_path, ref od_payload)) = od_snapshot_pair {
        upgrade_od_file_with_embedded_template(
            od_path,
            od_payload,
            &entry,
            &clean_bytes,
            &next_overrides,
        )?;
    }

    Ok(StudioTemplateSaveResult {
        warnings: outcome.warnings,
        header_footer_locked: outcome.header_footer_locked,
        split_roles: outcome.split_roles,
        applied_to_library: request.apply_to_library,
        upgraded_current_document: request.upgrade_current_document,
        entry,
    })
}

#[tauri::command]
pub async fn save_studio_template(
    app: tauri::AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    mut request: StudioTemplateSaveRequest,
) -> Result<StudioTemplateSaveResult, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    if let Some(ref src_path) = request.source_file_path {
        if let Some(converted) = resolve_word_source_path_if_legacy(&render_mgr, src_path).await? {
            request.source_file_path = Some(converted.to_string_lossy().to_string());
        }
    }
    let override_shell = super::template_studio_fields::extract_session_override(
        &studio_mgr,
        request.session_id.as_deref(),
        request.zone_selection.as_ref(),
    )?;
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        save_studio_template_with_override_inner(&templates_dir, request, override_shell)
    })
    .await
    .map_err(|e| format!("模板工作室保存任务失败: {e}"))?
}

pub(crate) fn export_odtpl_template_inner(
    templates_dir: &Path,
    template_id: &str,
    output_path: &str,
    expected_revision: Option<&str>,
    profile_override: Option<&StyleProfile>,
) -> Result<String, String> {
    let trimmed_out = output_path.trim();
    if trimmed_out.is_empty() {
        return Err("导出 .odtpl 目标路径不能为空".to_string());
    }
    let valid_id = template_pkg::validate_template_id(template_id.trim())?;

    let bytes = if style_store::is_builtin_style_id(valid_id) {
        let profile = if let Some(p) = profile_override {
            style_store::validate_style_profile(p)?;
            if p.id != valid_id {
                return Err(format!(
                    "传入的 StyleProfile.id ({}) 与目标内置模板 ID ({valid_id}) 不一致",
                    p.id
                ));
            }
            p.clone()
        } else {
            match valid_id {
                "gov-gbt9704" => preset_gov_gbt9704(),
                "modern-report" => preset_modern_report(),
                _ => return Err("导出该内置预置模板需提供完整 StyleProfile 参数".to_string()),
            }
        };
        let seed = docx_compiler::build_builtin_shell_seed(&profile)?;
        template_pkg::build_builtin_dotx_from_parts(seed, "builtin_preset", None)?
    } else {
        template_pkg::verify_disk_template_cas(templates_dir, valid_id, expected_revision)?
            .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?
    };

    template_pkg::validate_managed_odtpl_bytes(&bytes)?;
    atomic_write(Path::new(trimmed_out), &bytes)?;
    Ok(trimmed_out.to_string())
}

#[tauri::command]
pub async fn export_odtpl_template(
    app: tauri::AppHandle,
    template_id: String,
    output_path: String,
    expected_revision: Option<String>,
    profile_override: Option<StyleProfile>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        export_odtpl_template_inner(
            &templates_dir,
            &template_id,
            &output_path,
            expected_revision.as_deref(),
            profile_override.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("导出 .odtpl 模板任务失败: {e}"))?
}

#[tauri::command]
pub async fn open_studio_draft_session(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: OpenStudioDraftSessionRequest,
) -> Result<StudioDraftSessionInfo, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    render_mgr.bind_app_templates_dir_if_unset(&app)?;
    render_mgr.bind_app_progress_emitter(&app);
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    studio_mgr
        .open_session(&app_data_dir, &render_mgr, request)
        .await
}

#[tauri::command]
pub async fn render_studio_draft_pdf(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: RenderStudioDraftPdfRequest,
) -> Result<RenderStudioDraftPdfResult, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    render_mgr.bind_app_templates_dir_if_unset(&app)?;
    render_mgr.bind_app_progress_emitter(&app);
    studio_mgr.render_draft_pdf(&render_mgr, request).await
}

#[tauri::command]
pub async fn close_studio_draft_session(
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    session_id: String,
) -> Result<bool, String> {
    studio_mgr.close_session(&render_mgr, &session_id)
}

#[cfg(test)]
#[path = "template_studio_tests.rs"]
mod tests;
