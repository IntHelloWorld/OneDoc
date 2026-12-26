use super::WritingFieldForm;
use crate::models::repeat_rows::{ordered_hosts, INVALID, MAX_ADDED_BYTES};
use crate::models::{DocBlock, RepeatPattern};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

impl WritingFieldForm {
    pub(in crate::models) fn check_rows(
        &self,
        blocks: &[DocBlock],
        body: Range<usize>,
    ) -> Result<(), String> {
        let active = blocks.iter().filter(|b| !b.repeated().is_empty()).count();
        if self.repeat_rows.is_empty() {
            return if active == 0 {
                Ok(())
            } else {
                Err(INVALID.into())
            };
        }
        let hosts = ordered_hosts(&self.repeat_rows, blocks, body)?;
        if hosts.iter().filter(|b| !b.repeated().is_empty()).count() != active {
            return Err(INVALID.into());
        }
        let mut budget = MAX_ADDED_BYTES;
        let mut ids = HashSet::new();
        for (rule, block) in self.repeat_rows.iter().zip(hosts) {
            rule.validate_grid(block)?;
            // checked_runs has already witnessed the marker order and origin.
            let fields: Vec<_> = self
                .occurrences
                .iter()
                .filter(|o| {
                    rule.block_id == o.block_id
                        && o.cell.as_ref().is_some_and(|c| c.row == rule.pattern_row)
                })
                .collect();
            if !fields
                .iter()
                .map(|o| &o.occurrence_id)
                .eq(&rule.occurrence_ids)
            {
                return Err(INVALID.into());
            }
            let keys: Vec<_> = fields.iter().map(|o| o.key.as_str()).collect();
            rule.check_values(block, &keys, &mut ids, &mut budget)?;
        }
        Ok(())
    }

    pub(super) fn expand_rows(&self, blocks: &mut [DocBlock]) -> Result<(), String> {
        if !blocks.iter().any(|b| !b.repeated().is_empty()) {
            return Ok(());
        }
        let keys: HashMap<_, _> = self
            .occurrences
            .iter()
            .map(|o| (o.occurrence_id.as_str(), o.key.as_str()))
            .collect();
        for block in blocks.iter_mut().filter(|b| !b.repeated().is_empty()) {
            let rule = self
                .repeat_rows
                .iter()
                .find(|r| r.block_id == block.id())
                .ok_or(INVALID)?;
            rule.expand(block, &keys)?;
        }
        Ok(())
    }
}

impl RepeatPattern {
    fn expand(&self, block: &mut DocBlock, keys: &HashMap<&str, &str>) -> Result<(), String> {
        let DocBlock::Table {
            grid: Some(grid),
            headers,
            rows,
            row_runs: Some(rich),
            ..
        } = block
        else {
            return Err(INVALID.into());
        };
        let instances = std::mem::take(&mut grid.repeat_rows);
        let count = instances.len();
        let offset = usize::from(!headers.is_empty());
        let at = self.before_row - offset;
        let pattern = &rich[self.pattern_row - offset];
        let mut plain_rows = Vec::with_capacity(count);
        let mut styled_rows = Vec::with_capacity(count);
        for instance in instances {
            let mut cells = pattern.clone();
            let mut text = Vec::with_capacity(cells.len());
            for runs in &mut cells {
                for run in runs.iter_mut() {
                    if let Some(id) = run.field_ref.take() {
                        let key = *keys.get(id.as_str()).ok_or(INVALID)?;
                        run.text = instance.values.get(key).cloned().unwrap_or_default();
                    }
                }
                text.push(runs.iter().map(|r| r.text.as_str()).collect());
            }
            plain_rows.push(text);
            styled_rows.push(cells);
        }
        let total = rows.len() + offset;
        rows.splice(at..at, plain_rows);
        rich.splice(at..at, styled_rows);
        // Reindex sparse rules while leaving the shared immutable style
        // untouched. The compiler looks up row and cell properties by source.
        let old_rows = std::mem::take(&mut grid.rows);
        let old_cells = std::mem::take(&mut grid.cells);
        let source_rows: Vec<_> = (0..self.before_row)
            .chain(std::iter::repeat_n(self.pattern_row, count))
            .chain(self.before_row..total)
            .collect();
        for (dest, &source) in source_rows.iter().enumerate() {
            if let Ok(i) = old_rows.binary_search_by_key(&source, |r| r.row) {
                let mut rule = old_rows[i].clone();
                rule.row = dest;
                grid.rows.push(rule);
            }
            let start = old_cells.partition_point(|c| c.row < source);
            for cell in old_cells[start..].iter().take_while(|c| c.row == source) {
                let mut rule = cell.clone();
                rule.row = dest;
                grid.cells.push(rule);
            }
        }
        grid.source_rows = Some((total, source_rows));
        block.validate_table_grid()
    }
}
