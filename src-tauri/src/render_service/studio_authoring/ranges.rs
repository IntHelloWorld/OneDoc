//! Interior changes work only on whole units of an already resolved logical
//! selection. The Studio session keeps the complete review until confirmation.
use crate::models::DocBlock;
use crate::template_pkg::authoring::multi_body::{MasterBody, MasterOwner};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ops::Range;
use uuid::Uuid;

#[cfg(test)]
mod tests;

const STALE: &str = "[STUDIO_PAGE_STALE] 模板、选区或固定范围已变化，请重新选择";
const INVALID: &str = "[OD_PROTECTED] 请在相邻正文区内选择连续的完整内容";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StudioRangeRequest {
    pub session_id: String,
    pub revision: u64,
    pub generation: String,
    pub input_sha256: String,
    pub direct_draft: crate::models::StudioDirectDraft,
    pub action: StudioRangeAction,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum StudioRangeAction {
    Fix {
        ids: Vec<String>,
    },
    Resize {
        owner_id: String,
        ids: Vec<String>,
    },
    Release {
        owner_id: String,
        ids: Vec<String>,
    },
    Confirm {
        review_id: String,
        impact: Box<RangeImpact>,
    },
    Cancel {
        review_id: String,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum StudioRangeResult {
    Review {
        review_id: String,
        impact: Box<RangeImpact>,
    },
    Confirmed {
        receipt: String,
    },
    Cancelled,
}

/// Both parts come from native state. Reverting the visible content does not
/// roll back the generation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RangeRevision {
    pub master_revision: String,
    pub generation: u64,
}

pub enum RangeAction {
    Fix,
    Resize { owner_id: String },
    Release { owner_id: String },
}

pub struct RangeEdit {
    pub revision: RangeRevision,
    pub action: RangeAction,
    /// Complete before-images of the proposed lock, or of the old lock for
    /// release. A table fragment or an anchor without its drawing cannot match.
    pub blocks: Vec<DocBlock>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnershipChange {
    pub block_id: String,
    pub from_owner: String,
    pub to_owner: String,
    pub was_fixed: bool,
    pub now_fixed: bool,
}

/// Include all linked occurrences, even if only one host changes owner.
/// Retiring a span and merging locks both require review of this exact list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RangeImpact {
    pub revision: RangeRevision,
    pub moves: Vec<OwnershipChange>,
    pub retired_owner_ids: Vec<String>,
    pub table_ids: Vec<String>,
    pub anchor_ids: Vec<String>,
    pub section_ids: Vec<String>,
    pub occurrence_ids: Vec<String>,
    pub single_writable_span: bool,
}

pub struct RangeReview {
    before: MasterBody,
    after: MasterBody,
    impact: RangeImpact,
}

impl RangeReview {
    pub fn impact(&self) -> &RangeImpact {
        &self.impact
    }

    /// Return a separate draft. When the last interior lock disappears this
    /// cannot become a v4 package. A separate save must check representability.
    pub fn confirm(
        self,
        current: &MasterBody,
        revision: &RangeRevision,
        approved: &RangeImpact,
    ) -> Result<MasterBody, String> {
        if revision != &self.impact.revision || current != &self.before {
            return Err(STALE.into());
        }
        if approved != &self.impact {
            return Err("[OD_PROTECTED] 请重新确认全部受影响的区域、对象和填写项".into());
        }
        Ok(self.after)
    }
}

pub fn review_range(
    current: &MasterBody,
    revision: &RangeRevision,
    edit: RangeEdit,
) -> Result<RangeReview, String> {
    if &edit.revision != revision
        || revision.master_revision.len() != 64
        || !revision
            .master_revision
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(STALE.into());
    }
    current.validate_draft()?;
    let first = edit.blocks.first().ok_or(INVALID)?;
    let mut blocks = current.owners.iter().flat_map(|owner| &owner.blocks);
    let start = blocks.position(|b| b == first).ok_or(STALE)?;
    if !blocks.take(edit.blocks.len() - 1).eq(&edit.blocks[1..]) {
        return Err(STALE.into());
    }
    let selected = start..start + edit.blocks.len();
    let mut after = current.clone();
    match edit.action {
        RangeAction::Fix => split(&mut after.owners, selected)?,
        RangeAction::Resize { owner_id } => {
            change_lock(&mut after.owners, &owner_id, selected, false)?
        }
        RangeAction::Release { owner_id } => {
            change_lock(&mut after.owners, &owner_id, selected, true)?
        }
    }
    after.validate_draft()?;
    let impact = impact(current, &after, edit.revision);
    Ok(RangeReview {
        before: current.clone(),
        after,
        impact,
    })
}

fn new_owner(fixed: bool, blocks: Vec<DocBlock>) -> MasterOwner {
    MasterOwner {
        id: format!("r_{}", Uuid::new_v4().simple()),
        lineage_key: format!("l_{}", Uuid::new_v4().simple()),
        fixed,
        blocks,
    }
}

// A new interior lock must leave real content on both sides. Extension of
// an existing lock instead requires its explicit owner ID.
fn split(owners: &mut Vec<MasterOwner>, selected: Range<usize>) -> Result<(), String> {
    let mut start = 0;
    for (i, owner) in owners.iter_mut().enumerate() {
        let end = start + owner.blocks.len();
        if !owner.fixed && start < selected.start && selected.end < end {
            let right = owner.blocks.split_off(selected.end - start);
            let lock = owner.blocks.split_off(selected.start - start);
            owners.splice(
                i + 1..i + 1,
                [new_owner(true, lock), new_owner(false, right)],
            );
            return Ok(());
        }
        start = end;
    }
    Err(INVALID.into())
}

fn change_lock(
    owners: &mut Vec<MasterOwner>,
    id: &str,
    selected: Range<usize>,
    release: bool,
) -> Result<(), String> {
    let i = owners
        .iter()
        .position(|o| o.id == id && o.fixed)
        .ok_or(STALE)?;
    if i == 0 || i + 1 == owners.len() {
        return Err(INVALID.into());
    }
    let start = owners[..i].iter().map(|o| o.blocks.len()).sum::<usize>();
    let end = start + owners[i].blocks.len();
    let window = start - owners[i - 1].blocks.len()..end + owners[i + 1].blocks.len();
    if release {
        if selected != (start..end) {
            return Err(STALE.into());
        }
    } else if selected.start < window.start
        || selected.end > window.end
        || selected.end <= start
        || selected.start >= end
        || selected == (start..end)
    {
        return Err(INVALID.into());
    }

    let [left, lock, right] = &mut owners[i - 1..=i + 1] else {
        unreachable!("verified interior lock has two neighbors")
    };
    left.blocks.append(&mut lock.blocks);
    left.blocks.append(&mut right.blocks);
    if !release {
        right.blocks = left.blocks.split_off(selected.end - window.start);
        lock.blocks = left.blocks.split_off(selected.start - window.start);
    }
    // Consuming a complete neighbor can join two or three fixed runs.
    // Retain the leftmost surviving identity, including its lineage.
    owners.retain(|owner| !owner.blocks.is_empty());
    owners.dedup_by(|later, earlier| {
        if later.fixed != earlier.fixed {
            return false;
        }
        earlier.blocks.append(&mut later.blocks);
        true
    });
    Ok(())
}

fn impact(before: &MasterBody, after: &MasterBody, revision: RangeRevision) -> RangeImpact {
    let surviving: HashSet<_> = after.owners.iter().map(|o| &o.id).collect();
    let mut result = RangeImpact {
        revision,
        moves: vec![],
        retired_owner_ids: before
            .owners
            .iter()
            .filter(|o| !surviving.contains(&o.id))
            .map(|o| o.id.clone())
            .collect(),
        table_ids: vec![],
        anchor_ids: vec![],
        section_ids: vec![],
        occurrence_ids: vec![],
        single_writable_span: after.owners.iter().filter(|o| !o.fixed).count() == 1,
    };
    let old = before
        .owners
        .iter()
        .flat_map(|o| o.blocks.iter().map(move |b| (o, b)));
    let new = after
        .owners
        .iter()
        .flat_map(|o| std::iter::repeat_n(o, o.blocks.len()));
    let mut moved = HashSet::new();
    for ((from, block), to) in old.zip(new) {
        if from.id == to.id {
            continue;
        }
        moved.insert(block.id());
        result.moves.push(OwnershipChange {
            block_id: block.id().into(),
            from_owner: from.id.clone(),
            to_owner: to.id.clone(),
            was_fixed: from.fixed,
            now_fixed: to.fixed,
        });
        match block {
            DocBlock::Table { .. } => result.table_ids.push(block.id().into()),
            DocBlock::SectionBreak { .. } => result.section_ids.push(block.id().into()),
            DocBlock::Paragraph {
                artwork: Some(_), ..
            }
            | DocBlock::Image { .. } => result.anchor_ids.push(block.id().into()),
            DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Heading { .. }
            | DocBlock::Paragraph { artwork: None, .. }
            | DocBlock::List { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Divider { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::Toc { .. } => {}
        }
    }
    if let Some(form) = &before.form {
        let keys: HashSet<_> = form
            .occurrences
            .iter()
            .filter(|o| moved.contains(o.block_id.as_str()))
            .map(|o| &o.key)
            .collect();
        result.occurrence_ids = form
            .occurrences
            .iter()
            .filter(|o| keys.contains(&o.key))
            .map(|o| o.occurrence_id.clone())
            .collect();
    }
    result
}
