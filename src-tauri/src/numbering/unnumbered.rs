use crate::models::HeadingNumbering;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct UnnumberedMatch {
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

fn matches_optional_intro_heading(trimmed: &str) -> bool {
    is_two_char_ws_separated(trimmed, '引', '言')
}

/// Exact equivalent of TS `NON_NUMBERED_HEADING_RE`.
fn matches_default_non_numbered_heading(trimmed: &str) -> bool {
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

pub(super) fn matches_configured_unnumbered_title(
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
