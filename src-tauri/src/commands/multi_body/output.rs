//! Prepare on a private projection, then require a second, current request
//! before exporting bytes. No session or disk lock crosses an await.
use super::{Key, Session, Sessions, Slot, INVALID, STALE};
use crate::common::fs_io::atomic_write;
use crate::render_service::{
    multi_body_word::WordProjection, MultiBodyOutput, RenderServiceManager,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Format {
    Preview,
    Docx,
    Pdf,
    Print,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Prepare {
        key: Key,
        format: Format,
    },
    Publish {
        key: Key,
        render_id: String,
        target: String,
    },
    Confirm {
        key: Key,
        render_id: String,
    },
}

impl Request {
    fn parse(raw: serde_json::Value) -> Result<Self, String> {
        let request: Self =
            serde_json::from_value(raw.clone()).map_err(|e| format!("{INVALID}: {e}"))?;
        if serde_json::to_value(&request).map_err(|e| e.to_string())? != raw {
            return Err(INVALID.into());
        }
        Ok(request)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    key: Key,
    render_id: String,
    format: Format,
    #[serde(skip_serializing_if = "Option::is_none")]
    pages: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

enum Stage {
    Rendering,
    View,
    Export(Vec<u8>),
}

pub(super) struct Ticket {
    generation: u64,
    id: String,
    format: Format,
    stage: Stage,
}

fn destination(target: &str, format: Format) -> Result<&Path, String> {
    let suffix = match format {
        Format::Docx => "docx",
        Format::Pdf => "pdf",
        Format::Preview | Format::Print => return Err(INVALID.into()),
    };
    let path = Path::new(target);
    if !path.is_absolute()
        || path.components().any(|part| match part {
            Component::ParentDir => true,
            Component::Normal(name) => name.to_string_lossy().contains(':'),
            _ => false,
        })
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(suffix))
        || path.parent().is_none_or(|parent| !parent.is_dir())
        || path.is_symlink()
        || path.is_dir()
    {
        return Err(format!("请选择有效的 .{suffix} 文件路径"));
    }
    Ok(path)
}

impl Session {
    fn ticket(&self, id: &str) -> Result<&Ticket, String> {
        self.output
            .as_ref()
            .filter(|t| t.generation == self.key.generation && t.id == id)
            .ok_or_else(|| STALE.into())
    }

    fn begin_output(&mut self, format: Format) -> Result<(String, WordProjection), String> {
        let live = &self.editor.live;
        let projection =
            WordProjection::new(&self.base, &live.doc, &live.assets, self.key.generation)?;
        let id = Uuid::new_v4().simple().to_string();
        self.output = Some(Ticket {
            generation: self.key.generation,
            id: id.clone(),
            format,
            stage: Stage::Rendering,
        });
        Ok((id, projection))
    }

    fn finish_output(&mut self, id: String, result: MultiBodyOutput) -> Result<Receipt, String> {
        let ticket = self.ticket(&id)?;
        let format = ticket.format;
        if !matches!(ticket.stage, Stage::Rendering)
            || result.bytes.is_empty()
            || result.pages == Some(0)
            || (format == Format::Docx) != result.pages.is_none()
        {
            return Err(INVALID.into());
        }
        let (stage, pdf_base64) = match format {
            Format::Preview | Format::Print => (Stage::View, Some(STANDARD.encode(result.bytes))),
            Format::Docx | Format::Pdf => (Stage::Export(result.bytes), None),
        };
        self.output = Some(Ticket {
            generation: self.key.generation,
            id: id.clone(),
            format,
            stage,
        });
        Ok(Receipt {
            key: self.key.clone(),
            render_id: id,
            format,
            pages: result.pages,
            pdf_base64,
            path: None,
        })
    }

    fn deliver(&mut self, id: String, target: Option<String>) -> Result<Receipt, String> {
        let ticket = self.ticket(&id)?;
        let format = ticket.format;
        match (&ticket.stage, &target) {
            (Stage::Export(data), Some(path)) => atomic_write(destination(path, format)?, data)?,
            (Stage::View, None) => (),
            _ => return Err(INVALID.into()),
        }
        self.output = None;
        Ok(Receipt {
            key: self.key.clone(),
            render_id: id,
            format,
            pages: None,
            pdf_base64: None,
            path: target,
        })
    }
}

impl Sessions {
    fn rendering(&self, key: &Key, id: &str) -> bool {
        self.entries.lock().is_ok_and(|entries| {
            entries.get(&key.session_id).is_some_and(|s| {
                s.key == *key
                    && s.ticket(id)
                        .is_ok_and(|t| matches!(t.stage, Stage::Rendering))
            })
        })
    }

    fn current_output<T>(
        &self,
        dir: &Path,
        key: &Key,
        action: impl FnOnce(&mut Session) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut entries = self.entries.lock().map_err(|_| STALE)?;
        let session = entries
            .get_mut(&key.session_id)
            .filter(|s| s.key == *key)
            .ok_or(STALE)?;
        session.editor.require_idle()?;
        let revision = session.draft.publishable()?.map(str::to_owned);
        let slot = Slot::new(dir, &key.path);
        let base = session.base.clone();
        base.with_current(|_| {
            slot.check(revision.as_deref())?;
            action(session)
        })
    }
}

#[tauri::command]
pub async fn multi_body_output(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Sessions>,
    render_mgr: tauri::State<'_, RenderServiceManager>,
    request: serde_json::Value,
) -> Result<Receipt, String> {
    let sessions = sessions.inner().clone();
    let dir = super::super::od::app_recovery_dir(&app)?;
    let worker_error = |e: tokio::task::JoinError| format!("多正文输出任务失败: {e}");
    match Request::parse(request)? {
        Request::Prepare { key, format } => {
            render_mgr.bind_app_cache_if_unset(&app)?;
            let source = sessions.clone();
            let root = dir.clone();
            let start = key.clone();
            let (id, projection) = tokio::task::spawn_blocking(move || {
                source.current_output(&root, &start, |s| s.begin_output(format))
            })
            .await
            .map_err(worker_error)??;
            let task = format!("writing-{}-{id}", key.session_id);
            let result = render_mgr
                .render_multi_body_word(projection, task, format != Format::Docx, || {
                    sessions.rendering(&key, &id)
                })
                .await?;
            tokio::task::spawn_blocking(move || {
                sessions.current_output(&dir, &key, |s| s.finish_output(id, result))
            })
            .await
            .map_err(worker_error)?
        }
        Request::Publish {
            key,
            render_id,
            target,
        } => tokio::task::spawn_blocking(move || {
            sessions.current_output(&dir, &key, |s| s.deliver(render_id, Some(target)))
        })
        .await
        .map_err(worker_error)?,
        Request::Confirm { key, render_id } => tokio::task::spawn_blocking(move || {
            sessions.current_output(&dir, &key, |s| s.deliver(render_id, None))
        })
        .await
        .map_err(worker_error)?,
    }
}
