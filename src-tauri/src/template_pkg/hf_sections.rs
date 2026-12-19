use super::body_regions::{inspect_raw_body_child, parse_raw_body_children, SlotExtractionRequest};
use super::body_structure::{source_positions, SourcePosition};
use super::body_structure_diag::SectionSemanticsPlan;
use super::fixed_zone_walk::is_fixed_root;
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
pub(super) struct ShellSourceContext {
    pub(crate) hf_scopes: Vec<HfSectionScope>,
    pub(super) prefix_positions: Vec<Option<SourcePosition>>,
    pub(super) suffix_positions: Vec<Option<SourcePosition>>,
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

pub(super) fn parse_doc_rels_xml(rels_xml: &str) -> Vec<SanitizedRel> {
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
                    let external = attr_val(e, "TargetMode")
                        .is_some_and(|m| m.eq_ignore_ascii_case("external"));
                    if !id.is_empty() && !target.is_empty() && !external {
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
    prefix_positions: Vec<Option<SourcePosition>>,
    suffix_positions: Vec<Option<SourcePosition>>,
    even_odd: bool,
    rels: Option<Vec<SanitizedRel>>,
}

fn resolve_source_sections(
    source_bytes: &[u8],
    zone_selection: Option<&StudioZoneSelection>,
    has_prefix_toc: bool,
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

    let rels = read_zip_text_entry_optional(
        &mut archive,
        "word/_rels/document.xml.rels",
        limits.max_entry_bytes,
    )?
    .map(|xml| parse_doc_rels_xml(&xml));

    let (_, _, raw_children, trailing_opt) = parse_raw_body_children(&doc_xml)?;
    let infos = raw_children
        .into_iter()
        .map(|(local, raw)| inspect_raw_body_child(&local, raw))
        .collect::<Result<Vec<_>, _>>()?;
    let positions = source_positions(&infos);

    let mut sections: Vec<RawSectionDef> = Vec::new();
    let mut current_first_odp: Option<String> = None;
    for (idx, info) in infos.iter().enumerate() {
        if current_first_odp.is_none() {
            current_first_odp = positions[idx].anchor_block_id.clone();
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

    let slot_mode = zone_selection
        .map(SlotExtractionRequest::from)
        .unwrap_or(SlotExtractionRequest::AutoCompat);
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
                prefix_positions: Vec::new(),
                suffix_positions: Vec::new(),
                even_odd,
                rels,
            });
        }
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        } => {
            if start_child_idx >= end_child_idx_exclusive || end_child_idx_exclusive > infos.len() {
                return Err("正文选区超出源文档范围".to_string());
            }
            let mut excluded = vec![false; infos.len()];
            for r in excluded_ranges {
                if r.start_child_idx >= r.end_child_idx_exclusive
                    || r.end_child_idx_exclusive > infos.len()
                {
                    return Err("排除选区超出源文档范围".to_string());
                }
                excluded[r.start_child_idx..r.end_child_idx_exclusive].fill(true);
            }
            (start_child_idx, end_child_idx_exclusive, excluded)
        }
        SlotExtractionRequest::AutoCompat | SlotExtractionRequest::AutoStrict => {
            if let Some(&idx) = slot_hits.first() {
                (idx, idx + 1, vec![false; infos.len()])
            } else {
                return Ok(SourceSectionScan {
                    sections,
                    prefix_positions: Vec::new(),
                    suffix_positions: Vec::new(),
                    even_odd,
                    rels,
                });
            }
        }
    };

    // The verified prefix TOC occupies one empty SDT in the shell. It
    // has no editable paragraph, but still consumes one root position.
    let toc = if has_prefix_toc {
        let styles =
            read_zip_text_entry_optional(&mut archive, "word/styles.xml", limits.max_entry_bytes)?;
        super::native_toc::inspect_prefix(&infos, &doc_xml, styles.as_deref())?
            .map(|toc| toc.range)
            .filter(|r| r.end <= slot_start && !is_excluded[r.clone()].iter().any(|v| *v))
    } else {
        None
    };
    let mut prefix_positions = Vec::new();
    let mut kept_has_unclosed = false;
    for idx in 0..slot_start {
        let info = &infos[idx];
        if let Some(range) = toc.as_ref().filter(|r| r.contains(&idx)) {
            if idx == range.start {
                prefix_positions.push(None);
                kept_has_unclosed = true;
            }
        } else if !is_excluded[idx] {
            if is_fixed_root(&info.local_root) {
                prefix_positions.push(Some(positions[idx].clone()));
            }
            kept_has_unclosed = info.ends_with_inline_sect_pr.is_none();
        } else if !info.inline_sect_prs.is_empty() && kept_has_unclosed {
            prefix_positions.push(None);
            kept_has_unclosed = false;
        }
    }

    let mut suffix_positions = Vec::new();
    if let Some(last_kept) = (slot_end..infos.len()).rev().find(|&idx| !is_excluded[idx]) {
        let slot_ends_with_inline_sect_pr = infos[slot_start..slot_end]
            .last()
            .is_some_and(|c| c.ends_with_inline_sect_pr.is_some());
        let mut s_unclosed = !slot_ends_with_inline_sect_pr;
        for (idx, info) in infos.iter().enumerate().skip(slot_end) {
            if !is_excluded[idx] {
                if is_fixed_root(&info.local_root) {
                    suffix_positions.push(Some(positions[idx].clone()));
                }
                s_unclosed = info.ends_with_inline_sect_pr.is_none();
            } else if !info.inline_sect_prs.is_empty() && idx < last_kept && s_unclosed {
                suffix_positions.push(None);
                s_unclosed = false;
            }
        }
    }

    Ok(SourceSectionScan {
        sections,
        prefix_positions,
        suffix_positions,
        even_odd,
        rels,
    })
}

struct StoryParts<'a> {
    headers: &'a BTreeMap<String, String>,
    footers: &'a BTreeMap<String, String>,
    // The field editor also lists unassigned parts. Source inspection must
    // expose only stories selected by the section and document settings.
    source_warnings: Option<&'a mut Vec<String>>,
}

pub(super) fn source_hf_scopes(
    headers: &BTreeMap<String, String>,
    footers: &BTreeMap<String, String>,
    rels: &[SanitizedRel],
    settings: Option<&str>,
    plan: &SectionSemanticsPlan,
    positions: &[SourcePosition],
    warnings: &mut Vec<String>,
) -> Result<Vec<HfSectionScope>, String> {
    let mut ids = BTreeSet::new();
    for rel in rels {
        if !ids.insert(&rel.id) {
            return Err(format!(
                "正文关系标识重复，无法确定页眉页脚部件 ({})",
                rel.id
            ));
        }
    }
    let mut sections = plan
        .sections
        .iter()
        .map(|section| RawSectionDef {
            sect_pr_xml: section.section_xml.clone().unwrap_or_default(),
            first_odp: None,
        })
        .collect::<Vec<_>>();
    for (position, &section_index) in positions.iter().zip(&plan.child_section_index) {
        let anchor = &mut sections[section_index - 1].first_odp;
        if anchor.is_none() {
            anchor.clone_from(&position.anchor_block_id);
        }
    }
    let mut lock_info = HfLockInspection::default();
    for (path, xml) in headers.iter().chain(footers) {
        let reasons = hf_lock::inspect_hf_part_lock_reasons(xml);
        if !reasons.is_empty() {
            lock_info.part_reasons.insert(path.clone(), reasons);
        }
    }
    Ok(build_hf_scopes(
        StoryParts {
            headers,
            footers,
            source_warnings: Some(warnings),
        },
        &sections,
        rels,
        parse_even_and_odd_headers(settings),
        &lock_info,
    ))
}

fn build_hf_scopes(
    mut parts: StoryParts<'_>,
    sections: &[RawSectionDef],
    rels: &[SanitizedRel],
    even_odd_setting: bool,
    lock_info: &HfLockInspection,
) -> Vec<HfSectionScope> {
    let source = parts.source_warnings.is_some();
    let mut rel_map = HashMap::new();
    for rel in rels {
        if let Some(resolved) = resolve_ooxml_target("word", &rel.target) {
            rel_map.insert(rel.id.as_str(), (resolved, rel.rel_type.rsplit('/').next()));
        }
    }

    let metas: Vec<_> = sections
        .iter()
        .map(|sec| parse_sect_pr_meta(&sec.sect_pr_xml))
        .collect();
    let even_odd_active = even_odd_setting
        || !source
            && metas.iter().any(|m| {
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
            ("header", true, parts.headers),
            ("footer", false, parts.footers),
        ] {
            let kinds = [
                (HfKind::Default, "default", true),
                (
                    HfKind::First,
                    "first",
                    meta.has_title_pg
                        || (!source && meta.hf_refs.contains_key(&(is_hdr, "first".to_string()))),
                ),
                (HfKind::Even, "even", even_odd_active),
            ];
            for (kind, kind_str, active_for_section) in kinds {
                let key = HfSlotKey { zone, kind };
                let slot = (is_hdr, kind_str.to_string());
                let rid = meta.hf_refs.get(&slot);
                let explicit_part = rid
                    .and_then(|rid| rel_map.get(rid.as_str()))
                    .filter(|(_, ty)| {
                        !source || (*ty == Some(zone) && !meta.ambiguous_refs.contains(&slot))
                    })
                    .map(|(path, _)| path)
                    .filter(|p| store.contains_key(*p))
                    .cloned();
                if rid.is_some() && explicit_part.is_none() {
                    if let Some(warnings) = &mut parts.source_warnings {
                        // An explicit but unresolved reference terminates the
                        // preceding link. Never attribute this story to it.
                        active_prev.remove(&key);
                        let label = if is_hdr { "页眉" } else { "页脚" };
                        warnings.push(format!(
                            "第 {section_index} 节{}的{label}关系缺失或不明确",
                            hf_kind_label(kind)
                        ));
                        continue;
                    }
                }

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
    for (zone, store) in [("header", parts.headers), ("footer", parts.footers)] {
        for part in store.keys() {
            if !source && !covered_parts.contains(part) {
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

pub(super) fn build_shell_source_context(
    shell: &SanitizedDotxShell,
    source_bytes: Option<&[u8]>,
    zone_selection: Option<&StudioZoneSelection>,
    lock_info: &HfLockInspection,
) -> Result<ShellSourceContext, String> {
    let shell_even_odd = parse_even_and_odd_headers(shell.settings_xml.as_deref());
    let scan = match source_bytes {
        Some(bytes) => resolve_source_sections(
            bytes,
            zone_selection,
            shell.prefix_xml.contains(super::PREFIX_TOC_ANCHOR),
        )?,
        None => SourceSectionScan {
            sections: collect_shell_sections_fallback(shell),
            prefix_positions: Vec::new(),
            suffix_positions: Vec::new(),
            even_odd: false,
            rels: None,
        },
    };
    let rels = scan.rels.as_deref().unwrap_or(&shell.doc_rels);
    let hf_scopes = build_hf_scopes(
        StoryParts {
            headers: &shell.headers,
            footers: &shell.footers,
            source_warnings: None,
        },
        &scan.sections,
        rels,
        scan.even_odd || shell_even_odd,
        lock_info,
    );
    Ok(ShellSourceContext {
        hf_scopes,
        prefix_positions: scan.prefix_positions,
        suffix_positions: scan.suffix_positions,
    })
}
