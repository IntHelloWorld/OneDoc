use super::style::app_templates_dir;
use crate::docx_inspector::{self, DocxStyleAnalysis};
use crate::docx_patcher;
use crate::models::{DocDocument, ExtractedStyleResult, StyleProfile};
use crate::od_format::resolve_native_shell_for_export;
use crate::render_service::RenderServiceManager;
use std::collections::HashMap;
use std::path::Path;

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
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    heading_numbering_mode: Option<String>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app).ok();
    tokio::task::spawn_blocking(move || {
        let od_file = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let (mut base_doc, mut proposed_doc) = (base_doc, proposed_doc);
        let native_dotx = resolve_native_shell_for_export(
            templates_dir.as_deref(),
            &mut [&mut base_doc, &mut proposed_doc],
            &style,
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            heading_numbering_mode.as_deref(),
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

async fn resolve_word_path_string(
    manager: &RenderServiceManager,
    path: &str,
) -> Result<String, String> {
    let converted = manager.ensure_docx_from_word_file(Path::new(path)).await?;
    Ok(converted.docx_path.to_string_lossy().to_string())
}

async fn extract_docx_style_profile_inner(
    manager: &RenderServiceManager,
    path: String,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    let resolved = resolve_word_path_string(manager, &path).await?;
    tokio::task::spawn_blocking(move || {
        docx_inspector::extract_docx_style_profile(&resolved, base_profile)
    })
    .await
    .map_err(|e| format!("提取 DOCX 样式规范任务失败: {e}"))?
}

#[tauri::command]
pub async fn extract_docx_style_profile(
    app: tauri::AppHandle,
    manager: tauri::State<'_, RenderServiceManager>,
    path: String,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    manager.bind_app_cache_if_unset(&app)?;
    extract_docx_style_profile_inner(&manager, path, base_profile).await
}

async fn analyze_docx_styles_inner(
    manager: &RenderServiceManager,
    path: String,
    base_profile: StyleProfile,
) -> Result<DocxStyleAnalysis, String> {
    let resolved = resolve_word_path_string(manager, &path).await?;
    tokio::task::spawn_blocking(move || {
        docx_inspector::analyze_docx_styles(&resolved, base_profile)
    })
    .await
    .map_err(|e| format!("DOCX 样式分析任务失败: {e}"))?
}

#[tauri::command]
pub async fn analyze_docx_styles(
    app: tauri::AppHandle,
    manager: tauri::State<'_, RenderServiceManager>,
    path: String,
    base_profile: StyleProfile,
) -> Result<DocxStyleAnalysis, String> {
    manager.bind_app_cache_if_unset(&app)?;
    analyze_docx_styles_inner(&manager, path, base_profile).await
}

#[tauri::command]
pub fn apply_role_mapping_to_profile(
    analysis: DocxStyleAnalysis,
    mapping: HashMap<String, String>,
) -> StyleProfile {
    docx_inspector::apply_role_mapping_to_profile(&analysis, &mapping)
}

#[derive(Debug, serde::Serialize)]
pub struct DocxConversion {
    document: DocDocument,
    warnings: Vec<String>,
}

async fn import_docx_to_ast_with_mapping_inner(
    manager: &RenderServiceManager,
    path: String,
    style_profile_id: String,
    role_overrides: Option<HashMap<String, String>>,
) -> Result<DocxConversion, String> {
    let resolved = resolve_word_path_string(manager, &path).await?;
    tokio::task::spawn_blocking(move || {
        docx_inspector::import_docx_for_conversion(
            &resolved,
            &style_profile_id,
            role_overrides.as_ref(),
        )
        .map(|(document, warnings)| DocxConversion { document, warnings })
    })
    .await
    .map_err(|e| format!("带角色映射导入 DOCX 任务失败: {e}"))?
}

#[tauri::command]
pub async fn import_docx_to_ast_with_mapping(
    app: tauri::AppHandle,
    manager: tauri::State<'_, RenderServiceManager>,
    path: String,
    style_profile_id: String,
    role_overrides: Option<HashMap<String, String>>,
) -> Result<DocxConversion, String> {
    manager.bind_app_cache_if_unset(&app)?;
    import_docx_to_ast_with_mapping_inner(&manager, path, style_profile_id, role_overrides).await
}

async fn extract_docx_text_inner(
    manager: &RenderServiceManager,
    path: String,
) -> Result<String, String> {
    let path = tokio::task::spawn_blocking(move || crate::workspace::reference_path(&path))
        .await
        .map_err(|e| format!("检查 Word 参考文件失败: {e}"))??;
    let resolved = resolve_word_path_string(manager, &path).await?;
    tokio::task::spawn_blocking(move || docx_inspector::extract_docx_text(&resolved))
        .await
        .map_err(|e| format!("提取 DOCX 文本任务失败: {e}"))?
}

#[tauri::command]
pub async fn extract_docx_text(
    app: tauri::AppHandle,
    manager: tauri::State<'_, RenderServiceManager>,
    path: String,
) -> Result<String, String> {
    manager.bind_app_cache_if_unset(&app)?;
    extract_docx_text_inner(&manager, path).await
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
            fields: None,
            updated_at: "2026-11-30T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "第一章 总则".to_string(),
                    num_prefix: None,
                    runs: None,
                    layout_ref: None,
                    numbered: None,
                },
                DocBlock::Paragraph {
                    artwork: None,
                    id: "p1".to_string(),
                    layout_ref: None,
                    runs: vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "这是异步解析验证正文段落内容。".to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    }],
                    align: None,
                    indent: None,
                },
            ],
        };
        let manager = RenderServiceManager::default();
        let path_str = docx_path.to_string_lossy().to_string();
        compile_docx_to_file(&doc, &style, &path_str).expect("compile sample docx");

        let extracted_text = extract_docx_text_inner(&manager, path_str.clone())
            .await
            .expect("async extract_docx_text should succeed");
        assert!(extracted_text.contains("异步解析验证正文段落内容"));

        let proof_dir = tmp.path().join("com.onedoc.desktop/studio-sessions/active");
        std::fs::create_dir_all(&proof_dir).unwrap();
        let proof = proof_dir.join("normalized-source.docx");
        std::fs::copy(&docx_path, &proof).unwrap();
        assert!(
            extract_docx_text_inner(&manager, proof.to_string_lossy().into_owned())
                .await
                .is_err()
        );

        let extracted_style = extract_docx_style_profile_inner(&manager, path_str, style)
            .await
            .expect("async extract_docx_style_profile should succeed");
        assert!(!extracted_style.profile.id.is_empty());

        let missing = extract_docx_text_inner(
            &manager,
            tmp.path().join("nope.docx").to_string_lossy().to_string(),
        )
        .await;
        assert!(missing.is_err(), "missing docx must propagate error");

        // ZIP-disguised .doc must route through extract_docx_text, analyze_docx_styles, and import_docx_to_ast_with_mapping.
        let disguised_doc = tmp.path().join("disguised.doc");
        std::fs::copy(&docx_path, &disguised_doc).unwrap();
        let disguised_str = disguised_doc.to_string_lossy().to_string();

        let doc_text = extract_docx_text_inner(&manager, disguised_str.clone())
            .await
            .expect("extract_docx_text should support ZIP-disguised .doc");
        assert!(doc_text.contains("异步解析验证正文段落内容"));

        let doc_analysis =
            analyze_docx_styles_inner(&manager, disguised_str.clone(), preset_gov_gbt9704())
                .await
                .expect("analyze_docx_styles should support ZIP-disguised .doc");
        assert!(!doc_analysis.clusters.is_empty());

        let imported = import_docx_to_ast_with_mapping_inner(
            &manager,
            disguised_str,
            "gov-gbt9704".to_string(),
            None,
        )
        .await
        .expect("import_docx_to_ast_with_mapping should support ZIP-disguised .doc");
        assert!(!imported.document.blocks.is_empty());
        assert!(imported.warnings.is_empty());

        // OLE2 .docx must still be rejected as [ENCRYPTED_DOCX].
        let enc_docx = tmp.path().join("locked.docx");
        std::fs::write(&enc_docx, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).unwrap();
        let enc_err = extract_docx_text_inner(&manager, enc_docx.to_string_lossy().to_string())
            .await
            .unwrap_err();
        assert!(enc_err.contains("[ENCRYPTED_DOCX]"));
    }
}
