use crate::document::Document;
use crate::storage::{self, Item, Library};
use crate::validation::{self, ImageMime};
use crate::workspace::{arguments, revision_if_present};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use tauri::ipc::Request;
use tauri::Manager;

#[derive(Serialize)]
pub struct Summary {
    id: String,
    name: String,
    revision: String,
}

fn check_document_id(id: &str) -> Result<(), String> {
    if !storage::generated_id(id, "doc_") {
        return Err("本地文档标识无效。".into());
    }
    Ok(())
}

impl Item for Summary {
    const DIRECTORY: &'static str = "documents";
    const EXTENSION: &'static str = "odn";
    const KIND: &'static str = "文档";
    const MAX_BYTES: u64 = validation::MAX_FILE_BYTES as u64;
    type Snapshot = Document;

    fn decode(bytes: &[u8]) -> Result<Document, String> {
        let document: Document =
            validation::decode(bytes).map_err(|e| format!("文档格式无效（{e}）"))?;
        check_document_id(&document.id)?;
        document.validate()?;
        Ok(document)
    }

    fn entry(document: Document, revision: String) -> Self {
        Self {
            id: document.id,
            name: document.name,
            revision,
        }
    }

    fn id(&self) -> &str {
        &self.id
    }

    fn name(&self) -> &str {
        &self.name
    }

    fn revision(&self) -> &str {
        &self.revision
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenRequest {
    id: String,
}

#[derive(Serialize)]
pub struct Opened {
    document: Document,
    revision: String,
}

fn open(root: &Path, id: &str) -> Result<Opened, String> {
    check_document_id(id)?;
    let _app = storage::directory(root)?;
    let dir = root.join(Summary::DIRECTORY);
    let _library = storage::directory(&dir)?;
    let filename = format!("{id}.{}", Summary::EXTENSION);
    // Require the exact directory entry even on a case-insensitive volume.
    // Do not parse other documents or consult the current template library.
    for item in fs::read_dir(&dir).map_err(|e| format!("无法打开文档库（{e}）"))? {
        let file = item.map_err(|e| format!("无法扫描文档库（{e}）"))?;
        if file.file_name() != filename.as_str() {
            continue;
        }
        let bytes = storage::read(&file.path(), Summary::MAX_BYTES)
            .map_err(|e| format!("无法读取文档（{e}）"))?;
        let document = Summary::decode(&bytes)?;
        if document.id != id {
            return Err("文档标识与文件名不一致。".into());
        }
        return Ok(Opened {
            document,
            revision: storage::revision(&bytes),
        });
    }
    Err("未找到文档，请重新加载文档列表。".into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveRequest {
    document_json: String,
    #[serde(default, deserialize_with = "revision_if_present")]
    expected_revision: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImageRequest {
    mime: ImageMime,
    data: String,
}

#[derive(Serialize, Debug)]
pub struct Dimensions {
    width: u32,
    height: u32,
}

fn inspect_image(input: ImageRequest) -> Result<Dimensions, String> {
    let image = validation::check_image(input.mime, &input.data)?;
    Ok(Dimensions {
        width: image.width,
        height: image.height,
    })
}

#[tauri::command]
pub async fn list_documents(app: tauri::AppHandle) -> Result<Library<Summary>, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || storage::list(&root))
        .await
        .map_err(|e| format!("读取文档库失败（{e}）"))?
}

#[tauri::command]
pub async fn open_document(app: tauri::AppHandle, request: Request<'_>) -> Result<Opened, String> {
    let payload: OpenRequest = arguments(request)?;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || open(&root, &payload.id))
        .await
        .map_err(|e| format!("打开文档失败（{e}）"))?
}

#[tauri::command]
pub async fn save_document(app: tauri::AppHandle, request: Request<'_>) -> Result<Summary, String> {
    let payload: SaveRequest = arguments(request)?;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        storage::save(
            &root,
            &payload.document_json,
            payload.expected_revision.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("保存文档失败（{e}）"))?
}

#[tauri::command]
pub async fn validate_image(request: Request<'_>) -> Result<Dimensions, String> {
    let payload: ImageRequest = arguments(request)?;
    tauri::async_runtime::spawn_blocking(move || inspect_image(payload))
        .await
        .map_err(|e| format!("校验图片失败（{e}）"))?
}

#[cfg(test)]
mod tests;
