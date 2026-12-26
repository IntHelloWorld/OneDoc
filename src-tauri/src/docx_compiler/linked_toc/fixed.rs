use super::{Row, Target};
use crate::docx_compiler::ooxml_patch::split_direct_children;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub(super) struct Style {
    parent: Option<String>,
    outline: Option<u8>,
    hidden: bool,
    pub(super) num_id: Option<u32>,
    pub(super) ilvl: Option<usize>,
}

#[derive(Default)]
pub(super) struct Outline {
    styles: HashMap<String, Style>,
    default_paragraph: Option<String>,
    default_character: Option<String>,
    hidden_default: bool,
}

// Fragments do not carry all namespace bindings of the parent story.
// A noncanonical visibility or inheritance marker cannot prove that a
// retained heading is visible. Exclude that candidate instead of promoting
// its text into the public contents field.
fn unknown_visibility(tag: &BytesStart<'_>) -> Result<bool, String> {
    if !matches!(
        tag.local_name().as_ref(),
        b"vanish"
            | b"webHidden"
            | b"specVanish"
            | b"rStyle"
            | b"pStyle"
            | b"basedOn"
            | b"pPr"
            | b"style"
            | b"docDefaults"
    ) {
        return Ok(false);
    }
    if !tag.name().as_ref().starts_with(b"w:") {
        return Ok(true);
    }
    for attr in tag.attributes() {
        let attr = attr.map_err(|e| e.to_string())?;
        if matches!(
            attr.key.local_name().as_ref(),
            b"val" | b"default" | b"type" | b"styleId"
        ) && !attr.key.as_ref().starts_with(b"w:")
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn enabled(tag: &BytesStart<'_>) -> Result<bool, String> {
    Ok(!matches!(
        attribute(tag, "w:val")?.as_deref(),
        Some("0" | "false" | "off")
    ))
}

pub(super) fn attribute(tag: &BytesStart<'_>, key: &'static str) -> Result<Option<String>, String> {
    tag.try_get_attribute(key)
        .map_err(|e| e.to_string())?
        .map(|a| {
            a.unescape_value()
                .map(|v| v.into_owned())
                .map_err(|e| e.to_string())
        })
        .transpose()
}

fn outline_level(tag: &BytesStart<'_>) -> Result<u8, String> {
    attribute(tag, "w:val")?
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|&n| n <= 9)
        .ok_or_else(|| "无效的大纲级别".into())
}

impl Outline {
    pub(super) fn parse(styles: &str) -> Result<Self, String> {
        let mut result = Self::default();
        let mut reader = Reader::from_str(styles);
        let mut depth = 0;
        let mut in_props = false;
        let mut in_numbering = false;
        let mut in_defaults = false;
        let mut current: Option<(String, Style)> = None;
        loop {
            let event = reader.read_event().map_err(|e| e.to_string())?;
            match event {
                Event::Start(ref tag) | Event::Empty(ref tag) => {
                    let open = matches!(event, Event::Start(_));
                    if unknown_visibility(tag)? {
                        if let Some((_, style)) = current.as_mut() {
                            style.hidden = true;
                        } else if in_defaults || depth == 1 {
                            result.hidden_default = true;
                        }
                    }
                    match (depth, tag.name().as_ref()) {
                        (1, b"w:docDefaults") => in_defaults = open,
                        (1, b"w:style") if open => {
                            let kind = attribute(tag, "w:type")?;
                            if matches!(kind.as_deref(), Some("paragraph" | "character")) {
                                if let Some(id) = attribute(tag, "w:styleId")? {
                                    if matches!(
                                        attribute(tag, "w:default")?.as_deref(),
                                        Some("1" | "true" | "on")
                                    ) {
                                        let slot = if kind.as_deref() == Some("paragraph") {
                                            &mut result.default_paragraph
                                        } else {
                                            &mut result.default_character
                                        };
                                        if slot.replace(id.clone()).is_some() {
                                            result.hidden_default = true;
                                        }
                                    }
                                    current = Some((id, Style::default()));
                                }
                            }
                        }
                        (_, b"w:vanish" | b"w:webHidden" | b"w:specVanish") if enabled(tag)? => {
                            if in_defaults {
                                result.hidden_default = true
                            }
                            if let Some((_, style)) = current.as_mut() {
                                style.hidden = true;
                            }
                        }
                        (3, b"w:numPr") if in_props => in_numbering = open,
                        (4, b"w:numId") if in_numbering => {
                            if let Some((_, style)) = current.as_mut() {
                                let id = attribute(tag, "w:val")?
                                    .and_then(|v| v.parse().ok())
                                    .ok_or("标题样式的编号 ID 无效")?;
                                if style.num_id.replace(id).is_some() {
                                    return Err("标题样式的编号 ID 重复".into());
                                }
                            }
                        }
                        (4, b"w:ilvl") if in_numbering => {
                            if let Some((_, style)) = current.as_mut() {
                                let index = attribute(tag, "w:val")?
                                    .and_then(|v| v.parse().ok())
                                    .filter(|&n| n < 9)
                                    .ok_or("标题样式的编号级别无效")?;
                                if style.ilvl.replace(index).is_some() {
                                    return Err("标题样式的编号级别重复".into());
                                }
                            }
                        }
                        (2, b"w:pPr") => in_props = open,
                        (2, b"w:basedOn") => {
                            if let Some((_, style)) = current.as_mut() {
                                let Some(base) = attribute(tag, "w:val")? else {
                                    return Err("样式继承缺少目标".into());
                                };
                                if style.parent.replace(base).is_some() {
                                    return Err("样式继承出现冲突".into());
                                }
                            }
                        }
                        (3, b"w:outlineLvl") if in_props => {
                            if let Some((_, style)) = current.as_mut() {
                                style.outline = Some(outline_level(tag)?);
                            }
                        }
                        _ => {}
                    }
                    depth += usize::from(open);
                }
                Event::End(_) => {
                    depth -= 1;
                    if depth == 3 {
                        in_numbering = false;
                    }
                    if depth == 2 {
                        in_props = false;
                    }
                    if depth == 1 {
                        in_defaults = false;
                        if let Some((id, style)) = current.take() {
                            if result.styles.insert(id, style).is_some() {
                                return Err("固定区大纲样式 ID 重复".into());
                            }
                        }
                    }
                }
                Event::Eof => return Ok(result),
                _ => {}
            }
        }
    }

    // A direct outline level must not short-circuit the visibility check.
    // A missing base or cyclic inheritance cannot prove that text is visible.
    pub(super) fn resolve(&self, id: &str) -> Option<Style> {
        let mut current = id;
        let mut resolved = Style::default();
        for _ in 0..64 {
            let style = self.styles.get(current)?;
            resolved.hidden |= style.hidden;
            resolved.outline = resolved.outline.or(style.outline);
            resolved.num_id = resolved.num_id.or(style.num_id);
            resolved.ilvl = resolved.ilvl.or(style.ilvl);
            let Some(base) = style.parent.as_deref() else {
                return Some(resolved);
            };
            current = base;
        }
        None
    }

    pub(super) fn visible(&self, id: Option<&str>) -> bool {
        id.is_none_or(|id| self.resolve(id).is_some_and(|s| !s.hidden))
    }

    // An absent or unbound pStyle uses the document's default paragraph
    // style. A broken inheritance chain cannot establish the effective list.
    pub(super) fn paragraph_num_id(&self, id: Option<&str>) -> Result<Option<u32>, String> {
        let style = id
            .filter(|name| self.styles.contains_key(*name))
            .or(self.default_paragraph.as_deref());
        match style {
            Some(name) => Ok(self.resolve(name).ok_or("原生标题编号样式继承无效")?.num_id),
            None => Ok(None),
        }
    }

    pub(super) fn rows(
        &self,
        fragment: &str,
        first: bool,
        max_level: u8,
        properties: &BTreeMap<String, String>,
    ) -> Result<Vec<Row>, String> {
        let mut rows = Vec::new();
        if self.hidden_default || !self.visible(self.default_character.as_deref()) {
            return Ok(rows);
        }
        for (index, (tag, xml)) in split_direct_children(&format!("<w:body>{fragment}</w:body>"))?
            .children
            .into_iter()
            .enumerate()
        {
            if tag != "p" {
                continue;
            }
            let Some(p) = paragraph(&xml, properties, self)? else {
                continue;
            };
            // A direct outlineLvl=9 explicitly removes the inherited level.
            let mut outline = p.outline;
            if let Some(name) = p.style.as_deref().or(self.default_paragraph.as_deref()) {
                let Some(style) = self.resolve(name).filter(|s| !s.hidden) else {
                    continue;
                };
                outline = outline.or(style.outline);
            }
            let Some(level) = outline.filter(|&n| n < max_level) else {
                continue;
            };
            let (target, zone) = if first {
                (Target::Prefix(index), "prefix")
            } else {
                (Target::Suffix(index), "suffix")
            };
            rows.push(Row {
                target,
                key: format!("\0toc/{zone}/{index}"),
                level: level + 1,
                title: p.text,
                prefix: String::new(),
                native: false,
                look: p.look,
                bookmark: String::new(),
                estimate: 1,
            });
        }
        Ok(rows)
    }
}

#[derive(Default, Debug, Clone)]
pub(super) struct RunLook {
    pub(super) face: Option<String>,
    pub(super) high_ansi: Option<String>,
    pub(super) east_asia: Option<String>,
    pub(super) complex_script: Option<String>,
    pub(super) fill: Option<String>,
}

#[derive(Default)]
struct Paragraph {
    style: Option<String>,
    outline: Option<u8>,
    text: String,
    look: RunLook,
}

// Only direct visible text of the *transformed* retained paragraph is a
// candidate. Never walk into a textbox, deleted run or arbitrary field cache.
fn paragraph(
    xml: &str,
    properties: &BTreeMap<String, String>,
    outline: &Outline,
) -> Result<Option<Paragraph>, String> {
    let live_value = |instruction: &str| {
        let (cmd, key) = crate::template_pkg::xml_sanitize::parse_field_instruction(instruction)?;
        if cmd != "DOCPROPERTY" {
            return None;
        }
        properties.get(&key?)
    };
    let mut p = Paragraph::default();
    let mut reader = Reader::from_str(xml);
    let mut path: Vec<&[u8]> = Vec::new();
    let mut field_result = false;
    let mut instr = String::new();
    let mut in_field = false;
    loop {
        let event = reader.read_event().map_err(|e| e.to_string())?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                if unknown_visibility(tag)? {
                    return Ok(None);
                }
                let name = tag.name().into_inner();
                match (path.as_slice(), name) {
                    ([], b"w:p") => {}
                    ([], _) => return Ok(None),
                    ([b"w:p", b"w:pPr"], b"w:pStyle") => {
                        let Some(id) = attribute(tag, "w:val")? else {
                            return Ok(None);
                        };
                        if p.style.replace(id).is_some() {
                            return Ok(None);
                        }
                    }
                    ([b"w:p", b"w:pPr"], b"w:outlineLvl") => p.outline = Some(outline_level(tag)?),
                    (_, b"w:vanish" | b"w:webHidden" | b"w:specVanish") if enabled(tag)? => {
                        return Ok(None)
                    }
                    (_, b"w:rStyle") => {
                        let Some(id) = attribute(tag, "w:val")? else {
                            return Ok(None);
                        };
                        if !outline.visible(Some(&id)) {
                            return Ok(None);
                        }
                    }
                    ([b"w:p", b"w:r", b"w:rPr"], b"w:rFonts") if p.text.is_empty() => {
                        let font = |key| {
                            attribute(tag, key)
                                .map(|v| v.filter(|s| !s.is_empty() && s.chars().count() <= 64))
                        };
                        p.look.face = font("w:ascii")?;
                        p.look.high_ansi = font("w:hAnsi")?;
                        p.look.east_asia = font("w:eastAsia")?;
                        p.look.complex_script = font("w:cs")?;
                    }
                    ([b"w:p", b"w:r", b"w:rPr"], b"w:shd") if p.text.is_empty() => {
                        p.look.fill = attribute(tag, "w:fill")?
                            .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()));
                    }
                    ([b"w:p"], b"w:fldSimple") => {
                        let Some(value) =
                            attribute(tag, "w:instr")?.as_deref().and_then(live_value)
                        else {
                            return Ok(None);
                        };
                        p.text.push_str(value);
                    }
                    ([b"w:p", b"w:r"], b"w:fldChar") => {
                        match attribute(tag, "w:fldCharType")?.as_deref() {
                            Some("begin") if !in_field => {
                                in_field = true;
                                instr.clear();
                            }
                            Some("separate") if in_field && !field_result => {
                                let Some(value) = live_value(&instr) else {
                                    return Ok(None);
                                };
                                p.text.push_str(value);
                                field_result = true
                            }
                            Some("end") if field_result => {
                                in_field = false;
                                field_result = false;
                            }
                            _ => return Ok(None),
                        }
                    }
                    _ => {}
                }
                if matches!(event, Event::Start(_)) {
                    path.push(match name {
                        b"w:p" => b"w:p",
                        b"w:pPr" => b"w:pPr",
                        b"w:r" => b"w:r",
                        b"w:rPr" => b"w:rPr",
                        b"w:t" => b"w:t",
                        b"w:instrText" => b"w:instrText",
                        _ => b"",
                    });
                }
            }
            Event::Text(t) => match path.as_slice() {
                [b"w:p", b"w:r", b"w:t"] if !in_field => {
                    p.text.push_str(&t.unescape().map_err(|e| e.to_string())?)
                }
                [b"w:p", b"w:r", b"w:instrText"] if in_field && !field_result => {
                    instr.push_str(&t.unescape().map_err(|e| e.to_string())?)
                }
                _ => {}
            },
            Event::End(_) => {
                path.pop();
            }
            Event::Eof => return Ok((!in_field && !p.text.trim().is_empty()).then_some(p)),
            _ => {}
        }
    }
}
