use super::multi_body::{DesktopPayload, Sessions};
use super::style::{app_templates_dir, resolve_od_dotx_write_mode};
use crate::models::{DocDocument, OdSaveResult, StyleProfile};
use crate::od_format::resolve_native_shell_for_export;
use crate::recovery::{self, RecoveryDraft};
use crate::{docx_compiler, od_format};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[tauri::command]
pub async fn read_od_file(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Sessions>,
    path: String,
) -> Result<DesktopPayload, String> {
    let dir = app_recovery_dir(&app)?;
    let sessions = sessions.inner().clone();
    tokio::task::spawn_blocking(move || sessions.open(&dir, path))
        .await
        .map_err(|e| format!("读取 .od 文档任务失败: {e}"))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn write_od_file(
    app: tauri::AppHandle,
    path: String,
    doc: DocDocument,
    template_snapshot: StyleProfile,
    doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
    workspace_root: Option<String>,
    source_od_path: Option<String>,
    expected_disk_revision: Option<String>,
    fallback_assets: Option<BTreeMap<String, String>>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    native_heading_numbering_mode: Option<String>,
) -> Result<OdSaveResult, String> {
    let templates_dir = app_templates_dir(&app).ok();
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
        let opts = od_format::OdWriteOptions {
            existing_or_workspace_root: ws.as_deref(),
            source_od_path: src_od.as_deref(),
            fallback_assets: fallback_assets.as_ref(),
            create_new: false,
        };
        let target_path = Path::new(&path);
        let dotx_mode = resolve_od_dotx_write_mode(
            templates_dir.as_deref(),
            &template_snapshot.id,
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            native_heading_numbering_mode.as_deref(),
            Some(target_path),
            src_od.as_deref(),
            false,
        )?;
        od_format::write_reviewed_od(
            target_path,
            &doc,
            &template_snapshot,
            &overrides,
            &opts,
            dotx_mode.as_borrow(),
            expected_disk_revision.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("写入 .od 文档任务失败: {e}"))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn create_od_file(
    app: tauri::AppHandle,
    direct_authoring: Option<bool>,
    path: String,
    doc: DocDocument,
    template_snapshot: StyleProfile,
    doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
    workspace_root: Option<String>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    native_heading_numbering_mode: Option<String>,
) -> Result<OdSaveResult, String> {
    let templates_dir = app_templates_dir(&app).ok();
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
        let target_path = Path::new(&path);
        if direct_authoring == Some(true) {
            if !overrides.is_empty() || native_heading_numbering_mode.is_some() {
                return Err("从可编辑模板新建时不能同时修改样式或编号".into());
            }
            return super::authoring::create(
                templates_dir.as_deref().ok_or("无法获取模板库路径")?,
                target_path,
                doc,
                &template_snapshot,
                native_template_id.as_deref().ok_or("缺少可编辑模板标识")?,
                native_shell_hash
                    .as_deref()
                    .ok_or("缺少可编辑模板版式指纹")?,
                native_template_revision
                    .as_deref()
                    .ok_or("缺少可编辑模板版本")?,
            );
        }
        let dotx_mode = resolve_od_dotx_write_mode(
            templates_dir.as_deref(),
            &template_snapshot.id,
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            native_heading_numbering_mode.as_deref(),
            Some(target_path),
            None,
            true,
        )?;
        od_format::write_od_file_with_template(
            target_path,
            &doc,
            &template_snapshot,
            &overrides,
            &opts,
            dotx_mode.as_borrow(),
        )
    })
    .await
    .map_err(|e| format!("新建 .od 文档任务失败: {e}"))?
}

#[allow(clippy::too_many_arguments)]
fn compile_od_preview_base64_inner(
    templates_dir: Option<&Path>,
    doc: &DocDocument,
    style: &StyleProfile,
    od_path: Option<&Path>,
    workspace_root: Option<&Path>,
    native_template_id: Option<&str>,
    native_shell_hash: Option<&str>,
    native_template_revision: Option<&str>,
    heading_numbering_mode: Option<&str>,
) -> Result<String, String> {
    let assets_map = match od_path {
        Some(p) if p.is_file() => Some(od_format::load_od_assets_map(p)?),
        _ => None,
    };
    let mut doc = doc.clone();
    let native_dotx = resolve_native_shell_for_export(
        templates_dir,
        &mut [&mut doc],
        style,
        native_template_id,
        native_shell_hash,
        native_template_revision,
        heading_numbering_mode,
        od_path,
    )?;
    let docx_bytes = if let Some(dotx_bytes) = native_dotx {
        let (bytes, _) = docx_compiler::compile_docx_with_native_shell_and_ledger(
            &doc,
            style,
            &dotx_bytes,
            heading_numbering_mode,
            workspace_root,
            assets_map.as_ref(),
            zip::CompressionMethod::Stored,
        )?;
        bytes
    } else {
        docx_compiler::compile_docx_bytes_with_assets_with_compression(
            &doc,
            style,
            workspace_root,
            assets_map.as_ref(),
            zip::CompressionMethod::Stored,
        )?
    };
    Ok(STANDARD.encode(docx_bytes))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn compile_od_preview_base64(
    app: tauri::AppHandle,
    doc: DocDocument,
    style: StyleProfile,
    od_path: Option<String>,
    workspace_root: Option<String>,
    native_template_id: Option<String>,
    native_shell_hash: Option<String>,
    native_template_revision: Option<String>,
    heading_numbering_mode: Option<String>,
) -> Result<String, String> {
    let templates_dir = app_templates_dir(&app).ok();
    tokio::task::spawn_blocking(move || {
        let od = od_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        compile_od_preview_base64_inner(
            templates_dir.as_deref(),
            &doc,
            &style,
            od.as_deref(),
            ws.as_deref(),
            native_template_id.as_deref(),
            native_shell_hash.as_deref(),
            native_template_revision.as_deref(),
            heading_numbering_mode.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("编译 .od 预览任务失败: {e}"))?
}

#[tauri::command]
pub async fn extract_od_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        od_format::extract_od_text(Path::new(&crate::workspace::reference_path(&path)?))
    })
    .await
    .map_err(|e| format!("提取 .od 文本任务失败: {e}"))?
}

#[tauri::command]
pub async fn read_local_image_data_uri(
    image_path: String,
    workspace_root: Option<String>,
    direct_authoring: Option<bool>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let ws = workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let uri = od_format::read_local_image_data_uri(Path::new(&image_path), ws.as_deref())?;
        if direct_authoring == Some(true) {
            crate::template_pkg::raster::validate(&uri)?;
        }
        Ok(uri)
    })
    .await
    .map_err(|e| format!("读取本地图片任务失败: {e}"))?
}

pub(super) fn app_recovery_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("recovery"))
}

fn recovery_path(raw: Option<&str>) -> Option<&Path> {
    raw.map(str::trim).filter(|s| !s.is_empty()).map(Path::new)
}

fn save_checked_draft(dir: &Path, draft: &RecoveryDraft) -> Result<RecoveryDraft, String> {
    let save = || recovery::save_recovery_draft_in_dir(dir, draft);
    if let Some(path) = recovery_path(draft.path.as_deref()) {
        if path
            .try_exists()
            .map_err(|e| format!("无法核对恢复路径: {e}"))?
            || draft.disk_revision.is_some()
        {
            return od_format::with_recovery_guard(
                path,
                &draft.doc_id,
                draft.disk_revision.as_deref(),
                &draft.xml,
                save,
            );
        }
    }
    od_format::check_legacy_xml(&draft.xml, false)?;
    save()
}

fn load_checked_draft(
    dir: &Path,
    file_path: Option<&str>,
    doc_id: Option<&str>,
) -> Result<Option<RecoveryDraft>, String> {
    let Some(draft) = recovery::load_recovery_draft_in_dir(dir, file_path, doc_id)? else {
        return Ok(None);
    };
    // ID fallback may select an unsaved draft. A path-keyed record can also
    // name a different file. Neither path may expose a multi-body package
    // through ordinary recovery. Keep stale ordinary drafts for review.
    let requested = recovery_path(file_path);
    let stored = recovery_path(draft.path.as_deref());
    let mut rows_checked = false;
    for path in requested
        .into_iter()
        .chain(stored.filter(|p| Some(*p) != requested))
    {
        if path
            .try_exists()
            .map_err(|e| format!("无法核对恢复路径: {e}"))?
        {
            let checked = od_format::read_checked(path)?;
            if checked.permits_repeat_rows() {
                if stored != Some(path) || requested.is_some_and(|p| p != path) {
                    return Err("[OD_PROTECTED] 增行草稿与文档路径不一致".into());
                }
                checked.validate_recovery(
                    &draft.doc_id,
                    draft.disk_revision.as_deref(),
                    &draft.xml,
                )?;
                rows_checked = true;
            }
        }
    }
    if !rows_checked {
        od_format::check_legacy_xml(&draft.xml, false)?;
    }
    Ok(Some(draft))
}

#[tauri::command]
pub async fn save_recovery_draft(
    app: tauri::AppHandle,
    draft: RecoveryDraft,
) -> Result<RecoveryDraft, String> {
    let dir = app_recovery_dir(&app)?;
    tokio::task::spawn_blocking(move || save_checked_draft(&dir, &draft))
        .await
        .map_err(|e| format!("保存恢复草稿任务失败: {e}"))?
}

#[tauri::command]
pub async fn load_recovery_draft(
    app: tauri::AppHandle,
    file_path: Option<String>,
    doc_id: Option<String>,
) -> Result<Option<RecoveryDraft>, String> {
    let dir = app_recovery_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        load_checked_draft(&dir, file_path.as_deref(), doc_id.as_deref())
    })
    .await
    .map_err(|e| format!("读取恢复草稿任务失败: {e}"))?
}

#[tauri::command]
pub async fn clear_recovery_draft(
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

#[cfg(test)]
#[path = "od/tests.rs"]
mod recovery_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DocBlock;
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;
    use std::io::{Cursor, Read};
    use zip::{CompressionMethod, ZipArchive};

    #[tokio::test]
    async fn direct_picker_validates_pixels_without_changing_regular_image_intake() {
        let dir = TempTestDir::new("studio-picker");
        let path = dir.path().join("image.png");
        let read = |direct| {
            read_local_image_data_uri(
                path.to_string_lossy().into_owned(),
                Some(dir.path().to_string_lossy().into_owned()),
                direct,
            )
        };
        let bytes = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(read(None).await.unwrap(), read(Some(true)).await.unwrap());
        for invalid in [&bytes[..20], b"GIF89a".as_slice()] {
            std::fs::write(&path, invalid).unwrap();
            assert_eq!(read(None).await.unwrap(), read(Some(false)).await.unwrap());
            assert!(read(Some(true)).await.is_err());
        }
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
            fields: None,
            updated_at: "2026-11-28T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "插图章节".to_string(),
                    num_prefix: Some("一、".to_string()),
                    runs: None,
                    layout_ref: None,
                    numbered: None,
                },
                DocBlock::Image {
                    id: "i1".to_string(),
                    src: png_uri.clone(),
                    alt: Some("图A".to_string()),
                    caption: Some("图1 架构图".to_string()),
                    width_mm: Some(80.0),
                    layout: None,
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "i2".to_string(),
                    src: png_uri,
                    alt: Some("图A副本".to_string()),
                    caption: None,
                    width_mm: Some(80.0),
                    layout: None,
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "i3".to_string(),
                    src: gif_uri,
                    alt: Some("图B".to_string()),
                    caption: None,
                    width_mm: Some(60.0),
                    layout: None,
                    align: Some("left".to_string()),
                },
            ],
        };

        od_format::write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
            .expect("write_od_file failed");
        let loaded = od_format::read_od_file(&od_path).expect("read_od_file failed");

        let b64_docx = compile_od_preview_base64_inner(
            None,
            &loaded.document,
            &loaded.template_snapshot,
            Some(&od_path),
            Some(dir),
            None,
            None,
            None,
            None,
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
