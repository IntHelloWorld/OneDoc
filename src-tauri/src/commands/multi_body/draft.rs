//! Only the writer owns a recovery record. The client's checkpoint consists
//! of scoped before/after operations on an already acknowledged session.
use super::{
    edit::Frame,
    journal::{remap, Journal},
    Key, Session, INVALID, STALE,
};
use crate::common::crypto::{current_iso_utc, sha256_hex};
use crate::models::{DocBlock, DocDocument, MultiBodyScope, TextRun};
use crate::od_format::{multi_body_to_xml, CheckedDocument};
use crate::recovery::{
    multi_body::{source_key, Slot},
    MAX_RECOVERY_XML_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const FORMAT: &str = "onedoc-multibody-recovery";
const LIMIT: usize = 4096;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    owner_id: String,
    block_id: String,
    before: Vec<TextRun>,
    after: Vec<TextRun>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    format: String,
    schema_version: u32,
    file_identity: String,
    path: String,
    doc_id: String,
    disk_revision: String,
    writing_revision: String,
    saved_at: String,
    title: String,
    xml: String,
    changes: Vec<Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    journal: Option<Journal>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Info {
    pub(super) revision: String,
    saved_at: String,
}

#[derive(Clone)]
pub(super) enum State {
    Empty,
    Pending(Info),
    Restored(Info),
    Invalid(String),
}

impl State {
    pub(super) fn publishable(&self) -> Result<Option<&str>, String> {
        match self {
            Self::Empty => Ok(None),
            Self::Restored(info) => Ok(Some(&info.revision)),
            Self::Pending(_) => Err("请先恢复或明确放弃当前草稿".into()),
            Self::Invalid(reason) => Err(reason.clone()),
        }
    }

    pub(super) fn require_pending(&self, revision: &str) -> Result<(), String> {
        if matches!(self,Self::Pending(info) if info.revision == revision) {
            Ok(())
        } else {
            Err(STALE.into())
        }
    }
}

// This operation cannot transfer IDs, change paragraph properties, move a
// marker or introduce assets. The same replay is used on save and restore.
pub(super) fn replay(
    base: &CheckedDocument,
    changes: &[Change],
) -> Result<(DocDocument, MultiBodyScope), String> {
    if changes.len() > LIMIT {
        return Err("多正文恢复记录过长，请先保存文档".into());
    }
    let mut doc = base.doc().clone();
    let mut scope = MultiBodyScope::default();
    let indices: HashMap<_, _> = base
        .doc()
        .blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.id(), i))
        .collect();
    for (i, change) in changes.iter().enumerate() {
        let deny = || format!("{INVALID} changes[{i}] 正文位置、原文或修改内容无效");
        let index = indices.get(change.block_id.as_str()).ok_or_else(deny)?;
        if base.policy().block_owner_id(&change.block_id)? != change.owner_id {
            return Err(deny());
        }
        let DocBlock::Paragraph {
            runs,
            artwork: None,
            ..
        } = &mut doc.blocks[*index]
        else {
            return Err(deny());
        };
        if *runs != change.before
            || change.before == change.after
            || change
                .before
                .iter()
                .chain(&change.after)
                .any(|run| run.field_ref.is_some() || run.math.is_some())
        {
            return Err(deny());
        }
        runs.clone_from(&change.after);
        if !scope.owner_ids.contains(&change.owner_id) {
            scope.owner_ids.push(change.owner_id.clone());
        }
    }
    base.policy().validate_change(base.doc(), &doc, &scope)?;
    // Serialization also verifies round-trip precision and picture limits.
    multi_body_to_xml(base.policy(), &doc)?;
    Ok((doc, scope))
}

pub(super) struct Verified {
    pub(super) info: Info,
    pub(super) frame: Frame,
}

fn verify(
    bytes: &[u8],
    base: &CheckedDocument,
    key: &Key,
    identity: &str,
) -> Result<Verified, String> {
    let record: Record =
        serde_json::from_slice(bytes).map_err(|e| format!("多正文恢复草稿格式无效: {e}"))?;
    if record.format != FORMAT
        || record.schema_version != 1
        || record.file_identity != identity
        || record.path != source_key(&key.path)
        || record.doc_id != key.doc_id
        || record.disk_revision != key.disk_revision
        || record.writing_revision != key.writing_revision
        || (record.changes.is_empty() != record.journal.is_some())
        || record.saved_at.is_empty()
        || record.xml.len() > MAX_RECOVERY_XML_BYTES
        || serde_json::to_vec(&record).map_err(|e| e.to_string())? != bytes
    {
        return Err("[OD_REVISION_CONFLICT] 恢复草稿与当前文档或写作版式不符，已保留原草稿".into());
    }
    let frame = match record.journal {
        Some(journal) => journal.replay(base)?,
        None => {
            let (doc, _) = replay(base, &record.changes)?;
            let mut frame = Frame::initial(base);
            frame.doc = doc;
            if !frame.dirty(base) {
                return Err(INVALID.into());
            }
            frame
        }
    };
    if record.title != frame.doc.title
        || record.xml != multi_body_to_xml(base.policy(), &frame.doc)?
    {
        return Err(format!("{INVALID} 草稿与操作记录不一致"));
    }
    Ok(Verified {
        info: Info {
            revision: sha256_hex(bytes),
            saved_at: record.saved_at,
        },
        frame,
    })
}

pub(super) fn inspect(base: &CheckedDocument, key: &Key, slot: &Slot, identity: &str) -> State {
    match slot.read().and_then(|raw| {
        raw.map(|bytes| verify(&bytes, base, key, identity))
            .transpose()
    }) {
        Ok(Some(verified)) => State::Pending(verified.info),
        Ok(None) => State::Empty,
        Err(reason) => State::Invalid(reason),
    }
}

impl Session {
    pub(super) fn checkpoint(&mut self, slot: &Slot, changes: Vec<Change>) -> Result<(), String> {
        let revision = self.draft.publishable()?;
        let staged = !changes.is_empty();
        let live = &self.editor.live;
        let (doc, journal) = if staged {
            self.editor.require_idle()?;
            if live.dirty(&self.base) {
                return Err("已有未保存的修改，不能用另一份草稿替换".into());
            }
            (replay(&self.base, &changes)?.0, None)
        } else {
            if !live.dirty(&self.base) {
                return Err("当前文档没有可恢复的修改".into());
            }
            (live.doc.clone(), Some(Journal::capture(&self.base, live)?))
        };
        let xml = multi_body_to_xml(self.base.policy(), &doc)?;
        let info = self.base.with_current(|identity| {
            let record = Record {
                format: FORMAT.into(),
                schema_version: 1,
                file_identity: identity.clone(),
                path: source_key(&self.key.path),
                doc_id: self.key.doc_id.clone(),
                disk_revision: self.key.disk_revision.clone(),
                writing_revision: self.key.writing_revision.clone(),
                title: doc.title,
                xml,
                changes,
                journal,
                saved_at: current_iso_utc(),
            };
            let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
            let checked = verify(&bytes, &self.base, &self.key, &identity)?;
            if !staged && !checked.frame.same_content(live) {
                return Err(INVALID.into());
            }
            slot.publish(&bytes, revision)?;
            Ok(checked.info)
        })?;
        self.draft = if staged {
            State::Pending(info)
        } else {
            State::Restored(info)
        };
        Ok(())
    }

    pub(super) fn restore(&mut self, slot: &Slot, revision: &str) -> Result<(), String> {
        self.draft.require_pending(revision)?;
        let mut result = self.base.with_current(|identity| {
            let bytes = slot.read()?.ok_or(STALE)?;
            if sha256_hex(&bytes) != revision {
                return Err(STALE.into());
            }
            verify(&bytes, &self.base, &self.key, &identity)
        })?;
        let mut editor = self.editor.clone();
        remap(&self.base, &mut result.frame, &mut editor.issued)?;
        editor.commit(result.frame, None);
        self.key.generation += 1;
        self.editor = editor;
        self.output = None;
        self.draft = State::Restored(result.info);
        Ok(())
    }
}
