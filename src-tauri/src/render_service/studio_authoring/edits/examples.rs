//! Sample edits are replayed as one transaction. Require explicit agreement
//! on both the contiguous hosts and every binding released by a conversion.
use super::{DocBlock, HashSet, Protection, StudioFieldForm, TextRun, STALE, UNSUPPORTED};
use crate::models::{whole_unit, StudioExampleAction as Action, StudioExampleChange, TableSlot};
use crate::template_pkg::authoring::examples::without;

pub(super) fn apply(
    change: StudioExampleChange,
    blocks: &mut Vec<DocBlock>,
    examples: &mut Vec<String>,
    protection: &mut Option<Protection>,
    form: &mut Option<StudioFieldForm>,
    issued: &mut HashSet<String>,
) -> Result<(), String> {
    let StudioExampleChange {
        index,
        id,
        ids,
        action,
        unbind_ids,
        unlock_ids,
    } = change;
    let end = index.checked_add(ids.len()).ok_or(STALE)?;
    let range = blocks.get(index..end).ok_or(STALE)?;
    if ids.first() != Some(&id) || !range.iter().map(DocBlock::id).eq(&ids) {
        return Err(STALE.into());
    }
    if !range.iter().all(whole_unit) {
        return Err(UNSUPPORTED.into());
    }
    let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
    let mut marked: HashSet<_> = examples.iter().map(String::as_str).collect();
    if action == Action::Mark {
        if selected.is_subset(&marked) {
            return Err(STALE.into());
        }
        release(protection, &selected, &unlock_ids)?;
        let affected = form
            .iter()
            .flat_map(|f| &f.occurrences)
            .filter(|o| selected.contains(o.block_id.as_str()))
            .cloned()
            .collect::<Vec<_>>();
        if !affected.iter().map(|o| &o.occurrence_id).eq(&unbind_ids) {
            return Err(STALE.into());
        }
        // A linked definition can survive in live content. Do not silently
        // carry over an initial value approved before its purpose changed.
        if let Some(graph) = form {
            graph
                .occurrences
                .retain(|at| !selected.contains(at.block_id.as_str()));
            let live: HashSet<_> = graph.occurrences.iter().map(|at| &at.key).collect();
            graph.definitions.retain(|d| live.contains(&d.key));
            for d in &mut graph.definitions {
                if affected.iter().any(|at| at.key == d.key) {
                    d.initial = None;
                }
            }
            if graph.occurrences.is_empty() {
                *form = None;
            }
        }
        marked.extend(selected);
        *examples = blocks
            .iter()
            .filter(|b| marked.contains(b.id()))
            .map(|b| b.id().into())
            .collect();
        return Ok(());
    }
    if !unbind_ids.is_empty() || !unlock_ids.is_empty() || !selected.is_subset(&marked) {
        return Err(STALE.into());
    }
    if action == Action::Neutral {
        for i in index..end {
            let preceding = i.checked_sub(1).and_then(|j| blocks.get(j));
            let caption = if matches!(preceding, Some(DocBlock::Image { .. })) {
                Some("图 1　示例图片")
            } else if matches!(preceding, Some(DocBlock::Table { .. })) {
                Some("表 1　示例数据")
            } else {
                None
            };
            neutralize(&mut blocks[i], caption)?;
        }
    } else {
        if action == Action::Remove {
            *blocks = without(blocks, &ids, protection.as_ref());
            // A blank start replaces a retired selection. Give it the same
            // fresh identity on every replay without reusing the old target.
            for b in blocks.iter_mut().filter(|b| selected.contains(b.id())) {
                let key = format!("studio-blank:{}", b.id());
                let digest = crate::common::crypto::sha256_hex(key.as_bytes());
                let id = format!("b-{}", &digest[..32]);
                if !issued.insert(id.clone()) {
                    return Err(STALE.into());
                }
                *b.id_mut() = id;
            }
        }
        examples.retain(|id| !selected.contains(id.as_str()));
    }
    Ok(())
}

fn release(
    protection: &mut Option<Protection>,
    selected: &HashSet<&str>,
    expected: &[String],
) -> Result<(), String> {
    let Some(p) = protection else {
        return if expected.is_empty() {
            Ok(())
        } else {
            Err(STALE.into())
        };
    };
    let affected = p
        .prefix_ids
        .iter()
        .chain(&p.suffix_ids)
        .filter(|id| selected.contains(id.as_str()));
    if !affected.eq(expected) {
        return Err(STALE.into());
    }
    if expected.is_empty() {
        return Ok(());
    }
    if !p.editable_field_keys.is_empty() {
        return Err("请先解除原有固定范围中的填写项".into());
    }
    p.prefix_ids.retain(|id| !selected.contains(id.as_str()));
    p.suffix_ids.retain(|id| !selected.contains(id.as_str()));
    if p.prefix_ids.is_empty() && p.suffix_ids.is_empty() {
        *protection = None;
    }
    // The replay's edge validator rejects any hole or detached fixed range.
    Ok(())
}

fn neutralize(block: &mut DocBlock, caption: Option<&str>) -> Result<(), String> {
    match block {
        DocBlock::Title { text, .. } => *text = "示例文档".into(),
        DocBlock::Subtitle { text, .. } => *text = "示例副标题".into(),
        DocBlock::Heading {
            text,
            runs,
            num_prefix,
            ..
        } => {
            *text = "示例标题".into();
            *runs = None;
            *num_prefix = None;
        }
        DocBlock::Paragraph { runs, .. } => {
            *runs = vec![TextRun::plain(
                caption.unwrap_or("这是一段用于查看正文排版的示例文字。"),
            )];
        }
        DocBlock::Table {
            headers,
            rows,
            grid: Some(grid),
            header_runs,
            row_runs,
            ..
        } => {
            let layout = grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
            let has_header = !headers.is_empty();
            for (i, row) in layout.iter().enumerate() {
                for (j, slot) in row.slots.iter().enumerate() {
                    if let TableSlot::Origin { paragraphs, .. } = slot {
                        let suffix = if *paragraphs { "\n示例" } else { "" };
                        if has_header && i == 0 {
                            headers[j] = format!("栏目 {}{suffix}", j + 1);
                        } else {
                            let row = i - usize::from(has_header);
                            rows[row][j] = format!("示例 {}-{}{suffix}", row + 1, j + 1);
                        }
                    }
                }
            }
            *header_runs = None;
            *row_runs = None;
        }
        DocBlock::Image { src, alt, .. } => {
            *src = neutral_picture()?;
            *alt = None;
        }
        DocBlock::PageBreak { .. } => {}
        DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. }
        | DocBlock::Table { grid: None, .. } => return Err(UNSUPPORTED.into()),
    }
    Ok(())
}

// A small deterministic illustration without source pixels or metadata.
fn neutral_picture() -> Result<String, String> {
    let mut rgb = Vec::with_capacity(240 * 135 * 3);
    for y in 0..135_i32 {
        for x in 0..240_i32 {
            let color = if y > 50 + (x - 151).abs() / 2 {
                [52, 107, 149]
            } else if y > 64 + (x - 72).abs() / 2 {
                [114, 176, 184]
            } else if (x - 72).pow(2) + (y - 36).pow(2) < 180 {
                [225, 156, 57]
            } else {
                [226, 240, 250]
            };
            rgb.extend(color);
        }
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 240, 135);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(&rgb).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(crate::common::image::asset_bytes_to_data_uri(
        "sample.png",
        &bytes,
    ))
}
