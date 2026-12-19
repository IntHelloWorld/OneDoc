use super::body_regions::BodyChildInfo;
use super::bookmark_prune::{is_ephemeral_bookmark_name, BookmarkRefScan};
use super::sect_pr_preserve::{parse_sect_pr_meta, SectPrMeta};
use super::xml_sanitize::parse_field_instruction;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::models::{BodyChildRange, DocxBodyGroup, DocxCutBoundary, DocxTocNotice};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

pub(super) struct ComplexFieldScanOutcome {
    pub(super) fld_depth_at_cut: Vec<usize>,
    pub(super) open_cmd_at_cut: Vec<Option<String>>,
    pub(super) toc_spans: Vec<BodyChildRange>,
}

struct BodyFieldFrame {
    begin_child: usize,
    in_instr: bool,
    instr: String,
}

fn handle_toc_field_tag(
    local: &[u8],
    e: &quick_xml::events::BytesStart<'_>,
    child_idx: usize,
    fld_stack: &mut Vec<BodyFieldFrame>,
    toc_spans: &mut Vec<BodyChildRange>,
) {
    match local {
        b"fldSimple" => {
            if let Some(instr) = attr_val(e, "w:instr") {
                if parse_field_instruction(&instr).is_some_and(|(cmd, _)| cmd == "TOC") {
                    toc_spans.push(BodyChildRange {
                        start_child_idx: child_idx,
                        end_child_idx_exclusive: child_idx + 1,
                    });
                }
            }
        }
        b"fldChar" => {
            let ftype = attr_val(e, "w:fldCharType")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            match ftype.as_str() {
                "begin" => fld_stack.push(BodyFieldFrame {
                    begin_child: child_idx,
                    in_instr: true,
                    instr: String::new(),
                }),
                "separate" => {
                    if let Some(top) = fld_stack.last_mut() {
                        top.in_instr = false;
                    }
                }
                "end" => {
                    if let Some(frame) = fld_stack.pop() {
                        if parse_field_instruction(&frame.instr)
                            .is_some_and(|(cmd, _)| cmd == "TOC")
                        {
                            toc_spans.push(BodyChildRange {
                                start_child_idx: frame.begin_child,
                                end_child_idx_exclusive: child_idx + 1,
                            });
                        }
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
}

pub(super) fn scan_complex_fields_and_tocs(infos: &[BodyChildInfo]) -> ComplexFieldScanOutcome {
    let mut fld_depth_at_cut = vec![0usize; infos.len() + 1];
    let mut open_cmd_at_cut: Vec<Option<String>> = vec![None; infos.len() + 1];
    let mut toc_spans: Vec<BodyChildRange> = Vec::new();
    let mut fld_stack: Vec<BodyFieldFrame> = Vec::new();

    for (child_idx, info) in infos.iter().enumerate() {
        fld_depth_at_cut[child_idx] = fld_stack.len();
        open_cmd_at_cut[child_idx] = fld_stack
            .last()
            .and_then(|f| parse_field_instruction(&f.instr).map(|(cmd, _)| cmd));

        let mut child_has_toc_field = false;
        let mut reader = Reader::from_str(&info.raw_xml);
        let mut buf = Vec::new();
        let mut in_instr_text = false;
        let toc_before = toc_spans.len();

        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Eof) | Err(_) => break,
                Ok(Event::Start(ref e)) => {
                    let qn = e.name();
                    let local = local_name_bytes(qn.as_ref());
                    if local == b"instrText" {
                        in_instr_text = true;
                    } else {
                        handle_toc_field_tag(local, e, child_idx, &mut fld_stack, &mut toc_spans);
                    }
                }
                Ok(Event::Empty(ref e)) => {
                    handle_toc_field_tag(
                        local_name_bytes(e.name().as_ref()),
                        e,
                        child_idx,
                        &mut fld_stack,
                        &mut toc_spans,
                    );
                }
                Ok(Event::End(ref e)) => {
                    if local_name_bytes(e.name().as_ref()) == b"instrText" {
                        in_instr_text = false;
                    }
                }
                Ok(Event::Text(ref t)) => {
                    if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                        if let Ok(decoded) = t.unescape() {
                            if let Some(top) = fld_stack.last_mut() {
                                top.instr.push_str(&decoded);
                            }
                        }
                    }
                }
                Ok(Event::CData(ref c)) => {
                    if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                        if let Some(top) = fld_stack.last_mut() {
                            top.instr.push_str(&String::from_utf8_lossy(c.as_ref()));
                        }
                    }
                }
                _ => {}
            }
            buf.clear();
        }

        if toc_spans.len() > toc_before
            || fld_stack
                .iter()
                .any(|f| parse_field_instruction(&f.instr).is_some_and(|(cmd, _)| cmd == "TOC"))
        {
            child_has_toc_field = true;
        }
        if info.has_sdt_toc_gallery && !child_has_toc_field {
            toc_spans.push(BodyChildRange {
                start_child_idx: child_idx,
                end_child_idx_exclusive: child_idx + 1,
            });
        }
    }

    fld_depth_at_cut[infos.len()] = fld_stack.len();
    open_cmd_at_cut[infos.len()] = fld_stack
        .last()
        .and_then(|f| parse_field_instruction(&f.instr).map(|(cmd, _)| cmd));
    while let Some(frame) = fld_stack.pop() {
        if let Some((cmd, _)) = parse_field_instruction(&frame.instr) {
            if cmd == "TOC" {
                toc_spans.push(BodyChildRange {
                    start_child_idx: frame.begin_child,
                    end_child_idx_exclusive: infos.len(),
                });
            }
        }
    }

    toc_spans.sort_by_key(|r| (r.start_child_idx, r.end_child_idx_exclusive));
    let mut merged: Vec<BodyChildRange> = Vec::new();
    for r in toc_spans {
        if let Some(last) = merged.last_mut() {
            if r.start_child_idx < last.end_child_idx_exclusive {
                last.end_child_idx_exclusive =
                    last.end_child_idx_exclusive.max(r.end_child_idx_exclusive);
                continue;
            }
        }
        merged.push(r);
    }

    ComplexFieldScanOutcome {
        fld_depth_at_cut,
        open_cmd_at_cut,
        toc_spans: merged,
    }
}

#[derive(Debug, Clone, Default)]
pub(super) struct SectionSemanticInfo {
    pub(super) section_xml: Option<String>,
    pub(super) section_index: usize,
    pub(super) page_number_format: Option<String>,
    pub(super) page_number_restart: Option<u32>,
    pub(super) header_footer_changed: bool,
    pub(super) change_summary: Option<String>,
}

fn summarize_section_transition(
    sec_index: usize,
    meta: &SectPrMeta,
    hf_changed: bool,
    hdr_changed: bool,
    ftr_changed: bool,
    include_section_prefix: bool,
) -> Option<String> {
    let mut traits: Vec<String> = Vec::new();
    if let Some(start) = meta.page_number_restart {
        traits.push(format!("页码重启 ({start})"));
    }
    if let Some(ref fmt) = meta.page_number_format {
        traits.push(format!("页码格式 {fmt}"));
    }
    if hf_changed {
        let hf_label = match (hdr_changed, ftr_changed) {
            (true, true) => "独立页眉页脚",
            (true, false) => "独立页眉",
            (false, true) => "独立页脚",
            (false, false) => "独立页眉页脚",
        };
        traits.push(hf_label.to_string());
    }
    if meta.break_type.as_deref() == Some("continuous") {
        traits.push("连续分节".to_string());
    }
    if traits.is_empty() {
        return include_section_prefix.then(|| format!("第 {sec_index} 节 分节边界"));
    }
    let joined = traits.join("，");
    if include_section_prefix {
        Some(format!("第 {sec_index} 节 {joined}"))
    } else {
        Some(joined)
    }
}

pub(super) struct SectionSemanticsPlan {
    pub(super) sections: Vec<SectionSemanticInfo>,
    pub(super) child_section_index: Vec<usize>,
    pub(super) boundary_after_child_next_section: Vec<Option<usize>>,
}

pub(super) fn compute_section_semantics(
    infos: &[BodyChildInfo],
    trailing_sect_pr: Option<&str>,
) -> SectionSemanticsPlan {
    let mut section_sect_xmls: Vec<Option<&str>> = Vec::new();
    let mut child_section_index = Vec::with_capacity(infos.len());
    let mut boundary_after_child_next_section = vec![None; infos.len() + 1];

    let mut cur_sec = 1usize;
    for (idx, info) in infos.iter().enumerate() {
        child_section_index.push(cur_sec);
        if let Some(ref inline_sect) = info.ends_with_inline_sect_pr {
            section_sect_xmls.push(Some(inline_sect.as_str()));
            if idx + 1 < infos.len() {
                cur_sec += 1;
                boundary_after_child_next_section[idx + 1] = Some(cur_sec);
            }
        }
    }
    if trailing_sect_pr.is_some()
        || infos
            .last()
            .is_none_or(|c| c.ends_with_inline_sect_pr.is_none())
    {
        section_sect_xmls.push(trailing_sect_pr);
    }

    let mut metas: Vec<SectPrMeta> = Vec::with_capacity(section_sect_xmls.len());
    for xml_opt in &section_sect_xmls {
        metas.push(xml_opt.map(parse_sect_pr_meta).unwrap_or_default());
    }

    let mut sections = Vec::with_capacity(metas.len());
    for (idx, meta) in metas.iter().enumerate() {
        let sec_index = idx + 1;
        let (hf_changed, hdr_changed, ftr_changed) = if idx == 0 {
            let has_hdr = meta.hf_refs.keys().any(|(is_h, _)| *is_h);
            let has_ftr = meta.hf_refs.keys().any(|(is_h, _)| !*is_h);
            (has_hdr || has_ftr, has_hdr, has_ftr)
        } else {
            let prev = &metas[idx - 1];
            let prev_hdr: HashMap<&str, &str> = prev
                .hf_refs
                .iter()
                .filter(|((is_h, _), _)| *is_h)
                .map(|((_, t), rid)| (t.as_str(), rid.as_str()))
                .collect();
            let cur_hdr: HashMap<&str, &str> = meta
                .hf_refs
                .iter()
                .filter(|((is_h, _), _)| *is_h)
                .map(|((_, t), rid)| (t.as_str(), rid.as_str()))
                .collect();
            let prev_ftr: HashMap<&str, &str> = prev
                .hf_refs
                .iter()
                .filter(|((is_h, _), _)| !*is_h)
                .map(|((_, t), rid)| (t.as_str(), rid.as_str()))
                .collect();
            let cur_ftr: HashMap<&str, &str> = meta
                .hf_refs
                .iter()
                .filter(|((is_h, _), _)| !*is_h)
                .map(|((_, t), rid)| (t.as_str(), rid.as_str()))
                .collect();
            let h_diff = !cur_hdr.is_empty() && cur_hdr != prev_hdr;
            let f_diff = !cur_ftr.is_empty() && cur_ftr != prev_ftr;
            let title_pg_diff = meta.has_title_pg != prev.has_title_pg;
            (h_diff || f_diff || title_pg_diff, h_diff, f_diff)
        };
        let change_summary = summarize_section_transition(
            sec_index,
            meta,
            hf_changed,
            hdr_changed,
            ftr_changed,
            false,
        );
        sections.push(SectionSemanticInfo {
            section_xml: section_sect_xmls[idx].map(str::to_owned),
            section_index: sec_index,
            page_number_format: meta.page_number_format.clone(),
            page_number_restart: meta.page_number_restart,
            header_footer_changed: hf_changed,
            change_summary,
        });
    }

    SectionSemanticsPlan {
        sections,
        child_section_index,
        boundary_after_child_next_section,
    }
}

fn find_nearest_legal_cut(cut_reasons: &[Option<String>], cut_idx: usize) -> Option<usize> {
    let max_dist = cut_reasons.len();
    for d in 1..max_dist {
        if let Some(left) = cut_idx.checked_sub(d) {
            if cut_reasons[left].is_none() {
                return Some(left);
            }
        }
        let right = cut_idx + d;
        if right < cut_reasons.len() && cut_reasons[right].is_none() {
            return Some(right);
        }
    }
    None
}

pub(super) fn build_cut_boundaries(
    infos: &[BodyChildInfo],
    anchor_for_child: &[Option<String>],
    field_scan: &ComplexFieldScanOutcome,
    scan: &BookmarkRefScan,
    prunable_ids: &HashSet<String>,
    sec_plan: &SectionSemanticsPlan,
) -> Vec<DocxCutBoundary> {
    let n = infos.len();
    let mut starts: Vec<(String, String, usize)> = Vec::new();
    let mut ends_by_id: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, info) in infos.iter().enumerate() {
        for (id, name) in &info.bookmark_starts {
            starts.push((id.clone(), name.clone(), idx));
        }
        for id in &info.bookmark_ends {
            ends_by_id.entry(id.clone()).or_default().push(idx);
        }
    }

    let mut cut_reasons: Vec<Option<String>> = vec![None; n + 1];
    for (cut_idx, slot) in cut_reasons.iter_mut().enumerate() {
        if field_scan.fld_depth_at_cut[cut_idx] > 0 {
            let reason = if field_scan.open_cmd_at_cut[cut_idx].as_deref() == Some("HYPERLINK") {
                "跨超链接不可拆：此处位于跨段落超链接域内部，请在超链接外拆分".to_string()
            } else {
                "跨复杂域不可拆：此处位于跨段落复杂域 (begin/end) 内部，不能在此切分".to_string()
            };
            *slot = Some(reason);
        }
    }

    for (id, name, s_idx) in starts {
        if prunable_ids.contains(&id) {
            continue;
        }
        let Some(end_indices) = ends_by_id.get(&id) else {
            continue;
        };
        let label = if name.trim().is_empty() {
            id.clone()
        } else {
            name.clone()
        };

        for &e_idx in end_indices {
            if e_idx == s_idx {
                continue;
            }
            let lo = s_idx.min(e_idx);
            let hi = s_idx.max(e_idx);
            let crosses_table = infos[lo..=hi].iter().any(|c| c.local_root == "tbl");
            let reason = if crosses_table {
                format!("表格需整体保留：存在跨表格边界书签 ({label})，不能在此拆分")
            } else if is_ephemeral_bookmark_name(&name) {
                if scan.has_uncertain_fields {
                    format!("受保护结构不可拆：存在跨边界临时书签 ({label}) 且含未闭合复杂域")
                } else if scan
                    .referenced_names_lower
                    .contains(&name.trim().to_ascii_lowercase())
                {
                    format!("受保护结构不可拆：存在被引用的跨边界书签 ({label})，请调整选区范围")
                } else {
                    format!("受保护结构不可拆：存在不可裁切的跨边界书签 ({label})")
                }
            } else {
                format!("受保护结构不可拆：存在跨边界保留书签 ({label})，请调整选区范围")
            };

            for slot in cut_reasons.iter_mut().take(hi + 1).skip(lo + 1) {
                if slot.is_none() {
                    *slot = Some(reason.clone());
                }
            }
        }
    }

    // Extraction rejects a malformed slot before it applies any user range.
    // Retain section metadata for inspection and offer no impossible cuts.
    let invalid_slot = infos.iter().find_map(|c| c.nested_slot_error.as_ref());
    let nearest_legal: Vec<Option<usize>> = (0..=n)
        .map(|cut_idx| {
            if invalid_slot.is_none() && cut_reasons[cut_idx].is_some() {
                find_nearest_legal_cut(&cut_reasons, cut_idx)
            } else {
                None
            }
        })
        .collect();

    cut_reasons
        .into_iter()
        .enumerate()
        .map(|(cut_idx, disabled_reason)| {
            let disabled_reason = invalid_slot.cloned().or(disabled_reason);
            let next_sec_opt = sec_plan
                .boundary_after_child_next_section
                .get(cut_idx)
                .copied()
                .flatten();
            let next_sec_info = next_sec_opt.and_then(|s| sec_plan.sections.get(s - 1));
            let section_break_at_boundary = next_sec_opt.map(|_| true);
            let section_change_summary = next_sec_info.and_then(|info| {
                info.change_summary
                    .clone()
                    .or_else(|| Some(format!("第 {} 节 分节边界", info.section_index)))
            });

            DocxCutBoundary {
                cut_idx,
                allowed: disabled_reason.is_none(),
                anchor_block_id: anchor_for_child
                    .get(cut_idx..)
                    .and_then(|tail| tail.iter().flatten().next().cloned()),
                disabled_reason,
                nearest_legal_cut_index: nearest_legal[cut_idx],
                section_break_at_boundary,
                section_index_after: next_sec_opt,
                page_number_format: next_sec_info.and_then(|s| s.page_number_format.clone()),
                page_number_restart: next_sec_info.and_then(|s| s.page_number_restart),
                header_footer_changed: next_sec_info.map(|s| s.header_footer_changed),
                section_change_summary,
            }
        })
        .collect()
}

pub(super) fn enrich_groups_with_sections(
    groups: &mut [DocxBodyGroup],
    sec_plan: &SectionSemanticsPlan,
) {
    for group in groups {
        let sec_idx = sec_plan
            .child_section_index
            .get(group.range.start_child_idx)
            .copied()
            .unwrap_or(1);
        let sec_info = sec_plan.sections.get(sec_idx.saturating_sub(1));
        group.section_index = Some(sec_idx);
        group.section_break_after = group.has_section_break.then_some(true);
        if let Some(info) = sec_info {
            group.page_number_format = info.page_number_format.clone();
            group.page_number_restart = info.page_number_restart;
            if sec_idx > 1 && info.header_footer_changed {
                group.header_footer_changed = Some(true);
            }
            if sec_idx > 1
                || info.page_number_restart.is_some()
                || info.page_number_format.is_some()
            {
                group.section_change_summary = info.change_summary.clone();
            }
        }
    }
}

pub(super) fn build_toc_notices(
    toc_spans: Vec<BodyChildRange>,
    anchor_for_child: &[Option<String>],
) -> Vec<DocxTocNotice> {
    toc_spans
        .into_iter()
        .map(|range| DocxTocNotice {
            code: "StaleToc".to_string(),
            message: "检测到源文档目录 (TOC)，建议转为 <od-toc/> 动态目录以自动更新页码"
                .to_string(),
            anchor_block_id: anchor_for_child
                .get(range.start_child_idx..range.end_child_idx_exclusive)
                .and_then(|slice| slice.iter().find_map(|a| a.clone())),
            range,
            default_action: Some("convert_dynamic".to_string()),
            changes: None,
            static_warning: Some("静态目录页码不会随新文档更新".to_string()),
        })
        .collect()
}
