//! Replay against session-owned content. Each operation modifies a single
//! verified block or one complete outer edge of the existing master.
use super::ownership::{digest, Replay};
use crate::models::{
    DocBlock, StudioDirectChanges, StudioDirectOperation, StudioFieldForm, StudioInsertSide,
    TableGrid, TextRun,
};
use crate::template_pkg::authoring::writing::Protection;
use std::collections::HashSet;

use crate::template_pkg::raster;
mod examples;
mod fields;
mod fixed;
mod layout;
mod role;
mod text;

#[cfg(test)]
mod tests;

const STALE: &str = "[STUDIO_PAGE_STALE] 模板内容或编辑目标已变化，请重新选择";
const UNSUPPORTED: &str = "当前对象不支持这项编辑，请选择普通段落、表格或图片";
const FORMAT: &str = "请仅修改选中文字或图片，保留原有样式、换行和其他内容";

pub(super) fn apply(
    blocks: &mut Vec<DocBlock>,
    replay: Replay<'_>,
    changes: StudioDirectChanges,
    protection: &mut Option<Protection>,
    form: &mut Option<StudioFieldForm>,
    profile: &mut crate::models::StyleProfile,
    example_ids: &mut Vec<String>,
) -> Result<(), String> {
    if changes.base_hash != replay.base {
        return Err(STALE.into());
    }
    // Keep retired IDs reserved too. A removed target must never come back
    // as an unrelated insertion later in the same replay.
    let mut issued: HashSet<String> = blocks.iter().map(|b| b.id().to_owned()).collect();
    // A destination from an older master may predate image intake validation.
    // Decode at most once per host. Updates validate replacement bytes and
    // removal permanently retires the ID.
    let mut checked_pictures = HashSet::new();
    fields::reserve(form, &mut issued);
    let mut replay = replay;
    let mut prefix = changes.base_hash;
    let last = changes
        .operations
        .iter()
        .rposition(|op| matches!(op, StudioDirectOperation::ApplyRange { .. }));
    for (index, op) in changes.operations.into_iter().enumerate() {
        fields::guard_patterns(form.as_ref(), &op)?;
        let target_owner = replay
            .owners
            .as_ref()
            .map(|p| p.structural_target(&op))
            .transpose()?
            .flatten();
        let before = blocks.len();
        let next = if last.is_some_and(|last| index < last) {
            Some(digest(&(&prefix, &op))?)
        } else {
            None
        };
        match op {
            StudioDirectOperation::ApplyRange { receipt } => {
                replay.restore(&receipt, &prefix, blocks, protection, form, example_ids)?;
            }
            StudioDirectOperation::SetPage {
                page,
                header_footer,
            } => {
                layout::set_page(profile, *page, *header_footer)?;
            }
            StudioDirectOperation::NumberHeading {
                index,
                id,
                enabled,
                migration,
            } => {
                let current = target(blocks, index, &id)?;
                if form
                    .as_ref()
                    .is_some_and(|f| f.occurrences.iter().any(|o| o.block_id == id))
                {
                    return Err("此标题含有填写项，请先解除绑定再调整编号".into());
                }
                layout::number_heading(current, enabled, migration)?;
            }
            StudioDirectOperation::Layout {
                index,
                id,
                insert,
                block,
            } => {
                let removed = !insert && block.is_none();
                layout::edit(blocks, index, &id, insert, block.map(|b| *b), &mut issued)?;
                if removed {
                    example_ids.retain(|example| example != &id);
                }
            }
            StudioDirectOperation::AssignRole { index, id, role } => {
                let current = target(blocks, index, &id)?;
                if form
                    .as_ref()
                    .is_some_and(|f| f.occurrences.iter().any(|o| o.block_id == id))
                {
                    return Err("此段含有填写项，请先解除绑定再更换用途".into());
                }
                role::assign(current, role, profile)?;
            }
            StudioDirectOperation::PlacePicture {
                index,
                id,
                placement,
            } => {
                let current = target(blocks, index, &id)?;
                if let DocBlock::Image { src, .. } = current {
                    if checked_pictures.insert(id.clone()) {
                        raster::validate(src)?;
                    }
                }
                placement.place(current, profile)?;
                if protection
                    .as_ref()
                    .is_some_and(|p| p.prefix_ids.contains(&id) || p.suffix_ids.contains(&id))
                    && !crate::models::whole_unit(current)
                {
                    return Err("[OD_PROTECTED] 此图片版式会使固定范围无法完整选择或解除".into());
                }
            }
            StudioDirectOperation::SetExamples(change) => {
                examples::apply(change, blocks, example_ids, protection, form, &mut issued)?;
            }
            StudioDirectOperation::SetFixed {
                edge,
                index,
                id,
                ids,
            } => {
                fixed::assign(blocks, protection, edge, index, &id, ids)?;
            }
            StudioDirectOperation::First { block } => {
                if !blocks.is_empty() {
                    return Err(STALE.into());
                }
                validate_insertion(&block, &mut issued)?;
                blocks.push(*block);
            }
            StudioDirectOperation::Insert {
                index,
                id,
                side,
                block,
            } => {
                target(blocks, index, &id)?;
                validate_insertion(&block, &mut issued)?;
                blocks.insert(
                    index + usize::from(matches!(side, StudioInsertSide::After)),
                    *block,
                );
            }
            StudioDirectOperation::SetRepeatRow {
                index,
                id,
                pattern_row,
                before_row,
                occurrence_ids,
            } => {
                target(blocks, index, &id)?;
                fields::set_pattern(
                    form.as_mut().ok_or(STALE)?,
                    blocks,
                    protection.as_ref().ok_or("请先固定表格")?,
                    crate::models::RepeatPattern {
                        block_id: id,
                        pattern_row,
                        before_row,
                        occurrence_ids,
                    },
                )?;
            }
            StudioDirectOperation::ClearRepeatRow { index, id } => {
                target(blocks, index, &id)?;
                let rules = &mut form.as_mut().ok_or(STALE)?.repeat_rows;
                let pos = rules.iter().position(|r| r.block_id == id).ok_or(STALE)?;
                rules.remove(pos);
            }
            StudioDirectOperation::Bind {
                index,
                id,
                occurrence,
                definition,
                expected,
            } => {
                let host = target(blocks, index, &id)?;
                let reserved = protection
                    .as_ref()
                    .map_or(&[][..], |p| p.editable_field_keys.as_slice());
                fields::bind(
                    form,
                    &mut issued,
                    host,
                    occurrence,
                    definition,
                    &expected,
                    reserved,
                )?;
            }
            StudioDirectOperation::EditField {
                index,
                id,
                occurrence_id,
                definition,
            } => {
                target(blocks, index, &id)?;
                fields::edit(form, &id, &occurrence_id, definition)?;
            }
            StudioDirectOperation::Unbind {
                index,
                id,
                occurrence_id,
            } => {
                target(blocks, index, &id)?;
                fields::unbind(form, &id, &occurrence_id)?;
            }
            StudioDirectOperation::Remove {
                index,
                id,
                unbind_ids,
            } => {
                let current = target(blocks, index, &id)?;
                if matches!(
                    current,
                    DocBlock::Table {
                        caption: Some(_),
                        ..
                    } | DocBlock::Image {
                        caption: Some(_),
                        ..
                    }
                ) || matches!(current, DocBlock::Image { layout: Some(layout), .. } if layout.text.is_some())
                {
                    return Err("移除对象会同时删除题注或锚点文字，请先选择独立对象".into());
                }
                fields::remove(form, &id, unbind_ids)?;
                blocks.remove(index);
                example_ids.retain(|example| example != &id);
            }
            StudioDirectOperation::Update { index, id, block } => {
                let current = target(blocks, index, &id)?;
                fields::check_update(form.as_ref(), current, &block)?;
                update(current, &block)?;
            }
        }
        if let Some(hash) = next {
            prefix = hash;
        }
        if let Some(owners) = replay.owners.as_mut() {
            if let Some(i) = target_owner {
                owners.resize_writable(i, before, blocks)?;
            }
            // V4 validates its own fixed units, examples and field graph
            // together when rebuilding the complete master.
            continue;
        }
        if let Some(fixed) = protection.as_ref() {
            fixed.validate(blocks)?;
        }
        if form.iter().flat_map(|f| &f.repeat_rows).any(|rule| {
            protection.as_ref().is_none_or(|p| {
                !p.prefix_ids.contains(&rule.block_id) && !p.suffix_ids.contains(&rule.block_id)
            })
        }) {
            return Err("请先解除表格的增行设置".into());
        }
        crate::template_pkg::authoring::examples::validate(
            blocks.iter(),
            example_ids,
            protection.as_ref(),
            form.as_ref(),
        )?;
    }
    layout::validate_sections(blocks, profile)
}

fn target<'a>(
    blocks: &'a mut [DocBlock],
    index: usize,
    id: &str,
) -> Result<&'a mut DocBlock, String> {
    let block = blocks
        .get_mut(index)
        .filter(|b| b.id() == id)
        .ok_or(STALE)?;
    let supported = match block {
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Image { .. } => true,
        DocBlock::Paragraph { artwork, runs, .. } => {
            artwork.is_none() && runs.iter().all(|r| r.math.is_none())
        }
        DocBlock::Table { grid, .. } => grid.is_some(),
        DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => false,
    };
    if !supported {
        return Err(UNSUPPORTED.into());
    }
    Ok(block)
}

fn reserve_id(id: &str, issued: &mut HashSet<String>) -> Result<(), String> {
    let valid = id.strip_prefix("b-").is_some_and(|s| {
        s.len() == 32
            && s.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    });
    if !valid || !issued.insert(id.into()) {
        return Err("新内容标识无效或重复".into());
    }
    Ok(())
}

fn validate_insertion(block: &DocBlock, issued: &mut HashSet<String>) -> Result<(), String> {
    reserve_id(block.id(), issued)?;
    match block {
        DocBlock::Paragraph {
            runs,
            layout_ref: None,
            artwork: None,
            indent: None,
            align: None,
            ..
        } if matches!(runs.as_slice(), [run] if run == &TextRun::plain(&run.text)) => {
            text::single_line(&runs[0].text)
        }
        DocBlock::Table {
            headers,
            rows,
            caption: None,
            header_runs: None,
            row_runs: None,
            col_widths: None,
            col_aligns: None,
            grid: Some(grid),
            ..
        } if **grid == TableGrid::default() => {
            block.validate_table_grid()?;
            headers
                .iter()
                .chain(rows.iter().flatten())
                .try_for_each(|s| text::single_line(s))
        }
        DocBlock::Image {
            src,
            layout: None,
            caption: None,
            alt: None,
            align: None,
            width_mm: None,
            ..
        } => raster::validate(src),
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Paragraph { .. }
        | DocBlock::Table { .. }
        | DocBlock::Image { .. }
        | DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => Err(UNSUPPORTED.into()),
    }
}

/// Change only the whitelisted data in this private replay. Comparing the
/// result with the submitted block rejects modifications to every other field,
/// including fields added to existing block types in future.
fn update(current: &mut DocBlock, proposed: &DocBlock) -> Result<(), String> {
    if current.id() != proposed.id() {
        return Err(STALE.into());
    }
    match current {
        DocBlock::Title { text, .. } | DocBlock::Subtitle { text, .. } => {
            let (DocBlock::Title { text: next, .. } | DocBlock::Subtitle { text: next, .. }) =
                proposed
            else {
                return Err(UNSUPPORTED.into());
            };
            text::check(text, next, None, None, false)?;
            text.clone_from(next);
        }
        DocBlock::Heading { text, runs, .. } => {
            let DocBlock::Heading {
                text: next,
                runs: rich,
                ..
            } = proposed
            else {
                return Err(UNSUPPORTED.into());
            };
            text::check(text, next, runs.as_deref(), rich.as_deref(), false)?;
            text.clone_from(next);
            runs.clone_from(rich);
        }
        DocBlock::Paragraph { runs, .. } => {
            let DocBlock::Paragraph { runs: next, .. } = proposed else {
                return Err(UNSUPPORTED.into());
            };
            text::check(
                &text::join(runs),
                &text::join(next),
                Some(runs),
                Some(next),
                true,
            )?;
            runs.clone_from(next);
        }
        DocBlock::Image { src, .. } => {
            let DocBlock::Image { src: next, .. } = proposed else {
                return Err(UNSUPPORTED.into());
            };
            if src == next {
                return Err("请选择其他图片".into());
            }
            raster::validate(next)?;
            src.clone_from(next);
        }
        DocBlock::Table { .. } => update_cell(current, proposed)?,
        DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => return Err(UNSUPPORTED.into()),
    }
    if current != proposed {
        return Err(FORMAT.into());
    }
    Ok(())
}

fn update_cell(current: &mut DocBlock, proposed: &DocBlock) -> Result<(), String> {
    let DocBlock::Table {
        headers: names,
        rows: data,
        header_runs: styled_names,
        row_runs: styled_data,
        grid: Some(_),
        ..
    } = proposed
    else {
        return Err(UNSUPPORTED.into());
    };
    // A covered or omitted grid slot must stay empty in both representations.
    // Both matrices have already been checked for shape and text/run parity.
    proposed.validate_table_grid()?;
    let DocBlock::Table {
        headers,
        rows,
        header_runs,
        row_runs,
        ..
    } = current
    else {
        return Err(UNSUPPORTED.into());
    };
    if rows.len() != data.len() || headers.len() != names.len() {
        return Err(FORMAT.into());
    }
    let mut changed = false;
    let mut edit_row = |values: &mut [String],
                        next: &[String],
                        mut runs: Option<&mut [Vec<TextRun>]>,
                        rich: Option<&[Vec<TextRun>]>| {
        if values.len() != next.len() || runs.is_some() != rich.is_some() {
            return Err(FORMAT.to_string());
        }
        for (col, (old, new)) in values.iter_mut().zip(next).enumerate() {
            if old == new {
                continue;
            }
            if changed {
                return Err("一次只能修改一个单元格".into());
            }
            let before = runs.as_deref_mut().map(|cells| &mut cells[col]);
            let after = rich.map(|cells| &cells[col]);
            text::check(
                old,
                new,
                before.as_deref().map(Vec::as_slice),
                after.map(Vec::as_slice),
                true,
            )?;
            old.clone_from(new);
            if let (Some(runs), Some(next)) = (before, after) {
                runs.clone_from(next);
            }
            changed = true;
        }
        Ok(())
    };
    edit_row(
        headers,
        names,
        header_runs.as_deref_mut(),
        styled_names.as_deref(),
    )?;
    for (r, (row, next)) in rows.iter_mut().zip(data).enumerate() {
        edit_row(
            row,
            next,
            row_runs.as_mut().map(|v| v[r].as_mut_slice()),
            styled_data.as_ref().map(|v| v[r].as_slice()),
        )?;
    }
    if !changed {
        return Err(FORMAT.into());
    }
    Ok(())
}
