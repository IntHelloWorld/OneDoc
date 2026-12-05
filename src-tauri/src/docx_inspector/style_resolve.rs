use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use super::theme::{
    ExtractedColor, ParsedBorders, ParsedCellMargins, ParsedTableConditionalStyle,
    ParsedTableStyleDefaults, ThemeInfo,
};
use crate::models::TextStyleSpec;
use crate::ooxml::color::{is_dark_background, resolve_auto_color_for_bg};
use crate::ooxml::spec::{round1, twips_to_pt};
use std::collections::{HashMap, HashSet};

pub(super) fn normalize_style_name(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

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
    if overlay.num_suppressed {
        base.num_id = None;
        base.ilvl = None;
        base.num_suppressed = true;
    } else if overlay.num_id.is_some() {
        base.num_id = overlay.num_id.clone();
        base.num_suppressed = false;
    }
    if overlay.ilvl.is_some() && !overlay.num_suppressed {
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

pub(super) fn resolve_style_by_name_and_id(
    map: &HashMap<String, ParsedStyleProps>,
    name_candidates: &[&str],
    id_candidates: &[&str],
) -> Option<ParsedStyleProps> {
    let mut sorted_entries: Vec<&ParsedStyleProps> = map
        .values()
        .filter(|v| v.style_id != "__doc_default__")
        .collect();
    sorted_entries.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.style_id.cmp(&b.style_id))
    });

    for cand in name_candidates {
        let norm_cand = normalize_style_name(cand);
        if norm_cand.is_empty() {
            continue;
        }
        if let Some(&s) = sorted_entries
            .iter()
            .find(|v| normalize_style_name(&v.name) == norm_cand)
        {
            return Some(resolve_style_from_start(map, s));
        }
    }

    for cand in id_candidates {
        if let Some(s) = map.get(*cand) {
            return Some(resolve_style_from_start(map, s));
        }
        if let Some(&s) = sorted_entries
            .iter()
            .find(|v| v.style_id.eq_ignore_ascii_case(cand))
        {
            return Some(resolve_style_from_start(map, s));
        }
    }

    None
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
    if let Some(s) = resolve_style_by_name_and_id(
        &sheet.para_styles,
        &["normal", "正文", "standard"],
        &["Normal", "a", "正文"],
    ) {
        return s;
    }
    sheet
        .para_styles
        .get("__doc_default__")
        .cloned()
        .unwrap_or_default()
}

pub(super) fn merge_borders(base: &mut ParsedBorders, overlay: &ParsedBorders) {
    if overlay.top.is_some() {
        base.top = overlay.top.clone();
    }
    if overlay.bottom.is_some() {
        base.bottom = overlay.bottom.clone();
    }
    if overlay.left.is_some() {
        base.left = overlay.left.clone();
    }
    if overlay.right.is_some() {
        base.right = overlay.right.clone();
    }
    if overlay.inside_h.is_some() {
        base.inside_h = overlay.inside_h.clone();
    }
    if overlay.inside_v.is_some() {
        base.inside_v = overlay.inside_v.clone();
    }
}

pub(super) fn merge_cell_margins(base: &mut ParsedCellMargins, overlay: &ParsedCellMargins) {
    if overlay.top_pt.is_some() {
        base.top_pt = overlay.top_pt;
    }
    if overlay.bottom_pt.is_some() {
        base.bottom_pt = overlay.bottom_pt;
    }
    if overlay.left_pt.is_some() {
        base.left_pt = overlay.left_pt;
    }
    if overlay.right_pt.is_some() {
        base.right_pt = overlay.right_pt;
    }
}

pub(super) fn merge_table_cond(
    base: &mut ParsedTableConditionalStyle,
    overlay: &ParsedTableConditionalStyle,
) {
    merge_borders(&mut base.borders, &overlay.borders);
    merge_cell_margins(&mut base.cell_mar, &overlay.cell_mar);
    if overlay.shd_fill.is_some() {
        base.shd_fill = overlay.shd_fill.clone();
    }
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
}

pub(super) fn resolve_table_style_from_start(
    map: &HashMap<String, ParsedTableStyleDefaults>,
    start: &ParsedTableStyleDefaults,
) -> ParsedTableStyleDefaults {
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

    let mut merged = ParsedTableStyleDefaults {
        style_id: start.style_id.clone(),
        name: start.name.clone(),
        is_default: start.is_default,
        based_on: start.based_on.clone(),
        ..Default::default()
    };
    for node in chain.into_iter().rev() {
        if let Some(wt) = node.tbl_style_pr.get("wholeTable") {
            merge_borders(&mut merged.borders, &wt.borders);
            merge_cell_margins(&mut merged.cell_mar, &wt.cell_mar);
            merge_table_cond(&mut merged.whole_table, wt);
        }
        merge_borders(&mut merged.borders, &node.borders);
        merge_cell_margins(&mut merged.cell_mar, &node.cell_mar);
        merge_table_cond(&mut merged.whole_table, &node.whole_table);
        for (kind, cond) in &node.tbl_style_pr {
            merge_table_cond(merged.tbl_style_pr.entry(kind.clone()).or_default(), cond);
        }
    }
    merged
}

pub(super) fn resolve_table_style_by_id(
    sheet: &ParsedStylesSheet,
    style_id: &str,
) -> Option<ParsedTableStyleDefaults> {
    sheet
        .table_styles
        .get(style_id)
        .map(|s| resolve_table_style_from_start(&sheet.table_styles, s))
}

pub(super) fn resolve_table_normal_style(
    sheet: &ParsedStylesSheet,
) -> Option<ParsedTableStyleDefaults> {
    let mut entries: Vec<&ParsedTableStyleDefaults> = sheet.table_styles.values().collect();
    entries.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.style_id.cmp(&b.style_id))
    });

    for cand in ["table normal", "normal table"] {
        if let Some(&s) = entries
            .iter()
            .find(|v| normalize_style_name(&v.name) == cand)
        {
            return Some(resolve_table_style_from_start(&sheet.table_styles, s));
        }
    }
    if let Some(ref def_id) = sheet.default_table_style_id {
        if let Some(s) = sheet.table_styles.get(def_id) {
            return Some(resolve_table_style_from_start(&sheet.table_styles, s));
        }
    }
    for id_cand in ["TableNormal", "NormalTable"] {
        if let Some(s) = sheet.table_styles.get(id_cand) {
            return Some(resolve_table_style_from_start(&sheet.table_styles, s));
        }
    }
    None
}

pub(super) fn apply_table_cond_to_para_props(
    base: &ParsedStyleProps,
    cond: &ParsedTableConditionalStyle,
) -> ParsedStyleProps {
    let mut out = base.clone();
    if cond.font_zh.is_some() {
        out.font_zh = cond.font_zh.clone();
    }
    if cond.font_en.is_some() {
        out.font_en = cond.font_en.clone();
    }
    if cond.size_pt.is_some() {
        out.size_pt = cond.size_pt;
    }
    if cond.bold.is_some() {
        out.bold = cond.bold;
    }
    if cond.italic.is_some() {
        out.italic = cond.italic;
    }
    if cond.color.is_set() {
        out.color = cond.color.clone();
    }
    if cond.align.is_some() {
        out.align = cond.align.clone();
    }
    if cond.line_spacing_rule.is_some() {
        out.line_spacing_rule = cond.line_spacing_rule.clone();
    }
    if cond.line_spacing_value.is_some() {
        out.line_spacing_value = cond.line_spacing_value;
    }
    out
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
