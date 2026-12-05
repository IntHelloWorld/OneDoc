use super::style::{app_templates_dir, resolve_native_shell_for_export};
use crate::docx_inspector::{self, DocxStyleAnalysis};
use crate::docx_patcher::{self, DocxParagraphInfo, DocxPatchOperation, DocxPatchResult};
use crate::models::{DocDocument, ExtractedStyleResult, StyleProfile};
use std::collections::HashMap;
use std::path::Path;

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

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_docx_redline(
    app: tauri::AppHandle,
    base_doc: DocDocument,
    proposed_doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    author: Option<String>,
    od_path: Option<String>,
    native_template_id: Option<String>,
    heading_numbering_mode: Option<String>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app).ok();
    tokio::task::spawn_blocking(move || {
        let od_file = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let native_dotx = resolve_native_shell_for_export(
            templates_dir.as_deref(),
            &style.id,
            native_template_id.as_deref(),
            od_file,
        )?;
        docx_patcher::export_docx_redline_with_shell(
            &base_doc,
            &proposed_doc,
            &style,
            &output_path,
            author,
            od_path,
            native_dotx.as_deref(),
            heading_numbering_mode.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("红线修订导出任务失败: {e}"))?
}

#[tauri::command]
pub async fn extract_docx_style_profile(
    path: String,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    tokio::task::spawn_blocking(move || {
        docx_inspector::extract_docx_style_profile(&path, base_profile)
    })
    .await
    .map_err(|e| format!("提取 DOCX 样式规范任务失败: {e}"))?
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
pub async fn extract_docx_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || docx_inspector::extract_docx_text(&path))
        .await
        .map_err(|e| format!("提取 DOCX 文本任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::compile_docx_to_file;
    use crate::models::{DocBlock, TextRun};
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;

    #[tokio::test]
    async fn test_async_extract_docx_style_profile_and_text_offload() {
        let tmp = TempTestDir::new("onedoc_cmd_docx_async");
        let docx_path = tmp.path().join("sample.docx");
        let style = preset_gov_gbt9704();
        let doc = DocDocument {
            id: "doc-async-inspect".to_string(),
            title: "异步提取验证".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-30T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "第一章 总则".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun {
                        text: "这是异步解析验证正文段落内容。".to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    }],
                    align: None,
                    indent: None,
                },
            ],
        };
        let path_str = docx_path.to_string_lossy().to_string();
        compile_docx_to_file(&doc, &style, &path_str).expect("compile sample docx");

        let extracted_text = extract_docx_text(path_str.clone())
            .await
            .expect("async extract_docx_text should succeed");
        assert!(extracted_text.contains("异步解析验证正文段落内容"));

        let extracted_style = extract_docx_style_profile(path_str, style)
            .await
            .expect("async extract_docx_style_profile should succeed");
        assert!(!extracted_style.profile.id.is_empty());

        let missing =
            extract_docx_text(tmp.path().join("nope.docx").to_string_lossy().to_string()).await;
        assert!(missing.is_err(), "missing docx must propagate error");
    }
}
