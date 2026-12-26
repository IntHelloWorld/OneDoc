//! Recompute visible Word list labels from the emitted heading styles.
//! No source row, imported prefix or sample heading identifies a counter.
use super::fixed::{attribute, Outline};
use crate::docx_compiler::body_emitter::StyleRefContext;
use crate::docx_compiler::ooxml_patch::split_direct_children;
use crate::docx_compiler::template_bake::get_role_style_id;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;

const UNSUPPORTED: &str = "无法确定原生标题列表的编号，请检查编号样式或切换为应用编号";

fn attr(xml: &str, key: &'static str) -> Result<Option<String>, String> {
    match Reader::from_str(xml)
        .read_event()
        .map_err(|e| e.to_string())?
    {
        Event::Start(tag) | Event::Empty(tag) => attribute(&tag, key),
        _ => Err(UNSUPPORTED.into()),
    }
}

fn integer(xml: &str, key: &'static str) -> Result<u32, String> {
    attr(xml, key)?
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| UNSUPPORTED.into())
}

fn value(nodes: &[(String, String)], name: &str) -> Result<Option<String>, String> {
    let mut items = nodes.iter().filter(|(n, _)| n == name);
    let Some((_, xml)) = items.next() else {
        return Ok(None);
    };
    if items.next().is_some() {
        return Err(UNSUPPORTED.into());
    }
    attr(xml, "w:val")?
        .map(Some)
        .ok_or_else(|| UNSUPPORTED.into())
}

fn unique<'a>(
    nodes: &'a [(String, String)],
    kind: &str,
    key: &'static str,
    id: u32,
) -> Result<&'a str, String> {
    let mut found = None;
    for (tag, xml) in nodes {
        if tag == kind && integer(xml, key)? == id && found.replace(xml.as_str()).is_some() {
            return Err(UNSUPPORTED.into());
        }
    }
    found.ok_or_else(|| UNSUPPORTED.into())
}

struct Level {
    style: Option<String>,
    start: Option<u32>,
    decimal: bool,
    pattern: Option<String>,
    counter: Option<u32>,
}

struct List {
    levels: HashMap<usize, Level>,
}

impl List {
    fn read(nodes: &[(String, String)], id: u32) -> Result<Self, String> {
        let instance = split_direct_children(unique(nodes, "num", "w:numId", id)?)?.children;
        let abstract_id = value(&instance, "abstractNumId")?
            .and_then(|v| v.parse().ok())
            .ok_or(UNSUPPORTED)?;
        let model = unique(nodes, "abstractNum", "w:abstractNumId", abstract_id)?;
        if !matches!(
            attr(model, "w15:restartNumberingAfterBreak")?.as_deref(),
            None | Some("0" | "false" | "off")
        ) {
            return Err(UNSUPPORTED.into());
        }
        let mut levels = HashMap::new();
        for (name, xml) in split_direct_children(model)?.children {
            if matches!(name.as_str(), "numStyleLink" | "styleLink") {
                return Err(UNSUPPORTED.into());
            }
            if name != "lvl" {
                continue;
            }
            let index = integer(&xml, "w:ilvl")? as usize;
            let contents = split_direct_children(&xml)?.children;
            let level = Level {
                style: value(&contents, "pStyle")?,
                start: value(&contents, "start")?.and_then(|s| s.parse().ok()),
                decimal: value(&contents, "numFmt")?.as_deref() == Some("decimal")
                    && value(&contents, "lvlRestart")?.is_none(),
                pattern: value(&contents, "lvlText")?,
                counter: None,
            };
            if index > 8 || levels.insert(index, level).is_some() {
                return Err(UNSUPPORTED.into());
            }
        }
        let mut seen = std::collections::HashSet::new();
        for (name, xml) in instance {
            if name != "lvlOverride" {
                continue;
            }
            let index = integer(&xml, "w:ilvl")? as usize;
            let contents = split_direct_children(&xml)?.children;
            if contents.len() != 1 || !seen.insert(index) {
                return Err(UNSUPPORTED.into());
            }
            let start = value(&contents, "startOverride")?
                .and_then(|s| s.parse().ok())
                .ok_or(UNSUPPORTED)?;
            levels.get_mut(&index).ok_or(UNSUPPORTED)?.start = Some(start);
        }
        Ok(Self { levels })
    }

    fn level_for(&self, id: &str, direct: Option<usize>) -> Result<usize, String> {
        let mut matches = self
            .levels
            .iter()
            .filter(|(_, level)| level.style.as_deref() == Some(id));
        let linked = matches.next().map(|(index, _)| *index);
        if matches.next().is_some() || linked.zip(direct).is_some_and(|(a, b)| a != b) {
            return Err(UNSUPPORTED.into());
        }
        let index = linked.or(direct).unwrap_or(0);
        let entry = self.levels.get(&index).ok_or(UNSUPPORTED)?;
        if entry.style.as_deref().is_some_and(|s| s != id) {
            return Err(UNSUPPORTED.into());
        }
        Ok(index)
    }

    fn advance(&mut self, index: usize) -> Result<String, String> {
        for (idx, level) in &mut self.levels {
            if *idx > index {
                level.counter = None;
            }
        }
        let at = self.levels.get_mut(&index).ok_or(UNSUPPORTED)?;
        if !at.decimal {
            return Err(UNSUPPORTED.into());
        }
        at.counter = Some(match at.counter {
            Some(n) => n.checked_add(1).ok_or(UNSUPPORTED)?,
            None => at.start.ok_or(UNSUPPORTED)?,
        });
        let pattern = self.levels[&index]
            .pattern
            .as_deref()
            .filter(|p| !p.is_empty() && p.len() <= 128)
            .ok_or(UNSUPPORTED)?;
        let mut has_active_counter = false;
        let mut out = String::new();
        let mut chars = pattern.chars();
        while let Some(c) = chars.next() {
            if c != '%' {
                out.push(c);
                continue;
            }
            let referenced = chars
                .next()
                .and_then(|c| c.to_digit(10))
                .and_then(|n| n.checked_sub(1))
                .ok_or(UNSUPPORTED)? as usize;
            if referenced > index {
                return Err(UNSUPPORTED.into());
            }
            has_active_counter |= referenced == index;
            let value = self
                .levels
                .get(&referenced)
                .filter(|level| level.decimal)
                .and_then(|level| level.counter)
                .ok_or(UNSUPPORTED)?;
            out.push_str(&value.to_string());
        }
        if !has_active_counter {
            return Err(UNSUPPORTED.into());
        }
        Ok(out)
    }
}

#[derive(Default)]
pub(super) struct NativeNumbers {
    levels: HashMap<u8, (u32, usize, String)>,
    lists: HashMap<u32, List>,
}

impl NativeNumbers {
    pub(super) fn new(
        ctx: &StyleRefContext,
        outline: &Outline,
        numbering: Option<&str>,
        prefix: &str,
    ) -> Result<Self, String> {
        let mut result = Self::default();
        if ctx.native_heading_styles.is_empty() {
            return Ok(result);
        }
        let nodes = split_direct_children(numbering.ok_or(UNSUPPORTED)?)?.children;
        for depth in 1..=4 {
            let role = format!("h{depth}");
            let Some(native) = ctx.native_heading_styles.get(&role) else {
                continue;
            };
            let id = get_role_style_id(&ctx.role_map, &role).unwrap_or(&native.id);
            let style = outline.resolve(id).ok_or(UNSUPPORTED)?;
            let num = style.num_id.filter(|&n| n != 0).ok_or(UNSUPPORTED)?;
            if let std::collections::hash_map::Entry::Vacant(entry) = result.lists.entry(num) {
                entry.insert(List::read(&nodes, num)?);
            }
            let level = result.lists[&num].level_for(id, style.ilvl)?;
            result.levels.insert(depth, (num, level, id.to_string()));
        }
        // A retained list can already have consumed one or more counters.
        // Do not presume its first editable member starts at the list origin.
        let mut reader = Reader::from_str(prefix);
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(tag) | Event::Empty(tag) => {
                    let num = match tag.name().as_ref() {
                        b"w:numId" => Some(
                            attribute(&tag, "w:val")?
                                .and_then(|v| v.parse().ok())
                                .ok_or(UNSUPPORTED)?,
                        ),
                        b"w:pStyle" => {
                            attribute(&tag, "w:val")?.and_then(|s| outline.resolve(&s)?.num_id)
                        }
                        _ => None,
                    };
                    if num.is_some_and(|n| result.lists.contains_key(&n)) {
                        return Err(UNSUPPORTED.into());
                    }
                }
                Event::Eof => return Ok(result),
                _ => {}
            }
        }
    }

    pub(super) fn binding(&self, depth: u8) -> Option<(&str, u32)> {
        self.levels
            .get(&depth)
            .map(|(id, _, style)| (style.as_str(), *id))
    }

    pub(super) fn next(
        &mut self,
        depth: u8,
        numbered: Option<bool>,
    ) -> Result<Option<String>, String> {
        let Some(&(id, level, _)) = self.levels.get(&depth) else {
            return Ok(None);
        };
        if numbered == Some(false) {
            return Ok(Some(String::new()));
        }
        self.lists
            .get_mut(&id)
            .ok_or(UNSUPPORTED)?
            .advance(level)
            .map(Some)
    }
}
