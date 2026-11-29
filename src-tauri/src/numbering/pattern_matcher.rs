use super::numerals::is_zh_num_char;
use super::parser::{
    is_cjk_ideograph, starts_with_ambiguous_after_space_number,
    starts_with_decimal_unit_after_multilevel, starts_with_strict_numeric_unit,
};
use super::SplitHeadingPrefixResult;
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
pub(super) struct CompiledPatternSpec {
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

pub(super) fn compile_template_pattern(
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

pub(super) fn try_match_compiled_pattern(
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
