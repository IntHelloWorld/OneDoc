//! A closed grammar for native edges and section properties. Only a section
//! story reference can carry a relationship ID. The containing package
//! resolves style, numbering, namespace and relationship dependencies.
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

mod grid;
mod passive;
mod properties;
#[cfg(test)]
mod tests;

const BAD: &str = "原生固定区的结构、属性或表格网格暂不能完整保留";

// Word can split an apparent placeholder into separate runs. Do not
// allow it into a fixed fragment even when it has no recognised key.
pub(super) fn has_placeholder(brace: &mut bool, text: &str) -> bool {
    let marker = (*brace && text.starts_with('{')) || text.contains("{{");
    if !text.is_empty() {
        *brace = text.ends_with('{');
    }
    marker
}

fn child(parent: &str, name: &str) -> bool {
    match parent {
        "body" => matches!(name, "p" | "tbl" | "bookmarkEnd"),
        "section" => name == "sectPr",
        "sectPr" => matches!(
            name,
            "headerReference"
                | "footerReference"
                | "pgSz"
                | "pgMar"
                | "pgBorders"
                | "pgNumType"
                | "cols"
                | "titlePg"
                | "docGrid"
        ),
        "tbl" => matches!(name, "tblPr" | "tblGrid" | "tr"),
        "tblPr" => matches!(
            name,
            "tblStyle"
                | "tblW"
                | "tblBorders"
                | "tblLayout"
                | "tblLook"
                | "jc"
                | "tblCellMar"
                | "tblInd"
        ),
        "tblPrEx" => matches!(name, "tblBorders" | "tblLayout" | "tblCellMar"),
        "tblBorders" | "tcBorders" => {
            matches!(
                name,
                "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
            )
        }
        "tblGrid" => name == "gridCol",
        "tr" => matches!(name, "tblPrEx" | "trPr" | "tc"),
        "trPr" => matches!(name, "trHeight" | "cantSplit" | "tblHeader" | "jc"),
        "tc" => matches!(name, "tcPr" | "p"),
        "tcPr" => matches!(
            name,
            "tcW" | "gridSpan" | "shd" | "tcBorders" | "vAlign" | "vMerge"
        ),
        "p" => matches!(name, "pPr" | "r" | "bookmarkStart" | "bookmarkEnd"),
        "pPr" => matches!(
            name,
            "jc" | "spacing"
                | "ind"
                | "pBdr"
                | "pStyle"
                | "rPr"
                | "sectPr"
                | "tabs"
                | "shd"
                | "numPr"
                | "outlineLvl"
                | "adjustRightInd"
                | "autoSpaceDE"
                | "autoSpaceDN"
                | "bidi"
                | "contextualSpacing"
                | "keepLines"
                | "keepNext"
                | "kinsoku"
                | "overflowPunct"
                | "pageBreakBefore"
                | "snapToGrid"
                | "textAlignment"
                | "topLinePunct"
                | "widowControl"
                | "wordWrap"
        ),
        "pBdr" | "pgBorders" | "tblCellMar" => matches!(name, "top" | "bottom" | "left" | "right"),
        "numPr" => matches!(name, "ilvl" | "numId"),
        "tabs" => name == "tab",
        "r" => matches!(
            name,
            "rPr" | "t" | "tab" | "br" | "cr" | "sym" | "lastRenderedPageBreak"
        ),
        "rPr" => matches!(
            name,
            "b" | "i"
                | "bCs"
                | "iCs"
                | "strike"
                | "color"
                | "rFonts"
                | "sz"
                | "szCs"
                | "rStyle"
                | "caps"
                | "highlight"
                | "lang"
                | "kern"
                | "noProof"
                | "shd"
                | "snapToGrid"
                | "spacing"
                | "u"
                | "vertAlign"
                | "w"
        ),
        _ => false,
    }
}

fn number(value: &str, min: u16, max: u16) -> bool {
    value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<u16>().is_ok_and(|n| (min..=max).contains(&n))
}

fn valid_character(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | ' '..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')
}

pub(super) fn attribute(name: &str, key: &str, value: &str) -> bool {
    if name == "t" {
        return key == "xml:space" && matches!(value, "preserve" | "default");
    }
    let Some(key) = key.strip_prefix("w:") else {
        return false;
    };
    match (name, key) {
        ("sectPr", "rsidR" | "rsidRPr" | "rsidSect") => {
            value.len() == 8 && value.bytes().all(|b| b.is_ascii_hexdigit())
        }
        ("pgSz", "w" | "h") | ("gridCol", "w") | ("docGrid", "linePitch") => {
            number(value, 1, 31680)
        }
        ("pgSz", "orient") => matches!(value, "portrait" | "landscape"),
        ("pgMar", "top" | "bottom" | "left" | "right" | "header" | "footer" | "gutter")
        | ("cols", "space")
        | ("tblW" | "tcW", "w")
        | ("spacing", "before" | "after" | "line")
        | ("trHeight", "val") => number(value, 0, 31680),
        ("cols", "num") => value == "1",
        ("tblW" | "tcW", "type") => matches!(value, "dxa" | "auto"),
        ("tblLayout", "type") => matches!(value, "fixed" | "autofit"),
        ("gridSpan", "val") => number(value, 1, 63),
        ("trHeight", "hRule") => matches!(value, "auto" | "atLeast" | "exact"),
        ("vAlign", "val") => matches!(value, "top" | "center" | "bottom"),
        ("jc", "val") => matches!(value, "left" | "center" | "right" | "both"),
        ("spacing", "lineRule") => matches!(value, "auto" | "atLeast" | "exact"),
        ("b" | "i" | "bCs" | "iCs" | "strike" | "cantSplit", "val") => {
            matches!(value, "0" | "1" | "true" | "false" | "off" | "on")
        }
        ("sz" | "szCs", "val") => number(value, 1, 1638),
        ("rFonts", "ascii" | "eastAsia" | "hAnsi" | "cs") => {
            !value.is_empty() && value.len() <= 256 && !value.contains(char::is_control)
        }
        ("shd", "val") => matches!(value, "clear" | "solid" | "nil"),
        ("color", "val")
        | ("shd", "fill" | "color")
        | ("top" | "bottom" | "left" | "right" | "insideH" | "insideV", "color") => {
            value == "auto" || (value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit()))
        }
        ("top" | "bottom" | "left" | "right" | "insideH" | "insideV", key) => match key {
            "val" => matches!(value, "single" | "double" | "none" | "nil"),
            "sz" => number(value, 0, 96),
            "space" => number(value, 0, 31),
            _ => false,
        },
        _ => false,
    }
}

struct Frame {
    name: String,
    seen: HashSet<String>,
}

impl Frame {
    fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            seen: HashSet::new(),
        }
    }

    fn ordered(&self, name: &str, depth: usize) -> bool {
        match (self.name.as_str(), name) {
            // Only the body / p / pPr path has this depth. A nested cell
            // paragraph may contain the same formatting, never a section.
            ("pPr", "sectPr") => depth == 3,
            ("pPr", _) if self.seen.contains("sectPr") || self.seen.contains("rPr") => false,
            ("tblPrEx", "tblLayout") => !self.seen.contains("tblCellMar"),
            ("tblPrEx", "tblBorders") => {
                !self.seen.contains("tblLayout") && !self.seen.contains("tblCellMar")
            }
            ("tr", "trPr") => !self.seen.contains("tc"),
            ("numPr", "ilvl") => !self.seen.contains("numId"),
            ("r", "rPr")
            | (_, "tblPr" | "tblPrEx" | "pPr" | "tcPr" | "pStyle" | "rStyle" | "tblStyle") => {
                self.seen.is_empty()
            }
            _ => true,
        }
    }

    fn push(
        &mut self,
        tag: &BytesStart<'_>,
        depth: usize,
        grid: &mut grid::Grid,
        ids: &mut HashSet<u32>,
    ) -> Result<Self, String> {
        let qname = tag.name();
        let name = std::str::from_utf8(qname.as_ref())
            .map_err(|_| BAD)?
            .strip_prefix("w:")
            .ok_or(BAD)?;
        if !child(&self.name, name) || !self.ordered(name, depth) {
            return Err(format!("{BAD}（{} / {name}）", self.name));
        }
        if matches!(name, "bookmarkStart" | "bookmarkEnd") {
            super::bookmarks::attributes(tag)?;
            self.seen.insert(name.to_owned());
            return Ok(Self::new(name));
        }
        if matches!(name, "headerReference" | "footerReference") {
            let kind = properties::story_reference(tag)?;
            if !self.seen.insert(format!("{name}:{kind}")) {
                return Err(BAD.into());
            }
            return Ok(Self::new(name));
        }
        if self.name == "tabs" {
            let pos = properties::tab_stop(tag)?;
            if self.seen.len() >= 64 || !self.seen.insert(pos.to_string()) {
                return Err(BAD.into());
            }
            return Ok(Self::new(name));
        }
        if !self.seen.insert(name.to_owned())
            && !matches!(
                name,
                "p" | "tbl" | "gridCol" | "tr" | "tc" | "r" | "t" | "tab" | "br" | "cr" | "sym"
            )
        {
            return Err(format!("{BAD}（{} / {name}）", self.name));
        }
        match name {
            "ind" => {
                properties::indent(tag)?;
                return Ok(Self::new(name));
            }
            "tblLook" => {
                properties::table_look(tag)?;
                return Ok(Self::new(name));
            }
            _ => grid.start(name)?,
        }
        let mut attrs = passive::Attributes::default();
        for attr in tag.attributes() {
            let attr = attr.map_err(|e| e.to_string())?;
            let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
            if (key == "w14:paraId"
                || matches!(name, "pStyle" | "rStyle" | "tblStyle" | "numId" | "ilvl"))
                && attr.value.contains(&b'&')
            {
                return Err(BAD.into());
            }
            let value = attr.unescape_value().map_err(|e| e.to_string())?;
            if !attrs.accept(&self.name, name, key, &value) {
                return Err(format!("{BAD}（{name} / {key}）"));
            }
            if key == "w14:paraId" && !ids.insert(u32::from_str_radix(&value, 16).map_err(|_| BAD)?)
            {
                return Err(BAD.into());
            }
            if key == "w:val" {
                match name {
                    "gridSpan" => grid.span = value.parse().map_err(|_| BAD)?,
                    "vMerge" => grid.merge(&value),
                    // Some writers pair ilvl=-1 with numId=0 to remove
                    // numbering. Never treat it as a real outline level.
                    "ilvl" if value == "-1" => {
                        self.seen.insert("clear".into());
                    }
                    "numId" if self.seen.contains("clear") && value != "0" => {
                        return Err(BAD.into())
                    }
                    _ => {}
                }
            }
        }
        if !attrs.complete(&self.name, name) {
            return Err(format!("{BAD}（{} / {name}）", self.name));
        }
        Ok(Self::new(name))
    }

    fn finish(self, grid: &mut grid::Grid) -> Result<(), String> {
        match self.name.as_str() {
            "pBdr" | "pgBorders" | "tblCellMar" | "tabs" | "tblPrEx" if self.seen.is_empty() => {
                return Err(BAD.into())
            }
            "numPr" if !self.seen.contains("numId") || !self.seen.contains("ilvl") => {
                return Err(BAD.into())
            }
            "tbl" if !self.seen.contains("tr") => return Err(BAD.into()),
            "tc" if !self.seen.contains("p") => return Err(BAD.into()),
            _ => grid.finish(&self.name)?,
        }
        Ok(())
    }
}

pub(super) fn edges(shell: &super::SanitizedDotxShell) -> Result<Option<String>, String> {
    let mut ids = HashSet::new();
    let mut picture = None;
    for xml in [&shell.prefix_xml, &shell.suffix_xml] {
        scan(xml, false, &mut ids, &mut picture)?;
    }
    if !ids.is_empty()
        && !shell
            .doc_root_attrs
            .iter()
            .chain(&shell.body_attrs)
            .any(|(k, _)| k == "xmlns:w14")
    {
        return Err(BAD.into());
    }
    Ok(picture)
}

pub(super) fn check(xml: &str, section: bool) -> Result<(), String> {
    scan(xml, section, &mut HashSet::new(), &mut None)
}

fn scan(
    xml: &str,
    section: bool,
    ids: &mut HashSet<u32>,
    picture: &mut Option<String>,
) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = vec![Frame::new(if section { "section" } else { "body" })];
    let mut grid = grid::Grid::default();
    let mut brace = false;
    loop {
        let start = reader.buffer_position() as usize;
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(tag) if tag.name().as_ref() == b"w:pict" => {
                let parent = stack.last_mut().ok_or(BAD)?;
                if parent.name != "r" || picture.is_some() {
                    return Err(BAD.into());
                }
                reader.read_to_end(tag.name()).map_err(|e| e.to_string())?;
                *picture = Some(super::vml::picture(
                    &xml[start..reader.buffer_position() as usize],
                )?);
                parent.seen.insert("pict".to_string());
            }
            Event::Start(tag) => {
                let depth = stack.len();
                let next = stack
                    .last_mut()
                    .ok_or(BAD)?
                    .push(&tag, depth, &mut grid, ids)?;
                if next.name == "p" {
                    brace = false;
                }
                stack.push(next);
            }
            Event::End(_) if stack.len() > 1 => stack.pop().ok_or(BAD)?.finish(&mut grid)?,
            Event::Text(t) => {
                let value = t.unescape().map_err(|e| e.to_string())?;
                let text = stack.last().ok_or(BAD)?.name == "t";
                if (!text
                    && !value
                        .bytes()
                        .all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r')))
                    || (text && has_placeholder(&mut brace, &value))
                    || !value.chars().all(valid_character)
                {
                    return Err(BAD.into());
                }
            }
            Event::Eof
                if stack.len() == 1
                    && (!stack[0].seen.is_empty() || (!section && xml.is_empty())) =>
            {
                return Ok(());
            }
            _ => return Err(BAD.into()),
        }
    }
}
