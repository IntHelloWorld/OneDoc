use std::path::{Path, PathBuf};
use uuid::Uuid;

#[path = "template_studio_helpers.rs"]
pub(super) mod helpers;

use self::helpers::{
    bake_existing_shell_bytes, build_fresh_dotx_from_profile, parse_conflict_strategy,
    parse_heading_numbering_mode, read_source_file_for_audit, resolve_od_lookup_id,
    upgrade_od_file_with_embedded_template,
};
use super::style::app_templates_dir;
use crate::models::{
    DocxBodyStructureReport, OpenStudioSessionRequest, OpenStudioSessionResult,
    RenderStudioDraftPdfRequest, RenderStudioDraftPdfResult, SourceFormatReport,
    SourceFormatRequest, StudioTemplateSaveRequest, StudioTemplateSaveResult,
};
use crate::od_format;
use crate::render_service::studio_bake::{
    bake_sanitized_shell_to_dotx, resolve_next_skeleton, resolve_next_snippets,
};
use crate::render_service::{RenderServiceManager, TemplateStudioSessionManager};
use crate::style_store;
use crate::template_pkg;
use tauri::{AppHandle, Manager, State};

pub(super) async fn resolve_word_source_path_if_legacy(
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

#[cfg(test)]
pub(crate) fn save_studio_template_inner(
    templates_dir: &Path,
    request: StudioTemplateSaveRequest,
) -> Result<StudioTemplateSaveResult, String> {
    save_studio_template_with_override_inner(templates_dir, request, None)
}

pub(super) fn save_studio_request(
    templates_dir: &Path,
    manager: &TemplateStudioSessionManager,
    request: StudioTemplateSaveRequest,
) -> Result<StudioTemplateSaveResult, String> {
    let session = request.session_id.clone();
    let Some((sid, rev)) = super::template_studio_fields::session_target(
        session.as_deref(),
        request.expected_field_revision,
        request.source_file_path.is_some(),
    )?
    else {
        return save_studio_template_with_override_inner(templates_dir, request, None);
    };
    if !request.apply_to_library
        || request.template_id.is_some() != request.expected_revision.is_some()
        || request
            .template_id
            .as_ref()
            .is_some_and(|id| id.trim().is_empty())
    {
        return Err("草稿会话仅支持另存为新模板或指定模板及版本后保存到库".into());
    }
    manager.with_fields(sid, rev, |fields| {
        if request.direct_authoring == Some(true) {
            return super::authoring::save(templates_dir, fields, request);
        }
        if fields
            .library
            .as_ref()
            .is_some_and(|lib| lib.info.ordinary_blocks.is_some())
        {
            return Err("直接制模不能另存为旧版母版".into());
        }
        let shell = fields.current(request.zone_selection.as_ref())?;
        if let Some(source) = &fields.library {
            let info = &source.info;
            if request
                .source_native_template_id
                .as_ref()
                .is_some_and(|id| id != &info.template_id)
                || request
                    .source_native_shell_hash
                    .as_ref()
                    .is_some_and(|hash| hash != &info.shell_hash)
                || request
                    .template_id
                    .as_ref()
                    .is_some_and(|id| id != &info.template_id)
                || request
                    .expected_revision
                    .as_ref()
                    .is_some_and(|rev| rev != &info.template_revision)
            {
                return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
            }
            // In-place saves already verify under this lock. For Save As,
            // retain the source lock until the new independent copy is ready.
            if request.template_id.is_none() {
                return template_pkg::with_template_write_lock(&info.template_id, || {
                    template_pkg::verify_disk_template_cas(
                        templates_dir,
                        &info.template_id,
                        Some(&info.template_revision),
                    )?;
                    save_studio_template_with_override_inner(templates_dir, request, Some(shell))
                });
            }
        } else if request.source_native_template_id.is_some()
            || request.source_native_shell_hash.is_some()
        {
            return Err("Word 草稿会话不能混用本地母版来源".into());
        }
        save_studio_template_with_override_inner(templates_dir, request, Some(shell))
    })
}

fn save_studio_template_with_override_inner(
    templates_dir: &Path,
    request: StudioTemplateSaveRequest,
    override_shell: Option<template_pkg::SanitizedDotxShell>,
) -> Result<StudioTemplateSaveResult, String> {
    if request.direct_authoring == Some(true) || request.direct_changes.is_some() {
        return Err("直接制模需要有效的原文或模板库会话".into());
    }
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
    if let Some(base) = &request.base_profile {
        style_store::validate_style_profile(base)?;
    }

    let next_overrides = request.next_doc_overrides.clone().unwrap_or_default();
    let effective_override = if next_overrides.is_empty() {
        None
    } else {
        Some(style_store::apply_style_overrides(&profile, &next_overrides)?.0)
    };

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
        let payload = od_format::read_od_file(p)?;
        if payload
            .native_template
            .as_ref()
            .is_some_and(|entry| entry.writing_policy.is_some())
        {
            return Err("[OD_PROTECTED] 无法更换固定区域绑定的模板".into());
        }
        if request.expected_disk_revision.as_ref() != Some(&payload.disk_revision) {
            return Err("[OD_REVISION_CONFLICT] 文档已变更，请重新打开后再升级模板".into());
        }
        if let Some(error) = &payload.error {
            return Err(format!("请修复当前文档的 doc.xml 后重试：{error}"));
        }
        // Reject a dangling reference before changing the installed template.
        effective_override
            .as_ref()
            .unwrap_or(&profile)
            .validate_layout_references(&payload.document.blocks)?;
        Some((p.to_path_buf(), payload))
    } else {
        None
    };

    let src_file_opt = request
        .source_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let take_source = || -> Result<Option<template_pkg::SanitizedDotxShell>, String> {
        let mut shell = match (override_shell, src_file_opt) {
            // A verified library session already owns a managed shell and has no Word zone.
            (Some(cached), None) if request.zone_selection.is_none() => return Ok(Some(cached)),
            (Some(cached), None) => cached,
            (Some(_), Some(_)) => return Err("草稿会话不能使用其他 Word 原文".into()),
            (None, Some(file)) => {
                let path = Path::new(file);
                let (_, shell) = read_source_file_for_audit(path, request.zone_selection.as_ref())?;
                if path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("odtpl"))
                {
                    return Ok(Some(shell));
                }
                shell
            }
            (None, None) => return Ok(None),
        };
        // A Word reference supplies OOXML, never OneDoc authoring metadata. This
        // applies to both disk reads and a session's in-memory field edits.
        shell.existing_meta = None;
        shell.existing_item_id = None;
        Ok(Some(shell))
    };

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
                let (clean_bytes, entry, outcome) = if let Some(mut src_shell) = take_source()? {
                    let old_shell = template_pkg::sanitize_dotx_bytes(&old_bytes)?;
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
                        request.base_profile.as_ref().or(Some(&old_entry.profile)),
                        request.role_map.as_ref().or(Some(&old_entry.role_map)),
                        heading_mode.as_deref(),
                        preserved_skeleton,
                        clear_skeleton,
                        preserved_snippets,
                        clear_snippets,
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

            let (clean_bytes, entry, outcome) = if let Some(shell) = take_source()? {
                bake_sanitized_shell_to_dotx(
                    shell,
                    &minted_id,
                    &profile,
                    request.base_profile.as_ref(),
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
                if template_pkg::load_dotx_bytes(templates_dir, &minted_id)?.is_some() {
                    return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
                }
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

    let disk_revision = if let Some((ref od_path, ref od_payload)) = od_snapshot_pair {
        Some(upgrade_od_file_with_embedded_template(
            od_path,
            od_payload,
            &entry,
            &clean_bytes,
            &next_overrides,
        )?)
    } else {
        None
    };

    Ok(StudioTemplateSaveResult {
        disk_revision,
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
    if let (None, Some(src_path)) = (
        request.session_id.as_ref(),
        request.source_file_path.as_ref(),
    ) {
        if let Some(converted) = resolve_word_source_path_if_legacy(&render_mgr, src_path).await? {
            request.source_file_path = Some(converted.to_string_lossy().to_string());
        }
    }
    let manager = studio_mgr.inner().clone();
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || save_studio_request(&templates_dir, &manager, request))
        .await
        .map_err(|e| format!("模板工作室保存任务失败: {e}"))?
}

#[tauri::command]
pub async fn open_studio_draft_session(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: OpenStudioSessionRequest,
) -> Result<OpenStudioSessionResult, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    render_mgr.bind_app_templates_dir_if_unset(&app)?;
    render_mgr.bind_app_progress_emitter(&app);
    match request {
        OpenStudioSessionRequest::Source(source) => {
            let manager = studio_mgr.inner().clone();
            tokio::task::spawn_blocking(move || manager.open_source_range_session(*source))
                .await
                .map_err(|e| format!("打开原稿选区失败: {e}"))?
                .map(OpenStudioSessionResult::Source)
        }
        OpenStudioSessionRequest::Word(word) => {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
            let session = studio_mgr
                .open_session(&app_data_dir, &render_mgr, *word)
                .await?;
            Ok(OpenStudioSessionResult::Word(Box::new(session)))
        }
        OpenStudioSessionRequest::Library(library) => {
            let templates_dir = app_templates_dir(&app)?;
            let manager = studio_mgr.inner().clone();
            tokio::task::spawn_blocking(move || {
                manager.open_library_session(templates_dir, library)
            })
            .await
            .map_err(|e| format!("打开模板库草稿失败: {e}"))?
            .map(OpenStudioSessionResult::Library)
        }
    }
}

fn source_format_from_bytes(
    bytes: &[u8],
    request: &SourceFormatRequest,
) -> Result<SourceFormatReport, String> {
    let mut location = template_pkg::inspect_source_location(bytes, request)?;
    if !location.report.paragraphs.is_empty() {
        crate::docx_inspector::resolve_source_format(
            bytes,
            &location.paragraph_xml,
            &location.run_xml,
            location.section_xml.as_deref(),
            location.table_style.as_deref(),
            &mut location.report,
        )?;
    }
    Ok(location.report)
}

fn source_format_in_session(
    manager: &TemplateStudioSessionManager,
    request: &SourceFormatRequest,
) -> Result<SourceFormatReport, String> {
    if matches!(
        request.target,
        crate::models::SourceFormatTarget::Direct { .. }
    ) {
        return manager.inspect_direct_format(request, source_format_from_bytes);
    }
    let bytes = manager.get_source_bytes(&request.session_id)?;
    source_format_from_bytes(&bytes, request)
}

#[tauri::command]
pub async fn inspect_studio_source_format(
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: SourceFormatRequest,
) -> Result<SourceFormatReport, String> {
    let manager = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || source_format_in_session(&manager, &request))
        .await
        .map_err(|e| format!("读取原文排版失败: {e}"))?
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
pub async fn render_studio_pages(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: crate::models::RenderStudioPagesRequest,
) -> Result<crate::models::StudioPagination, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    render_mgr.bind_app_progress_emitter(&app);
    studio_mgr.render_pages(&render_mgr, request).await
}

#[tauri::command]
pub(crate) fn discard_studio_source_range(
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    session_id: String,
    field_revision: u64,
    review_id: String,
) -> Result<(), String> {
    studio_mgr.discard_studio_source_range(&session_id, field_revision, &review_id)
}

#[tauri::command]
pub(crate) async fn confirm_studio_source_range(
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: crate::models::ConfirmStudioSourceRangeRequest,
) -> Result<crate::models::StudioDirectChanges, String> {
    let manager = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || manager.confirm_studio_source_range(request))
        .await
        .map_err(|e| format!("无法确认原稿选区: {e}"))?
}

#[tauri::command]
pub(crate) async fn review_studio_source_range(
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: crate::models::StudioSourceRangeRequest,
) -> Result<crate::models::StudioSourceRangeReview, String> {
    let manager = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || manager.review_studio_source_range(request))
        .await
        .map_err(|e| format!("原稿选区核对失败: {e}"))?
}

#[tauri::command]
pub(crate) async fn review_studio_range(
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: crate::render_service::studio_authoring::ranges::StudioRangeRequest,
) -> Result<crate::render_service::studio_authoring::ranges::StudioRangeResult, String> {
    let manager = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || manager.review_studio_range(request))
        .await
        .map_err(|e| format!("固定范围校验任务失败: {e}"))?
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
