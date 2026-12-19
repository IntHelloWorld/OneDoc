use super::field_markers::scan_template_fields;
use super::fixed_zone_para::{InternalParaRecord, ParaSegment};
use super::fixed_zone_view::merge_field_diagnostics;
use super::fixed_zone_walk::{collect_story_para_records, walk_or_rewrite_story, WalkCtx};
use super::sanitizer::SanitizedDotxShell;
use super::shell_hash::compute_shell_hash;
use crate::common::xml::{
    emit_raw_seq_item, emit_unmatched_text_segment, escape_xml_text, extract_first_rpr_and_text,
    flatten_text_atoms, TextAtomSpan, XmlRunSeqItem,
};
use crate::models::{
    FixedZoneAltPairingStatus, FixedZoneAppliedRewriteItem, FixedZoneFieldAction,
    FixedZoneFieldLabel, FixedZoneFieldRewriteOp, TemplateFieldDef, TemplateFieldDiagnostic,
};
use std::collections::{HashMap, HashSet};

#[path = "field_validation.rs"]
mod field_validation;
use field_validation::{apply_labels, validate_op_in_record, validate_operation};

#[derive(Debug)]
pub struct ShellFieldRewriteOutcome {
    pub new_shell: SanitizedDotxShell,
    pub shell_hash: String,
    pub applied_items: Vec<FixedZoneAppliedRewriteItem>,
    pub fields: Vec<TemplateFieldDef>,
    pub diagnostics: Vec<TemplateFieldDiagnostic>,
}

#[derive(Debug, Clone)]
struct PlannedSpanRewrite {
    part: String,
    para_index: usize,
    char_start: usize,
    char_end: usize,
    expected_text: String,
    field_key: String,
    token: String,
    paired_alt_branch_synced: bool,
    paired_para_index: Option<usize>,
}

struct ByteRewrite<'a> {
    b_start: usize,
    b_end: usize,
    token: &'a str,
}

fn zone_for_part<'a>(shell: &'a SanitizedDotxShell, part: &str) -> Option<(&'static str, &'a str)> {
    match part {
        "prefix" => Some(("prefix", shell.prefix_xml.as_str())),
        "suffix" => Some(("suffix", shell.suffix_xml.as_str())),
        _ if shell.headers.contains_key(part) => {
            shell.headers.get(part).map(|xml| ("header", xml.as_str()))
        }
        _ if shell.footers.contains_key(part) => {
            shell.footers.get(part).map(|xml| ("footer", xml.as_str()))
        }
        _ => None,
    }
}

fn char_to_byte_idx(s: &str, char_idx: usize) -> Option<usize> {
    if char_idx == 0 {
        return Some(0);
    }
    let count = s.chars().count();
    if char_idx == count {
        return Some(s.len());
    }
    s.char_indices().nth(char_idx).map(|(b, _)| b)
}

fn char_range_to_byte_range(
    combined: &str,
    rel_c_start: usize,
    rel_c_end: usize,
) -> Result<(usize, usize), String> {
    let b_start =
        char_to_byte_idx(combined, rel_c_start).ok_or_else(|| "固定区字符起点越界".to_string())?;
    let b_end =
        char_to_byte_idx(combined, rel_c_end).ok_or_else(|| "固定区字符终点越界".to_string())?;
    if b_start >= b_end || b_end > combined.len() {
        return Err("固定区字节选区区间无效".to_string());
    }
    Ok((b_start, b_end))
}

fn plan_rewrites(
    shell: &SanitizedDotxShell,
    ops: &[FixedZoneFieldRewriteOp],
) -> Result<(Vec<PlannedSpanRewrite>, HashSet<String>), String> {
    let hf_lock = super::hf_sections::inspect_hf_field_rewrite_lock_detailed(shell);
    let mut records_by_part: HashMap<String, Vec<InternalParaRecord>> = HashMap::new();
    for op in ops {
        validate_operation(op)?;
        if !records_by_part.contains_key(&op.part) {
            let Some((zone, xml)) = zone_for_part(shell, &op.part) else {
                return Err(format!("固定区中不存在部件 `{}`", op.part));
            };
            let recs = collect_story_para_records(&op.part, zone, xml)?;
            records_by_part.insert(op.part.clone(), recs);
        }
    }

    let mut planned_by_loc: HashMap<(String, usize, usize, usize), PlannedSpanRewrite> =
        HashMap::new();
    let mut alt_keys_touched: HashSet<String> = HashSet::new();

    for op in ops {
        let recs = &records_by_part[&op.part];
        let Some(rec) = recs.iter().find(|r| r.para_index == op.para_index) else {
            return Err(format!(
                "未在 `{}` 中找到段落 #{}",
                op.part,
                op.para_index.saturating_add(1)
            ));
        };

        validate_op_in_record(rec, op)?;
        if !rec.alt_path.is_empty() {
            if rec.alt_pairing_status != Some(FixedZoneAltPairingStatus::Paired)
                || rec.paired_para_indices.is_empty()
            {
                let detail = rec
                    .alt_blocked_reason
                    .as_deref()
                    .unwrap_or("AlternateContent 缺少对等 Choice/Fallback 分支");
                return Err(format!(
                    "[ALT_CONTENT_UNPAIRED] {detail}，已回滚本次修改，请使用「在 Word 中微调固定区」"
                ));
            }
            for &peer_idx in &rec.paired_para_indices {
                let Some(peer_rec) = recs.iter().find(|r| r.para_index == peer_idx) else {
                    return Err(
                        "[ALT_CONTENT_UNPAIRED] 未找到 AlternateContent 对等分支段落，请使用「在 Word 中微调固定区」"
                            .to_string(),
                    );
                };
                if let Err(reason) = validate_op_in_record(peer_rec, op) {
                    return Err(format!(
                        "[ALT_CONTENT_UNPAIRED] AlternateContent 对等分支校验失败（{reason}），已回滚本次修改，请使用「在 Word 中微调固定区」"
                    ));
                }
            }
            if op.action != Some(FixedZoneFieldAction::Replace) {
                alt_keys_touched.insert(op.field_key.clone());
            }
        }

        if let Some(reasons) = hf_lock.part_reasons.get(&op.part) {
            return Err(format!(
                "[HEADER_FOOTER_LOCKED] `{}` 已启用页眉页脚写入保护（{}），禁止自动改写，请使用「在 Word 中微调固定区」",
                op.part,
                reasons.join("；")
            ));
        }

        let token = op
            .replacement_text
            .clone()
            .unwrap_or_else(|| format!("{{{{{}}}}}", op.field_key));
        for para_index in
            std::iter::once(op.para_index).chain(rec.paired_para_indices.iter().copied())
        {
            let key = (op.part.clone(), para_index, op.char_start, op.char_end);
            if planned_by_loc.contains_key(&key) {
                return Err(if rec.alt_path.is_empty() {
                    "同一原文位置只能执行一次改写，请核对重复选区".into()
                } else {
                    "[ALT_CONTENT_UNPAIRED] 同一组 Choice/Fallback 已联动改写，请只选择其中一个分支"
                        .into()
                });
            }
            let peer = if para_index == op.para_index {
                rec.paired_para_indices.first().copied()
            } else {
                Some(op.para_index)
            };
            planned_by_loc.insert(
                key,
                PlannedSpanRewrite {
                    part: op.part.clone(),
                    para_index,
                    char_start: op.char_start,
                    char_end: op.char_end,
                    expected_text: op.expected_selected_text.clone(),
                    field_key: op.field_key.clone(),
                    token: token.clone(),
                    paired_alt_branch_synced: peer.is_some(),
                    paired_para_index: peer,
                },
            );
        }
    }

    let mut planned: Vec<PlannedSpanRewrite> = planned_by_loc.into_values().collect();
    planned.sort_by(|a, b| {
        a.part
            .cmp(&b.part)
            .then_with(|| a.para_index.cmp(&b.para_index))
            .then_with(|| a.char_start.cmp(&b.char_start))
            .then_with(|| a.char_end.cmp(&b.char_end))
    });

    for win in planned.windows(2) {
        let (a, b) = (&win[0], &win[1]);
        if a.part == b.part && a.para_index == b.para_index && a.char_end > b.char_start {
            return Err(format!(
                "部件 `{}` 段落 #{} 存在重叠改写选区 [{}, {}) 与 [{}, {})",
                a.part,
                a.para_index + 1,
                a.char_start,
                a.char_end,
                b.char_start,
                b.char_end
            ));
        }
    }

    Ok((planned, alt_keys_touched))
}

fn emit_rewritten_editable_slice(
    items: &[XmlRunSeqItem],
    slice_char_start: usize,
    slice_rws: &[&PlannedSpanRewrite],
    out: &mut String,
) -> Result<(), String> {
    if slice_rws.is_empty() {
        for item in items {
            emit_raw_seq_item(item, out);
        }
        return Ok(());
    }

    let (combined, _atoms, item_byte_pos) = flatten_text_atoms(items);
    let mut byte_rws: Vec<ByteRewrite<'_>> = Vec::with_capacity(slice_rws.len());
    for rw in slice_rws {
        let rel_s = rw.char_start - slice_char_start;
        let rel_e = rw.char_end - slice_char_start;
        let (b_start, b_end) = char_range_to_byte_range(&combined, rel_s, rel_e)?;
        if combined[b_start..b_end] != rw.expected_text {
            return Err("改写片段与期望文本不一致，已中止写入".to_string());
        }
        byte_rws.push(ByteRewrite {
            b_start,
            b_end,
            token: &rw.token,
        });
    }

    field_validation::validate_marker_boundaries(&combined, &byte_rws)?;
    let mut emitted = vec![false; byte_rws.len()];
    for (idx, item) in items.iter().enumerate() {
        let cur_byte = item_byte_pos[idx];
        match item {
            XmlRunSeqItem::Marker(raw) => out.push_str(raw),
            XmlRunSeqItem::ProofErr(raw) => {
                let inside_rw = byte_rws
                    .iter()
                    .any(|bw| bw.b_start < cur_byte && cur_byte < bw.b_end);
                if !inside_rw {
                    out.push_str(raw);
                }
            }
            XmlRunSeqItem::TextAtom {
                r_open,
                rpr,
                t_open,
                text,
                ..
            } => {
                let atom_start = cur_byte;
                let atom_end = cur_byte + text.len();
                let overlaps_any = byte_rws
                    .iter()
                    .any(|bw| bw.b_start < atom_end && bw.b_end > atom_start);
                if !overlaps_any {
                    emit_raw_seq_item(item, out);
                    continue;
                }

                let single_atom = [TextAtomSpan {
                    byte_start: atom_start,
                    byte_end: atom_end,
                    r_open: r_open.as_str(),
                    rpr: rpr.as_deref(),
                    t_open: t_open.as_str(),
                }];
                let mut pos = atom_start;
                while pos < atom_end {
                    let Some(rw_idx) = byte_rws.iter().position(|bw| bw.b_end > pos) else {
                        emit_unmatched_text_segment(&single_atom, &combined, pos, atom_end, out);
                        break;
                    };
                    let bw = &byte_rws[rw_idx];
                    if bw.b_start >= atom_end {
                        emit_unmatched_text_segment(&single_atom, &combined, pos, atom_end, out);
                        break;
                    }
                    if bw.b_start > pos {
                        emit_unmatched_text_segment(&single_atom, &combined, pos, bw.b_start, out);
                        pos = bw.b_start;
                        continue;
                    }
                    if !emitted[rw_idx] {
                        out.push_str(r_open);
                        if let Some(rp) = rpr {
                            out.push_str(rp);
                        }
                        out.push_str("<w:t xml:space=\"preserve\">");
                        out.push_str(&escape_xml_text(bw.token));
                        out.push_str("</w:t></w:r>");
                        emitted[rw_idx] = true;
                    }
                    pos = atom_end.min(bw.b_end);
                }
            }
            _ => emit_raw_seq_item(item, out),
        }
    }

    if let Some(missing) = emitted.iter().position(|&flag| !flag) {
        return Err(format!(
            "字段 `{}` 改写未完整落盘（索引 #{missing}），已回滚修改",
            slice_rws[missing].field_key
        ));
    }
    Ok(())
}

fn rewrite_para_items(
    walk: &WalkCtx,
    para_idx: usize,
    items: Vec<XmlRunSeqItem>,
    original: Option<&str>,
    para_rws: &[&PlannedSpanRewrite],
) -> Result<String, String> {
    if para_rws.is_empty() {
        let mut out = String::new();
        for item in &items {
            emit_raw_seq_item(item, &mut out);
        }
        return Ok(out);
    }

    let rec = walk.paragraph(para_idx, items, original);
    if rec
        .segments
        .iter()
        .any(|s| matches!(s, ParaSegment::RebindableTitle { .. }))
    {
        // An unwrapped field can join two formerly independent text slices.
        let mut edits = Vec::with_capacity(para_rws.len());
        for rw in para_rws {
            let (b_start, b_end) = char_range_to_byte_range(&rec.text, rw.char_start, rw.char_end)?;
            edits.push(ByteRewrite {
                b_start,
                b_end,
                token: &rw.token,
            });
        }
        field_validation::validate_marker_boundaries(&rec.text, &edits)?;
    }
    let mut out = String::new();
    let mut matched_count = 0usize;

    for seg in &rec.segments {
        match seg {
            ParaSegment::LeadingRaw(raw) | ParaSegment::LockedRaw(raw) => out.push_str(raw),
            ParaSegment::RebindableTitle {
                char_start,
                char_end,
                raw,
                run_prefix,
            } => {
                if let Some(rw) = para_rws
                    .iter()
                    .find(|rw| rw.char_start == *char_start && rw.char_end == *char_end)
                {
                    out.push_str(run_prefix);
                    out.push_str(r#"<w:t xml:space="preserve">"#);
                    out.push_str(&escape_xml_text(&rw.token));
                    out.push_str("</w:t></w:r>");
                    matched_count += 1;
                } else {
                    out.push_str(raw);
                }
            }
            ParaSegment::EditableSlice {
                char_start,
                char_end,
                items: slice_items,
            } => {
                let slice_rws: Vec<&PlannedSpanRewrite> = para_rws
                    .iter()
                    .copied()
                    .filter(|rw| rw.char_start >= *char_start && rw.char_end <= *char_end)
                    .collect();
                matched_count += slice_rws.len();
                emit_rewritten_editable_slice(slice_items, *char_start, &slice_rws, &mut out)?;
            }
        }
    }

    if matched_count != para_rws.len() {
        return Err(format!(
            "段落 #{} 存在未落入可编辑切片的改写操作，已回滚修改",
            para_idx + 1
        ));
    }
    Ok(out)
}

fn rewrite_story_xml(
    part: &str,
    zone: &str,
    xml: &str,
    rws_for_part: &[&PlannedSpanRewrite],
) -> Result<String, String> {
    let mut by_para: HashMap<usize, Vec<&PlannedSpanRewrite>> = HashMap::new();
    for &rw in rws_for_part {
        by_para.entry(rw.para_index).or_default().push(rw);
    }
    let mut ctx = WalkCtx::new(part, zone);
    let output = walk_or_rewrite_story(xml, &mut ctx, &mut |walk, para_idx, items, original| {
        let para_rws = by_para.remove(&para_idx).unwrap_or_default();
        // Keep untouched XML verbatim unless a nested text box changed.
        if let Some(inner) = original {
            if para_rws.is_empty() {
                return Ok(inner.to_string());
            }
            if let [insert] = para_rws.as_slice() {
                if insert.char_start == insert.char_end {
                    let (style, _) = extract_first_rpr_and_text(inner);
                    return Ok(format!(
                        r#"{inner}<w:r>{}<w:t xml:space="preserve">{}</w:t></w:r>"#,
                        style.as_deref().unwrap_or(""),
                        escape_xml_text(&insert.token)
                    ));
                }
            }
        }
        rewrite_para_items(walk, para_idx, items, original, &para_rws)
    })?;
    if !by_para.is_empty() {
        return Err("未完整改写所选段落，已回滚本次修改".into());
    }
    Ok(output)
}

pub fn apply_field_rewrites_to_shell(
    shell: &SanitizedDotxShell,
    ops: &[FixedZoneFieldRewriteOp],
    labels: &[FixedZoneFieldLabel],
) -> Result<ShellFieldRewriteOutcome, String> {
    let (planned, alt_keys_touched) = plan_rewrites(shell, ops)?;
    let mut by_part: HashMap<&str, Vec<&PlannedSpanRewrite>> = HashMap::new();
    for rw in &planned {
        by_part.entry(rw.part.as_str()).or_default().push(rw);
    }

    let mut new_shell = shell.clone();
    if let Some(rws) = by_part.get("prefix") {
        new_shell.prefix_xml = rewrite_story_xml("prefix", "prefix", &shell.prefix_xml, rws)?;
    }
    if let Some(rws) = by_part.get("suffix") {
        new_shell.suffix_xml = rewrite_story_xml("suffix", "suffix", &shell.suffix_xml, rws)?;
    }
    for (part, xml) in &shell.headers {
        if let Some(rws) = by_part.get(part.as_str()) {
            let rewritten = rewrite_story_xml(part, "header", xml, rws)?;
            new_shell.headers.insert(part.clone(), rewritten);
        }
    }
    for (part, xml) in &shell.footers {
        if let Some(rws) = by_part.get(part.as_str()) {
            let rewritten = rewrite_story_xml(part, "footer", xml, rws)?;
            new_shell.footers.insert(part.clone(), rewritten);
        }
    }

    let (mut scanned_fields, scanned_diags) = scan_template_fields(
        &new_shell.prefix_xml,
        &new_shell.suffix_xml,
        &new_shell.headers,
        &new_shell.footers,
    );

    for key in &alt_keys_touched {
        let covered = scanned_fields
            .iter()
            .find(|f| &f.key == key)
            .is_some_and(|f| f.has_fallback_coverage == Some(true));
        if !covered {
            return Err(format!(
                    "[ALT_CONTENT_UNPAIRED] 改写字段 `{key}` 后 AlternateContent Choice/Fallback 未通过双分支对等校验，已回滚本次修改，请使用「在 Word 中微调固定区」"
                ));
        }
    }

    apply_labels(&mut scanned_fields, &shell.fields, labels)?;
    let merged_diags = merge_field_diagnostics(&new_shell.diagnostics, scanned_diags);
    new_shell.fields = scanned_fields.clone();
    new_shell.diagnostics = merged_diags.clone();
    let shell_hash = compute_shell_hash(&new_shell);
    if let Some(meta) = new_shell.existing_meta.as_mut() {
        meta.shell_hash = shell_hash.clone();
        meta.fields = if scanned_fields.is_empty() {
            None
        } else {
            Some(scanned_fields.clone())
        };
    }

    let applied_items = planned
        .into_iter()
        .map(|rw| FixedZoneAppliedRewriteItem {
            part: rw.part,
            para_index: rw.para_index,
            field_key: rw.field_key,
            replaced_text: rw.expected_text,
            paired_alt_branch_synced: rw.paired_alt_branch_synced,
            paired_para_index: rw.paired_para_index,
        })
        .collect();

    Ok(ShellFieldRewriteOutcome {
        new_shell,
        shell_hash,
        applied_items,
        fields: scanned_fields,
        diagnostics: merged_diags,
    })
}
