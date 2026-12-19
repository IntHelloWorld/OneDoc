use super::bookmarks::block_bookmark_name;
use super::ooxml_patch::split_direct_children;
use super::slot_plan::SlotAssemblyPlan;
use crate::common::xml::{attr_val, local_name_bytes};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::sync::OnceLock;

/// Physical location of the last printed-page restart governing the first editable section.
/// This is private to one TOC measurement. It never becomes template metadata or a field hint.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NativeTocOrigin {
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

fn resolve_origin(prefix: &[String], slot: &str) -> Result<NativeTocOrigin, String> {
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
    let (at, start) = restart;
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
