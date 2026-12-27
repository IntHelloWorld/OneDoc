use super::{escape_html, render_runs_html, sanitize_css_align};
use crate::models::{
    resolve_table_layout, split_cell_paragraphs, ExpandedTableRow, StyleProfile, TableGrid,
    TableLayout, TableSlot, TextRun,
};
use crate::ooxml::color::resolve_auto_color_for_bg;
use std::borrow::Cow;
use std::fmt::Write;

pub(super) struct TableAppearance<'a> {
    layout: Option<&'a TableLayout>,
    grid: Option<&'a TableGrid>,
    columns: Option<&'a [String]>,
    width: usize,
    height: usize,
}

impl<'a> TableAppearance<'a> {
    pub(super) fn new(
        grid: Option<&'a TableGrid>,
        style: &'a StyleProfile,
        columns: Option<&'a [String]>,
        width: usize,
        height: usize,
    ) -> Self {
        let layout = grid.and_then(|g| {
            resolve_table_layout(style.table_layouts.as_deref(), g, width)
                .expect("validated table layout at PDF export")
        });
        Self {
            layout,
            grid,
            columns,
            width,
            height,
        }
    }

    pub(super) fn automatic_color(&self) -> bool {
        self.layout.and_then(|l| l.auto_text_color) == Some(true)
    }

    /// Resolve the same physical source row and column as DOCX. A browser
    /// header is centered by default, so give inherited text a start edge.
    pub(super) fn css<'s>(&self, row: usize, col: usize, base: &'s str) -> Cow<'s, str> {
        let Some(layout) = self.layout else {
            return Cow::Borrowed(base);
        };
        let (source, height) = self
            .grid
            .expect("named layout requires grid")
            .layout_position(row, self.height);
        let cell = layout.cell_style(
            layout.pattern_row(source, height),
            layout.pattern_column(col, self.width),
        );
        let mut css = Cow::Borrowed(base);
        let column = self
            .columns
            .and_then(|cols| cols.get(col))
            .map(String::as_str)
            .filter(|a| !a.trim().is_empty());
        if let Some(align) = cell.align.as_deref().or(column) {
            write!(
                css.to_mut(),
                "text-align:{};",
                sanitize_css_align(align, "start")
            )
            .unwrap();
        } else if layout.inherit_cell_alignment == Some(true) {
            css.to_mut().push_str("text-align:start;");
        }
        if self.automatic_color() {
            let fill = cell
                .paragraph_fill
                .as_deref()
                .filter(|&f| f != "none")
                .or(cell.fill.as_deref())
                .filter(|&f| f != "none");
            write!(
                css.to_mut(),
                "background:{};color:{};",
                escape_html(fill.unwrap_or("transparent")),
                resolve_auto_color_for_bg(fill)
            )
            .unwrap();
        }
        css
    }
}

pub(super) fn append_table_cell(
    body: &mut String,
    row: Option<&ExpandedTableRow>,
    col: usize,
    tag: &str,
    style: &str,
    text: &str,
    runs: Option<&[TextRun]>,
) {
    let mut attrs = String::new();
    let mut paragraphs = false;
    if let Some(layout) = row {
        match layout.slots[col] {
            TableSlot::Origin {
                col_span,
                row_span,
                paragraphs: split,
            } => {
                paragraphs = split;
                if col_span > 1 {
                    attrs.push_str(&format!(" colspan=\"{col_span}\""));
                }
                if row_span > 1 {
                    attrs.push_str(&format!(" rowspan=\"{row_span}\""));
                }
            }
            TableSlot::Omitted => {
                body.push_str("<td aria-hidden=\"true\" style=\"border:none;padding:0\"></td>");
                return;
            }
            TableSlot::Continuation { .. } | TableSlot::Covered => return,
        }
    }
    let html = if paragraphs {
        let plain;
        let cell = match runs {
            Some(r) => r,
            None => {
                plain = [TextRun::plain(text)];
                &plain
            }
        };
        split_cell_paragraphs(cell)
            .iter()
            .map(|part| {
                let html = if part.is_empty() {
                    "<br/>".to_owned()
                } else {
                    render_runs_html(part)
                };
                format!("<p style=\"margin:0\">{html}</p>")
            })
            .collect()
    } else if let Some(cell) = runs.filter(|r| !r.is_empty()) {
        render_runs_html(cell)
    } else {
        escape_html(text).replace('\n', "<br/>")
    };
    body.push_str(&format!("<{tag}{attrs} style=\"{style}\">{html}</{tag}>"));
}
