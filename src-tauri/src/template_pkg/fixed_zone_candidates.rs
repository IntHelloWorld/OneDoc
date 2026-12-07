use super::fixed_zone_para::{
    count_non_overlapping_before, is_synthetic_locked_text, InternalParaRecord,
};
use crate::models::{FixedZoneAltBranch, FixedZoneAltPairingStatus, FixedZoneFieldCandidate};
use std::collections::HashSet;

fn suggest_key_for_match(
    para_text: &str,
    char_start: usize,
    matched: &str,
    pattern_kind: &str,
    used_keys: &mut HashSet<String>,
    counter: &mut usize,
) -> String {
    let base = if pattern_kind == "date_blank" {
        "date".to_string()
    } else {
        let inner = matched
            .trim_start_matches(['【', '[', '（', '(', '_', '＿'])
            .trim_end_matches(['】', ']', '）', ')', '_', '＿'])
            .trim();
        let before: String = para_text.chars().take(char_start).collect();
        let combined = format!("{before} {inner}");
        if combined.contains("甲方") {
            "party_a".to_string()
        } else if combined.contains("乙方") {
            "party_b".to_string()
        } else if combined.contains("日期") || combined.contains("时间") {
            "date".to_string()
        } else if combined.contains("编号") || combined.contains("文号") {
            "doc_no".to_string()
        } else if combined.contains("单位")
            || combined.contains("公司")
            || combined.contains("机构")
        {
            "organization".to_string()
        } else if combined.contains("项目") {
            "project_name".to_string()
        } else if combined.contains("名称") || combined.contains("标题") {
            "title_field".to_string()
        } else if combined.contains("联系人") || combined.contains("姓名") {
            "contact_name".to_string()
        } else if combined.contains("电话") {
            "phone".to_string()
        } else if combined.contains("金额") {
            "amount".to_string()
        } else {
            let ascii: String = inner
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() {
                        c.to_ascii_lowercase()
                    } else {
                        '_'
                    }
                })
                .collect();
            let trimmed = ascii.trim_matches('_').to_string();
            if !trimmed.is_empty()
                && trimmed.as_bytes()[0].is_ascii_alphabetic()
                && trimmed != "body"
            {
                trimmed
            } else {
                *counter += 1;
                format!("field_{}", *counter)
            }
        }
    };

    let mut candidate = base.clone();
    let mut suffix = 2usize;
    while !used_keys.insert(candidate.clone()) {
        candidate = format!("{base}_{suffix}");
        suffix += 1;
    }
    candidate
}

pub(crate) fn scan_candidates_in_para(
    rec: &InternalParaRecord,
    used_keys: &mut HashSet<String>,
    counter: &mut usize,
    out: &mut Vec<FixedZoneFieldCandidate>,
) {
    // Skip duplicate Fallback candidates when AlternateContent is paired (Choice drives both).
    if rec.alt_pairing_status == Some(FixedZoneAltPairingStatus::Paired)
        && rec.alt_path.last().map(|x| x.1) == Some(FixedZoneAltBranch::Fallback)
    {
        return;
    }
    if rec.text.is_empty() {
        return;
    }

    let chars: Vec<char> = rec.text.chars().collect();
    let n = chars.len();
    let mut claimed = vec![false; n];

    // Never propose candidates over existing {{...}} tokens, non-text barriers, or synthetic labels.
    for tok in &rec.existing_tokens {
        let s = tok.char_start.min(n);
        let e = tok.char_end.min(n);
        claimed[s..e].fill(true);
    }
    for span in &rec.locked_spans {
        if span.kind == "non_text_barrier" || is_synthetic_locked_text(&span.text) {
            let s = span.char_start.min(n);
            let e = span.char_end.min(n);
            claimed[s..e].fill(true);
        }
    }

    let is_blank_ws = |c: char| matches!(c, ' ' | '\u{00A0}' | '\u{3000}');
    let is_underline = |c: char| matches!(c, '_' | '＿');
    let mut raw_hits: Vec<(usize, usize, &'static str)> = Vec::new();

    // 1. Date blanks: e.g. ____年__月__日 / 20  年  月  日 / ____/__/__ / ____-__-__
    let mut i = 0usize;
    while i < n {
        if claimed[i] {
            i += 1;
            continue;
        }
        if let Some(end) = match_cn_date_blank(&chars, i, &claimed) {
            raw_hits.push((i, end, "date_blank"));
            for slot in &mut claimed[i..end] {
                *slot = true;
            }
            i = end;
            continue;
        }
        if let Some(end) = match_sep_date_blank(&chars, i, &claimed) {
            raw_hits.push((i, end, "date_blank"));
            for slot in &mut claimed[i..end] {
                *slot = true;
            }
            i = end;
            continue;
        }
        i += 1;
    }

    // 2. Bracket placeholders: 【...】 / [...] / （   ） / (   ) / （____）
    i = 0;
    while i < n {
        if claimed[i] {
            i += 1;
            continue;
        }
        let open = chars[i];
        let close_opt = match open {
            '【' => Some(('】', false)),
            '[' => Some((']', false)),
            '（' => Some(('）', true)),
            '(' => Some((')', true)),
            _ => None,
        };
        if let Some((close_ch, blanks_only)) = close_opt {
            let mut j = i + 1;
            let mut ok = false;
            while j < n && (j - i) <= 48 {
                if claimed[j] || chars[j] == '\n' || chars[j] == '\t' || chars[j] == open {
                    break;
                }
                if chars[j] == close_ch {
                    let inner_len = j - (i + 1);
                    let valid_inner = if blanks_only {
                        inner_len >= 1
                            && chars[i + 1..j]
                                .iter()
                                .all(|&c| is_blank_ws(c) || is_underline(c))
                    } else {
                        inner_len >= 1 && !chars[i + 1..j].iter().all(|&c| c == '\t' || c == '\n')
                    };
                    if valid_inner {
                        ok = true;
                        let end = j + 1;
                        raw_hits.push((i, end, "bracket_placeholder"));
                        for slot in &mut claimed[i..end] {
                            *slot = true;
                        }
                        i = end;
                    }
                    break;
                }
                j += 1;
            }
            if ok {
                continue;
            }
        }
        i += 1;
    }

    // 3. Underline blanks: __+ / ＿＿+
    i = 0;
    while i < n {
        if claimed[i] || !is_underline(chars[i]) {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < n && !claimed[j] && is_underline(chars[j]) {
            j += 1;
        }
        if j - i >= 2 {
            raw_hits.push((i, j, "underline_blank"));
            for slot in &mut claimed[i..j] {
                *slot = true;
            }
            i = j;
        } else {
            i += 1;
        }
    }

    raw_hits.sort_by_key(|h| h.0);

    for (char_start, char_end, pattern_kind) in raw_hits {
        let matched_text: String = chars[char_start..char_end].iter().collect();
        let occ = count_non_overlapping_before(&rec.text, &matched_text, char_start);

        let overlapping_locked = rec
            .locked_spans
            .iter()
            .find(|s| s.char_start < char_end && s.char_end > char_start);

        let (can_auto_rewrite, blocked_reason) = if let Some(lock) = overlapping_locked {
            (
                false,
                Some(format!("位于受保护的{}区间内，不支持自动改写", lock.label)),
            )
        } else if rec.alt_pairing_status == Some(FixedZoneAltPairingStatus::Unpaired) {
            (
                false,
                rec.alt_blocked_reason.clone().or_else(|| {
                    Some("非对称 AlternateContent 分支，请使用「在 Word 中微调固定区」".to_string())
                }),
            )
        } else {
            (true, None)
        };

        let suggested_key = suggest_key_for_match(
            &rec.text,
            char_start,
            &matched_text,
            pattern_kind,
            used_keys,
            counter,
        );
        let alt_branch = rec.alt_path.last().map(|x| x.1);
        let paired_para_index = rec.paired_para_indices.first().copied();
        let candidate_id = format!(
            "{}:{}:{}:{}:{}",
            rec.part, rec.para_index, char_start, char_end, occ
        );

        out.push(FixedZoneFieldCandidate {
            candidate_id,
            part: rec.part.clone(),
            zone: rec.zone.clone(),
            para_index: rec.para_index,
            char_start,
            char_end,
            occurrence_index: occ,
            matched_text,
            pattern_kind: pattern_kind.to_string(),
            suggested_key,
            default_selected: false,
            can_auto_rewrite,
            blocked_reason,
            alt_branch,
            alt_pairing_status: rec.alt_pairing_status,
            paired_para_index,
        });
    }
}

fn match_cn_date_blank(chars: &[char], start: usize, claimed: &[bool]) -> Option<usize> {
    let n = chars.len();
    let is_slot =
        |c: char| matches!(c, '_' | '＿' | ' ' | '\u{00A0}' | '\u{3000}') || c.is_ascii_digit();
    let is_blank = |c: char| matches!(c, '_' | '＿' | ' ' | '\u{00A0}' | '\u{3000}');

    let mut pos = start;
    let mut has_blank = false;
    let mut y_len = 0usize;
    while pos < n && !claimed[pos] && y_len < 6 && is_slot(chars[pos]) {
        if is_blank(chars[pos]) {
            has_blank = true;
        }
        pos += 1;
        y_len += 1;
    }
    if y_len == 0 || pos >= n || claimed[pos] || chars[pos] != '年' {
        return None;
    }
    pos += 1;

    let mut m_len = 0usize;
    while pos < n && !claimed[pos] && m_len < 5 && is_slot(chars[pos]) {
        if is_blank(chars[pos]) {
            has_blank = true;
        }
        pos += 1;
        m_len += 1;
    }
    if m_len == 0 || pos >= n || claimed[pos] || chars[pos] != '月' {
        return None;
    }
    pos += 1;

    let after_month = pos;
    let mut d_len = 0usize;
    while pos < n && !claimed[pos] && d_len < 5 && is_slot(chars[pos]) {
        if is_blank(chars[pos]) {
            has_blank = true;
        }
        pos += 1;
        d_len += 1;
    }
    let end = if d_len > 0 && pos < n && !claimed[pos] && chars[pos] == '日' {
        pos + 1
    } else {
        after_month
    };
    if has_blank {
        Some(end)
    } else {
        None
    }
}

fn match_sep_date_blank(chars: &[char], start: usize, claimed: &[bool]) -> Option<usize> {
    let n = chars.len();
    let mut pos = start;
    let mut u1 = 0usize;
    while pos < n && !claimed[pos] && chars[pos] == '_' && u1 < 6 {
        pos += 1;
        u1 += 1;
    }
    if u1 < 2 || pos >= n || claimed[pos] {
        return None;
    }
    let sep = chars[pos];
    if sep != '/' && sep != '-' {
        return None;
    }
    pos += 1;

    let mut u2 = 0usize;
    while pos < n && !claimed[pos] && chars[pos] == '_' && u2 < 4 {
        pos += 1;
        u2 += 1;
    }
    if u2 < 1 || pos >= n || claimed[pos] || chars[pos] != sep {
        return None;
    }
    pos += 1;

    let mut u3 = 0usize;
    while pos < n && !claimed[pos] && chars[pos] == '_' && u3 < 4 {
        pos += 1;
        u3 += 1;
    }
    if u3 >= 1 {
        Some(pos)
    } else {
        None
    }
}
