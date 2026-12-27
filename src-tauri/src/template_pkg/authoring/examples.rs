//! Example membership is private authoring data. Only a verified, ordered
//! subset of whole units can be removed by the detached projection.
use super::{multi_body::blank, writing::Protection, DocBlock, OpenMaster, StudioFieldForm};
use crate::models::whole_unit;
use std::collections::HashSet;

pub(crate) fn validate<'a>(
    blocks: impl Iterator<Item = &'a DocBlock>,
    ids: &[String],
    protection: Option<&Protection>,
    form: Option<&StudioFieldForm>,
) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let examples: HashSet<_> = ids.iter().map(String::as_str).collect();
    if examples.len() != ids.len()
        || !blocks
            .filter(|b| examples.contains(b.id()) && whole_unit(b))
            .map(DocBlock::id)
            .eq(ids)
    {
        return Err("模板示例必须按原顺序引用完整且互不重复的内容".into());
    }
    if protection.is_some_and(|p| {
        p.prefix_ids
            .iter()
            .chain(&p.suffix_ids)
            .any(|id| examples.contains(id.as_str()))
    }) || form.is_some_and(|f| {
        f.occurrences
            .iter()
            .any(|o| examples.contains(o.block_id.as_str()))
    }) {
        return Err("模板示例不能保留固定范围或填写位置".into());
    }
    Ok(())
}

impl OpenMaster {
    /// All construction paths use this projection before assigning fresh
    /// instance IDs, replacing proof values or collecting image bytes.
    pub(crate) fn projected_blocks(&self) -> Vec<DocBlock> {
        without(&self.blocks, &self.example_ids, self.protection.as_ref())
    }
}

/// Preserve the section carriers and the position of the writable start.
/// Give any emptied section one neutral paragraph, retaining its first body
/// paragraph layout. The original ID remains local until instance creation.
pub(crate) fn without(
    blocks: &[DocBlock],
    ids: &[String],
    protection: Option<&Protection>,
) -> Vec<DocBlock> {
    if ids.is_empty() {
        return blocks.to_vec();
    }
    let examples: HashSet<_> = ids.iter().map(String::as_str).collect();
    let prefix = protection.map_or(0, |p| p.prefix_ids.len());
    let end = blocks.len() - protection.map_or(0, |p| p.suffix_ids.len());
    let mut out = blocks[..prefix].to_vec();
    for section in
        blocks[prefix..end].split_inclusive(|b| matches!(b, DocBlock::SectionBreak { .. }))
    {
        let mut needs_start = !section.iter().any(|b| {
            !examples.contains(b.id())
                && !matches!(
                    b,
                    DocBlock::PageBreak { .. }
                        | DocBlock::SectionBreak { .. }
                        | DocBlock::Toc { .. }
                )
        });
        for block in section {
            if !examples.contains(block.id()) {
                out.push(block.clone());
            } else if needs_start {
                let style = section
                    .iter()
                    .find(|b| matches!(b, DocBlock::Paragraph { .. }))
                    .unwrap_or(block);
                out.push(blank(block.id().into(), style));
                needs_start = false;
            }
        }
    }
    out.extend_from_slice(&blocks[end..]);
    out
}
