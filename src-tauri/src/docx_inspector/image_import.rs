use super::numbering_parse::is_zh_num_char;
use super::outline::ParsedTableRow;
use crate::models::TextRun;
use crate::ooxml::color::is_near_black_color;
use std::collections::HashMap;
use std::path::Path;
pub(super) enum ImageClassification {
    Raster(&'static str),
    EmfWmf,
    Svg,
    Unknown,
}

pub(super) fn unsupported_ext_kind(entry_path: &str) -> Option<ImageClassification> {
    match Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("emf") | Some("wmf") => Some(ImageClassification::EmfWmf),
        Some("svg") | Some("svgz") => Some(ImageClassification::Svg),
        _ => None,
    }
}

pub(super) fn classify_image(entry_path: &str, bytes: &[u8]) -> ImageClassification {
    // Magic bytes first (never trust extension alone)
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return ImageClassification::Raster("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return ImageClassification::Raster("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return ImageClassification::Raster("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ImageClassification::Raster("image/webp");
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return ImageClassification::Raster("image/bmp");
    }
    // EMF: header record type 1 + signature " EMF" at offset 40..44
    if bytes.len() >= 44 && &bytes[0..4] == b"\x01\x00\x00\x00" && &bytes[40..44] == b" EMF" {
        return ImageClassification::EmfWmf;
    }
    // WMF: Aldus placeable header or standard memory/disk WMF header
    if (bytes.len() >= 4 && &bytes[0..4] == b"\xD7\xCD\xC6\x9A")
        || (bytes.len() >= 6
            && (&bytes[0..6] == b"\x01\x00\x09\x00\x00\x03"
                || &bytes[0..6] == b"\x02\x00\x09\x00\x00\x03"))
    {
        return ImageClassification::EmfWmf;
    }
    // SVG sniffing (first 512 bytes)
    let sniff_len = bytes.len().min(512);
    if let Ok(head_str) = std::str::from_utf8(&bytes[..sniff_len]) {
        let lower = head_str.trim_start_matches('\u{feff}').to_ascii_lowercase();
        if lower.contains("<svg") {
            return ImageClassification::Svg;
        }
    }

    if let Some(unsup) = unsupported_ext_kind(entry_path) {
        return unsup;
    }
    match Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => ImageClassification::Raster("image/png"),
        Some("jpg") | Some("jpeg") => ImageClassification::Raster("image/jpeg"),
        Some("gif") => ImageClassification::Raster("image/gif"),
        Some("webp") => ImageClassification::Raster("image/webp"),
        Some("bmp") => ImageClassification::Raster("image/bmp"),
        _ => ImageClassification::Unknown,
    }
}

pub(super) enum LoadedImage {
    DataUri(String),
    Placeholder { reason: String },
}

/// Deterministic per-type short block ID allocator aligned with `.od` prefix table:
/// `ttl`/`sub`/`s`/`p`/`l`/`q`/`c`/`t`/`img`/`toc`/`sb`/`hr`/`pb`.
#[derive(Default)]
pub(super) struct BlockIdAlloc {
    counters: HashMap<&'static str, usize>,
}

impl BlockIdAlloc {
    pub(super) fn next(&mut self, prefix: &'static str) -> String {
        let n = self.counters.entry(prefix).or_insert(0);
        *n += 1;
        format!("{prefix}{n}")
    }
}

fn is_alnum_or_zh_num_seq(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || is_zh_num_char(c))
}

pub(super) fn is_unnumbered_heading_title(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let compact_zh: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if matches!(
        compact_zh.as_str(),
        "摘要"
            | "中英文摘要"
            | "中文摘要"
            | "英文摘要"
            | "内容摘要"
            | "目录"
            | "参考文献"
            | "致谢"
            | "鸣谢"
            | "谢辞"
            | "前言"
            | "序言"
            | "引言"
            | "后记"
    ) {
        return true;
    }

    let compact_en: String = trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    if matches!(
        compact_en.as_str(),
        "abstract"
            | "executive summary"
            | "contents"
            | "table of contents"
            | "references"
            | "bibliography"
            | "acknowledgement"
            | "acknowledgements"
            | "acknowledgment"
            | "acknowledgments"
            | "preface"
            | "foreword"
    ) {
        return true;
    }

    if let Some(rest) = compact_zh.strip_prefix("附录") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find([':', '：']) {
            return is_alnum_or_zh_num_seq(&rest[..sep_idx]);
        }
        return is_alnum_or_zh_num_seq(rest);
    }

    if let Some(rest) = compact_zh.strip_prefix("附件") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find([':', '：']) {
            let prefix = &rest[..sep_idx];
            return !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit());
        }
        return rest.chars().all(|c| c.is_ascii_digit());
    }

    if compact_en == "appendix"
        || compact_en.starts_with("appendix ")
        || compact_en.starts_with("appendix:")
        || compact_en.starts_with("appendix：")
    {
        let rest = compact_en["appendix".len()..].trim_start();
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find([':', '：']) {
            let prefix = rest[..sep_idx].trim();
            return !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_alphanumeric());
        }
        return rest.chars().all(|c| c.is_ascii_alphanumeric());
    }

    false
}

pub(super) fn clean_delta_align(
    direct_align: Option<&str>,
    target_align: Option<&str>,
) -> Option<String> {
    match (direct_align, target_align) {
        (Some(d), Some(t)) if d.eq_ignore_ascii_case(t) => None,
        (Some(d), _) => Some(d.to_string()),
        (None, _) => None,
    }
}

pub(super) fn clean_delta_runs(runs: &[TextRun], role_default_color: &str) -> Vec<TextRun> {
    let role_is_black = is_near_black_color(role_default_color);
    let mut cleaned: Vec<TextRun> = Vec::with_capacity(runs.len());
    for run in runs {
        let mut r = run.clone();
        if let Some(ref c) = r.color {
            if c.eq_ignore_ascii_case(role_default_color)
                || (role_is_black && is_near_black_color(c))
            {
                r.color = None;
            }
        }
        if let Some(prev) = cleaned.last_mut() {
            if prev.math.is_none()
                && r.math.is_none()
                && prev.bold == r.bold
                && prev.italic == r.italic
                && prev.underline == r.underline
                && prev.superscript == r.superscript
                && prev.code == r.code
                && prev.color == r.color
            {
                prev.text.push_str(&r.text);
                continue;
            }
        }
        cleaned.push(r);
    }
    cleaned
}

pub(super) fn expand_table_row(row: &ParsedTableRow) -> Vec<String> {
    let mut out = Vec::new();
    for cell in &row.cells {
        out.push(cell.text.clone());
        for _ in 1..cell.grid_span.max(1) {
            out.push(String::new());
        }
    }
    out
}
