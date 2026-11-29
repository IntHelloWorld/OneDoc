use super::cross_ref_scan::{for_each_body_cross_reference, CrossRefMatch};
use super::cross_ref_tokens::extract_actual_number_tokens_from_heading;
use super::parser::strip_auto_numbering_prefix;
use super::plan::{compute_heading_numbering_plan, diff_heading_numbers};
use super::{
    ChangedNumberReferenceHit, HeadingComplianceIssue, HeadingComplianceIssueKind,
    HeadingComplianceResult, HeadingComplianceSeverity, HeadingRenumberChange,
};
use crate::models::{DocBlock, HeadingNumbering};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
/// Check headings and body cross-references against the template's numbering configuration.
pub fn check_heading_numbering_compliance(
    blocks: &[DocBlock],
    numbering: &HeadingNumbering,
) -> HeadingComplianceResult {
    let plan = compute_heading_numbering_plan(blocks, numbering);
    let mut issues = Vec::new();
    let mut expected_prefixes = BTreeMap::new();

    let mut valid_chapters = HashSet::new();
    let mut valid_sections = HashSet::new();
    let mut valid_multi_levels = HashSet::new();
    let mut valid_heading_numbers = BTreeSet::new();

    let auto_mode = numbering.enabled;

    for entry in &plan {
        if auto_mode && entry.managed && entry.should_number && !entry.expected_prefix.is_empty() {
            expected_prefixes.insert(entry.block_id.clone(), entry.expected_prefix.clone());
        }

        let effective_prefix_for_tokens = if auto_mode {
            if entry.managed && entry.should_number {
                entry.expected_prefix.as_str()
            } else {
                ""
            }
        } else {
            entry.actual_prefix.as_str()
        };

        if !effective_prefix_for_tokens.is_empty() {
            let tokens =
                extract_actual_number_tokens_from_heading(effective_prefix_for_tokens, entry.level);
            if let Some(raw_norm) = tokens.raw_normalized {
                valid_heading_numbers.insert(raw_norm);
            }
            if let Some(ch) = tokens.chapter_num {
                valid_chapters.insert(ch);
                valid_heading_numbers.insert(format!("ch:{ch}"));
            }
            if let Some(sec) = tokens.section_num {
                valid_sections.insert(sec);
                valid_heading_numbers.insert(format!("sec:{sec}"));
            }
            if let Some(ml) = tokens.multi_level_key {
                valid_multi_levels.insert(ml.clone());
                valid_heading_numbers.insert(ml);
            }
        }

        if auto_mode && entry.managed && entry.should_number {
            if let Some(counters) = entry.counters {
                if entry.level == 1 && counters[0] > 0 {
                    valid_chapters.insert(counters[0]);
                } else if entry.level == 2 && counters[0] > 0 && counters[1] > 0 {
                    valid_multi_levels.insert(format!("{}.{}", counters[0], counters[1]));
                    valid_sections.insert(counters[1]);
                } else if entry.level == 3 && counters[0] > 0 && counters[1] > 0 && counters[2] > 0
                {
                    valid_multi_levels
                        .insert(format!("{}.{}.{}", counters[0], counters[1], counters[2]));
                } else if entry.level == 4
                    && counters[0] > 0
                    && counters[1] > 0
                    && counters[2] > 0
                    && counters[3] > 0
                {
                    valid_multi_levels.insert(format!(
                        "{}.{}.{}.{}",
                        counters[0], counters[1], counters[2], counters[3]
                    ));
                }
            }
        }

        if !auto_mode || !entry.managed || entry.raw_numbered == Some(false) {
            continue;
        }

        let stored_prefix = entry.raw_num_prefix.as_deref().map(str::trim).unwrap_or("");
        let stripped = strip_auto_numbering_prefix(&entry.raw_text, entry.level, numbering, true);
        let residual_prefix = if !stored_prefix.is_empty() {
            stored_prefix.to_string()
        } else if stripped.stripped {
            stripped.prefix.unwrap_or_default()
        } else {
            String::new()
        };

        if !residual_prefix.is_empty() {
            issues.push(HeadingComplianceIssue {
                kind: HeadingComplianceIssueKind::HeadingManualPrefix,
                severity: HeadingComplianceSeverity::Warning,
                block_id: entry.block_id.clone(),
                message: format!(
                    "自动编号模式下，标题“{}”仍残留手写编号前缀“{}”，可能导致渲染或导出出现双重编号",
                    entry.raw_text, residual_prefix
                ),
                suggestion: "自动剥离残留的手写编号前缀，仅保留纯语义标题文本".to_string(),
                auto_fixable: true,
                expected_prefix: Some(if entry.should_number {
                    entry.expected_prefix.clone()
                } else {
                    String::new()
                }),
                actual_prefix: Some(residual_prefix),
                reference_text: None,
            });
        }
    }

    let has_any_numbered_headings =
        !valid_chapters.is_empty() || !valid_multi_levels.is_empty() || !valid_sections.is_empty();

    if has_any_numbered_headings {
        let mut seen_refs_per_block = HashSet::new();
        let mut emit_stale = |bid: &str, ref_text: String, expected_target: String| {
            let dedup_key = format!("{bid}::{ref_text}");
            if !seen_refs_per_block.insert(dedup_key) {
                return;
            }
            issues.push(HeadingComplianceIssue {
                kind: HeadingComplianceIssueKind::StaleCrossReference,
                severity: HeadingComplianceSeverity::Warning,
                block_id: bid.to_string(),
                message: format!(
                    "正文交叉引用“{ref_text}”指向的“{expected_target}”在当前文档章节中不存在，可能因增删或重排章节已过期"
                ),
                suggestion: "核对文档大纲并更新该处交叉引用的章节编号".to_string(),
                auto_fixable: false,
                expected_prefix: None,
                actual_prefix: None,
                reference_text: Some(ref_text),
            });
        };

        for_each_body_cross_reference(blocks, |bid, ref_match| match ref_match {
            CrossRefMatch::Chapter {
                ref_text,
                num_raw,
                chap_num,
            } => {
                if !valid_chapters.is_empty() && !valid_chapters.contains(&chap_num) {
                    emit_stale(bid, ref_text, format!("第{num_raw}章"));
                }
            }
            CrossRefMatch::Multi { ref_text, sec_key } => {
                if !valid_multi_levels.contains(&sec_key)
                    && (!valid_multi_levels.is_empty() || !valid_chapters.is_empty())
                {
                    emit_stale(bid, ref_text, format!("{sec_key} 节"));
                }
            }
            CrossRefMatch::Section {
                ref_text,
                num_raw,
                sec_num,
            } => {
                if !valid_sections.contains(&sec_num) && !valid_chapters.contains(&sec_num) {
                    emit_stale(bid, ref_text, format!("第{num_raw}节"));
                }
            }
            CrossRefMatch::EnMulti {
                ref_text,
                label,
                sec_key,
            } => {
                if !valid_multi_levels.contains(&sec_key) {
                    emit_stale(bid, ref_text, format!("{label} {sec_key}"));
                }
            }
            CrossRefMatch::EnChapter {
                ref_text,
                label,
                num,
            } => {
                if !valid_chapters.is_empty() && !valid_chapters.contains(&num) {
                    emit_stale(bid, ref_text, format!("{label} {num}"));
                }
            }
            CrossRefMatch::EnSection {
                ref_text,
                label,
                num,
            } => {
                if !valid_sections.contains(&num) && !valid_chapters.contains(&num) {
                    emit_stale(bid, ref_text, format!("{label} {num}"));
                }
            }
        });
    }

    HeadingComplianceResult {
        issues,
        expected_prefixes,
        valid_heading_numbers,
    }
}

/// Find body cross-references pointing to headings whose numbers shifted between edits.
pub fn find_references_to_changed_numbers(
    blocks: &[DocBlock],
    changes: &[HeadingRenumberChange],
) -> Vec<ChangedNumberReferenceHit> {
    if changes.is_empty() {
        return Vec::new();
    }

    let mut shifted_chapters: HashMap<u32, &HeadingRenumberChange> = HashMap::new();
    let mut shifted_sections: HashMap<u32, &HeadingRenumberChange> = HashMap::new();
    let mut shifted_multi_levels: HashMap<String, &HeadingRenumberChange> = HashMap::new();

    for ch in changes {
        if ch.old_prefix.trim().is_empty() {
            continue;
        }
        let lvl = ch.level.clamp(1, 4);
        let old_tok = extract_actual_number_tokens_from_heading(&ch.old_prefix, lvl);
        let new_tok = extract_actual_number_tokens_from_heading(&ch.new_prefix, lvl);

        if let Some(old_ch) = old_tok.chapter_num {
            if Some(old_ch) != new_tok.chapter_num {
                shifted_chapters.insert(old_ch, ch);
            }
        }
        if let Some(old_sec) = old_tok.section_num {
            if Some(old_sec) != new_tok.section_num {
                shifted_sections.insert(old_sec, ch);
            }
        }
        if let Some(old_ml) = old_tok.multi_level_key {
            if Some(&old_ml) != new_tok.multi_level_key.as_ref() {
                shifted_multi_levels.insert(old_ml, ch);
            }
        }
    }

    if shifted_chapters.is_empty() && shifted_sections.is_empty() && shifted_multi_levels.is_empty()
    {
        return Vec::new();
    }

    let mut hits = Vec::new();
    let mut seen = HashSet::new();

    let mut record_hit = |bid: &str, reference_text: String, change: &HeadingRenumberChange| {
        let key = format!("{bid}::{reference_text}::{}", change.block_id);
        if !seen.insert(key) {
            return;
        }
        let old_p = change.old_prefix.trim();
        let new_p = if change.new_prefix.trim().is_empty() {
            "(无编号)"
        } else {
            change.new_prefix.trim()
        };
        hits.push(ChangedNumberReferenceHit {
            block_id: bid.to_string(),
            reference_text: reference_text.clone(),
            heading_block_id: change.block_id.clone(),
            heading_text: change.text.clone(),
            old_prefix: change.old_prefix.clone(),
            new_prefix: change.new_prefix.clone(),
            message: format!(
                "正文交叉引用“{reference_text}”对应的原标题“{old_p} {}”已重排为“{new_p} {}”，请确认引用是否需要同步更新",
                change.text, change.text
            ),
            suggestion: format!("将“{reference_text}”核对更新为新编号“{new_p}”"),
        });
    };

    for_each_body_cross_reference(blocks, |bid, ref_match| match ref_match {
        CrossRefMatch::Chapter {
            ref_text, chap_num, ..
        } => {
            if let Some(ch) = shifted_chapters.get(&chap_num) {
                record_hit(bid, ref_text, ch);
            }
        }
        CrossRefMatch::Multi { ref_text, sec_key }
        | CrossRefMatch::EnMulti {
            ref_text, sec_key, ..
        } => {
            if let Some(ch) = shifted_multi_levels.get(&sec_key) {
                record_hit(bid, ref_text, ch);
            }
        }
        CrossRefMatch::Section {
            ref_text, sec_num, ..
        } => {
            if let Some(ch) = shifted_sections.get(&sec_num) {
                record_hit(bid, ref_text, ch);
            }
        }
        CrossRefMatch::EnChapter { ref_text, num, .. } => {
            if let Some(ch) = shifted_chapters.get(&num) {
                record_hit(bid, ref_text, ch);
            }
        }
        CrossRefMatch::EnSection { ref_text, num, .. } => {
            if let Some(ch) = shifted_sections
                .get(&num)
                .or_else(|| shifted_chapters.get(&num))
            {
                record_hit(bid, ref_text, ch);
            }
        }
    });

    hits
}

pub fn find_references_between_number_maps(
    blocks: &[DocBlock],
    prev_numbers: &BTreeMap<String, String>,
    next_numbers: &BTreeMap<String, String>,
) -> Vec<ChangedNumberReferenceHit> {
    let changes = diff_heading_numbers(prev_numbers, next_numbers, blocks);
    find_references_to_changed_numbers(blocks, &changes)
}
