use crate::font_checker::{self, FontCheckResult};
use crate::models::{DocDocument, StyleProfile};
use crate::pdf_exporter::{self, PdfExportResult};
use crate::{common, docx_compiler, od_format, pdf_reader};
use std::path::Path;

#[tauri::command]
pub async fn export_docx(
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    od_path: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let assets_map = match od_path.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(p) if Path::new(p).is_file() => Some(od_format::load_od_assets_map(Path::new(p))?),
            _ => None,
        };
        docx_compiler::compile_docx_to_file_with_assets(
            &doc,
            &style,
            &output_path,
            workspace_root
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(Path::new),
            assets_map.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("DOCX 导出任务失败: {e}"))?
}

#[tauri::command]
pub async fn export_pdf(
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
) -> Result<PdfExportResult, String> {
    tokio::task::spawn_blocking(move || {
        pdf_exporter::export_pdf(
            &doc,
            &style,
            output_path,
            workspace_root,
            html_content,
            od_path,
        )
    })
    .await
    .map_err(|e| format!("PDF 导出任务失败: {e}"))?
}

#[tauri::command]
pub async fn check_installed_fonts(fonts: Vec<String>) -> Result<Vec<FontCheckResult>, String> {
    tokio::task::spawn_blocking(move || font_checker::check_installed_fonts(fonts))
        .await
        .map_err(|e| format!("字体检测任务失败: {e}"))?
}

#[tauri::command]
pub async fn extract_pdf_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || pdf_reader::extract_pdf_text(&path))
        .await
        .map_err(|e| format!("PDF 解析任务失败: {e}"))?
}

fn validate_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Ok(trimmed)
    } else {
        Err("仅允许在系统浏览器中打开 http:// 或 https:// 链接".to_string())
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let clean = validate_external_url(&url)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:ONEDOC_OPEN_URL",
            ])
            .env("ONEDOC_OPEN_URL", clean)
            .creation_flags(common::fs_io::CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("无法拉起系统浏览器: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法拉起系统浏览器: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法拉起系统浏览器: {e}"))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DocBlock, TextRun};
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;

    #[test]
    fn test_validate_external_url() {
        assert!(validate_external_url("https://claude.ai/oauth/authorize?a=1&b=2").is_ok());
        assert!(validate_external_url("http://127.0.0.1:53692/callback").is_ok());
        assert!(validate_external_url("file:///C:/Windows/System32").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
    }

    #[tokio::test]
    async fn test_async_export_docx_offloads_to_blocking_pool() {
        let tmp = TempTestDir::new("onedoc_cmd_export_docx_async");
        let out_docx = tmp.path().join("exported.docx");
        let style = preset_gov_gbt9704();
        let doc = DocDocument {
            id: "doc-async-export".to_string(),
            title: "异步导出验证".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-30T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun {
                    text: "异步编译导出正文".to_string(),
                    bold: None,
                    italic: None,
                    underline: None,
                    code: None,
                    color: None,
                }],
                align: None,
                indent: None,
            }],
        };

        let result_path = export_docx(
            doc,
            style,
            out_docx.to_string_lossy().to_string(),
            Some(tmp.path().to_string_lossy().to_string()),
            None,
        )
        .await
        .expect("async export_docx should succeed");
        assert!(Path::new(&result_path).is_file());
    }
}
