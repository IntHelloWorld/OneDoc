//! Fixed paragraph numbering is an existing Word list, never a request to
//! generate a new one. Resolve direct references before the compiler appends
//! its own definitions. Native styles have a separate reachability check.
use super::{SanitizedDotxShell, W_NS};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[cfg(test)]
mod tests;

const INVALID: &str = "原生固定区的列表编号、层级或定义无效或重复";
const MISSING: &str = "原生固定区的列表缺少对应的编号实例、抽象编号或层级";
const UNSUPPORTED: &str = "原生固定区暂不支持该列表的编号格式、样式链接或重写";

pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<(), String> {
    let mut required = HashSet::new();
    collect(&shell.prefix_xml, &mut required)?;
    collect(&shell.suffix_xml, &mut required)?;
    check_references(&required, shell.numbering_xml.as_deref())
}

fn integer(value: &str, max: u16) -> Result<u16, String> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID.into());
    }
    let id = value.parse::<u16>().map_err(|_| INVALID)?;
    if id > max {
        return Err(INVALID.into());
    }
    Ok(id)
}

// The fragments have already passed the native grammar. The definitions
// below bind w: at the root and forbid any nested namespace declaration.
// Use literal names and values, consistent with the compiler's ID allocator.
fn attribute(tag: &BytesStart<'_>, key: &[u8]) -> Result<String, String> {
    let mut result = None;
    for item in tag.attributes() {
        let attr = item.map_err(|_| INVALID)?;
        if key == b"w:ilvl"
            && attr.key.as_ref() == b"w:tentative"
            && matches!(attr.value.as_ref(), b"0" | b"false" | b"off")
        {
            continue;
        }
        if attr.key.as_ref() != key || result.is_some() || attr.value.contains(&b'&') {
            return Err(INVALID.into());
        }
        result = Some(
            std::str::from_utf8(&attr.value)
                .map_err(|_| INVALID)?
                .to_owned(),
        );
    }
    result.ok_or_else(|| INVALID.into())
}

// The only permitted content inside a number declaration is its checked
// child elements. Expanded empty elements follow the same path as pairs.
fn next_child<'a>(reader: &mut Reader<&'a [u8]>) -> Result<Option<BytesStart<'a>>, String> {
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) => return Ok(Some(tag)),
            Event::End(_) => return Ok(None),
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Comment(_) => {}
            _ => return Err(INVALID.into()),
        }
    }
}

fn leaf(reader: &mut Reader<&[u8]>, name: &[u8]) -> Result<String, String> {
    let tag = next_child(reader)?.ok_or(INVALID)?;
    if tag.name().as_ref() != name || next_child(reader)?.is_some() {
        return Err(INVALID.into());
    }
    attribute(&tag, b"w:val")
}

enum Host {
    Paragraph,
    Properties,
    Other,
}

fn collect(xml: &str, required: &mut HashSet<(u16, u8)>) -> Result<(), String> {
    if !xml.contains("numPr") {
        return Ok(());
    }
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut path: Vec<Host> = Vec::new();
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) if tag.name().as_ref() == b"w:numPr" => {
                let Some(host @ Host::Properties) = path.last_mut() else {
                    return Err(INVALID.into());
                };
                *host = Host::Other;
                if tag.attributes().next().is_some() {
                    return Err(INVALID.into());
                }
                let level = leaf(&mut reader, b"w:ilvl")?;
                let id = integer(&leaf(&mut reader, b"w:numId")?, 32767)?;
                if next_child(&mut reader)?.is_some() {
                    return Err(INVALID.into());
                }
                // numId=0 cancels numbering. Some writers emit -1 for
                // its unused level, never a valid level on a live list.
                if id == 0 && level == "-1" {
                    continue;
                }
                let level = integer(&level, 8)? as u8;
                if id != 0 {
                    required.insert((id, level));
                }
            }
            Event::Start(tag) => {
                if matches!(tag.name().as_ref(), b"w:p" | b"w:pPr")
                    && tag
                        .try_get_attribute("xmlns:w")
                        .map_err(|_| INVALID)?
                        .is_some()
                {
                    return Err(INVALID.into());
                }
                let host = match tag.name().as_ref() {
                    b"w:p" => Host::Paragraph,
                    b"w:pPr" if matches!(path.last(), Some(Host::Paragraph)) => Host::Properties,
                    _ if matches!(tag.local_name().as_ref(), b"numPr" | b"ilvl" | b"numId") => {
                        return Err(INVALID.into())
                    }
                    _ => Host::Other,
                };
                path.push(host);
            }
            Event::End(_) => {
                path.pop().ok_or(INVALID)?;
            }
            Event::Text(_) => {}
            Event::Eof if path.is_empty() => return Ok(()),
            _ => return Err(INVALID.into()),
        }
    }
}

fn pattern(value: &str, index: u16) -> Result<u16, String> {
    if value.len() > 128 || value.contains(char::is_control) || value.contains("{{") {
        return Err(UNSUPPORTED.into());
    }
    let mut used = 0u16;
    for token in value.split('%').skip(1) {
        let Some(digit @ b'1'..=b'9') = token.bytes().next() else {
            return Err(INVALID.into());
        };
        let level = u16::from(digit - b'1');
        if level > index {
            return Err(INVALID.into());
        }
        used |= 1 << level;
    }
    if used & (1 << index) == 0 {
        return Err(INVALID.into());
    }
    Ok(used)
}

fn level(reader: &mut Reader<&[u8]>, index: u16) -> Result<u16, String> {
    let mut used = None;
    let mut decimal = false;
    let mut names = HashSet::new();
    while let Some(tag) = next_child(reader)? {
        let name = tag.name();
        if !names.insert(name.as_ref().to_vec()) || next_child(reader)?.is_some() {
            return Err(INVALID.into());
        }
        let value = attribute(&tag, b"w:val")?;
        match name.as_ref() {
            b"w:start" => {
                integer(&value, 32767)?;
            }
            b"w:numFmt" if value == "decimal" => decimal = true,
            b"w:suff" if matches!(value.as_str(), "tab" | "space" | "nothing") => {}
            b"w:lvlText" => used = Some(pattern(&value, index)?),
            b"w:lvlJc" if matches!(value.as_str(), "left" | "center" | "right") => {}
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    used.filter(|_| decimal).ok_or_else(|| INVALID.into())
}

fn model(reader: &mut Reader<&[u8]>) -> Result<u16, String> {
    let mut single = false;
    let mut defined = 0u16;
    let mut used = 0u16;
    let mut names = HashSet::new();
    while let Some(tag) = next_child(reader)? {
        let name = tag.name();
        if name.as_ref() == b"w:lvl" {
            let index = integer(&attribute(&tag, b"w:ilvl")?, 8)?;
            if defined & (1 << index) != 0 {
                return Err(INVALID.into());
            }
            defined |= 1 << index;
            used |= level(reader, index)?;
            continue;
        }
        if !names.insert(name.as_ref().to_vec()) || next_child(reader)?.is_some() {
            return Err(INVALID.into());
        }
        let value = attribute(&tag, b"w:val")?;
        match name.as_ref() {
            b"w:nsid" | b"w:tmpl"
                if value.len() == 8 && value.bytes().all(|b| b.is_ascii_hexdigit()) => {}
            b"w:multiLevelType" if value == "singleLevel" => single = true,
            b"w:multiLevelType" if value == "multilevel" => {}
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    if defined == 0 || (single && defined != 1) || used & !defined != 0 {
        return Err(INVALID.into());
    }
    Ok(defined)
}

fn root(reader: &mut Reader<&[u8]>) -> Result<(), String> {
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) if tag.name().as_ref() == b"w:numbering" => {
                let mut word = false;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| INVALID)?;
                    if attr.key.as_ref() == b"xmlns:w" {
                        word = attr.value.as_ref() == W_NS.as_bytes();
                    } else if attr.key.as_namespace_binding().is_none()
                        && attr.key.as_ref() != b"mc:Ignorable"
                    {
                        return Err(INVALID.into());
                    }
                }
                return word.then_some(()).ok_or_else(|| INVALID.into());
            }
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Decl(_) | Event::Comment(_) => {}
            _ => return Err(INVALID.into()),
        }
    }
}

// Even an unreferenced definition participates in the compiler's maximum
// ID scan. Keep the same allocation bounds as the live list grammar.
fn check_allocations(xml: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    root(&mut reader)?;
    let mut ids = HashSet::new();
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) | Event::Empty(tag) => {
                let (kind, key) = match crate::common::xml::local_name_bytes(tag.name().as_ref()) {
                    b"abstractNum" => ("abstract", "w:abstractNumId"),
                    b"num" => ("instance", "w:numId"),
                    _ => continue,
                };
                // The compiler allocates by local name. A second spelling
                // must never shadow the checked Word attribute.
                let mut number = None;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| INVALID)?;
                    if crate::common::xml::local_name_bytes(attr.key.as_ref())
                        != &key.as_bytes()[2..]
                    {
                        continue;
                    }
                    if attr.key.as_ref() != key.as_bytes() || number.is_some() {
                        return Err(INVALID.into());
                    }
                    number = Some(integer(
                        std::str::from_utf8(&attr.value).map_err(|_| INVALID)?,
                        32767,
                    )?);
                }
                let number = number.ok_or(INVALID)?;
                if !ids.insert((kind, number)) {
                    return Err(INVALID.into());
                }
            }
            Event::Eof => return Ok(()),
            _ => (),
        }
    }
}

fn check_references(required: &HashSet<(u16, u8)>, numbering: Option<&str>) -> Result<(), String> {
    if required.is_empty() {
        if let Some(xml) = numbering {
            check_allocations(xml)?;
        }
        return Ok(());
    }
    let mut reader = Reader::from_str(numbering.ok_or(MISSING)?);
    reader.config_mut().expand_empty_elements = true;
    root(&mut reader)?;
    let mut models = HashMap::new();
    let mut instances = HashMap::new();
    while let Some(tag) = next_child(&mut reader)? {
        match tag.name().as_ref() {
            b"w:abstractNum" if instances.is_empty() => {
                let id = integer(&attribute(&tag, b"w:abstractNumId")?, 32767)?;
                if models.insert(id, model(&mut reader)?).is_some() {
                    return Err(INVALID.into());
                }
            }
            b"w:num" => {
                let id = integer(&attribute(&tag, b"w:numId")?, 32767)?;
                let abstract_id = integer(&leaf(&mut reader, b"w:abstractNumId")?, 32767)?;
                if next_child(&mut reader)?.is_some() {
                    return Err(UNSUPPORTED.into());
                }
                let levels = *models.get(&abstract_id).ok_or(MISSING)?;
                if id == 0 || instances.insert(id, levels).is_some() {
                    return Err(INVALID.into());
                }
            }
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Comment(_) => {}
            Event::Eof => break,
            _ => return Err(INVALID.into()),
        }
    }
    for &(id, index) in required {
        if index > 8
            || instances
                .get(&id)
                .is_none_or(|levels| *levels & (1 << index) == 0)
        {
            return Err(MISSING.into());
        }
    }
    Ok(())
}
