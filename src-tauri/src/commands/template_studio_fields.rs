use std::path::Path;
use tauri::State;

use super::style::app_templates_dir;
use super::template_studio::helpers::{read_source_file_for_audit, resolve_od_lookup_id};
use crate::models::{
    ApplyFixedZoneFieldRewritesRequest, FixedZoneFieldRewriteReport, FixedZoneTextView,
    FixedZoneTextViewRequest, StudioZoneSelection,
};
use crate::od_format;
use crate::render_service::{StudioFields, TemplateStudioSessionManager};
use crate::style_store;
use crate::template_pkg;
use crate::template_pkg::field_rewriter::apply_field_rewrites_to_shell;
use crate::template_pkg::fixed_zone_view::{
    build_fixed_zone_text_view, build_fixed_zone_text_view_with_context,
};

/// Only the session is authoritative for a draft. A disk target or revision
/// must never be silently preferred over a mismatched session (or vice versa).
pub(super) fn session_target(
    session_id: Option<&str>,
    field_revision: Option<u64>,
    other_target: bool,
) -> Result<Option<(&str, u64)>, String> {
    match (session_id, field_revision) {
        (None, None) => Ok(None),
        (Some(id), Some(rev)) if !other_target && !id.trim().is_empty() => Ok(Some((id, rev))),
        _ => Err("请单独提供有效的 sessionId 和 expectedFieldRevision，不能混用其他来源".into()),
    }
}

fn session_view(
    fields: &StudioFields,
    zone: Option<&StudioZoneSelection>,
    shell: &template_pkg::SanitizedDotxShell,
) -> Result<FixedZoneTextView, String> {
    let library = fields.library.as_ref().map(|source| &source.info);
    let mut view = build_fixed_zone_text_view_with_context(
        shell,
        "studio_session",
        Some(&fields.session_id),
        library.map(|info| info.template_id.as_str()),
        Some(&template_pkg::compute_shell_hash(shell)),
        library.map(|info| info.template_revision.as_str()),
        true,
        None,
        library.is_none().then_some(fields.bytes.as_slice()),
        zone,
    )?;
    view.field_revision = Some(fields.revision);
    Ok(view)
}

pub(crate) fn inspect_fixed_zone_text_view_inner(
    templates_dir: &Path,
    studio_mgr: Option<&TemplateStudioSessionManager>,
    request: FixedZoneTextViewRequest,
) -> Result<FixedZoneTextView, String> {
    let zone = request.zone_selection.as_ref();
    let target_count = [
        request.template_id.is_some(),
        request.source_od_path.is_some(),
        request.source_file_path.is_some(),
    ]
    .into_iter()
    .filter(|&present| present)
    .count();
    if let Some((sid, rev)) = session_target(
        request.session_id.as_deref(),
        request.expected_field_revision,
        target_count != 0
            || request.expected_revision.is_some()
            || request.expected_shell_hash.is_some(),
    )? {
        let mgr = studio_mgr.ok_or("Studio 会话管理器未就绪，无法读取草稿固定区视图")?;
        return mgr.with_fields(sid, rev, |fields| {
            let (shell, has_ops) = fields.inspect(zone)?;
            let mut view = session_view(fields, zone, &shell)?;
            if has_ops {
                view.source_paragraphs =
                    Some(session_view(fields, zone, &fields.original(zone)?)?.paragraphs);
            }
            Ok(view)
        });
    }
    if target_count != 1 || (zone.is_some() && request.source_file_path.is_none()) {
        return Err("请只指定一个固定区来源，正文范围仅适用于 Word 原文".into());
    }
    let view = read_only_view(templates_dir, &request)?;
    if (request.expected_revision.is_some() && request.expected_revision != view.template_revision)
        || (request.expected_shell_hash.is_some() && request.expected_shell_hash != view.shell_hash)
    {
        return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
    }
    Ok(view)
}

fn read_only_view(
    templates_dir: &Path,
    request: &FixedZoneTextViewRequest,
) -> Result<FixedZoneTextView, String> {
    if let Some(tid) = request.template_id.as_deref() {
        template_pkg::validate_template_id(tid)?;
        if style_store::is_builtin_style_id(tid) {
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

        let bytes = template_pkg::load_dotx_bytes(templates_dir, tid)?
            .ok_or_else(|| format!("未在模板库中找到母版模板: {tid}"))?;
        let (mut shell, entry) = template_pkg::validate_managed_odtpl_bytes(&bytes)?;
        if entry.id != tid {
            return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        if let Some(fields) = entry.fields {
            shell.fields = fields;
        }
        return build_fixed_zone_text_view(
            &shell,
            "library_template",
            None,
            Some(tid),
            Some(&entry.shell_hash),
            entry.template_revision.as_deref(),
            false,
            Some("请在库模板草稿会话中编辑填写项"),
        );
    }

    if let Some(file_str) = request.source_file_path.as_deref() {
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

    if let Some(od_str) = request.source_od_path.as_deref() {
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
    mgr: &TemplateStudioSessionManager,
    request: ApplyFixedZoneFieldRewritesRequest,
) -> Result<FixedZoneFieldRewriteReport, String> {
    let zone = request.zone_selection.as_ref();
    let has_ops = !request.ops.is_empty();
    let reset = !has_ops && request.labels.is_empty();
    mgr.with_fields(
        &request.session_id,
        request.expected_field_revision,
        |fields| {
            let (mut view, shell, applied_items) = if reset
                && fields.library.is_none()
                && zone.is_none()
            {
                (
                    FixedZoneTextView {
                        target_kind: "studio_session".into(),
                        session_id: Some(fields.session_id.clone()),
                        read_only_reason: Some("请先手动选择正文范围".into()),
                        ..Default::default()
                    },
                    None,
                    Vec::new(),
                )
            } else {
                // Every operation addresses the unedited text. Never use a token's
                // projected offset to infer an original paragraph or a private literal.
                let original = fields.original(zone)?;
                let source_view = session_view(fields, zone, &original)?;
                if reset {
                    (source_view, None, Vec::new())
                } else {
                    for op in &request.ops {
                        let source = source_view
                            .paragraphs
                            .iter()
                            .find(|p| p.part == op.part && p.para_index == op.para_index)
                            .ok_or("目标段落不在固定区，请重新选择")?;
                        if op.source_child_idx != source.source_child_idx {
                            return Err("填写项原文位置已改变，请重新选择固定段落或表格".into());
                        }
                    }
                    let outcome =
                        apply_field_rewrites_to_shell(&original, &request.ops, &request.labels)?;
                    let mut next = session_view(fields, zone, &outcome.new_shell)?;
                    if has_ops {
                        next.source_paragraphs = Some(source_view.paragraphs);
                    }
                    (next, Some(outcome.new_shell), outcome.applied_items)
                }
            };
            let shell_hash = view.shell_hash.clone().unwrap_or_default();
            view.field_revision =
                Some(mgr.publish_fields(fields, zone.cloned(), shell, has_ops)?);
            Ok(FixedZoneFieldRewriteReport {
                target_kind: view.target_kind.clone(),
                session_id: view.session_id.clone(),
                template_id: view.template_id.clone(),
                rewritten_count: applied_items.len(),
                applied_items,
                shell_hash,
                template_revision: view.template_revision.clone(),
                fields: view.fields.clone(),
                diagnostics: view.diagnostics.clone(),
                view,
            })
        },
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
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    request: ApplyFixedZoneFieldRewritesRequest,
) -> Result<FixedZoneFieldRewriteReport, String> {
    let mgr = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || apply_fixed_zone_field_rewrites_inner(&mgr, request))
        .await
        .map_err(|e| format!("固定区字段改写任务失败: {e}"))?
}

#[cfg(test)]
#[path = "template_studio_fields_tests.rs"]
mod tests;
