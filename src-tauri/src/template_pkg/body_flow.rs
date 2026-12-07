use super::super::bookmark_prune::BookmarkRefScan;
use super::super::xml_sanitize::collect_unescaped_attrs;
use super::{
    extract_sect_pr_type, write_event_to, BodyChildInfo, BodyZone, ExtractedBodyRegions, FldMarker,
};
use crate::common::xml::local_name_str;
use crate::models::{TemplateSlotFlowMode, TemplateSlotKind, TemplateSlotMeta};
use quick_xml::events::Event;
use quick_xml::{Reader, Writer};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

pub(in super::super) type RawBodyParsed = (
    Vec<(String, String)>,
    Vec<(String, String)>,
    Vec<(String, String)>,
    Option<String>,
);

pub(in super::super) fn parse_raw_body_children(doc_xml: &str) -> Result<RawBodyParsed, String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();
    let mut doc_attrs = Vec::new();
    let mut body_attrs = Vec::new();
    let mut found_document = false;
    let mut in_body = false;
    let mut body_depth = 0usize;

    let mut children: Vec<(String, String)> = Vec::new();
    let mut child_local = String::new();
    let mut child_writer = Writer::new(Cursor::new(Vec::new()));
    let mut trailing_sect_pr: Option<String> = None;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("word/document.xml 解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if !found_document && local == "document" {
                    found_document = true;
                    doc_attrs = collect_unescaped_attrs(e, true);
                } else if found_document && !in_body && local == "body" {
                    in_body = true;
                    body_depth = 0;
                    body_attrs = collect_unescaped_attrs(e, true);
                } else if in_body {
                    if body_depth == 0 {
                        child_local = local;
                        child_writer = Writer::new(Cursor::new(Vec::new()));
                    }
                    write_event_to(&mut child_writer, Event::Start(e.to_owned()))?;
                    body_depth += 1;
                }
            }
            Event::Empty(ref e) if in_body => {
                let local = local_name_str(e.name().as_ref());
                if body_depth == 0 {
                    let mut cw = Writer::new(Cursor::new(Vec::new()));
                    write_event_to(&mut cw, Event::Empty(e.to_owned()))?;
                    let raw = String::from_utf8_lossy(&cw.into_inner().into_inner()).to_string();
                    if local == "sectPr" {
                        trailing_sect_pr = Some(raw);
                    } else {
                        if let Some(prev) = trailing_sect_pr.take() {
                            children.push(("sectPr".to_string(), prev));
                        }
                        children.push((local, raw));
                    }
                } else {
                    write_event_to(&mut child_writer, Event::Empty(e.to_owned()))?;
                }
            }
            Event::End(ref e) if in_body => {
                let local = local_name_str(e.name().as_ref());
                if body_depth == 0 && local == "body" {
                    in_body = false;
                } else {
                    write_event_to(&mut child_writer, Event::End(e.to_owned()))?;
                    body_depth = body_depth.saturating_sub(1);
                    if body_depth == 0 {
                        let raw =
                            String::from_utf8_lossy(child_writer.get_ref().get_ref()).to_string();
                        if child_local == "sectPr" {
                            trailing_sect_pr = Some(raw);
                        } else {
                            if let Some(prev) = trailing_sect_pr.take() {
                                children.push(("sectPr".to_string(), prev));
                            }
                            children.push((std::mem::take(&mut child_local), raw));
                        }
                    }
                }
            }
            other if in_body && body_depth > 0 => {
                write_event_to(&mut child_writer, other.into_owned())?;
            }
            _ => {}
        }
        buf.clear();
    }

    if !found_document {
        return Err("无效的 Word 模板：word/document.xml 缺少 <w:document> 根节点".to_string());
    }
    Ok((doc_attrs, body_attrs, children, trailing_sect_pr))
}

pub(super) fn validate_zone_boundaries(
    infos: &[BodyChildInfo],
    slot_start: usize,
    slot_end: usize,
    prunable_ids: &HashSet<String>,
) -> Result<(HashSet<String>, HashSet<String>), String> {
    let zone_of = |idx: usize| -> BodyZone {
        if idx < slot_start {
            BodyZone::Prefix
        } else if idx < slot_end {
            BodyZone::Slot
        } else {
            BodyZone::Suffix
        }
    };

    let mut starts: Vec<(String, String, BodyZone)> = Vec::new();
    let mut ends_by_id: HashMap<String, Vec<BodyZone>> = HashMap::new();
    let mut fld_stack: Vec<BodyZone> = Vec::new();

    for (idx, info) in infos.iter().enumerate() {
        let z = zone_of(idx);
        if (idx == slot_start || idx == slot_end) && !fld_stack.is_empty() {
            return Err("正文插槽边界切断了跨段落复杂域 (begin/end)，请将插槽移至域外".to_string());
        }
        for marker in &info.fld_markers {
            match marker {
                FldMarker::Begin => fld_stack.push(z),
                FldMarker::End => {
                    if let Some(open_zone) = fld_stack.pop() {
                        if open_zone != z {
                            return Err(
                                "正文插槽边界切断了跨段落复杂域 (begin/end)，请将插槽移至域外"
                                    .to_string(),
                            );
                        }
                    }
                }
            }
        }
        for (id, name) in &info.bookmark_starts {
            starts.push((id.clone(), name.clone(), z));
        }
        for id in &info.bookmark_ends {
            ends_by_id.entry(id.clone()).or_default().push(z);
        }
    }

    let mut removed_body_bookmarks = HashSet::new();
    let mut surviving_bookmarks = HashSet::new();
    for (id, name, s_zone) in starts {
        if prunable_ids.contains(&id) {
            continue;
        }
        if let Some(end_zones) = ends_by_id.get(&id) {
            if end_zones.iter().any(|&ez| ez != s_zone) {
                let label = if name.is_empty() { id } else { name };
                return Err(format!(
                    "正文插槽边界切断了跨区域书签 ({label})，请调整插槽位置或书签范围"
                ));
            }
        }
        if !name.is_empty() {
            if s_zone == BodyZone::Slot {
                removed_body_bookmarks.insert(name);
            } else {
                surviving_bookmarks.insert(name);
            }
        }
    }

    Ok((removed_body_bookmarks, surviving_bookmarks))
}

pub(super) fn detect_prefix_flow(
    infos: &[BodyChildInfo],
    slot_start: usize,
    slot_sect_pr_xml: &str,
) -> Option<TemplateSlotFlowMode> {
    if slot_start == 0 {
        return None;
    }
    let last = &infos[slot_start - 1];
    if let Some(ref prev_sect) = last.ends_with_inline_sect_pr {
        let next_type = extract_sect_pr_type(slot_sect_pr_xml);
        if next_type.as_deref() == Some("continuous")
            || (next_type.is_none()
                && extract_sect_pr_type(prev_sect).as_deref() == Some("continuous"))
        {
            return Some(TemplateSlotFlowMode::InlineFlow);
        }
        return Some(TemplateSlotFlowMode::IndependentPage);
    }
    if last.ends_with_page_break || infos[slot_start].starts_with_page_break {
        return Some(TemplateSlotFlowMode::IndependentPage);
    }
    Some(TemplateSlotFlowMode::InlineFlow)
}

pub(super) fn detect_suffix_flow(
    infos: &[BodyChildInfo],
    slot_start: usize,
    slot_end: usize,
    trailing_sect_pr_xml: &str,
) -> Option<TemplateSlotFlowMode> {
    if slot_end >= infos.len() {
        return None;
    }
    let first_suffix = &infos[slot_end];
    if first_suffix.starts_with_page_break {
        return Some(TemplateSlotFlowMode::IndependentPage);
    }
    let slot_ends_section = infos[slot_start..slot_end]
        .iter()
        .any(|c| c.ends_with_inline_sect_pr.is_some());
    if slot_ends_section || first_suffix.is_pure_sect_break_para {
        let next_sect = infos[slot_end + 1..]
            .iter()
            .find_map(|c| c.inline_sect_prs.first())
            .map(String::as_str)
            .unwrap_or(trailing_sect_pr_xml);
        let next_type = extract_sect_pr_type(next_sect);
        if next_type.as_deref() == Some("continuous")
            || (next_type.is_none()
                && first_suffix
                    .ends_with_inline_sect_pr
                    .as_deref()
                    .and_then(extract_sect_pr_type)
                    .as_deref()
                    == Some("continuous"))
        {
            return Some(TemplateSlotFlowMode::InlineFlow);
        }
        return Some(TemplateSlotFlowMode::IndependentPage);
    }
    Some(TemplateSlotFlowMode::InlineFlow)
}

pub(super) fn style_only_regions(
    doc_root_attrs: Vec<(String, String)>,
    body_attrs: Vec<(String, String)>,
    trailing_sect_pr_xml: String,
    bookmark_ref_scan: BookmarkRefScan,
) -> ExtractedBodyRegions {
    ExtractedBodyRegions {
        doc_root_attrs,
        body_attrs,
        prefix_xml: String::new(),
        suffix_xml: String::new(),
        slot_sect_pr_xml: trailing_sect_pr_xml.clone(),
        trailing_sect_pr_xml,
        slot_had_inline_sect_pr: false,
        slot_meta: TemplateSlotMeta {
            kind: TemplateSlotKind::StyleOnly,
            prefix_flow: None,
            suffix_flow: None,
            has_prefix: false,
            has_suffix: false,
            slot_section_index: 0,
        },
        removed_body_bookmarks: HashSet::new(),
        surviving_bookmarks: HashSet::new(),
        prunable_doc_bookmarks: HashSet::new(),
        bookmark_ref_scan,
    }
}
