use crate::common::xml::{escape_xml_attr, is_safe_color_value};
use crate::models::{RunTypography, TextRun};
use std::collections::HashMap;
use std::fmt::Write;
use std::str::FromStr;

/// Only text-run hosts can retain a typed span. The rest of the reader
/// remains lenient about unrelated legacy markup.
#[derive(Clone, Copy, Default)]
pub(super) enum SpanContext {
    #[default]
    Root,
    Document,
    List,
    Table,
    Section,
    Row,
    Cell,
    Text,
    Unsupported,
}

impl SpanContext {
    pub(super) fn child(self, tag: &str) -> Self {
        match (self, tag) {
            (Self::Root, "od-doc") => Self::Document,
            (Self::Document, "p" | "h1" | "h2" | "h3" | "h4") => Self::Text,
            (Self::Document, "ul" | "ol") => Self::List,
            (Self::List, "li") => Self::Text,
            (Self::Document, "table") => Self::Table,
            (Self::Table, "thead" | "tbody") => Self::Section,
            (Self::Table | Self::Section, "tr") => Self::Row,
            (Self::Row, "th" | "td") => Self::Cell,
            (Self::Cell, "p") => Self::Text,
            (
                Self::Cell | Self::Text,
                "span" | "b" | "strong" | "i" | "em" | "u" | "sup" | "code",
            ) => Self::Text,
            _ => Self::Unsupported,
        }
    }
}

const ATTRS: [&str; 10] = [
    "font-ascii",
    "font-h-ansi",
    "font-east-asia",
    "hint",
    "size-half-pt",
    "spacing-twips",
    "snap-to-grid",
    "highlight",
    "bold-cs",
    "italic-cs",
];
const RESETS: [&str; 2] = ["bold", "italic"];

pub(super) fn typography_key(key: &str) -> Option<&'static str> {
    ATTRS
        .iter()
        .chain(&RESETS)
        .copied()
        .find(|k| key.eq_ignore_ascii_case(k))
}

fn number<T: FromStr>(raw: &str) -> Result<T, String> {
    if !raw.starts_with('+') {
        if let Ok(value) = raw.parse() {
            return Ok(value);
        }
    }
    Err("行内字号或字距必须为范围内的十进制整数".into())
}

pub(super) fn parse_typography(
    parent: SpanContext,
    tag: &str,
    attrs: &HashMap<String, String>,
) -> Result<Option<Box<RunTypography>>, String> {
    let has_properties = ATTRS.iter().any(|&name| attrs.contains_key(name));
    if !has_properties && !RESETS.iter().any(|&name| attrs.contains_key(name)) {
        return Ok(None);
    }
    if tag != "span" || !matches!(parent, SpanContext::Text | SpanContext::Cell) {
        return Err("行内排版属性仅可用于段落、标题、列表项或表格单元格内的 <span>".into());
    }
    for key in RESETS {
        if attrs.get(key).is_some_and(|v| v != "false") {
            return Err(format!("行内 {key} 仅可用 false 取消格式"));
        }
    }
    if !has_properties {
        return Ok(None);
    }
    let properties = RunTypography {
        ascii: attrs.get("font-ascii").cloned(),
        h_ansi: attrs.get("font-h-ansi").cloned(),
        east_asia: attrs.get("font-east-asia").cloned(),
        hint: attrs.get("hint").map(|v| v.parse()).transpose()?,
        size_half_pt: attrs.get("size-half-pt").map(|v| number(v)).transpose()?,
        spacing_twips: attrs.get("spacing-twips").map(|v| number(v)).transpose()?,
        snap_to_grid: attrs
            .get("snap-to-grid")
            .map(|v| v.parse::<bool>())
            .transpose()
            .map_err(|_| "行内 snap-to-grid 必须为 true 或 false")?,
        highlight: attrs.get("highlight").map(|v| v.parse()).transpose()?,
        bold_cs: attrs.get("bold-cs").map(|v| v.parse()).transpose()?,
        italic_cs: attrs.get("italic-cs").map(|v| v.parse()).transpose()?,
    };
    properties.validate()?;
    Ok(Some(Box::new(properties)))
}

#[derive(Default, Clone)]
pub(super) struct SpanStyle {
    // Depth at the last explicit reset. A nested b/i can turn the mark
    // back on without the outer b/i leaking through the reset.
    pub(super) bold_reset: Option<usize>,
    pub(super) italic_reset: Option<usize>,
    pub(super) color: Option<String>,
    pub(super) typography: Option<Box<RunTypography>>,
}

impl SpanStyle {
    pub(super) fn overlay(
        &mut self,
        color: Option<String>,
        properties: Option<Box<RunTypography>>,
    ) {
        if color.is_some() {
            self.color = color;
        }
        if let Some(mut p) = properties {
            if let Some(parent) = self.typography.take() {
                p.ascii = p.ascii.or(parent.ascii);
                p.h_ansi = p.h_ansi.or(parent.h_ansi);
                p.east_asia = p.east_asia.or(parent.east_asia);
                p.hint = p.hint.or(parent.hint);
                p.size_half_pt = p.size_half_pt.or(parent.size_half_pt);
                p.spacing_twips = p.spacing_twips.or(parent.spacing_twips);
                p.snap_to_grid = p.snap_to_grid.or(parent.snap_to_grid);
                p.highlight = p.highlight.or(parent.highlight);
                p.bold_cs = p.bold_cs.or(parent.bold_cs);
                p.italic_cs = p.italic_cs.or(parent.italic_cs);
            }
            self.typography = Some(p);
        }
    }
}

pub(super) fn span_attributes(run: &TextRun) -> String {
    let mut attrs = String::new();
    if let Some(color) = run
        .color
        .as_deref()
        .map(str::trim)
        .filter(|c| is_safe_color_value(c))
    {
        write!(attrs, r#" color="{}""#, escape_xml_attr(color)).unwrap();
    }
    if run.bold == Some(false) {
        attrs.push_str(r#" bold="false""#);
    }
    if run.italic == Some(false) {
        attrs.push_str(r#" italic="false""#);
    }
    if let Some(p) = &run.typography {
        for (key, value) in [
            ("font-ascii", &p.ascii),
            ("font-h-ansi", &p.h_ansi),
            ("font-east-asia", &p.east_asia),
        ] {
            if let Some(name) = value {
                write!(attrs, r#" {key}="{}""#, escape_xml_attr(name)).unwrap();
            }
        }
        if let Some(hint) = p.hint {
            write!(attrs, r#" hint="{}""#, hint.as_str()).unwrap();
        }
        if let Some(size) = p.size_half_pt {
            write!(attrs, r#" size-half-pt="{size}""#).unwrap();
        }
        if let Some(spacing) = p.spacing_twips {
            write!(attrs, r#" spacing-twips="{spacing}""#).unwrap();
        }
        if let Some(snap) = p.snap_to_grid {
            write!(attrs, r#" snap-to-grid="{snap}""#).unwrap();
        }
        if let Some(highlight) = p.highlight {
            write!(attrs, r#" highlight="{}""#, highlight.as_str()).unwrap();
        }
        for (name, setting) in [("bold-cs", p.bold_cs), ("italic-cs", p.italic_cs)] {
            if let Some(v) = setting {
                write!(attrs, r#" {name}="{}""#, v.as_str()).unwrap();
            }
        }
    }
    attrs
}
