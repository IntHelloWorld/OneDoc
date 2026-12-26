//! Replay only addressed operations. An ID prefix alone never grants access.
use super::{CheckedDocument, DocDocument, INVALID};
use crate::models::{DocBlock, MultiBodyOwner, MultiBodyPolicy, MultiBodyScope};
use crate::od_format::{multi_body_from_xml, validate_multi_body_source, MultiBodySource};
use crate::template_pkg::authoring::multi_body::{blank, embed};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use uuid::Uuid;

pub(super) type Assets = BTreeMap<String, Vec<u8>>;
const BOUNDARY: &str = "[OD_PROTECTED] 正文区、插入位置或原文已变更，不能跨固定区域编辑";
const UNCHANGED: &str = "修改内容与原文相同";

#[derive(Clone)]
pub(super) struct Frame {
    pub doc: DocDocument,
    pub assets: Arc<Assets>,
    pub selection: Vec<String>,
}

impl Frame {
    pub fn initial(base: &CheckedDocument) -> Self {
        Self {
            doc: base.doc().clone(),
            assets: Arc::new(base.assets().clone()),
            selection: vec![],
        }
    }
    pub fn same_content(&self, other: &Self) -> bool {
        self.doc.blocks == other.doc.blocks
            && self.doc.fields == other.doc.fields
            && self.doc.title == other.doc.title
            && self.assets == other.assets
    }
    pub fn dirty(&self, base: &CheckedDocument) -> bool {
        self.doc.blocks != base.doc().blocks
            || self.doc.fields != base.doc().fields
            || self.doc.title != base.doc().title
            || self.assets.as_ref() != base.assets()
    }
    pub fn select(&mut self, ids: Vec<String>) -> Result<(), String> {
        let mut available: HashSet<_> = self.doc.blocks.iter().map(DocBlock::id).collect();
        if ids.iter().any(|id| !available.remove(id.as_str())) {
            return Err(BOUNDARY.into());
        }
        self.selection = ids;
        Ok(())
    }
    pub fn prune(&mut self) {
        let mut live = HashSet::new();
        for b in &self.doc.blocks {
            if let DocBlock::Image { src, .. } = b {
                live.insert(src.as_str());
            }
        }
        if self.assets.keys().any(|k| !live.contains(k.as_str())) {
            Arc::make_mut(&mut self.assets).retain(|k, _| live.contains(k.as_str()));
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Side {
    Before,
    After,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Operation {
    Replace {
        owner_id: String,
        before: Box<DocBlock>,
        after: Box<DocBlock>,
    },
    Insert {
        owner_id: String,
        anchor_id: String,
        side: Side,
        block: Box<DocBlock>,
    },
    Remove {
        owner_id: String,
        before: Box<DocBlock>,
    },
    Move {
        owner_id: String,
        before: Box<DocBlock>,
        anchor_id: String,
        side: Side,
    },
    Field {
        field_key: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        before: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        after: Option<String>,
    },
    Title {
        before: String,
        after: String,
    },
    Source {
        owner_id: String,
        xml: String,
    },
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Effect {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner_id: Option<String>,
    pub block_ids: Vec<String>,
    #[serde(skip)]
    source_before: Vec<DocBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    field_key: Option<String>,
}

pub(super) fn allocate(owner: &str, issued: &mut HashSet<String>) -> Result<String, String> {
    let id = format!(
        "b_{}_{}",
        owner.strip_prefix("r_").ok_or(INVALID)?,
        Uuid::new_v4().simple()
    );
    if !issued.insert(id.clone()) {
        return Err(INVALID.into());
    }
    Ok(id)
}

fn position(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    owner: &str,
    id: &str,
) -> Result<usize, String> {
    if policy.block_owner_id(id)? != owner {
        return Err(BOUNDARY.into());
    }
    doc.blocks
        .iter()
        .position(|b| b.id() == id)
        .ok_or_else(|| BOUNDARY.into())
}

fn checked(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    owner: &str,
    block: &DocBlock,
) -> Result<usize, String> {
    let i = position(policy, doc, owner, block.id())?;
    if &doc.blocks[i] != block {
        return Err(BOUNDARY.into());
    }
    Ok(i)
}

fn normalize(block: &mut DocBlock, assets: &mut Arc<Assets>) -> Result<(), String> {
    MultiBodyPolicy::validate_intent_block(block)?;
    if let DocBlock::Image { src, .. } = block {
        if src.starts_with("data:") {
            embed(src, Arc::make_mut(assets))?
        } else if !assets.contains_key(src) {
            return Err("图片必须内嵌或来自当前文档的可用资源".into());
        }
    }
    Ok(())
}

impl Operation {
    pub fn typing_owner(&self) -> Option<&str> {
        match self {
            Self::Replace {
                owner_id,
                before,
                after,
            } if matches!(
                (&**before, &**after),
                (DocBlock::Paragraph { .. }, DocBlock::Paragraph { .. })
                    | (DocBlock::Heading { .. }, DocBlock::Heading { .. })
            ) =>
            {
                Some(owner_id)
            }
            _ => None,
        }
    }

    fn owner(&self) -> Option<&str> {
        match self {
            Self::Replace { owner_id, .. }
            | Self::Insert { owner_id, .. }
            | Self::Remove { owner_id, .. }
            | Self::Move { owner_id, .. }
            | Self::Source { owner_id, .. } => Some(owner_id),
            Self::Field { .. } | Self::Title { .. } => None,
        }
    }

    /// An allocation is made once. Review replays must reproduce that ID
    /// even when unrelated operations are moved to the committed document.
    pub fn apply(
        &self,
        base: &CheckedDocument,
        frame: &mut Frame,
        issued: &mut HashSet<String>,
        allocation: &mut Option<String>,
    ) -> Result<Effect, String> {
        let policy = base.policy();
        let mut scope = MultiBodyScope::default();
        if let Some(id) = self.owner() {
            if !policy
                .owners
                .iter()
                .any(|o| matches!(o,MultiBodyOwner::Writable{id:expected,..} if expected==id))
            {
                return Err(BOUNDARY.into());
            }
            scope.owner_ids.push(id.into());
        }
        let mut fresh = |owner: &str| -> Result<String, String> {
            let id = match allocation {
                Some(id) => id.clone(),
                None => {
                    let id = allocate(owner, issued)?;
                    *allocation = Some(id.clone());
                    id
                }
            };
            scope.fresh_ids.push(id.clone());
            Ok(id)
        };
        let mut doc = frame.doc.clone();
        let mut ids = vec![];
        let mut focus = None;
        let mut source_before = vec![];
        let kind = match self {
            Self::Replace {
                owner_id,
                before,
                after,
            } => {
                let index = checked(policy, &doc, owner_id, before)?;
                if before.id() != after.id() {
                    return Err(BOUNDARY.into());
                }
                let mut block = (**after).clone();
                normalize(&mut block, &mut frame.assets)?;
                doc.blocks[index] = block;
                ids.push(before.id().into());
                focus = Some(index);
                "replace"
            }
            Self::Insert {
                owner_id,
                anchor_id,
                side,
                block,
            } => {
                let index = position(policy, &doc, owner_id, anchor_id)?
                    + usize::from(matches!(side, Side::After));
                if !block.id().is_empty() || block.has_field_refs() {
                    return Err(BOUNDARY.into());
                }
                let mut block = (**block).clone();
                *block.id_mut() = fresh(owner_id)?;
                normalize(&mut block, &mut frame.assets)?;
                ids.push(block.id().into());
                doc.blocks.insert(index, block);
                focus = Some(index);
                "insert"
            }
            Self::Remove { owner_id, before } => {
                let index = checked(policy, &doc, owner_id, before)?;
                ids.push(before.id().into());
                doc.blocks.remove(index);
                let mut candidates = vec![];
                for (i, b) in doc.blocks.iter().enumerate() {
                    if !matches!(
                        b,
                        DocBlock::SectionBreak { .. } | DocBlock::PageBreak { .. }
                    ) && policy.block_owner_id(b.id())? == *owner_id
                    {
                        candidates.push(i);
                    }
                }
                focus = Some(
                    match candidates.into_iter().min_by_key(|i| i.abs_diff(index)) {
                        Some(i) => i,
                        None => {
                            let id = fresh(owner_id)?;
                            ids.push(id.clone());
                            doc.blocks.insert(index, blank(id, before));
                            index
                        }
                    },
                );
                "remove"
            }
            Self::Move {
                owner_id,
                before,
                anchor_id,
                side,
            } => {
                let from = checked(policy, &doc, owner_id, before)?;
                let to = position(policy, &doc, owner_id, anchor_id)?;
                if from == to || matches!(&**before, DocBlock::SectionBreak { .. }) {
                    return Err(BOUNDARY.into());
                }
                let index = to - usize::from(from < to) + usize::from(matches!(side, Side::After));
                let block = doc.blocks.remove(from);
                doc.blocks.insert(index, block);
                ids.push(before.id().into());
                focus = Some(index);
                "move"
            }
            Self::Field {
                field_key,
                before,
                after,
            } => {
                if !policy.editable_field_keys.contains(field_key)
                    || doc.fields.as_ref().and_then(|f| f.get(field_key)) != before.as_ref()
                {
                    return Err("[OD_PROTECTED] 填写项未声明或原值已变更".into());
                }
                let mut fields = doc.fields.take().unwrap_or_default();
                if let Some(value) = after {
                    fields.insert(field_key.clone(), value.clone());
                } else {
                    fields.remove(field_key);
                }
                doc.fields = (!fields.is_empty()).then_some(fields);
                for id in policy.form.as_ref().ok_or(INVALID)?.hosts(field_key) {
                    if !ids.iter().any(|other| other == id) {
                        ids.push(id.into())
                    }
                }
                scope.field_keys.push(field_key.clone());
                "field"
            }
            Self::Title { before, after } => {
                if before != &doc.title
                    || after.trim().is_empty()
                    || after.chars().any(char::is_control)
                {
                    return Err("文档标题无效或已变更".into());
                }
                doc.title.clone_from(after);
                scope.allow_title = true;
                "title"
            }
            Self::Source { owner_id, xml } => {
                doc = multi_body_from_xml(policy, &frame.doc, xml)?;
                validate_multi_body_source(
                    policy,
                    &frame.doc,
                    &doc,
                    MultiBodySource::Owner(owner_id),
                )?;
                for (index, (old, new)) in frame.doc.blocks.iter().zip(&mut doc.blocks).enumerate()
                {
                    if old != new {
                        source_before.push(old.clone());
                        normalize(new, &mut frame.assets)?;
                        ids.push(new.id().into());
                        focus = Some(index);
                    }
                }
                "source"
            }
        };
        if allocation.is_some() == scope.fresh_ids.is_empty() {
            return Err(BOUNDARY.into());
        }
        if doc.blocks == frame.doc.blocks
            && doc.fields == frame.doc.fields
            && doc.title == frame.doc.title
        {
            return Err(UNCHANGED.into());
        }
        policy.validate_change(&frame.doc, &doc, &scope)?;
        if let Some(i) = focus {
            frame.selection = vec![doc.blocks[i].id().into()];
        }
        frame.doc = doc;
        frame.prune();
        base.verify_editor(&frame.doc, &frame.assets)?;
        Ok(Effect {
            kind,
            owner_id: self.owner().map(str::to_owned),
            block_ids: ids,
            source_before,
            field_key: scope.field_keys.pop(),
        })
    }
}
