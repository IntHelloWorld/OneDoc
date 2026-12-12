use super::fixed_zone_para::{is_meaningful_para, InternalParaRecord};
use super::fixed_zone_walk::collect_story_para_records;
use super::sanitizer::SanitizedDotxShell;
use crate::models::{
    FixedZoneAltBranch, FixedZoneAltPairingStatus, FixedZoneReloadFieldDiffReport,
    FixedZoneReloadFieldItem, TemplateFieldDef,
};
use std::collections::{HashMap, HashSet};

const CONTEXT_WINDOW_CHARS: usize = 24;

#[derive(Debug, Clone)]
struct FieldAnchorOccurrence {
    key: String,
    label: String,
    part: String,
    zone: String,
    para_index: usize,
    before_context: String,
    after_context: String,
    para_text: String,
}

fn normalize_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn slice_before_context(para_text: &str, char_start: usize) -> String {
    let chars: Vec<char> = para_text.chars().collect();
    let end = char_start.min(chars.len());
    let start = end.saturating_sub(CONTEXT_WINDOW_CHARS);
    normalize_ws(&chars[start..end].iter().collect::<String>())
}

fn slice_after_context(para_text: &str, char_end: usize) -> String {
    let chars: Vec<char> = para_text.chars().collect();
    let start = char_end.min(chars.len());
    let end = (start + CONTEXT_WINDOW_CHARS).min(chars.len());
    normalize_ws(&chars[start..end].iter().collect::<String>())
}

pub(crate) fn format_part_display_label(part: &str, zone: &str) -> String {
    match zone {
        "prefix" => "前置固定区".to_string(),
        "suffix" => "后置固定区".to_string(),
        "header" => format!("页眉 ({part})"),
        "footer" => format!("页脚 ({part})"),
        _ => part.to_string(),
    }
}

fn collect_all_records(shell: &SanitizedDotxShell) -> Result<Vec<InternalParaRecord>, String> {
    let mut records = Vec::new();
    if !shell.prefix_xml.is_empty() {
        records.extend(collect_story_para_records(
            "prefix",
            "prefix",
            &shell.prefix_xml,
        )?);
    }
    if !shell.suffix_xml.is_empty() {
        records.extend(collect_story_para_records(
            "suffix",
            "suffix",
            &shell.suffix_xml,
        )?);
    }
    for (part, xml) in &shell.headers {
        records.extend(collect_story_para_records(part, "header", xml)?);
    }
    for (part, xml) in &shell.footers {
        records.extend(collect_story_para_records(part, "footer", xml)?);
    }
    Ok(records)
}

fn is_redundant_paired_fallback(rec: &InternalParaRecord) -> bool {
    rec.alt_path
        .last()
        .is_some_and(|(_, branch, _)| *branch == FixedZoneAltBranch::Fallback)
        && rec.alt_pairing_status == Some(FixedZoneAltPairingStatus::Paired)
}

fn label_map_from_fields(fields: &[TemplateFieldDef]) -> HashMap<String, String> {
    fields
        .iter()
        .map(|f| (f.key.clone(), f.label.clone()))
        .collect()
}

fn extract_anchor_occurrences(
    shell: &SanitizedDotxShell,
    records: &[InternalParaRecord],
) -> Vec<FieldAnchorOccurrence> {
    let labels = label_map_from_fields(&shell.fields);
    let mut out = Vec::new();
    let mut seen_keys = HashSet::new();

    for rec in records {
        if !is_meaningful_para(rec) || is_redundant_paired_fallback(rec) {
            continue;
        }
        for tok in &rec.existing_tokens {
            let key = tok.field_key.clone();
            let label = labels.get(&key).cloned().unwrap_or_else(|| key.clone());
            seen_keys.insert(key.clone());
            out.push(FieldAnchorOccurrence {
                key,
                label,
                part: rec.part.clone(),
                zone: rec.zone.clone(),
                para_index: rec.para_index,
                before_context: slice_before_context(&rec.text, tok.char_start),
                after_context: slice_after_context(&rec.text, tok.char_end),
                para_text: normalize_ws(&rec.text),
            });
        }
    }

    // Cover native Word fields (`docproperty` / `core_property`) that do not use `{{key}}` tokens.
    for field in &shell.fields {
        if seen_keys.contains(&field.key) {
            continue;
        }
        let mut matched_span = false;
        for rec in records {
            if !is_meaningful_para(rec) || is_redundant_paired_fallback(rec) {
                continue;
            }
            for span in &rec.locked_spans {
                let label_lower = span.label.to_ascii_lowercase();
                let key_lower = field.key.to_ascii_lowercase();
                if matches!(span.kind.as_str(), "fld_simple" | "complex_field")
                    && (label_lower.contains(&key_lower)
                        || (field.source_kind == "core_property" && label_lower == key_lower))
                {
                    matched_span = true;
                    out.push(FieldAnchorOccurrence {
                        key: field.key.clone(),
                        label: field.label.clone(),
                        part: rec.part.clone(),
                        zone: rec.zone.clone(),
                        para_index: rec.para_index,
                        before_context: slice_before_context(&rec.text, span.char_start),
                        after_context: slice_after_context(&rec.text, span.char_end),
                        para_text: normalize_ws(&rec.text),
                    });
                    break;
                }
            }
            if matched_span {
                break;
            }
        }
        if !matched_span {
            let (part, zone) = infer_part_zone_from_field(field);
            out.push(FieldAnchorOccurrence {
                key: field.key.clone(),
                label: field.label.clone(),
                part,
                zone,
                para_index: 0,
                before_context: String::new(),
                after_context: String::new(),
                para_text: String::new(),
            });
        }
    }

    out
}

fn infer_part_zone_from_field(field: &TemplateFieldDef) -> (String, String) {
    use crate::models::TemplateFieldLocation as Loc;
    match field.locations.first() {
        Some(Loc::PrefixBody | Loc::PrefixTable) => ("prefix".to_string(), "prefix".to_string()),
        Some(Loc::SuffixBody | Loc::SuffixTable) => ("suffix".to_string(), "suffix".to_string()),
        Some(Loc::Header) => ("header".to_string(), "header".to_string()),
        Some(Loc::Footer) => ("footer".to_string(), "footer".to_string()),
        _ => ("prefix".to_string(), "prefix".to_string()),
    }
}

fn context_snippet(before: &str, after: &str) -> String {
    match (before.is_empty(), after.is_empty()) {
        (true, true) => "（无周边文本）".to_string(),
        (false, true) => format!("「{before} ...」"),
        (true, false) => format!("「... {after}」"),
        (false, false) => format!("「{before} ... {after}」"),
    }
}

fn score_candidate_match(base: &FieldAnchorOccurrence, cand: &FieldAnchorOccurrence) -> i64 {
    let mut score = 0i64;
    if base.part == cand.part && base.zone == cand.zone {
        score += 100;
    } else if base.zone == cand.zone {
        score += 40;
    }
    if base.before_context == cand.before_context && base.after_context == cand.after_context {
        score += 60;
    } else {
        if !base.before_context.is_empty() && base.before_context == cand.before_context {
            score += 25;
        }
        if !base.after_context.is_empty() && base.after_context == cand.after_context {
            score += 25;
        }
    }
    if base.part == cand.part {
        let delta = base.para_index.abs_diff(cand.para_index) as i64;
        if delta == 0 {
            score += 30;
        } else {
            score += (15 - delta).max(0);
        }
    }
    if !base.para_text.is_empty() && base.para_text == cand.para_text {
        score += 15;
    }
    score
}

fn detect_damaged_marker_clue(
    key: &str,
    cand_shell: &SanitizedDotxShell,
    cand_records: &[InternalParaRecord],
) -> Option<(String, usize, String)> {
    let key_lower = key.to_ascii_lowercase();
    for diag in &cand_shell.diagnostics {
        let matches_raw = diag
            .raw_token
            .as_deref()
            .is_some_and(|raw| raw.to_ascii_lowercase().contains(&key_lower));
        let matches_msg = diag.message.to_ascii_lowercase().contains(&key_lower);
        if matches_raw || matches_msg {
            return Some((
                diag.part.clone().unwrap_or_else(|| "prefix".to_string()),
                0,
                format!("检测到占位符格式受损（{}）：{}", diag.code, diag.message),
            ));
        }
    }

    let damaged_patterns = [
        format!("{{{{{key}}}"),
        format!("{{{key}}}}}"),
        format!("{{{key}}}"),
        format!("｛｛{key}｝｝"),
        format!("｛{key}｝"),
        format!("{{{{{key}"),
        format!("{key}}}}}"),
    ];
    for rec in cand_records {
        if !is_meaningful_para(rec) {
            continue;
        }
        for pat in &damaged_patterns {
            if rec.text.contains(pat.as_str()) {
                let part_label = format_part_display_label(&rec.part, &rec.zone);
                return Some((
                    rec.part.clone(),
                    rec.para_index,
                    format!(
                        "在 {part_label} 第 {} 段检测到疑似损坏的字段标记「{pat}」，请定位核对并补标",
                        rec.para_index + 1
                    ),
                ));
            }
        }
    }
    None
}

fn is_field_filled(current_doc_fields: Option<&HashMap<String, String>>, key: &str) -> bool {
    current_doc_fields
        .and_then(|map| map.get(key))
        .is_some_and(|v| !v.trim().is_empty())
}

/// Classifies every baseline fixed-zone field occurrence against a reloaded external Word/WPS edit
/// copy strictly into `matched`, `needsRelocation`, and `invalidated` categories.
pub fn classify_fixed_zone_reload_fields(
    base_shell: &SanitizedDotxShell,
    cand_shell: &SanitizedDotxShell,
    current_doc_fields: Option<&HashMap<String, String>>,
) -> Result<FixedZoneReloadFieldDiffReport, String> {
    let base_records = collect_all_records(base_shell)?;
    let cand_records = collect_all_records(cand_shell)?;
    let base_occs = extract_anchor_occurrences(base_shell, &base_records);
    let cand_occs = extract_anchor_occurrences(cand_shell, &cand_records);

    let mut cand_indices_by_key: HashMap<&str, Vec<usize>> = HashMap::new();
    for (idx, occ) in cand_occs.iter().enumerate() {
        cand_indices_by_key
            .entry(occ.key.as_str())
            .or_default()
            .push(idx);
    }

    let mut used_cand = vec![false; cand_occs.len()];
    let mut paired_candidates: Vec<(usize, Option<usize>)> = Vec::with_capacity(base_occs.len());

    for (b_idx, base) in base_occs.iter().enumerate() {
        let mut best: Option<(i64, usize)> = None;
        if let Some(cands) = cand_indices_by_key.get(base.key.as_str()) {
            for &c_idx in cands {
                if used_cand[c_idx] {
                    continue;
                }
                let sc = score_candidate_match(base, &cand_occs[c_idx]);
                if best.is_none_or(|(best_sc, _)| sc > best_sc) {
                    best = Some((sc, c_idx));
                }
            }
        }
        if let Some((_, c_idx)) = best {
            used_cand[c_idx] = true;
            paired_candidates.push((b_idx, Some(c_idx)));
        } else {
            paired_candidates.push((b_idx, None));
        }
    }

    // Track relative ordering per part to flag reordered fields as `needsRelocation`.
    let mut last_matched_para_by_part: HashMap<String, usize> = HashMap::new();
    let mut matched = Vec::new();
    let mut needs_relocation = Vec::new();
    let mut invalidated = Vec::new();

    for (b_idx, c_opt) in paired_candidates {
        let base = &base_occs[b_idx];
        let affected_filled = is_field_filled(current_doc_fields, &base.key);
        match c_opt {
            Some(c_idx) => {
                let cand = &cand_occs[c_idx];
                let same_part = base.part == cand.part && base.zone == cand.zone;
                let same_para = base.para_index == cand.para_index;
                let context_exact = base.before_context == cand.before_context
                    && base.after_context == cand.after_context;
                let meaningful_ctx =
                    base.before_context.chars().count() + base.after_context.chars().count() >= 2;
                let order_swapped = same_part
                    && last_matched_para_by_part
                        .get(&cand.part)
                        .is_some_and(|&prev_p| cand.para_index < prev_p);

                if same_part {
                    last_matched_para_by_part
                        .entry(cand.part.clone())
                        .and_modify(|p| *p = (*p).max(cand.para_index))
                        .or_insert(cand.para_index);
                }

                let is_clean_match =
                    same_part && context_exact && !order_swapped && (same_para || meaningful_ctx);

                let cand_part_label = format_part_display_label(&cand.part, &cand.zone);
                let base_part_label = format_part_display_label(&base.part, &base.zone);

                if is_clean_match {
                    let clue_summary = if same_para {
                        format!(
                            "位于 {cand_part_label} 第 {} 段，上下文锚点完全一致",
                            cand.para_index + 1
                        )
                    } else {
                        format!(
                            "位于 {cand_part_label} 第 {} 段（原第 {} 段），上下文锚点完全一致",
                            cand.para_index + 1,
                            base.para_index + 1
                        )
                    };
                    matched.push(FixedZoneReloadFieldItem {
                        key: cand.key.clone(),
                        label: cand.label.clone(),
                        status: "matched".to_string(),
                        part: cand.part.clone(),
                        zone: cand.zone.clone(),
                        para_index: cand.para_index,
                        before_context: cand.before_context.clone(),
                        after_context: cand.after_context.clone(),
                        base_part: (!same_part).then(|| base.part.clone()),
                        base_para_index: (!same_para).then_some(base.para_index),
                        base_before_context: None,
                        base_after_context: None,
                        clue_summary,
                        hint: None,
                        affected_filled,
                    });
                } else {
                    let clue_summary = if !same_part {
                        format!(
                            "字段从 {base_part_label} 第 {} 段移动至 {cand_part_label} 第 {} 段",
                            base.para_index + 1,
                            cand.para_index + 1
                        )
                    } else if !context_exact {
                        format!(
                            "位于 {cand_part_label} 第 {} 段，周边文本上下文发生变化（原{} → 现{}）",
                            cand.para_index + 1,
                            context_snippet(&base.before_context, &base.after_context),
                            context_snippet(&cand.before_context, &cand.after_context)
                        )
                    } else if order_swapped {
                        format!(
                            "位于 {cand_part_label} 第 {} 段，字段相对顺序已调整（原第 {} 段）",
                            cand.para_index + 1,
                            base.para_index + 1
                        )
                    } else {
                        format!(
                            "位于 {cand_part_label}，段落位置从第 {} 段迁移至第 {} 段",
                            base.para_index + 1,
                            cand.para_index + 1
                        )
                    };
                    needs_relocation.push(FixedZoneReloadFieldItem {
                        key: cand.key.clone(),
                        label: cand.label.clone(),
                        status: "needsRelocation".to_string(),
                        part: cand.part.clone(),
                        zone: cand.zone.clone(),
                        para_index: cand.para_index,
                        before_context: cand.before_context.clone(),
                        after_context: cand.after_context.clone(),
                        base_part: Some(base.part.clone()),
                        base_para_index: Some(base.para_index),
                        base_before_context: Some(base.before_context.clone()),
                        base_after_context: Some(base.after_context.clone()),
                        clue_summary,
                        hint: Some("点击「定位核对」可在固定区视图核对新位置与语义".to_string()),
                        affected_filled,
                    });
                }
            }
            None => {
                let base_part_label = format_part_display_label(&base.part, &base.zone);
                let (loc_part, loc_para, clue_summary) =
                    match detect_damaged_marker_clue(&base.key, cand_shell, &cand_records) {
                        Some((p, idx, msg)) => (p, idx, msg),
                        None => (
                            base.part.clone(),
                            base.para_index,
                            format!(
                                "原位于 {base_part_label} 第 {} 段的 {{{{{}}}}} 占位符已被移除（原上下文{}）",
                                base.para_index + 1,
                                base.key,
                                context_snippet(&base.before_context, &base.after_context)
                            ),
                        ),
                    };
                invalidated.push(FixedZoneReloadFieldItem {
                    key: base.key.clone(),
                    label: base.label.clone(),
                    status: "invalidated".to_string(),
                    part: loc_part,
                    zone: base.zone.clone(),
                    para_index: loc_para,
                    before_context: base.before_context.clone(),
                    after_context: base.after_context.clone(),
                    base_part: Some(base.part.clone()),
                    base_para_index: Some(base.para_index),
                    base_before_context: Some(base.before_context.clone()),
                    base_after_context: Some(base.after_context.clone()),
                    clue_summary,
                    hint: Some("确认重载后可在固定区重新划词补标，或确认移除该字段".to_string()),
                    affected_filled,
                });
            }
        }
    }

    let base_key_set: HashSet<&str> = base_occs.iter().map(|o| o.key.as_str()).collect();
    let mut added_keys = Vec::new();
    let mut seen_added = HashSet::new();
    for (idx, occ) in cand_occs.iter().enumerate() {
        if !used_cand[idx]
            && !base_key_set.contains(occ.key.as_str())
            && seen_added.insert(occ.key.clone())
        {
            added_keys.push(occ.key.clone());
        }
    }

    let summary = format!(
        "仍匹配 {} 项，需重定位 {} 项，已失效 {} 项{}",
        matched.len(),
        needs_relocation.len(),
        invalidated.len(),
        if added_keys.is_empty() {
            String::new()
        } else {
            format!("，新增 {} 项", added_keys.len())
        }
    );

    Ok(FixedZoneReloadFieldDiffReport {
        matched,
        needs_relocation,
        invalidated,
        added_keys,
        summary,
    })
}
