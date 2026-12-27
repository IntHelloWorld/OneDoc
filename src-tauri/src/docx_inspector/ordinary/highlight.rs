//! A reset belongs to one Word run or paragraph end, never to a nearby
//! piece of text. Check ownership while the original namespaces are in scope.
use crate::models::RunHighlight;
use crate::ooxml::spec::W_NS;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;

const INVALID: &str = "无法保留无效、重复或位置不明的高亮设置 highlight";

fn reset(reader: &NsReader<&[u8]>, e: &BytesStart<'_>) -> Result<(), String> {
    let mut seen = false;
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        if a.key.local_name().as_ref().contains(&b':') || a.key.as_ref() == b"xmlns:val" {
            return Err(INVALID.into());
        }
        if a.key.as_ref().starts_with(b"xmlns:") || a.key.as_ref() == b"xmlns" {
            continue;
        }
        let (ns, name) = reader.resolve_attribute(a.key);
        if seen || ns != ResolveResult::Bound(Namespace(W_NS.as_bytes())) || name.as_ref() != b"val"
        {
            return Err(INVALID.into());
        }
        a.unescape_value()
            .map_err(|err| err.to_string())?
            .parse::<RunHighlight>()?;
        seen = true;
    }
    if !seen {
        return Err(INVALID.into());
    }
    Ok(())
}

#[derive(Default)]
struct Run {
    reset: bool,
    has_style: bool,
    text: bool,
    page_break: bool,
}

pub(super) fn inspect(xml: &str) -> Result<Option<RunHighlight>, String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut path = Vec::new();
    let mut mark = false;
    let mut run = Run::default();
    let mut break_highlight = None;
    loop {
        let event = reader.read_event().map_err(|err| err.to_string())?;
        if path.last() == Some(&"highlight") && !matches!(event, Event::End(_)) {
            return Err(INVALID.into());
        }
        match event {
            Event::Start(e) => {
                let (ns, name) = reader.resolve_element(e.name());
                // A second colon would make the namespace reader and the
                // paragraph reader disagree about the local name.
                if name.as_ref().contains(&b':') {
                    return Err(INVALID.into());
                }
                let word = ns == ResolveResult::Bound(Namespace(W_NS.as_bytes()));
                let tag = match name.as_ref() {
                    b"highlight" => {
                        if !word {
                            return Err(INVALID.into());
                        }
                        let host = match path.as_slice() {
                            ["document", "body", "p", host, "rPr"]
                            | ["document", "body", "tbl", "tr", "tc", "p", host, "rPr"] => *host,
                            _ => return Err(INVALID.into()),
                        };
                        match host {
                            "r" if !run.reset => run.reset = true,
                            "pPr" if !mark => mark = true,
                            _ => return Err(INVALID.into()),
                        }
                        reset(&reader, &e)?;
                        "highlight"
                    }
                    _ if !word => "",
                    b"document" => "document",
                    b"body" => "body",
                    b"tbl" => "tbl",
                    b"tr" => "tr",
                    b"tc" => "tc",
                    b"p" => {
                        mark = false;
                        "p"
                    }
                    b"pPr" => "pPr",
                    b"r" => {
                        run = Run::default();
                        "r"
                    }
                    b"rPr" => "rPr",
                    b"rStyle" if path.ends_with(&["r", "rPr"]) => {
                        run.has_style = true;
                        ""
                    }
                    b"t" if path.last() == Some(&"r") => "t",
                    b"tab" | b"br" | b"cr" if path.last() == Some(&"r") => {
                        if name.as_ref() == b"br"
                            && crate::common::xml::attr_val(&e, "type").as_deref() == Some("page")
                        {
                            run.page_break = true;
                        } else {
                            run.text = true;
                        }
                        ""
                    }
                    _ => "",
                };
                path.push(tag);
            }
            Event::Text(t) if path.last() == Some(&"t") && !t.is_empty() => run.text = true,
            Event::End(_) => {
                if path.pop() != Some("r") {
                    continue;
                }
                if run.page_break && run.has_style {
                    return Err("无法保留分页符的字符样式".into());
                }
                if run.reset {
                    // Text and marks are read by the ordinary typography resolver.
                    // A lone page break has no TextRun to carry its reset.
                    match (run.text, run.page_break) {
                        (true, false) => {}
                        (false, true) => break_highlight = Some(RunHighlight::None),
                        _ => return Err(INVALID.into()),
                    }
                }
            }
            Event::Eof => return Ok(break_highlight),
            _ => {}
        }
    }
}
