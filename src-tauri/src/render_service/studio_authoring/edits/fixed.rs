//! Authoring replaces one exact edge. The writing policy and the other edge
//! remain native-owned. Range coordinates always refer to this replay step.
use super::{DocBlock, Protection, STALE};
use crate::models::{PictureHorizontal, PictureVertical, StudioFixedEdge};

pub(super) fn whole_unit(block: &DocBlock) -> bool {
    match block {
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::PageBreak { .. } => true,
        DocBlock::Paragraph { artwork, runs, .. } => {
            artwork.is_none() && runs.iter().all(|r| r.math.is_none())
        }
        DocBlock::Table { caption, grid, .. } => caption.is_none() && grid.is_some(),
        DocBlock::Image {
            caption, layout, ..
        } => {
            caption.is_none()
                && layout.as_ref().is_none_or(|layout| {
                    layout.text.is_none()
                        && layout.legacy_vml != Some(true)
                        && layout.anchor.is_none_or(|anchor| {
                            anchor.horizontal != PictureHorizontal::Margin
                                && anchor.vertical != PictureVertical::Margin
                        })
                })
        }
        DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => false,
    }
}

pub(super) fn assign(
    blocks: &[DocBlock],
    protection: &mut Option<Protection>,
    edge: StudioFixedEdge,
    index: usize,
    id: &str,
    ids: Vec<String>,
) -> Result<(), String> {
    if blocks.get(index).is_none_or(|b| b.id() != id) {
        return Err(STALE.into());
    }
    let mut next = protection.clone().unwrap_or_else(|| Protection {
        prefix_ids: vec![],
        suffix_ids: vec![],
        editable_field_keys: vec![],
    });
    let previous = match edge {
        StudioFixedEdge::Prefix => &mut next.prefix_ids,
        StudioFixedEdge::Suffix => &mut next.suffix_ids,
    };
    if *previous == ids {
        return Err("固定范围没有变化".into());
    }
    let extent = previous.len().max(ids.len());
    if extent > blocks.len() {
        return Err(STALE.into());
    }
    let span = |count| match edge {
        StudioFixedEdge::Prefix => 0..count,
        StudioFixedEdge::Suffix => blocks.len() - count..blocks.len(),
    };
    // An anchor being released can be outside the new range. It must
    // nevertheless still belong to the affected edge in the live content.
    let affected = span(extent);
    if !affected.contains(&index) {
        return Err(STALE.into());
    }
    if !blocks[span(ids.len())].iter().map(DocBlock::id).eq(&ids) {
        return Err("[OD_PROTECTED] 只能从文档开头或结尾连续选择，不能分割正文".into());
    }
    if !blocks[affected].iter().all(whole_unit) {
        return Err("[OD_PROTECTED] 当前范围含无法完整确认的对象或分节，请调整选区".into());
    }
    // Existing exceptions are identified by field key only. Until ownership
    // by occurrence is known, removing any part could orphan a live exception.
    if ids.len() < previous.len() && !next.editable_field_keys.is_empty() {
        return Err("[OD_PROTECTED] 现有填写项可能关联此范围，暂时无法缩小或解除固定".into());
    }
    *previous = ids;
    // The shared replay validator checks the remaining writable middle and
    // both ordered edges immediately after this operation.
    *protection = if next.prefix_ids.is_empty() && next.suffix_ids.is_empty() {
        None
    } else {
        Some(next)
    };
    Ok(())
}
