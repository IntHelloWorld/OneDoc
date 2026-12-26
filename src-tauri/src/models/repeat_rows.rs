//! The master and policy pin one pattern per fixed table. Only the ordered
//! row identities and their value maps belong to a writer.
use super::{
    studio_form::{valid_id, valid_key, valid_value},
    DocBlock, StudioFieldForm, TableGrid, TableSlot, MAX_TABLE_GRID_PARAGRAPHS,
    MAX_TABLE_GRID_ROWS, MAX_TABLE_GRID_SLOTS,
};
use serde::{de::Error, Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

pub(super) const INVALID: &str =
    "[OD_PROTECTED] 可增行表格、插入位置或填写项已变化，请重新检查设置";
const LIMIT: &str = "[OD_PROTECTED] 新增行超出表格或内容容量限制";
pub(super) const MAX_ADDED_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepeatPattern {
    pub block_id: String,
    pub pattern_row: usize,
    pub before_row: usize,
    pub occurrence_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepeatInstance {
    pub id: String,
    pub values: BTreeMap<String, String>,
}

pub(super) fn patterns<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<RepeatPattern>, D::Error> {
    let rows = super::table_layout::records(d, 1024)?;
    if rows.is_empty() {
        return Err(D::Error::custom(INVALID));
    }
    Ok(rows)
}

pub(super) fn instances<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<RepeatInstance>, D::Error> {
    let rows = super::table_layout::records(d, MAX_TABLE_GRID_ROWS)?;
    RepeatInstance::validate(&rows).map_err(D::Error::custom)?;
    Ok(rows)
}

impl RepeatInstance {
    pub(crate) fn validate(rows: &[Self]) -> Result<(), String> {
        let mut ids = HashSet::new();
        if rows.is_empty()
            || rows.len() > MAX_TABLE_GRID_ROWS
            || rows.iter().any(|row| {
                !valid_id(&row.id, "r_")
                    || !ids.insert(&row.id)
                    || row.values.len() > 256
                    || row
                        .values
                        .iter()
                        .any(|(k, v)| !valid_key(k) || v.is_empty() || !valid_value(v))
            })
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

impl DocBlock {
    pub(crate) fn repeated(&self) -> &[RepeatInstance] {
        if let Self::Table {
            grid: Some(grid), ..
        } = self
        {
            &grid.repeat_rows
        } else {
            &[]
        }
    }
}

impl StudioFieldForm {
    pub(crate) fn validate_patterns(
        &self,
        blocks: &[DocBlock],
        body: Range<usize>,
    ) -> Result<(), String> {
        if self.repeat_rows.is_empty() {
            return Ok(());
        }
        let hosts = ordered_hosts(&self.repeat_rows, blocks, body)?;
        for (rule, host) in self.repeat_rows.iter().zip(hosts) {
            rule.validate_grid(host)?;
            let mut fields: Vec<_> = self
                .occurrences
                .iter()
                .filter_map(|o| {
                    let cell = o.cell.as_ref()?;
                    (rule.block_id == o.block_id && cell.row == rule.pattern_row).then_some((
                        cell.col,
                        o.start,
                        o.end,
                        &o.occurrence_id,
                    ))
                })
                .collect();
            fields.sort_unstable();
            if !fields.iter().map(|f| f.3).eq(&rule.occurrence_ids) {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }
}

pub(super) fn ordered_hosts<'a>(
    rules: &[RepeatPattern],
    blocks: &'a [DocBlock],
    body: Range<usize>,
) -> Result<Vec<&'a DocBlock>, String> {
    let by_id: HashMap<_, _> = blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.id(), i))
        .collect();
    let mut previous = None;
    rules
        .iter()
        .map(|rule| {
            let &i = by_id.get(rule.block_id.as_str()).ok_or(INVALID)?;
            if body.contains(&i)
                || previous.is_some_and(|prev| prev >= i)
                || rule.occurrence_ids.is_empty()
                || rule.occurrence_ids.len() > 1024
            {
                return Err(INVALID.into());
            }
            previous = Some(i);
            Ok(&blocks[i])
        })
        .collect()
}

impl RepeatPattern {
    pub(super) fn validate_grid(&self, block: &DocBlock) -> Result<(), String> {
        let DocBlock::Table {
            grid: Some(grid),
            headers,
            rows,
            header_runs,
            row_runs,
            caption: None,
            ..
        } = block
        else {
            return Err(INVALID.into());
        };
        let layout = grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
        let offset = usize::from(!headers.is_empty());
        if self.pattern_row < offset
            || self.pattern_row >= self.before_row
            || self.before_row > layout.len()
        {
            return Err(INVALID.into());
        }
        let pattern = &layout[self.pattern_row];
        if pattern.slots.iter().any(|s| {
            matches!(
                s,
                TableSlot::Origin { row_span: 2.., .. } | TableSlot::Continuation { .. }
            )
        }) || layout.get(self.before_row).is_some_and(|row| {
            row.slots
                .iter()
                .any(|s| matches!(s, TableSlot::Continuation { .. }))
        }) {
            return Err("数据行或插入位置跨越纵向合并单元格，请选择其他行".into());
        }
        let count = grid.repeat_rows.len().max(1);
        if layout.len() + count > MAX_TABLE_GRID_ROWS
            || (layout.len() + count) * pattern.slots.len() > MAX_TABLE_GRID_SLOTS
        {
            return Err(LIMIT.into());
        }
        let mut paragraphs = 0;
        for (i, line) in layout.iter().enumerate() {
            let values = if i < offset {
                headers
            } else {
                &rows[i - offset]
            };
            for (col, slot) in line.slots.iter().enumerate() {
                if let TableSlot::Origin {
                    row_span,
                    paragraphs: multi,
                    ..
                } = slot
                {
                    let n = row_span
                        + if *multi {
                            values[col].matches('\n').count()
                        } else {
                            0
                        };
                    paragraphs += n * if i == self.pattern_row { count + 1 } else { 1 };
                }
            }
        }
        if paragraphs > MAX_TABLE_GRID_PARAGRAPHS {
            return Err(LIMIT.into());
        }
        Ok(())
    }

    /// Charge the pattern once per clone and the replacement for each linked
    /// location before allocating any expanded text or styled runs.
    pub(super) fn check_values(
        &self,
        block: &DocBlock,
        keys: &[&str],
        all_ids: &mut HashSet<String>,
        remaining: &mut usize,
    ) -> Result<(), String> {
        let DocBlock::Table {
            grid: Some(grid),
            headers,
            row_runs: Some(rich),
            ..
        } = block
        else {
            return Err(INVALID.into());
        };
        if grid.repeat_rows.is_empty() {
            return Ok(());
        }
        RepeatInstance::validate(&grid.repeat_rows)?;
        let row = &rich[self.pattern_row - usize::from(!headers.is_empty())];
        let cost = serde_json::to_vec(row).map_err(|e| e.to_string())?.len();
        let mut charge = |n: usize| -> Result<(), String> {
            *remaining = remaining.checked_sub(n).ok_or(LIMIT)?;
            Ok(())
        };
        let allowed: HashSet<_> = keys.iter().copied().collect();
        for instance in &grid.repeat_rows {
            if !all_ids.insert(instance.id.clone())
                || instance
                    .values
                    .keys()
                    .any(|k| !allowed.contains(k.as_str()))
            {
                return Err(INVALID.into());
            }
            charge(cost)?;
            for key in keys {
                if let Some(value) = instance.values.get(*key) {
                    charge(value.len())?;
                }
            }
        }
        Ok(())
    }
}

impl TableGrid {
    pub(crate) fn layout_position(&self, index: usize, height: usize) -> (usize, usize) {
        self.source_rows
            .as_ref()
            .map_or((index, height), |(original, rows)| (rows[index], *original))
    }
}
