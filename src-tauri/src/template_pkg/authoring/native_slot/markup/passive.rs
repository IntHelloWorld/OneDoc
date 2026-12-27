//! Context-sensitive attributes for passive Word formatting. A syntactic
//! style or numbering ID is only a reference. The caller checks its owner
//! and the namespace bindings in the original document and saved package.
use super::{attribute, number};

fn flag(value: &str) -> bool {
    matches!(value, "0" | "1" | "on" | "off" | "true" | "false")
}

fn language(value: &str) -> bool {
    let (language, region) = value
        .split_once('-')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    (2..=3).contains(&language.len())
        && language.bytes().all(|b| b.is_ascii_alphabetic())
        && region.is_none_or(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_alphabetic()))
}

fn style_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn allowed(parent: &str, name: &str, key: &str, value: &str) -> bool {
    if parent == "tblPrEx" && name == "tblLayout" {
        return key == "w:type" && value == "fixed";
    }
    if matches!(parent, "tblCellMar" | "tcMar") || matches!(name, "tblInd" | "wBefore" | "wAfter") {
        return match key {
            "w:type" => value == "dxa",
            "w:w" if name == "tblInd" => number(value.strip_prefix('-').unwrap_or(value), 0, 31680),
            "w:w" if matches!(name, "wBefore" | "wAfter") => number(value, 1, 31680),
            "w:w" => number(value, 0, 31680),
            _ => false,
        };
    }
    if name == "spacing" && parent == "rPr" {
        return key == "w:val" && number(value.strip_prefix('-').unwrap_or(value), 0, 31680);
    }
    match (name, key) {
        ("p" | "tr", "w14:paraId" | "w14:textId") => {
            value.len() == 8
                && value.bytes().all(|b| b.is_ascii_hexdigit())
                && u32::from_str_radix(value, 16).is_ok_and(|id| (1..=0x7fff_ffff).contains(&id))
        }
        ("p" | "r", "w:rsidRPr" | "w:rsidR")
        | ("p", "w:rsidRDefault" | "w:rsidP")
        | ("tr", "w:rsidR" | "w:rsidRPr" | "w:rsidTr") => {
            value.len() == 8 && value.bytes().all(|b| b.is_ascii_hexdigit())
        }
        ("pgSz", "w:code") => number(value, 1, 65535),
        ("pgNumType", "w:start") => number(value, 1, 32767),
        ("docGrid", "w:charSpace") => value == "0",
        ("docGrid", "w:type") => value == "lines",
        ("pStyle" | "rStyle" | "tblStyle", "w:val") => style_id(value),
        ("ilvl", "w:val") => value == "-1" || number(value, 0, 8),
        ("numId", "w:val") => number(value, 0, 32767),
        ("outlineLvl", "w:val") => number(value, 0, 9),
        ("spacing", "w:beforeLines" | "w:afterLines") => number(value, 0, 31680),
        ("spacing", "w:beforeAutospacing" | "w:afterAutospacing") => flag(value),
        ("textAlignment", "w:val") => value == "auto",
        (
            "titlePg" | "tblHeader" | "adjustRightInd" | "autoSpaceDE" | "autoSpaceDN" | "bidi"
            | "contextualSpacing" | "keepLines" | "keepNext" | "kinsoku" | "overflowPunct"
            | "pageBreakBefore" | "snapToGrid" | "topLinePunct" | "widowControl" | "wordWrap"
            | "caps" | "noProof",
            "w:val",
        ) => flag(value),
        ("highlight", "w:val") => matches!(value, "none" | "yellow"),
        ("jc", "w:val") if value == "distribute" => parent == "pPr",
        ("position", "w:val") => number(value.strip_prefix('-').unwrap_or(value), 0, 31680),
        ("rFonts", "w:hint") => matches!(value, "default" | "eastAsia"),
        ("rFonts", "w:asciiTheme" | "w:eastAsiaTheme" | "w:hAnsiTheme" | "w:cstheme") => {
            matches!(value, "minorHAnsi" | "minorEastAsia" | "minorBidi")
        }
        ("lang", "w:val" | "w:eastAsia" | "w:bidi") => language(value),
        ("kern", "w:val") => number(value, 0, 1638),
        ("w", "w:val") => number(value, 1, 600),
        ("u", "w:val") => matches!(value, "single" | "none" | "dotted"),
        ("vertAlign", "w:val") => matches!(value, "baseline" | "superscript" | "subscript"),
        ("br", "w:type") => matches!(value, "page" | "textWrapping"),
        ("sym", "w:font") => value == "Wingdings",
        ("sym", "w:char") => matches!(value, "00A8" | "F0FE"),
        ("vMerge", "w:val") => matches!(value, "restart" | "continue"),
        ("gridBefore" | "gridAfter", "w:val") => number(value, 1, 62),
        ("tblOverlap", "w:val") => value == "never",
        _ => attribute(name, key, value),
    }
}

#[derive(Default)]
pub(super) struct Attributes {
    count: usize,
    value: bool,
    line: bool,
    line_rule: bool,
    para_id: bool,
    text_id: bool,
}

impl Attributes {
    pub(super) fn accept(&mut self, parent: &str, name: &str, key: &str, value: &str) -> bool {
        self.count += 1;
        self.value |= key == "w:val";
        self.line |= key == "w:line";
        self.line_rule |= key == "w:lineRule";
        self.para_id |= key == "w14:paraId";
        self.text_id |= key == "w14:textId";
        allowed(parent, name, key, value)
    }

    pub(super) fn complete(&self, parent: &str, name: &str) -> bool {
        match (parent, name) {
            // A text revision ID may repeat. Require its owning paragraph
            // ID so the caller always checks w14 and paragraph uniqueness.
            (_, "p" | "tr") => !self.text_id || self.para_id,
            ("tblPrEx", "tblLayout") => self.count == 1,
            ("tblCellMar" | "tcMar", _) | (_, "tblInd" | "sym" | "wBefore" | "wAfter") => {
                self.count == 2
            }
            ("rPr", "spacing") => self.value,
            ("pPr", "spacing") => self.count > 0 && (!self.line_rule || self.line),
            (_, "pgNumType") => self.count > 0,
            (
                _,
                "numFmt" | "numRestart" | "type" | "formProt" | "gridSpan" | "sz" | "szCs" | "jc"
                | "vAlign" | "color" | "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
                | "gridBefore" | "gridAfter" | "pStyle" | "rStyle" | "tblStyle" | "ilvl" | "numId"
                | "outlineLvl" | "textAlignment" | "highlight" | "u" | "w" | "vertAlign" | "kern"
                | "position" | "tblOverlap",
            ) => self.value,
            _ => true,
        }
    }
}
