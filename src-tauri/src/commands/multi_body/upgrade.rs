//! Review is read-only. A ticket belongs to one clean session generation,
//! writing revision and pinned master. Applying consumes it, even on error.
use super::{Key, Sessions, Slot, State, INVALID, STALE};
use crate::commands::{authoring, od, style};
use crate::models::MultiBodyOwner;
use crate::template_pkg::with_template_write_lock;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Review {
        key: Key,
        master_revision: String,
    },
    Cancel {
        key: Key,
        review_id: String,
    },
    Apply {
        key: Key,
        review_id: String,
        target: String,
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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    key: Key,
    review_id: String,
    master_revision: String,
    previous_name: String,
    next_name: String,
    fixed_count: usize,
    writable_count: usize,
    field_count: usize,
}

fn destination<'a>(recovery: &Path, key: &Key, path: &'a str) -> Result<&'a Path, String> {
    let target = Path::new(path);
    if !target.is_absolute()
        || target == Path::new(&key.path)
        || target.components().any(|p| p == Component::ParentDir)
        || !target
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("od"))
    {
        return Err("请选择新的 .od 文件路径".into());
    }
    Slot::new(recovery, path).check(None)?;
    Ok(target)
}

impl Sessions {
    fn upgrade(&self, recovery: &Path, library: &Path, request: Request) -> Result<Review, String> {
        let key = match &request {
            Request::Review { key, .. }
            | Request::Apply { key, .. }
            | Request::Cancel { key, .. } => key,
        };
        let mut entries = self.entries.lock().map_err(|_| STALE)?;
        let session = entries
            .get_mut(&key.session_id)
            .filter(|s| s.key == *key)
            .ok_or(STALE)?;
        let (master_revision, target, review_id) = match &request {
            Request::Review {
                master_revision, ..
            } => (
                master_revision.clone(),
                None,
                Uuid::new_v4().simple().to_string(),
            ),
            Request::Apply { review_id, .. } | Request::Cancel { review_id, .. } => {
                let review = session
                    .upgrade
                    .take_if(|r| r.key == *key && r.review_id == *review_id)
                    .ok_or(STALE)?;
                let Request::Apply { target, .. } = &request else {
                    return Ok(review);
                };
                (
                    review.master_revision,
                    Some(destination(recovery, key, target)?),
                    review.review_id,
                )
            }
        };
        session.editor.require_idle()?;
        let base = &session.base;
        if session.editor.live.dirty(base) || !matches!(session.draft, State::Empty) {
            return Err("请先处理恢复草稿并保存当前文档".into());
        }
        Slot::new(recovery, &key.path).check(None)?;
        let id = &base.profile().id;
        let review = with_template_write_lock(id, || {
            let master = authoring::checked_multi_body(library, id, &master_revision)?;
            let instance = master.initialize_writing(&base.doc().title, &base.doc().updated_at)?;
            base.upgrade_copy(
                &instance.initial,
                &instance.snapshot,
                &instance.revision,
                target,
            )?;
            let policy = base.policy();
            let fixed_count = policy
                .owners
                .iter()
                .filter(|o| matches!(o, MultiBodyOwner::Fixed { .. }))
                .count();
            Ok(Review {
                key: key.clone(),
                review_id,
                master_revision,
                previous_name: base.profile().name.clone(),
                next_name: master.entry().profile.name.clone(),
                fixed_count,
                writable_count: policy.owners.len() - fixed_count,
                field_count: policy.editable_field_keys.len(),
            })
        })?;
        if target.is_none() {
            session.upgrade = Some(review.clone());
        }
        Ok(review)
    }
}

#[tauri::command]
pub async fn multi_body_upgrade(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Sessions>,
    request: serde_json::Value,
) -> Result<Review, String> {
    let recovery = od::app_recovery_dir(&app)?;
    let library = style::app_templates_dir(&app)?;
    let sessions = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        sessions.upgrade(&recovery, &library, Request::parse(request)?)
    })
    .await
    .map_err(|e| format!("模板检查失败: {e}"))?
}
