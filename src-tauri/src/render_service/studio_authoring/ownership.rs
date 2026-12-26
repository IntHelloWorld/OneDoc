//! A receipt records only the approved partition, never private pictures or
//! a second editable copy of a master. IDs and lineage come exclusively from
//! the checked package or from the exact native review approved by the user.
use super::multi_body::{MasterBody, MasterOwner};
use crate::common::crypto::sha256_hex;
use crate::models::{DocBlock, StudioDirectOperation as Op, StudioFieldForm, StudioRangeOwner};
use crate::template_pkg::authoring::writing::Protection;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use uuid::Uuid;

const STALE: &str = "[STUDIO_PAGE_STALE] 固定范围确认已过期，请重新选择";
const LOCKED: &str = "[OD_PROTECTED] 请先调整中间固定范围，并为每段正文保留内容";
const UNSUPPORTED: &str = "[OD_PROTECTED] 现有填写项或增行设置不能无损转换为多段正文";

#[derive(Clone)]
struct Span {
    id: String,
    lineage: String,
    fixed: bool,
    len: usize,
}

#[derive(Clone)]
pub(crate) struct Ownership(Vec<Span>);

impl Ownership {
    pub(crate) fn from_body(body: &MasterBody) -> Self {
        Self(
            body.owners
                .iter()
                .map(|o| Span {
                    id: o.id.clone(),
                    lineage: o.lineage_key.clone(),
                    fixed: o.fixed,
                    len: o.blocks.len(),
                })
                .collect(),
        )
    }

    // V3 has no owner IDs. Derive its initial partition from the immutable
    // session baseline. Never assign new IDs while replaying history.
    fn single(base: &str, n: usize, edges: Option<&Protection>) -> Result<Self, String> {
        if edges.is_some_and(|p| !p.editable_field_keys.is_empty()) {
            return Err(UNSUPPORTED.into());
        }
        let prefix = edges.map_or(0, |p| p.prefix_ids.len());
        let suffix = edges.map_or(0, |p| p.suffix_ids.len());
        if prefix + suffix >= n {
            return Err(LOCKED.into());
        }
        Ok(Self(
            [prefix, n - prefix - suffix, suffix]
                .into_iter()
                .enumerate()
                .filter(|(_, len)| *len > 0)
                .map(|(i, len)| {
                    let digest = sha256_hex(format!("{base}:{i}").as_bytes());
                    Span {
                        id: format!("r_{}", &digest[..32]),
                        lineage: format!("l_{}", &digest[32..]),
                        fixed: i != 1,
                        len,
                    }
                })
                .collect(),
        ))
    }

    pub(crate) fn edges(&self, blocks: &[DocBlock]) -> Option<Protection> {
        let first = self.0.first().filter(|s| s.fixed);
        let last = self.0.last().filter(|s| s.fixed);
        (first.is_some() || last.is_some()).then(|| Protection {
            prefix_ids: blocks
                .iter()
                .take(first.map_or(0, |s| s.len))
                .map(|b| b.id().into())
                .collect(),
            suffix_ids: blocks
                .iter()
                .skip(blocks.len() - last.map_or(0, |s| s.len))
                .map(|b| b.id().into())
                .collect(),
            editable_field_keys: vec![],
        })
    }

    pub(crate) fn visible(&self, blocks: &[DocBlock]) -> Vec<StudioRangeOwner> {
        let mut iter = blocks.iter();
        self.0
            .iter()
            .map(|s| StudioRangeOwner {
                id: s.id.clone(),
                fixed: s.fixed,
                block_ids: iter.by_ref().take(s.len).map(|b| b.id().into()).collect(),
            })
            .collect()
    }

    pub(crate) fn body(
        &self,
        blocks: &[DocBlock],
        form: &Option<StudioFieldForm>,
        examples: &[String],
    ) -> Result<MasterBody, String> {
        if self.0.iter().map(|s| s.len).sum::<usize>() != blocks.len()
            || form.as_ref().is_some_and(|f| !f.repeat_rows.is_empty())
        {
            return Err(UNSUPPORTED.into());
        }
        let mut iter = blocks.iter();
        Ok(MasterBody {
            owners: self
                .0
                .iter()
                .map(|s| MasterOwner {
                    id: s.id.clone(),
                    lineage_key: s.lineage.clone(),
                    fixed: s.fixed,
                    blocks: iter.by_ref().take(s.len).cloned().collect(),
                })
                .collect(),
            form: form.clone(),
            example_ids: examples.to_vec(),
        })
    }

    // Ordinary master edits preserve ownership. A structural edit must be
    // confined to a single writable owner, including its insertion anchor.
    pub(super) fn structural_target(&self, op: &Op) -> Result<Option<usize>, String> {
        let (start, count) = match op {
            Op::SetRepeatRow { .. }
            | Op::ClearRepeatRow { .. }
            | Op::SetFixed { .. }
            | Op::First { .. } => return Err(LOCKED.into()),
            Op::Insert { index, .. } | Op::Remove { index, .. } | Op::Layout { index, .. } => {
                (*index, 1)
            }
            Op::SetExamples(change) => (change.index, change.ids.len()),
            Op::ApplyRange { .. }
            | Op::Update { .. }
            | Op::NumberHeading { .. }
            | Op::AssignRole { .. }
            | Op::SetPage { .. }
            | Op::PlacePicture { .. }
            | Op::Bind { .. }
            | Op::Unbind { .. }
            | Op::EditField { .. } => return Ok(None),
        };
        let mut offset = 0;
        for (i, span) in self.0.iter().enumerate() {
            let end = offset + span.len;
            if !span.fixed && start >= offset && start < end && count > 0 && count <= end - start {
                return Ok(Some(i));
            }
            offset = end;
        }
        Err(LOCKED.into())
    }

    pub(super) fn resize_writable(
        &mut self,
        i: usize,
        before: usize,
        blocks: &[DocBlock],
    ) -> Result<(), String> {
        let start = self.0[..i].iter().map(|s| s.len).sum::<usize>();
        let span = &mut self.0[i];
        let len = blocks.len().checked_sub(before - span.len).ok_or(LOCKED)?;
        if !blocks[start..start + len].iter().any(|b| {
            !matches!(
                b,
                DocBlock::SectionBreak { .. } | DocBlock::PageBreak { .. }
            )
        }) {
            return Err(LOCKED.into());
        }
        span.len = len;
        Ok(())
    }
}

pub(crate) fn current(
    base: &str,
    owners: Option<&Ownership>,
    blocks: &[DocBlock],
    edges: Option<&Protection>,
    form: &Option<StudioFieldForm>,
    examples: &[String],
) -> Result<MasterBody, String> {
    if let Some(owners) = owners {
        owners.body(blocks, form, examples)
    } else {
        Ownership::single(base, blocks.len(), edges)?.body(blocks, form, examples)
    }
}

pub(crate) fn digest(value: &impl Serialize) -> Result<String, String> {
    Ok(sha256_hex(
        &serde_json::to_vec(value).map_err(|e| e.to_string())?,
    ))
}

pub(crate) struct Approved {
    before: String,
    after: Ownership,
}

#[derive(Default)]
pub(crate) struct Receipts(Mutex<HashMap<String, Approved>>);

impl Approved {
    pub(crate) fn new(
        prefix: &str,
        before: &MasterBody,
        after: &MasterBody,
    ) -> Result<Self, String> {
        Ok(Self {
            before: digest(&(prefix, before))?,
            after: Ownership::from_body(after),
        })
    }
}

impl Receipts {
    pub(crate) fn record(&self, approved: Approved) -> Result<String, String> {
        let mut map = self.0.lock().map_err(|_| STALE)?;
        // Bound branched undo history as well as the live operation sequence.
        if map.len() >= 512
            || map.values().map(|a| a.after.0.len()).sum::<usize>() + approved.after.0.len() > 65536
        {
            return Err("固定范围修改较多，请先另存并重新打开模板".into());
        }
        let id = Uuid::new_v4().simple().to_string();
        map.insert(id.clone(), approved);
        Ok(id)
    }
}

pub(super) struct Replay<'a> {
    pub base: &'a str,
    pub receipts: &'a Receipts,
    pub owners: &'a mut Option<Ownership>,
}

impl Replay<'_> {
    pub(super) fn restore(
        &mut self,
        receipt: &str,
        prefix: &str,
        blocks: &[DocBlock],
        edges: &mut Option<Protection>,
        form: &Option<StudioFieldForm>,
        examples: &[String],
    ) -> Result<(), String> {
        let body = current(
            self.base,
            self.owners.as_ref(),
            blocks,
            edges.as_ref(),
            form,
            examples,
        )?;
        let before = digest(&(prefix, body))?;
        let map = self.receipts.0.lock().map_err(|_| STALE)?;
        let approved = map
            .get(receipt)
            .filter(|r| r.before == before)
            .ok_or(STALE)?;
        *edges = approved.after.edges(blocks);
        *self.owners = (approved.after.0.iter().filter(|s| !s.fixed).count() > 1)
            .then(|| approved.after.clone());
        Ok(())
    }
}
