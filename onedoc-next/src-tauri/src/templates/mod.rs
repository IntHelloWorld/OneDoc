use crate::storage::{self, Item, Library};
use crate::template::Template;
use crate::validation;
use crate::workspace::{arguments, revision_if_present};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::ipc::Request;
use tauri::Manager;

#[derive(Serialize)]
pub struct Entry {
    template: Template,
    revision: String,
}

impl Item for Entry {
    const DIRECTORY: &'static str = "templates";
    const EXTENSION: &'static str = "odnt";
    const KIND: &'static str = "模板";
    const MAX_BYTES: u64 = 128 * 1024;
    type Snapshot = Template;

    fn decode(bytes: &[u8]) -> Result<Template, String> {
        if bytes.len() as u64 > Self::MAX_BYTES {
            return Err("样式模板不能超过 128 KiB。".into());
        }
        let template: Template =
            validation::decode(bytes).map_err(|e| format!("模板格式无效（{e}）"))?;
        template.validate()?;
        if !storage::generated_id(&template.id, "tpl_") {
            return Err("自定义模板标识无效，内置模板只能另存为副本。".into());
        }
        if matches!(template.name.as_str(), "研究报告" | "工作简报") {
            return Err("该名称已用于内置模板，请更换名称。".into());
        }
        Ok(template)
    }

    fn entry(template: Template, revision: String) -> Self {
        Self { template, revision }
    }

    fn id(&self) -> &str {
        &self.template.id
    }

    fn name(&self) -> &str {
        &self.template.name
    }

    fn revision(&self) -> &str {
        &self.revision
    }
}

fn list(root: &Path) -> Result<Library<Entry>, String> {
    storage::list(root)
}

fn save(root: &Path, template_json: &str, expected: Option<&str>) -> Result<Entry, String> {
    storage::save(root, template_json, expected)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveRequest {
    template_json: String,
    #[serde(default, deserialize_with = "revision_if_present")]
    expected_revision: Option<String>,
}

#[tauri::command]
pub async fn list_templates(app: tauri::AppHandle) -> Result<Library<Entry>, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || list(&root))
        .await
        .map_err(|e| format!("读取模板库失败（{e}）"))?
}

#[tauri::command]
pub async fn save_template(app: tauri::AppHandle, request: Request<'_>) -> Result<Entry, String> {
    let payload: SaveRequest = arguments(request)?;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        save(
            &root,
            &payload.template_json,
            payload.expected_revision.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("保存模板失败（{e}）"))?
}

#[cfg(test)]
mod tests;
