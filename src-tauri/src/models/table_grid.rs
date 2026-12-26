use super::{DocBlock, TextRun};
use serde::{de::Error, Deserialize, Deserializer, Serialize};

pub const MAX_TABLE_GRID_COLUMNS: usize = 64;
pub const MAX_TABLE_GRID_ROWS: usize = 4096;
pub const MAX_TABLE_GRID_SLOTS: usize = 65_536;
pub const MAX_TABLE_GRID_PARAGRAPHS: usize = 65_536;

// One paragraph per physical cell, including each vertical continuation.
// Additional paragraphs in an origin consume the same budget.
#[derive(Default)]
struct ParagraphBudget(usize);
impl ParagraphBudget {
    fn charge(&mut self, count: usize) -> Result<(), String> {
        self.0 = self.0.saturating_add(count);
        if self.0 > MAX_TABLE_GRID_PARAGRAPHS {
            return Err("表格网格的段落数超出范围".into());
        }
        Ok(())
    }
}

/// Sparse metadata for a rectangular table. Coordinates include the optional
/// header row. Unspecified positions outside a merge are ordinary cells.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableGrid {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::heading_layout::deserialize_layout_ref"
    )]
    pub layout_ref: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "nonempty"
    )]
    pub rows: Vec<TableGridRow>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "nonempty"
    )]
    pub cells: Vec<TableGridCell>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "super::repeat_rows::instances"
    )]
    pub repeat_rows: Vec<super::RepeatInstance>,
    // Only the validated print projection can remap layout rule indices.
    #[serde(skip)]
    pub(crate) source_rows: Option<(usize, Vec<usize>)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableGridRow {
    pub row: usize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before: Option<usize>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableGridCell {
    pub row: usize,
    pub col: usize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub col_span: Option<usize>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub row_span: Option<usize>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub paragraphs: Option<bool>,
}

pub(super) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

fn nonempty<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Vec<T>, D::Error> {
    let entries = Vec::deserialize(d)?;
    if entries.is_empty() {
        return Err(D::Error::custom("空的表格网格属性列表应省略"));
    }
    Ok(entries)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TableSlot {
    Origin {
        col_span: usize,
        row_span: usize,
        paragraphs: bool,
    },
    /// A physical Word cell below the origin of a vertical merge.
    Continuation {
        col_span: usize,
    },
    /// A column to the right of an origin or continuation within its span.
    Covered,
    Omitted,
}

const SINGLE: TableSlot = TableSlot::Origin {
    col_span: 1,
    row_span: 1,
    paragraphs: false,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpandedTableRow {
    pub before: usize,
    pub after: usize,
    pub slots: Vec<TableSlot>,
}

/// Input from ODXML or a DOCX reader after folding vertical continuations
/// into row spans. Only origins occur in this sequence.
#[derive(Debug, Clone)]
pub struct PhysicalTableRow {
    pub before: usize,
    pub after: usize,
    pub cells: Vec<PhysicalTableCell>,
}

#[derive(Debug, Clone)]
pub struct PhysicalTableCell {
    pub col_span: usize,
    pub row_span: usize,
    pub paragraphs: bool,
    pub runs: Vec<TextRun>,
}

pub type TableRunMatrix = Vec<Vec<Vec<TextRun>>>;

fn check_dimensions(height: usize, width: usize) -> Result<(), String> {
    if !(1..=MAX_TABLE_GRID_ROWS).contains(&height)
        || !(1..=MAX_TABLE_GRID_COLUMNS).contains(&width)
        || height * width > MAX_TABLE_GRID_SLOTS
    {
        return Err("表格网格行列数或总格数超出范围".into());
    }
    Ok(())
}

fn check_offsets(before: usize, after: usize, width: usize) -> Result<(), String> {
    if before >= width || after >= width - before {
        return Err("表格行两端的省略列数超出范围".into());
    }
    Ok(())
}

impl TableGrid {
    /// Derive the width from the first row before allocating the dense matrix.
    /// Each column holds the exclusive end row of its active vertical merge.
    pub fn from_physical(rows: Vec<PhysicalTableRow>) -> Result<(Self, TableRunMatrix), String> {
        let height = rows.len();
        let first = rows.first().ok_or("表格网格不能为空")?;
        let width = first.cells.iter().try_fold(
            first
                .before
                .checked_add(first.after)
                .ok_or("表格列数溢出")?,
            |w, cell| w.checked_add(cell.col_span).ok_or("表格列数溢出"),
        )?;
        check_dimensions(height, width)?;
        let mut budget = ParagraphBudget::default();
        let mut grid = Self::default();
        let mut dense = Vec::with_capacity(height);
        let mut occupied_until = vec![0; width];
        for (
            row,
            PhysicalTableRow {
                before,
                after,
                cells,
            },
        ) in rows.into_iter().enumerate()
        {
            check_offsets(before, after, width)?;
            let end = width - after;
            if occupied_until[..before]
                .iter()
                .chain(&occupied_until[end..])
                .any(|&n| n > row)
            {
                return Err("表格省略列与纵向合并单元格重叠".into());
            }
            if before > 0 || after > 0 {
                grid.rows.push(TableGridRow {
                    row,
                    before: (before > 0).then_some(before),
                    after: (after > 0).then_some(after),
                });
            }
            let mut runs = vec![Vec::new(); width];
            let mut col = before;
            for cell in cells {
                while col < end && occupied_until[col] > row {
                    col += 1;
                }
                if !(1..=end - col).contains(&cell.col_span)
                    || !(1..=height - row).contains(&cell.row_span)
                {
                    return Err("合并单元格的行列跨度超出表格范围".into());
                }
                let span = &mut occupied_until[col..col + cell.col_span];
                if span.iter().any(|&n| n > row) {
                    return Err("表格合并范围重叠".into());
                }
                budget.charge(cell.row_span)?;
                if cell.paragraphs {
                    for run in &cell.runs {
                        budget.charge(run.text.matches('\n').count())?;
                    }
                }
                span.fill(row + cell.row_span);
                if cell.runs.iter().any(|r| r.math.is_some())
                    || (cell.paragraphs
                        && (!cell.runs.iter().any(|r| r.text.contains('\n'))
                            || cell.runs.iter().any(|r| r.text.contains('\r'))))
                {
                    return Err("表格单元格的段落或文字无效".into());
                }
                if cell.col_span > 1 || cell.row_span > 1 || cell.paragraphs {
                    grid.cells.push(TableGridCell {
                        row,
                        col,
                        col_span: (cell.col_span > 1).then_some(cell.col_span),
                        row_span: (cell.row_span > 1).then_some(cell.row_span),
                        paragraphs: cell.paragraphs.then_some(true),
                    });
                }
                runs[col] = cell.runs;
                col += cell.col_span;
            }
            if occupied_until[col..end].iter().any(|&n| n <= row) {
                return Err("表格网格各行的列数不一致".into());
            }
            dense.push(runs);
        }
        Ok((grid, dense))
    }

    fn slots(&self, height: usize, width: usize) -> Result<Vec<ExpandedTableRow>, String> {
        if let Some(id) = &self.layout_ref {
            super::validate_layout_id(id)?;
        }
        check_dimensions(height, width)?;
        if self.rows.len() > height || self.cells.len() > height * width {
            return Err("表格网格属性数量超出范围".into());
        }
        let mut layout = vec![
            ExpandedTableRow {
                before: 0,
                after: 0,
                slots: vec![SINGLE; width],
            };
            height
        ];
        let mut previous = None;
        for entry in &self.rows {
            if entry.row >= height || previous.is_some_and(|n| n >= entry.row) {
                return Err("表格行索引越界、重复或乱序".into());
            }
            previous = Some(entry.row);
            if (entry.before.is_none() && entry.after.is_none())
                || entry.before == Some(0)
                || entry.after == Some(0)
            {
                return Err("表格省略列数需为正整数".into());
            }
            let row = &mut layout[entry.row];
            row.before = entry.before.unwrap_or(0);
            row.after = entry.after.unwrap_or(0);
            check_offsets(row.before, row.after, width)?;
            row.slots[..row.before].fill(TableSlot::Omitted);
            row.slots[width - row.after..].fill(TableSlot::Omitted);
        }
        let mut previous = None;
        for cell in &self.cells {
            let (row, col) = (cell.row, cell.col);
            if row >= height || col >= width || previous.is_some_and(|p| p >= (row, col)) {
                return Err("表格单元格索引越界、重复或乱序".into());
            }
            previous = Some((row, col));
            if cell.col_span.is_some_and(|n| n < 2)
                || cell.row_span.is_some_and(|n| n < 2)
                || cell.paragraphs == Some(false)
                || (cell.col_span.is_none() && cell.row_span.is_none() && cell.paragraphs.is_none())
            {
                return Err("表格单元格属性冗余或无效".into());
            }
            let col_span = cell.col_span.unwrap_or(1);
            let row_span = cell.row_span.unwrap_or(1);
            if col_span > width - col || row_span > height - row {
                return Err("合并单元格的行列跨度超出表格范围".into());
            }
            for (offset, target) in layout[row..row + row_span].iter_mut().enumerate() {
                let span = &mut target.slots[col..col + col_span];
                if span.iter().any(|&slot| slot != SINGLE) {
                    return Err("表格合并范围与其他单元格或省略列重叠".into());
                }
                span[0] = if offset == 0 {
                    TableSlot::Origin {
                        col_span,
                        row_span,
                        paragraphs: cell.paragraphs.is_some(),
                    }
                } else {
                    TableSlot::Continuation { col_span }
                };
                span[1..].fill(TableSlot::Covered);
            }
        }
        Ok(layout)
    }

    /// Validate both representations together. In particular, rich runs may
    /// never mask a stale edit or place hidden content under a merged cell.
    pub fn expand(
        &self,
        headers: &[String],
        rows: &[Vec<String>],
        header_runs: Option<&[Vec<TextRun>]>,
        row_runs: Option<&[Vec<Vec<TextRun>>]>,
    ) -> Result<Vec<ExpandedTableRow>, String> {
        let has_header = !headers.is_empty();
        let width = if has_header {
            headers.len()
        } else {
            rows.first().map_or(0, Vec::len)
        };
        let layout = self.slots(rows.len() + usize::from(has_header), width)?;
        if header_runs.is_some_and(|h| h.len() != headers.len())
            || row_runs.is_some_and(|r| r.len() != rows.len())
        {
            return Err("表格文字与富文本行数不一致".into());
        }
        let mut budget = ParagraphBudget::default();
        for (index, row) in layout.iter().enumerate() {
            let (text, rich) = if has_header && index == 0 {
                (headers, header_runs)
            } else {
                let i = index - usize::from(has_header);
                (
                    rows[i].as_slice(),
                    row_runs.map(|matrix| matrix[i].as_slice()),
                )
            };
            if text.len() != width || rich.is_some_and(|cells| cells.len() != width) {
                return Err("表格文字或富文本列数与网格不一致".into());
            }
            for (col, slot) in row.slots.iter().enumerate() {
                let value = text[col].as_str();
                let runs = rich.map(|cells| &cells[col]);
                if let TableSlot::Origin {
                    row_span,
                    paragraphs,
                    ..
                } = slot
                {
                    budget.charge(*row_span)?;
                    if *paragraphs {
                        budget.charge(value.matches('\n').count())?;
                    }
                    if *paragraphs && (!value.contains('\n') || value.contains('\r')) {
                        return Err("多段落单元格缺少段落分隔符".into());
                    }
                    if let Some(runs) = runs {
                        check_cell_runs(value, runs)?;
                    }
                } else if !value.is_empty() || runs.is_some_and(|r| !r.is_empty()) {
                    return Err("表格合并覆盖格和省略列必须为空".into());
                }
            }
        }
        Ok(layout)
    }
}

fn check_cell_runs(mut text: &str, runs: &[TextRun]) -> Result<(), String> {
    for run in runs {
        if run.math.is_some() {
            return Err("表格暂不支持公式".into());
        }
        text = text
            .strip_prefix(&run.text)
            .ok_or("表格文字与富文本不一致")?;
    }
    if !text.is_empty() {
        return Err("表格文字与富文本不一致".into());
    }
    Ok(())
}

impl DocBlock {
    pub(crate) fn validate_table_grid(&self) -> Result<(), String> {
        if let Self::Table {
            headers,
            rows,
            header_runs,
            row_runs,
            grid: Some(grid),
            ..
        } = self
        {
            grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
        }
        Ok(())
    }
}

/// Split at paragraph boundaries while preserving styles and empty paragraphs.
pub fn split_cell_paragraphs(runs: &[TextRun]) -> Vec<Vec<TextRun>> {
    let mut paragraphs = Vec::new();
    let mut paragraph = Vec::new();
    for run in runs {
        let mut style = run.clone();
        style.text = String::new();
        for (i, text) in run.text.split('\n').enumerate() {
            if i > 0 {
                paragraphs.push(std::mem::take(&mut paragraph));
            }
            if !text.is_empty() {
                paragraph.push(TextRun {
                    text: text.into(),
                    ..style.clone()
                });
            }
        }
    }
    paragraphs.push(paragraph);
    paragraphs
}

#[cfg(test)]
mod tests;
