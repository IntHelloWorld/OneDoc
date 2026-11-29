use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use super::theme::{ExtractedColor, ThemeInfo};
use crate::models::TextStyleSpec;
use crate::ooxml::color::{is_dark_background, resolve_auto_color_for_bg};
use crate::ooxml::spec::{round1, twips_to_pt};
use std::collections::{HashMap, HashSet};
pub(super) fn merge_style_props(base: &mut ParsedStyleProps, overlay: &ParsedStyleProps) {
    if overlay.font_zh.is_some() {
        base.font_zh = overlay.font_zh.clone();
    }
    if overlay.font_en.is_some() {
        base.font_en = overlay.font_en.clone();
    }
    if overlay.size_pt.is_some() {
        base.size_pt = overlay.size_pt;
    }
    if overlay.bold.is_some() {
        base.bold = overlay.bold;
    }
    if overlay.italic.is_some() {
        base.italic = overlay.italic;
    }
    if overlay.color.is_set() {
        base.color = overlay.color.clone();
    }
    if overlay.align.is_some() {
        base.align = overlay.align.clone();
    }
    if overlay.line_spacing_rule.is_some() {
        base.line_spacing_rule = overlay.line_spacing_rule.clone();
    }
    if overlay.line_spacing_value.is_some() {
        base.line_spacing_value = overlay.line_spacing_value;
    }
    if overlay.space_before_pt.is_some() {
        base.space_before_pt = overlay.space_before_pt;
        base.space_before_lines = None;
    } else if overlay.space_before_lines.is_some() {
        base.space_before_lines = overlay.space_before_lines;
    }
    if overlay.space_after_pt.is_some() {
        base.space_after_pt = overlay.space_after_pt;
        base.space_after_lines = None;
    } else if overlay.space_after_lines.is_some() {
        base.space_after_lines = overlay.space_after_lines;
    }
    if overlay.first_line_indent_chars.is_some() {
        base.first_line_indent_chars = overlay.first_line_indent_chars;
        base.first_line_twips = None;
    } else if overlay.first_line_twips.is_some() {
        base.first_line_twips = overlay.first_line_twips;
    }
    if overlay.left_indent_twips.is_some() {
        base.left_indent_twips = overlay.left_indent_twips;
    }
    if overlay.outline_lvl.is_some() {
        base.outline_lvl = overlay.outline_lvl;
    }
    if overlay.keep_with_next.is_some() {
        base.keep_with_next = overlay.keep_with_next;
    }
    if overlay.border_bottom.is_some() {
        base.border_bottom = overlay.border_bottom;
    }
    if overlay.border_left.is_some() {
        base.border_left = overlay.border_left;
    }
    if overlay.background_color.is_some() {
        base.background_color = overlay.background_color.clone();
    }
    if overlay.num_id.is_some() {
        base.num_id = overlay.num_id.clone();
    }
    if overlay.ilvl.is_some() {
        base.ilvl = overlay.ilvl;
    }
}

pub(super) fn resolve_style_from_start(
    map: &HashMap<String, ParsedStyleProps>,
    start: &ParsedStyleProps,
) -> ParsedStyleProps {
    let mut chain = vec![start];
    let mut visited: HashSet<&str> = HashSet::new();
    visited.insert(start.style_id.as_str());
    let mut cur = start;
    for _ in 0..10 {
        if let Some(ref base_id) = cur.based_on {
            if !visited.contains(base_id.as_str()) {
                if let Some(parent) = map.get(base_id) {
                    visited.insert(parent.style_id.as_str());
                    chain.push(parent);
                    cur = parent;
                    continue;
                }
            }
        }
        break;
    }
    if let Some(def) = map.get("__doc_default__") {
        chain.push(def);
    }

    let mut merged = ParsedStyleProps {
        style_id: start.style_id.clone(),
        name: start.name.clone(),
        is_default: start.is_default,
        ..Default::default()
    };
    for node in chain.into_iter().rev() {
        merge_style_props(&mut merged, node);
    }
    merged
}

pub(super) fn resolve_style_chain(
    map: &HashMap<String, ParsedStyleProps>,
    candidates: &[&str],
) -> Option<ParsedStyleProps> {
    let mut found: Option<&ParsedStyleProps> = None;
    for cand in candidates {
        if let Some(s) = map.get(*cand) {
            found = Some(s);
            break;
        }
        if let Some(s) = map.values().find(|v| v.name.eq_ignore_ascii_case(cand)) {
            found = Some(s);
            break;
        }
    }
    found.map(|start| resolve_style_from_start(map, start))
}

pub(super) fn resolve_para_base_style(
    sheet: &ParsedStylesSheet,
    style_id: Option<&str>,
) -> ParsedStyleProps {
    if let Some(sid) = style_id {
        if let Some(s) = sheet.para_styles.get(sid) {
            return resolve_style_from_start(&sheet.para_styles, s);
        }
    }
    if let Some(ref def_id) = sheet.default_para_style_id {
        if let Some(s) = sheet.para_styles.get(def_id) {
            return resolve_style_from_start(&sheet.para_styles, s);
        }
    }
    if let Some(s) = resolve_style_chain(&sheet.para_styles, &["Normal", "a", "正文"]) {
        return s;
    }
    sheet
        .para_styles
        .get("__doc_default__")
        .cloned()
        .unwrap_or_default()
}

pub(super) fn parsed_props_to_spec_with_bg(
    parsed: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
    bg_override: Option<&str>,
) -> TextStyleSpec {
    let mut spec = fallback.clone();
    if let Some(ref f) = parsed.font_zh {
        spec.font_zh = f.clone();
    } else if let Some(tf) = if prefer_major_theme {
        theme.major_zh().or_else(|| theme.minor_zh())
    } else {
        theme.minor_zh()
    } {
        spec.font_zh = tf.to_string();
    }

    if let Some(ref f) = parsed.font_en {
        spec.font_en = f.clone();
    } else if let Some(tf) = if prefer_major_theme {
        theme.major_en().or_else(|| theme.minor_en())
    } else {
        theme.minor_en()
    } {
        spec.font_en = tf.to_string();
    }

    if let Some(sz) = parsed.size_pt {
        spec.size_pt = sz;
    }
    if let Some(b) = parsed.bold {
        spec.bold = b;
    }
    if let Some(i) = parsed.italic {
        spec.italic = i;
    }
    let eff_bg = bg_override.or(parsed.background_color.as_deref());
    match &parsed.color {
        ExtractedColor::Explicit(c) => {
            spec.color = c.clone();
        }
        ExtractedColor::Auto => {
            spec.color = resolve_auto_color_for_bg(eff_bg);
        }
        ExtractedColor::Unset => {
            if is_dark_background(eff_bg) {
                spec.color = "#FFFFFF".to_string();
            }
        }
    }
    if let Some(ref a) = parsed.align {
        spec.align = a.clone();
    }
    if let Some(ref rule) = parsed.line_spacing_rule {
        spec.line_spacing_rule = rule.clone();
    }
    if let Some(val) = parsed.line_spacing_value {
        spec.line_spacing_value = val;
    }
    if let Some(sb) = parsed.space_before_pt {
        spec.space_before_pt = sb;
    } else if let Some(lines) = parsed.space_before_lines {
        spec.space_before_pt = round1(lines * spec.size_pt);
    }
    if let Some(sa) = parsed.space_after_pt {
        spec.space_after_pt = sa;
    } else if let Some(lines) = parsed.space_after_lines {
        spec.space_after_pt = round1(lines * spec.size_pt);
    }
    if let Some(ind) = parsed.first_line_indent_chars {
        spec.first_line_indent_chars = ind;
    } else if let Some(twips) = parsed.first_line_twips {
        let pt = spec.size_pt.max(6.0);
        spec.first_line_indent_chars = round1(twips_to_pt(twips) / pt);
    }
    if parsed.keep_with_next.is_some() {
        spec.keep_with_next = parsed.keep_with_next;
    }
    if parsed.border_bottom.is_some() {
        spec.border_bottom = parsed.border_bottom;
    }
    if parsed.background_color.is_some() {
        spec.background_color = parsed.background_color.clone();
    }
    spec
}

pub(super) fn parsed_props_to_spec(
    parsed: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
) -> TextStyleSpec {
    parsed_props_to_spec_with_bg(parsed, theme, fallback, prefer_major_theme, None)
}
