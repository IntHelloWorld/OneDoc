use super::{Borders, CellStyle, Margins, RowStyle, TableLayout, MAX_LAYOUTS, MAX_RULES};
use crate::models::{
    validate_layout_id, DocBlock, TableGrid, MAX_TABLE_GRID_COLUMNS, MAX_TABLE_GRID_ROWS,
};
use std::collections::HashSet;

const MAX_TWIPS: u16 = 31_680;

fn is_rgb(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn validate_edges(
    margins: Option<&Margins>,
    borders: Option<&Borders>,
    cell: bool,
) -> Result<(), String> {
    if let Some(m) = margins {
        if *m == Margins::default()
            || [m.top, m.right, m.bottom, m.left]
                .into_iter()
                .flatten()
                .any(|n| n > MAX_TWIPS)
        {
            return Err("表格内边距不能为空，各边需在 0 至 31680 缇之间".into());
        }
    }
    if let Some(b) = borders {
        if *b == Borders::default() || cell && (b.inside_h.is_some() || b.inside_v.is_some()) {
            return Err("表格边框不能为空，单元格只能设置四周边框".into());
        }
        for edge in [
            &b.top,
            &b.right,
            &b.bottom,
            &b.left,
            &b.inside_h,
            &b.inside_v,
        ]
        .into_iter()
        .flatten()
        {
            if !matches!(edge.size, 0 | 2..=96)
                || edge
                    .color
                    .as_deref()
                    .is_some_and(|c| c != "auto" && !is_rgb(c))
            {
                return Err("表格边框线宽或颜色无效".into());
            }
        }
    }
    Ok(())
}

fn validate_cell(style: &CellStyle) -> Result<(), String> {
    if *style == CellStyle::default() {
        return Err("表格单元格样式不能为空".into());
    }
    validate_edges(style.margins.as_ref(), style.borders.as_ref(), true)?;
    if style.before_twips.is_some_and(|n| n > MAX_TWIPS)
        || style.after_twips.is_some_and(|n| n > MAX_TWIPS)
    {
        return Err(format!(
            "表格单元格段前、段后间距需为 0 至 {MAX_TWIPS} 的整数"
        ));
    }
    if let Some(line) = style.line {
        line.validate()?;
    }
    if let Some(mark) = &style.mark {
        mark.validate()?;
    }
    for fill in [&style.fill, &style.paragraph_fill].into_iter().flatten() {
        if fill != "none" && !is_rgb(fill) {
            return Err("单元格或段落底纹需为 #RRGGBB 或 none".into());
        }
    }
    if !matches!(
        style.vertical_align.as_deref(),
        None | Some("top" | "center" | "bottom")
    ) || !matches!(
        style.align.as_deref(),
        None | Some("left" | "center" | "right" | "justify")
    ) {
        return Err("表格单元格对齐方式无效".into());
    }
    Ok(())
}

fn validate_row(style: &RowStyle) -> Result<(), String> {
    if *style == RowStyle::default() {
        return Err("表格行样式不能为空".into());
    }
    if !matches!(
        style.placement.as_deref(),
        None | Some("left" | "center" | "right")
    ) {
        return Err("表格行位置无效".into());
    }
    if style.height_twips.is_some_and(|h| h > MAX_TWIPS)
        || !matches!(
            style.height_rule.as_deref(),
            None | Some("auto" | "atLeast" | "exact")
        )
    {
        return Err("表格行高或行高规则无效".into());
    }
    if let Some(cell) = &style.cell {
        validate_cell(cell)?;
    }
    Ok(())
}

fn validate_preferred_widths(layout: &TableLayout) -> Result<(), String> {
    if let Some(preferred) = &layout.preferred_cell_twips {
        let columns = layout
            .column_twips
            .as_deref()
            .ok_or("首选单元格宽度需要固定列宽")?;
        let total = |values: &[u16]| values.iter().map(|&w| u32::from(w)).sum::<u32>();
        if layout.fixed != Some(true)
            || preferred.len() != columns.len()
            || preferred.contains(&0)
            || preferred == columns
            || total(preferred) != total(columns)
            || layout
                .width_twips
                .is_some_and(|w| w != 0 && u32::from(w) != total(columns))
        {
            return Err("首选单元格宽度必须与固定网格列数、总宽相同，并具有独立的宽度分配".into());
        }
    }
    Ok(())
}

fn validate_layout(layout: &TableLayout) -> Result<(), String> {
    let name = layout.name.as_str();
    if name != name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        || !(1..=64).contains(&name.chars().count())
        || name.chars().any(char::is_control)
    {
        return Err("表格版式名称需为 1 至 64 个字符，不能含控制字符或首尾空白".into());
    }
    if layout.width_twips.is_none()
        && layout.indent_twips.is_none()
        && layout.column_twips.is_none()
        && layout.auto_text_color.is_none()
        && layout.inherit_alignment.is_none()
        && layout.inherit_cell_alignment.is_none()
        && layout.fixed.is_none()
        && layout.repeat_header.is_none()
        && layout.compact_after.is_none()
        && layout.margins.is_none()
        && layout.borders.is_none()
        && layout.row_defaults.is_none()
        && layout.rows.is_none()
        && layout.cells.is_none()
    {
        return Err("请至少设置一个表格版式属性".into());
    }
    if layout.width_twips.is_some_and(|n| n > MAX_TWIPS) {
        return Err("表格宽度需在 0 至 31680 缇之间".into());
    }
    if layout.indent_twips.is_some_and(|n| n > MAX_TWIPS) {
        return Err("表格缩进需在 0 至 31680 缇之间".into());
    }
    if let Some(pattern) = &layout.reuse {
        validate_pattern(layout, pattern)?;
    }
    if let Some(widths) = &layout.column_twips {
        if !(1..=MAX_TABLE_GRID_COLUMNS).contains(&widths.len())
            || widths.contains(&0)
            || widths.iter().map(|&w| u32::from(w)).sum::<u32>() > u32::from(MAX_TWIPS)
        {
            return Err("表格需有 1 至 64 列正数列宽，总宽不能超过 31680 缇".into());
        }
    }
    validate_preferred_widths(layout)?;
    validate_edges(layout.margins.as_ref(), layout.borders.as_ref(), false)?;
    if let Some(style) = &layout.row_defaults {
        validate_row(style)?;
    }
    if let Some(rules) = &layout.rows {
        if !(1..=MAX_RULES).contains(&rules.len()) {
            return Err("表格行版式规则数量无效".into());
        }
        let mut previous = None;
        for rule in rules {
            if rule.row >= MAX_TABLE_GRID_ROWS || previous.is_some_and(|p| p >= rule.row) {
                return Err("表格行版式索引越界、重复或乱序".into());
            }
            previous = Some(rule.row);
            validate_row(&rule.style)?;
        }
    }
    if let Some(rules) = &layout.cells {
        if !(1..=MAX_RULES).contains(&rules.len()) {
            return Err("表格单元格版式规则数量无效".into());
        }
        let mut previous = None;
        for rule in rules {
            let coord = (rule.row, rule.col);
            if rule.row >= MAX_TABLE_GRID_ROWS
                || rule.col >= MAX_TABLE_GRID_COLUMNS
                || previous.is_some_and(|p| p >= coord)
            {
                return Err("表格单元格版式坐标越界、重复或乱序".into());
            }
            previous = Some(coord);
            validate_cell(&rule.style)?;
        }
    }
    Ok(())
}

fn validate_pattern(layout: &TableLayout, pattern: &super::TableReuse) -> Result<(), String> {
    if !(1..=MAX_TABLE_GRID_COLUMNS).contains(&pattern.columns)
        || pattern.body_rows >= MAX_TABLE_GRID_ROWS
        || (pattern.body_rows + 1) * pattern.columns > crate::models::MAX_TABLE_GRID_SLOTS
        || layout
            .column_twips
            .as_ref()
            .is_some_and(|w| w.len() != pattern.columns)
        || (layout.column_twips.is_none()
            && layout
                .width_twips
                .is_some_and(|w| w != 0 && usize::from(w) < pattern.columns))
    {
        return Err("可复用表格的行列数与版式不一致".into());
    }
    if let Some(runs) = &pattern.runs {
        if !(1..=MAX_RULES).contains(&runs.len()) {
            return Err("表格文字格式规则数量无效".into());
        }
        let mut previous = None;
        for rule in runs {
            let coord = (rule.row, rule.col);
            if rule.row > pattern.body_rows
                || rule.col >= pattern.columns
                || previous.is_some_and(|p| p >= coord)
                || rule.color.as_ref().is_some_and(|c| !is_rgb(c))
                || (rule.bold.is_none()
                    && rule.italic.is_none()
                    && rule.underline.is_none()
                    && rule.color.is_none()
                    && rule.typography.is_none())
            {
                return Err("表格文字格式规则或位置无效".into());
            }
            if let Some(typography) = &rule.typography {
                typography.validate()?;
            }
            previous = Some(coord);
        }
    }
    Ok(())
}

pub(crate) fn validate_table_layouts(layouts: Option<&[TableLayout]>) -> Result<(), String> {
    let Some(layouts) = layouts else {
        return Ok(());
    };
    if !(1..=MAX_LAYOUTS).contains(&layouts.len()) {
        return Err(format!(
            "表格版式最多允许 {MAX_LAYOUTS} 项，无版式时应省略列表"
        ));
    }
    let mut ids = HashSet::new();
    for layout in layouts {
        validate_layout_id(&layout.id)?;
        if !ids.insert(&layout.id) {
            return Err(format!("表格版式 ID 重复：{}", layout.id));
        }
        validate_layout(layout)?;
    }
    Ok(())
}

/// Only the explicit column list fixes a layout to a particular grid width.
/// A rule outside this grid is allowed so a layout can serve shorter tables.
pub(crate) fn resolve_table_layout<'a>(
    layouts: Option<&'a [TableLayout]>,
    grid: &TableGrid,
    width: usize,
) -> Result<Option<&'a TableLayout>, String> {
    let Some(id) = &grid.layout_ref else {
        return Ok(None);
    };
    validate_layout_id(id)?;
    let layout = layouts
        .into_iter()
        .flatten()
        .find(|l| &l.id == id)
        .ok_or_else(|| format!("找不到表格版式「{id}」，请选择其他版式或恢复继承"))?;
    if let Some(columns) = &layout.column_twips {
        if columns.len() != width {
            return Err(format!(
                "表格版式「{}」需 {} 列，当前为 {width} 列",
                layout.name,
                columns.len()
            ));
        }
    } else if layout
        .width_twips
        .is_some_and(|w| w > 0 && usize::from(w) < width)
    {
        return Err(format!(
            "表格版式「{}」的宽度不足以分配给 {width} 列",
            layout.name
        ));
    }
    validate_preferred_widths(layout)?;
    if layout.preferred_cell_twips.is_some()
        && (!grid.rows.is_empty()
            || grid
                .cells
                .iter()
                .any(|c| c.col_span.is_some() || c.row_span.is_some()))
    {
        return Err("带独立首选宽度的版式不能用于跨行、跨列或错列表格".into());
    }
    Ok(Some(layout))
}

pub(crate) fn validate_table_references(
    layouts: Option<&[TableLayout]>,
    blocks: &[DocBlock],
) -> Result<(), String> {
    for block in blocks {
        if let DocBlock::Table {
            headers,
            rows,
            grid: Some(grid),
            ..
        } = block
        {
            let width = if headers.is_empty() {
                rows.first().map_or(0, Vec::len)
            } else {
                headers.len()
            };
            resolve_table_layout(layouts, grid, width)?;
        }
    }
    Ok(())
}
