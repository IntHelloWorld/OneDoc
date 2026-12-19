use crate::common::text::is_cjk_or_fullwidth;
use crate::common::xml::{escape_xml_attr, escape_xml_text};
fn tokenize_cjk_aware(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if is_cjk_or_fullwidth(ch) {
            tokens.push(ch.to_string());
            i += 1;
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else if ch.is_whitespace() && ch != '\n' {
            let start = i;
            while i < chars.len() && chars[i].is_whitespace() && chars[i] != '\n' {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else {
            tokens.push(ch.to_string());
            i += 1;
        }
    }
    tokens
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum DiffOp {
    Equal(String),
    Del(String),
    Ins(String),
}

fn compute_token_diff(old_text: &str, new_text: &str) -> Vec<DiffOp> {
    if old_text == new_text {
        return if old_text.is_empty() {
            Vec::new()
        } else {
            vec![DiffOp::Equal(old_text.to_string())]
        };
    }

    let old_toks = tokenize_cjk_aware(old_text);
    let new_toks = tokenize_cjk_aware(new_text);

    // Strip common prefix and suffix to keep DP compact
    let mut prefix = 0;
    while prefix < old_toks.len() && prefix < new_toks.len() && old_toks[prefix] == new_toks[prefix]
    {
        prefix += 1;
    }

    let mut old_end = old_toks.len();
    let mut new_end = new_toks.len();
    while old_end > prefix && new_end > prefix && old_toks[old_end - 1] == new_toks[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    let mut raw_ops: Vec<DiffOp> = Vec::new();
    for t in &old_toks[..prefix] {
        raw_ops.push(DiffOp::Equal(t.clone()));
    }

    let mid_old = &old_toks[prefix..old_end];
    let mid_new = &new_toks[prefix..new_end];
    let n = mid_old.len();
    let m = mid_new.len();

    if n == 0 && m == 0 {
        // nothing
    } else if n == 0 {
        raw_ops.push(DiffOp::Ins(mid_new.concat()));
    } else if m == 0 {
        raw_ops.push(DiffOp::Del(mid_old.concat()));
    } else if n.saturating_mul(m) > 400_000 {
        raw_ops.push(DiffOp::Del(mid_old.concat()));
        raw_ops.push(DiffOp::Ins(mid_new.concat()));
    } else {
        let cols = m + 1;
        let mut dp = vec![0u32; (n + 1) * cols];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                dp[i * cols + j] = if mid_old[i] == mid_new[j] {
                    1 + dp[(i + 1) * cols + (j + 1)]
                } else {
                    dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
                };
            }
        }
        let mut i = 0;
        let mut j = 0;
        while i < n && j < m {
            if mid_old[i] == mid_new[j] {
                raw_ops.push(DiffOp::Equal(mid_old[i].clone()));
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                raw_ops.push(DiffOp::Del(mid_old[i].clone()));
                i += 1;
            } else {
                raw_ops.push(DiffOp::Ins(mid_new[j].clone()));
                j += 1;
            }
        }
        while i < n {
            raw_ops.push(DiffOp::Del(mid_old[i].clone()));
            i += 1;
        }
        while j < m {
            raw_ops.push(DiffOp::Ins(mid_new[j].clone()));
            j += 1;
        }
    }

    for t in &old_toks[old_end..] {
        raw_ops.push(DiffOp::Equal(t.clone()));
    }

    // Coalesce consecutive ops of the same variant
    let mut merged: Vec<DiffOp> = Vec::new();
    for op in raw_ops {
        match (merged.last_mut(), op) {
            (Some(DiffOp::Equal(prev)), DiffOp::Equal(cur)) => prev.push_str(&cur),
            (Some(DiffOp::Del(prev)), DiffOp::Del(cur)) => prev.push_str(&cur),
            (Some(DiffOp::Ins(prev)), DiffOp::Ins(cur)) => prev.push_str(&cur),
            (_, op) => merged.push(op),
        }
    }
    merged
}

pub(super) fn format_text_body_runs(tag: &str, text: &str) -> String {
    let mut out = String::new();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push_str("<w:br/>");
        }
        for (j, part) in line.split('\t').enumerate() {
            if j > 0 {
                out.push_str("<w:tab/>");
            }
            if !part.is_empty() || line.is_empty() {
                out.push('<');
                out.push_str(tag);
                out.push_str(" xml:space=\"preserve\">");
                out.push_str(&escape_xml_text(part));
                out.push_str("</");
                out.push_str(tag);
                out.push('>');
            }
        }
    }
    out
}

pub(super) struct TrackChangeMeta<'a> {
    pub(super) author: &'a str,
    pub(super) date: &'a str,
    pub(super) next_id: &'a mut u64,
    pub(super) track_count: &'a mut usize,
}

pub(super) fn render_diff_runs_xml(
    old_text: &str,
    new_text: &str,
    base_rpr: Option<&str>,
    as_track_change: bool,
    meta: &mut TrackChangeMeta<'_>,
) -> String {
    let rpr = base_rpr.unwrap_or("");
    if !as_track_change {
        return format!(
            "<w:r>{}{}</w:r>",
            rpr,
            format_text_body_runs("w:t", new_text)
        );
    }

    let ops = compute_token_diff(old_text, new_text);
    if ops.is_empty() {
        return format!("<w:r>{}<w:t xml:space=\"preserve\"/></w:r>", rpr);
    }

    let esc_author = escape_xml_attr(meta.author);
    let mut out = String::new();
    for op in ops {
        match op {
            DiffOp::Equal(t) => {
                out.push_str(&format!(
                    "<w:r>{}{}</w:r>",
                    rpr,
                    format_text_body_runs("w:t", &t)
                ));
            }
            DiffOp::Del(t) => {
                let id = *meta.next_id;
                *meta.next_id += 1;
                *meta.track_count += 1;
                out.push_str(&format!(
                    "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:del>",
                    id,
                    esc_author,
                    meta.date,
                    rpr,
                    format_text_body_runs("w:delText", &t)
                ));
            }
            DiffOp::Ins(t) => {
                let id = *meta.next_id;
                *meta.next_id += 1;
                *meta.track_count += 1;
                out.push_str(&format!(
                    "<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:ins>",
                    id,
                    esc_author,
                    meta.date,
                    rpr,
                    format_text_body_runs("w:t", &t)
                ));
            }
        }
    }
    out
}
