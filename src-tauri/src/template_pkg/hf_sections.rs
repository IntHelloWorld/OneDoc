use super::body_regions::{inspect_raw_body_child, parse_raw_body_children, SlotExtractionRequest};
use super::sect_pr_preserve::parse_sect_pr_meta;
use super::{sanitizer::source_docx_zip_limits, SanitizedDotxShell, SanitizedRel};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{
    resolve_ooxml_target, validate_archive_entry_count, validate_archive_entry_size,
    validate_zip_entry_path,
};
use crate::models::{HfKind, HfSectionScope, StudioZoneSelection};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[path = "hf_lock.rs"]
mod hf_lock;
pub use hf_lock::inspect_hf_field_rewrite_lock;
pub(crate) use hf_lock::{inspect_hf_field_rewrite_lock_detailed, HfLockInspection};

#[derive(Debug, Clone, Default)]
pub(crate) struct ShellSourceContext {
    pub(crate) hf_scopes: Vec<HfSectionScope>,
    pub(crate) prefix_top_odps: Vec<Option<String>>,
    pub(crate) suffix_top_odps: Vec<Option<String>>,
}

#[derive(Debug, Clone)]
struct RawSectionDef {
    sect_pr_xml: String,
    first_odp: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct HfSlotKey {
    zone: &'static str,
    kind: HfKind,
}

fn read_zip_text_entry_optional(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    entry_name: &str,
    max_entry_bytes: u64,
) -> Result<Option<String>, String> {
    validate_zip_entry_path(entry_name)?;
    let file = match archive.by_name(entry_name) {
        Ok(f) => f,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(e) => return Err(format!("读取源文档条目 {entry_name} 失败: {e}")),
    };
    validate_archive_entry_size(
        entry_name,
        file.size(),
        "源文档",
        "声明解压大小",
        max_entry_bytes,
    )?;
    let mut limited = file.take(max_entry_bytes.saturating_add(1));
    let mut buf = Vec::new();
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("解压源文档条目 {entry_name} 失败: {e}"))?;
    validate_archive_entry_size(
        entry_name,
        buf.len() as u64,
        "源文档",
        "实际解压大小",
        max_entry_bytes,
    )?;
    let text = String::from_utf8(buf)
        .map_err(|e| format!("源文档条目 {entry_name} 不是有效 UTF-8: {e}"))?;
    Ok(Some(text))
}

fn parse_doc_rels_xml(rels_xml: &str) -> Vec<SanitizedRel> {
    let mut rels = Vec::new();
    let mut reader = Reader::from_str(rels_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Relationship" {
                    let id = attr_val(e, "Id").unwrap_or_default();
                    let rel_type = attr_val(e, "Type").unwrap_or_default();
                    let target = attr_val(e, "Target").unwrap_or_default();
                    if !id.is_empty() && !target.is_empty() {
                        rels.push(SanitizedRel {
                            id,
                            rel_type,
                            target,
                        });
                    }
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
        buf.clear();
    }
    rels
}

fn parse_even_and_odd_headers(settings_xml: Option<&str>) -> bool {
    let Some(xml) = settings_xml else {
        return false;
    };
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"evenAndOddHeaders" {
                    let enabled = attr_val(e, "w:val")
                        .map(|v| {
                            !matches!(
                                v.trim().to_ascii_lowercase().as_str(),
                                "0" | "false" | "off"
                            )
                        })
                        .unwrap_or(true);
                    return enabled;
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
        buf.clear();
    }
    false
}

fn hf_kind_label(kind: HfKind) -> &'static str {
    match kind {
        HfKind::Default => "常规页",
        HfKind::First => "首页",
        HfKind::Even => "偶数页",
    }
}

fn format_sync_sections_range(indices: &[usize]) -> String {
    if indices.is_empty() {
        return String::new();
    }
    let mut sorted: Vec<usize> = indices.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut parts: Vec<String> = Vec::new();
    let mut start = sorted[0];
    let mut end = sorted[0];
    for &idx in sorted.iter().skip(1) {
        if idx == end + 1 {
            end = idx;
        } else {
            parts.push(if start == end {
                start.to_string()
            } else {
                format!("{start}–{end}")
            });
            start = idx;
            end = idx;
        }
    }
    parts.push(if start == end {
        start.to_string()
    } else {
        format!("{start}–{end}")
    });
    parts.join("、")
}

fn format_hf_scope_label(
    section_index: usize,
    kind: HfKind,
    link_to_previous: bool,
    sync_section_indices: &[usize],
) -> String {
    let range = format_sync_sections_range(sync_section_indices);
    if link_to_previous {
        if sync_section_indices.len() > 1 {
            match kind {
                HfKind::Default => {
                    format!("第 {section_index} 节 沿用上节（修改将同步第 {range} 节）")
                }
                HfKind::First | HfKind::Even => format!(
                    "第 {section_index} 节 {} 沿用上节（修改将同步第 {range} 节）",
                    hf_kind_label(kind)
                ),
            }
        } else {
            match kind {
                HfKind::Default => format!("第 {section_index} 节 沿用上节"),
                HfKind::First | HfKind::Even => {
                    format!("第 {section_index} 节 {} 沿用上节", hf_kind_label(kind))
                }
            }
        }
    } else if sync_section_indices.len() > 1 {
        format!(
            "第 {section_index} 节 {}（修改将同步第 {range} 节）",
            hf_kind_label(kind)
        )
    } else {
        format!("第 {section_index} 节 {}", hf_kind_label(kind))
    }
}

fn build_slot_request(zone_selection: Option<&StudioZoneSelection>) -> SlotExtractionRequest {
    match zone_selection {
        None | Some(StudioZoneSelection::AutoCompat) => SlotExtractionRequest::AutoCompat,
        Some(StudioZoneSelection::AutoStrict) => SlotExtractionRequest::AutoStrict,
        Some(StudioZoneSelection::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        }) => SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: *start_child_idx,
            end_child_idx_exclusive: *end_child_idx_exclusive,
            excluded_ranges: excluded_ranges.clone(),
        },
        Some(StudioZoneSelection::StyleOnly) => SlotExtractionRequest::StyleOnly,
    }
}

fn collect_inline_sect_prs_from_fragment(fragment_xml: &str) -> Vec<String> {
    let mut wrapped = String::with_capacity(fragment_xml.len() + 32);
    wrapped.push_str("<w:document><w:body>");
    wrapped.push_str(fragment_xml);
    wrapped.push_str("</w:body></w:document>");
    let Ok((_, _, raw_children, _)) = parse_raw_body_children(&wrapped) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (local, raw) in raw_children {
        if let Ok(info) = inspect_raw_body_child(&local, raw) {
            out.extend(info.inline_sect_prs);
        }
    }
    out
}

fn collect_shell_sections_fallback(shell: &SanitizedDotxShell) -> Vec<RawSectionDef> {
    let mut list: Vec<RawSectionDef> = Vec::new();
    for sect in collect_inline_sect_prs_from_fragment(&shell.prefix_xml) {
        list.push(RawSectionDef {
            sect_pr_xml: sect,
            first_odp: None,
        });
    }
    let prefix_count = list.len();
    let suffix_sects = collect_inline_sect_prs_from_fragment(&shell.suffix_xml);
    let slot_distinct = !shell.slot_sect_pr_xml.trim().is_empty()
        && (!suffix_sects.is_empty()
            || !shell.suffix_xml.trim().is_empty()
            || shell.slot_had_inline_sect_pr
            || (prefix_count == 0 && shell.slot_sect_pr_xml.trim() != shell.sect_pr_xml.trim()));
    if slot_distinct {
        list.push(RawSectionDef {
            sect_pr_xml: shell.slot_sect_pr_xml.clone(),
            first_odp: None,
        });
    }
    for sect in suffix_sects {
        list.push(RawSectionDef {
            sect_pr_xml: sect,
            first_odp: None,
        });
    }
    if !shell.sect_pr_xml.trim().is_empty() {
        list.push(RawSectionDef {
            sect_pr_xml: shell.sect_pr_xml.clone(),
            first_odp: None,
        });
    } else if list.is_empty() {
        list.push(RawSectionDef {
            sect_pr_xml: "<w:sectPr/>".to_string(),
            first_odp: None,
        });
    }
    list
}

struct SourceSectionScan {
    sections: Vec<RawSectionDef>,
    prefix_top_odps: Vec<Option<String>>,
    suffix_top_odps: Vec<Option<String>>,
    even_odd: bool,
}

fn resolve_sections_and_top_odps_from_source(
    source_bytes: &[u8],
    zone_selection: Option<&StudioZoneSelection>,
) -> Result<SourceSectionScan, String> {
    let limits = source_docx_zip_limits();
    let mut archive = ZipArchive::new(Cursor::new(source_bytes))
        .map_err(|e| format!("打开源 .docx 失败: {e}"))?;
    validate_archive_entry_count(archive.len(), "源文档", limits.max_entries)?;

    let doc_xml =
        read_zip_text_entry_optional(&mut archive, "word/document.xml", limits.max_entry_bytes)?
            .ok_or_else(|| "源文档缺少 word/document.xml".to_string())?;
    let settings_xml =
        read_zip_text_entry_optional(&mut archive, "word/settings.xml", limits.max_entry_bytes)?;
    let even_odd = parse_even_and_odd_headers(settings_xml.as_deref());

    let (_, _, raw_children, trailing_opt) = parse_raw_body_children(&doc_xml)?;
    let mut infos = Vec::with_capacity(raw_children.len());
    let mut child_odps: Vec<Option<String>> = Vec::with_capacity(raw_children.len());
    let mut top_level_p_tbl_idx = 0usize;

    for (local, raw) in raw_children {
        if local == "p" || local == "tbl" {
            child_odps.push(Some(format!("odp{top_level_p_tbl_idx}")));
            top_level_p_tbl_idx += 1;
        } else {
            child_odps.push(None);
        }
        infos.push(inspect_raw_body_child(&local, raw)?);
    }

    let mut sections: Vec<RawSectionDef> = Vec::new();
    let mut current_first_odp: Option<String> = None;
    for (idx, info) in infos.iter().enumerate() {
        if current_first_odp.is_none() {
            current_first_odp = child_odps[idx].clone();
        }
        if !info.inline_sect_prs.is_empty() {
            for (sect_pos, sect_xml) in info.inline_sect_prs.iter().enumerate() {
                sections.push(RawSectionDef {
                    sect_pr_xml: sect_xml.clone(),
                    first_odp: if sect_pos == 0 {
                        current_first_odp.take()
                    } else {
                        None
                    },
                });
            }
            if info.ends_with_inline_sect_pr.is_some() {
                current_first_odp = None;
            }
        }
    }
    if let Some(trailing) = trailing_opt {
        sections.push(RawSectionDef {
            sect_pr_xml: trailing,
            first_odp: current_first_odp.take(),
        });
    } else if sections.is_empty() {
        sections.push(RawSectionDef {
            sect_pr_xml: "<w:sectPr/>".to_string(),
            first_odp: current_first_odp.take(),
        });
    }

    let slot_mode = build_slot_request(zone_selection);
    let slot_hits: Vec<usize> = infos
        .iter()
        .enumerate()
        .filter_map(|(idx, info)| {
            if info.is_od_body_sdt || info.is_standalone_body_placeholder {
                Some(idx)
            } else {
                None
            }
        })
        .collect();
    let (slot_start, slot_end, is_excluded) = match slot_mode {
        SlotExtractionRequest::StyleOnly => {
            return Ok(SourceSectionScan {
                sections,
                prefix_top_odps: Vec::new(),
                suffix_top_odps: Vec::new(),
                even_odd,
            });
        }
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        } => {
            if start_child_idx >= end_child_idx_exclusive || end_child_idx_exclusive > infos.len() {
                return Ok(SourceSectionScan {
                    sections,
                    prefix_top_odps: Vec::new(),
                    suffix_top_odps: Vec::new(),
                    even_odd,
                });
            }
            let mut excluded = vec![false; infos.len()];
            for r in excluded_ranges {
                if r.end_child_idx_exclusive <= infos.len() {
                    for flag in &mut excluded[r.start_child_idx..r.end_child_idx_exclusive] {
                        *flag = true;
                    }
                }
            }
            (start_child_idx, end_child_idx_exclusive, excluded)
        }
        SlotExtractionRequest::AutoCompat | SlotExtractionRequest::AutoStrict => {
            if let Some(&idx) = slot_hits.first() {
                (idx, idx + 1, vec![false; infos.len()])
            } else {
                return Ok(SourceSectionScan {
                    sections,
                    prefix_top_odps: Vec::new(),
                    suffix_top_odps: Vec::new(),
                    even_odd,
                });
            }
        }
    };

    let mut prefix_top_odps = Vec::new();
    let mut kept_has_unclosed = false;
    for idx in 0..slot_start {
        let info = &infos[idx];
        if !is_excluded[idx] {
            if info.local_root == "p" || info.local_root == "tbl" {
                prefix_top_odps.push(child_odps[idx].clone());
            }
            kept_has_unclosed = info.ends_with_inline_sect_pr.is_none();
        } else if !info.inline_sect_prs.is_empty() && kept_has_unclosed {
            prefix_top_odps.push(None);
            kept_has_unclosed = false;
        }
    }

    let mut suffix_top_odps = Vec::new();
    if let Some(last_kept) = (slot_end..infos.len()).rev().find(|&idx| !is_excluded[idx]) {
        let slot_ends_with_inline_sect_pr = infos[slot_start..slot_end]
            .last()
            .is_some_and(|c| c.ends_with_inline_sect_pr.is_some());
        let mut s_unclosed = !slot_ends_with_inline_sect_pr;
        for (idx, info) in infos.iter().enumerate().skip(slot_end) {
            if !is_excluded[idx] {
                if info.local_root == "p" || info.local_root == "tbl" {
                    suffix_top_odps.push(child_odps[idx].clone());
                }
                s_unclosed = info.ends_with_inline_sect_pr.is_none();
            } else if !info.inline_sect_prs.is_empty() && idx < last_kept && s_unclosed {
                suffix_top_odps.push(None);
                s_unclosed = false;
            }
        }
    }

    Ok(SourceSectionScan {
        sections,
        prefix_top_odps,
        suffix_top_odps,
        even_odd,
    })
}

fn read_source_doc_rels_and_settings(source_bytes: &[u8]) -> (Option<Vec<SanitizedRel>>, bool) {
    let limits = source_docx_zip_limits();
    let Ok(mut archive) = ZipArchive::new(Cursor::new(source_bytes)) else {
        return (None, false);
    };
    let rels = read_zip_text_entry_optional(
        &mut archive,
        "word/_rels/document.xml.rels",
        limits.max_entry_bytes,
    )
    .ok()
    .flatten()
    .map(|xml| parse_doc_rels_xml(&xml));
    let even_odd =
        read_zip_text_entry_optional(&mut archive, "word/settings.xml", limits.max_entry_bytes)
            .ok()
            .flatten()
            .is_some_and(|xml| parse_even_and_odd_headers(Some(&xml)));
    (rels, even_odd)
}

fn build_hf_scopes(
    shell: &SanitizedDotxShell,
    sections: &[RawSectionDef],
    rels: &[SanitizedRel],
    even_odd_setting: bool,
    lock_info: &HfLockInspection,
) -> Vec<HfSectionScope> {
    let mut rel_map: HashMap<&str, String> = HashMap::new();
    for rel in rels {
        if let Some(resolved) = resolve_ooxml_target("word", &rel.target) {
            rel_map.insert(rel.id.as_str(), resolved);
        }
    }

    let metas: Vec<_> = sections
        .iter()
        .map(|sec| parse_sect_pr_meta(&sec.sect_pr_xml))
        .collect();
    let even_odd_active = even_odd_setting
        || metas.iter().any(|m| {
            m.hf_refs.contains_key(&(true, "even".to_string()))
                || m.hf_refs.contains_key(&(false, "even".to_string()))
        });

    #[derive(Clone)]
    struct PendingScope {
        section_index: usize,
        part: String,
        zone: &'static str,
        kind: HfKind,
        link_to_previous: bool,
        anchor_block_id: Option<String>,
    }

    let mut active_prev: BTreeMap<HfSlotKey, String> = BTreeMap::new();
    let mut pending: Vec<PendingScope> = Vec::new();
    let mut covered_parts: BTreeSet<String> = BTreeSet::new();

    for (idx, sec) in sections.iter().enumerate() {
        let section_index = idx + 1;
        let meta = &metas[idx];
        for (zone, is_hdr, store) in [
            ("header", true, &shell.headers),
            ("footer", false, &shell.footers),
        ] {
            let kinds = [
                (HfKind::Default, "default", true),
                (
                    HfKind::First,
                    "first",
                    meta.has_title_pg || meta.hf_refs.contains_key(&(is_hdr, "first".to_string())),
                ),
                (HfKind::Even, "even", even_odd_active),
            ];
            for (kind, kind_str, active_for_section) in kinds {
                let key = HfSlotKey { zone, kind };
                let explicit_part = meta
                    .hf_refs
                    .get(&(is_hdr, kind_str.to_string()))
                    .and_then(|rid| rel_map.get(rid.as_str()))
                    .filter(|p| store.contains_key(*p))
                    .cloned();

                let (resolved_part, link_to_previous) = if let Some(part) = explicit_part {
                    active_prev.insert(key, part.clone());
                    (Some(part), false)
                } else if section_index > 1 && active_for_section {
                    (active_prev.get(&key).cloned(), true)
                } else {
                    (None, false)
                };

                if active_for_section {
                    if let Some(part) = resolved_part {
                        covered_parts.insert(part.clone());
                        pending.push(PendingScope {
                            section_index,
                            part,
                            zone,
                            kind,
                            link_to_previous,
                            anchor_block_id: sec.first_odp.clone(),
                        });
                    }
                }
            }
        }
    }

    let fallback_anchor = sections.first().and_then(|sec| sec.first_odp.clone());
    for (zone, store) in [("header", &shell.headers), ("footer", &shell.footers)] {
        for part in store.keys() {
            if !covered_parts.contains(part) {
                pending.push(PendingScope {
                    section_index: 1,
                    part: part.clone(),
                    zone,
                    kind: HfKind::Default,
                    link_to_previous: false,
                    anchor_block_id: fallback_anchor.clone(),
                });
            }
        }
    }

    let mut part_sections: BTreeMap<(String, String), Vec<usize>> = BTreeMap::new();
    for item in &pending {
        part_sections
            .entry((item.zone.to_string(), item.part.clone()))
            .or_default()
            .push(item.section_index);
    }
    for list in part_sections.values_mut() {
        list.sort_unstable();
        list.dedup();
    }

    pending
        .into_iter()
        .map(|item| {
            let sync_section_indices = part_sections
                .get(&(item.zone.to_string(), item.part.clone()))
                .cloned()
                .unwrap_or_else(|| vec![item.section_index]);
            let scope_label = format_hf_scope_label(
                item.section_index,
                item.kind,
                item.link_to_previous,
                &sync_section_indices,
            );
            let reasons = lock_info
                .part_reasons
                .get(&item.part)
                .cloned()
                .unwrap_or_default();
            HfSectionScope {
                section_index: item.section_index,
                part: item.part,
                zone: item.zone.to_string(),
                header_footer_kind: item.kind,
                scope_label,
                link_to_previous: item.link_to_previous,
                sync_section_indices,
                locked: !reasons.is_empty(),
                lock_reasons: reasons,
                anchor_block_id: item.anchor_block_id,
            }
        })
        .collect()
}

pub(crate) fn build_shell_source_context(
    shell: &SanitizedDotxShell,
    source_bytes: Option<&[u8]>,
    zone_selection: Option<&StudioZoneSelection>,
    lock_info: &HfLockInspection,
) -> ShellSourceContext {
    if let Some(bytes) = source_bytes {
        if let Ok(scan) = resolve_sections_and_top_odps_from_source(bytes, zone_selection) {
            let (source_rels_opt, rels_even_odd) = read_source_doc_rels_and_settings(bytes);
            let even_odd = scan.even_odd
                || rels_even_odd
                || parse_even_and_odd_headers(shell.settings_xml.as_deref());
            let rels = source_rels_opt.unwrap_or_else(|| shell.doc_rels.clone());
            let hf_scopes = build_hf_scopes(shell, &scan.sections, &rels, even_odd, lock_info);
            return ShellSourceContext {
                hf_scopes,
                prefix_top_odps: scan.prefix_top_odps,
                suffix_top_odps: scan.suffix_top_odps,
            };
        }
    }

    let sections = collect_shell_sections_fallback(shell);
    let even_odd = parse_even_and_odd_headers(shell.settings_xml.as_deref());
    let hf_scopes = build_hf_scopes(shell, &sections, &shell.doc_rels, even_odd, lock_info);
    ShellSourceContext {
        hf_scopes,
        prefix_top_odps: Vec::new(),
        suffix_top_odps: Vec::new(),
    }
}
