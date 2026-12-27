//! Direct formatting for named, reusable table layouts. Keep unspecified
//! edges and switches absent so that Word can still inherit native styles.
use super::paragraph_layout::Layout;
use super::style_builder::write_mark_rpr;
use crate::models::{Borders, CellStyle, Margins, TableLayout, TextStyleSpec};
use crate::ooxml::spec::map_align;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use quick_xml::Writer;
use std::io::Cursor;

type XmlWriter = Writer<Cursor<Vec<u8>>>;

fn write_switch(w: &mut XmlWriter, tag: &str, value: Option<bool>) -> Result<(), String> {
    if let Some(on) = value {
        write_empty(w, tag, &[("w:val", if on { "1" } else { "0" })])?;
    }
    Ok(())
}

fn write_margins(w: &mut XmlWriter, tag: &str, margins: &Margins) -> Result<(), String> {
    start_el(w, tag, &[])?;
    for (edge, twips) in [
        ("w:top", margins.top),
        ("w:left", margins.left),
        ("w:bottom", margins.bottom),
        ("w:right", margins.right),
    ] {
        if let Some(n) = twips {
            write_empty(w, edge, &[("w:w", &n.to_string()), ("w:type", "dxa")])?;
        }
    }
    end_el(w, tag)
}

fn write_borders(w: &mut XmlWriter, tag: &str, borders: &Borders) -> Result<(), String> {
    start_el(w, tag, &[])?;
    for (edge, border) in [
        ("w:top", &borders.top),
        ("w:left", &borders.left),
        ("w:bottom", &borders.bottom),
        ("w:right", &borders.right),
        ("w:insideH", &borders.inside_h),
        ("w:insideV", &borders.inside_v),
    ] {
        let Some(border) = border else { continue };
        if border.size == 0 {
            write_empty(w, edge, &[("w:val", "nil")])?;
        } else {
            let size = border.size.to_string();
            let mut attrs = vec![
                ("w:val", "single"),
                ("w:sz", size.as_str()),
                ("w:space", "0"),
            ];
            if let Some(color) = border.color.as_deref() {
                attrs.push(("w:color", color.trim_start_matches('#')));
            }
            write_empty(w, edge, &attrs)?;
        }
    }
    end_el(w, tag)
}

fn write_shading(w: &mut XmlWriter, fill: Option<&str>) -> Result<(), String> {
    match fill {
        None => Ok(()),
        Some("none") => write_empty(w, "w:shd", &[("w:val", "nil")]),
        Some(color) => write_empty(
            w,
            "w:shd",
            &[
                ("w:val", "clear"),
                ("w:color", "auto"),
                ("w:fill", color.trim_start_matches('#')),
            ],
        ),
    }
}

pub(super) fn write_table_options(w: &mut XmlWriter, layout: &TableLayout) -> Result<(), String> {
    if let Some(n) = layout.indent_twips {
        write_empty(w, "w:tblInd", &[("w:w", &n.to_string()), ("w:type", "dxa")])?;
    }
    if let Some(borders) = &layout.borders {
        write_borders(w, "w:tblBorders", borders)?;
    }
    if let Some(fixed) = layout.fixed {
        let algorithm = if fixed { "fixed" } else { "autofit" };
        write_empty(w, "w:tblLayout", &[("w:type", algorithm)])?;
    }
    if let Some(margins) = &layout.margins {
        write_margins(w, "w:tblCellMar", margins)?;
    }
    Ok(())
}

pub(super) fn write_row_options(
    w: &mut XmlWriter,
    layout: &TableLayout,
    index: usize,
    header: bool,
) -> Result<(), String> {
    let row = layout.row_style(index);
    write_switch(w, "w:cantSplit", row.cant_split)?;
    let height = row.height_twips.map(|h| h.to_string());
    let mut attrs = Vec::new();
    if let Some(value) = height.as_deref() {
        attrs.push(("w:val", value));
    }
    if let Some(rule) = row.height_rule.as_deref() {
        attrs.push(("w:hRule", rule));
    }
    if !attrs.is_empty() {
        write_empty(w, "w:trHeight", &attrs)?;
    }
    if header {
        write_switch(w, "w:tblHeader", layout.repeat_header)?;
    }
    if let Some(placement) = row.placement.as_deref() {
        write_empty(w, "w:jc", &[("w:val", placement)])?;
    }
    Ok(())
}

pub(super) fn write_cell_options(w: &mut XmlWriter, cell: &CellStyle) -> Result<(), String> {
    if let Some(borders) = &cell.borders {
        write_borders(w, "w:tcBorders", borders)?;
    }
    write_shading(w, cell.fill.as_deref())?;
    if let Some(margins) = &cell.margins {
        write_margins(w, "w:tcMar", margins)?;
    }
    if let Some(align) = cell.vertical_align.as_deref() {
        write_empty(w, "w:vAlign", &[("w:val", align)])?;
    }
    Ok(())
}

/// A mapped table style supplies paragraph and text defaults. For an unbound
/// table, format the paragraph mark even when there is no text run in the cell.
pub(super) fn write_cell_paragraph(
    w: &mut XmlWriter,
    cell: &CellStyle,
    spec: Option<&TextStyleSpec>,
    column_align: Option<&str>,
    inherit_alignment: bool,
    auto_color: Option<&str>,
    last_paragraph: bool,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    let keep = spec.and_then(|s| s.keep_with_next);
    write_switch(w, "w:keepNext", keep)?;
    write_switch(w, "w:keepLines", keep)?;
    write_shading(w, cell.paragraph_fill.as_deref())?;
    write_switch(w, "w:wordWrap", cell.word_wrap)?;
    write_switch(w, "w:overflowPunct", cell.overflow_punct)?;
    write_switch(w, "w:autoSpaceDE", cell.auto_space_de)?;
    write_switch(w, "w:autoSpaceDN", cell.auto_space_dn)?;
    Layout::default().write_spacing_values(
        w,
        spec,
        cell.before_twips,
        cell.after_twips,
        cell.line,
    )?;
    if let Some(role) = spec {
        let layout = Layout::default();
        layout.write_indent(w, Some(0.0), role.size_pt)?;
    }
    let align = cell.align.as_deref().or(column_align).or_else(|| {
        spec.filter(|_| !inherit_alignment)
            .map(|s| s.align.as_str())
    });
    if let Some(align) = align {
        write_empty(w, "w:jc", &[("w:val", map_align(align))])?;
    }
    let weight = cell.end_mark_bold.filter(|_| last_paragraph);
    let italic = cell.end_mark_italic.filter(|_| last_paragraph);
    let mark = cell.mark.as_ref().filter(|_| last_paragraph);
    write_mark_rpr(w, spec, weight, italic, mark, auto_color)?;
    end_el(w, "w:pPr")
}

/// Preserve the separator slot in the emission ledger. Disabling grid snapping
/// prevents Word from enlarging the one-twip line to a full document grid line.
pub(super) fn write_compact_spacing(w: &mut XmlWriter) -> Result<(), String> {
    write_switch(w, "w:snapToGrid", Some(false))?;
    write_empty(
        w,
        "w:spacing",
        &[
            ("w:before", "0"),
            ("w:after", "0"),
            ("w:line", "1"),
            ("w:lineRule", "exact"),
        ],
    )
}
