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
    pub(crate) estimate: usize,
    pub(crate) destination: String,
    pub(crate) printed_start: u32,
    pub(crate) physical_origin: Option<String>,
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

fn printed_start(sect_pr: &str) -> Result<Option<u32>, String> {
    // Only the current, direct pgNumType counts. A tracked section revision can
    // also contain a pgNumType describing an older, inactive restart.
    for (name, xml) in split_direct_children(sect_pr)?.children {
        if name == "pgNumType" {
            let mut reader = Reader::from_str(&xml);
            reader.config_mut().trim_text(true);
            let (Event::Start(tag) | Event::Empty(tag)) =
                reader.read_event().map_err(|e| e.to_string())?
            else {
                return Err("无法读取分节页码设置".to_string());
            };
            return attr_val(&tag, "w:start")
                .map(|s| {
                    s.trim()
                        .parse()
                        .map_err(|_| "无效的分节起始页码".to_string())
                })
                .transpose();
        }
    }
    Ok(None)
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
    mut end_section: impl FnMut(usize, SectionStart, u32) -> Result<(), String>,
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
                    if let Some(start) =
                        printed_start(&xml[pos..reader.buffer_position() as usize])?
                    {
                        restart = (current, start);
                    }
                    end_section(child, restart.0, restart.1)?;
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
    if let Some(start) = printed_start(slot)? {
        restart = (current, start);
    }
    end_section(prefix.len(), restart.0, restart.1)?;
    Ok(restart)
}

fn resolve_origin(prefix: &[String], slot: &str) -> Result<NativeTocOrigin, String> {
    let (at, start) = scan_sections(prefix, slot, |_, _, _| Ok(()))?;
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

/// Measure all live destinations against the sections of the assembled
/// document. A retained heading may precede the editable section's restart,
/// and a suffix can continue a restart introduced by the new body.
pub(super) fn linked_origins(
    xml: &[u8],
    targets: &BTreeMap<usize, String>,
    mut rows: impl Iterator<Item = (String, usize)>,
    origins: &mut BTreeMap<usize, String>,
) -> Result<NativeTocOrigin, String> {
    let existing: HashSet<_> = super::bookmarks_package::collect_existing_bookmark_names(xml)?
        .into_iter()
        .map(|name| name.to_ascii_lowercase())
        .collect();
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
    scan_sections(&blocks, &last, |end, location, printed_start| {
        while pending.peek().is_some_and(|(index, _)| **index <= end) {
            let (_, destination) = pending.next().ok_or("目录引用顺序无效")?;
            let physical_origin = match location {
                SectionStart::Document => None,
                SectionStart::Direct(child) => {
                    let name = match targets.get(&child) {
                        Some(permanent) => permanent.clone(),
                        None => {
                            let marker = block_bookmark_name(&format!("\0toc-origin/{child}"));
                            if existing.contains(&marker) {
                                return Err("目录分节定位书签冲突".into());
                            }
                            origins.entry(child).or_insert(marker).clone()
                        }
                    };
                    Some(name)
                }
                SectionStart::Nested | SectionStart::AwaitingBlock => {
                    return Err("无法安全定位目录页码所在分节的起点".into())
                }
            };
            let (key, estimate) = rows.next().ok_or("目录目标数量不匹配")?;
            pages.push(LinkedPage {
                key,
                estimate,
                destination: destination.clone(),
                printed_start,
                physical_origin,
            });
        }
        Ok(())
    })?;
    if pending.next().is_some() || rows.next().is_some() {
        return Err("目录目标数量不匹配".into());
    }
    Ok(NativeTocOrigin::Linked(pages))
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
