//! Checked Word paragraphs only. Story text and cached results stay in
//! their original runs. A live PAGE instruction is never evaluated here.
use super::super::markup;
use super::{REL_NS, W_NS};
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

mod properties;
mod textbox;

const BAD: &str = "原生页眉或页脚的结构、属性或域暂不能原样保留";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const W14: &str = "http://schemas.microsoft.com/office/word/2010/wordml";

fn root(tag: &BytesStart<'_>) -> Result<HashSet<String>, String> {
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
            "w14" => value == W14,
            "v" => value == textbox::VML,
            "o" => value == crate::template_pkg::body_sanitize::VML_OFFICE_NS,
            "w10" => value == textbox::WORD,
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
                || ids.split_whitespace().any(|n| {
                    matches!(n, "w" | "r" | "mc" | "v" | "o" | "w10") || !bound.contains(n)
                })
        })
    {
        return Err(BAD.into());
    }
    Ok(bound)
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
    framed: bool,
    page_box: Option<textbox::PageBox>,
}

impl Fields {
    fn enter(&mut self, name: &str, kind: &str) -> Result<(), String> {
        use Field::*;
        if let Some(page_box) = &mut self.page_box {
            page_box.enter(name, kind, &self.current)?;
        }
        match (name, &self.current) {
            ("p", Idle) => self.framed = false,
            ("framePr", Idle) => self.framed = true,
            ("pict", Idle) => self.page_box = Some(textbox::PageBox::default()),
            ("pict", _) => return Err(BAD.into()),
            ("sdt", Idle) => self.gallery_pages = Some(0),
            ("fldSimple", Idle) => self.current = Simple,
            ("fldChar", Idle) if kind == "begin" => self.current = Instruction(String::new()),
            ("fldChar", Instruction(text)) if kind == "separate" && page(text) => {
                self.current = Result
            }
            ("fldChar", Result) if kind == "end" => self.finish(),
            // Framed footers can carry only the instruction, without a
            // separator or a cached result. Word computes PAGE on layout.
            ("fldChar", Instruction(text)) if self.framed && kind == "end" && page(text) => {
                self.finish()
            }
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
            "pict" => self.page_box.take().ok_or(BAD)?.close()?,
            "p" if !matches!(self.current, Field::Idle) => return Err(BAD.into()),
            "sdt" if self.gallery_pages.take() != Some(1) => return Err(BAD.into()),
            _ => {}
        }
        Ok(())
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        if let Some(page_box) = &mut self.page_box {
            page_box.text(text, &self.current)?;
        }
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
        "pPr" => matches!(
            name,
            "pStyle"
                | "spacing"
                | "jc"
                | "rPr"
                | "framePr"
                | "ind"
                | "tabs"
                | "pBdr"
                | "pPrChange"
                | "snapToGrid"
        ),
        "tabs" => name == "tab",
        "pBdr" => name == "bottom",
        "r" => matches!(
            name,
            "rPr" | "t" | "tab" | "ptab" | "fldChar" | "instrText" | "pict"
        ),
        "rPr" => matches!(
            name,
            "rStyle"
                | "rFonts"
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

fn attributes(
    tag: &BytesStart<'_>,
    name: &str,
    parent: &mut Frame,
    state: &mut Story,
) -> Result<(), String> {
    if textbox::children(name).is_some() || matches!(name, "v:fill" | "w10:wrap") {
        textbox::attributes(name, tag)?;
        return state.fields.enter(name, "");
    }
    if properties::accept(tag, name, parent)? {
        return state.fields.enter(name, "");
    }
    let required = match name {
        "pStyle" | "rStyle" | "sz" | "szCs" | "color" | "jc" | "id" | "docPartGallery" | "lang" => {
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
            ("p", "w14:paraId" | "w14:textId") => {
                state.bindings.contains("w14")
                    && value.len() == 8
                    && value.bytes().all(|b| b.is_ascii_hexdigit())
                    && u32::from_str_radix(&value, 16).is_ok_and(|n| {
                        (1..=0x7fff_ffff).contains(&n)
                            && (key != "w14:paraId" || state.paragraph_ids.insert(n))
                    })
            }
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
            ("lang", "w:val" | "w:eastAsia") => {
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
                parent.style = Some(value.to_string());
                !value.trim().is_empty() && value.len() <= 256 && !value.contains(char::is_control)
            }
            ("rStyle", "w:val") => {
                !value.is_empty()
                    && value.len() <= 128
                    && value
                        .chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
            }
            (
                "p" | "r" | "fldSimple" | "pStyle" | "rStyle" | "ptab" | "fldChar" | "lang" | "id"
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
    state.fields.enter(name, &kind)
}

#[derive(Default)]
struct Frame {
    name: String,
    seen: HashSet<String>,
    style: Option<String>,
    runs: usize,
}

impl Frame {
    fn accept(&mut self, name: &str) -> Result<(), String> {
        if let Some(sequence) = textbox::children(&self.name) {
            if sequence.get(self.seen.len()) != Some(&name) {
                return Err(BAD.into());
            }
            self.seen.insert(name.to_owned());
            return Ok(());
        }
        if name == "r" {
            self.runs += 1;
        }
        if !child(&self.name, name)
            || self.seen.contains("pPrChange")
            || self.seen.contains("pict")
            || (name == "pict" && !self.seen.is_empty())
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
            "tabs" => self.seen.contains("tab"),
            "pBdr" => self.seen.contains("bottom"),
            "sdt" => self.seen.contains("sdtContent"),
            "sdtPr" => self.seen.contains("id") && self.seen.contains("docPartObj"),
            "sdtContent" => self.seen.contains("p"),
            "docPartObj" => {
                self.seen.contains("docPartGallery") && self.seen.contains("docPartUnique")
            }
            _ => textbox::children(&self.name).is_none_or(|seq| seq.len() == self.seen.len()),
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

#[derive(Default)]
struct Story {
    bindings: HashSet<String>,
    paragraph_ids: HashSet<u32>,
    fields: Fields,
    boxed: bool,
    revised: bool,
}

impl Story {
    fn context(&mut self, name: &str, stack: &mut [Frame]) -> Result<(), String> {
        match name {
            "pict" => {
                if self.boxed
                    || stack.len() != 3
                    || stack[0].name != "ftr"
                    || stack[1].name != "p"
                    || stack[1].runs != 1
                    || stack[1].seen.contains("fldSimple")
                    || !["v", "o", "w10", "w14"]
                        .iter()
                        .all(|n| self.bindings.contains(*n))
                {
                    return Err(BAD.into());
                }
                self.boxed = true;
                // The carrier has only the picture run, never sibling
                // text or a field spanning the inner paragraph.
                stack[1].seen.insert("pict".into());
            }
            "pPrChange" => {
                if self.revised || stack.len() != 3 || stack[0].name != "hdr" {
                    return Err(BAD.into());
                }
                self.revised = true;
            }
            "framePr" if stack.len() != 3 || stack[0].name != "ftr" => return Err(BAD.into()),
            "snapToGrid" if self.fields.page_box.is_none() => return Err(BAD.into()),
            _ => {}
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
    let mut state = Story::default();
    loop {
        match reader.read_event().map_err(|_| BAD)? {
            Event::Start(tag) => {
                let qname = tag.name();
                let qualified = std::str::from_utf8(qname.as_ref()).map_err(|_| BAD)?;
                let name = match qualified {
                    "v:rect" | "v:fill" | "v:textbox" | "w10:wrap" => qualified,
                    _ => qualified
                        .strip_prefix("w:")
                        .filter(|n| !n.contains(':'))
                        .ok_or(BAD)?,
                };
                state.context(name, &mut stack)?;
                if let Some(parent) = stack.last_mut() {
                    parent.accept(name)?;
                    if name == "pPrChange" {
                        properties::revision(&tag, parent, &mut reader)?;
                        continue;
                    }
                    attributes(&tag, name, parent, &mut state)?;
                } else {
                    if started || name != expected {
                        return Err(BAD.into());
                    }
                    state.bindings = root(&tag)?;
                    started = true;
                }
                if name == "p" {
                    brace = false;
                }
                stack.push(Frame {
                    name: name.to_string(),
                    ..Frame::default()
                });
            }
            Event::End(_) => {
                let frame = stack.pop().ok_or(BAD)?;
                frame.close()?;
                state.fields.leave(&frame.name)?;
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
                    state.fields.text(&text)?;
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
