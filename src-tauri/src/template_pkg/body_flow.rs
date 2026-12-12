use super::super::bookmark_prune::BookmarkRefScan;
use super::super::xml_sanitize::collect_unescaped_attrs;
use super::{
    extract_sect_pr_type, write_event_to, BodyChildInfo, BodyZone, ExtractedBodyRegions, FldMarker,
};
use crate::common::xml::{attr_val, local_name_bytes, local_name_str};
use crate::models::{TemplateSlotFlowMode, TemplateSlotKind, TemplateSlotMeta};
use quick_xml::events::Event;
use quick_xml::{Reader, Writer};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

pub(super) struct PrefixBuildOutcome {
    pub(super) prefix_xml: String,
    pub(super) has_prefix: bool,
    pub(super) section_count: usize,
    pub(super) pending_hf_sources: Vec<String>,
    pub(super) effective_last_sect_pr: Option<String>,
}

pub(super) struct SuffixBuildOutcome {
    pub(super) suffix_xml: String,
    pub(super) has_suffix: bool,
    pub(super) trailing_sect_pr_xml: String,
    pub(super) first_break_sect_pr: Option<String>,
}

fn parse_sect_pr_hf_refs(sect_pr_xml: &str) -> Vec<((bool, String), String)> {
    let mut reader = Reader::from_str(sect_pr_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut cur_key: Option<(bool, String)> = None;
    let mut cur_start: Option<usize> = None;
    let mut refs = Vec::new();

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event_into(&mut buf) {
            Ok(ev) => ev,
            Err(_) => break,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if depth == 1 && (local == b"headerReference" || local == b"footerReference") {
                    let is_hdr = local == b"headerReference";
                    let hf_type = attr_val(e, "w:type")
                        .unwrap_or_else(|| "default".to_string())
                        .trim()
                        .to_ascii_lowercase();
                    cur_key = Some((is_hdr, hf_type));
                    cur_start = Some(pos_before);
                }
                depth += 1;
            }
            Event::Empty(ref e) => {
                if depth == 1 {
                    let qn = e.name();
                    let local = local_name_bytes(qn.as_ref());
                    if local == b"headerReference" || local == b"footerReference" {
                        let is_hdr = local == b"headerReference";
                        let hf_type = attr_val(e, "w:type")
                            .unwrap_or_else(|| "default".to_string())
                            .trim()
                            .to_ascii_lowercase();
                        refs.push((
                            (is_hdr, hf_type),
                            sect_pr_xml[pos_before..pos_after].to_string(),
                        ));
                    }
                }
            }
            Event::End(_) => {
                if depth == 2 {
                    if let (Some(k), Some(s)) = (cur_key.take(), cur_start.take()) {
                        refs.push((k, sect_pr_xml[s..pos_after].to_string()));
                    }
                }
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
        buf.clear();
    }
    refs
}

pub(super) fn propagate_hf_into_sect_pr(
    target_sect_pr: &str,
    pending_sources: &[String],
) -> String {
    if pending_sources.is_empty() {
        return target_sect_pr.to_string();
    }
    let mut inherited_map: HashMap<(bool, String), String> = HashMap::new();
    let mut ordered_keys: Vec<(bool, String)> = Vec::new();
    for src in pending_sources {
        for (key, tag_xml) in parse_sect_pr_hf_refs(src) {
            if !inherited_map.contains_key(&key) {
                ordered_keys.push(key.clone());
            }
            inherited_map.insert(key, tag_xml);
        }
    }
    if ordered_keys.is_empty() {
        return target_sect_pr.to_string();
    }

    let present_keys: HashSet<(bool, String)> = parse_sect_pr_hf_refs(target_sect_pr)
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    let mut missing = String::new();
    for key in ordered_keys {
        if !present_keys.contains(&key) {
            if let Some(tag) = inherited_map.get(&key) {
                missing.push_str(tag);
            }
        }
    }
    if missing.is_empty() {
        return target_sect_pr.to_string();
    }

    let mut reader = Reader::from_str(target_sect_pr);
    let mut buf = Vec::new();
    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event_into(&mut buf) {
            Ok(ev) => ev,
            Err(_) => break,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) if local_name_bytes(e.name().as_ref()) == b"sectPr" => {
                let mut out = String::with_capacity(target_sect_pr.len() + missing.len());
                out.push_str(&target_sect_pr[..pos_after]);
                out.push_str(&missing);
                out.push_str(&target_sect_pr[pos_after..]);
                return out;
            }
            Event::Empty(ref e) if local_name_bytes(e.name().as_ref()) == b"sectPr" => {
                let open_without_close = target_sect_pr[pos_before..pos_after]
                    .strip_suffix("/>")
                    .unwrap_or(&target_sect_pr[pos_before..pos_after]);
                let mut out = String::with_capacity(target_sect_pr.len() + missing.len() + 16);
                out.push_str(&target_sect_pr[..pos_before]);
                out.push_str(open_without_close);
                out.push('>');
                out.push_str(&missing);
                out.push_str("</w:sectPr>");
                out.push_str(&target_sect_pr[pos_after..]);
                return out;
            }
            _ => {}
        }
        buf.clear();
    }
    target_sect_pr.to_string()
}

fn patch_first_sect_pr_in_element(element_xml: &str, pending_sources: &[String]) -> String {
    if pending_sources.is_empty() {
        return element_xml.to_string();
    }
    let mut reader = Reader::from_str(element_xml);
    let mut buf = Vec::new();
    let mut sect_start: Option<usize> = None;
    let mut sect_depth = 0usize;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event_into(&mut buf) {
            Ok(ev) => ev,
            Err(_) => break,
        };
        let pos_after = reader.buffer_position() as usize;
        let span = match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                if sect_start.is_some() {
                    sect_depth += 1;
                    None
                } else if local_name_bytes(e.name().as_ref()) == b"sectPr" {
                    sect_start = Some(pos_before);
                    sect_depth = 1;
                    None
                } else {
                    None
                }
            }
            Event::Empty(ref e)
                if sect_start.is_none() && local_name_bytes(e.name().as_ref()) == b"sectPr" =>
            {
                Some((pos_before, pos_after))
            }
            Event::End(_) if sect_start.is_some() => {
                sect_depth = sect_depth.saturating_sub(1);
                if sect_depth == 0 {
                    sect_start.take().map(|s| (s, pos_after))
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some((start, end)) = span {
            let patched = propagate_hf_into_sect_pr(&element_xml[start..end], pending_sources);
            let mut out = String::with_capacity(element_xml.len() + patched.len());
            out.push_str(&element_xml[..start]);
            out.push_str(&patched);
            out.push_str(&element_xml[end..]);
            return out;
        }
        buf.clear();
    }
    element_xml.to_string()
}

pub(super) fn build_prefix_zone(
    infos: &[BodyChildInfo],
    slot_start: usize,
    is_excluded: &[bool],
) -> PrefixBuildOutcome {
    let mut chunks: Vec<String> = Vec::new();
    let mut has_prefix = false;
    let mut kept_has_unclosed = false;
    let mut pending_hf: Vec<String> = Vec::new();
    let mut section_count = 0usize;
    let mut effective_last_sect_pr: Option<String> = None;

    for idx in 0..slot_start {
        let info = &infos[idx];
        if !is_excluded[idx] {
            has_prefix = true;
            let patched_xml = if !info.inline_sect_prs.is_empty() && !pending_hf.is_empty() {
                patch_first_sect_pr_in_element(&info.raw_xml, &pending_hf)
            } else {
                info.raw_xml.clone()
            };
            if let Some(ref last_s) = info.ends_with_inline_sect_pr {
                effective_last_sect_pr = Some(
                    if !pending_hf.is_empty() && info.inline_sect_prs.len() == 1 {
                        propagate_hf_into_sect_pr(last_s, &pending_hf)
                    } else {
                        last_s.clone()
                    },
                );
                kept_has_unclosed = false;
            } else {
                effective_last_sect_pr = None;
                kept_has_unclosed = true;
            }
            if !info.inline_sect_prs.is_empty() {
                pending_hf.clear();
            }
            section_count += info.inline_sect_prs.len();
            chunks.push(patched_xml);
        } else if !info.inline_sect_prs.is_empty() {
            let mut iter = info.inline_sect_prs.iter();
            if kept_has_unclosed {
                if let Some(first_s) = iter.next() {
                    let patched = propagate_hf_into_sect_pr(first_s, &pending_hf);
                    pending_hf.clear();
                    chunks.push(format!("<w:p><w:pPr>{patched}</w:pPr></w:p>"));
                    effective_last_sect_pr = Some(patched);
                    section_count += 1;
                    kept_has_unclosed = false;
                }
            }
            for s in iter {
                pending_hf.push(s.clone());
            }
        }
    }

    PrefixBuildOutcome {
        prefix_xml: chunks.concat(),
        has_prefix,
        section_count,
        pending_hf_sources: pending_hf,
        effective_last_sect_pr,
    }
}

pub(super) fn build_suffix_zone(
    infos: &[BodyChildInfo],
    slot_start: usize,
    slot_end: usize,
    is_excluded: &[bool],
    slot_had_inline_sect_pr: bool,
    prefix_pending_hf: &[String],
    initial_trailing_sect_pr: String,
) -> SuffixBuildOutcome {
    let Some(last_kept) = (slot_end..infos.len()).rev().find(|&idx| !is_excluded[idx]) else {
        let slot_inline_sects: Vec<String> = infos[slot_start..slot_end]
            .iter()
            .flat_map(|c| c.inline_sect_prs.iter().cloned())
            .collect();
        let slot_ends_section = infos[slot_start..slot_end]
            .last()
            .and_then(|c| c.ends_with_inline_sect_pr.clone());
        let first_excl_suffix_sect = infos[slot_end..]
            .iter()
            .find_map(|c| c.inline_sect_prs.first().cloned());

        let (base_trailing, inherited_sources) = if slot_end < infos.len() {
            if let Some(slot_close) = slot_ends_section {
                let prior_count = slot_inline_sects.len().saturating_sub(1);
                let mut sources = prefix_pending_hf.to_vec();
                sources.extend(slot_inline_sects.into_iter().take(prior_count));
                (slot_close, sources)
            } else {
                let base = first_excl_suffix_sect.unwrap_or(initial_trailing_sect_pr);
                let mut sources = prefix_pending_hf.to_vec();
                sources.extend(slot_inline_sects);
                (base, sources)
            }
        } else {
            let mut sources = prefix_pending_hf.to_vec();
            sources.extend(slot_inline_sects);
            (initial_trailing_sect_pr, sources)
        };
        let trailing_sect_pr_xml = propagate_hf_into_sect_pr(&base_trailing, &inherited_sources);
        return SuffixBuildOutcome {
            suffix_xml: String::new(),
            has_suffix: false,
            trailing_sect_pr_xml,
            first_break_sect_pr: None,
        };
    };

    let mut chunks: Vec<String> = Vec::new();
    let mut kept_has_unclosed = !slot_had_inline_sect_pr;
    let mut pending_hf = if slot_had_inline_sect_pr {
        Vec::new()
    } else {
        prefix_pending_hf.to_vec()
    };
    let mut trailing_sect_pr = initial_trailing_sect_pr;
    let mut first_break_sect_pr: Option<String> = None;

    for (idx, info) in infos.iter().enumerate().skip(slot_end) {
        if !is_excluded[idx] {
            let patched_xml = if !info.inline_sect_prs.is_empty() && !pending_hf.is_empty() {
                let out = patch_first_sect_pr_in_element(&info.raw_xml, &pending_hf);
                pending_hf.clear();
                out
            } else {
                if !info.inline_sect_prs.is_empty() {
                    pending_hf.clear();
                }
                info.raw_xml.clone()
            };
            kept_has_unclosed = info.ends_with_inline_sect_pr.is_none();
            chunks.push(patched_xml);
        } else if !info.inline_sect_prs.is_empty() {
            let mut iter = info.inline_sect_prs.iter();
            if idx < last_kept {
                if kept_has_unclosed {
                    if let Some(first_s) = iter.next() {
                        let patched = propagate_hf_into_sect_pr(first_s, &pending_hf);
                        pending_hf.clear();
                        if chunks.is_empty() && first_break_sect_pr.is_none() {
                            first_break_sect_pr = Some(patched.clone());
                        }
                        chunks.push(format!("<w:p><w:pPr>{patched}</w:pPr></w:p>"));
                        kept_has_unclosed = false;
                    }
                }
                for s in iter {
                    pending_hf.push(s.clone());
                }
            } else if kept_has_unclosed {
                if let Some(first_s) = iter.next() {
                    trailing_sect_pr = propagate_hf_into_sect_pr(first_s, &pending_hf);
                    pending_hf.clear();
                    kept_has_unclosed = false;
                }
            }
        }
    }
    if kept_has_unclosed && !pending_hf.is_empty() {
        trailing_sect_pr = propagate_hf_into_sect_pr(&trailing_sect_pr, &pending_hf);
    }

    SuffixBuildOutcome {
        suffix_xml: chunks.concat(),
        has_suffix: true,
        trailing_sect_pr_xml: trailing_sect_pr,
        first_break_sect_pr,
    }
}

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
    is_excluded: &[bool],
    prunable_ids: &HashSet<String>,
) -> Result<(HashSet<String>, HashSet<String>), String> {
    let zone_of = |idx: usize| -> BodyZone {
        if idx < slot_start {
            if is_excluded[idx] {
                BodyZone::Excluded
            } else {
                BodyZone::Prefix
            }
        } else if idx < slot_end {
            BodyZone::Slot
        } else if is_excluded[idx] {
            BodyZone::Excluded
        } else {
            BodyZone::Suffix
        }
    };

    let mut starts: Vec<(String, String, BodyZone)> = Vec::new();
    let mut ends_by_id: HashMap<String, Vec<BodyZone>> = HashMap::new();
    let mut fld_stack: Vec<BodyZone> = Vec::new();
    let mut prev_zone: Option<BodyZone> = None;

    for (idx, info) in infos.iter().enumerate() {
        let z = zone_of(idx);
        if prev_zone.is_some_and(|pz| pz != z) && !fld_stack.is_empty() {
            return Err("正文插槽边界切断了跨段落复杂域 (begin/end)，请将插槽移至域外".to_string());
        }
        prev_zone = Some(z);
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
            if matches!(s_zone, BodyZone::Slot | BodyZone::Excluded) {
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
    is_excluded: &[bool],
    effective_last_prefix_sect_pr: Option<&str>,
    slot_sect_pr_xml: &str,
) -> Option<TemplateSlotFlowMode> {
    let last_idx = (0..slot_start).rev().find(|&i| !is_excluded[i])?;
    let last = &infos[last_idx];
    if let Some(prev_sect) = effective_last_prefix_sect_pr {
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
    is_excluded: &[bool],
    first_break_sect_pr: Option<&str>,
    trailing_sect_pr_xml: &str,
) -> Option<TemplateSlotFlowMode> {
    let first_idx = (slot_end..infos.len()).find(|&i| !is_excluded[i])?;
    let first_suffix = &infos[first_idx];
    if first_suffix.starts_with_page_break {
        return Some(TemplateSlotFlowMode::IndependentPage);
    }
    let slot_ends_section = infos[slot_start..slot_end]
        .iter()
        .any(|c| c.ends_with_inline_sect_pr.is_some());
    if slot_ends_section || first_break_sect_pr.is_some() || first_suffix.is_pure_sect_break_para {
        let next_sect = infos[first_idx + 1..]
            .iter()
            .enumerate()
            .filter(|&(off, _)| !is_excluded[first_idx + 1 + off])
            .find_map(|(_, c)| c.inline_sect_prs.first())
            .map(String::as_str)
            .unwrap_or(trailing_sect_pr_xml);
        let next_type = extract_sect_pr_type(next_sect);
        let first_end_sect = first_suffix
            .ends_with_inline_sect_pr
            .as_deref()
            .or(first_break_sect_pr);
        if next_type.as_deref() == Some("continuous")
            || (next_type.is_none()
                && first_end_sect.and_then(extract_sect_pr_type).as_deref() == Some("continuous"))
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
