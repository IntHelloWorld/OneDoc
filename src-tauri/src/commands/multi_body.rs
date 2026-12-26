//! Only a native instance can publish or recover a multiple-owner document.
//! Hold the session lock before taking the document write lock, never across
//! an await. The frontend sends versioned requests, never an authority record.
use crate::models::{DocDocument, MultiBodyPolicy, OdPackagePayload};
use crate::od_format::{read_for_editor, CheckedDocument, EditorDocument};
use crate::recovery::multi_body::Slot;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

mod draft;
use draft::{Change, State};
#[cfg(test)]
mod tests;

const INVALID: &str = "[OD_PROTECTED] 多正文写作操作无效";
const STALE: &str = "[OD_REVISION_CONFLICT] 文档或写作版本已变更，请重新打开";
const MAX_OPEN: usize = 8;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Key {
    session_id: String,
    generation: u64,
    path: String,
    doc_id: String,
    disk_revision: String,
    writing_revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    key: Key,
    policy: MultiBodyPolicy,
    dirty: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<draft::Info>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_issue: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPayload {
    #[serde(flatten)]
    payload: OdPackagePayload,
    #[serde(skip_serializing_if = "Option::is_none")]
    multi_body: Option<View>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Save { key: Key },
    SaveAs { key: Key, target: String },
    Checkpoint { key: Key, changes: Vec<Change> },
    Restore { key: Key, revision: String },
    Discard { key: Key, revision: String },
    Close { key: Key },
}

impl Request {
    fn parse(value: serde_json::Value) -> Result<Self, String> {
        let request: Self =
            serde_json::from_value(value.clone()).map_err(|e| format!("{INVALID}: {e}"))?;
        // Legacy nested run decoders can normalize nulls, tuple records and
        // unknown members. A recovery intent must survive decoding exactly.
        if serde_json::to_value(&request).map_err(|e| e.to_string())? != value {
            return Err(INVALID.into());
        }
        Ok(request)
    }

    fn key(&self) -> &Key {
        match self {
            Self::Save { key }
            | Self::SaveAs { key, .. }
            | Self::Checkpoint { key, .. }
            | Self::Restore { key, .. }
            | Self::Discard { key, .. }
            | Self::Close { key } => key,
        }
    }
}

struct Session {
    key: Key,
    base: CheckedDocument,
    document: DocDocument,
    changes: Vec<Change>,
    draft: State,
}

impl Session {
    fn new(path: String, base: CheckedDocument) -> Self {
        let key = Key {
            session_id: Uuid::new_v4().simple().to_string(),
            generation: 0,
            path,
            doc_id: base.doc().id.clone(),
            disk_revision: base.disk_revision().into(),
            writing_revision: base.writing_revision().into(),
        };
        Self {
            key,
            document: base.doc().clone(),
            base,
            changes: Vec::new(),
            draft: State::Empty,
        }
    }

    fn response(&self) -> Result<DesktopPayload, String> {
        let payload = self.base.editor_payload(&self.key.path, &self.document)?;
        let (recovery, recovery_issue) = match &self.draft {
            State::Empty | State::Restored(_) => (None, None),
            State::Pending(info) => (Some(info.clone()), None),
            State::Invalid(reason) => (None, Some(reason.clone())),
        };
        Ok(DesktopPayload {
            payload,
            multi_body: Some(View {
                key: self.key.clone(),
                policy: self.base.policy().clone(),
                dirty: !self.changes.is_empty(),
                recovery,
                recovery_issue,
            }),
        })
    }

    fn publish(&self, dir: &Path, target: Option<&str>) -> Result<Self, String> {
        let source = Path::new(&self.key.path);
        let slot = Slot::new(dir, &self.key.path);
        let expected = self.draft.publishable()?;
        let destination = match target {
            Some(path) => {
                let out = Path::new(path);
                if !out.is_absolute()
                    || out == source
                    || !out
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("od"))
                {
                    return Err("另存为需要新的 .od 文件路径".into());
                }
                Slot::new(dir, path).check(None)?;
                out
            }
            None => source,
        };
        let (checked, scope) = draft::replay(&self.base, &self.changes)?;
        if checked.blocks != self.document.blocks
            || checked.fields != self.document.fields
            || checked.title != self.document.title
        {
            return Err(INVALID.into());
        }
        slot.check(expected)?;
        let saved = self.base.save(
            source,
            destination,
            &self.document,
            self.base.assets(),
            &scope,
        )?;
        if let Some(path) = target {
            return Ok(Self::new(path.into(), saved));
        }
        let mut next = Self::new(self.key.path.clone(), saved);
        next.key.session_id.clone_from(&self.key.session_id);
        next.key.generation = self.key.generation + 1;
        if let Some(revision) = expected {
            if let Err(e) = slot.retire(revision) {
                // The document has already committed. Preserve the recovery
                // evidence and surface cleanup failure with the new pins.
                next.draft = State::Invalid(e);
            }
        }
        Ok(next)
    }
}

#[derive(Clone, Default)]
pub struct Sessions {
    entries: Arc<Mutex<HashMap<String, Session>>>,
}

fn admit(
    entries: &mut HashMap<String, Session>,
    session: Session,
) -> Result<DesktopPayload, String> {
    if entries.len() >= MAX_OPEN {
        return Err("同时打开的写作会话过多，请先关闭其他文档".into());
    }
    let response = session.response()?;
    entries.insert(session.key.session_id.clone(), session);
    Ok(response)
}

impl Sessions {
    pub(super) fn open(&self, dir: &Path, path: String) -> Result<DesktopPayload, String> {
        let base = match read_for_editor(Path::new(&path))? {
            EditorDocument::Ordinary(payload) => {
                return Ok(DesktopPayload {
                    payload: *payload,
                    multi_body: None,
                })
            }
            EditorDocument::Multiple(base) => *base,
        };
        if !Path::new(&path).is_absolute() {
            return Err(INVALID.into());
        }
        let mut entries = self.entries.lock().map_err(|_| STALE)?;
        let mut session = Session::new(path, base);
        let slot = Slot::new(dir, &session.key.path);
        session.draft = session.base.with_current(|identity| {
            Ok(draft::inspect(
                &session.base,
                &session.key,
                &slot,
                &identity,
            ))
        })?;
        admit(&mut entries, session)
    }

    fn execute(&self, dir: &Path, request: Request) -> Result<Option<DesktopPayload>, String> {
        let mut entries = self.entries.lock().map_err(|_| STALE)?;
        let key = request.key();
        if matches!(request, Request::Close { .. }) {
            if entries.get(&key.session_id).is_some_and(|s| s.key != *key) {
                return Err(STALE.into());
            }
            entries.remove(&key.session_id);
            return Ok(None);
        }
        if matches!(request, Request::SaveAs { .. }) && entries.len() >= MAX_OPEN {
            return Err("请先关闭其他写作会话".into());
        }
        let session = entries
            .get_mut(&key.session_id)
            .filter(|s| s.key == *key)
            .ok_or(STALE)?;
        let slot = Slot::new(dir, &key.path);
        match request {
            Request::Save { .. } => *session = session.publish(dir, None)?,
            Request::SaveAs { target, .. } => {
                let copy = session.publish(dir, Some(&target))?;
                return admit(&mut entries, copy).map(Some);
            }
            Request::Checkpoint { changes, .. } => session.checkpoint(&slot, changes)?,
            Request::Restore { revision, .. } => session.restore(&slot, &revision)?,
            Request::Discard { revision, .. } => {
                session.draft.require_pending(&revision)?;
                session.base.with_current(|_| slot.retire(&revision))?;
                session.draft = State::Empty;
            }
            Request::Close { .. } => unreachable!("handled before session lookup"),
        }
        session.response().map(Some)
    }
}

#[tauri::command]
pub async fn multi_body_session(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Sessions>,
    request: serde_json::Value,
) -> Result<Option<DesktopPayload>, String> {
    let dir = super::od::app_recovery_dir(&app)?;
    let sessions = sessions.inner().clone();
    tokio::task::spawn_blocking(move || sessions.execute(&dir, Request::parse(request)?))
        .await
        .map_err(|e| format!("写作会话任务失败: {e}"))?
}
