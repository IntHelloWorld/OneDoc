use super::style_builder::line_spacing_attributes;
use crate::models::{HeadingLayout, TextStyleSpec};
use crate::ooxml::spec::pt_to_twips;
use crate::ooxml::xml_writer::write_empty;
use quick_xml::Writer;
use std::io::Cursor;

/// A bound style supplies its own spacing. Only emit authored attributes for
/// that case. Inline paragraphs retain the role's line spacing and both gaps.
pub(super) fn write_spacing(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: Option<&TextStyleSpec>,
    layout: Option<&HeadingLayout>,
) -> Result<(), String> {
    let before = layout
        .and_then(|l| l.before_twips)
        .map(i64::from)
        .or_else(|| spec.map(|s| pt_to_twips(s.space_before_pt)))
        .map(|v| v.to_string());
    let after = layout
        .and_then(|l| l.after_twips)
        .map(i64::from)
        .or_else(|| spec.map(|s| pt_to_twips(s.space_after_pt)))
        .map(|v| v.to_string());
    let mut attrs = Vec::new();
    if let Some(value) = before.as_deref() {
        attrs.push(("w:before", value));
    }
    if let Some(value) = after.as_deref() {
        attrs.push(("w:after", value));
    }
    let line;
    if let Some(spec) = spec {
        let (height, rule) = line_spacing_attributes(spec);
        line = height.to_string();
        attrs.push(("w:line", &line));
        attrs.push(("w:lineRule", rule));
    }
    if !attrs.is_empty() {
        write_empty(w, "w:spacing", &attrs)?;
    }
    Ok(())
}

/// Word treats first-line and hanging indents as mutually exclusive. A left
/// indent alone preserves the inherited hanging indent or an explicit first
/// line, including the native heading reset persisted by the template.
pub(super) fn write_indent(
    w: &mut Writer<Cursor<Vec<u8>>>,
    first_line_chars: Option<f64>,
    size_pt: f64,
    layout: Option<&HeadingLayout>,
) -> Result<(), String> {
    let left = layout.and_then(|l| l.left_twips).map(|v| v.to_string());
    let hanging = layout.and_then(|l| l.hanging_twips).map(|v| v.to_string());
    let mut attrs = Vec::new();
    if let Some(value) = left.as_deref() {
        attrs.push(("w:left", value));
    }
    let chars;
    let twips;
    if let Some(value) = hanging.as_deref() {
        attrs.push(("w:hanging", value));
    } else if let Some(first) = first_line_chars {
        chars = ((first * 100.0).round() as i64).to_string();
        twips = pt_to_twips(first * size_pt).to_string();
        attrs.push(("w:firstLineChars", &chars));
        attrs.push(("w:firstLine", &twips));
    }
    if !attrs.is_empty() {
        write_empty(w, "w:ind", &attrs)?;
    }
    Ok(())
}
