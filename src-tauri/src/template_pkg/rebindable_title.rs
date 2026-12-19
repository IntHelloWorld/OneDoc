//! Author-selected conversion of a single, structurally proven TITLE result.
//! Recognition never provides a value for a new document.
use super::fixed_zone_para::{InternalParaRecord, ParaSegment};
use super::package::W_NS;
use crate::common::xml::{
    attr_val, emit_raw_seq_item, local_name_bytes, parse_seq_container_with, XmlRunSeqItem,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashSet;

pub(super) const KIND: &str = "rebindable_title";

// A paragraph-local run inventory cannot see an outer field, permission
// range or bookmark that started in a previous paragraph.
pub(super) fn safe_paragraphs(xml: &str) -> Result<HashSet<usize>, String> {
    let mut safe = HashSet::new();
    if !xml.contains("fldChar") && !xml.contains("fldSimple") {
        return Ok(safe);
    }
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut body = false;
    let mut candidate = None;
    let mut fields = 0usize;
    let mut direct_run = false;
    let mut ranges = HashSet::new();
    loop {
        let start = reader.buffer_position() as usize;
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) => {
                let qualified = e.name();
                let local = local_name_bytes(qualified.as_ref());
                if depth == 0 {
                    body = qualified.as_ref() == b"w:body";
                }
                if depth == usize::from(body)
                    && qualified.as_ref() == b"w:p"
                    && fields == 0
                    && ranges.is_empty()
                {
                    candidate = Some(start);
                }
                for attr in e.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    if attr.key.as_ref() == b"xmlns:w" && attr.value.as_ref() != W_NS.as_bytes() {
                        return Ok(HashSet::new());
                    }
                }
                // A barrier such as a hyperlink can hide an outer field's
                // begin marker from the ordinary paragraph-local inventory.
                let child_depth = usize::from(body) + 1;
                if depth == child_depth {
                    direct_run = qualified.as_ref() == b"w:r";
                }
                match local {
                    b"fldSimple" if fields > 0 || depth != child_depth => candidate = None,
                    b"fldChar" => {
                        if depth != child_depth + 1
                            || !direct_run
                            || qualified.as_ref() != b"w:fldChar"
                        {
                            candidate = None;
                        }
                        match attr_val(&e, "w:fldCharType").as_deref() {
                            Some("begin") => {
                                if fields > 0 {
                                    candidate = None;
                                }
                                fields += 1;
                            }
                            Some("end") if fields > 0 => fields -= 1,
                            Some("separate") if fields > 0 => {}
                            _ => return Ok(HashSet::new()),
                        }
                    }
                    b"bookmarkStart" | b"bookmarkEnd" | b"permStart" | b"permEnd" => {
                        candidate = None;
                        let Some(id) = attr_val(&e, "w:id") else {
                            return Ok(HashSet::new());
                        };
                        let key = (local.starts_with(b"perm"), id);
                        let valid = if local.ends_with(b"Start") {
                            ranges.insert(key)
                        } else {
                            ranges.remove(&key)
                        };
                        if !valid {
                            return Ok(HashSet::new());
                        }
                    }
                    b"ins"
                    | b"del"
                    | b"moveFrom"
                    | b"moveTo"
                    | b"rPrChange"
                    | b"pPrChange"
                    | b"moveToRangeStart"
                    | b"moveToRangeEnd"
                    | b"moveFromRangeStart"
                    | b"moveFromRangeEnd"
                    | b"delInstrText"
                    | b"delText"
                    | b"AlternateContent"
                    | b"sdt"
                    | b"txbxContent" => candidate = None,
                    _ => {}
                }
                depth += 1;
            }
            Event::End(e) => {
                depth = depth.checked_sub(1).ok_or("段落嵌套无效")?;
                if depth == usize::from(body) && e.name().as_ref() == b"w:p" {
                    if let Some(index) = candidate
                        .take()
                        .filter(|_| fields == 0 && ranges.is_empty())
                    {
                        safe.insert(index);
                    }
                }
                if depth == 0 {
                    body = false;
                }
            }
            Event::Eof => return Ok(safe),
            _ => {}
        }
    }
}

struct Element<'a> {
    offset: usize,
    tag: BytesStart<'a>,
    raw: &'a str,
    open: &'a str,
    inner: &'a str,
}

impl Element<'_> {
    fn is(&self, name: &[u8]) -> bool {
        self.tag.name().as_ref() == name
    }
    fn only(&self, keys: &[&[u8]]) -> bool {
        self.tag
            .attributes()
            .all(|a| a.is_ok_and(|a| keys.contains(&a.key.as_ref()) && a.unescape_value().is_ok()))
    }
    fn text(&self) -> Option<String> {
        if !self.only(&[b"xml:space"]) || self.inner.contains('<') {
            return None;
        }
        quick_xml::escape::unescape(self.inner)
            .ok()
            .map(|s| s.into_owned())
    }
    fn unlocked(&self) -> bool {
        matches!(
            attr_val(&self.tag, "w:fldLock").as_deref(),
            None | Some("0" | "false" | "off")
        )
    }
}

// Keep exact slices of the original markup. An unsupported child, including
// a text-bearing sibling or revision in the formatting, invalidates the proof.
fn children(xml: &str) -> Option<Vec<Element<'_>>> {
    let mut reader = Reader::from_str(xml);
    let mut result = Vec::new();
    loop {
        let begin = reader.buffer_position() as usize;
        let event = reader.read_event().ok()?;
        let open_end = reader.buffer_position() as usize;
        let (tag, inner) = match event {
            Event::Start(e) => {
                let range = reader.read_to_end(e.name()).ok()?;
                (e, &xml[range.start as usize..range.end as usize])
            }
            Event::Empty(e) => (e, ""),
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => continue,
            Event::Eof => return Some(result),
            _ => return None,
        };
        result.push(Element {
            offset: begin,
            tag,
            raw: &xml[begin..reader.buffer_position() as usize],
            open: &xml[begin..open_end],
            inner,
        });
    }
}

fn safe_style(el: &Element<'_>) -> bool {
    el.is(b"w:rPr")
        && el.only(&[])
        && children(el.inner).is_some_and(|props| {
            props.iter().all(|p| {
                p.inner.is_empty()
                    && matches!(
                        p.tag.name().as_ref(),
                        b"w:rStyle"
                            | b"w:rFonts"
                            | b"w:b"
                            | b"w:bCs"
                            | b"w:i"
                            | b"w:iCs"
                            | b"w:caps"
                            | b"w:smallCaps"
                            | b"w:strike"
                            | b"w:dstrike"
                            | b"w:outline"
                            | b"w:shadow"
                            | b"w:emboss"
                            | b"w:imprint"
                            | b"w:noProof"
                            | b"w:snapToGrid"
                            | b"w:color"
                            | b"w:spacing"
                            | b"w:w"
                            | b"w:kern"
                            | b"w:position"
                            | b"w:sz"
                            | b"w:szCs"
                            | b"w:highlight"
                            | b"w:u"
                            | b"w:bdr"
                            | b"w:shd"
                            | b"w:vertAlign"
                            | b"w:rtl"
                            | b"w:cs"
                            | b"w:lang"
                            | b"w:eastAsianLayout"
                    )
            })
        })
}

struct Run<'a> {
    prefix: String,
    content: Element<'a>,
}

fn run<'a>(el: &Element<'a>) -> Option<Run<'a>> {
    if !el.is(b"w:r") || !el.only(&[b"w:rsidR", b"w:rsidRPr"]) {
        return None;
    }
    let mut parts = children(el.inner)?;
    let content = parts.pop()?;
    let style = match parts.as_slice() {
        [] => "",
        [pr] if safe_style(pr) => pr.raw,
        _ => return None,
    };
    Some(Run {
        prefix: format!("{}{style}", el.open),
        content,
    })
}

fn marker(run: &Run<'_>, kind: &str) -> bool {
    let x = &run.content;
    x.is(b"w:fldChar")
        && x.inner.is_empty()
        && x.only(&[b"w:fldCharType", b"w:fldLock", b"w:dirty"])
        && x.unlocked()
        && attr_val(&x.tag, "w:fldCharType").as_deref() == Some(kind)
}

fn title_instruction(code: &str) -> bool {
    let mut parts = code.trim().splitn(2, char::is_whitespace);
    if !parts
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("TITLE"))
    {
        return false;
    }
    let rest = parts.next().unwrap_or("").trim();
    let (argument, flags) = rest.split_once('\\').unwrap_or((rest, ""));
    if rest.contains('\\') {
        let mut tokens = flags.split_ascii_whitespace();
        if tokens.next() != Some("*")
            || !tokens.next().is_some_and(|s| {
                s.eq_ignore_ascii_case("MERGEFORMAT") || s.eq_ignore_ascii_case("CHARFORMAT")
            })
            || tokens.next().is_some()
        {
            return false;
        }
    }
    let value = argument.trim();
    let text = if let Some(quoted) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        quoted
    } else if value.chars().any(char::is_whitespace) {
        return false;
    } else {
        value
    };
    !text
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '{' | '}' | '｛' | '｝'))
}

fn result_prefix(raw: &str, expected: &str) -> Option<String> {
    if expected.trim().is_empty()
        || expected
            .chars()
            .any(|c| c.is_control() || matches!(c, '{' | '}' | '｛' | '｝'))
    {
        return None;
    }
    let elements = children(raw)?;
    let (instruction, result) = match elements.as_slice() {
        [simple]
            if simple.is(b"w:fldSimple")
                && simple.only(&[b"w:instr", b"w:fldLock", b"w:dirty"])
                && simple.unlocked() =>
        {
            let inside = children(simple.inner)?;
            let [cached] = inside.as_slice() else {
                return None;
            };
            let code = simple
                .tag
                .try_get_attribute("w:instr")
                .ok()??
                .unescape_value()
                .ok()?
                .into_owned();
            (code, run(cached)?)
        }
        [begin, code @ .., separator, cached, end] if !code.is_empty() => {
            if !marker(&run(begin)?, "begin")
                || !marker(&run(separator)?, "separate")
                || !marker(&run(end)?, "end")
            {
                return None;
            }
            let mut instruction = String::new();
            for item in code {
                let chunk = run(item)?.content;
                if !chunk.is(b"w:instrText") {
                    return None;
                }
                instruction.push_str(&chunk.text()?);
            }
            (instruction, run(cached)?)
        }
        _ => return None,
    };
    (title_instruction(&instruction)
        && result.content.is(b"w:t")
        && result.content.text()? == expected)
        .then_some(result.prefix)
}

// Removing a comment can leave a run containing only rPr. The normal
// text parser drops that run. Preserve it as a zero-width marker, including
// when the field and another text slice are edited in one transaction.
pub(super) fn parse_candidate(
    inner: &str,
    nested: &mut impl FnMut(&str) -> Result<String, String>,
) -> Result<Vec<XmlRunSeqItem>, String> {
    let mut pos = 0usize;
    let mut items = Vec::new();
    if let Some(nodes) = children(inner) {
        for node in nodes {
            if node.is(b"w:r")
                && !node.open.ends_with("/>")
                && children(node.inner)
                    .is_some_and(|c| matches!(c.as_slice(), [] | [_]) && c.iter().all(safe_style))
            {
                items.extend(parse_seq_container_with(&inner[pos..node.offset], nested)?);
                items.push(XmlRunSeqItem::Marker(node.raw.to_string()));
                pos = node.offset + node.raw.len();
            }
        }
    }
    items.extend(parse_seq_container_with(&inner[pos..], nested)?);
    Ok(items)
}

pub(super) fn classify(rec: &mut InternalParaRecord, inner: &str) {
    if !rec
        .locked_spans
        .iter()
        .any(|s| matches!(s.kind.as_str(), "complex_field" | "fld_simple"))
    {
        return;
    }
    // The normal paragraph parser splits mixed runs into synthetic atoms.
    // Conversion is only available when the direct children round-trip.
    let mut joined = String::new();
    for seg in &rec.segments {
        match seg {
            ParaSegment::LeadingRaw(raw) | ParaSegment::LockedRaw(raw) => joined.push_str(raw),
            ParaSegment::EditableSlice { items, .. } => {
                for item in items {
                    emit_raw_seq_item(item, &mut joined);
                }
            }
            ParaSegment::RebindableTitle { .. } => return,
        }
    }
    if inner != joined {
        return;
    }
    let mut locks = rec.locked_spans.iter_mut();
    for seg in &mut rec.segments {
        let ParaSegment::LockedRaw(raw) = seg else {
            continue;
        };
        let span = locks
            .next()
            .expect("each locked segment has a displayed span");
        if !matches!(span.kind.as_str(), "complex_field" | "fld_simple") {
            continue;
        }
        if let Some(run_prefix) = result_prefix(raw, &span.text) {
            span.kind = KIND.into();
            span.label = "TITLE".into();
            *seg = ParaSegment::RebindableTitle {
                char_start: span.char_start,
                char_end: span.char_end,
                raw: std::mem::take(raw),
                run_prefix,
            };
        }
    }
}
