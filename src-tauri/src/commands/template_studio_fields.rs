use std::path::Path;
use tauri::State;

use super::style::app_templates_dir;
use super::template_studio::helpers::{read_source_file_for_audit, resolve_od_lookup_id};
use crate::models::{
    ApplyFixedZoneFieldRewritesRequest, DotxMetadata, FixedZoneFieldRewriteReport,
    FixedZoneTextView, FixedZoneTextViewRequest, StudioZoneSelection,
};
use crate::od_format;
use crate::render_service::TemplateStudioSessionManager;
use crate::style_store;
use crate::template_pkg;
use crate::template_pkg::field_rewriter::apply_field_rewrites_to_shell;
use crate::template_pkg::fixed_zone_view::{
    build_fixed_zone_text_view, build_fixed_zone_text_view_with_context,
};

pub(super) fn extract_session_override(
    studio_mgr: &TemplateStudioSessionManager,
    session_id: Option<&str>,
    zone_selection: Option<&StudioZoneSelection>,
) -> Result<Option<(template_pkg::SanitizedDotxShell, Vec<u8>)>, String> {
    let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    studio_mgr.get_shell_for_zone(sid, zone_selection).map(Some)
}

pub(crate) fn inspect_fixed_zone_text_view_inner(
    templates_dir: &Path,
    studio_mgr: Option<&TemplateStudioSessionManager>,
    request: FixedZoneTextViewRequest,
) -> Result<FixedZoneTextView, String> {
    let session_id = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let template_id = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let source_file = request
        .source_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let source_od_path = request
        .source_od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(sid) = session_id {
        let mgr = studio_mgr
            .ok_or_else(|| "Studio 会话管理器未就绪，无法读取草稿固定区视图".to_string())?;
        let (shell, source_bytes) = mgr.get_shell_for_zone(sid, request.zone_selection.as_ref())?;
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        return build_fixed_zone_text_view_with_context(
            &shell,
            "studio_session",
            Some(sid),
            None,
            Some(&shell_hash),
            None,
            true,
            None,
            Some(&source_bytes),
            request.zone_selection.as_ref(),
        );
    }

    if let Some(tid) = template_id {
        template_pkg::validate_template_id(tid)?;
        if style_store::is_builtin_style_id(tid) {
            if let Some(od_str) = source_od_path {
                let p = Path::new(od_str);
                if p.is_file() {
                    if let Some(od_dotx) = od_format::load_od_template_dotx(p)? {
                        let shell = template_pkg::sanitize_dotx_bytes(&od_dotx)?;
                        let shell_hash = template_pkg::compute_shell_hash(&shell);
                        let rev = template_pkg::compute_template_revision(&od_dotx);
                        return build_fixed_zone_text_view(
                            &shell,
                            "od_readonly",
                            None,
                            Some(tid),
                            Some(&shell_hash),
                            Some(&rev),
                            false,
                            Some("内置预设模板的文档快照为只读（不生成无主固定区副本）；如需编辑固定区，请另存为自定义母版或使用「在 Word 中微调固定区」"),
                        );
                    }
                }
            }
            return Ok(FixedZoneTextView {
                target_kind: "library_template".to_string(),
                template_id: Some(tid.to_string()),
                can_edit: false,
                read_only_reason: Some(
                    "内置预设模板不含可自动改写的固定区壳层，请另存为自定义母版或从 Word 导入"
                        .to_string(),
                ),
                ..Default::default()
            });
        }

        if let Some(bytes) = template_pkg::load_dotx_bytes(templates_dir, tid)? {
            let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
            let shell_hash = template_pkg::compute_shell_hash(&shell);
            let rev = template_pkg::compute_template_revision(&bytes);
            return build_fixed_zone_text_view(
                &shell,
                "library_template",
                None,
                Some(tid),
                Some(&shell_hash),
                Some(&rev),
                true,
                None,
            );
        }

        if let Some(od_str) = source_od_path {
            let p = Path::new(od_str);
            if p.is_file() {
                if let Some(od_dotx) = od_format::load_od_template_dotx(p)? {
                    let shell = template_pkg::sanitize_dotx_bytes(&od_dotx)?;
                    let shell_hash = template_pkg::compute_shell_hash(&shell);
                    let rev = template_pkg::compute_template_revision(&od_dotx);
                    return build_fixed_zone_text_view(
                        &shell,
                        "od_readonly",
                        None,
                        Some(tid),
                        Some(&shell_hash),
                        Some(&rev),
                        false,
                        Some("当前文档缺少本地模板库所有权（模板不在当前模板库中）；按规范不生成无主分叉副本，请切换到归属母版或使用「在 Word 中微调固定区」"),
                    );
                }
            }
        }
        return Err(format!("未在模板库中找到母版模板: {tid}"));
    }

    if let Some(file_str) = source_file {
        let (bytes, shell) =
            read_source_file_for_audit(Path::new(file_str), request.zone_selection.as_ref())?;
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let rev = template_pkg::compute_template_revision(&bytes);
        return build_fixed_zone_text_view_with_context(
            &shell,
            "source_file",
            None,
            None,
            Some(&shell_hash),
            Some(&rev),
            false,
            Some("源 Word 草稿会话尚在建立中；会话就绪后即可直接标定固定区字段"),
            Some(&bytes),
            request.zone_selection.as_ref(),
        );
    }

    if let Some(od_str) = source_od_path {
        let p = Path::new(od_str);
        if !p.is_file() {
            return Err(format!("未找到指定的 .od 文档: {od_str}"));
        }
        let od_payload = od_format::read_od_file(p)?;
        let resolved_tid = resolve_od_lookup_id(&od_payload).map(str::to_string);
        if let Some(od_dotx) = od_format::load_od_template_dotx(p)? {
            let shell = template_pkg::sanitize_dotx_bytes(&od_dotx)?;
            let shell_hash = template_pkg::compute_shell_hash(&shell);
            let rev = template_pkg::compute_template_revision(&od_dotx);
            return build_fixed_zone_text_view(
                &shell,
                "od_readonly",
                None,
                resolved_tid.as_deref(),
                Some(&shell_hash),
                Some(&rev),
                false,
                Some("当前仅打开只读 .od 文档快照；按规范不生成无主固定区副本，请在模板库编辑归属母版或使用「在 Word 中微调固定区」"),
            );
        }
        return Ok(FixedZoneTextView {
            target_kind: "od_readonly".to_string(),
            template_id: resolved_tid,
            can_edit: false,
            read_only_reason: Some(
                "当前 .od 文档未包含可编辑固定区模板壳层（纯样式文档）".to_string(),
            ),
            ..Default::default()
        });
    }

    Err("必须提供 sessionId、templateId、sourceFilePath 或 sourceOdPath 之一".to_string())
}

pub(crate) fn apply_fixed_zone_field_rewrites_inner(
    templates_dir: &Path,
    studio_mgr: Option<&TemplateStudioSessionManager>,
    request: ApplyFixedZoneFieldRewritesRequest,
) -> Result<FixedZoneFieldRewriteReport, String> {
    let session_id = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let template_id = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if request.replay.is_some()
        && (session_id.is_none() || template_id.is_some() || !request.ops.is_empty())
    {
        return Err("[INVALID_STUDIO_REPLAY] 历史恢复仅限草稿会话，不能同时提交新操作".to_string());
    }
    if let Some(sid) = session_id {
        let mgr =
            studio_mgr.ok_or_else(|| "Studio 会话管理器未就绪，无法改写草稿固定区".to_string())?;
        let zone = request.zone_selection.as_ref();
        let batches = request
            .replay
            .as_deref()
            .unwrap_or_else(|| std::slice::from_ref(&request.ops));
        if batches.is_empty() && zone.is_none() {
            mgr.clear_rewritten_shell(sid)?;
            let view = FixedZoneTextView {
                target_kind: "studio_session".to_string(),
                session_id: Some(sid.to_string()),
                ..Default::default()
            };
            return Ok(FixedZoneFieldRewriteReport {
                target_kind: view.target_kind.clone(),
                session_id: view.session_id.clone(),
                template_id: None,
                rewritten_count: 0,
                applied_items: Vec::new(),
                shell_hash: String::new(),
                template_revision: None,
                fields: Vec::new(),
                diagnostics: Vec::new(),
                view,
                updated_entry: None,
            });
        }
        // Replay against the immutable source. Do not publish a partial history if any
        // batch or the resulting view fails validation.
        let (mut shell, source_bytes) = if request.replay.is_some() {
            let mode = template_pkg::SlotExtractionRequest::require_zone(zone)?;
            let bytes = mgr.get_source_bytes(sid)?;
            let source = template_pkg::sanitize_source_word_bytes_with_mode(&bytes, mode)?;
            (source, bytes)
        } else {
            mgr.get_shell_for_zone(sid, zone)?
        };
        let mut applied_items = Vec::new();
        for batch in batches {
            let outcome = apply_field_rewrites_to_shell(&shell, batch)?;
            shell = outcome.new_shell;
            applied_items.extend(outcome.applied_items);
        }
        let shell_hash = template_pkg::compute_shell_hash(&shell);
        let view = build_fixed_zone_text_view_with_context(
            &shell,
            "studio_session",
            Some(sid),
            None,
            Some(&shell_hash),
            None,
            true,
            None,
            Some(&source_bytes),
            zone,
        )?;
        if batches.is_empty() {
            mgr.clear_rewritten_shell(sid)?;
        } else {
            mgr.set_rewritten_shell_for_zone(sid, zone, shell)?;
        }
        return Ok(FixedZoneFieldRewriteReport {
            target_kind: "studio_session".to_string(),
            session_id: Some(sid.to_string()),
            template_id: None,
            rewritten_count: applied_items.len(),
            applied_items,
            shell_hash,
            template_revision: None,
            fields: view.fields.clone(),
            diagnostics: view.diagnostics.clone(),
            view,
            updated_entry: None,
        });
    }

    if let Some(tid) = template_id {
        if style_store::is_builtin_style_id(tid) {
            return Err(
                "[BUILTIN_READONLY] 内置预设模板不支持固定区字段改写，请先另存为自定义母版"
                    .to_string(),
            );
        }
        let valid_id = template_pkg::validate_template_id(tid)?;
        return template_pkg::with_template_write_lock(valid_id, || {
            if template_pkg::load_dotx_bytes(templates_dir, valid_id)?.is_none() {
                return Err(format!(
                    "[UNOWNED_OD_READONLY] 模板库中不存在母版 `{valid_id}`，按规范不创建无主固定区副本"
                ));
            }
            let exp_rev = request
                .expected_revision
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    format!(
                        "{} 更新模板库固定区字段必须提供 expectedRevision 乐观锁版本",
                        template_pkg::TEMPLATE_CAS_CONFLICT_CODE
                    )
                })?;
            let old_bytes =
                template_pkg::verify_disk_template_cas(templates_dir, valid_id, Some(exp_rev))?
                    .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?;
            let old_shell = template_pkg::sanitize_dotx_bytes(&old_bytes)?;
            let old_entry = template_pkg::read_dotx_entry_from_bytes(&old_bytes)?;
            let outcome = apply_field_rewrites_to_shell(&old_shell, &request.ops)?;

            let meta = DotxMetadata {
                template_id: old_entry.id.clone(),
                shell_hash: outcome.shell_hash.clone(),
                meta_version: template_pkg::ONEDOC_META_VERSION,
                source_kind: old_entry.source_kind.clone(),
                profile: old_entry.profile.clone(),
                role_map: old_entry.role_map.clone(),
                fonts: old_entry.fonts.clone(),
                double_numbering: old_entry.double_numbering.clone(),
                slot_meta: old_entry.slot_meta.clone(),
                fields: (!outcome.fields.is_empty()).then(|| outcome.fields.clone()),
                diagnostics: (!outcome.diagnostics.is_empty()).then(|| outcome.diagnostics.clone()),
                custom_xml_item_id: outcome.new_shell.existing_item_id.clone(),
                skeleton: old_entry.skeleton.clone(),
                snippets: old_entry.snippets.clone(),
            };
            let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&outcome.new_shell, &meta)?;
            let mut new_entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
            let new_rev = new_entry
                .template_revision
                .clone()
                .unwrap_or_else(|| template_pkg::compute_template_revision(&clean_bytes));
            new_entry.template_revision = Some(new_rev.clone());

            template_pkg::pin_dotx_snapshot(
                templates_dir,
                &old_entry.id,
                &old_entry.shell_hash,
                &old_bytes,
            )?;
            template_pkg::pin_dotx_snapshot(
                templates_dir,
                &new_entry.id,
                &new_entry.shell_hash,
                &clean_bytes,
            )?;
            template_pkg::save_dotx_template(templates_dir, valid_id, &clean_bytes)?;

            let view = build_fixed_zone_text_view(
                &outcome.new_shell,
                "library_template",
                None,
                Some(valid_id),
                Some(&outcome.shell_hash),
                Some(&new_rev),
                true,
                None,
            )?;

            Ok(FixedZoneFieldRewriteReport {
                target_kind: "library_template".to_string(),
                session_id: None,
                template_id: Some(valid_id.to_string()),
                rewritten_count: outcome.applied_items.len(),
                applied_items: outcome.applied_items,
                shell_hash: outcome.shell_hash,
                template_revision: Some(new_rev),
                fields: outcome.fields,
                diagnostics: outcome.diagnostics,
                view,
                updated_entry: Some(new_entry),
            })
        });
    }

    Err(
        "[UNOWNED_OD_READONLY] 仅支持在活跃提取草稿会话或模板库归属母版上改写固定区；按规范不创建无主文档分叉副本，请切换到归属母版或使用「在 Word 中微调固定区」"
            .to_string(),
    )
}

#[tauri::command]
pub async fn inspect_fixed_zone_text_view(
    app: tauri::AppHandle,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: FixedZoneTextViewRequest,
) -> Result<FixedZoneTextView, String> {
    let templates_dir = app_templates_dir(&app)?;
    let mgr = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || {
        inspect_fixed_zone_text_view_inner(&templates_dir, Some(&mgr), request)
    })
    .await
    .map_err(|e| format!("检查固定区文本视图任务失败: {e}"))?
}

#[tauri::command]
pub async fn apply_fixed_zone_field_rewrites(
    app: tauri::AppHandle,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: ApplyFixedZoneFieldRewritesRequest,
) -> Result<FixedZoneFieldRewriteReport, String> {
    let templates_dir = app_templates_dir(&app)?;
    let mgr = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || {
        apply_fixed_zone_field_rewrites_inner(&templates_dir, Some(&mgr), request)
    })
    .await
    .map_err(|e| format!("固定区字段改写任务失败: {e}"))?
}

#[cfg(test)]
#[path = "template_studio_fields_tests.rs"]
mod tests;
