use crate::document::{Document, DocumentFormat};
use crate::storage;
use crate::template::Template;
use crate::validation::decode;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;

/// Storage commands accept named string arguments. Keep record-shaped or
/// positional enum representations out of the IPC envelope.
pub fn arguments<T: serde::de::DeserializeOwned>(request: Request<'_>) -> Result<T, String> {
    let InvokeBody::Json(value) = request.body() else {
        return Err("需要 JSON 参数。".into());
    };
    if !value
        .as_object()
        .is_some_and(|fields| fields.values().all(serde_json::Value::is_string))
    {
        return Err("需要具名的字符串参数。".into());
    }
    T::deserialize(value).map_err(|e| format!("参数无效（{e}）"))
}

// A missing revision authorizes creation only. Explicit null is not a revision.
pub fn revision_if_present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Serialize)]
pub struct Paths {
    pub documents: PathBuf,
    pub templates: PathBuf,
    pub recovery: PathBuf,
}

impl Paths {
    fn prepare(root: &Path) -> Result<Self, String> {
        let paths = Self {
            documents: root.join("documents"),
            templates: root.join("templates"),
            recovery: root.join("recovery"),
        };
        let _app = storage::directory(root)?;
        for dir in [&paths.documents, &paths.templates, &paths.recovery] {
            storage::directory(dir)?;
        }
        Ok(paths)
    }
}

#[derive(Serialize)]
pub struct Workspace {
    pub paths: Paths,
    pub document: Document,
    pub sample: Document,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Example {
    id: String,
    name: String,
    blocks: Vec<crate::document::DocBlock>,
}

pub fn initial_documents() -> Result<(Document, Document), String> {
    let template: Template = decode(include_bytes!("../../resources/report.json"))
        .map_err(|e| format!("无法读取研究报告模板（{e}）"))?;
    let document = Document {
        format: DocumentFormat::Native,
        version: 1,
        id: "draft".into(),
        name: "未命名文档".into(),
        blocks: Vec::new(),
        template,
    };
    document.validate()?;
    let example: Example = decode(include_bytes!("../../resources/water.json"))
        .map_err(|e| format!("无法读取示例正文（{e}）"))?;
    let sample = Document {
        id: example.id,
        name: example.name,
        blocks: example.blocks,
        ..document.clone()
    };
    sample.validate()?;
    Ok((document, sample))
}

#[tauri::command]
pub async fn open_workspace(app: tauri::AppHandle) -> Result<Workspace, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let (document, sample) = initial_documents()?;
        Ok(Workspace {
            paths: Paths::prepare(&root)?,
            document,
            sample,
        })
    })
    .await
    .map_err(|e| format!("无法打开本地文档库（{e}）"))?
}
