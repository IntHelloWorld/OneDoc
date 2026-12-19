use crate::models::TextRun;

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
            r.math.is_some()
                || r.bold == Some(true)
                || r.italic == Some(true)
                || r.underline == Some(true)
                || r.superscript == Some(true)
                || r.code == Some(true)
                || r.color.is_some()
        })
}

pub fn runs_plain_text(runs: &[TextRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}
