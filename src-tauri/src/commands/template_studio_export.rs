use std::path::Path;

use super::style::{app_templates_dir, with_document_numbering};
use super::template_studio::helpers::{
    bake_existing_shell_bytes, empty_builtin_audit_report, read_source_file_for_audit,
    resolve_od_lookup_id,
};
use super::template_studio::resolve_word_source_path_if_legacy;
use crate::common::fs_io::atomic_write;
use crate::docx_compiler::{self, SharedStyleConflictStrategy};
use crate::models::{
    OdPackagePayload, StyleProfile, TemplateLeakAuditReport, TemplateLeakAuditRequest,
};
use crate::od_format;
use crate::render_service::studio_bake::bake_sanitized_shell_to_dotx;
use crate::render_service::{RenderServiceManager, TemplateStudioSessionManager};
use crate::style_store;
use crate::style_store::presets::{builtin_style_profile, preset_gov_gbt9704};
use crate::template_pkg;
use crate::template_pkg::authoring::{master_kind, MasterKind};
use tauri::State;

fn resolve_builtin_profile(
    builtin_id: &str,
    profile_override: Option<&StyleProfile>,
) -> Result<StyleProfile, String> {
    if let Some(p) = profile_override {
        style_store::validate_style_profile(p)?;
        if p.id != builtin_id {
            return Err(format!(
                "传入的 StyleProfile.id ({}) 与目标内置模板 ID ({builtin_id}) 不一致",
                p.id
            ));
        }
        return Ok(p.clone());
    }
    builtin_style_profile(builtin_id)
        .ok_or_else(|| "导出该内置预置模板需提供完整 StyleProfile 参数".to_string())
}

fn with_export_numbering(bytes: Vec<u8>, mode: Option<&str>) -> Result<Vec<u8>, String> {
    match mode {
        Some(choice) => with_document_numbering(bytes, choice),
        None => Ok(bytes),
    }
}

pub(crate) fn build_net_odtpl_bytes_for_export(
    templates_dir: &Path,
    template_id: &str,
    expected_revision: Option<&str>,
    profile_override: Option<&StyleProfile>,
    strip_metadata: bool,
    heading_numbering_mode: Option<&str>,
) -> Result<Vec<u8>, String> {
    let valid_id = template_pkg::validate_template_id(template_id.trim())?;

    let bytes = if style_store::is_builtin_style_id(valid_id) {
        let profile = resolve_builtin_profile(valid_id, profile_override)?;
        let seed = docx_compiler::build_builtin_shell_seed(&profile)?;
        template_pkg::build_builtin_dotx_from_parts(seed, "builtin_preset", None)?
    } else {
        let disk_bytes =
            template_pkg::verify_disk_template_cas(templates_dir, valid_id, expected_revision)?
                .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?;
        let kind = master_kind(&disk_bytes)?;
        if kind == Some(MasterKind::MultiBody) {
            let revision = expected_revision.ok_or(template_pkg::TEMPLATE_CAS_CONFLICT_MSG)?;
            template_pkg::with_template_write_lock(valid_id, || {
                let master =
                    super::authoring::checked_multi_body(templates_dir, valid_id, revision)?;
                if valid_id != template_id
                    || strip_metadata
                    || heading_numbering_mode.is_some()
                    || profile_override.is_some_and(|profile| {
                        style_store::compute_style_hash(profile)
                            != style_store::compute_style_hash(&master.entry().profile)
                    })
                {
                    return Err(
                        "多正文模板仅允许导出原始母版，不能修改样式、编号或删除元数据".into(),
                    );
                }
                Ok(())
            })?;
            return Ok(disk_bytes);
        }
        if kind == Some(MasterKind::Direct) {
            let master = template_pkg::authoring::open(&disk_bytes)?;
            let entry = master.entry;
            if entry.id != valid_id
                || expected_revision != entry.template_revision.as_deref()
                || heading_numbering_mode.is_some()
                || profile_override.is_some_and(|profile| {
                    style_store::compute_style_hash(profile)
                        != style_store::compute_style_hash(&entry.profile)
                })
            {
                return Err("请重新打开可编辑模板后再导出，不能套用旧版母版设置".into());
            }
            // The canonical master never contains foreign document properties.
            return Ok(disk_bytes);
        }
        if let Some(profile) = profile_override {
            style_store::validate_style_profile(profile)?;
            let disk_entry = template_pkg::read_dotx_entry_from_bytes(&disk_bytes)?;
            let same_profile = style_store::compute_style_hash(profile)
                == style_store::compute_style_hash(&disk_entry.profile);
            if same_profile {
                disk_bytes
            } else {
                let (re_baked, _, _) = bake_existing_shell_bytes(
                    &disk_bytes,
                    valid_id,
                    profile,
                    Some(&disk_entry.profile),
                    None,
                    None,
                    None,
                    false,
                    None,
                    false,
                    false,
                    None,
                    SharedStyleConflictStrategy::SplitDerived,
                )?;
                if strip_metadata {
                    re_baked
                } else {
                    template_pkg::preserve_doc_props_into_odtpl(&re_baked, &disk_bytes)?
                }
            }
        } else {
            disk_bytes
        }
    };

    // Audit and export operate on the same in-memory copy. Keep the library
    // revision intact even when the profile itself needs no new bake.
    let mut bytes = with_export_numbering(bytes, heading_numbering_mode)?;
    if strip_metadata {
        bytes = template_pkg::strip_odtpl_doc_props_metadata(&bytes)?;
    }

    template_pkg::validate_managed_odtpl_bytes(&bytes)?;
    Ok(bytes)
}

fn build_net_odtpl_bytes_from_shell(
    shell: template_pkg::SanitizedDotxShell,
    raw_source_bytes: Option<&[u8]>,
    request: &TemplateLeakAuditRequest,
) -> Result<Vec<u8>, String> {
    let target_id = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| shell.existing_meta.as_ref().map(|m| m.template_id.clone()))
        .unwrap_or_else(|| "preview_net_odtpl".to_string());
    template_pkg::validate_template_id(&target_id)?;

    let fallback_profile = shell
        .existing_meta
        .as_ref()
        .map(|m| m.profile.clone())
        .unwrap_or_else(preset_gov_gbt9704);
    let profile = match request.profile_override.as_ref() {
        Some(p) => {
            style_store::validate_style_profile(p)?;
            p.clone()
        }
        None => fallback_profile.clone(),
    };

    let (net_bytes, _, _) = bake_sanitized_shell_to_dotx(
        shell,
        &target_id,
        &profile,
        Some(&fallback_profile),
        None,
        None,
        request.draft_skeleton.clone(),
        false,
        None,
        false,
        false,
        None,
        SharedStyleConflictStrategy::SplitDerived,
    )?;

    let mut net_bytes =
        with_export_numbering(net_bytes, request.heading_numbering_mode.as_deref())?;
    let strip_metadata = request.strip_metadata.unwrap_or(false);
    if strip_metadata {
        net_bytes = template_pkg::strip_odtpl_doc_props_metadata(&net_bytes)?;
    } else if let Some(raw_bytes) = raw_source_bytes {
        net_bytes = template_pkg::preserve_doc_props_into_odtpl(&net_bytes, raw_bytes)?;
    }
    Ok(net_bytes)
}

fn audit_dotx_bytes_with_doc_props(
    bytes: &[u8],
    lookup_id: Option<&str>,
    draft_skeleton: Option<&crate::models::TemplateSkeleton>,
    strip_metadata: bool,
) -> Result<TemplateLeakAuditReport, String> {
    let effective_bytes = if strip_metadata {
        template_pkg::strip_odtpl_doc_props_metadata(bytes)?
    } else {
        bytes.to_vec()
    };
    let shell = template_pkg::sanitize_dotx_bytes(&effective_bytes)?;
    let tpl_id = shell
        .existing_meta
        .as_ref()
        .map(|m| m.template_id.clone())
        .or_else(|| lookup_id.map(str::to_string));
    let shell_hash = template_pkg::compute_shell_hash(&shell);
    let rev = template_pkg::compute_template_revision(&effective_bytes);
    let doc_props = template_pkg::scan_doc_props_from_zip_bytes(
        &effective_bytes,
        &shell.fields,
        Some(&shell.doc_props_custom.foreign_props),
    )?;
    Ok(template_pkg::scan_template_leak_audit_with_doc_props(
        &shell,
        tpl_id.as_deref(),
        Some(&shell_hash),
        Some(&rev),
        draft_skeleton,
        doc_props,
    ))
}

#[cfg(test)]
pub(crate) fn audit_dotx_template_leak_inner(
    templates_dir: &Path,
    request: TemplateLeakAuditRequest,
) -> Result<TemplateLeakAuditReport, String> {
    audit_dotx_template_leak_with_override_inner(templates_dir, request, None)
}

pub(super) fn audit_studio_request(
    templates_dir: &Path,
    manager: &TemplateStudioSessionManager,
    request: TemplateLeakAuditRequest,
) -> Result<TemplateLeakAuditReport, String> {
    let session = request.session_id.clone();
    let Some((sid, rev)) = super::template_studio_fields::session_target(
        session.as_deref(),
        request.expected_field_revision,
        request.source_file_path.is_some()
            || request.source_od_path.is_some()
            || request.template_id.is_some()
            || request.expected_shell_hash.is_some()
            || request.expected_revision.is_some(),
    )?
    else {
        return audit_dotx_template_leak_with_override_inner(templates_dir, request, None);
    };
    manager.with_fields(sid, rev, |fields| {
        let shell = fields.current(request.zone_selection.as_ref())?;
        audit_dotx_template_leak_with_override_inner(
            templates_dir,
            request,
            Some((shell, (*fields.bytes).clone())),
        )
    })
}

fn audit_dotx_template_leak_with_override_inner(
    templates_dir: &Path,
    request: TemplateLeakAuditRequest,
    override_shell: Option<(template_pkg::SanitizedDotxShell, Vec<u8>)>,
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
    let net_package = request.net_package.unwrap_or(false);
    let heading_numbering_mode = request.heading_numbering_mode.as_deref();
    if heading_numbering_mode.is_some() && !net_package {
        return Err("仅在审查导出的 .odtpl 文件时可指定标题编号模式".into());
    }
    let strip_metadata = request.strip_metadata.unwrap_or(false);

    let source = match (override_shell, source_file) {
        (Some((shell, bytes)), _) => Some((bytes, shell)),
        (None, Some(file)) => Some(read_source_file_for_audit(
            Path::new(file),
            request.zone_selection.as_ref(),
        )?),
        (None, None) => None,
    };
    if let Some((bytes, shell)) = source {
        if net_package {
            let net_bytes = build_net_odtpl_bytes_from_shell(shell, Some(&bytes), &request)?;
            return template_pkg::scan_odtpl_bytes_leak_audit(
                &net_bytes,
                request.draft_skeleton.as_ref(),
            );
        }
        let tpl_id =
            template_id.or_else(|| shell.existing_meta.as_ref().map(|m| m.template_id.as_str()));
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let rev = template_pkg::compute_template_revision(&bytes);
        let doc_props = template_pkg::scan_doc_props_from_zip_bytes(
            &bytes,
            &shell.fields,
            Some(&shell.doc_props_custom.foreign_props),
        )?;
        return Ok(template_pkg::scan_template_leak_audit_with_doc_props(
            &shell,
            tpl_id,
            Some(&shell_hash),
            Some(&rev),
            request.draft_skeleton.as_ref(),
            doc_props,
        ));
    }

    if let Some(tid) = template_id {
        template_pkg::validate_template_id(tid)?;
        if net_package
            && request.profile_override.is_some()
            && (style_store::is_builtin_style_id(tid)
                || template_pkg::load_dotx_bytes(templates_dir, tid)?.is_some())
        {
            let net_bytes = build_net_odtpl_bytes_for_export(
                templates_dir,
                tid,
                request.expected_revision.as_deref(),
                request.profile_override.as_ref(),
                strip_metadata,
                heading_numbering_mode,
            )?;
            return template_pkg::scan_odtpl_bytes_leak_audit(
                &net_bytes,
                request.draft_skeleton.as_ref(),
            );
        }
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
        let bytes = with_export_numbering(bytes, heading_numbering_mode)?;
        return audit_dotx_bytes_with_doc_props(
            &bytes,
            lookup_id,
            request.draft_skeleton.as_ref(),
            strip_metadata,
        );
    }

    if let Some(tid) = lookup_id {
        if style_store::is_builtin_style_id(tid) {
            if net_package && builtin_style_profile(tid).is_some() {
                let net_bytes = build_net_odtpl_bytes_for_export(
                    templates_dir,
                    tid,
                    request.expected_revision.as_deref(),
                    request.profile_override.as_ref(),
                    strip_metadata,
                    heading_numbering_mode,
                )?;
                return template_pkg::scan_odtpl_bytes_leak_audit(
                    &net_bytes,
                    request.draft_skeleton.as_ref(),
                );
            }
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

#[tauri::command]
pub async fn audit_dotx_template_leak(
    app: tauri::AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    mut request: TemplateLeakAuditRequest,
) -> Result<TemplateLeakAuditReport, String> {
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
    tokio::task::spawn_blocking(move || audit_studio_request(&templates_dir, &manager, request))
        .await
        .map_err(|e| format!("模板泄露审查任务失败: {e}"))?
}

pub(crate) fn export_odtpl_template_inner(
    templates_dir: &Path,
    template_id: &str,
    output_path: &str,
    expected_revision: Option<&str>,
    profile_override: Option<&StyleProfile>,
    strip_metadata: Option<bool>,
    heading_numbering_mode: Option<&str>,
) -> Result<String, String> {
    let trimmed_out = output_path.trim();
    if trimmed_out.is_empty() {
        return Err("导出 .odtpl 目标路径不能为空".to_string());
    }
    let bytes = build_net_odtpl_bytes_for_export(
        templates_dir,
        template_id,
        expected_revision,
        profile_override,
        strip_metadata.unwrap_or(false),
        heading_numbering_mode,
    )?;
    let target = Path::new(trimmed_out);
    let kind = master_kind(&bytes)?;
    // A legacy or built-in export must not replace a private revision or
    // masquerade as a live library row, including through a linked parent.
    let parent = std::path::absolute(target).map_err(|e| e.to_string())?;
    let parent = parent
        .parent()
        .ok_or("模板导出路径无效")?
        .canonicalize()
        .map_err(|e| format!("无法检查模板导出目录: {e}"))?;
    if !target
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("odtpl"))
        || parent
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case("_authoring"))
    {
        return Err("模板只能导出为独立的 .odtpl 文件，不能覆盖模板库版本".into());
    }
    if kind == Some(MasterKind::MultiBody) {
        template_pkg::with_template_write_lock(template_id, || {
            let revision = expected_revision.ok_or(template_pkg::TEMPLATE_CAS_CONFLICT_MSG)?;
            let _master = template_pkg::authoring::multi_body::library::open(
                templates_dir,
                template_id,
                revision,
            )?;
            crate::common::fs_io::write_exclusive_new_file(target, &bytes)
        })?;
    } else {
        atomic_write(target, &bytes)?;
    }
    Ok(trimmed_out.to_string())
}

#[tauri::command]
pub async fn export_odtpl_template(
    app: tauri::AppHandle,
    template_id: String,
    output_path: String,
    expected_revision: Option<String>,
    profile_override: Option<StyleProfile>,
    strip_metadata: Option<bool>,
    heading_numbering_mode: Option<String>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        export_odtpl_template_inner(
            &templates_dir,
            &template_id,
            &output_path,
            expected_revision.as_deref(),
            profile_override.as_ref(),
            strip_metadata,
            heading_numbering_mode.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("导出 .odtpl 模板任务失败: {e}"))?
}
