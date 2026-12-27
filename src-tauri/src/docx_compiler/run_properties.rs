use crate::models::{RunTypography, ScriptEmphasis, TextRun};
use crate::ooxml::spec::pt_to_half_pt;
use crate::ooxml::xml_writer::write_empty;
use quick_xml::Writer;
use std::io::Cursor;

/// Legacy overrides apply to both scripts. A distinct CS instruction can
/// also stand alone, without inventing a regular-weight or upright reset.
pub(super) fn write_emphasis(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tags: (&str, &str),
    ordinary: Option<bool>,
    explicit: bool,
    script: Option<ScriptEmphasis>,
) -> Result<(), String> {
    let (ordinary, cs) = ScriptEmphasis::word_switches(ordinary, explicit, script);
    for (tag, value) in [(tags.0, ordinary), (tags.1, cs)] {
        if let Some(on) = value {
            write_empty(w, tag, if on { &[] } else { &[("w:val", "0")] })?;
        }
    }
    Ok(())
}

/// Resolve each slot separately. A native style binding supplies no direct
/// defaults, so Word can keep inheriting every unedited font and size.
pub(super) fn write_fonts(
    w: &mut Writer<Cursor<Vec<u8>>>,
    properties: Option<&RunTypography>,
    latin: Option<&str>,
    east_asia: Option<&str>,
) -> Result<(), String> {
    let ascii = properties.and_then(|p| p.ascii.as_deref()).or(latin);
    let h_ansi = properties.and_then(|p| p.h_ansi.as_deref()).or(latin);
    let east_asia = properties
        .and_then(|p| p.east_asia.as_deref())
        .or(east_asia);
    let hint = properties.and_then(|p| p.hint).map(|hint| hint.as_str());
    let mut attrs = Vec::new();
    for (name, value) in [
        ("w:ascii", ascii),
        ("w:hAnsi", h_ansi),
        ("w:eastAsia", east_asia),
        ("w:cs", latin),
        ("w:hint", hint),
    ] {
        if let Some(value) = value {
            attrs.push((name, value));
        }
    }
    if !attrs.is_empty() {
        write_empty(w, "w:rFonts", &attrs)?;
    }
    Ok(())
}

pub(super) fn write_snap(
    w: &mut Writer<Cursor<Vec<u8>>>,
    properties: Option<&RunTypography>,
) -> Result<(), String> {
    if let Some(snap) = properties.and_then(|p| p.snap_to_grid) {
        write_empty(
            w,
            "w:snapToGrid",
            &[("w:val", if snap { "1" } else { "0" })],
        )?;
    }
    Ok(())
}

/// Keep explicit zero spacing and an exact half-point size in both modes.
pub(super) fn write_metrics(
    w: &mut Writer<Cursor<Vec<u8>>>,
    properties: Option<&RunTypography>,
    size_pt: Option<f64>,
) -> Result<(), String> {
    if let Some(spacing) = properties.and_then(|p| p.spacing_twips) {
        write_empty(w, "w:spacing", &[("w:val", &spacing.to_string())])?;
    }
    let size = properties
        .and_then(|p| p.size_half_pt)
        .map(i64::from)
        .or_else(|| size_pt.map(pt_to_half_pt));
    if let Some(size) = size {
        let half_pt = size.to_string();
        write_empty(w, "w:sz", &[("w:val", &half_pt)])?;
        write_empty(w, "w:szCs", &[("w:val", &half_pt)])?;
    }
    if let Some(highlight) = properties.and_then(|p| p.highlight) {
        write_empty(w, "w:highlight", &[("w:val", highlight.as_str())])?;
    }
    Ok(())
}

pub(super) fn write_code_and_superscript(
    w: &mut Writer<Cursor<Vec<u8>>>,
    run: Option<&TextRun>,
) -> Result<(), String> {
    if run.and_then(|r| r.code) == Some(true) {
        write_empty(
            w,
            "w:shd",
            &[
                ("w:val", "clear"),
                ("w:color", "auto"),
                ("w:fill", "F1F5F9"),
            ],
        )?;
    }
    if run.and_then(|r| r.superscript) == Some(true) {
        write_empty(w, "w:vertAlign", &[("w:val", "superscript")])?;
    }
    Ok(())
}
