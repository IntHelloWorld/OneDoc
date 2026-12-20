use super::style::app_templates_dir;
use crate::font_checker::{self, FontCheckResult};
use crate::models::{DocDocument, FieldCacheHints, StyleProfile};
use crate::od_format::resolve_native_shell_for_export;
use crate::pdf_exporter::{self, PdfExportResult};
use crate::render_service::{RenderServiceManager, TocConvergenceSource};
use crate::{common, docx_compiler, od_format, pdf_reader};
use std::path::Path;

#[allow(clippy::too_many_arguments)]
async fn export_docx_inner_with_hints(
    templates_dir: Option<std::path::PathBuf>,
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    od_path: Option<String>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    heading_numbering_mode: Option<String>,
    field_cache_hints: Option<FieldCacheHints>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let od_file = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let assets_map = match od_file {
            Some(p) if p.is_file() => Some(od_format::load_od_assets_map(p)?),
            _ => None,
        };
        let ws_root = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(Path::new);
        let mut doc = doc;
        let native_dotx = resolve_native_shell_for_export(
            templates_dir.as_deref(),
            &mut [&mut doc],
            &style,
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            heading_numbering_mode.as_deref(),
            od_file,
        )?;
        if let Some(dotx_bytes) = native_dotx {
            let doc_fields = doc.fields.as_ref().filter(|m| !m.is_empty());
            let opts = docx_compiler::NativeShellCompileOptions {
                heading_numbering_override: heading_numbering_mode.as_deref(),
                field_values: doc_fields,
                field_output_mode: docx_compiler::FieldOutputMode::NativeDocProperty,
                compression: zip::CompressionMethod::Deflated,
                bookmark_mode: docx_compiler::BookmarkInjectionMode::Disabled,
                field_cache_hints: field_cache_hints.as_ref(),
            };
            docx_compiler::compile_docx_to_file_with_native_shell_and_options(
                &doc,
                &style,
                &output_path,
                &dotx_bytes,
                ws_root,
                assets_map.as_ref(),
                &opts,
            )
        } else {
            let opts = docx_compiler::BuiltinCompileOptions {
                compression: zip::CompressionMethod::Deflated,
                bookmark_mode: docx_compiler::BookmarkInjectionMode::Disabled,
                field_cache_hints: field_cache_hints.as_ref(),
            };
            docx_compiler::compile_docx_to_file_with_options(
                &doc,
                &style,
                &output_path,
                ws_root,
                assets_map.as_ref(),
                &opts,
            )
        }
    })
    .await
    .map_err(|e| format!("DOCX 导出任务失败: {e}"))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_docx(
    app: tauri::AppHandle,
    render_mgr: tauri::State<'_, RenderServiceManager>,
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    od_path: Option<String>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    heading_numbering_mode: Option<String>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app).ok();
    let _ = render_mgr.bind_app_cache_if_unset(&app);
    let _ = render_mgr.bind_app_templates_dir_if_unset(&app);
    let hints = render_mgr
        .converge_toc_hints_for_export(
            &doc,
            &style,
            TocConvergenceSource {
                workspace_root: workspace_root.as_deref(),
                od_path: od_path.as_deref(),
                native_template_id: native_template_id.as_deref(),
                native_shell_hash: native_shell_hash.as_deref(),
                native_template_revision: native_template_revision.as_deref(),
                heading_numbering_mode: heading_numbering_mode.as_deref(),
            },
        )
        .await;
    export_docx_inner_with_hints(
        templates_dir,
        doc,
        style,
        output_path,
        workspace_root,
        od_path,
        native_template_id,
        native_shell_hash,
        native_template_revision,
        heading_numbering_mode,
        hints,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_pdf(
    app: tauri::AppHandle,
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    heading_numbering_mode: Option<String>,
) -> Result<PdfExportResult, String> {
    let templates_dir = app_templates_dir(&app).ok();
    tokio::task::spawn_blocking(move || {
        let od_file = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let mut doc = doc;
        // A caller's HTML has not been bound to the checked writing snapshot.
        let html_content = html_content.filter(|_| !doc.blocks.iter().any(|b| b.has_field_refs()));
        let native_dotx = resolve_native_shell_for_export(
            templates_dir.as_deref(),
            &mut [&mut doc],
            &style,
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            heading_numbering_mode.as_deref(),
            od_file,
        )?;
        pdf_exporter::export_pdf_with_shell(
            &doc,
            &style,
            output_path,
            workspace_root,
            html_content,
            od_path,
            native_dotx.as_deref(),
            heading_numbering_mode.as_deref(),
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

fn validate_local_open_path(path: &str) -> Result<&Path, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return Err("安全限制：禁止通过系统默认程序打开 UNC 网络共享路径".to_string());
    }
    let p = Path::new(trimmed);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "docx" | "doc" | "dotx" | "pdf" | "od") {
        return Err(
            "仅支持通过系统关联程序打开 .docx / .doc / .dotx / .pdf / .od 文档文件".to_string(),
        );
    }
    if !p.is_file() {
        return Err(format!("目标文件不存在或不是常规文件: {trimmed}"));
    }
    Ok(p)
}

fn launch_local_file_with_app(
    clean: &Path,
    engine: crate::render_service::RenderEngineKind,
) -> Result<(), String> {
    let clean_path = common::fs_io::strip_verbatim_prefix(clean);

    #[cfg(target_os = "windows")]
    {
        let exe = crate::render_service::resolve_engine_executable(engine)
            .ok_or_else(|| format!("未找到已安装的 {} 可执行文件", engine.display_name()))?;
        std::process::Command::new(&exe)
            .arg(&clean_path)
            .spawn()
            .map_err(|e| format!("无法使用 {} 打开文件: {e}", engine.display_name()))?;
    }

    #[cfg(target_os = "macos")]
    {
        let app_name = match engine {
            crate::render_service::RenderEngineKind::Word => "Microsoft Word",
            crate::render_service::RenderEngineKind::Wps => "wpsoffice",
            crate::render_service::RenderEngineKind::LibreOffice => "LibreOffice",
        };
        std::process::Command::new("open")
            .args(["-a", app_name])
            .arg(&clean_path)
            .spawn()
            .map_err(|e| format!("无法使用 {} 打开文件: {e}", engine.display_name()))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let exe = crate::render_service::resolve_engine_executable(engine)
            .ok_or_else(|| format!("未找到已安装的 {} 可执行文件", engine.display_name()))?;
        std::process::Command::new(&exe)
            .arg(&clean_path)
            .spawn()
            .map_err(|e| format!("无法使用 {} 打开文件: {e}", engine.display_name()))?;
    }

    Ok(())
}

#[tauri::command]
pub fn open_local_file(
    path: String,
    app: Option<crate::render_service::RenderEngineKind>,
) -> Result<(), String> {
    let clean = validate_local_open_path(&path)?;
    if let Some(engine) = app {
        return launch_local_file_with_app(clean, engine);
    }

    #[cfg(target_os = "windows")]
    {
        common::fs_io::hidden_program("powershell")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:ONEDOC_OPEN_PATH",
            ])
            .env("ONEDOC_OPEN_PATH", clean.as_os_str())
            .spawn()
            .map_err(|e| format!("无法调用系统关联程序打开文件: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法调用系统关联程序打开文件: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("无法调用系统关联程序打开文件: {e}"))?;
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

    #[test]
    fn test_validate_local_open_path() {
        let tmp = TempTestDir::new("onedoc_cmd_open_local_file");
        let docx_path = tmp.path().join("sample.DOCX");
        let doc_path = tmp.path().join("legacy.doc");
        let pdf_path = tmp.path().join("sample.pdf");
        let exe_path = tmp.path().join("payload.exe");
        let ps1_path = tmp.path().join("script.ps1");
        std::fs::write(&docx_path, b"PK\x03\x04").unwrap();
        std::fs::write(&doc_path, b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1").unwrap();
        std::fs::write(&pdf_path, b"%PDF-1.7").unwrap();
        std::fs::write(&exe_path, b"MZ").unwrap();
        std::fs::write(&ps1_path, b"echo hi").unwrap();

        assert!(validate_local_open_path("").is_err());
        assert!(validate_local_open_path(r"\\fileserver\share\doc.docx").is_err());
        assert!(validate_local_open_path("//fileserver/share/doc.docx").is_err());
        assert!(
            validate_local_open_path(&tmp.path().join("missing.docx").to_string_lossy()).is_err()
        );
        assert!(validate_local_open_path(&exe_path.to_string_lossy()).is_err());
        assert!(validate_local_open_path(&ps1_path.to_string_lossy()).is_err());
        assert!(validate_local_open_path(&docx_path.to_string_lossy()).is_ok());
        assert!(validate_local_open_path(&doc_path.to_string_lossy()).is_ok());
        assert!(validate_local_open_path(&pdf_path.to_string_lossy()).is_ok());

        assert!(open_local_file(
            "".to_string(),
            Some(crate::render_service::RenderEngineKind::Word)
        )
        .is_err());
        assert!(open_local_file(
            r"\\fileserver\share\doc.docx".to_string(),
            Some(crate::render_service::RenderEngineKind::Wps)
        )
        .is_err());
        assert!(open_local_file(
            exe_path.to_string_lossy().to_string(),
            Some(crate::render_service::RenderEngineKind::LibreOffice)
        )
        .is_err());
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
            fields: None,
            updated_at: "2026-11-30T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun {
                    field_ref: None,
                    math: None,
                    text: "异步编译导出正文".to_string(),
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
            }],
        };

        let result_path = export_docx_inner_with_hints(
            None,
            doc,
            style,
            out_docx.to_string_lossy().to_string(),
            Some(tmp.path().to_string_lossy().to_string()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("async export_docx should succeed");
        assert!(Path::new(&result_path).is_file());
    }

    #[tokio::test]
    async fn test_export_docx_with_converged_hints_deterministic_sha256_and_zero_od_bookmarks() {
        use crate::docx_compiler::is_onedoc_block_bookmark_name;
        use std::collections::BTreeMap;
        use std::io::Read;
        use zip::ZipArchive;

        let tmp = TempTestDir::new("onedoc_cmd_export_toc_hints");
        let out_a = tmp.path().join("out_a.docx");
        let out_b = tmp.path().join("out_b.docx");
        let style = preset_gov_gbt9704();
        let doc = DocDocument {
            id: "doc-toc-export".to_string(),
            title: "收敛导出确定性验证".to_string(),
            style_profile_id: style.id.clone(),
            fields: None,
            updated_at: "2026-12-07T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("目录".to_string()),
                    max_level: Some(3),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "第一章 背景".to_string(),
                    num_prefix: None,
                    runs: None,
                    layout_ref: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h2".to_string(),
                    level: 2,
                    text: "1.1 目标".to_string(),
                    num_prefix: None,
                    runs: None,
                    layout_ref: None,
                    numbered: None,
                },
            ],
        };
        let mut heading_pages = BTreeMap::new();
        heading_pages.insert("h1".to_string(), 2);
        heading_pages.insert("h2".to_string(), 4);
        let hints = FieldCacheHints {
            heading_pages,
            total_pages: Some(4),
            converged: true,
        };

        export_docx_inner_with_hints(
            None,
            doc.clone(),
            style.clone(),
            out_a.to_string_lossy().to_string(),
            None,
            None,
            None,
            None,
            None,
            None,
            Some(hints.clone()),
        )
        .await
        .expect("export A");
        export_docx_inner_with_hints(
            None,
            doc,
            style,
            out_b.to_string_lossy().to_string(),
            None,
            None,
            None,
            None,
            None,
            None,
            Some(hints),
        )
        .await
        .expect("export B");

        let bytes_a = std::fs::read(&out_a).unwrap();
        let bytes_b = std::fs::read(&out_b).unwrap();
        assert_eq!(
            common::crypto::sha256_hex(&bytes_a),
            common::crypto::sha256_hex(&bytes_b),
            "repeated deterministic pure-Rust exports must stay byte-identical"
        );

        let mut zip = ZipArchive::new(std::io::Cursor::new(&bytes_a)).unwrap();
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        let mut settings_xml = String::new();
        zip.by_name("word/settings.xml")
            .unwrap()
            .read_to_string(&mut settings_xml)
            .unwrap();

        assert!(doc_xml.contains("w:val=\"TOC1\""));
        assert!(doc_xml.contains(">4<"));
        assert!(!doc_xml.contains("w:dirty=\"true\""));
        assert!(!settings_xml.contains("updateFields"));
        for seg in doc_xml.split("w:name=\"").skip(1) {
            if let Some(name) = seg.split('"').next() {
                assert!(
                    !is_onedoc_block_bookmark_name(name),
                    "deliverable export must contain zero od* preview bookmarks, found {name}"
                );
            }
        }
    }
}
