//! Expand the selected table style into ordinary physical formatting.
//! An explicit style starts its own basedOn chain. The default table
//! style is a selection only when tblStyle is absent.
use super::{table_properties, walk, RowStyle, TableLayout, Tag};
use crate::ooxml::spec::W_NS;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(in super::super) struct TableStyles {
    default: Option<String>,
    definitions: HashMap<String, String>,
    resolved: HashMap<String, Resolved>,
}

#[derive(Clone)]
struct Resolved {
    layout: TableLayout,
    includes_default: bool,
}

fn plain_layout() -> TableLayout {
    TableLayout {
        width_twips: Some(0),
        compact_after: Some(true),
        auto_text_color: Some(true),
        inherit_alignment: Some(true),
        inherit_cell_alignment: Some(true),
        ..Default::default()
    }
}

impl TableStyles {
    pub(in super::super) fn read(xml: Option<&str>) -> Result<Self, String> {
        let mut styles = Self::default();
        let Some(xml) = xml else { return Ok(styles) };
        // The shared source format reader checked XML nesting and escapes.
        // Additionally require the Word vocabulary used by the physical reader.
        let mut reader = Reader::from_str(xml);
        let mut ids = HashSet::new();
        loop {
            let event = reader.read_event().map_err(|e| e.to_string())?;
            match &event {
                Event::Decl(_) | Event::Comment(_) => continue,
                Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => continue,
                Event::Start(root) | Event::Empty(root) if root.name().as_ref() == b"w:styles" => {
                    let binding = root
                        .attributes()
                        .flatten()
                        .find(|a| a.key.as_ref() == b"xmlns:w");
                    if binding
                        .as_ref()
                        .is_some_and(|a| a.value.as_ref() != W_NS.as_bytes())
                    {
                        return Err("无法核对表格样式的 Word 命名空间".into());
                    }
                    if matches!(event, Event::Empty(_)) {
                        return Ok(styles);
                    }
                    let range = reader.read_to_end(root.name()).map_err(|e| e.to_string())?;
                    walk(
                        &xml[range.start as usize..range.end as usize],
                        "style",
                        |tag| styles.index(tag, &mut ids),
                    )?;
                    // Paragraph-only sheets remain the paragraph reader's
                    // responsibility. Bind the vocabulary before using any
                    // table style from this part, including its default.
                    if !styles.definitions.is_empty() && binding.is_none() {
                        return Err("表格样式缺少 Word 命名空间".into());
                    }
                    return Ok(styles);
                }
                _ => return Err("无法识别表格样式文件".into()),
            }
        }
    }

    fn index(&mut self, tag: Tag<'_>, ids: &mut HashSet<String>) -> Result<(), String> {
        if tag.name != "style" {
            return Ok(());
        }
        // A foreign type or default attribute must not make the text reader
        // and the physical table reader select different styles.
        tag.check(&["type", "default", "customStyle", "styleId"])?;
        let id = tag.attr("styleId");
        if let Some(id) = &id {
            if !ids.insert(id.clone()) {
                return Err("表格样式标识不唯一".into());
            }
        }
        if tag.attr("type").as_deref() != Some("table") {
            return Ok(());
        }
        let id = id
            .filter(|s| !s.trim().is_empty())
            .ok_or("表格样式缺少标识")?;
        match tag.attr("default").as_deref() {
            Some("true" | "on" | "1") => {
                if self.default.replace(id.clone()).is_some() {
                    return Err("默认表格样式不唯一".into());
                }
            }
            Some("false" | "off" | "0") | None => {}
            _ => return Err("表格样式的默认标记无效".into()),
        }
        // Inspect only styles this draft actually selects. Word ships many
        // unrelated conditional presets in styles.xml.
        self.definitions.insert(id, tag.inner.to_owned());
        Ok(())
    }

    pub(in super::super) fn resolve(
        &mut self,
        raw_id: Option<&str>,
    ) -> Result<(Option<String>, TableLayout), String> {
        let selected = raw_id
            .map(quick_xml::escape::unescape)
            .transpose()
            .map_err(|e| e.to_string())?
            .map(|s| s.into_owned())
            .or_else(|| self.default.clone());
        let resolved = self.resolve_chain(selected.clone())?;
        // Detached grids carry direct formatting without the native style ID.
        // Word can then supply omitted properties from the shell's default.
        // An unrelated default is safe only when it adds no formatting.
        if !resolved.includes_default
            && self.default.is_some()
            && self.resolve_chain(self.default.clone())?.layout != plain_layout()
        {
            return Err("原表格样式未继承默认表格样式，脱离原稿后会改变版式".into());
        }
        Ok((selected, resolved.layout))
    }

    fn resolve_chain(&mut self, mut next: Option<String>) -> Result<Resolved, String> {
        let mut seen = HashSet::new();
        let mut chain = Vec::new();
        let mut resolved = Resolved {
            layout: plain_layout(),
            includes_default: false,
        };
        while let Some(id) = next.take() {
            if let Some(cached) = self.resolved.get(&id) {
                resolved = cached.clone();
                break;
            }
            if !seen.insert(id.clone()) {
                return Err("表格样式的继承存在循环".into());
            }
            let source = self.definitions.get(&id).ok_or("找不到引用的表格样式")?;
            walk(source, "", |e| {
                if e.name == "basedOn" {
                    next = Some(e.value()?);
                }
                Ok(())
            })?;
            chain.push((id, source));
        }
        for (id, source) in chain.into_iter().rev() {
            apply(source, &mut resolved.layout)?;
            resolved.includes_default |= self.default.as_ref() == Some(&id);
            self.resolved.insert(id, resolved.clone());
        }
        Ok(resolved)
    }
}

fn apply(source: &str, layout: &mut TableLayout) -> Result<(), String> {
    let mut whole = None;
    walk(source, "", |e| match e.name.as_str() {
        "name" | "aliases" | "uiPriority" | "rsid" | "basedOn" => e.value().map(|_| ()),
        "semiHidden" | "unhideWhenUsed" | "qFormat" | "hidden" | "locked" => e.switch().map(|_| ()),
        "tblStylePr" => {
            e.check(&["type"])?;
            if e.attr("type").as_deref() != Some("wholeTable") {
                return Err("无法保留表格条件样式".into());
            }
            whole = Some(e.inner.to_owned());
            Ok(())
        }
        _ => properties(e, layout),
    })?;
    if let Some(whole) = whole {
        walk(&whole, "", |e| properties(e, layout))?;
    }
    Ok(())
}

fn properties(e: Tag<'_>, layout: &mut TableLayout) -> Result<(), String> {
    match e.name.as_str() {
        "tblPr" => table_properties(e, layout, None),
        "trPr" => e.children("", |p| {
            row_property(p, layout.row_defaults.get_or_insert_default())
        }),
        _ => Err(e.unsupported()),
    }
}

pub(super) fn row_property(e: Tag<'_>, row: &mut RowStyle) -> Result<(), String> {
    match e.name.as_str() {
        "jc" => {
            let side = e.value()?;
            if !matches!(side.as_str(), "center" | "left" | "right") {
                return Err(e.unsupported());
            }
            row.placement = Some(side);
        }
        "trHeight" => {
            e.leaf(&["hRule", "val"])?;
            let height = e.number("val")?;
            // Word uses atLeast for an explicit height without hRule
            // (MS-OI29500 §2.1.180), even above a style with exact height.
            let rule = e.attr("hRule").unwrap_or_else(|| "atLeast".into());
            if height > 31_680
                || height == 0 && rule == "exact"
                || !matches!(rule.as_str(), "auto" | "exact" | "atLeast")
            {
                return Err(e.unsupported());
            }
            row.height_twips = Some(height);
            row.height_rule = Some(rule);
        }
        "cantSplit" => row.cant_split = Some(e.switch()?),
        _ => return Err(e.unsupported()),
    }
    Ok(())
}
