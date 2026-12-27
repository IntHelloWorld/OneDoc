//! A closed grammar for native edges and section properties. Only a section
//! story reference can carry a relationship ID. The containing package
//! resolves each reference separately against the original relationships.
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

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
        "body" => matches!(name, "p" | "tbl"),
        "section" => name == "sectPr",
        "sectPr" => matches!(
            name,
            "headerReference" | "footerReference" | "pgSz" | "pgMar" | "cols" | "docGrid"
        ),
        "tbl" => matches!(name, "tblPr" | "tblGrid" | "tr"),
        "tblPr" => matches!(name, "tblW" | "tblBorders" | "tblLayout" | "tblLook" | "jc"),
        "tblBorders" | "tcBorders" => {
            matches!(
                name,
                "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
            )
        }
        "tblGrid" => name == "gridCol",
        "tr" => matches!(name, "trPr" | "tc"),
        "trPr" => matches!(name, "trHeight" | "cantSplit"),
        "tc" => matches!(name, "tcPr" | "p"),
        "tcPr" => matches!(name, "tcW" | "gridSpan" | "shd" | "tcBorders" | "vAlign"),
        "p" => matches!(name, "pPr" | "r"),
        "pPr" => matches!(name, "jc" | "spacing" | "ind" | "pBdr"),
        "pBdr" => matches!(name, "top" | "bottom" | "left" | "right"),
        "r" => matches!(name, "rPr" | "t" | "tab"),
        "rPr" => matches!(
            name,
            "b" | "i" | "bCs" | "iCs" | "strike" | "color" | "rFonts" | "sz" | "szCs"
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

#[derive(Default)]
struct Grid {
    columns: usize,
    width: usize,
    span: usize,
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

    fn push(&mut self, tag: &BytesStart<'_>, grid: &mut Grid) -> Result<Self, String> {
        let qname = tag.name();
        let name = std::str::from_utf8(qname.as_ref())
            .map_err(|_| BAD)?
            .strip_prefix("w:")
            .ok_or(BAD)?;
        if !child(&self.name, name) {
            return Err(format!("{BAD}（{} / {name}）", self.name));
        }
        if matches!(name, "headerReference" | "footerReference") {
            let kind = properties::story_reference(tag)?;
            if !self.seen.insert(format!("{name}:{kind}")) {
                return Err(BAD.into());
            }
            return Ok(Self::new(name));
        }
        if (name.ends_with("Pr") && name != "sectPr" && !self.seen.is_empty())
            || (!self.seen.insert(name.to_owned())
                && !matches!(
                    name,
                    "p" | "tbl" | "gridCol" | "tr" | "tc" | "r" | "t" | "tab"
                ))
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
            "tbl" => *grid = Grid::default(),
            "gridCol" if grid.columns >= 63 => return Err(BAD.into()),
            "gridCol" => grid.columns += 1,
            "tr" if grid.columns == 0 => return Err(BAD.into()),
            "tr" => grid.width = 0,
            "tc" => grid.span = 1,
            _ => {}
        }
        let mut has_val = false;
        for attr in tag.attributes() {
            let attr = attr.map_err(|e| e.to_string())?;
            let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
            let value = attr.unescape_value().map_err(|e| e.to_string())?;
            if !attribute(name, key, &value) {
                return Err(format!("{BAD}（{name} / {key}）"));
            }
            if key == "w:val" {
                has_val = true;
                if name == "gridSpan" {
                    grid.span = value.parse().map_err(|_| BAD)?;
                }
            }
        }
        if !has_val
            && matches!(
                name,
                "gridSpan"
                    | "sz"
                    | "szCs"
                    | "jc"
                    | "vAlign"
                    | "color"
                    | "top"
                    | "bottom"
                    | "left"
                    | "right"
                    | "insideH"
                    | "insideV"
            )
        {
            return Err(BAD.into());
        }
        Ok(Self::new(name))
    }

    fn finish(self, grid: &mut Grid) -> Result<(), String> {
        match self.name.as_str() {
            "pBdr" if self.seen.is_empty() => return Err(BAD.into()),
            "tbl" if !self.seen.contains("tr") => return Err(BAD.into()),
            "tr" if grid.width != grid.columns => return Err(BAD.into()),
            "tc" if !self.seen.contains("p") => return Err(BAD.into()),
            "tc" => grid.width += grid.span,
            _ => {}
        }
        Ok(())
    }
}

pub(super) fn check(xml: &str, section: bool) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = vec![Frame::new(if section { "section" } else { "body" })];
    let mut grid = Grid::default();
    let mut brace = false;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(tag) => {
                let next = stack.last_mut().ok_or(BAD)?.push(&tag, &mut grid)?;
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
