use super::bookmarks::block_bookmark_name;
use super::ooxml_patch::split_direct_children;
use super::slot_plan::SlotAssemblyPlan;
use crate::common::xml::{attr_val, local_name_bytes};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LinkedPage {
    pub(crate) key: String,
    pub(crate) native_prefix: Option<String>,
    pub(crate) estimate: usize,
    pub(crate) destination: String,
    pub(crate) printed_start: u32,
    pub(crate) physical_origin: Option<String>,
    pub(super) format: PageFormat,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum PageFormat {
    #[default]
    Decimal,
    UpperRoman,
    LowerRoman,
    Unsupported,
}

/// Physical location of the last printed-page restart governing the first editable section.
/// This is private to one TOC measurement. It never becomes template metadata or a field hint.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NativeTocOrigin {
    Linked(Vec<LinkedPage>),
    Document(u32),
    Editable(u32),
    Retained {
        start: u32,
        child: usize,
        bookmark: String,
    },
}

fn page_numbering(sect_pr: &str) -> Result<(Option<u32>, PageFormat), String> {
    // Only the current, direct pgNumType counts. A tracked section revision can
    // also contain a pgNumType describing an older, inactive restart.
    let mut result = None;
    for (name, xml) in split_direct_children(sect_pr)?.children {
        if name == "pgNumType" {
            if result.is_some() {
                return Err("分节出现多个页码设置".into());
            }
            let mut reader = Reader::from_str(&xml);
            reader.config_mut().trim_text(true);
            let (Event::Start(tag) | Event::Empty(tag)) =
                reader.read_event().map_err(|e| e.to_string())?
            else {
                return Err("无法读取分节页码设置".to_string());
            };
            let mut start = None;
            let mut format = PageFormat::Decimal;
            let mut unsupported_attributes = false;
            for attr in tag.attributes() {
                let attr = attr.map_err(|e| e.to_string())?;
                let value = attr.unescape_value().map_err(|e| e.to_string())?;
                match attr.key.as_ref() {
                    b"w:start" => {
                        start = Some(value.trim().parse().map_err(|_| "无效的分节起始页码")?);
                    }
                    b"w:fmt" => {
                        format = match value.as_ref() {
                            "decimal" => PageFormat::Decimal,
                            "upperRoman" => PageFormat::UpperRoman,
                            "lowerRoman" => PageFormat::LowerRoman,
                            _ => PageFormat::Unsupported,
                        };
                    }
                    key if matches!(
                        local_name_bytes(key),
                        b"chapStyle" | b"chapSep" | b"fmt" | b"start"
                    ) =>
                    {
                        unsupported_attributes = true
                    }
                    _ => {}
                }
            }
            if unsupported_attributes {
                format = PageFormat::Unsupported;
            }
            result = Some((start, format));
        }
    }
    Ok(result.unwrap_or_default())
}

#[derive(Clone, Copy)]
enum SectionStart {
    Document,
    AwaitingBlock,
    Direct(usize),
    Nested,
}

fn scan_sections(
    prefix: &[String],
    slot: &str,
    mut end_section: impl FnMut(usize, SectionStart, u32, PageFormat) -> Result<(), String>,
) -> Result<(SectionStart, u32), String> {
    // Each sectPr describes the section ending there. A block control can
    // contain both the last paragraph of a section and the next section.
    let mut current = SectionStart::Document;
    let mut restart = (current, 1);
    for (child, xml) in prefix.iter().enumerate() {
        let mut reader = Reader::from_str(xml);
        let mut depth = 0usize;
        loop {
            let pos = reader.buffer_position() as usize;
            let event = reader.read_event().map_err(|e| e.to_string())?;
            let (tag, open) = match event {
                Event::Start(tag) => (tag, true),
                Event::Empty(tag) => (tag, false),
                Event::End(_) => {
                    depth = depth.checked_sub(1).ok_or("目录分节结构无效")?;
                    continue;
                }
                Event::Eof => break,
                _ => continue,
            };
            match local_name_bytes(tag.name().as_ref()) {
                b"tc" | b"txbxContent" | b"pPrChange" | b"sectPrChange" | b"del" | b"moveFrom" => {
                    if open {
                        reader.read_to_end(tag.name()).map_err(|e| e.to_string())?;
                    }
                    continue;
                }
                b"sectPr" => {
                    if open {
                        reader.read_to_end(tag.name()).map_err(|e| e.to_string())?;
                    }
                    let (start, format) =
                        page_numbering(&xml[pos..reader.buffer_position() as usize])?;
                    if let Some(start) = start {
                        restart = (current, start);
                    }
                    end_section(child, restart.0, restart.1, format)?;
                    current = SectionStart::AwaitingBlock;
                    continue;
                }
                b"p" | b"tbl" if matches!(current, SectionStart::AwaitingBlock) => {
                    current = if depth == 0 {
                        SectionStart::Direct(child)
                    } else {
                        SectionStart::Nested
                    };
                }
                _ => {}
            }
            depth += usize::from(open);
        }
    }
    let (start, format) = page_numbering(slot)?;
    if let Some(start) = start {
        restart = (current, start);
    }
    end_section(prefix.len(), restart.0, restart.1, format)?;
    Ok(restart)
}

fn resolve_origin(prefix: &[String], slot: &str) -> Result<NativeTocOrigin, String> {
    let (at, start) = scan_sections(prefix, slot, |_, _, _, _| Ok(()))?;
    match at {
        SectionStart::Document => Ok(NativeTocOrigin::Document(start)),
        SectionStart::AwaitingBlock => Ok(NativeTocOrigin::Editable(start)),
        SectionStart::Direct(child) => Ok(NativeTocOrigin::Retained {
            start,
            child,
            bookmark: block_bookmark_name(&format!("\0toc-origin/{child}")),
        }),
        SectionStart::Nested => Err("无法安全定位目录页码所在分节的起点".to_string()),
    }
}

/// The section starts at the paragraph. Its heading may start one page
/// later. Skip only complete leading runs whose sole content is a page
/// break, stopping at fields, text and any unrecognized inline structure.
/// Input begins at either the paragraph or its normal bookmark position.
pub(super) fn leading_break_offset(fragment: &[u8]) -> Result<usize, String> {
    let mut reader = Reader::from_reader(fragment);
    reader.config_mut().trim_text(true);
    let mut offset = 0;
    let mut in_run = false;
    let mut has_page_break = false;
    loop {
        let event = reader.read_event().map_err(|e| e.to_string())?;
        let open = matches!(event, Event::Start(_));
        match event {
            Event::Start(tag) | Event::Empty(tag) => {
                match (in_run, tag.name().as_ref()) {
                    (false, b"w:p") if open => continue,
                    (false, b"w:pPr" | b"w:bookmarkStart" | b"w:bookmarkEnd")
                    | (true, b"w:rPr" | b"w:lastRenderedPageBreak") => {}
                    (false, b"w:r") if open => {
                        in_run = true;
                        continue;
                    }
                    (true, b"w:br") if attr_val(&tag, "w:type").as_deref() == Some("page") => {
                        has_page_break = true;
                    }
                    _ => break,
                }
                if open {
                    reader.read_to_end(tag.name()).map_err(|e| e.to_string())?;
                }
            }
            Event::End(tag) if in_run && tag.name().as_ref() == b"w:r" => {
                if has_page_break {
                    offset = reader.buffer_position() as usize;
                }
                in_run = false;
                has_page_break = false;
            }
            _ => break,
        }
    }
    if has_page_break {
        return Err(
            "标题分页符与文字位于同一文本片段，无法安全定位目录书签，请将分页符单独放置".into(),
        );
    }
    Ok(offset)
}

/// Measure all live destinations against the sections of the assembled
/// document. A retained heading may precede the editable section's restart,
/// and a suffix can continue a restart introduced by the new body.
pub(super) fn linked_origins(
    xml: &[u8],
    targets: &BTreeMap<usize, String>,
    mut rows: impl Iterator<Item = (String, usize)>,
    mut origins: Option<&mut BTreeMap<usize, String>>,
) -> Result<Vec<LinkedPage>, String> {
    let existing: HashSet<_> = if origins.is_some() {
        super::bookmarks_package::collect_existing_bookmark_names(xml)?
            .into_iter()
            .map(|name| name.to_ascii_lowercase())
            .collect()
    } else {
        HashSet::new()
    };
    let body = split_direct_children(std::str::from_utf8(xml).map_err(|e| e.to_string())?)?
        .children
        .into_iter()
        .find(|(tag, _)| tag == "body")
        .ok_or("缺少正文")?
        .1;
    let mut children = split_direct_children(&body)?.children;
    let (_, last) = children
        .pop()
        .filter(|(tag, _)| tag == "sectPr")
        .ok_or("缺少文末分节")?;
    let blocks = children.into_iter().map(|(_, xml)| xml).collect::<Vec<_>>();
    let mut pending = targets.iter().peekable();
    let mut pages = Vec::with_capacity(targets.len());
    let mut starts_after_break = BTreeMap::new();
    scan_sections(&blocks, &last, |end, location, printed_start, format| {
        while pending.peek().is_some_and(|(index, _)| **index <= end) {
            let (_, destination) = pending.next().ok_or("目录引用顺序无效")?;
            if format == PageFormat::Unsupported {
                return Err(
                    "目录标题所在分节的页码格式不受支持，请使用阿拉伯数字或大小写罗马数字".into(),
                );
            }
            let physical_origin = match (location, origins.as_deref_mut()) {
                (_, None) | (SectionStart::Document, _) => None,
                (SectionStart::Direct(child), Some(origins)) => {
                    // A restart can govern many rows, including later
                    // sections. Inspect its first paragraph only once.
                    let shifted = match starts_after_break.entry(child) {
                        std::collections::btree_map::Entry::Occupied(e) => *e.get(),
                        std::collections::btree_map::Entry::Vacant(e) => *e.insert(
                            targets.contains_key(&child)
                                && leading_break_offset(blocks[child].as_bytes())? > 0,
                        ),
                    };
                    let name = match targets.get(&child) {
                        Some(permanent) if !shifted => permanent.clone(),
                        _ => {
                            let marker = block_bookmark_name(&format!("\0toc-origin/{child}"));
                            if existing.contains(&marker) {
                                return Err("目录分节定位书签冲突".into());
                            }
                            origins.entry(child).or_insert(marker).clone()
                        }
                    };
                    Some(name)
                }
                (SectionStart::Nested | SectionStart::AwaitingBlock, Some(_)) => {
                    return Err("无法安全定位目录页码所在分节的起点".into())
                }
            };
            let (key, estimate) = rows.next().ok_or("目录目标数量不匹配")?;
            pages.push(LinkedPage {
                key,
                native_prefix: None,
                estimate,
                destination: destination.clone(),
                printed_start,
                physical_origin,
                format,
            });
        }
        Ok(())
    })?;
    if pending.next().is_some() || rows.next().is_some() {
        return Err("目录目标数量不匹配".into());
    }
    Ok(pages)
}

pub(super) fn measure_origin<'a>(
    plan: &SlotAssemblyPlan,
    probe: Option<&'a OnceLock<NativeTocOrigin>>,
) -> Result<Option<(usize, &'a str)>, String> {
    let Some(probe) = probe else {
        return Ok(None);
    };
    let first = plan.section_sect_prs.first().ok_or("缺少正文分节")?;
    let origin = resolve_origin(&plan.prefix_elements, first)?;
    probe.set(origin).map_err(|_| "重复测量目录页码起点")?;
    match probe.get() {
        Some(NativeTocOrigin::Retained {
            child, bookmark, ..
        }) => Ok(Some((*child, bookmark))),
        _ => Ok(None),
    }
}

#[cfg(test)]
#[path = "toc_origin_tests.rs"]
mod tests;
