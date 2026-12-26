use crate::render_service::{
    CancelRenderResult, RenderDocxPdfRequest, RenderDocxPdfResult, RenderEnginesStatus,
    RenderServiceManager,
};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn render_docx_pdf(
    app: AppHandle,
    manager: State<'_, RenderServiceManager>,
    request: RenderDocxPdfRequest,
) -> Result<RenderDocxPdfResult, String> {
    manager.bind_app_cache_if_unset(&app)?;
    manager.bind_app_templates_dir_if_unset(&app)?;
    manager.bind_app_progress_emitter(&app);
    manager.render_docx_pdf(request).await
}

#[tauri::command]
pub async fn cancel_render(
    manager: State<'_, RenderServiceManager>,
    studio: State<'_, crate::render_service::TemplateStudioSessionManager>,
    doc_key: String,
    request_id: Option<u64>,
) -> Result<CancelRenderResult, String> {
    studio.cancel_render(&manager, &doc_key, request_id)
}

#[tauri::command]
pub async fn get_render_engines(
    manager: State<'_, RenderServiceManager>,
) -> Result<RenderEnginesStatus, String> {
    let mgr = manager.inner().clone();
    tokio::task::spawn_blocking(move || mgr.get_render_engines())
        .await
        .map_err(|e| format!("检测真值渲染引擎任务失败: {e}"))
}
