use super::numerals::{get_pattern_for_level, is_heading_level_managed, is_zh_num_char};
use super::pattern_matcher::{compile_template_pattern, try_match_compiled_pattern};
use super::{SplitHeadingPrefixResult, StripAutoNumberingPrefixResult};
use crate::models::HeadingNumbering;
// ============================================================================
// False-positive guard predicates (exact equivalents of TS RegExps)
// ============================================================================

fn is_ascii_word_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn starts_with_ascii_ci_word(s: &str, word: &str) -> bool {
    let bytes = s.as_bytes();
    let w = word.as_bytes();
    if bytes.len() < w.len() {
        return false;
    }
    if !bytes[..w.len()].eq_ignore_ascii_case(w) {
        return false;
    }
    match bytes.get(w.len()) {
        Some(&next) => !is_ascii_word_char(next),
        None => true,
    }
}

pub(super) fn starts_with_ambiguous_after_space_number(rest: &str) -> bool {
    const LITERAL_PREFIXES: &[&str] = &[
        "周年", "年度", "年", "月", "日", "天", "周", "岁", "季度", "阶段", "大", "个", "类", "种",
        "步", "次", "条", "点", "方面", "倍", "万", "亿", "元", "名", "位", "家", "套", "台", "强",
        "版本", "版", "时代", "%", "％",
    ];
    for p in LITERAL_PREFIXES {
        if rest.starts_with(p) {
            return true;
        }
    }
    // `项(?!目)`
    if let Some(after_xiang) = rest.strip_prefix('项') {
        if !after_xiang.starts_with('目') {
            return true;
        }
    }
    starts_with_ascii_ci_word(rest, "GB")
        || starts_with_ascii_ci_word(rest, "MB")
        || starts_with_ascii_ci_word(rest, "TB")
        || starts_with_ascii_ci_word(rest, "G")
}

pub(super) fn starts_with_decimal_unit_after_multilevel(rest: &str) -> bool {
    const LITERAL_PREFIXES: &[&str] = &[
        "版本",
        "版",
        "时代",
        "亿",
        "万",
        "元",
        "倍",
        "%",
        "％",
        "年",
        "月",
        "日",
        "米",
        "公里",
        "吨",
        "万千瓦",
        "千瓦",
        "度",
    ];
    for p in LITERAL_PREFIXES {
        if rest.starts_with(p) {
            return true;
        }
    }
    if starts_with_ascii_ci_word(rest, "GB")
        || starts_with_ascii_ci_word(rest, "MB")
        || starts_with_ascii_ci_word(rest, "TB")
    {
        return true;
    }
    // `G(?![a-z])` case-insensitive
    let bytes = rest.as_bytes();
    if bytes.first().is_some_and(|&b| b == b'G' || b == b'g') {
        let next_is_alpha = bytes.get(1).is_some_and(u8::is_ascii_alphabetic);
        if !next_is_alpha {
            return true;
        }
    }
    false
}

pub(super) fn starts_with_strict_numeric_unit(rest: &str) -> bool {
    const PREFIXES: &[&str] = &["亿元", "万元", "亿", "万", "元", "%", "％", "倍"];
    PREFIXES.iter().any(|p| rest.starts_with(p))
}

pub(super) fn is_cjk_ideograph(ch: char) -> bool {
    ('\u{4E00}'..='\u{9FFF}').contains(&ch)
}

// ============================================================================
// GENERIC_SAFE_PATTERNS pure-Rust matchers (exact order & rules as TS)
// ============================================================================

fn take_zh_or_arabic_1_999(s: &str) -> Option<usize> {
    // Try Chinese 1..=6 chars
    let zh_len: usize = s
        .chars()
        .take(6)
        .take_while(|&c| is_zh_num_char(c))
        .map(char::len_utf8)
        .sum();
    if zh_len > 0 {
        return Some(zh_len);
    }
    // Else Arabic `[1-9]\d{0,2}`
    let bytes = s.as_bytes();
    if bytes.first().is_some_and(|&b| matches!(b, b'1'..=b'9')) {
        let mut len = 1usize;
        while len < 3 && len < bytes.len() && bytes[len].is_ascii_digit() {
            len += 1;
        }
        return Some(len);
    }
    None
}

fn take_ws(s: &str) -> usize {
    s.chars()
        .take_while(|c| c.is_whitespace())
        .map(char::len_utf8)
        .sum()
}

/// 1. `^(第(?:[一二三四五六七八九十百零]{1,6}|[1-9]\d{0,2})[章节篇编]\s*)`
fn match_generic_chapter(s: &str) -> Option<usize> {
    let rest = s.strip_prefix('第')?;
    let num_len = take_zh_or_arabic_1_999(rest)?;
    let after_num = &rest[num_len..];
    let unit = after_num.chars().next()?;
    if !matches!(unit, '章' | '节' | '篇' | '编') {
        return None;
    }
    let after_unit = &after_num[unit.len_utf8()..];
    let ws_len = take_ws(after_unit);
    Some('第'.len_utf8() + num_len + unit.len_utf8() + ws_len)
}

/// 2. `^([（(](?:[一二三四五六七八九十百零]{1,6}|[1-9]\d{0,2})[）)]\s*)`
fn match_generic_paren(s: &str) -> Option<usize> {
    let open = s.chars().next()?;
    if open != '（' && open != '(' {
        return None;
    }
    let rest = &s[open.len_utf8()..];
    let num_len = take_zh_or_arabic_1_999(rest)?;
    let after_num = &rest[num_len..];
    let close = after_num.chars().next()?;
    if close != '）' && close != ')' {
        return None;
    }
    let after_close = &after_num[close.len_utf8()..];
    let ws_len = take_ws(after_close);
    Some(open.len_utf8() + num_len + close.len_utf8() + ws_len)
}

/// 3. `^([一二三四五六七八九十百零]{1,6}[、．.]\s*)`
fn match_generic_zh_punct(s: &str) -> Option<usize> {
    let zh_len: usize = s
        .chars()
        .take(6)
        .take_while(|&c| is_zh_num_char(c))
        .map(char::len_utf8)
        .sum();
    if zh_len == 0 {
        return None;
    }
    let after_zh = &s[zh_len..];
    let punct = after_zh.chars().next()?;
    if !matches!(punct, '、' | '．' | '.') {
        return None;
    }
    let after_punct = &after_zh[punct.len_utf8()..];
    let ws_len = take_ws(after_punct);
    Some(zh_len + punct.len_utf8() + ws_len)
}

/// 4. `^([1-9]\d{0,2}(?:\.[1-9]\d{0,2}){1,3}(?!\.\d)(?:\s+|(?![\d.])(?=[\u4e00-\u9fff])))`
fn match_generic_multilevel_arabic(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.is_empty() || !matches!(bytes[0], b'1'..=b'9') {
        return None;
    }
    let mut pos = 1usize;
    while pos < 3 && pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    let mut extra_segments = 0usize;
    while extra_segments < 3 && pos < bytes.len() && bytes[pos] == b'.' {
        let seg_start = pos + 1;
        if seg_start >= bytes.len() || !matches!(bytes[seg_start], b'1'..=b'9') {
            break;
        }
        let mut seg_len = 1usize;
        while seg_len < 3
            && seg_start + seg_len < bytes.len()
            && bytes[seg_start + seg_len].is_ascii_digit()
        {
            seg_len += 1;
        }
        pos = seg_start + seg_len;
        extra_segments += 1;
    }
    if extra_segments == 0 {
        return None;
    }
    // `(?!\.\d)`
    if pos + 1 < bytes.len() && bytes[pos] == b'.' && bytes[pos + 1].is_ascii_digit() {
        return None;
    }
    let rest = &s[pos..];
    let next_ch = rest.chars().next()?;
    if next_ch.is_whitespace() {
        return Some(pos + take_ws(rest));
    }
    if !next_ch.is_ascii_digit() && next_ch != '.' && is_cjk_ideograph(next_ch) {
        return Some(pos);
    }
    None
}

/// 5. `^([1-9]\d{0,2}[、．.](?!\d)\s*)`
fn match_generic_single_arabic_punct(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.is_empty() || !matches!(bytes[0], b'1'..=b'9') {
        return None;
    }
    let mut pos = 1usize;
    while pos < 3 && pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    let after_num = &s[pos..];
    let punct = after_num.chars().next()?;
    if !matches!(punct, '、' | '．' | '.') {
        return None;
    }
    let after_punct = &after_num[punct.len_utf8()..];
    if after_punct
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_digit())
    {
        return None;
    }
    let ws_len = take_ws(after_punct);
    Some(pos + punct.len_utf8() + ws_len)
}

type GenericPrefixMatcher = fn(&str) -> Option<usize>;

fn try_match_generic_safe_patterns(
    trimmed_start: &str,
    raw_text: &str,
) -> Option<SplitHeadingPrefixResult> {
    let matchers: [(GenericPrefixMatcher, bool); 5] = [
        (match_generic_chapter, false),
        (match_generic_paren, false),
        (match_generic_zh_punct, false),
        (match_generic_multilevel_arabic, true),
        (match_generic_single_arabic_punct, false),
    ];

    for (matcher, is_multi_level_arabic) in matchers {
        let Some(prefix_len) = matcher(trimmed_start) else {
            continue;
        };
        let prefix = &trimmed_start[..prefix_len];
        let rest = &trimmed_start[prefix_len..];
        if rest.trim().is_empty() {
            continue;
        }

        let prefix_ends_ws = prefix.chars().last().is_some_and(char::is_whitespace);
        if is_multi_level_arabic
            && ((!prefix_ends_ws && starts_with_decimal_unit_after_multilevel(rest))
                || starts_with_strict_numeric_unit(rest))
        {
            return Some(SplitHeadingPrefixResult {
                num_prefix: String::new(),
                text: raw_text.to_string(),
                matched: false,
                ambiguous: Some(true),
                warning: Some(format!(
                    "标题“{trimmed_start}”开头疑似小数/版本号，未自动拆分为编号前缀"
                )),
            });
        }

        return Some(SplitHeadingPrefixResult {
            num_prefix: prefix.to_string(),
            text: rest.to_string(),
            matched: true,
            ambiguous: None,
            warning: None,
        });
    }

    None
}

fn is_ambiguous_space_zh_prefix(trimmed_start: &str) -> bool {
    let zh_len: usize = trimmed_start
        .chars()
        .take(4)
        .take_while(|&c| is_zh_num_char(c))
        .map(char::len_utf8)
        .sum();
    if zh_len == 0 {
        return false;
    }
    trimmed_start[zh_len..]
        .chars()
        .next()
        .is_some_and(char::is_whitespace)
}

/// Strip a handwritten numbering prefix when automatic numbering is enabled (`numbering.enabled == true`).
pub fn strip_auto_numbering_prefix(
    text: &str,
    level: u8,
    numbering: &HeadingNumbering,
    allow_generic_safe: bool,
) -> StripAutoNumberingPrefixResult {
    let lvl = level.clamp(1, 4);
    if !numbering.enabled || !is_heading_level_managed(lvl, numbering) {
        return StripAutoNumberingPrefixResult {
            stripped: false,
            prefix: None,
            text: text.to_string(),
        };
    }
    let trimmed_start = text.trim_start();
    if trimmed_start.is_empty() {
        return StripAutoNumberingPrefixResult {
            stripped: false,
            prefix: None,
            text: text.to_string(),
        };
    }

    let mut levels_to_try = [lvl, 1, 2, 3, 4];
    let mut tried_len = 1usize;
    for candidate in [1u8, 2, 3, 4] {
        if candidate != lvl {
            levels_to_try[tried_len] = candidate;
            tried_len += 1;
        }
    }

    for &try_lvl in &levels_to_try[..tried_len] {
        let Some(compiled) = compile_template_pattern(
            get_pattern_for_level(try_lvl, numbering),
            numbering.suffix.as_deref(),
        ) else {
            continue;
        };
        if let Some(res) = try_match_compiled_pattern(trimmed_start, text, &compiled) {
            if res.matched {
                return StripAutoNumberingPrefixResult {
                    stripped: true,
                    prefix: Some(res.num_prefix),
                    text: res.text,
                };
            }
            if res.ambiguous == Some(true) {
                return StripAutoNumberingPrefixResult {
                    stripped: false,
                    prefix: None,
                    text: text.to_string(),
                };
            }
        }
    }

    if allow_generic_safe {
        if let Some(generic_res) = try_match_generic_safe_patterns(trimmed_start, text) {
            if generic_res.matched {
                return StripAutoNumberingPrefixResult {
                    stripped: true,
                    prefix: Some(generic_res.num_prefix),
                    text: generic_res.text,
                };
            }
        }
    }

    StripAutoNumberingPrefixResult {
        stripped: false,
        prefix: None,
        text: text.to_string(),
    }
}

/// Strictly split a leading `<num>` prefix from raw heading text according to the
/// active template's numbering contract and safe structural heading conventions.
pub fn split_heading_num_prefix(
    raw_text: &str,
    level: u8,
    numbering: &HeadingNumbering,
) -> SplitHeadingPrefixResult {
    let trimmed_start = raw_text.trim_start();
    if trimmed_start.is_empty() {
        return SplitHeadingPrefixResult {
            num_prefix: String::new(),
            text: raw_text.to_string(),
            matched: false,
            ambiguous: None,
            warning: None,
        };
    }

    let lvl = level.clamp(1, 4);
    let level_pattern = get_pattern_for_level(lvl, numbering);
    if let Some(compiled) = compile_template_pattern(level_pattern, numbering.suffix.as_deref()) {
        if let Some(res) = try_match_compiled_pattern(trimmed_start, raw_text, &compiled) {
            return res;
        }
    }

    if let Some(generic_res) = try_match_generic_safe_patterns(trimmed_start, raw_text) {
        return generic_res;
    }

    // Ambiguous space-separated Chinese numeral (e.g. "一 总体思路"); 4-digit years like "2024 年度计划" return plain non-ambiguous unmatched.
    if is_ambiguous_space_zh_prefix(trimmed_start) {
        return SplitHeadingPrefixResult {
            num_prefix: String::new(),
            text: raw_text.to_string(),
            matched: false,
            ambiguous: Some(true),
            warning: Some(format!(
                "标题“{trimmed_start}”开头存在歧义序号格式，已保留为纯文本"
            )),
        };
    }

    SplitHeadingPrefixResult {
        num_prefix: String::new(),
        text: raw_text.to_string(),
        matched: false,
        ambiguous: None,
        warning: None,
    }
}
