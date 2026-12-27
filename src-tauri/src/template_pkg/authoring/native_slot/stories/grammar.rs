//! Checked Word paragraphs only. Story text and cached results stay in
//! their original runs. A live PAGE instruction is never evaluated here.
use super::super::markup;
use super::{REL_NS, W_NS};
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

const BAD: &str = "原生页眉或页脚的结构、属性或域暂不能原样保留";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";

fn root(tag: &BytesStart<'_>) -> Result<(), String> {
    let mut bound = HashSet::new();
    let mut ignorable = None;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let name = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        if name == "mc:Ignorable" {
            ignorable = Some(value.into_owned());
            continue;
        }
        let ns = name.strip_prefix("xmlns:").ok_or(BAD)?;
        let valid = match ns {
            "w" => value == W_NS,
            "r" => value == REL_NS,
            "mc" => value == MC,
            "" | "xmlns" | "xml" => false,
            _ => {
                ns.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && !value.is_empty()
                    && ![W_NS, REL_NS, MC].contains(&value.as_ref())
            }
        };
        if !valid || attr.value.contains(&b'&') || !bound.insert(ns.to_owned()) {
            return Err(BAD.into());
        }
    }
    if !bound.contains("w")
        || ignorable.is_some_and(|ids| {
            !bound.contains("mc")
                || ids
                    .split_whitespace()
                    .any(|n| matches!(n, "w" | "r" | "mc") || !bound.contains(n))
        })
    {
        return Err(BAD.into());
    }
    Ok(())
}

fn page(instruction: &str) -> bool {
    matches!(
        instruction
            .split_ascii_whitespace()
            .collect::<Vec<_>>()
            .as_slice(),
        ["PAGE"] | ["PAGE", "\\*", "MERGEFORMAT"]
    )
}

fn child(parent: &str, name: &str) -> bool {
    match parent {
        "ftr" | "hdr" => name == "p",
        "p" => matches!(name, "pPr" | "r" | "fldSimple"),
        "fldSimple" => name == "r",
        "pPr" => matches!(name, "pStyle" | "spacing" | "jc" | "rPr"),
        "r" => matches!(name, "rPr" | "t" | "tab"),
        "rPr" => matches!(
            name,
            "rFonts" | "sz" | "szCs" | "b" | "i" | "bCs" | "iCs" | "strike" | "color"
        ),
        _ => false,
    }
}

fn attributes(tag: &BytesStart<'_>, name: &str) -> Result<(), String> {
    let required = match name {
        "pStyle" | "sz" | "szCs" | "color" | "jc" => Some("w:val"),
        "fldSimple" => Some("w:instr"),
        _ => None,
    };
    let mut found = false;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let valid = match (name, key) {
            ("fldSimple", "w:instr") => page(&value),
            ("pStyle", "w:val") => {
                !value.trim().is_empty() && value.len() <= 256 && !value.contains(char::is_control)
            }
            ("fldSimple" | "pStyle", _) => false,
            _ => markup::attribute(name, key, &value),
        };
        if !valid {
            return Err(BAD.into());
        }
        found |= required == Some(key);
    }
    if required.is_some() && !found {
        return Err(BAD.into());
    }
    Ok(())
}

struct Frame {
    name: String,
    seen: HashSet<String>,
}

impl Frame {
    fn accept(&mut self, name: &str) -> Result<(), String> {
        if !child(&self.name, name)
            || (matches!((self.name.as_str(), name), ("p", "pPr") | ("r", "rPr"))
                && !self.seen.is_empty())
            || (!self.seen.insert(name.to_owned())
                && !matches!(name, "p" | "r" | "t" | "tab" | "fldSimple"))
        {
            return Err(BAD.into());
        }
        Ok(())
    }
}

pub(super) fn check(xml: &str, expected: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = Vec::<Frame>::new();
    let mut started = false;
    let mut declared = false;
    let mut brace = false;
    let mut cache = false;
    loop {
        match reader.read_event().map_err(|_| BAD)? {
            Event::Start(tag) => {
                let qname = tag.name();
                let name = std::str::from_utf8(qname.as_ref())
                    .map_err(|_| BAD)?
                    .strip_prefix("w:")
                    .ok_or(BAD)?;
                if let Some(parent) = stack.last_mut() {
                    parent.accept(name)?;
                    attributes(&tag, name)?;
                } else {
                    if started || name != expected {
                        return Err(BAD.into());
                    }
                    root(&tag)?;
                    started = true;
                }
                match name {
                    "p" => brace = false,
                    "fldSimple" => cache = true,
                    "tab" if cache => return Err(BAD.into()),
                    _ => {}
                }
                stack.push(Frame {
                    name: name.to_string(),
                    seen: HashSet::new(),
                });
            }
            Event::End(_) => {
                let frame = stack.pop().ok_or(BAD)?;
                match frame.name.as_str() {
                    "fldSimple" => cache = false,
                    "ftr" | "hdr" if !frame.seen.contains("p") => return Err(BAD.into()),
                    _ => {}
                }
            }
            Event::Text(t) => {
                let text = t.unescape().map_err(|_| BAD)?;
                if stack.last().is_some_and(|f| f.name == "t") {
                    if markup::has_placeholder(&mut brace,&text)
                        || !text.chars().all(|c|matches!(c,'\t'|'\n'|'\r'|' '..='\u{fffd}'|'\u{10000}'..='\u{10ffff}'))
                        || (cache && !text.bytes().all(|b|b.is_ascii_digit())) {
                        return Err(BAD.into());
                    }
                } else if !text
                    .bytes()
                    .all(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                {
                    return Err(BAD.into());
                }
            }
            Event::Decl(_) if !declared && !started => declared = true,
            Event::Eof if stack.is_empty() && started => return Ok(()),
            _ => return Err(BAD.into()),
        }
    }
}
