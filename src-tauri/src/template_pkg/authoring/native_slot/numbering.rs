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

// The retained numbering may specify a single numeric tab and its
// matching hanging indent. No other paragraph settings, style references
// or run formatting can enter through these declarations.
fn container(reader: &mut Reader<&[u8]>, name: &[u8]) -> Result<(), String> {
    let tag = next_child(reader)?.ok_or(INVALID)?;
    if tag.name().as_ref() != name || tag.attributes().next().is_some() {
        return Err(UNSUPPORTED.into());
    }
    Ok(())
}

fn pair(
    reader: &mut Reader<&[u8]>,
    name: &[u8],
    first: &[u8],
    second: &[u8],
) -> Result<(String, String), String> {
    let tag = next_child(reader)?.ok_or(INVALID)?;
    if tag.name().as_ref() != name || next_child(reader)?.is_some() {
        return Err(INVALID.into());
    }
    let (mut a, mut b) = (None, None);
    for item in tag.attributes() {
        let attr = item.map_err(|_| INVALID)?;
        let value = std::str::from_utf8(&attr.value)
            .map_err(|_| INVALID)?
            .to_owned();
        match attr.key.as_ref() {
            key if key == first => a = Some(value),
            key if key == second => b = Some(value),
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    Ok((a.ok_or(INVALID)?, b.ok_or(INVALID)?))
}

fn level_properties(reader: &mut Reader<&[u8]>, tag: &BytesStart<'_>) -> Result<(), String> {
    if tag.attributes().next().is_some() {
        return Err(INVALID.into());
    }
    if tag.name().as_ref() == b"w:pPr" {
        container(reader, b"w:tabs")?;
        let (kind, pos) = pair(reader, b"w:tab", b"w:val", b"w:pos")?;
        if kind != "num" || next_child(reader)?.is_some() {
            return Err(INVALID.into());
        }
        let (left, hanging) = pair(reader, b"w:ind", b"w:left", b"w:hanging")?;
        let left = integer(&left, 31680)?;
        if integer(&pos, 31680)? != left || integer(&hanging, left)? == 0 {
            return Err(INVALID.into());
        }
    } else {
        let fonts = next_child(reader)?.ok_or(INVALID)?;
        if fonts.name().as_ref() != b"w:rFonts"
            || attribute(&fonts, b"w:hint")? != "default"
            || next_child(reader)?.is_some()
        {
            return Err(UNSUPPORTED.into());
        }
    }
    if next_child(reader)?.is_some() {
        return Err(UNSUPPORTED.into());
    }
    Ok(())
}

fn level(reader: &mut Reader<&[u8]>, index: u16) -> Result<u16, String> {
    let mut used = None;
    let mut format = None;
    let mut previous = 0;
    while let Some(tag) = next_child(reader)? {
        let name = tag.name();
        let rank = match name.as_ref() {
            b"w:start" => 1,
            b"w:numFmt" => 2,
            b"w:suff" => 3,
            b"w:lvlText" => 4,
            b"w:lvlJc" => 5,
            b"w:pPr" => 6,
            b"w:rPr" => 7,
            _ => return Err(UNSUPPORTED.into()),
        };
        if rank <= previous {
            return Err(INVALID.into());
        }
        previous = rank;
        if matches!(name.as_ref(), b"w:pPr" | b"w:rPr") {
            level_properties(reader, &tag)?;
            continue;
        }
        if next_child(reader)?.is_some() {
            return Err(INVALID.into());
        }
        let value = attribute(&tag, b"w:val")?;
        match name.as_ref() {
            b"w:start" => {
                integer(&value, 32767)?;
            }
            b"w:numFmt"
                if matches!(
                    value.as_str(),
                    "decimal"
                        | "chineseCounting"
                        | "japaneseCounting"
                        | "lowerLetter"
                        | "lowerRoman"
                ) =>
            {
                format = Some(value)
            }
            b"w:suff" if matches!(value.as_str(), "tab" | "space" | "nothing") => {}
            b"w:lvlText" => {
                let format = format.as_deref().ok_or(INVALID)?;
                if format != "decimal" {
                    // Additional formats support one counter decorated with
                    // list punctuation. Do not admit arbitrary label text.
                    let counter = format!("%{}", index + 1);
                    if !matches!(
                        value.split_once(&counter),
                        Some(
                            ("", "" | "." | ")" | "\u{3001}")
                                | ("(", ")")
                                | ("\u{ff08}", "\u{ff09}")
                        )
                    ) {
                        return Err(UNSUPPORTED.into());
                    }
                }
                used = Some(pattern(&value, index)?);
            }
            b"w:lvlJc" if matches!(value.as_str(), "left" | "center" | "right") => {}
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    used.ok_or_else(|| INVALID.into())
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

const W15: &str = "http://schemas.microsoft.com/office/word/2012/wordml";
const W16CID: &str = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";

#[derive(Default)]
struct Extensions {
    restart: bool,
    durable: bool,
    ids: HashSet<u32>,
}

impl Extensions {
    fn id(&mut self, tag: &BytesStart<'_>, key: &[u8]) -> Result<u16, String> {
        let mut id = None;
        for item in tag.attributes() {
            let attr = item.map_err(|_| INVALID)?;
            let value = std::str::from_utf8(&attr.value).map_err(|_| INVALID)?;
            match attr.key.as_ref() {
                k if k == key => id = Some(integer(value, 32767)?),
                b"w15:restartNumberingAfterBreak"
                    if self.restart && key == b"w:abstractNumId" && value == "0" => {}
                b"w16cid:durableId" if self.durable && key == b"w:numId" => {
                    let number = value.parse::<u32>().map_err(|_| INVALID)?;
                    if !(1..=i32::MAX as u32).contains(&number)
                        || number.to_string() != value
                        || !self.ids.insert(number)
                    {
                        return Err(INVALID.into());
                    }
                }
                _ => return Err(UNSUPPORTED.into()),
            }
        }
        id.ok_or_else(|| INVALID.into())
    }
}

fn root(reader: &mut Reader<&[u8]>) -> Result<Extensions, String> {
    loop {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::Start(tag) if tag.name().as_ref() == b"w:numbering" => {
                let (mut word, mut mc, mut restart, mut durable) = (false, false, false, false);
                let mut ignorable = String::new();
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| INVALID)?;
                    match attr.key.as_ref() {
                        b"xmlns:w" => word = attr.value.as_ref() == W_NS.as_bytes(),
                        b"xmlns:mc" => mc = attr.value.as_ref() == MC.as_bytes(),
                        b"xmlns:w15" => restart = attr.value.as_ref() == W15.as_bytes(),
                        b"xmlns:w16cid" => durable = attr.value.as_ref() == W16CID.as_bytes(),
                        b"mc:Ignorable" => {
                            ignorable = std::str::from_utf8(&attr.value)
                                .map_err(|_| INVALID)?
                                .to_owned()
                        }
                        _ if attr.key.as_namespace_binding().is_some() => {}
                        _ => return Err(INVALID.into()),
                    }
                }
                if !word || (!ignorable.is_empty() && !mc) {
                    return Err(INVALID.into());
                }
                let listed = |name| ignorable.split_ascii_whitespace().any(|v| v == name);
                return Ok(Extensions {
                    restart: restart && listed("w15"),
                    durable: durable && listed("w16cid"),
                    ids: HashSet::new(),
                });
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
    let mut extensions = root(&mut reader)?;
    let mut models = HashMap::new();
    let mut instances = HashMap::new();
    while let Some(tag) = next_child(&mut reader)? {
        match tag.name().as_ref() {
            b"w:abstractNum" if instances.is_empty() => {
                let id = extensions.id(&tag, b"w:abstractNumId")?;
                if models.insert(id, model(&mut reader)?).is_some() {
                    return Err(INVALID.into());
                }
            }
            b"w:num" => {
                let id = extensions.id(&tag, b"w:numId")?;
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
