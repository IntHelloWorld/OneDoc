//! Reusable TOC formatting from a selected control or a verified prefix field.
//! The generated document supplies the title, headings, links and page numbers.
mod anchor;
mod prefix;
mod refresh;
mod source;
pub(super) use anchor::validate_anchor;
pub(crate) use anchor::PREFIX_TOC_ANCHOR;
pub(super) use prefix::{inspect_prefix, replace_prefix, PrefixToc};
pub(crate) use refresh::PrefixTocStyles;

#[cfg(test)]
mod tests;

use super::sanitizer::SanitizedDotxShell;
use crate::models::{
    NativeTocLayout, NativeTocTab, StudioZoneSelection, TemplateSlotKind, TemplateSlotMeta,
};
use crate::ooxml::spec::W_NS;
use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;
use std::collections::{BTreeSet, HashMap, HashSet};

const BAD_LAYOUT: &str = "模板目录格式无效，请核对来源选区、目录级别、样式和制表位";
const MAX_TABS: usize = 32;
const MAX_LEVELS: usize = 9;

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn valid_tabs(tabs: &[NativeTocTab]) -> bool {
    tabs.iter().any(|t| t.alignment == "right") && valid_tab_properties(tabs)
}

fn valid_tab_properties(tabs: &[NativeTocTab]) -> bool {
    tabs.len() <= MAX_TABS
        && tabs
            .windows(2)
            .all(|pair| pair[0].position < pair[1].position)
        && tabs.iter().all(|tab| {
            (0..=31680).contains(&tab.position)
                && matches!(
                    tab.alignment.as_str(),
                    "left" | "center" | "right" | "decimal" | "clear" | "bar"
                )
                && matches!(
                    tab.leader.as_deref(),
                    None | Some("none" | "dot" | "hyphen" | "underscore" | "heavy" | "middleDot")
                )
        })
}

fn valid_layout(layout: &NativeTocLayout) -> bool {
    let mut seen = BTreeSet::new();
    let max_level = match (&layout.title_style, layout.prefix_max_level) {
        (Some(title), None) if valid_id(title) => MAX_LEVELS as u8,
        (None, Some(n @ 1..=4)) => n,
        _ => return false,
    };
    layout.hyperlink_style.as_deref().is_none_or(valid_id)
        && (1..=MAX_LEVELS * 2).contains(&layout.levels.len())
        && layout.levels.iter().all(|row| {
            (1..=max_level).contains(&row.level)
                && row.spacing.as_ref().is_none_or(|s| {
                    layout.prefix_max_level.is_some()
                        && (1..=31680).contains(&s.line)
                        && s.before.is_none_or(|v| v <= 31680)
                        && s.after.is_none_or(|v| v <= 31680)
                })
                && seen.insert((row.level, row.numbered))
                && valid_id(&row.style_id)
                && valid_tabs(&row.tabs)
        })
}

pub(super) fn validate(slot: &TemplateSlotMeta) -> Result<(), String> {
    if let Some(layout) = &slot.native_toc {
        if slot.kind != TemplateSlotKind::UserSelectedRange
            || !matches!(
                slot.source_selection,
                Some(StudioZoneSelection::UserTopLevelRange { .. })
            )
            || (layout.prefix_max_level.is_some() && !slot.has_prefix)
            || !valid_layout(layout)
        {
            return Err(BAD_LAYOUT.into());
        }
    }
    Ok(())
}

pub(super) fn validate_styles(
    slot: Option<&TemplateSlotMeta>,
    xml: Option<&str>,
) -> Result<(), String> {
    if let Some(layout) = slot.and_then(|s| s.native_toc.as_ref()) {
        let styles = read_styles(xml.ok_or(BAD_LAYOUT)?)?;
        if !matches_styles(layout, &styles) {
            return Err(BAD_LAYOUT.into());
        }
    }
    Ok(())
}

pub(super) fn resolve(
    shell: &mut SanitizedDotxShell,
    doc_xml: &str,
    raw_retained: &[&str],
    removed_bookmarks: &HashSet<String>,
) -> Result<(), String> {
    let saved = shell
        .existing_meta
        .as_ref()
        .and_then(|m| m.slot_meta.as_ref());
    validate_styles(saved, shell.styles_xml.as_deref())?;
    anchor::validate_loaded(shell, doc_xml, saved, raw_retained, removed_bookmarks)?;
    let (
        Some(StudioZoneSelection::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            ..
        }),
        Some(styles),
    ) = (
        &shell.slot_meta.source_selection,
        shell.styles_xml.as_deref(),
    )
    else {
        return Ok(());
    };
    if doc_xml.contains("docPartGallery") {
        let range = *start_child_idx..*end_child_idx_exclusive;
        if let Some(layout) = source::capture(doc_xml, range, &read_styles(styles)?)? {
            if shell.slot_meta.native_toc.replace(layout).is_some() {
                return Err(BAD_LAYOUT.into());
            }
        }
    }
    Ok(())
}

#[derive(Default)]
struct Style {
    kind: String,
    name: String,
    based_on: Option<String>,
    tabs: Vec<NativeTocTab>,
    spacing: bool,
}

type Styles = HashMap<String, Style>;

impl Style {
    fn level(&self) -> Option<u8> {
        let value = self.name.strip_prefix("toc")?.trim();
        if self.kind != "paragraph" || !matches!(value.as_bytes(), [b'1'..=b'9']) {
            return None;
        }
        value.parse().ok()
    }

    fn inherited_tabs(&self, styles: &Styles) -> Option<Vec<NativeTocTab>> {
        let mut style = self;
        for _ in 0..32 {
            if !style.tabs.is_empty() {
                return valid_tabs(&style.tabs).then(|| style.tabs.clone());
            }
            style = styles.get(style.based_on.as_ref()?)?;
        }
        None
    }
}

fn matches_styles(layout: &NativeTocLayout, styles: &Styles) -> bool {
    layout.title_style.as_ref().is_none_or(|id| {
        styles
            .get(id)
            .is_some_and(|s| s.kind == "paragraph" && s.name == "toc heading")
    }) && layout
        .hyperlink_style
        .as_ref()
        .is_none_or(|id| styles.get(id).is_some_and(|s| s.kind == "character"))
        && layout
            .levels
            .iter()
            .all(|r| styles.get(&r.style_id).and_then(Style::level) == Some(r.level))
}

fn read_styles(xml: &str) -> Result<Styles, String> {
    let mut styles = Styles::new();
    let mut current = Style::default();
    let mut id = None;
    walk(xml, |path, event| {
        match event {
            Node::Open(e) if path == ["styles", "style"] => {
                id = e.attr(b"styleId")?.filter(|s| valid_id(s));
                current.kind = e.attr(b"type")?.unwrap_or_default();
            }
            Node::Open(e) if path == ["styles", "style", "name"] => {
                current.name = e.attr(b"val")?.unwrap_or_default().to_ascii_lowercase();
            }
            Node::Open(e) if path == ["styles", "style", "basedOn"] => {
                current.based_on = e.attr(b"val")?.filter(|s| valid_id(s));
            }
            Node::Open(e) if path == ["styles", "style", "pPr", "tabs", "tab"] => {
                e.add_tab(&mut current.tabs)?;
            }
            Node::Open(_) if path == ["styles", "style", "pPr", "spacing"] => {
                current.spacing = true;
            }
            Node::Close if path == ["styles", "style"] => {
                let style = std::mem::take(&mut current);
                if let Some(id) = id.take() {
                    styles
                        .entry(id)
                        .and_modify(|s| *s = Style::default())
                        .or_insert(style);
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(styles)
}

struct Element<'a, 'b>(&'a NsReader<&'b [u8]>, &'a BytesStart<'b>);

impl Element<'_, '_> {
    fn attr(&self, key: &[u8]) -> Result<Option<String>, String> {
        let mut value = None;
        for attr in self.1.attributes() {
            let attr = attr.map_err(|e| e.to_string())?;
            let (ns, name) = self.0.resolve_attribute(attr.key);
            if name.as_ref() == key && ns == ResolveResult::Bound(Namespace(W_NS.as_bytes())) {
                if value.is_some() {
                    return Err(BAD_LAYOUT.into());
                }
                value = Some(
                    attr.unescape_value()
                        .map_err(|e| e.to_string())?
                        .into_owned(),
                );
            }
        }
        Ok(value)
    }

    fn add_tab(&self, tabs: &mut Vec<NativeTocTab>) -> Result<(), String> {
        // Keep one sentinel over the limit so invalid rows cannot be truncated into valid ones.
        if tabs.len() <= MAX_TABS {
            tabs.push(NativeTocTab {
                alignment: self.attr(b"val")?.unwrap_or_default(),
                leader: self.attr(b"leader")?,
                position: self
                    .attr(b"pos")?
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(-1),
            });
        }
        Ok(())
    }
}

enum Node<'a, 'b> {
    Open(Element<'a, 'b>),
    Text(&'a BytesText<'b>),
    Close,
}

// Match the entire namespaced path, including all wrappers, on both XML parts.
fn walk(
    xml: &str,
    mut visit: impl FnMut(&[String], Node<'_, '_>) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut path = Vec::new();
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) => {
                let (ns, local) = reader.resolve_element(e.name());
                let name = if ns == ResolveResult::Bound(Namespace(W_NS.as_bytes())) {
                    std::str::from_utf8(local.as_ref())
                        .map_err(|e| e.to_string())?
                        .to_owned()
                } else {
                    String::new()
                };
                path.push(name);
                visit(&path, Node::Open(Element(&reader, &e)))?;
            }
            Event::Text(t) => visit(&path, Node::Text(&t))?,
            Event::End(_) => {
                visit(&path, Node::Close)?;
                path.pop().ok_or(BAD_LAYOUT)?;
            }
            Event::Eof if path.is_empty() => return Ok(()),
            Event::Eof | Event::DocType(_) => return Err(BAD_LAYOUT.into()),
            _ => {}
        }
    }
}
