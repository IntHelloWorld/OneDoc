use crate::docx_inspector::{self, DocxStyleAnalysis};
use crate::docx_patcher::{self, DocxParagraphInfo, DocxPatchOperation, DocxPatchResult};
use crate::models::{DocDocument, ExtractedStyleResult, StyleProfile};
use std::collections::HashMap;

#[tauri::command]
pub async fn inspect_docx_paragraphs(path: String) -> Result<Vec<DocxParagraphInfo>, String> {
    tokio::task::spawn_blocking(move || docx_patcher::inspect_docx_paragraphs(&path))
        .await
        .map_err(|e| format!("解析 DOCX 段落任务失败: {e}"))?
}

#[tauri::command]
pub async fn patch_docx(
    source_path: String,
    output_path: String,
    operations: Vec<DocxPatchOperation>,
    author: Option<String>,
) -> Result<DocxPatchResult, String> {
    tokio::task::spawn_blocking(move || {
        docx_patcher::patch_docx(&source_path, &output_path, operations, author)
    })
    .await
    .map_err(|e| format!("DOCX 修订任务失败: {e}"))?
}

#[tauri::command]
pub async fn export_docx_redline(
    base_doc: DocDocument,
    proposed_doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    author: Option<String>,
    od_path: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        docx_patcher::export_docx_redline(
            &base_doc,
            &proposed_doc,
            &style,
            &output_path,
            author,
            od_path,
        )
    })
    .await
    .map_err(|e| format!("红线修订导出任务失败: {e}"))?
}

#[tauri::command]
pub fn extract_docx_style_profile(
    path: String,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    docx_inspector::extract_docx_style_profile(&path, base_profile)
}

#[tauri::command]
pub async fn analyze_docx_styles(
    path: String,
    base_profile: StyleProfile,
) -> Result<DocxStyleAnalysis, String> {
    tokio::task::spawn_blocking(move || docx_inspector::analyze_docx_styles(&path, base_profile))
        .await
        .map_err(|e| format!("DOCX 样式分析任务失败: {e}"))?
}

#[tauri::command]
pub fn apply_role_mapping_to_profile(
    analysis: DocxStyleAnalysis,
    mapping: HashMap<String, String>,
) -> StyleProfile {
    docx_inspector::apply_role_mapping_to_profile(&analysis, &mapping)
}

#[tauri::command]
pub async fn import_docx_to_ast_with_mapping(
    path: String,
    style_profile_id: String,
    role_overrides: Option<HashMap<String, String>>,
) -> Result<DocDocument, String> {
    tokio::task::spawn_blocking(move || {
        docx_inspector::import_docx_to_ast_with_mapping(
            &path,
            &style_profile_id,
            role_overrides.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("带角色映射导入 DOCX 任务失败: {e}"))?
}

#[tauri::command]
pub fn extract_docx_text(path: String) -> Result<String, String> {
    docx_inspector::extract_docx_text(&path)
}
