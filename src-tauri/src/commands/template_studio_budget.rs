use std::path::Path;

use super::style::app_templates_dir;
use super::template_studio::helpers::read_source_file_for_audit;
use super::template_studio::resolve_word_source_path_if_legacy;
use crate::docx_compiler;
use crate::models::{BuiltinExemplarInfo, OdtplNetBudgetReport, OdtplNetBudgetRequest};
use crate::render_service::{RenderServiceManager, TemplateStudioSessionManager};
use crate::style_store;
use crate::style_store::presets::builtin_style_profile;
use crate::template_pkg;
use tauri::{AppHandle, Manager, State};

pub(crate) fn estimate_studio_net_budget_inner(
    templates_dir: &Path,
    studio_mgr: Option<&TemplateStudioSessionManager>,
    request: OdtplNetBudgetRequest,
) -> Result<OdtplNetBudgetReport, String> {
    let shell = if let Some((sid, rev)) = super::template_studio_fields::session_target(
        request.session_id.as_deref(),
        request.expected_field_revision,
        request.template_id.is_some() || request.source_file_path.is_some(),
    )? {
        let mgr = studio_mgr.ok_or("Studio 会话管理器不可用，无法通过 sessionId 估算净体积")?;
        mgr.with_fields(sid, rev, |fields| {
            fields.current(request.zone_selection.as_ref())
        })?
    } else if request.template_id.is_some()
        && (request.source_file_path.is_some() || request.zone_selection.is_some())
    {
        return Err("模板库净体积估算不接受 Word 原文和正文范围".into());
    } else if let Some(src_path) = request
        .source_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        read_source_file_for_audit(Path::new(src_path), request.zone_selection.as_ref())?.1
    } else if let Some(tid) = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let valid_id = template_pkg::validate_template_id(tid)?;
        let bytes = if style_store::is_builtin_style_id(valid_id) {
            let profile = builtin_style_profile(valid_id)
                .ok_or_else(|| format!("未找到内置模板预置: {valid_id}"))?;
            let seed = docx_compiler::build_builtin_shell_seed(&profile)?;
            template_pkg::build_builtin_dotx_from_parts(seed, "builtin_preset", None)?
        } else {
            template_pkg::load_dotx_bytes(templates_dir, valid_id)?
                .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?
        };
        template_pkg::sanitize_dotx_bytes(&bytes)?
    } else {
        return Err(
            "估算净模板体积预算需要提供 sessionId、sourceFilePath 或 templateId".to_string(),
        );
    };

    Ok(template_pkg::estimate_odtpl_net_budget(
        &shell,
        request.skeleton.as_ref(),
    ))
}

#[tauri::command]
pub async fn estimate_studio_net_budget(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    studio_mgr: State<'_, TemplateStudioSessionManager>,
    mut request: OdtplNetBudgetRequest,
) -> Result<OdtplNetBudgetReport, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    if let (None, Some(src_path)) = (
        request.session_id.as_ref(),
        request.source_file_path.as_ref(),
    ) {
        if let Some(converted) = resolve_word_source_path_if_legacy(&render_mgr, src_path).await? {
            request.source_file_path = Some(converted.to_string_lossy().to_string());
        }
    }
    let templates_dir = app_templates_dir(&app)?;
    let mgr_owned = studio_mgr.inner().clone();
    tokio::task::spawn_blocking(move || {
        estimate_studio_net_budget_inner(&templates_dir, Some(&mgr_owned), request)
    })
    .await
    .map_err(|e| format!("估算净模板预算任务失败: {e}"))?
}

pub(crate) fn prepare_builtin_exemplar_docx_inner(
    app_data_dir: &Path,
    preset_id: &str,
) -> Result<BuiltinExemplarInfo, String> {
    docx_compiler::ensure_builtin_exemplar_docx(app_data_dir, preset_id)
}

#[tauri::command]
pub async fn prepare_builtin_exemplar_docx(
    app: AppHandle,
    preset_id: String,
) -> Result<BuiltinExemplarInfo, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    tokio::task::spawn_blocking(move || {
        prepare_builtin_exemplar_docx_inner(&app_data_dir, &preset_id)
    })
    .await
    .map_err(|e| format!("生成内置模板示例文档失败: {e}"))?
}

#[cfg(test)]
#[path = "template_studio_e11_tests.rs"]
mod tests;
