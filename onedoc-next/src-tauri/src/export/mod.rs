//! Deliver only the package compiled from the current, validated snapshot.
//! A WebView may present a preview for comparison but cannot supply a path.
#[cfg(windows)]
mod destination;
#[cfg(windows)]
mod native;

use crate::document::Document;
use crate::{docx, validation, workspace};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Request;

const MAX_PACKAGE: usize = 128 * 1024 * 1024;
const STALE: &str = "当前排版与预览不一致，请刷新 Word 预览后重试。";
const UNAVAILABLE: &str = "无法打开导出窗口，请重试。";
static EXPORT: Mutex<()> = Mutex::new(());

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Export {
    document_json: String,
    preview_docx: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Delivery {
    Saved { path: String },
    Cancelled,
}

fn forbidden(ch: char) -> bool {
    ch.is_control()
        || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
            | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn reserved(name: &str) -> bool {
    let device = name
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|number| {
            matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn suggestion(name: &str) -> String {
    let cleaned = name.replace(forbidden, "_");
    let mut stem = cleaned.trim_matches([' ', '.']);
    if let Some((base, ext)) = stem.rsplit_once('.') {
        if ext.eq_ignore_ascii_case("docx") {
            stem = base.trim_end_matches([' ', '.']);
        }
    }
    if stem.is_empty() {
        "文档.docx".into()
    } else if reserved(stem) {
        format!("_{stem}.docx")
    } else {
        format!("{stem}.docx")
    }
}

fn prepare(payload: Export) -> Result<(String, Vec<u8>), String> {
    let Export {
        document_json,
        preview_docx,
    } = payload;
    if preview_docx.len() > MAX_PACKAGE.div_ceil(3) * 4 {
        return Err(STALE.into());
    }
    let document: Document = validation::decode(document_json.as_bytes())
        .map_err(|_| "无法解析当前文档，请检查正文与样式。")?;
    drop(document_json);
    if document.blocks.is_empty() {
        return Err("正文为空，请先添加内容。".into());
    }
    let filename = suggestion(&document.name);
    // compile validates the complete document, including all embedded pixels.
    let compiled = docx::compile(&document)?;
    if compiled.len() > MAX_PACKAGE {
        return Err("Word 文档超过 128 MiB，请缩小后再导出。".into());
    }
    if preview_docx.len() != compiled.len().div_ceil(3) * 4
        || STANDARD.decode(preview_docx).map_err(|_| STALE)? != compiled
    {
        return Err(STALE.into());
    }
    Ok((filename, compiled))
}

#[cfg(windows)]
fn deliver(
    payload: Export,
    choose: impl FnOnce(&str) -> Result<Option<PathBuf>, String>,
    confirm: impl FnOnce(&Path) -> Result<bool, String>,
) -> Result<Delivery, String> {
    let (suggestion, bytes) = prepare(payload)?;
    let Some(path) = choose(&suggestion)? else {
        return Ok(Delivery::Cancelled);
    };
    let output = path
        .to_str()
        .ok_or("请选择可显示的本地文件名。")?
        .to_owned();
    let target = destination::Target::inspect(&path)?;
    if target.exists() && !confirm(&path)? {
        return Ok(Delivery::Cancelled);
    }
    target.publish(&bytes)?;
    Ok(Delivery::Saved { path: output })
}

#[tauri::command]
pub async fn export_docx(
    window: tauri::WebviewWindow,
    request: Request<'_>,
) -> Result<Delivery, String> {
    let payload: Export = workspace::arguments(request).map_err(|_| "导出参数无效。")?;
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _export = EXPORT
            .try_lock()
            .map_err(|_| "已有导出任务，请先完成当前操作。")?;
        #[cfg(windows)]
        {
            deliver(
                payload,
                |name| native::choose(&window, name),
                |path| native::confirm(&window, path),
            )
        }
        #[cfg(not(windows))]
        {
            let _ = prepare(payload)?;
            Err("当前系统不支持 Word 导出。".into())
        }
    })
    .await
    .map_err(|_| "导出任务未能完成，请重试。")?
}

#[cfg(all(test, windows))]
mod tests;
