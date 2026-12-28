use crate::document::{Document, DocumentFormat};
use crate::template::Template;
use crate::validation::decode;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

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
        for dir in [&paths.documents, &paths.templates, &paths.recovery] {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("无法创建本地目录 {}（{e}）", dir.display()))?;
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
