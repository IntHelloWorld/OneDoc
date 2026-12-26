//! Squash a validated history to one bounded replay per changed owner,
//! field and title. A draft carries only additional live image bytes.
//! Recovery never trusts provisional IDs as native allocations.
use super::edit::{allocate, Assets, Frame};
use super::{CheckedDocument, INVALID};
use crate::common::image::asset_bytes_to_data_uri;
use crate::models::{DocBlock, MultiBodyScope};
use crate::template_pkg::authoring::multi_body::embed;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Span {
    owner_id: String,
    before_ids: Vec<String>,
    blocks: Vec<DocBlock>,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Field {
    key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after: Option<String>,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Journal {
    spans: Vec<Span>,
    fields: Vec<Field>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<[String; 2]>,
    images: BTreeMap<String, String>,
    selection: Vec<String>,
}

pub(super) fn images(assets: &Assets) -> BTreeMap<String, String> {
    assets
        .iter()
        .map(|(k, v)| (k.clone(), asset_bytes_to_data_uri(k, v)))
        .collect()
}

impl Journal {
    pub fn capture(base: &CheckedDocument, frame: &Frame) -> Result<Self, String> {
        let policy = base.policy();
        let original = base.doc();
        let old = policy.groups(&original.blocks)?;
        let new = policy.groups(&frame.doc.blocks)?;
        let mut spans = vec![];
        for ((owner, before), after) in policy.owners.iter().zip(old).zip(new) {
            if before != after {
                spans.push(Span {
                    owner_id: owner.id().into(),
                    before_ids: before.iter().map(|b| b.id().into()).collect(),
                    blocks: after.to_vec(),
                });
            }
        }
        let mut fields = vec![];
        for key in &policy.editable_field_keys {
            let before = original.fields.as_ref().and_then(|f| f.get(key));
            let after = frame.doc.fields.as_ref().and_then(|f| f.get(key));
            if before != after {
                fields.push(Field {
                    key: key.clone(),
                    before: before.cloned(),
                    after: after.cloned(),
                })
            }
        }
        let title = (original.title != frame.doc.title)
            .then(|| [original.title.clone(), frame.doc.title.clone()]);
        let mut images = BTreeMap::new();
        for (path, data) in frame.assets.iter() {
            match base.assets().get(path) {
                Some(previous) if previous != data => return Err(INVALID.into()),
                Some(_) => (),
                None => {
                    images.insert(path.clone(), asset_bytes_to_data_uri(path, data));
                }
            }
        }
        Ok(Self {
            spans,
            fields,
            title,
            images,
            selection: frame.selection.clone(),
        })
    }

    pub fn scope(&self, base: &CheckedDocument) -> MultiBodyScope {
        let known: HashSet<_> = base.doc().blocks.iter().map(DocBlock::id).collect();
        MultiBodyScope {
            owner_ids: self.spans.iter().map(|s| s.owner_id.clone()).collect(),
            fresh_ids: self
                .spans
                .iter()
                .flat_map(|s| &s.blocks)
                .filter(|b| !known.contains(b.id()))
                .map(|b| b.id().into())
                .collect(),
            field_keys: self.fields.iter().map(|f| f.key.clone()).collect(),
            allow_title: self.title.is_some(),
        }
    }

    pub fn replay(&self, base: &CheckedDocument) -> Result<Frame, String> {
        let policy = base.policy();
        let mut frame = Frame::initial(base);
        if self.spans.len() + self.fields.len() + usize::from(self.title.is_some()) > 4096 {
            return Err("恢复记录过长，请先保存文档".into());
        }
        let groups = policy.groups(&base.doc().blocks)?;
        let mut changes = self.spans.iter().peekable();
        frame.doc.blocks.clear();
        for (owner, original) in policy.owners.iter().zip(groups) {
            if let Some(change) = changes.next_if(|c| c.owner_id == owner.id()) {
                if !original.iter().map(DocBlock::id).eq(&change.before_ids)
                    || change
                        .blocks
                        .iter()
                        .any(|b| policy.block_owner_id(b.id()).as_deref() != Ok(owner.id()))
                {
                    return Err(INVALID.into());
                }
                frame.doc.blocks.extend_from_slice(&change.blocks);
            } else {
                frame.doc.blocks.extend_from_slice(original);
            }
        }
        if changes.next().is_some() {
            return Err(INVALID.into());
        }
        let mut values = frame.doc.fields.take().unwrap_or_default();
        for field in &self.fields {
            if values.get(&field.key) != field.before.as_ref() {
                return Err(INVALID.into());
            }
            if let Some(value) = &field.after {
                values.insert(field.key.clone(), value.clone());
            } else {
                values.remove(&field.key);
            }
        }
        frame.doc.fields = (!values.is_empty()).then_some(values);
        if let Some([before, after]) = &self.title {
            if &frame.doc.title != before
                || after.trim().is_empty()
                || after.chars().any(char::is_control)
            {
                return Err(INVALID.into());
            }
            frame.doc.title.clone_from(after);
        }
        for (path, uri) in &self.images {
            let mut src = uri.clone();
            embed(&mut src, Arc::make_mut(&mut frame.assets))?;
            if &src != path {
                return Err(INVALID.into());
            }
        }
        frame.prune();
        frame.select(self.selection.clone())?;
        policy.validate_change(base.doc(), &frame.doc, &self.scope(base))?;
        base.verify_editor(&frame.doc, &frame.assets)?;
        if !frame.dirty(base) || Self::capture(base, &frame)? != *self {
            return Err(INVALID.into());
        }
        Ok(frame)
    }
}

pub(super) fn remap(
    base: &CheckedDocument,
    frame: &mut Frame,
    issued: &mut HashSet<String>,
) -> Result<(), String> {
    let original: HashSet<_> = base.doc().blocks.iter().map(DocBlock::id).collect();
    let mut mapping = BTreeMap::new();
    for block in &mut frame.doc.blocks {
        if !original.contains(block.id()) {
            let id = allocate(&base.policy().block_owner_id(block.id())?, issued)?;
            mapping.insert(std::mem::replace(block.id_mut(), id.clone()), id);
        }
    }
    for id in &mut frame.selection {
        if let Some(new) = mapping.get(id) {
            id.clone_from(new)
        }
    }
    verify_live(base, frame, issued)?;
    Ok(())
}

/// Only issued history frames can be saved or restored by undo/redo.
/// Validate against the last saved baseline even after multiple saves.
pub(super) fn verify_live(
    base: &CheckedDocument,
    frame: &Frame,
    issued: &HashSet<String>,
) -> Result<MultiBodyScope, String> {
    if frame.doc.blocks.iter().any(|b| !issued.contains(b.id())) {
        return Err(INVALID.into());
    }
    let scope = Journal::capture(base, frame)?.scope(base);
    base.policy()
        .validate_change(base.doc(), &frame.doc, &scope)?;
    base.verify_editor(&frame.doc, &frame.assets)?;
    Ok(scope)
}
