pub mod common;
pub mod docx_compiler;
pub mod docx_inspector;
pub mod docx_patcher;
pub mod font_checker;
pub mod models;
pub mod numbering;
pub mod od_format;
pub mod ooxml;
pub mod pdf_exporter;
pub mod pdf_reader;
pub mod pi_sidecar;
pub mod recovery;
pub mod style_store;
pub mod workspace;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use docx_patcher::{DocxParagraphInfo, DocxPatchOperation, DocxPatchResult};
use font_checker::FontCheckResult;
use models::{
    DocDocument, ExtractedStyleResult, FileTreeNode, OdPackagePayload, OdSaveResult, StyleProfile,
    WorkspaceFileContent,
};
use pdf_exporter::PdfExportResult;
use pi_sidecar::PiSidecarManager;
use recovery::RecoveryDraft;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::Manager;
use workspace::search::WorkspaceSearchHit;
use workspace::watcher::WorkspaceWatcherManager;

#[tauri::command]
async fn scan_workspace(root_path: String) -> Result<Vec<FileTreeNode>, String> {
    tokio::task::spawn_blocking(move || workspace::scan_workspace(&root_path))
        .await
        .map_err(|e| format!("扫描工作区任务失败: {e}"))?
}

#[tauri::command]
fn read_workspace_file(path: String) -> Result<WorkspaceFileContent, String> {
    workspace::read_workspace_file(&path)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    workspace::read_text_file(&path)
}

#[tauri::command]
fn write_text_file(path: String, content: String, create_new: Option<bool>) -> Result<(), String> {
    workspace::write_text_file_with_options(&path, &content, create_new.unwrap_or(false))
}

#[tauri::command]
fn read_file_base64(path: String) -> Result<String, String> {
    workspace::read_file_base64(&path)
}

#[tauri::command]
fn delete_workspace_file(workspace_root: String, file_path: String) -> Result<(), String> {
    workspace::delete_workspace_file(&workspace_root, &file_path)
}

#[tauri::command]
fn create_sample_workspace(target_dir: String) -> Result<String, String> {
    workspace::create_sample_workspace(&target_dir)
}

#[tauri::command]
fn export_docx(
    doc: DocDocument,
    style: StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    od_path: Option<String>,
) -> Result<String, String> {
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
}

fn app_styles_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("styles"))
}

#[tauri::command]
fn list_installed_styles(app: tauri::AppHandle) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    style_store::list_installed_styles(&dir)
}

#[tauri::command]
fn save_installed_style(
    app: tauri::AppHandle,
    profile: StyleProfile,
) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    style_store::save_installed_style(&dir, &profile)
}

#[tauri::command]
fn delete_installed_style(app: tauri::AppHandle, style_id: String) -> Result<bool, String> {
    let dir = app_styles_dir(&app)?;
    style_store::delete_installed_style(&dir, &style_id)
}

#[tauri::command]
fn export_style_ods(profile: StyleProfile, target_path: String) -> Result<String, String> {
    style_store::export_style_ods(&profile, Path::new(&target_path))
}

#[tauri::command]
fn import_style_ods(app: tauri::AppHandle, source_path: String) -> Result<StyleProfile, String> {
    let dir = app_styles_dir(&app)?;
    style_store::import_style_ods(&dir, Path::new(&source_path))
}

#[tauri::command]
fn migrate_legacy_styles(
    app: tauri::AppHandle,
    legacy_profiles: Vec<StyleProfile>,
    workspace_root: Option<String>,
) -> Result<Vec<StyleProfile>, String> {
    let dir = app_styles_dir(&app)?;
    let ws = workspace_root
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    style_store::migrate_legacy_styles(&dir, legacy_profiles, ws)
}

#[tauri::command]
async fn read_od_file(path: String) -> Result<OdPackagePayload, String> {
    tokio::task::spawn_blocking(move || od_format::read_od_file(Path::new(&path)))
        .await
        .map_err(|e| format!("读取 .od 文档任务失败: {e}"))?
}

#[tauri::command]
async fn write_od_file(
    path: String,
    doc: DocDocument,
    template_snapshot: StyleProfile,
    doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
    workspace_root: Option<String>,
    source_od_path: Option<String>,
    fallback_assets: Option<BTreeMap<String, String>>,
) -> Result<OdSaveResult, String> {
    tokio::task::spawn_blocking(move || {
        let overrides = doc_overrides.unwrap_or_default();
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let src_od = source_od_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        od_format::write_od_file_with_source(
            Path::new(&path),
            &doc,
            &template_snapshot,
            &overrides,
            ws.as_deref(),
            src_od.as_deref(),
            fallback_assets.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("写入 .od 文档任务失败: {e}"))?
}

#[tauri::command]
async fn create_od_file(
    path: String,
    doc: DocDocument,
    template_snapshot: StyleProfile,
    doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
    workspace_root: Option<String>,
) -> Result<OdSaveResult, String> {
    tokio::task::spawn_blocking(move || {
        let overrides = doc_overrides.unwrap_or_default();
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let opts = od_format::OdWriteOptions {
            existing_or_workspace_root: ws.as_deref(),
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        };
        od_format::write_od_file_with_options(
            Path::new(&path),
            &doc,
            &template_snapshot,
            &overrides,
            &opts,
        )
    })
    .await
    .map_err(|e| format!("新建 .od 文档任务失败: {e}"))?
}

fn compile_od_preview_base64_inner(
    doc: &DocDocument,
    style: &StyleProfile,
    od_path: Option<&Path>,
    workspace_root: Option<&Path>,
) -> Result<String, String> {
    let assets_map = match od_path {
        Some(p) if p.is_file() => Some(od_format::load_od_assets_map(p)?),
        _ => None,
    };
    let docx_bytes = docx_compiler::compile_docx_bytes_with_assets_with_compression(
        doc,
        style,
        workspace_root,
        assets_map.as_ref(),
        zip::CompressionMethod::Stored,
    )?;
    Ok(STANDARD.encode(docx_bytes))
}

#[tauri::command]
async fn compile_od_preview_base64(
    doc: DocDocument,
    style: StyleProfile,
    od_path: Option<String>,
    workspace_root: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let od = od_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        compile_od_preview_base64_inner(&doc, &style, od.as_deref(), ws.as_deref())
    })
    .await
    .map_err(|e| format!("编译 .od 预览任务失败: {e}"))?
}

#[tauri::command]
async fn extract_od_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || od_format::extract_od_text(Path::new(&path)))
        .await
        .map_err(|e| format!("提取 .od 文本任务失败: {e}"))?
}

#[tauri::command]
async fn read_local_image_data_uri(
    image_path: String,
    workspace_root: Option<String>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        od_format::read_local_image_data_uri(Path::new(&image_path), ws.as_deref())
    })
    .await
    .map_err(|e| format!("读取本地图片任务失败: {e}"))?
}

fn app_recovery_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("recovery"))
}

#[tauri::command]
async fn save_recovery_draft(
    app: tauri::AppHandle,
    draft: RecoveryDraft,
) -> Result<RecoveryDraft, String> {
    let dir = app_recovery_dir(&app)?;
    tokio::task::spawn_blocking(move || recovery::save_recovery_draft_in_dir(&dir, &draft))
        .await
        .map_err(|e| format!("保存恢复草稿任务失败: {e}"))?
}

#[tauri::command]
async fn load_recovery_draft(
    app: tauri::AppHandle,
    file_path: Option<String>,
    doc_id: Option<String>,
) -> Result<Option<RecoveryDraft>, String> {
    let dir = app_recovery_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        recovery::load_recovery_draft_in_dir(&dir, file_path.as_deref(), doc_id.as_deref())
    })
    .await
    .map_err(|e| format!("读取恢复草稿任务失败: {e}"))?
}

#[tauri::command]
async fn clear_recovery_draft(
    app: tauri::AppHandle,
    file_path: Option<String>,
    doc_id: Option<String>,
) -> Result<bool, String> {
    let dir = app_recovery_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        recovery::clear_recovery_draft_in_dir(&dir, file_path.as_deref(), doc_id.as_deref())
    })
    .await
    .map_err(|e| format!("清理恢复草稿任务失败: {e}"))?
}

#[tauri::command]
async fn extract_pdf_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || pdf_reader::extract_pdf_text(&path))
        .await
        .map_err(|e| format!("PDF 解析任务失败: {e}"))?
}

#[tauri::command]
async fn search_workspace(
    root_path: String,
    query: String,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    tokio::task::spawn_blocking(move || {
        workspace::search::search_workspace(&root_path, &query, max_results, case_sensitive)
    })
    .await
    .map_err(|e| format!("工作区检索任务失败: {e}"))?
}

#[tauri::command]
async fn inspect_docx_paragraphs(path: String) -> Result<Vec<DocxParagraphInfo>, String> {
    tokio::task::spawn_blocking(move || docx_patcher::inspect_docx_paragraphs(&path))
        .await
        .map_err(|e| format!("解析 DOCX 段落任务失败: {e}"))?
}

#[tauri::command]
async fn patch_docx(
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
async fn export_docx_redline(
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
async fn export_pdf(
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
async fn check_installed_fonts(fonts: Vec<String>) -> Result<Vec<FontCheckResult>, String> {
    tokio::task::spawn_blocking(move || font_checker::check_installed_fonts(fonts))
        .await
        .map_err(|e| format!("字体检测任务失败: {e}"))?
}

#[tauri::command]
fn extract_docx_style_profile(
    path: String,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    docx_inspector::extract_docx_style_profile(&path, base_profile)
}

#[tauri::command]
async fn analyze_docx_styles(
    path: String,
    base_profile: StyleProfile,
) -> Result<docx_inspector::DocxStyleAnalysis, String> {
    tokio::task::spawn_blocking(move || docx_inspector::analyze_docx_styles(&path, base_profile))
        .await
        .map_err(|e| format!("DOCX 样式分析任务失败: {e}"))?
}

#[tauri::command]
fn apply_role_mapping_to_profile(
    analysis: docx_inspector::DocxStyleAnalysis,
    mapping: std::collections::HashMap<String, String>,
) -> StyleProfile {
    docx_inspector::apply_role_mapping_to_profile(&analysis, &mapping)
}

#[tauri::command]
async fn import_docx_to_ast_with_mapping(
    path: String,
    style_profile_id: String,
    role_overrides: Option<std::collections::HashMap<String, String>>,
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
fn extract_docx_text(path: String) -> Result<String, String> {
    docx_inspector::extract_docx_text(&path)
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
fn open_external_url(url: String) -> Result<(), String> {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(PiSidecarManager::default())
        .manage(WorkspaceWatcherManager::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            workspace::watcher::watch_workspace,
            workspace::watcher::unwatch_workspace,
            workspace::watcher::get_workspace_watch_status,
            read_workspace_file,
            read_text_file,
            write_text_file,
            read_file_base64,
            delete_workspace_file,
            create_sample_workspace,
            export_docx,
            list_installed_styles,
            save_installed_style,
            delete_installed_style,
            export_style_ods,
            import_style_ods,
            migrate_legacy_styles,
            read_od_file,
            write_od_file,
            create_od_file,
            compile_od_preview_base64,
            extract_od_text,
            read_local_image_data_uri,
            save_recovery_draft,
            load_recovery_draft,
            clear_recovery_draft,
            extract_pdf_text,
            search_workspace,
            inspect_docx_paragraphs,
            patch_docx,
            export_docx_redline,
            export_pdf,
            check_installed_fonts,
            extract_docx_style_profile,
            analyze_docx_styles,
            apply_role_mapping_to_profile,
            import_docx_to_ast_with_mapping,
            extract_docx_text,
            open_external_url,
            pi_sidecar::pi_sidecar_status,
            pi_sidecar::pi_start_sidecar,
            pi_sidecar::pi_send_command,
            pi_sidecar::pi_stop_sidecar,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            let mgr = app_handle.state::<PiSidecarManager>();
            mgr.stop_sync();
            let watcher_mgr = app_handle.state::<WorkspaceWatcherManager>();
            watcher_mgr.stop_sync();
        }
    });
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::fs;
    use std::path::{Path, PathBuf};
    use uuid::Uuid;

    pub(crate) struct TempTestDir(PathBuf);

    impl TempTestDir {
        pub(crate) fn new(prefix: &str) -> Self {
            let base = std::env::temp_dir();
            for _ in 0..16 {
                let dir = base.join(format!("{prefix}_{}", Uuid::new_v4()));
                match fs::create_dir(&dir) {
                    Ok(()) => return Self(dir),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("create exclusive temp test dir {dir:?}: {e}"),
                }
            }
            panic!("failed to allocate exclusive temp test dir with prefix {prefix}");
        }

        pub(crate) fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DocBlock;
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;
    use std::io::{Cursor, Read};
    use zip::{CompressionMethod, ZipArchive};

    #[test]
    fn test_validate_external_url() {
        assert!(validate_external_url("https://claude.ai/oauth/authorize?a=1&b=2").is_ok());
        assert!(validate_external_url("http://127.0.0.1:53692/callback").is_ok());
        assert!(validate_external_url("file:///C:/Windows/System32").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn test_compile_od_preview_base64_in_memory_docx_with_embedded_assets() {
        const TINY_PNG_B64: &str =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        const TINY_GIF_B64: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

        let tmp_dir = TempTestDir::new("onedoc_preview_compile");
        let dir = tmp_dir.path();
        let od_path = dir.join("sample.od");
        let style = preset_gov_gbt9704();

        let png_uri = format!("data:image/png;base64,{TINY_PNG_B64}");
        let gif_uri = format!("data:image/gif;base64,{TINY_GIF_B64}");
        let doc = DocDocument {
            id: "doc-od-preview".to_string(),
            title: "内嵌资源预览编译".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "插图章节".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Image {
                    id: "i1".to_string(),
                    src: png_uri.clone(),
                    alt: Some("图A".to_string()),
                    caption: Some("图1 架构图".to_string()),
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "i2".to_string(),
                    src: png_uri,
                    alt: Some("图A副本".to_string()),
                    caption: None,
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "i3".to_string(),
                    src: gif_uri,
                    alt: Some("图B".to_string()),
                    caption: None,
                    width_mm: Some(60.0),
                    align: Some("left".to_string()),
                },
            ],
        };

        od_format::write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
            .expect("write_od_file failed");
        let loaded = od_format::read_od_file(&od_path).expect("read_od_file failed");

        let b64_docx = compile_od_preview_base64_inner(
            &loaded.document,
            &loaded.template_snapshot,
            Some(&od_path),
            Some(dir),
        )
        .expect("compile_od_preview_base64_inner failed");
        let docx_bytes = STANDARD.decode(&b64_docx).unwrap();
        let mut docx_zip = ZipArchive::new(Cursor::new(docx_bytes)).unwrap();
        for i in 0..docx_zip.len() {
            let entry = docx_zip.by_index(i).unwrap();
            assert_eq!(
                entry.compression(),
                CompressionMethod::Stored,
                "preview DOCX ZIP entry {} must use Stored compression",
                entry.name()
            );
        }
        assert!(docx_zip.by_name("word/media/image1.png").is_ok());
        assert!(docx_zip.by_name("word/media/image2.png").is_ok());
        assert!(docx_zip.by_name("word/media/image3.gif").is_ok());
        let mut docx_doc_xml = String::new();
        docx_zip
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut docx_doc_xml)
            .unwrap();
        assert!(docx_doc_xml.contains("一、插图章节"));
    }
}
