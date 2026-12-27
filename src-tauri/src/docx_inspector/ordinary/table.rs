//! Bind physical Word table coordinates to a named layout. The structural
//! importer owns text, merges and omitted columns. Read the original properties
//! separately so diagnostic defaults cannot authorize a lossy conversion.
use super::super::outline::{ParsedTable, ParsedTableCell, ParsedTableRow};
use super::super::table_import::import_structured_table;
use crate::common::xml::local_name_str;
use crate::models::{
    validate_table_layouts, validate_table_references, Border, BorderSuppression, Borders,
    CellStyle, DocBlock, Margins, ParagraphLine, ParagraphLineRule, RowStyle, RunTypography,
    ScriptEmphasis, StyleProfile, TableCellRule, TableLayout, TableRowRule,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashSet;

mod styles;
pub(super) use styles::TableStyles;

struct Tag<'a> {
    name: String,
    start: BytesStart<'a>,
    inner: &'a str,
}

impl Tag<'_> {
    fn attr(&self, key: &str) -> Option<String> {
        // walk checks every attribute first. Namespace declarations are
        // never Word measurements, even if their local names match.
        self.start
            .attributes()
            .flatten()
            .find(|a| a.key.as_ref().strip_prefix(b"w:") == Some(key.as_bytes()))
            .map(|a| {
                a.unescape_value()
                    .expect("attributes checked by walk")
                    .into_owned()
            })
    }

    fn unsupported(&self) -> String {
        format!("暂不支持表格属性或结构 {}", self.name)
    }

    fn check(&self, keys: &[&str]) -> Result<(), String> {
        for attr in self.start.attributes() {
            let attr = attr.map_err(|e| e.to_string())?;
            let key = std::str::from_utf8(attr.key.as_ref()).map_err(|e| e.to_string())?;
            // Other readers match properties by local name. A namespace
            // declaration must never double as an attribute for those readers.
            if key
                .strip_prefix("xmlns:")
                .is_some_and(|k| keys.contains(&k))
            {
                return Err("表格样式的命名空间声明与属性冲突".into());
            }
            if !key.starts_with("xmlns:")
                && !key.strip_prefix("w:").is_some_and(|k| keys.contains(&k))
            {
                return Err(format!("无法保留表格属性 {} 的 {key}", self.name));
            }
        }
        Ok(())
    }

    fn leaf(&self, keys: &[&str]) -> Result<(), String> {
        if !self.inner.trim().is_empty() {
            return Err(self.unsupported());
        }
        self.check(keys)
    }

    fn number(&self, key: &str) -> Result<u16, String> {
        self.attr(key)
            .filter(|s| s.bytes().all(|c| c.is_ascii_digit()))
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("表格 {} 的 {key} 数值无效", self.name))
    }

    fn value(&self) -> Result<String, String> {
        self.leaf(&["val"])?;
        self.attr("val")
            .ok_or_else(|| format!("表格 {} 缺少值", self.name))
    }

    fn switch(&self) -> Result<bool, String> {
        self.leaf(&["val"])?;
        match self.attr("val").as_deref() {
            None | Some("1" | "true" | "on") => Ok(true),
            Some("0" | "false" | "off") => Ok(false),
            _ => Err(self.unsupported()),
        }
    }

    fn width(&self) -> Result<u16, String> {
        self.leaf(&["type", "w"])?;
        let width = self.number("w")?;
        match self.attr("type").as_deref() {
            None | Some("dxa") if width <= 31_680 => Ok(width),
            Some("auto") if self.name == "tblW" && width == 0 => Ok(0),
            _ => Err(self.unsupported()),
        }
    }

    fn paragraph_spacing(&self, style: &mut CellStyle) -> Result<(), String> {
        self.leaf(&["before", "after", "line", "lineRule"])?;
        let optional = |key| self.attr(key).map(|_| self.number(key)).transpose();
        style.before_twips = optional("before")?;
        style.after_twips = optional("after")?;
        if let Some(value) = optional("line")? {
            let rule = match self.attr("lineRule").as_deref() {
                None | Some("auto") => ParagraphLineRule::Auto,
                Some("atLeast") => ParagraphLineRule::AtLeast,
                Some("exact") => ParagraphLineRule::Exact,
                _ => return Err(self.unsupported()),
            };
            style.line = Some(ParagraphLine { rule, value });
        } else if self.attr("lineRule").is_some()
            || (style.before_twips.is_none() && style.after_twips.is_none())
        {
            return Err(self.unsupported());
        }
        Ok(())
    }

    fn shading(&self) -> Result<String, String> {
        self.leaf(&["val", "color", "fill"])?;
        match self.attr("val").as_deref() {
            Some("nil") => Ok("none".into()),
            Some("clear") | None => {
                let fill = self.attr("fill").ok_or("底纹缺少颜色")?;
                if fill == "auto" {
                    return Err(self.unsupported());
                }
                Ok(format!("#{fill}"))
            }
            _ => Err(self.unsupported()),
        }
    }

    fn border(&self) -> Result<Border, String> {
        self.leaf(&["val", "sz", "space", "color"])?;
        let color = self.attr("color");
        if self.attr("space").is_some_and(|s| s != "0")
            || color.as_deref().is_some_and(|c| {
                c != "auto" && (c.len() != 6 || !c.bytes().all(|b| b.is_ascii_hexdigit()))
            })
        {
            return Err(self.unsupported());
        }
        let size = self.attr("sz").map(|_| self.number("sz")).transpose()?;
        match (self.attr("val").as_deref(), size) {
            (Some("nil"), None | Some(0..=96)) => Ok(Border::default()),
            (Some("none"), None | Some(0..=96)) => Ok(Border {
                suppression: Some(BorderSuppression::None),
                ..Border::default()
            }),
            (Some("single"), Some(size @ 2..=96)) => Ok(Border {
                size,
                suppression: None,
                color: color.map(|c| if c == "auto" { c } else { format!("#{c}") }),
            }),
            _ => Err(self.unsupported()),
        }
    }

    fn children(
        &self,
        repeat: &str,
        visit: impl FnMut(Tag<'_>) -> Result<(), String>,
    ) -> Result<(), String> {
        self.check(&[])?;
        walk(self.inner, repeat, visit)
    }

    fn margins(&self, mut margins: Margins) -> Result<Margins, String> {
        if self.inner.trim().is_empty() {
            return Err(self.unsupported());
        }
        self.children("", |e| {
            let target = match e.name.as_str() {
                "top" => &mut margins.top,
                "bottom" => &mut margins.bottom,
                "left" => &mut margins.left,
                "right" => &mut margins.right,
                _ => return Err(e.unsupported()),
            };
            *target = Some(e.width()?);
            Ok(())
        })?;
        Ok(margins)
    }

    fn borders(&self, mut borders: Borders) -> Result<Borders, String> {
        if self.inner.trim().is_empty() {
            return Err(self.unsupported());
        }
        self.children("", |e| {
            let target = match e.name.as_str() {
                "top" => &mut borders.top,
                "bottom" => &mut borders.bottom,
                "left" => &mut borders.left,
                "right" => &mut borders.right,
                "insideH" if self.name == "tblBorders" => &mut borders.inside_h,
                "insideV" if self.name == "tblBorders" => &mut borders.inside_v,
                _ => return Err(e.unsupported()),
            };
            *target = Some(e.border()?);
            Ok(())
        })?;
        Ok(borders)
    }
}

// Only visit direct children. Limit recursion to the supported schema and
// reject duplicate properties before assigning to the same model field.
fn walk(
    xml: &str,
    repeat: &str,
    mut visit: impl FnMut(Tag<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    let mut seen = HashSet::new();
    loop {
        let (start, inner) = match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(tag) => {
                let range = reader.read_to_end(tag.name()).map_err(|e| e.to_string())?;
                (tag, &xml[range.start as usize..range.end as usize])
            }
            Event::Empty(tag) => (tag, ""),
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => continue,
            Event::Eof => return Ok(()),
            _ => return Err("表格中含有不可保留的 XML 内容".into()),
        };
        let name = local_name_str(start.name().as_ref());
        if start.name().as_ref().strip_prefix(b"w:") != Some(name.as_bytes()) {
            return Err(format!("无法识别表格元素 {name}"));
        }
        for attribute in start.attributes() {
            let attribute = attribute.map_err(|e| e.to_string())?;
            attribute.unescape_value().map_err(|e| e.to_string())?;
            if attribute.key.as_ref() == b"xmlns:w"
                && attribute.value.as_ref() != crate::ooxml::spec::W_NS.as_bytes()
            {
                return Err("表格内重新定义了 Word 命名空间".into());
            }
        }
        if name != repeat && !seen.insert(name.clone()) {
            return Err(format!("重复的表格属性 {name}"));
        }
        visit(Tag { name, start, inner })?;
    }
}

fn table_properties(
    tag: Tag<'_>,
    layout: &mut TableLayout,
    selected: Option<&str>,
) -> Result<(), String> {
    tag.children("", |e| {
        match e.name.as_str() {
            "tblStyle" if Some(e.value()?.as_str()) == selected => {}
            "tblW" => layout.width_twips = Some(e.width()?),
            "tblLayout" => {
                e.leaf(&["type"])?;
                layout.fixed = Some(match e.attr("type").as_deref() {
                    Some("fixed") => true,
                    Some("autofit") => false,
                    _ => return Err(e.unsupported()),
                });
            }
            "tblBorders" => {
                layout.borders = Some(e.borders(layout.borders.take().unwrap_or_default())?)
            }
            "tblCellMar" => {
                layout.margins = Some(e.margins(layout.margins.take().unwrap_or_default())?)
            }
            // Preserve omitted placement independently of explicit centering.
            "jc" if e.value()? == "center" => layout.inherit_alignment = None,
            "tblInd" => layout.indent_twips = Some(e.width()?),
            // The selected style chain is unconditional. Look flags do not
            // imply that the physical first row is a repeating header.
            "tblLook" => {
                let standard = [
                    ("val", "04A0"),
                    ("firstRow", "1"),
                    ("lastRow", "0"),
                    ("firstColumn", "1"),
                    ("lastColumn", "0"),
                    ("noHBand", "0"),
                    ("noVBand", "1"),
                ];
                e.leaf(&standard.map(|(key, _)| key))?;
                if standard
                    .iter()
                    .any(|(key, v)| e.attr(key).is_some_and(|s| s != *v))
                {
                    return Err(e.unsupported());
                }
            }
            _ => return Err(e.unsupported()),
        }
        Ok(())
    })
}

fn mark_properties(
    tag: Tag<'_>,
    style: &mut CellStyle,
    inherited: Option<&RunTypography>,
) -> Result<(), String> {
    // The nearest complete mark wins in a grid. Carry the resolved script
    // settings through a direct font, size or highlight on this mark.
    let mut mark = inherited.cloned().unwrap_or_default();
    tag.children("", |e| {
        match e.name.as_str() {
            "b" => style.end_mark_bold = Some(e.switch()?),
            "i" => style.end_mark_italic = Some(e.switch()?),
            "bCs" => mark.bold_cs = ScriptEmphasis::resolved(None, Some(e.switch()?)),
            "iCs" => mark.italic_cs = ScriptEmphasis::resolved(None, Some(e.switch()?)),
            "highlight" => mark.highlight = Some(e.value()?.parse()?),
            "rFonts" => {
                e.leaf(&["ascii", "hAnsi", "eastAsia", "hint"])?;
                mark.ascii = e.attr("ascii");
                mark.h_ansi = e.attr("hAnsi");
                mark.east_asia = e.attr("eastAsia");
                mark.hint = e.attr("hint").map(|s| s.parse()).transpose()?;
                if mark.ascii.is_none() && mark.h_ansi.is_none() && mark.east_asia.is_none() {
                    return Err(e.unsupported());
                }
            }
            "sz" => {
                e.leaf(&["val"])?;
                mark.size_half_pt = Some(e.number("val")?);
            }
            _ => return Err(e.unsupported()),
        }
        Ok(())
    })?;
    mark.bold_cs = mark
        .bold_cs
        .or(ScriptEmphasis::resolved(style.end_mark_bold, None));
    mark.italic_cs = mark
        .italic_cs
        .or(ScriptEmphasis::resolved(style.end_mark_italic, None));
    if !mark.is_empty() && !tag.inner.trim().is_empty() {
        mark.validate()?;
        style.mark = Some(mark);
    }
    Ok(())
}

fn paragraph(
    tag: Tag<'_>,
    last: bool,
    inherited: Option<&RunTypography>,
) -> Result<CellStyle, String> {
    let mut result = CellStyle::default();
    walk(tag.inner, "r", |child| match child.name.as_str() {
        // Effective runs are resolved and checked before layout extraction.
        "r" => Ok(()),
        "pPr" => child.children("", |e| {
            match e.name.as_str() {
                "jc" => {
                    let value = e.value()?;
                    result.align = Some(match value.as_str() {
                        "left" | "right" | "center" => value,
                        "start" => "left".into(),
                        "end" => "right".into(),
                        "both" => "justify".into(),
                        _ => return Err(e.unsupported()),
                    });
                }
                "shd" => result.paragraph_fill = Some(e.shading()?),
                "spacing" => e.paragraph_spacing(&mut result)?,
                "wordWrap" => result.word_wrap = Some(e.switch()?),
                "autoSpaceDE" => result.auto_space_de = Some(e.switch()?),
                "autoSpaceDN" => result.auto_space_dn = Some(e.switch()?),
                "overflowPunct" => result.overflow_punct = Some(e.switch()?),
                "rPr" if last => mark_properties(e, &mut result, inherited)?,
                _ => return Err(e.unsupported()),
            }
            Ok(())
        }),
        _ => Err(child.unsupported()),
    })?;
    Ok(result)
}

struct Width {
    row: usize,
    col: usize,
    span: usize,
    value: u16,
}

struct Builder {
    layout: TableLayout,
    columns: usize,
    widths: Vec<Width>,
}

impl Builder {
    fn cell(
        &mut self,
        tag: Tag<'_>,
        data: &ParsedTableCell,
        row: usize,
        col: usize,
    ) -> Result<(), String> {
        let mut paragraphs = 0;
        let mut common = None;
        let mut style = CellStyle::default();
        tag.children("p", |child| match child.name.as_str() {
            "tcPr" => child.children("", |e| {
                match e.name.as_str() {
                    // Already validated by the physical grid importer.
                    "gridSpan" | "vMerge" => e.leaf(&["val"])?,
                    "tcW" => self.widths.push(Width {
                        row,
                        col,
                        span: data.grid_span.unwrap_or(1),
                        value: e.width()?,
                    }),
                    "tcBorders" => style.borders = Some(e.borders(Borders::default())?),
                    "tcMar" => style.margins = Some(e.margins(Margins::default())?),
                    "shd" => style.fill = Some(e.shading()?),
                    "vAlign" => style.vertical_align = Some(e.value()?),
                    _ => return Err(e.unsupported()),
                }
                Ok(())
            }),
            "p" => {
                paragraphs += 1;
                let inherited = self
                    .layout
                    .row_defaults
                    .as_ref()
                    .and_then(|r| r.cell.as_ref())
                    .and_then(|c| c.mark.as_ref());
                let mut current = paragraph(child, paragraphs == data.paragraphs.len(), inherited)?;
                style.end_mark_bold = current.end_mark_bold.take();
                style.end_mark_italic = current.end_mark_italic.take();
                style.mark = current.mark.take();
                if common.as_ref().is_some_and(|prior| prior != &current) {
                    return Err("同一单元格内的段落版式不同，无法统一保留".into());
                }
                common = Some(current);
                Ok(())
            }
            _ => Err(child.unsupported()),
        })?;
        if paragraphs != data.paragraphs.len() {
            return Err("表格单元格段落数与原文不符".into());
        }
        let base = common.ok_or("表格单元格缺少段落")?;
        style.align = base.align.or_else(|| data.align.clone());
        style.word_wrap = base.word_wrap;
        style.overflow_punct = base.overflow_punct;
        style.auto_space_de = base.auto_space_de;
        style.auto_space_dn = base.auto_space_dn;
        style.paragraph_fill = base.paragraph_fill;
        style.before_twips = base.before_twips;
        style.after_twips = base.after_twips;
        style.line = base.line;
        if style != CellStyle::default() {
            self.layout
                .cells
                .get_or_insert_default()
                .push(TableCellRule { row, col, style });
        }
        Ok(())
    }

    fn row(&mut self, tag: Tag<'_>, data: &ParsedTableRow, row: usize) -> Result<(), String> {
        let mut cells = data.cells.iter();
        let mut col = data.before.unwrap_or(0);
        let mut style = RowStyle::default();
        walk(tag.inner, "tc", |child| match child.name.as_str() {
            "trPr" => child.children("", |e| {
                match e.name.as_str() {
                    "gridBefore" | "gridAfter" => e.leaf(&["val"])?,
                    "wBefore" | "wAfter" => {
                        let before = e.name == "wBefore";
                        let span = if before { data.before } else { data.after }
                            .ok_or("错列宽度缺少对应列")?;
                        self.widths.push(Width {
                            row,
                            col: if before { 0 } else { self.columns - span },
                            span,
                            value: e.width()?,
                        });
                    }
                    "tblHeader" if row == 0 => self.layout.repeat_header = Some(e.switch()?),
                    "tblHeader" if !e.switch()? => {}
                    _ => styles::row_property(e, &mut style)?,
                }
                Ok(())
            }),
            "tc" => {
                let cell = cells.next().ok_or("单元格超出原始表格网格")?;
                self.cell(child, cell, row, col)
                    .map_err(|e| format!("第 {} 列：{e}", col + 1))?;
                col += cell.grid_span.unwrap_or(1);
                Ok(())
            }
            _ => Err(child.unsupported()),
        })?;
        if cells.next().is_some() || col + data.after.unwrap_or(0) != self.columns {
            return Err("单元格与原始表格网格不匹配".into());
        }
        if style != RowStyle::default() {
            self.layout
                .rows
                .get_or_insert_default()
                .push(TableRowRule { row, style });
        }
        Ok(())
    }

    fn finish(mut self, rows: usize) -> Result<TableLayout, String> {
        let explicit_grid = self.layout.column_twips.is_some();
        if self.layout.column_twips.is_none() && !self.widths.is_empty() {
            let mut columns = vec![None; self.columns];
            for w in &self.widths {
                if w.span == 1 {
                    columns[w.col] = Some(w.value);
                }
            }
            self.layout.column_twips = Some(
                columns
                    .into_iter()
                    .collect::<Option<Vec<_>>>()
                    .ok_or("表格缺少网格且不能从单元格确定全部列宽")?,
            );
        }
        if let Some(cols) = &self.layout.column_twips {
            for w in &self.widths {
                let width: u32 = cols[w.col..w.col + w.span]
                    .iter()
                    .map(|n| u32::from(*n))
                    .sum();
                if w.span == 0 || width != u32::from(w.value) {
                    // Retain both Word measurements only for a complete,
                    // uniform set of preferred widths. Layout and reference
                    // validation check totals, fixed mode and grid geometry.
                    if explicit_grid
                        && self.widths.len() == rows * self.columns
                        && self.widths.iter().enumerate().all(|(index, cell)| {
                            let col = index % self.columns;
                            cell.row == index / self.columns
                                && cell.col == col
                                && cell.span == 1
                                && cell.value == self.widths[col].value
                        })
                    {
                        self.layout.preferred_cell_twips = Some(
                            self.widths[..self.columns]
                                .iter()
                                .map(|c| c.value)
                                .collect(),
                        );
                        break;
                    }
                    return Err(format!(
                        "表格第 {} 行第 {} 列的宽度与网格不一致",
                        w.row + 1,
                        w.col + 1
                    ));
                }
            }
        }
        Ok(self.layout)
    }
}

fn layout_for(
    raw: &str,
    table: &ParsedTable,
    columns: usize,
    layout: TableLayout,
    selected: Option<&str>,
) -> Result<TableLayout, String> {
    let mut builder = Builder {
        layout,
        columns,
        widths: Vec::new(),
    };
    let mut rows = table.rows.iter().enumerate();
    walk(raw, "", |root| {
        if root.name != "tbl" {
            return Err(root.unsupported());
        }
        walk(root.inner, "tr", |child| match child.name.as_str() {
            "tblPr" => table_properties(child, &mut builder.layout, selected),
            "tblGrid" => {
                let mut grid = Vec::new();
                child.children("gridCol", |e| {
                    if e.name != "gridCol" || grid.len() >= columns {
                        return Err(e.unsupported());
                    }
                    e.leaf(&["w"])?;
                    grid.push(e.number("w")?);
                    Ok(())
                })?;
                if grid.len() != columns || grid.len() != table.grid_columns.len() {
                    return Err("表格网格与实际列数不符".into());
                }
                builder.layout.column_twips = Some(grid);
                Ok(())
            }
            "tr" => {
                let (index, row) = rows.next().ok_or("表格行数超出网格")?;
                builder
                    .row(child, row, index)
                    .map_err(|e| format!("表格第 {} 行：{e}", index + 1))
            }
            _ => Err(child.unsupported()),
        })
    })?;
    if rows.next().is_some() {
        return Err("无法核对全部表格行".into());
    }
    builder.finish(table.rows.len())
}

pub(super) fn convert(
    raw: &str,
    t: ParsedTable,
    inherited: TableLayout,
    selected: Option<&str>,
    profile: &mut StyleProfile,
    id: String,
) -> Result<DocBlock, String> {
    let mut block = import_structured_table(&t)?.into_block(id, None);
    block.validate_table_grid()?;
    let DocBlock::Table {
        grid: Some(grid),
        headers,
        ..
    } = &mut block
    else {
        return Err("表格缺少可核对的物理网格".into());
    };
    let mut layout = layout_for(raw, &t, headers.len(), inherited, selected)?;
    let existing = profile.table_layouts.as_deref().unwrap_or_default();
    for prior in existing {
        layout.id.clone_from(&prior.id);
        layout.name.clone_from(&prior.name);
        if &layout == prior {
            grid.layout_ref = Some(prior.id.clone());
            validate_table_references(Some(existing), std::slice::from_ref(&block))?;
            return Ok(block);
        }
    }
    let mut index = existing.len() + 1;
    loop {
        layout.id = format!("table-{index}");
        if !existing.iter().any(|item| item.id == layout.id) {
            break;
        }
        index += 1;
    }
    layout.name = format!("原文表格 {index}");
    grid.layout_ref = Some(layout.id.clone());
    let layouts = profile.table_layouts.get_or_insert_default();
    layouts.push(layout);
    if let Err(error) = validate_table_layouts(Some(layouts))
        .and_then(|()| validate_table_references(Some(layouts), std::slice::from_ref(&block)))
    {
        layouts.pop();
        if layouts.is_empty() {
            profile.table_layouts = None;
        }
        return Err(error);
    }
    Ok(block)
}

#[cfg(test)]
mod tests;
