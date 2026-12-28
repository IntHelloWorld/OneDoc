use crate::storage;
use crate::template::Template;
use crate::validation;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::Path;
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 128 * 1024;
const STALE: &str = "模板已被修改、移除或无法识别，请重新打开或另存一份。";

#[derive(Serialize)]
pub struct Entry {
    template: Template,
    revision: String,
}

#[derive(Serialize, Default)]
pub struct Library {
    entries: Vec<Entry>,
    issues: Vec<String>,
}

fn custom_template(bytes: &[u8]) -> Result<Template, String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("样式模板不能超过 128 KiB。".into());
    }
    let template: Template =
        validation::decode(bytes).map_err(|e| format!("模板格式无效（{e}）"))?;
    template.validate()?;
    if !template.id.strip_prefix("tpl_").is_some_and(|id| {
        id.len() == 32
            && id
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    }) {
        return Err("自定义模板标识无效，内置模板只能另存为副本。".into());
    }
    if matches!(template.name.as_str(), "研究报告" | "工作简报") {
        return Err("该名称已用于内置模板，请更换名称。".into());
    }
    Ok(template)
}

fn read(path: &Path) -> io::Result<Entry> {
    let bytes = storage::read(path, MAX_BYTES)?;
    let template =
        custom_template(&bytes).map_err(|e| io::Error::new(ErrorKind::InvalidData, e))?;
    let filename = format!("{}.odnt", template.id);
    if path.file_name() != Some(filename.as_ref()) {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "模板标识与文件名不一致。",
        ));
    }
    Ok(Entry {
        template,
        revision: storage::revision(&bytes),
    })
}

fn scan(directory: &Path, check_names: bool) -> Result<Library, String> {
    let mut library = Library::default();
    for item in fs::read_dir(directory).map_err(|e| format!("无法打开模板库（{e}）"))? {
        let file = item.map_err(|e| format!("无法扫描模板库（{e}）"))?;
        let path = file.path();
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("odnt"))
        {
            continue;
        }
        match read(&path) {
            Ok(entry) => library.entries.push(entry),
            // A damaged template has no usable name. A temporarily locked
            // valid file might, so require a complete name check before saving.
            Err(reason) if check_names && reason.kind() != ErrorKind::InvalidData => {
                return Err(format!("无法核对模板名称，请稍后重试（{reason}）"));
            }
            Err(reason) => library
                .issues
                .push(format!("{}：{reason}", file.file_name().to_string_lossy())),
        }
    }
    library.entries.sort_by_cached_key(|entry| {
        (
            entry.template.name.to_lowercase(),
            entry.template.id.clone(),
        )
    });
    for pair in library.entries.windows(2) {
        if pair[0].template.name.to_lowercase() == pair[1].template.name.to_lowercase() {
            library.issues.push(format!(
                "存在同名模板「{}」，请重新命名。",
                pair[1].template.name
            ));
        }
    }
    library.issues.sort();
    Ok(library)
}

fn list(root: &Path) -> Result<Library, String> {
    let _app = storage::directory(root)?;
    let directory = root.join("templates");
    let _templates = storage::directory(&directory)?;
    scan(&directory, false)
}

fn save(root: &Path, template_json: &str, expected: Option<&str>) -> Result<Entry, String> {
    let template = custom_template(template_json.as_bytes())?;
    let bytes = serde_json::to_vec(&template).map_err(|e| format!("无法编码模板（{e}）"))?;
    let _app = storage::directory(root)?;
    let directory = root.join("templates");
    let _templates = storage::directory(&directory)?;
    let _writer = storage::writer(&directory)?;
    let library = scan(&directory, true)?;
    let key = template.name.to_lowercase();
    if library.entries.iter().any(|stored| {
        stored.template.id != template.id && stored.template.name.to_lowercase() == key
    }) {
        return Err("已有同名模板，请更换名称。".into());
    }
    let path = directory.join(format!("{}.odnt", template.id));
    let mut stage =
        NamedTempFile::new_in(&directory).map_err(|e| format!("无法创建模板临时文件（{e}）"))?;
    stage
        .write_all(&bytes)
        .and_then(|()| stage.as_file().sync_all())
        .map_err(|e| format!("无法写入模板（{e}）"))?;
    if let Some(revision) = expected {
        // Require the actual directory entry and then recheck the destination
        // at the commit point. Windows can resolve other filename casings.
        if !library
            .entries
            .iter()
            .any(|stored| stored.template.id == template.id && stored.revision == revision)
            || read(&path)
                .map_err(|e| format!("无法复核原模板（{e}）"))?
                .revision
                != revision
        {
            return Err(STALE.into());
        }
        stage
            .persist(&path)
            .map_err(|e| format!("无法更新模板（{e}）"))?;
    } else {
        stage
            .persist_noclobber(&path)
            .map_err(|e| format!("无法创建模板，已有文件不会被替换（{e}）"))?;
    }
    Ok(Entry {
        template,
        revision: storage::revision(&bytes),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveRequest {
    template_json: String,
    #[serde(default, deserialize_with = "revision_if_present")]
    expected_revision: Option<String>,
}

// A missing revision authorizes creation only. Explicit null is not a revision.
fn revision_if_present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[tauri::command]
pub async fn list_templates(app: tauri::AppHandle) -> Result<Library, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || list(&root))
        .await
        .map_err(|e| format!("读取模板库失败（{e}）"))?
}

#[tauri::command]
pub async fn save_template(app: tauri::AppHandle, request: Request<'_>) -> Result<Entry, String> {
    let InvokeBody::Json(value) = request.body() else {
        return Err("保存模板需要 JSON 参数。".into());
    };
    if !value.is_object() {
        return Err("保存模板需要命名参数。".into());
    }
    let payload = SaveRequest::deserialize(value).map_err(|e| format!("保存参数无效（{e}）"))?;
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
