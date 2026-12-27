//! One-way projection from the authoring proof. Remove the original characters,
//! keep one independently typed anchor per occurrence, and initialize only the
//! writer values deliberately declared by the author.
use super::*;
use crate::models::{StudioFieldForm, StudioFieldOccurrence};
use std::collections::BTreeMap;

// Cloning the source run for every surviving slice would also copy its
// entire proof string. Only the local typography belongs to a new fragment.
fn fragment(source: &TextRun, text: &str) -> TextRun {
    TextRun {
        text: text.into(),
        field_ref: None,
        math: None,
        bold: source.bold,
        italic: source.italic,
        underline: source.underline,
        superscript: source.superscript,
        code: source.code,
        color: source.color.clone(),
        typography: source.typography.clone(),
    }
}

fn replace(runs: &mut Vec<TextRun>, occurrences: &[StudioFieldOccurrence]) -> Result<(), String> {
    if runs
        .iter()
        .any(|r| r.math.is_some() || r.field_ref.is_some())
    {
        return Err(INVALID.into());
    }
    // Convert sorted UTF-16 boundaries to UTF-8 in one pass. Neither an
    // oversized offset nor a split surrogate may be rounded or clipped.
    let length = runs.iter().map(|r| r.text.len()).sum();
    let mut chars = runs.iter().flat_map(|r| r.text.chars());
    let mut position = 0;
    let mut byte = 0;
    let mut boundary = |target: usize, selected: bool| -> Result<usize, String> {
        while position < target {
            let ch = chars.next().ok_or(INVALID)?;
            if selected && matches!(ch, '\r' | '\n' | '\t') {
                return Err(INVALID.into());
            }
            position += ch.len_utf16();
            byte += ch.len_utf8();
        }
        if position != target {
            return Err(INVALID.into());
        }
        Ok(byte)
    };
    let mut output = Vec::new();
    let mut offset = 0;
    let mut remaining = runs.iter();
    let mut current = remaining.next();
    let mut cursor = 0;
    let mut copy_to = |target: usize, output: &mut Vec<TextRun>, copy: bool| {
        while let Some(run) = current {
            let end = offset + run.text.len();
            if copy && cursor < target.min(end) {
                output.push(fragment(
                    run,
                    &run.text[cursor - offset..target.min(end) - offset],
                ));
            }
            cursor = end.min(target);
            if target < end {
                break;
            }
            offset = end;
            current = remaining.next();
        }
        current.or_else(|| runs.last())
    };
    for item in occurrences {
        let start = boundary(item.start, false)?;
        let end = boundary(item.end, true)?;
        let mut marker = copy_to(start, &mut output, true)
            .map_or_else(|| TextRun::plain("\u{fffc}"), |r| fragment(r, "\u{fffc}"));
        marker.field_ref = Some(item.occurrence_id.clone());
        output.push(marker);
        copy_to(end, &mut output, false);
    }
    copy_to(length, &mut output, true);
    *runs = output;
    Ok(())
}

fn line(values: &[String]) -> Vec<Vec<TextRun>> {
    values
        .iter()
        .map(|s| {
            if s.is_empty() {
                vec![]
            } else {
                vec![TextRun::plain(s)]
            }
        })
        .collect()
}

fn bind_cells(block: &mut DocBlock, items: &[StudioFieldOccurrence]) -> Result<(), String> {
    let DocBlock::Table {
        grid: Some(grid),
        header_runs,
        row_runs,
        headers,
        rows,
        caption: None,
        ..
    } = block
    else {
        return Err(INVALID.into());
    };
    let slots = grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
    let offset = usize::from(!headers.is_empty());
    for group in items.chunk_by(|a, b| a.cell == b.cell) {
        let StudioFieldCell { row, col } = *group[0].cell.as_ref().ok_or(INVALID)?;
        if !matches!(
            slots.get(row).and_then(|r| r.slots.get(col)),
            Some(TableSlot::Origin { .. })
        ) {
            return Err(INVALID.into());
        }
        let (value, runs) = if row < offset {
            let rich = header_runs.get_or_insert_with(|| line(headers));
            (&mut headers[col], &mut rich[col])
        } else {
            let rich = row_runs.get_or_insert_with(|| rows.iter().map(|r| line(r)).collect());
            (&mut rows[row - offset][col], &mut rich[row - offset][col])
        };
        replace(runs, group)?;
        *value = runs.iter().map(|r| r.text.as_str()).collect();
    }
    block.validate_table_grid()
}

impl WritingFieldForm {
    /// Reuse the exact marker projection to verify a detached native host.
    /// The caller derives the span from the sealed blank XML and fixed grid.
    pub(crate) fn bind_block(
        block: &mut DocBlock,
        group: &[StudioFieldOccurrence],
    ) -> Result<(), String> {
        if let DocBlock::Paragraph {
            runs,
            artwork: None,
            ..
        } = block
        {
            if group.iter().any(|o| o.cell.is_some()) {
                return Err(INVALID.into());
            }
            replace(runs, group)
        } else {
            bind_cells(block, group)
        }
    }

    pub(crate) fn targets(
        &self,
    ) -> impl Iterator<Item = (&str, &str, &str, Option<&StudioFieldCell>)> {
        self.occurrences.iter().map(|o| {
            (
                o.block_id.as_str(),
                o.key.as_str(),
                o.occurrence_id.as_str(),
                o.cell.as_ref(),
            )
        })
    }

    pub(crate) fn initialize(
        mut source: StudioFieldForm,
        old_ids: &[String],
        doc: &mut DocDocument,
    ) -> Result<Self, String> {
        let index = old_ids
            .iter()
            .enumerate()
            .map(|(i, id)| (id, i))
            .collect::<HashMap<_, _>>();
        if old_ids.len() != doc.blocks.len()
            || index.len() != old_ids.len()
            || source
                .occurrences
                .iter()
                .any(|o| !index.contains_key(&o.block_id))
        {
            return Err(INVALID.into());
        }
        source.occurrences.sort_by_key(|o| {
            (
                index[&o.block_id],
                o.cell.as_ref().map(|c| (c.row, c.col)),
                o.start,
                o.end,
            )
        });
        let mut occurrences = Vec::new();
        for group in source.occurrences.chunk_by(|a, b| a.block_id == b.block_id) {
            let block = &mut doc.blocks[index[&group[0].block_id]];
            Self::bind_block(block, group)?;
            occurrences.extend(group.iter().map(|o| Occurrence {
                occurrence_id: o.occurrence_id.clone(),
                key: o.key.clone(),
                block_id: block.id().into(),
                cell: o.cell.clone(),
            }));
        }
        let mut defaults = BTreeMap::new();
        let definitions = source
            .definitions
            .into_iter()
            .map(|d| {
                if let Some(value) = d.initial {
                    defaults.insert(d.key.clone(), value);
                }
                Definition {
                    key: d.key,
                    label: d.label,
                }
            })
            .collect();
        doc.fields = (!defaults.is_empty()).then_some(defaults);
        for rule in &mut source.repeat_rows {
            let i = *index.get(&rule.block_id).ok_or(INVALID)?;
            rule.block_id = doc.blocks[i].id().to_owned();
        }
        let form = Self {
            definitions,
            occurrences,
            repeat_rows: source.repeat_rows,
        };
        form.checked_runs(&doc.blocks)?;
        Ok(form)
    }
}
