use super::cross_ref_tokens::{
    block_id, extract_block_body_text, match_multi_level_digits_at, take_zh_or_digits_unbounded,
};
use super::numerals::parse_chinese_numeral;
use crate::models::DocBlock;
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

pub(super) enum CrossRefMatch {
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

pub(super) fn for_each_body_cross_reference(
    blocks: &[DocBlock],
    mut on_hit: impl FnMut(&str, CrossRefMatch),
) {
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
