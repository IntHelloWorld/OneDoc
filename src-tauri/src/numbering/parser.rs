use crate::models::HeadingNumbering;
use crate::numbering::numerals::{get_pattern_for_level, is_heading_level_managed, is_zh_num_char};
use crate::numbering::{SplitHeadingPrefixResult, StripAutoNumberingPrefixResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct UnnumberedMatch {
    pub matched: bool,
    pub is_optional_intro: bool,
}

fn collapse_ws_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.trim().chars() {
        if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            in_ws = false;
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

fn compact_no_ws_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !ch.is_whitespace() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

fn is_abstract_zh(trimmed: &str) -> bool {
    let rest = if let Some(r) = trimmed.strip_prefix("中英文") {
        r
    } else if let Some(r) = trimmed.strip_prefix("中文") {
        r
    } else if let Some(r) = trimmed.strip_prefix("英文") {
        r
    } else if let Some(r) = trimmed.strip_prefix("内容") {
        r
    } else {
        trimmed
    };
    let Some(after_zhai) = rest.strip_prefix('摘') else {
        return false;
    };
    after_zhai.trim_start() == "要"
}

fn is_two_char_ws_separated(trimmed: &str, a: char, b: char) -> bool {
    let Some(rest) = trimmed.strip_prefix(a) else {
        return false;
    };
    rest.trim_start().strip_prefix(b) == Some("")
}

fn is_cankao_wenxian(trimmed: &str) -> bool {
    let Some(r) = trimmed.strip_prefix('参') else {
        return false;
    };
    let Some(r) = r.trim_start().strip_prefix('考') else {
        return false;
    };
    let Some(r) = r.trim_start().strip_prefix('文') else {
        return false;
    };
    r.trim_start() == "献"
}

fn is_zh_appendix_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric()
        || matches!(
            ch,
            '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十'
        )
}

fn is_fulu_heading(trimmed: &str) -> bool {
    let Some(r) = trimmed.strip_prefix('附') else {
        return false;
    };
    let Some(r) = r.trim_start().strip_prefix('录') else {
        return false;
    };
    let after_ws = r.trim_start();
    if after_ws.is_empty() {
        return true;
    }
    let after_id = after_ws.trim_start_matches(is_zh_appendix_char);
    let tail = after_id.trim_start();
    tail.is_empty() || tail.starts_with(':') || tail.starts_with('：')
}

fn is_fujian_heading(trimmed: &str) -> bool {
    let Some(r) = trimmed.strip_prefix('附') else {
        return false;
    };
    let Some(r) = r.trim_start().strip_prefix('件') else {
        return false;
    };
    let after_ws = r.trim_start();
    if after_ws.is_empty() {
        return true;
    }
    let after_digits = after_ws.trim_start_matches(|c: char| c.is_ascii_digit());
    let tail = after_digits.trim_start();
    tail.is_empty() || tail.starts_with(':') || tail.starts_with('：')
}

fn is_en_appendix_heading(trimmed: &str) -> bool {
    if trimmed.len() < "appendix".len() {
        return false;
    }
    let Some(prefix) = trimmed.get(.."appendix".len()) else {
        return false;
    };
    if !prefix.eq_ignore_ascii_case("appendix") {
        return false;
    }
    let rest = &trimmed["appendix".len()..];
    if rest.is_empty() {
        return true;
    }
    // Optional `(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?`
    let has_leading_ws = rest.chars().next().is_some_and(char::is_whitespace);
    let after_ws = rest.trim_start();
    if after_ws.starts_with(':') || after_ws.starts_with('：') {
        return true;
    }
    if !has_leading_ws {
        return false;
    }
    let after_id = after_ws.trim_start_matches(|c: char| c.is_ascii_alphanumeric());
    if after_id.len() == after_ws.len() {
        return false;
    }
    let tail = after_id.trim_start();
    tail.is_empty() || tail.starts_with(':') || tail.starts_with('：')
}

pub(crate) fn matches_optional_intro_heading(trimmed: &str) -> bool {
    is_two_char_ws_separated(trimmed, '引', '言')
}

/// Exact equivalent of TS `NON_NUMBERED_HEADING_RE`.
pub(crate) fn matches_default_non_numbered_heading(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return false;
    }
    if is_abstract_zh(trimmed)
        || is_two_char_ws_separated(trimmed, '目', '录')
        || is_cankao_wenxian(trimmed)
        || is_two_char_ws_separated(trimmed, '致', '谢')
        || is_two_char_ws_separated(trimmed, '鸣', '谢')
        || is_two_char_ws_separated(trimmed, '谢', '辞')
        || is_two_char_ws_separated(trimmed, '前', '言')
        || is_two_char_ws_separated(trimmed, '序', '言')
        || is_two_char_ws_separated(trimmed, '引', '言')
        || is_two_char_ws_separated(trimmed, '后', '记')
        || is_fulu_heading(trimmed)
        || is_fujian_heading(trimmed)
        || is_en_appendix_heading(trimmed)
    {
        return true;
    }

    let norm = collapse_ws_lower(trimmed);
    matches!(
        norm.as_str(),
        "abstract"
            | "executive summary"
            | "contents"
            | "table of contents"
            | "references"
            | "bibliography"
            | "acknowledgment"
            | "acknowledgments"
            | "acknowledgement"
            | "acknowledgements"
            | "preface"
            | "foreword"
    )
}

pub(crate) fn matches_configured_unnumbered_title(
    clean_title: &str,
    numbering: &HeadingNumbering,
) -> UnnumberedMatch {
    let trimmed = clean_title.trim();
    if trimmed.is_empty() {
        return UnnumberedMatch {
            matched: false,
            is_optional_intro: false,
        };
    }

    let Some(configured) = numbering.unnumbered_titles.as_ref() else {
        return UnnumberedMatch {
            matched: matches_default_non_numbered_heading(trimmed),
            is_optional_intro: matches_optional_intro_heading(trimmed),
        };
    };

    let norm_title = collapse_ws_lower(trimmed);
    let compact_title = compact_no_ws_lower(trimmed);

    for raw_entry in configured {
        let entry = raw_entry.trim();
        if entry.is_empty() {
            continue;
        }
        let norm_entry = collapse_ws_lower(entry);
        let compact_entry = compact_no_ws_lower(entry);

        if norm_title == norm_entry || compact_title == compact_entry {
            return UnnumberedMatch {
                matched: true,
                is_optional_intro: false,
            };
        }
        if compact_entry == "摘要" && is_abstract_zh(trimmed) {
            return UnnumberedMatch {
                matched: true,
                is_optional_intro: false,
            };
        }
        if compact_entry == "附录" && is_fulu_heading(trimmed) {
            return UnnumberedMatch {
                matched: true,
                is_optional_intro: false,
            };
        }
        if compact_entry == "附件" && is_fujian_heading(trimmed) {
            return UnnumberedMatch {
                matched: true,
                is_optional_intro: false,
            };
        }
        if compact_entry == "appendix" && is_en_appendix_heading(trimmed) {
            return UnnumberedMatch {
                matched: true,
                is_optional_intro: false,
            };
        }
    }

    UnnumberedMatch {
        matched: false,
        is_optional_intro: false,
    }
}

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

fn starts_with_ambiguous_after_space_number(rest: &str) -> bool {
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

fn starts_with_decimal_unit_after_multilevel(rest: &str) -> bool {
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

fn starts_with_strict_numeric_unit(rest: &str) -> bool {
    const PREFIXES: &[&str] = &["亿元", "万元", "亿", "万", "元", "%", "％", "倍"];
    PREFIXES.iter().any(|p| rest.starts_with(p))
}

fn is_cjk_ideograph(ch: char) -> bool {
    ('\u{4E00}'..='\u{9FFF}').contains(&ch)
}

// ============================================================================
// Template pattern compiler & pure-Rust backtracking matcher
// ============================================================================

#[derive(Debug, Clone)]
enum PatternAtom {
    OpenParen,  // [（(]
    CloseParen, // [）)]
    Dot,        // [.．]
    Whitespace, // \s+
    Char(char), // literal char
    Arabic,     // [1-9]\d{0,2}
    Chinese,    // [一二三四五六七八九十百零]{1,6}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrailingRule {
    MultiLevelArabic, // (?![\d.])(?:\s+|(?![\d.])(?=[\u4e00-\u9fff]))
    LastArabicToken,  // (?!\d)\s+
    LastChineseToken, // \s+
    TrailingDotPunct, // (?!\d)\s*
    PunctDelimiter,   // \s*
    TrailingSpace,    // \s+
    None,
}

#[derive(Debug, Clone)]
struct CompiledPatternSpec {
    atoms: Vec<PatternAtom>,
    trailing_rule: TrailingRule,
    is_bare_space_number: bool,
    is_multi_level_arabic: bool,
}

fn normalize_pattern_with_suffix(raw_pattern: &str, suffix: Option<&str>) -> String {
    if raw_pattern.trim().is_empty() {
        return String::new();
    }
    match suffix {
        Some("space") => format!("{} ", raw_pattern.trim_end_matches([' ', '\t'])),
        Some("none") => raw_pattern.trim_end_matches([' ', '\t']).to_string(),
        _ => raw_pattern.to_string(),
    }
}

fn push_literal_atoms(atoms: &mut Vec<PatternAtom>, literal: &str) {
    for ch in literal.chars() {
        if ch == '（' || ch == '(' {
            atoms.push(PatternAtom::OpenParen);
        } else if ch == '）' || ch == ')' {
            atoms.push(PatternAtom::CloseParen);
        } else if ch == '.' || ch == '．' {
            atoms.push(PatternAtom::Dot);
        } else if ch.is_whitespace() {
            atoms.push(PatternAtom::Whitespace);
        } else {
            atoms.push(PatternAtom::Char(ch));
        }
    }
}

fn contains_arabic_dot_arabic_token(s: &str) -> bool {
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if i + 9 <= bytes.len()
            && bytes[i] == b'{'
            && bytes[i + 1] == b'n'
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3] == b'}'
            && bytes[i + 4] == b'.'
            && bytes[i + 5] == b'{'
            && bytes[i + 6] == b'n'
            && bytes[i + 7].is_ascii_digit()
            && bytes[i + 8] == b'}'
        {
            return true;
        }
    }
    false
}

fn compile_template_pattern(
    raw_pattern: &str,
    suffix: Option<&str>,
) -> Option<CompiledPatternSpec> {
    let pattern = normalize_pattern_with_suffix(raw_pattern, suffix);
    let trimmed_right = pattern.trim_end();
    if trimmed_right.is_empty() {
        return None;
    }
    let has_trailing_space = pattern.len() > trimmed_right.len();

    let mut atoms = Vec::new();
    let mut cursor = 0usize;
    let mut token_count = 0usize;
    let mut arabic_token_count = 0usize;
    let mut has_leading_literal = false;
    let mut last_token_is_arabic = false;
    let mut last_was_token = false;
    let mut has_punct_delimiter_after_last_token = false;

    let bytes = trimmed_right.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            let token_len = if i + 4 <= bytes.len()
                && bytes[i + 1] == b'n'
                && matches!(bytes[i + 2], b'1'..=b'4')
                && bytes[i + 3] == b'}'
            {
                Some((4usize, true))
            } else if i + 5 <= bytes.len()
                && bytes[i + 1] == b'z'
                && bytes[i + 2] == b'h'
                && matches!(bytes[i + 3], b'1'..=b'4')
                && bytes[i + 4] == b'}'
            {
                Some((5usize, false))
            } else {
                None
            };
            if let Some((tlen, is_arabic)) = token_len {
                if i > cursor {
                    if token_count == 0 {
                        has_leading_literal = true;
                    }
                    push_literal_atoms(&mut atoms, &trimmed_right[cursor..i]);
                }
                token_count += 1;
                if is_arabic {
                    arabic_token_count += 1;
                    last_token_is_arabic = true;
                    atoms.push(PatternAtom::Arabic);
                } else {
                    last_token_is_arabic = false;
                    atoms.push(PatternAtom::Chinese);
                }
                cursor = i + tlen;
                i = cursor;
                last_was_token = true;
                continue;
            }
        }
        i += 1;
    }

    if token_count == 0 {
        return None;
    }

    if cursor < trimmed_right.len() {
        push_literal_atoms(&mut atoms, &trimmed_right[cursor..]);
        last_was_token = false;
        has_punct_delimiter_after_last_token = true;
    }

    let is_multi_level_arabic =
        arabic_token_count >= 2 && contains_arabic_dot_arabic_token(trimmed_right);
    let is_bare_space_number = token_count == 1
        && arabic_token_count == 1
        && !has_leading_literal
        && !has_punct_delimiter_after_last_token;

    let trailing_rule = if last_was_token {
        if is_multi_level_arabic {
            TrailingRule::MultiLevelArabic
        } else if last_token_is_arabic {
            TrailingRule::LastArabicToken
        } else {
            TrailingRule::LastChineseToken
        }
    } else if trimmed_right.ends_with('.') {
        TrailingRule::TrailingDotPunct
    } else if has_punct_delimiter_after_last_token {
        TrailingRule::PunctDelimiter
    } else if has_trailing_space {
        TrailingRule::TrailingSpace
    } else {
        TrailingRule::None
    };

    Some(CompiledPatternSpec {
        atoms,
        trailing_rule,
        is_bare_space_number,
        is_multi_level_arabic,
    })
}

fn match_trailing_rule(input: &str, pos: usize, rule: TrailingRule) -> Option<usize> {
    let rest = &input[pos..];
    match rule {
        TrailingRule::MultiLevelArabic => {
            if let Some(next_ch) = rest.chars().next() {
                if next_ch.is_ascii_digit() || next_ch == '.' {
                    return None;
                }
                if next_ch.is_whitespace() {
                    let ws_len: usize = rest
                        .chars()
                        .take_while(|c| c.is_whitespace())
                        .map(char::len_utf8)
                        .sum();
                    return Some(pos + ws_len);
                }
                if is_cjk_ideograph(next_ch) {
                    return Some(pos);
                }
            }
            None
        }
        TrailingRule::LastArabicToken => {
            let next_ch = rest.chars().next()?;
            if next_ch.is_ascii_digit() || !next_ch.is_whitespace() {
                return None;
            }
            let ws_len: usize = rest
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(char::len_utf8)
                .sum();
            Some(pos + ws_len)
        }
        TrailingRule::LastChineseToken | TrailingRule::TrailingSpace => {
            let ws_len: usize = rest
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(char::len_utf8)
                .sum();
            if ws_len > 0 {
                Some(pos + ws_len)
            } else {
                None
            }
        }
        TrailingRule::TrailingDotPunct => {
            if rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                return None;
            }
            let ws_len: usize = rest
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(char::len_utf8)
                .sum();
            Some(pos + ws_len)
        }
        TrailingRule::PunctDelimiter => {
            let ws_len: usize = rest
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(char::len_utf8)
                .sum();
            Some(pos + ws_len)
        }
        TrailingRule::None => Some(pos),
    }
}

fn match_atoms_recursive(
    input: &str,
    pos: usize,
    atoms: &[PatternAtom],
    idx: usize,
    trailing_rule: TrailingRule,
) -> Option<usize> {
    if idx == atoms.len() {
        return match_trailing_rule(input, pos, trailing_rule);
    }
    let rest = &input[pos..];
    match atoms[idx] {
        PatternAtom::OpenParen => {
            let ch = rest.chars().next()?;
            if ch == '（' || ch == '(' {
                match_atoms_recursive(input, pos + ch.len_utf8(), atoms, idx + 1, trailing_rule)
            } else {
                None
            }
        }
        PatternAtom::CloseParen => {
            let ch = rest.chars().next()?;
            if ch == '）' || ch == ')' {
                match_atoms_recursive(input, pos + ch.len_utf8(), atoms, idx + 1, trailing_rule)
            } else {
                None
            }
        }
        PatternAtom::Dot => {
            let ch = rest.chars().next()?;
            if ch == '.' || ch == '．' {
                match_atoms_recursive(input, pos + ch.len_utf8(), atoms, idx + 1, trailing_rule)
            } else {
                None
            }
        }
        PatternAtom::Char(expected) => {
            let ch = rest.chars().next()?;
            if ch == expected {
                match_atoms_recursive(input, pos + ch.len_utf8(), atoms, idx + 1, trailing_rule)
            } else {
                None
            }
        }
        PatternAtom::Whitespace => {
            let mut end_offsets = Vec::new();
            let mut cur = pos;
            for ch in rest.chars() {
                if !ch.is_whitespace() {
                    break;
                }
                cur += ch.len_utf8();
                end_offsets.push(cur);
            }
            for &end in end_offsets.iter().rev() {
                if let Some(m) = match_atoms_recursive(input, end, atoms, idx + 1, trailing_rule) {
                    return Some(m);
                }
            }
            None
        }
        PatternAtom::Arabic => {
            let bytes = rest.as_bytes();
            if bytes.is_empty() || !matches!(bytes[0], b'1'..=b'9') {
                return None;
            }
            let mut max_len = 1usize;
            while max_len < 3 && max_len < bytes.len() && bytes[max_len].is_ascii_digit() {
                max_len += 1;
            }
            for len in (1..=max_len).rev() {
                if let Some(m) =
                    match_atoms_recursive(input, pos + len, atoms, idx + 1, trailing_rule)
                {
                    return Some(m);
                }
            }
            None
        }
        PatternAtom::Chinese => {
            let mut end_offsets = Vec::new();
            let mut cur = pos;
            for ch in rest.chars().take(6) {
                if !is_zh_num_char(ch) {
                    break;
                }
                cur += ch.len_utf8();
                end_offsets.push(cur);
            }
            for &end in end_offsets.iter().rev() {
                if let Some(m) = match_atoms_recursive(input, end, atoms, idx + 1, trailing_rule) {
                    return Some(m);
                }
            }
            None
        }
    }
}

fn try_match_compiled_pattern(
    trimmed_start: &str,
    raw_text: &str,
    compiled: &CompiledPatternSpec,
) -> Option<SplitHeadingPrefixResult> {
    let prefix_len =
        match_atoms_recursive(trimmed_start, 0, &compiled.atoms, 0, compiled.trailing_rule)?;
    let prefix = &trimmed_start[..prefix_len];
    let rest = &trimmed_start[prefix_len..];
    if rest.trim().is_empty() {
        return None;
    }

    if compiled.is_bare_space_number && starts_with_ambiguous_after_space_number(rest) {
        return Some(SplitHeadingPrefixResult {
            num_prefix: String::new(),
            text: raw_text.to_string(),
            matched: false,
            ambiguous: Some(true),
            warning: Some(format!(
                "标题“{trimmed_start}”开头疑似数量词/年份，未自动拆分为编号前缀"
            )),
        });
    }

    let prefix_ends_ws = prefix.chars().last().is_some_and(char::is_whitespace);
    if compiled.is_multi_level_arabic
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

    Some(SplitHeadingPrefixResult {
        num_prefix: prefix.to_string(),
        text: rest.to_string(),
        matched: true,
        ambiguous: None,
        warning: None,
    })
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
