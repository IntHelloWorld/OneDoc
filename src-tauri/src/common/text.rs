use crate::models::TextRun;

pub const BLOCK_ID_PREFIX_TITLE: &str = "ttl";
pub const BLOCK_ID_PREFIX_SUBTITLE: &str = "sub";
pub const BLOCK_ID_PREFIX_HEADING: &str = "s";
pub const BLOCK_ID_PREFIX_PARAGRAPH: &str = "p";
pub const BLOCK_ID_PREFIX_LIST: &str = "l";
pub const BLOCK_ID_PREFIX_QUOTE: &str = "q";
pub const BLOCK_ID_PREFIX_CODE: &str = "c";
pub const BLOCK_ID_PREFIX_TABLE: &str = "t";
pub const BLOCK_ID_PREFIX_IMAGE: &str = "img";
pub const BLOCK_ID_PREFIX_TOC: &str = "toc";
pub const BLOCK_ID_PREFIX_SECTION_BREAK: &str = "sb";
pub const BLOCK_ID_PREFIX_DIVIDER: &str = "hr";
pub const BLOCK_ID_PREFIX_PAGE_BREAK: &str = "pb";

pub fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        ('\u{4E00}'..='\u{9FFF}').contains(&c)
            || ('\u{3400}'..='\u{4DBF}').contains(&c)
            || ('\u{F900}'..='\u{FAFF}').contains(&c)
    })
}

pub fn is_cjk_or_fullwidth(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0xF900..=0xFAFF
            | 0x3000..=0x303F
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2A6DF
    )
}

pub fn has_rich_runs(runs: &[TextRun]) -> bool {
    runs.len() > 1
        || runs.iter().any(|r| {
            r.bold == Some(true)
                || r.italic == Some(true)
                || r.underline == Some(true)
                || r.code == Some(true)
                || r.color.is_some()
        })
}

pub fn runs_plain_text(runs: &[TextRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}
