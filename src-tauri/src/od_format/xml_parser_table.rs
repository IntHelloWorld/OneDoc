use super::xml_parser_state::InlineRunBuilder;
use crate::common::text::{has_rich_runs, runs_plain_text};
use crate::models::{
    DocBlock, PhysicalTableCell, PhysicalTableRow, TableGrid, TableRunMatrix, TextRun,
    MAX_TABLE_GRID_COLUMNS, MAX_TABLE_GRID_ROWS,
};
use std::collections::HashMap;

type Attributes = HashMap<String, String>;

fn count(attrs: &Attributes, key: &str, default: usize, max: usize) -> Result<usize, String> {
    let Some(raw) = attrs.get(key) else {
        return Ok(default);
    };
    let min = default + 1;
    raw.parse::<usize>()
        .ok()
        .filter(|n| (min..=max).contains(n) && n.to_string() == *raw)
        .ok_or_else(|| format!("表格属性 {key} 需为 {min} 至 {max} 的整数"))
}

struct Cell {
    col_span: usize,
    row_span: usize,
    inline: InlineRunBuilder,
    direct_inline: bool,
    paragraphs: usize,
    in_paragraph: bool,
}

impl Cell {
    fn new(attrs: &Attributes) -> Result<Self, String> {
        Ok(Self {
            col_span: count(attrs, "colspan", 1, MAX_TABLE_GRID_COLUMNS)?,
            row_span: count(attrs, "rowspan", 1, MAX_TABLE_GRID_ROWS)?,
            inline: InlineRunBuilder::default(),
            direct_inline: false,
            paragraphs: 0,
            in_paragraph: false,
        })
    }

    fn start(
        &mut self,
        tag: &str,
        attrs: &Attributes,
        typography: Option<Box<crate::models::RunTypography>>,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        if tag == "p" {
            if self.direct_inline || self.in_paragraph {
                return Err("表格段落需直接位于单元格中，不能与行内内容混用".into());
            }
            if self.paragraphs == 0 {
                self.inline.reset(); // Discard indentation before the first paragraph.
            } else {
                self.inline.push_text("\n");
            }
            self.paragraphs += 1;
            if self.paragraphs > crate::models::MAX_TABLE_GRID_PARAGRAPHS {
                return Err("表格网格的段落数超出范围".into());
            }
            self.in_paragraph = true;
        } else {
            if self.paragraphs > 0 && (!self.in_paragraph || tag == "br") {
                return Err("表格段落不能与其他行内内容或换行符混用".into());
            }
            self.direct_inline |= !self.in_paragraph;
            self.inline.enter_inline(tag, attrs, typography, warnings);
        }
        Ok(())
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        if self.in_paragraph {
            if text.contains(['\r', '\n']) {
                return Err("表格段落中不能含有换行符".into());
            }
        } else if self.paragraphs > 0 {
            if text.trim().is_empty() {
                return Ok(());
            }
            return Err("表格段落之间不能含有自由文本".into());
        } else {
            self.direct_inline |= !text.trim().is_empty();
        }
        self.inline.push_text(text);
        Ok(())
    }

    fn finish(mut self) -> PhysicalTableCell {
        PhysicalTableCell {
            col_span: self.col_span,
            row_span: self.row_span,
            paragraphs: self.paragraphs > 1,
            runs: self.inline.take_runs(),
        }
    }
}

struct Row {
    physical: PhysicalTableRow,
    in_head: bool,
    header_cells: usize,
    self_closing: bool,
}

impl Row {
    fn new(in_head: bool, attrs: &Attributes) -> Result<Self, String> {
        Ok(Self {
            physical: PhysicalTableRow {
                before: count(attrs, "data-grid-before", 0, MAX_TABLE_GRID_COLUMNS - 1)?,
                after: count(attrs, "data-grid-after", 0, MAX_TABLE_GRID_COLUMNS - 1)?,
                cells: Vec::new(),
            },
            in_head,
            header_cells: 0,
            self_closing: false,
        })
    }
}

#[derive(Default)]
pub(super) struct TableParseState {
    id: String,
    caption: Option<String>,
    caption_buf: Option<String>,
    col_widths: Option<Vec<f64>>,
    col_aligns: Option<Vec<String>>,
    section: Option<bool>, // true = thead, false = tbody
    row: Option<Row>,
    cell: Option<Cell>,
    rows: Vec<Row>,
    grid: bool,
    layout_ref: Option<String>,
    repeat_rows: Option<String>,
    unexpected_content: bool,
}

impl TableParseState {
    pub(super) fn new(
        id: String,
        col_widths: Option<Vec<f64>>,
        col_aligns: Option<Vec<String>>,
        grid: bool,
        layout_ref: Option<String>,
        repeat_rows: Option<String>,
    ) -> Self {
        Self {
            id,
            col_widths,
            col_aligns,
            grid: grid || layout_ref.is_some(),
            layout_ref,
            repeat_rows,
            ..Self::default()
        }
    }

    pub(super) fn handle_start(
        &mut self,
        tag: &str,
        attrs: &Attributes,
        typography: Option<Box<crate::models::RunTypography>>,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        match tag {
            "caption" if self.row.is_none() && self.caption_buf.is_none() => {
                self.unexpected_content |= self.section.is_some() || self.caption.is_some();
                self.caption_buf = Some(String::new());
            }
            "thead" | "tbody"
                if self.section.is_none() && self.row.is_none() && self.caption_buf.is_none() =>
            {
                self.section = Some(tag == "thead");
            }
            "tr" if self.row.is_none() && self.caption_buf.is_none() => {
                let row = Row::new(self.section == Some(true), attrs)?;
                self.grid |= row.physical.before > 0 || row.physical.after > 0;
                self.row = Some(row);
            }
            "td" | "th" if self.cell.is_none() => {
                let row = self.row.as_mut().ok_or("表格单元格必须位于表格行中")?;
                row.header_cells += usize::from(tag == "th");
                let cell = Cell::new(attrs)?;
                self.grid |= cell.col_span > 1 || cell.row_span > 1;
                self.cell = Some(cell);
            }
            "caption" | "thead" | "tbody" | "tr" | "td" | "th" | "table" => {
                return Err("表格中存在嵌套或位置错误的行、列或标题".into());
            }
            _ => {
                if let Some(cell) = self.cell.as_mut() {
                    cell.start(tag, attrs, typography, warnings)?;
                    self.grid |= cell.paragraphs > 1;
                } else if self.caption_buf.is_none() {
                    self.unexpected_content = true;
                }
            }
        }
        if self.grid
            && (self.rows.len() >= MAX_TABLE_GRID_ROWS && self.row.is_some()
                || self.row.as_ref().is_some_and(|r| {
                    r.physical.cells.len() >= MAX_TABLE_GRID_COLUMNS && self.cell.is_some()
                }))
        {
            return Err("表格网格行列数超出范围".into());
        }
        Ok(())
    }

    pub(super) fn push_ref(&mut self, id: String) -> Result<(), String> {
        let cell = self.cell.as_mut().ok_or("填写项必须位于表格单元格内")?;
        if cell.paragraphs > 0 && !cell.in_paragraph {
            return Err("填写项不能位于多个段落之间".into());
        }
        cell.direct_inline |= !cell.in_paragraph;
        cell.inline.push_ref(id);
        Ok(())
    }

    pub(super) fn handle_empty(
        &mut self,
        tag: &str,
        attrs: &Attributes,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        self.handle_start(tag, attrs, None, warnings)?;
        if tag == "tr" {
            self.row.as_mut().expect("opened row").self_closing = true;
        }
        self.handle_end(tag);
        Ok(())
    }

    pub(super) fn handle_text(&mut self, text: &str) -> Result<(), String> {
        if let Some(caption) = self.caption_buf.as_mut() {
            caption.push_str(text);
        } else if let Some(cell) = self.cell.as_mut() {
            cell.text(text)?;
        } else if !text.trim().is_empty() {
            self.unexpected_content = true;
        }
        Ok(())
    }

    pub(super) fn handle_end(&mut self, tag: &str) -> bool {
        match tag {
            "table" => return true,
            "caption" => self.caption = self.caption_buf.take(),
            "thead" | "tbody" => self.section = None,
            "tr" => self.rows.push(self.row.take().expect("opened row")),
            "th" | "td" => {
                let cell = self.cell.take().expect("opened cell");
                self.row
                    .as_mut()
                    .expect("opened row")
                    .physical
                    .cells
                    .push(cell.finish());
            }
            _ => {
                if let Some(cell) = self.cell.as_mut() {
                    if tag == "p" {
                        cell.in_paragraph = false;
                    } else {
                        cell.inline.leave_inline(tag);
                    }
                }
            }
        }
        false
    }

    pub(super) fn finalize(self) -> Result<DocBlock, String> {
        let (grid, header_cells, body_rows) = if self.grid {
            if self.unexpected_content || self.rows.iter().skip(1).any(|row| row.in_head) {
                return Err("表格网格的表头或行列结构无效".into());
            }
            let header = self.rows.first().is_some_and(|row| {
                row.in_head
                    || (row.header_cells > 0 && row.header_cells == row.physical.cells.len())
            });
            let physical = self.rows.into_iter().map(|row| row.physical).collect();
            let (mut grid, mut dense) = TableGrid::from_physical(physical)?;
            grid.layout_ref = self.layout_ref;
            if let Some(raw) = self.repeat_rows {
                let added: Vec<crate::models::RepeatInstance> =
                    serde_json::from_str(&raw).map_err(|e| format!("表格增行数据无效：{e}"))?;
                crate::models::RepeatInstance::validate(&added)?;
                if serde_json::to_string(&added).map_err(|e| e.to_string())? != raw {
                    return Err("增行数据格式、字段顺序或记录不规范".into());
                }
                grid.repeat_rows = added;
            }
            let headers = if header { dense.remove(0) } else { Vec::new() };
            (Some(Box::new(grid)), headers, dense)
        } else {
            if self.repeat_rows.is_some() {
                return Err("可增行表格缺少网格".into());
            }
            let (headers, body) = simple_rows(self.rows);
            (None, headers, body)
        };
        let headers = header_cells.iter().map(|r| runs_plain_text(r)).collect();
        let header_runs = header_cells
            .iter()
            .any(|r| has_rich_runs(r))
            .then_some(header_cells);
        let rows = body_rows
            .iter()
            .map(|row| row.iter().map(|c| runs_plain_text(c)).collect())
            .collect();
        let row_runs = body_rows
            .iter()
            .flatten()
            .any(|c| has_rich_runs(c))
            .then_some(body_rows);
        Ok(DocBlock::Table {
            id: self.id,
            caption: self.caption.filter(|s| !s.trim().is_empty()),
            headers,
            rows,
            col_widths: self.col_widths,
            col_aligns: self.col_aligns,
            header_runs,
            row_runs,
            grid,
        })
    }
}

// Retain the original header and jagged-row rules for tables without metadata.
fn simple_rows(rows: Vec<Row>) -> (Vec<Vec<TextRun>>, TableRunMatrix) {
    let mut headers = Vec::new();
    let mut body = Vec::new();
    for row in rows {
        if row.self_closing {
            continue;
        }
        let cells = row
            .physical
            .cells
            .into_iter()
            .map(|cell| cell.runs)
            .collect();
        if row.in_head || (row.header_cells > 0 && headers.is_empty()) {
            headers = cells;
        } else {
            body.push(cells);
        }
    }
    (headers, body)
}
