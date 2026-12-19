use super::header_footer::ParsedSectPr;
use super::numbering_parse::{is_zh_num_char, NumberingPrefixKind};
use super::style_resolve::{normalize_style_name, parsed_props_to_spec_with_bg};
use super::styles_xml::ParsedStyleProps;
use super::theme::{ExtractedColor, ParsedBorders, ParsedCellMargins, ThemeInfo};
use crate::models::{TextRun, TextStyleSpec};
use std::collections::HashMap;
pub(super) fn is_caption_text(text: &str) -> bool {
    let trimmed = text.trim();
    let char_len = trimmed.chars().count();
    if !(2..=70).contains(&char_len) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("figure ")
        || lower.starts_with("fig.")
        || lower.starts_with("fig ")
        || lower.starts_with("table ")
    {
        return true;
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if first == '图' || first == '表' {
        let rest: String = chars.collect();
        let rest_t = rest.trim_start();
        if let Some(next_ch) = rest_t.chars().next() {
            return next_ch.is_ascii_digit() || is_zh_num_char(next_ch);
        }
    }
    false
}

pub(super) fn ends_with_sentence_punct(text: &str) -> bool {
    matches!(
        text.trim_end().chars().last(),
        Some('。' | '！' | '？' | '；' | ';' | '!')
    )
}

pub(super) fn is_heiti_like(font: &str) -> bool {
    let l = font.to_ascii_lowercase();
    font.contains("黑")
        || font.contains("雅黑")
        || font.contains("标宋")
        || font.contains("等线")
        || l.contains("hei")
        || l.contains("yahei")
        || l.contains("sans")
        || l.contains("arial")
}

pub(super) fn is_kaiti_like(font: &str) -> bool {
    let l = font.to_ascii_lowercase();
    font.contains("楷") || l.contains("kai")
}

fn is_explicit_non_heading_style_name(norm_name: &str) -> bool {
    matches!(
        norm_name,
        "normal"
            | "正文"
            | "standard"
            | "body"
            | "body text"
            | "body text first indent"
            | "list paragraph"
            | "list bullet"
            | "list number"
            | "toc heading"
            | "header"
            | "footer"
            | "table normal"
            | "normal table"
            | "footnote text"
            | "endnote text"
    ) || norm_name.starts_with("toc ")
        || norm_name.starts_with("body text ")
        || norm_name.starts_with("list ")
}

fn match_normalized_explicit_role(norm: &str) -> Option<&'static str> {
    if norm.is_empty() {
        return None;
    }
    if matches!(norm, "subtitle" | "onedocsubtitle" | "副标题") {
        return Some("subtitle");
    }
    if matches!(norm, "title" | "onedoctitle" | "主标题" | "标题") {
        return Some("title");
    }
    if matches!(
        norm,
        "heading 1" | "heading1" | "onedocheading1" | "标题 1" | "标题1"
    ) {
        return Some("h1");
    }
    if matches!(
        norm,
        "heading 2" | "heading2" | "onedocheading2" | "标题 2" | "标题2"
    ) {
        return Some("h2");
    }
    if matches!(
        norm,
        "heading 3" | "heading3" | "onedocheading3" | "标题 3" | "标题3"
    ) {
        return Some("h3");
    }
    if matches!(
        norm,
        "heading 4" | "heading4" | "onedocheading4" | "标题 4" | "标题4"
    ) {
        return Some("h4");
    }
    if matches!(
        norm,
        "quote" | "onedocquote" | "block quote" | "intense quote" | "引文" | "引用"
    ) {
        return Some("quote");
    }
    if matches!(norm, "caption" | "onedoccaption" | "题注") {
        return Some("caption");
    }
    None
}

pub(super) fn detect_explicit_style_role(
    style_id: Option<&str>,
    style_name: Option<&str>,
    outline_lvl: Option<u8>,
    text: &str,
) -> Option<&'static str> {
    let name_norm = normalize_style_name(style_name.unwrap_or(""));
    let sid_norm = normalize_style_name(style_id.unwrap_or(""));

    // 1. Prioritize normalized w:name over localized styleId
    if !name_norm.is_empty() {
        if let Some(role) = match_normalized_explicit_role(&name_norm) {
            return Some(role);
        }
        if is_explicit_non_heading_style_name(&name_norm) {
            return None;
        }
    }

    // 2. Fallback only to unambiguous styleId (never bare "1".."4" when w:name is absent/custom)
    if let Some(role) = match_normalized_explicit_role(&sid_norm) {
        return Some(role);
    }

    // 3. Tighten outlineLvl matching so body prose paragraphs are not misclassified as H1..H4
    let trimmed = text.trim();
    let char_len = trimmed.chars().count();
    if char_len == 0 || char_len > 80 || ends_with_sentence_punct(trimmed) {
        return None;
    }

    match outline_lvl {
        Some(0) => Some("h1"),
        Some(1) => Some("h2"),
        Some(2) => Some("h3"),
        Some(3) => Some("h4"),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// 4. Unified Document.xml Stream Parser (Paragraphs, Tables, Sections, Images)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub(super) struct ParsedImageInfo {
    pub(super) rid: String,
    pub(super) alt: Option<String>,
    pub(super) width_mm: Option<f64>,
}

#[derive(Clone, Debug)]
pub(super) struct RunSample {
    pub(super) char_weight: usize,
    pub(super) font_zh: Option<String>,
    pub(super) font_en: Option<String>,
    pub(super) size_pt: Option<f64>,
    pub(super) bold: Option<bool>,
    pub(super) italic: Option<bool>,
    pub(super) color: ExtractedColor,
}

#[derive(Clone, Debug)]
pub(super) struct ParsedParagraph {
    pub(super) para_index: usize,
    pub(super) p_style_id: Option<String>,
    pub(super) p_style_name: Option<String>,
    pub(super) text: String,
    pub(super) runs: Vec<TextRun>,
    pub(super) direct_align: Option<String>,
    pub(super) explicit_role: Option<&'static str>,
    pub(super) effective_spec: TextStyleSpec,
    pub(super) prefix_kind: Option<NumberingPrefixKind>,
    pub(super) is_caption_text: bool,
    pub(super) is_quote_styled: bool,
    pub(super) is_list_item: bool,
    pub(super) list_ordered: bool,
    pub(super) is_toc_entry: bool,
    pub(super) is_page_break: bool,
    pub(super) image: Option<ParsedImageInfo>,
}

impl ParsedParagraph {
    pub(super) fn imports_math(&self) -> bool {
        !self.is_toc_entry && !self.text.is_empty() && self.runs.iter().any(|r| r.math.is_some())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum VerticalMerge {
    Restart,
    Continue,
}

#[derive(Clone, Debug, Default)]
pub(super) struct ParsedTableCell {
    pub(super) paragraphs: Vec<Vec<TextRun>>,
    pub(super) vertical_merge: Option<VerticalMerge>,
    pub(super) shd_fill: Option<String>,
    pub(super) borders: ParsedBorders,
    pub(super) cell_mar: ParsedCellMargins,
    pub(super) run_samples: Vec<RunSample>,
    pub(super) align: Option<String>,
    pub(super) line_spacing_rule: Option<String>,
    pub(super) line_spacing_value: Option<f64>,
    pub(super) grid_span: Option<usize>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct ParsedTableRow {
    pub(super) before: Option<usize>,
    pub(super) after: Option<usize>,
    pub(super) is_tbl_header: bool,
    pub(super) cells: Vec<ParsedTableCell>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct ParsedTable {
    pub(super) tbl_style_id: Option<String>,
    pub(super) tbl_look_first_row: bool,
    pub(super) tbl_look_last_row: bool,
    pub(super) tbl_look_h_band: bool,
    pub(super) borders: ParsedBorders,
    pub(super) cell_mar: ParsedCellMargins,
    pub(super) rows: Vec<ParsedTableRow>,
    pub(super) grid_columns: Vec<Option<f64>>,
    pub(super) grid_error: Option<String>,
    pub(super) unsupported_grid_content: bool,
}

pub(super) enum ParsedBodyElement {
    Paragraph(ParsedParagraph),
    Table(ParsedTable),
}

pub(super) struct ParsedDocument {
    pub(super) inline_losses: super::inline_loss::InlineLosses,
    pub(super) elements: Vec<ParsedBodyElement>,
    pub(super) sections: Vec<ParsedSectPr>,
}

pub(super) fn dominant_string(items: &[(String, usize)]) -> Option<String> {
    let mut scores: HashMap<&str, usize> = HashMap::new();
    let mut first_order: HashMap<&str, usize> = HashMap::new();
    for (idx, (val, w)) in items.iter().enumerate() {
        *scores.entry(val.as_str()).or_insert(0) += *w;
        first_order.entry(val.as_str()).or_insert(idx);
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| {
            w1.cmp(w2)
                .then_with(|| first_order[k2].cmp(&first_order[k1]))
        })
        .map(|(k, _)| k.to_string())
}

pub(super) fn dominant_bool(items: &[(bool, usize)]) -> Option<bool> {
    let mut t = 0usize;
    let mut f = 0usize;
    for &(b, w) in items {
        if b {
            t += w;
        } else {
            f += w;
        }
    }
    if t == 0 && f == 0 {
        None
    } else {
        Some(t > f)
    }
}

pub(super) fn dominant_f64_half(items: &[(f64, usize)]) -> Option<f64> {
    let mut scores: HashMap<i64, usize> = HashMap::new();
    for &(v, w) in items {
        let bucket = (v * 10.0).round() as i64;
        *scores.entry(bucket).or_insert(0) += w;
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| w1.cmp(w2).then_with(|| k1.cmp(k2)))
        .map(|(k, _)| k as f64 / 10.0)
}

pub(super) fn dominant_extracted_color(
    items: &[(ExtractedColor, usize)],
) -> Option<ExtractedColor> {
    let mut scores: HashMap<&ExtractedColor, usize> = HashMap::new();
    let mut first_order: HashMap<&ExtractedColor, usize> = HashMap::new();
    for (idx, (val, w)) in items.iter().enumerate() {
        *scores.entry(val).or_insert(0) += *w;
        first_order.entry(val).or_insert(idx);
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| {
            w1.cmp(w2)
                .then_with(|| first_order[k2].cmp(&first_order[k1]))
        })
        .map(|(k, _)| k.clone())
}

pub(super) fn aggregate_run_samples_with_bg(
    samples: &[RunSample],
    base_props: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
    effective_bg: Option<&str>,
) -> TextStyleSpec {
    let mut merged = base_props.clone();
    if !samples.is_empty() {
        let mut zhs = Vec::new();
        let mut ens = Vec::new();
        let mut szs = Vec::new();
        let mut bolds = Vec::new();
        let mut italics = Vec::new();
        let mut colors = Vec::new();

        for s in samples {
            let w = s.char_weight.max(1);
            if let Some(ref f) = s.font_zh {
                zhs.push((f.clone(), w));
            } else if let Some(ref f) = base_props.font_zh {
                zhs.push((f.clone(), w));
            }
            if let Some(ref f) = s.font_en {
                ens.push((f.clone(), w));
            } else if let Some(ref f) = base_props.font_en {
                ens.push((f.clone(), w));
            }
            if let Some(sz) = s.size_pt.or(base_props.size_pt) {
                szs.push((sz, w));
            }
            let eff_b = s.bold.or(base_props.bold).unwrap_or(false);
            bolds.push((eff_b, w));
            let eff_i = s.italic.or(base_props.italic).unwrap_or(false);
            italics.push((eff_i, w));
            let eff_c = if s.color.is_set() {
                &s.color
            } else {
                &base_props.color
            };
            if eff_c.is_set() {
                colors.push((eff_c.clone(), w));
            }
        }

        if let Some(f) = dominant_string(&zhs) {
            merged.font_zh = Some(f);
        }
        if let Some(f) = dominant_string(&ens) {
            merged.font_en = Some(f);
        }
        if let Some(sz) = dominant_f64_half(&szs) {
            merged.size_pt = Some(sz);
        }
        if let Some(b) = dominant_bool(&bolds) {
            merged.bold = Some(b);
        }
        if let Some(i) = dominant_bool(&italics) {
            merged.italic = Some(i);
        }
        if let Some(c) = dominant_extracted_color(&colors) {
            merged.color = c;
        }
    }
    parsed_props_to_spec_with_bg(&merged, theme, fallback, prefer_major_theme, effective_bg)
}

pub(super) fn aggregate_run_samples(
    samples: &[RunSample],
    base_props: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
) -> TextStyleSpec {
    aggregate_run_samples_with_bg(
        samples,
        base_props,
        theme,
        fallback,
        prefer_major_theme,
        None,
    )
}

pub(super) fn default_fallback_spec() -> TextStyleSpec {
    TextStyleSpec {
        font_zh: "宋体".to_string(),
        font_en: "Calibri".to_string(),
        size_pt: 10.5,
        bold: false,
        italic: false,
        color: "#000000".to_string(),
        align: "left".to_string(),
        line_spacing_rule: "multiple".to_string(),
        line_spacing_value: 1.15,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars: 0.0,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    }
}
