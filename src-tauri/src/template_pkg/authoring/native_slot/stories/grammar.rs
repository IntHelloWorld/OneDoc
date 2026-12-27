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
    instruction.len() <= 256
        && matches!(
            instruction
                .split_ascii_whitespace()
                .collect::<Vec<_>>()
                .as_slice(),
            ["PAGE"] | ["PAGE", "\\*", "MERGEFORMAT"]
        )
}

// A Word page-number gallery can wrap a complex PAGE, split across runs.
// The instruction and result cannot escape their paragraph or nest fields.
#[derive(Default)]
enum Field {
    #[default]
    Idle,
    Simple,
    Instruction(String),
    Result,
}

#[derive(Default)]
struct Fields {
    current: Field,
    gallery_pages: Option<usize>,
}

impl Fields {
    fn enter(&mut self, name: &str, kind: &str) -> Result<(), String> {
        use Field::*;
        match (name, &self.current) {
            ("sdt", Idle) => self.gallery_pages = Some(0),
            ("fldSimple", Idle) => self.current = Simple,
            ("fldChar", Idle) if kind == "begin" => self.current = Instruction(String::new()),
            ("fldChar", Instruction(text)) if kind == "separate" && page(text) => {
                self.current = Result
            }
            ("fldChar", Result) if kind == "end" => self.finish(),
            ("instrText", Instruction(_)) => {}
            ("fldChar" | "fldSimple" | "instrText", _) | ("t", Instruction(_)) => {
                return Err(BAD.into())
            }
            ("tab" | "ptab", _) if !matches!(self.current, Idle) => return Err(BAD.into()),
            _ => {}
        }
        Ok(())
    }

    fn finish(&mut self) {
        self.current = Field::Idle;
        if let Some(n) = &mut self.gallery_pages {
            *n += 1;
        }
    }

    fn leave(&mut self, name: &str) -> Result<(), String> {
        match name {
            "fldSimple" => self.finish(),
            "p" if !matches!(self.current, Field::Idle) => return Err(BAD.into()),
            "sdt" if self.gallery_pages.take() != Some(1) => return Err(BAD.into()),
            _ => {}
        }
        Ok(())
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        match &mut self.current {
            Field::Instruction(code) if code.len() + text.len() <= 256 => code.push_str(text),
            Field::Idle => {}
            Field::Simple | Field::Result if text.bytes().all(|b| b.is_ascii_digit()) => {}
            _ => return Err(BAD.into()),
        }
        Ok(())
    }
}

fn child(parent: &str, name: &str) -> bool {
    match parent {
        "ftr" => matches!(name, "p" | "sdt"),
        "hdr" | "sdtContent" => name == "p",
        "sdt" => matches!(name, "sdtPr" | "sdtEndPr" | "sdtContent"),
        "sdtPr" => matches!(name, "id" | "docPartObj"),
        "sdtEndPr" => name == "rPr",
        "docPartObj" => matches!(name, "docPartGallery" | "docPartUnique"),
        "p" => matches!(name, "pPr" | "r" | "fldSimple"),
        "fldSimple" => name == "r",
        "pPr" => matches!(name, "pStyle" | "spacing" | "jc" | "rPr"),
        "r" => matches!(name, "rPr" | "t" | "tab" | "ptab" | "fldChar" | "instrText"),
        "rPr" => matches!(
            name,
            "rFonts"
                | "sz"
                | "szCs"
                | "b"
                | "i"
                | "bCs"
                | "iCs"
                | "strike"
                | "color"
                | "noProof"
                | "lang"
        ),
        _ => false,
    }
}

fn attributes(tag: &BytesStart<'_>, name: &str, fields: &mut Fields) -> Result<(), String> {
    let required = match name {
        "pStyle" | "sz" | "szCs" | "color" | "jc" | "id" | "docPartGallery" | "lang" => {
            Some("w:val")
        }
        "fldSimple" => Some("w:instr"),
        "fldChar" => Some("w:fldCharType"),
        _ => None,
    };
    let mut found = false;
    let mut count = 0;
    let mut kind = String::new();
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        count += 1;
        let valid = match (name, key) {
            ("p" | "r", "w:rsidR" | "w:rsidRPr") | ("p", "w:rsidRDefault" | "w:rsidP") => {
                value.len() == 8 && value.bytes().all(|b| b.is_ascii_hexdigit())
            }
            ("id", "w:val") => value.parse::<i32>().is_ok(),
            ("docPartGallery", "w:val") => value == "Page Numbers (Bottom of Page)",
            ("fldChar", "w:fldCharType") => {
                kind = value.into_owned();
                true
            }
            ("instrText", _) => markup::attribute("t", key, &value),
            ("rFonts", "w:hint") => matches!(value.as_ref(), "default" | "eastAsia" | "cs"),
            ("lang", "w:val") => {
                !value.is_empty()
                    && value.len() <= 64
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }
            ("ptab", "w:relativeTo") => matches!(value.as_ref(), "margin" | "indent"),
            ("ptab", "w:alignment") => matches!(value.as_ref(), "left" | "center" | "right"),
            ("ptab", "w:leader") => value == "none",
            ("fldSimple", "w:instr") => page(&value),
            ("pStyle", "w:val") => {
                !value.trim().is_empty() && value.len() <= 256 && !value.contains(char::is_control)
            }
            (
                "p" | "r" | "fldSimple" | "pStyle" | "ptab" | "fldChar" | "lang" | "id"
                | "docPartGallery",
                _,
            ) => false,
            _ => markup::attribute(name, key, &value),
        };
        if !valid {
            return Err(BAD.into());
        }
        found |= required == Some(key);
    }
    if (required.is_some() && !found) || (name == "ptab" && count != 3) {
        return Err(BAD.into());
    }
    fields.enter(name, &kind)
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
            || (self.name == "sdt"
                && (self.seen.contains("sdtContent")
                    || (name != "sdtPr" && !self.seen.contains("sdtPr"))))
            || (!self.seen.insert(name.to_owned())
                && (!matches!(
                    name,
                    "p" | "r" | "t" | "tab" | "fldSimple" | "ptab" | "instrText" | "fldChar"
                ) || self.name == "sdtContent"))
        {
            return Err(BAD.into());
        }
        Ok(())
    }

    fn close(&self) -> Result<(), String> {
        let valid = match self.name.as_str() {
            "ftr" | "hdr" => !self.seen.is_empty(),
            "sdt" => self.seen.contains("sdtContent"),
            "sdtPr" => self.seen.contains("id") && self.seen.contains("docPartObj"),
            "sdtContent" => self.seen.contains("p"),
            "docPartObj" => {
                self.seen.contains("docPartGallery") && self.seen.contains("docPartUnique")
            }
            _ => true,
        };
        if !valid {
            return Err(BAD.into());
        }
        Ok(())
    }
}

fn valid_character(c: char) -> bool {
    matches!(c,'\t'|'\n'|'\r'|' '..='\u{fffd}'|'\u{10000}'..='\u{10ffff}')
}

pub(super) fn check(xml: &str, expected: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack = Vec::<Frame>::new();
    let mut started = false;
    let mut declared = false;
    let mut brace = false;
    let mut fields = Fields::default();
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
                    attributes(&tag, name, &mut fields)?;
                } else {
                    if started || name != expected {
                        return Err(BAD.into());
                    }
                    root(&tag)?;
                    started = true;
                }
                if name == "p" {
                    brace = false;
                }
                stack.push(Frame {
                    name: name.to_string(),
                    seen: HashSet::new(),
                });
            }
            Event::End(_) => {
                let frame = stack.pop().ok_or(BAD)?;
                frame.close()?;
                fields.leave(&frame.name)?;
            }
            Event::Text(t) => {
                let text = t.unescape().map_err(|_| BAD)?;
                if stack
                    .last()
                    .is_some_and(|f| matches!(f.name.as_str(), "t" | "instrText"))
                {
                    if markup::has_placeholder(&mut brace, &text)
                        || !text.chars().all(valid_character)
                    {
                        return Err(BAD.into());
                    }
                    fields.text(&text)?;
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
