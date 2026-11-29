use crate::common::text::runs_plain_text;
use crate::models::{DocBlock, HeadingNumbering};
use crate::numbering::numerals::{is_zh_num_char, parse_chinese_numeral};
use crate::numbering::parser::strip_auto_numbering_prefix;
use crate::numbering::plan::{compute_heading_numbering_plan, diff_heading_numbers};
use crate::numbering::{
    ChangedNumberReferenceHit, HeadingComplianceIssue, HeadingComplianceIssueKind,
    HeadingComplianceResult, HeadingComplianceSeverity, HeadingRenumberChange,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

#[derive(Default, Debug, Clone)]
struct ExtractedHeadingTokens {
    chapter_num: Option<u32>,
    section_num: Option<u32>,
    multi_level_key: Option<String>,
    raw_normalized: Option<String>,
}

fn find_first_multi_level_digits(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            if let Some((end, extra_segs)) = match_multi_level_digits_at(bytes, i) {
                if extra_segs >= 1 {
                    return Some(s[i..end].to_string());
                }
            }
        }
        i += 1;
    }
    None
}

/// Matches `\d{1,3}(?:\.\d{1,3}){1,3}` starting at byte offset `start`.
/// Returns `Some((end_byte, extra_segment_count))` where `extra_segment_count` is 1..=3.
fn match_multi_level_digits_at(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    if start >= bytes.len() || !bytes[start].is_ascii_digit() {
        return None;
    }
    let mut pos = start;
    let mut first_len = 0usize;
    while first_len < 3 && pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
        first_len += 1;
    }
    let mut extra_segs = 0usize;
    while extra_segs < 3 && pos < bytes.len() && bytes[pos] == b'.' {
        let seg_start = pos + 1;
        if seg_start >= bytes.len() || !bytes[seg_start].is_ascii_digit() {
            break;
        }
        let mut seg_len = 0usize;
        while seg_len < 3
            && seg_start + seg_len < bytes.len()
            && bytes[seg_start + seg_len].is_ascii_digit()
        {
            seg_len += 1;
        }
        pos = seg_start + seg_len;
        extra_segs += 1;
    }
    if extra_segs >= 1 {
        Some((pos, extra_segs))
    } else {
        None
    }
}

fn take_zh_or_digits_unbounded(s: &str) -> Option<usize> {
    let zh_len: usize = s
        .chars()
        .take_while(|&c| is_zh_num_char(c))
        .map(char::len_utf8)
        .sum();
    if zh_len > 0 {
        return Some(zh_len);
    }
    let digit_len = s.bytes().take_while(u8::is_ascii_digit).count();
    if digit_len > 0 {
        return Some(digit_len);
    }
    None
}

fn find_di_num_unit(s: &str, unit: char) -> Option<&str> {
    for (idx, ch) in s.char_indices() {
        if ch != '第' {
            continue;
        }
        let after_di = &s[idx + '第'.len_utf8()..];
        let Some(num_len) = take_zh_or_digits_unbounded(after_di) else {
            continue;
        };
        let after_num = &after_di[num_len..];
        if after_num.starts_with(unit) {
            return Some(&after_di[..num_len]);
        }
    }
    None
}

fn find_first_single_numeral(s: &str) -> Option<&str> {
    for (idx, ch) in s.char_indices() {
        if is_zh_num_char(ch) {
            let len: usize = s[idx..]
                .chars()
                .take_while(|&c| is_zh_num_char(c))
                .map(char::len_utf8)
                .sum();
            return Some(&s[idx..idx + len]);
        }
        if ch.is_ascii_digit() {
            let len = s[idx..]
                .bytes()
                .take(3)
                .take_while(u8::is_ascii_digit)
                .count();
            return Some(&s[idx..idx + len]);
        }
    }
    None
}

fn extract_actual_number_tokens_from_heading(prefix: &str, level: u8) -> ExtractedHeadingTokens {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return ExtractedHeadingTokens::default();
    }

    let mut out = ExtractedHeadingTokens {
        raw_normalized: Some(trimmed.to_string()),
        ..Default::default()
    };

    if let Some(multi) = find_first_multi_level_digits(trimmed) {
        out.multi_level_key = Some(multi);
        return out;
    }

    if let Some(raw) = find_di_num_unit(trimmed, '章') {
        out.chapter_num = parse_chinese_numeral(raw);
        return out;
    }

    if let Some(raw) = find_di_num_unit(trimmed, '节') {
        out.section_num = parse_chinese_numeral(raw);
        return out;
    }

    if let Some(raw) = find_first_single_numeral(trimmed) {
        if let Some(n) = parse_chinese_numeral(raw) {
            if level == 1 {
                out.chapter_num = Some(n);
            } else if level == 2 {
                out.section_num = Some(n);
            }
        }
    }

    out
}

/// Exhaustive body-text extraction across all 13 `DocBlock` variants (zero `_ =>`).
fn extract_block_body_text(block: &DocBlock) -> Option<String> {
    match block {
        DocBlock::Paragraph { runs, .. } => Some(runs_plain_text(runs)),
        DocBlock::Quote { title, text, .. } => Some(
            format!("{} {}", title.as_deref().unwrap_or(""), text)
                .trim()
                .to_string(),
        ),
        DocBlock::List { items, .. } => Some(
            items
                .iter()
                .map(|it| runs_plain_text(it))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        DocBlock::Table {
            caption,
            headers,
            rows,
            ..
        } => {
            let mut parts = Vec::with_capacity(1 + headers.len() + rows.len());
            parts.push(caption.as_deref().unwrap_or(""));
            for h in headers {
                parts.push(h.as_str());
            }
            for row in rows {
                for cell in row {
                    parts.push(cell.as_str());
                }
            }
            Some(parts.join("\n"))
        }
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Image { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::SectionBreak { .. }
        | DocBlock::Toc { .. } => None,
    }
}

fn block_id(block: &DocBlock) -> &str {
    match block {
        DocBlock::Title { id, .. }
        | DocBlock::Subtitle { id, .. }
        | DocBlock::Heading { id, .. }
        | DocBlock::Paragraph { id, .. }
        | DocBlock::List { id, .. }
        | DocBlock::Quote { id, .. }
        | DocBlock::CodeBlock { id, .. }
        | DocBlock::Table { id, .. }
        | DocBlock::Divider { id, .. }
        | DocBlock::Image { id, .. }
        | DocBlock::PageBreak { id, .. }
        | DocBlock::SectionBreak { id, .. }
        | DocBlock::Toc { id, .. } => id,
    }
}

/// Ignore citations preceded closely by `《...》` (e.g., `见《合同法》第五章`).
fn is_external_law_or_book_reference(text: &str, match_byte_start: usize) -> bool {
    let prefix = &text[..match_byte_start];
    let window_chars: Vec<char> = prefix
        .chars()
        .rev()
        .take(24)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let window: String = window_chars.into_iter().collect();
    let trimmed = window.trim_end();
    let Some(before_close) = trimmed.strip_suffix('》') else {
        return false;
    };
    let Some(open_pos) = before_close.rfind('《') else {
        return false;
    };
    let inner = &before_close[open_pos + '《'.len_utf8()..];
    let char_count = inner.chars().count();
    (1..=20).contains(&char_count) && !inner.contains('》')
}

enum CrossRefMatch {
    Chapter {
        ref_text: String,
        num_raw: String,
        chap_num: u32,
    },
    Multi {
        ref_text: String,
        sec_key: String,
    },
    Section {
        ref_text: String,
        num_raw: String,
        sec_num: u32,
    },
    EnChapter {
        ref_text: String,
        label: String,
        num: u32,
    },
    EnSection {
        ref_text: String,
        label: String,
        num: u32,
    },
    EnMulti {
        ref_text: String,
        label: String,
        sec_key: String,
    },
}

fn take_ws_bytes(s: &str) -> usize {
    s.chars()
        .take_while(|c| c.is_whitespace())
        .map(char::len_utf8)
        .sum()
}

fn starts_with_any<'a>(s: &str, candidates: &[&'a str]) -> Option<&'a str> {
    candidates.iter().copied().find(|&c| s.starts_with(c))
}

fn is_ascii_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn starts_with_cs_word(s: &str, word: &str) -> bool {
    let bytes = s.as_bytes();
    let w = word.as_bytes();
    if bytes.len() < w.len() || &bytes[..w.len()] != w {
        return false;
    }
    match bytes.get(w.len()) {
        Some(&next) => !is_ascii_word_byte(next),
        None => true,
    }
}

/// Negative lookahead for Branch B of `multiSecRefRe`:
/// `(?!\s*(?:[\d.%％万亿元倍年月日版米吨]|公里|千瓦|GB\b|MB\b|TB\b|G\b|ms\b|Hz\b))`
fn is_multi_ref_blocked_tail(tail: &str) -> bool {
    let trimmed = tail.trim_start();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(first) = trimmed.chars().next() {
        if first.is_ascii_digit()
            || matches!(
                first,
                '.' | '%'
                    | '％'
                    | '万'
                    | '亿'
                    | '元'
                    | '倍'
                    | '年'
                    | '月'
                    | '日'
                    | '版'
                    | '米'
                    | '吨'
            )
        {
            return true;
        }
    }
    trimmed.starts_with("公里")
        || trimmed.starts_with("千瓦")
        || starts_with_cs_word(trimmed, "GB")
        || starts_with_cs_word(trimmed, "MB")
        || starts_with_cs_word(trimmed, "TB")
        || starts_with_cs_word(trimmed, "G")
        || starts_with_cs_word(trimmed, "ms")
        || starts_with_cs_word(trimmed, "Hz")
}

fn try_match_chapter_ref_at(s: &str) -> Option<(usize, String)> {
    const LEADS: &[&str] = &["参见", "详见", "参阅", "参考", "见", "如", "据", "在"];
    const TAILS: &[&str] = &["所述", "所示", "规定", "内容", "要求"];

    if let Some(lead) = starts_with_any(s, LEADS) {
        let mut pos = lead.len();
        pos += take_ws_bytes(&s[pos..]);
        if let Some(after_di) = s[pos..].strip_prefix('第') {
            pos += '第'.len_utf8();
            if let Some(num_len) = take_zh_or_digits_unbounded(after_di) {
                let num_raw = &after_di[..num_len];
                pos += num_len;
                if s[pos..].starts_with('章') {
                    pos += '章'.len_utf8();
                    return Some((pos, num_raw.to_string()));
                }
            }
        }
    }

    if let Some(after_di) = s.strip_prefix('第') {
        let mut pos = '第'.len_utf8();
        if let Some(num_len) = take_zh_or_digits_unbounded(after_di) {
            let num_raw = &after_di[..num_len];
            pos += num_len;
            if s[pos..].starts_with('章') {
                pos += '章'.len_utf8();
                if let Some(tail) = starts_with_any(&s[pos..], TAILS) {
                    pos += tail.len();
                    return Some((pos, num_raw.to_string()));
                }
            }
        }
    }

    None
}

fn try_match_multi_sec_ref_at(s: &str) -> Option<(usize, String)> {
    const LEADS_ALL: &[&str] = &["参见", "详见", "参阅", "参考", "见", "如"];
    const LEADS_STRICT: &[&str] = &["参见", "详见", "参阅", "见"];
    const UNITS: &[&str] = &["小节", "节", "章", "部分"];

    // Branch A: `(?:见|参见|详见|参阅|参考|如)\s*第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})\s*(?:小?节|章|部分)`
    if let Some(lead) = starts_with_any(s, LEADS_ALL) {
        let mut pos = lead.len();
        pos += take_ws_bytes(&s[pos..]);
        if s[pos..].starts_with('第') {
            pos += '第'.len_utf8();
        }
        pos += take_ws_bytes(&s[pos..]);
        if let Some((num_end, _)) = match_multi_level_digits_at(s.as_bytes(), pos) {
            let sec_key = &s[pos..num_end];
            let mut after_num = num_end;
            after_num += take_ws_bytes(&s[after_num..]);
            if let Some(unit) = starts_with_any(&s[after_num..], UNITS) {
                return Some((after_num + unit.len(), sec_key.to_string()));
            }
        }
    }

    // Branch B: `(?:见|参见|详见|参阅)\s*第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})(?!\s*...)`
    if let Some(lead) = starts_with_any(s, LEADS_STRICT) {
        let mut pos = lead.len();
        pos += take_ws_bytes(&s[pos..]);
        if s[pos..].starts_with('第') {
            pos += '第'.len_utf8();
        }
        pos += take_ws_bytes(&s[pos..]);
        if let Some((num_end, _)) = match_multi_level_digits_at(s.as_bytes(), pos) {
            let sec_key = &s[pos..num_end];
            if !is_multi_ref_blocked_tail(&s[num_end..]) {
                return Some((num_end, sec_key.to_string()));
            }
        }
    }

    // Branch C: `第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})\s*小?节`
    {
        let mut pos = 0usize;
        if s[pos..].starts_with('第') {
            pos += '第'.len_utf8();
        }
        pos += take_ws_bytes(&s[pos..]);
        if let Some((num_end, _)) = match_multi_level_digits_at(s.as_bytes(), pos) {
            let sec_key = &s[pos..num_end];
            let mut after_num = num_end;
            after_num += take_ws_bytes(&s[after_num..]);
            if let Some(unit) = starts_with_any(&s[after_num..], &["小节", "节"]) {
                return Some((after_num + unit.len(), sec_key.to_string()));
            }
        }
    }

    None
}

fn try_match_single_sec_ref_at(s: &str) -> Option<(usize, String)> {
    const LEADS: &[&str] = &["参见", "详见", "参阅", "参考", "见", "如"];
    let lead = starts_with_any(s, LEADS)?;
    let mut pos = lead.len();
    pos += take_ws_bytes(&s[pos..]);
    let after_di = s[pos..].strip_prefix('第')?;
    pos += '第'.len_utf8();
    let num_len = take_zh_or_digits_unbounded(after_di)?;
    let num_raw = &after_di[..num_len];
    pos += num_len;
    if s[pos..].starts_with('节') {
        pos += '节'.len_utf8();
        Some((pos, num_raw.to_string()))
    } else {
        None
    }
}

fn try_match_en_ref_at(full: &str, start: usize) -> Option<(usize, String, String)> {
    // Word boundary before `see` / `refer`
    if start > 0 && is_ascii_word_byte(full.as_bytes()[start - 1]) {
        return None;
    }
    let s = &full[start..];
    let bytes = s.as_bytes();
    let mut pos = if bytes.len() >= 3 && bytes[..3].eq_ignore_ascii_case(b"see") {
        3usize
    } else if bytes.len() >= 5 && bytes[..5].eq_ignore_ascii_case(b"refer") {
        let ws1 = take_ws_bytes(&s[5..]);
        if ws1 == 0 {
            return None;
        }
        let after_ws1 = 5 + ws1;
        if bytes.len() < after_ws1 + 2
            || !bytes[after_ws1..after_ws1 + 2].eq_ignore_ascii_case(b"to")
        {
            return None;
        }
        after_ws1 + 2
    } else {
        return None;
    };

    let ws_before_label = take_ws_bytes(&s[pos..]);
    if ws_before_label == 0 {
        return None;
    }
    pos += ws_before_label;

    let label_start = pos;
    let label_len = if bytes.len() >= pos + 7
        && (bytes[pos..pos + 7].eq_ignore_ascii_case(b"chapter")
            || bytes[pos..pos + 7].eq_ignore_ascii_case(b"section"))
    {
        7
    } else if bytes.len() >= pos + 4 && bytes[pos..pos + 4].eq_ignore_ascii_case(b"sec.") {
        4
    } else if bytes.len() >= pos + 3 && bytes[pos..pos + 3].eq_ignore_ascii_case(b"sec") {
        3
    } else {
        return None;
    };
    let label = s[label_start..label_start + label_len].to_string();
    pos += label_len;

    let ws_before_num = take_ws_bytes(&s[pos..]);
    if ws_before_num == 0 {
        return None;
    }
    pos += ws_before_num;

    // `\d+(?:\.\d+)*\b`
    let num_start = pos;
    if pos >= bytes.len() || !bytes[pos].is_ascii_digit() {
        return None;
    }
    while pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    while pos + 1 < bytes.len() && bytes[pos] == b'.' && bytes[pos + 1].is_ascii_digit() {
        pos += 1;
        while pos < bytes.len() && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
    }
    if pos < bytes.len() && is_ascii_word_byte(bytes[pos]) {
        return None;
    }
    let ref_num = s[num_start..pos].to_string();
    Some((pos, label, ref_num))
}

fn for_each_body_cross_reference(blocks: &[DocBlock], mut on_hit: impl FnMut(&str, CrossRefMatch)) {
    for block in blocks {
        let Some(text) = extract_block_body_text(block) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let bid = block_id(block);

        // 1. Chapter references
        let mut pos = 0usize;
        while pos < text.len() {
            if let Some((len, num_raw)) = try_match_chapter_ref_at(&text[pos..]) {
                if !is_external_law_or_book_reference(&text, pos) {
                    if let Some(chap_num) = parse_chinese_numeral(&num_raw) {
                        on_hit(
                            bid,
                            CrossRefMatch::Chapter {
                                ref_text: text[pos..pos + len].trim().to_string(),
                                num_raw,
                                chap_num,
                            },
                        );
                    }
                }
                pos += len;
            } else {
                let ch = text[pos..].chars().next().unwrap();
                pos += ch.len_utf8();
            }
        }

        // 2. Multi-level section references
        pos = 0;
        while pos < text.len() {
            if let Some((len, sec_key)) = try_match_multi_sec_ref_at(&text[pos..]) {
                if !is_external_law_or_book_reference(&text, pos) {
                    on_hit(
                        bid,
                        CrossRefMatch::Multi {
                            ref_text: text[pos..pos + len].trim().to_string(),
                            sec_key,
                        },
                    );
                }
                pos += len;
            } else {
                let ch = text[pos..].chars().next().unwrap();
                pos += ch.len_utf8();
            }
        }

        // 3. Single section references
        pos = 0;
        while pos < text.len() {
            if let Some((len, num_raw)) = try_match_single_sec_ref_at(&text[pos..]) {
                if !is_external_law_or_book_reference(&text, pos) {
                    if let Some(sec_num) = parse_chinese_numeral(&num_raw) {
                        on_hit(
                            bid,
                            CrossRefMatch::Section {
                                ref_text: text[pos..pos + len].trim().to_string(),
                                num_raw,
                                sec_num,
                            },
                        );
                    }
                }
                pos += len;
            } else {
                let ch = text[pos..].chars().next().unwrap();
                pos += ch.len_utf8();
            }
        }

        // 4. English references (`see`/`refer to` `Chapter`/`Section`/`Sec.`)
        pos = 0;
        while pos < text.len() {
            if let Some((len, label, ref_num)) = try_match_en_ref_at(&text, pos) {
                let ref_text = text[pos..pos + len].trim().to_string();
                if ref_num.contains('.') {
                    on_hit(
                        bid,
                        CrossRefMatch::EnMulti {
                            ref_text,
                            label,
                            sec_key: ref_num,
                        },
                    );
                } else if let Ok(num) = ref_num.parse::<u32>() {
                    if label.to_ascii_lowercase().starts_with("chap") {
                        on_hit(
                            bid,
                            CrossRefMatch::EnChapter {
                                ref_text,
                                label,
                                num,
                            },
                        );
                    } else {
                        on_hit(
                            bid,
                            CrossRefMatch::EnSection {
                                ref_text,
                                label,
                                num,
                            },
                        );
                    }
                }
                pos += len;
            } else {
                let ch = text[pos..].chars().next().unwrap();
                pos += ch.len_utf8();
            }
        }
    }
}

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
