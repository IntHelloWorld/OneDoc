use super::table_grid::present;
use serde::{Deserialize, Serialize};

mod validation;
mod wire;

pub(crate) use validation::{
    resolve_table_layout, validate_table_layouts, validate_table_references,
};
pub(crate) use wire::parse_table_layout_override;
use wire::{columns, record, rules};
pub(super) use wire::{deserialize_layouts, present_record, records};

const MAX_LAYOUTS: usize = 32;
const MAX_RULES: usize = 4096;

/// Named table properties. A missing value inherits the previous layer,
/// including when the explicit value at that layer is zero or false.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableLayout {
    pub id: String,
    pub name: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub reuse: Option<TableReuse>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub width_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub indent_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "columns"
    )]
    pub column_twips: Option<Vec<u16>>,
    /// Per-column Word tcW when every physical row has the same simple
    /// cells and their preferred widths differ from the fixed grid.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "columns"
    )]
    pub preferred_cell_twips: Option<Vec<u16>>,
    /// Resolve uncolored text against cell and paragraph shading, including
    /// new text entered into a previously empty physical first row.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub auto_text_color: Option<bool>,
    /// Preserve a source table's omitted justification instead of imposing
    /// the centered placement used by authored layouts.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub inherit_alignment: Option<bool>,
    /// Omit the cell paragraph justification when the cell and its column
    /// have no explicit override. Table placement is independent.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub inherit_cell_alignment: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub fixed: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub repeat_header: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub compact_after: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub margins: Option<Margins>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub borders: Option<Borders>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub row_defaults: Option<RowStyle>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "rules"
    )]
    pub rows: Option<Vec<TableRowRule>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "rules"
    )]
    pub cells: Option<Vec<TableCellRule>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Margins {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub top: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub right: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bottom: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub left: Option<u16>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Borders {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub top: Option<Border>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub right: Option<Border>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub bottom: Option<Border>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub left: Option<Border>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub inside_h: Option<Border>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub inside_v: Option<Border>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Border {
    pub size: u16,
    /// Only zero-width borders can override the original Word "nil" default.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub suppression: Option<BorderSuppression>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BorderSuppression {
    None,
}

impl<'de> Deserialize<'de> for BorderSuppression {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        // The wire value is a string, never a tagged object.
        match String::deserialize(d)?.as_str() {
            "none" => Ok(Self::None),
            other => Err(serde::de::Error::unknown_variant(other, &["none"])),
        }
    }
}

impl Border {
    pub(crate) fn word_value(&self) -> Result<&'static str, String> {
        match (self.size, self.suppression) {
            (0, None) => Ok("nil"),
            (0, Some(BorderSuppression::None)) => Ok("none"),
            (2..=96, None) => Ok("single"),
            _ => Err("表格边框线宽或无边框处理无效".into()),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RowStyle {
    /// Physical row placement (trPr/jc), independent of paragraph alignment.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub placement: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub height_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub height_rule: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub cant_split: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub cell: Option<CellStyle>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableRowRule {
    pub row: usize,
    #[serde(deserialize_with = "record")]
    pub style: RowStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CellStyle {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub margins: Option<Margins>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub borders: Option<Borders>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub fill: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub paragraph_fill: Option<String>,
    /// Physical spacing shared by every paragraph of this cell.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub line: Option<super::ParagraphLine>,
    /// Only the final paragraph mark of the physical cell, independent of its text.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub end_mark_bold: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub end_mark_italic: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub mark: Option<super::RunTypography>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub vertical_align: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub align: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub word_wrap: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "autoSpaceDE",
        deserialize_with = "present"
    )]
    pub auto_space_de: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "autoSpaceDN",
        deserialize_with = "present"
    )]
    pub auto_space_dn: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub overflow_punct: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableCellRule {
    pub row: usize,
    pub col: usize,
    #[serde(deserialize_with = "record")]
    pub style: CellStyle,
}

/// Formatting for fresh data. No cell text, field keys, object references or
/// master identities are part of this contract.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableReuse {
    pub columns: usize,
    pub body_rows: usize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "rules"
    )]
    pub runs: Option<Vec<TableRunRule>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableRunRule {
    pub row: usize,
    pub col: usize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bold: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub italic: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub underline: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub color: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub typography: Option<super::RunTypography>,
}

// Keep outer edges at the edges and cycle interior styles. A single
// representative body row supplies every new row. Never repeat a header.
fn pattern_index(index: usize, count: usize, sample: usize) -> usize {
    if index == 0 || sample == 1 {
        0
    } else if index + 1 == count {
        sample - 1
    } else {
        1 + (index - 1) % sample.saturating_sub(2).max(1)
    }
}

impl TableLayout {
    pub(crate) fn pattern_row(&self, index: usize, height: usize) -> usize {
        match &self.reuse {
            Some(pattern) if pattern.body_rows > 0 => {
                pattern_index(index, height, pattern.body_rows + 1)
            }
            _ => index,
        }
    }

    pub(crate) fn pattern_column(&self, index: usize, width: usize) -> usize {
        self.reuse.as_ref().map_or(index, |pattern| {
            pattern_index(index, width, pattern.columns)
        })
    }

    pub fn row_style(&self, row: usize) -> RowStyle {
        let mut style = self.row_defaults.clone().unwrap_or_default();
        if let Some(rules) = &self.rows {
            if let Ok(i) = rules.binary_search_by_key(&row, |r| r.row) {
                let delta = &rules[i].style;
                apply(&mut style.placement, &delta.placement);
                style.height_twips = delta.height_twips.or(style.height_twips);
                apply(&mut style.height_rule, &delta.height_rule);
                style.cant_split = delta.cant_split.or(style.cant_split);
                if let Some(cell) = &delta.cell {
                    style.cell.get_or_insert_default().overlay(cell);
                }
            }
        }
        style
    }

    /// Call once per physical cell, including the start of each continuation.
    /// The column coordinate is the logical grid index before spanning.
    pub fn cell_style(&self, row: usize, col: usize) -> CellStyle {
        let mut style = self.row_style(row).cell.unwrap_or_default();
        if let Some(rules) = &self.cells {
            if let Ok(i) = rules.binary_search_by_key(&(row, col), |r| (r.row, r.col)) {
                style.overlay(&rules[i].style);
            }
        }
        style
    }
}

fn apply<T: Clone>(target: &mut Option<T>, delta: &Option<T>) {
    if delta.is_some() {
        target.clone_from(delta);
    }
}

impl CellStyle {
    fn overlay(&mut self, delta: &Self) {
        if let Some(m) = &delta.margins {
            let dest = self.margins.get_or_insert_default();
            dest.top = m.top.or(dest.top);
            dest.right = m.right.or(dest.right);
            dest.bottom = m.bottom.or(dest.bottom);
            dest.left = m.left.or(dest.left);
        }
        if let Some(b) = &delta.borders {
            let dest = self.borders.get_or_insert_default();
            apply(&mut dest.top, &b.top);
            apply(&mut dest.right, &b.right);
            apply(&mut dest.bottom, &b.bottom);
            apply(&mut dest.left, &b.left);
        }
        apply(&mut self.fill, &delta.fill);
        apply(&mut self.paragraph_fill, &delta.paragraph_fill);
        self.before_twips = delta.before_twips.or(self.before_twips);
        self.after_twips = delta.after_twips.or(self.after_twips);
        self.line = delta.line.or(self.line);
        self.end_mark_bold = delta.end_mark_bold.or(self.end_mark_bold);
        self.end_mark_italic = delta.end_mark_italic.or(self.end_mark_italic);
        apply(&mut self.mark, &delta.mark);
        apply(&mut self.vertical_align, &delta.vertical_align);
        apply(&mut self.align, &delta.align);
        self.word_wrap = delta.word_wrap.or(self.word_wrap);
        self.auto_space_de = delta.auto_space_de.or(self.auto_space_de);
        self.auto_space_dn = delta.auto_space_dn.or(self.auto_space_dn);
        self.overflow_punct = delta.overflow_punct.or(self.overflow_punct);
    }
}

#[cfg(test)]
mod tests;
