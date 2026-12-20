use super::outline::{ParsedTable, ParsedTableCell, ParsedTableRow, VerticalMerge};
use crate::common::text::{has_rich_runs, runs_plain_text};
use crate::models::{
    DocBlock, PhysicalTableCell, PhysicalTableRow, TableGrid, TableRunMatrix, TextRun,
    MAX_TABLE_GRID_COLUMNS, MAX_TABLE_GRID_ROWS, MAX_TABLE_GRID_SLOTS,
};

impl ParsedTable {
    pub(super) fn uses_grid(&self) -> bool {
        self.grid_error.is_some()
            || self.rows.iter().any(|row| {
                row.before.unwrap_or(0) > 0
                    || row.after.unwrap_or(0) > 0
                    || row.cells.iter().any(|cell| {
                        cell.grid_span.unwrap_or(1) > 1
                            || cell.vertical_merge == Some(VerticalMerge::Continue)
                            || cell.paragraphs.len() > 1
                    })
            })
    }
}

pub(super) struct ImportedTable {
    pub(super) headers: Vec<String>,
    pub(super) grid: Option<Box<TableGrid>>,
    rows: Vec<Vec<String>>,
    col_widths: Option<Vec<f64>>,
    header_runs: Option<Vec<Vec<TextRun>>>,
    row_runs: Option<TableRunMatrix>,
}

impl ImportedTable {
    pub(super) fn into_block(self, id: String, caption: Option<String>) -> DocBlock {
        DocBlock::Table {
            id,
            caption,
            headers: self.headers,
            rows: self.rows,
            col_widths: self.col_widths,
            col_aligns: None,
            header_runs: self.header_runs,
            row_runs: self.row_runs,
            grid: self.grid,
        }
    }
}

pub(super) fn import_table(table: &ParsedTable) -> Result<ImportedTable, String> {
    if let Some(reason) = &table.grid_error {
        return Err(reason.clone());
    }
    let Some(first) = table.rows.first() else {
        return Err("表格缺少首行".into());
    };
    if !table.uses_grid() {
        // Keep the established plain string and ragged-row conversion for simple tables.
        // Charge only cells synthesized by padding, before allocating any padded rows.
        let mut remaining = MAX_TABLE_GRID_SLOTS;
        for row in &table.rows[1..] {
            let missing = first.cells.len().saturating_sub(row.cells.len());
            remaining = remaining
                .checked_sub(missing)
                .ok_or("普通表格需要补齐的空白单元格过多")?;
        }
        // Direct typography opts a simple cell into a matching rich run matrix,
        // including leading/trailing space. Retain legacy trimming for plain cells.
        let mut dense = Vec::with_capacity(table.rows.len());
        for row in &table.rows {
            let mut cells = Vec::with_capacity(first.cells.len());
            for (col, cell) in row.cells.iter().enumerate() {
                let runs = cell
                    .paragraphs
                    .first()
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let styled = runs.iter().any(|run| run.typography.is_some());
                if col >= first.cells.len() {
                    if styled {
                        return Err("普通表格行超出首行宽度，无法保留带格式的单元格".into());
                    }
                    continue;
                }
                cells.push(if styled {
                    runs.to_vec()
                } else {
                    let text = runs_plain_text(runs);
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        Vec::new()
                    } else {
                        vec![TextRun::plain(trimmed)]
                    }
                });
            }
            cells.resize_with(first.cells.len(), Vec::new);
            dense.push(cells);
        }
        return Ok(import_dense(dense, None, None));
    }
    import_structured_table(table)
}

/// Authoring always uses the physical grid, including one-paragraph cells.
/// The diagnostic importer intentionally trims and pads simple tables.
pub(super) fn import_structured_table(table: &ParsedTable) -> Result<ImportedTable, String> {
    if let Some(reason) = &table.grid_error {
        return Err(reason.clone());
    }
    let first = table.rows.first().ok_or("表格缺少首行")?;
    if table.unsupported_grid_content {
        return Err("网格中含有无法保留的嵌套表格、对象、特殊字符或分页结构".into());
    }
    let width = if table.grid_columns.is_empty() {
        row_width(first)?
    } else {
        table.grid_columns.len()
    };
    if !(1..=MAX_TABLE_GRID_COLUMNS).contains(&width)
        || table.rows.len() > MAX_TABLE_GRID_ROWS
        || table.rows.len() * width > MAX_TABLE_GRID_SLOTS
    {
        return Err("Word 表格网格行列数或总格数超出范围".into());
    }
    let (grid, dense) = TableGrid::from_physical(fold_vertical_chains(table, width)?)?;
    let col_widths = if table.grid_columns.is_empty() {
        None
    } else {
        table.grid_columns.iter().copied().collect()
    };
    Ok(import_dense(dense, Some(Box::new(grid)), col_widths))
}

fn import_dense(
    mut dense: TableRunMatrix,
    grid: Option<Box<TableGrid>>,
    col_widths: Option<Vec<f64>>,
) -> ImportedTable {
    let header_cells = dense.remove(0);
    let plain = |cells: &[Vec<TextRun>]| -> Vec<String> {
        cells.iter().map(|runs| runs_plain_text(runs)).collect()
    };
    let formatted =
        |runs: &Vec<TextRun>| runs.iter().any(|r| has_rich_runs(std::slice::from_ref(r)));
    ImportedTable {
        headers: plain(&header_cells),
        rows: dense.iter().map(|cells| plain(cells)).collect(),
        col_widths,
        header_runs: header_cells.iter().any(formatted).then_some(header_cells),
        row_runs: dense.iter().flatten().any(formatted).then_some(dense),
        grid,
    }
}

fn row_width(row: &ParsedTableRow) -> Result<usize, String> {
    if row.cells.len() > MAX_TABLE_GRID_COLUMNS {
        return Err("表格行包含过多单元格".into());
    }
    // Counts have already been bounded by the XML reader.
    Ok(row.before.unwrap_or(0)
        + row.after.unwrap_or(0)
        + row
            .cells
            .iter()
            .map(|cell| cell.grid_span.unwrap_or(1))
            .sum::<usize>())
}

fn origin(cell: &ParsedTableCell) -> Result<PhysicalTableCell, String> {
    let paragraphs = cell.paragraphs.len() > 1;
    let mut runs = Vec::new();
    for (i, paragraph) in cell.paragraphs.iter().enumerate() {
        if paragraphs && paragraph.iter().any(|run| run.text.contains(['\n', '\r'])) {
            return Err("多段落单元格中含有无法与段落区分的手动换行".into());
        }
        if i != 0 {
            runs.push(TextRun::plain("\n"));
        }
        runs.extend_from_slice(paragraph);
    }
    Ok(PhysicalTableCell {
        col_span: cell.grid_span.unwrap_or(1),
        row_span: 1,
        paragraphs,
        runs,
    })
}

#[derive(Clone, Copy)]
struct MergeStart {
    row: usize,
    cell: usize,
    span: usize,
}

/// A continuation must immediately follow a restart or another continuation
/// on exactly the same interval of logical columns.
fn fold_vertical_chains(
    table: &ParsedTable,
    width: usize,
) -> Result<Vec<PhysicalTableRow>, String> {
    let mut previous: Vec<Option<MergeStart>> = vec![None; width];
    let mut result: Vec<PhysicalTableRow> = Vec::with_capacity(table.rows.len());
    for (row, source) in table.rows.iter().enumerate() {
        let used = row_width(source)?;
        let before = source.before.unwrap_or(0);
        let after = if used == width {
            source.after.unwrap_or(0)
        } else if used < width && table.grid_columns.is_empty() && source.after.is_none() {
            // Legacy files without tblGrid may leave the end of a short row implicit.
            width - used
        } else {
            return Err(format!("第 {} 行单元格宽度与 Word 表格网格不一致", row + 1));
        };
        let mut cells = Vec::with_capacity(source.cells.len());
        let mut next = vec![None; width];
        let mut col = before;
        for cell in &source.cells {
            let span = cell.grid_span.unwrap_or(1);
            match cell.vertical_merge {
                Some(VerticalMerge::Continue) => {
                    let start = previous[col].filter(|s| s.span == span).ok_or_else(|| {
                        format!("第 {} 行的纵向合并缺少相同列范围的起始格", row + 1)
                    })?;
                    if cell.paragraphs.len() > 1
                        || cell
                            .paragraphs
                            .iter()
                            .flatten()
                            .any(|run| !run.text.is_empty())
                    {
                        return Err(format!("第 {} 行的纵向合并续格中含有独立内容", row + 1));
                    }
                    result[start.row].cells[start.cell].row_span += 1;
                    next[col] = Some(start);
                }
                Some(VerticalMerge::Restart) | None => {
                    // A restart without a following continuation occupies one row.
                    if cell.vertical_merge == Some(VerticalMerge::Restart) {
                        next[col] = Some(MergeStart {
                            row,
                            cell: cells.len(),
                            span,
                        });
                    }
                    cells.push(origin(cell)?);
                }
            }
            col += span;
        }
        result.push(PhysicalTableRow {
            before,
            after,
            cells,
        });
        previous = next;
    }
    Ok(result)
}
