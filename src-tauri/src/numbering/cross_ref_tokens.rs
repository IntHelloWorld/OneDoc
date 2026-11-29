use super::numerals::{is_zh_num_char, parse_chinese_numeral};
use crate::common::text::runs_plain_text;
use crate::models::DocBlock;
#[derive(Default, Debug, Clone)]
pub(super) struct ExtractedHeadingTokens {
    pub(super) chapter_num: Option<u32>,
    pub(super) section_num: Option<u32>,
    pub(super) multi_level_key: Option<String>,
    pub(super) raw_normalized: Option<String>,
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
pub(super) fn match_multi_level_digits_at(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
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

pub(super) fn take_zh_or_digits_unbounded(s: &str) -> Option<usize> {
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

pub(super) fn extract_actual_number_tokens_from_heading(
    prefix: &str,
    level: u8,
) -> ExtractedHeadingTokens {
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
pub(super) fn extract_block_body_text(block: &DocBlock) -> Option<String> {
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

pub(super) fn block_id(block: &DocBlock) -> &str {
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
