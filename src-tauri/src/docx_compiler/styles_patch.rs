use super::ooxml_patch::{float_diff, split_direct_children, upsert_child_slot, ContainerSplit};
use super::style_builder::{build_toc_style_xml_string, write_rpr_from_spec};
use crate::common::xml::{attr_val, escape_xml_attr, local_name_str};
use crate::models::{DotxRoleMap, StyleProfile, TextStyleSpec};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::{map_align, pt_to_half_pt, pt_to_twips};
use crate::ooxml::xml_writer::{finish_writer, new_writer};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

pub(super) fn ct_ppr_order(local: &str) -> usize {
    match local {
        "pStyle" => 1,
        "keepNext" => 2,
        "keepLines" => 3,
        "pageBreakBefore" => 4,
        "framePr" => 5,
        "widowControl" => 6,
        "numPr" => 7,
        "suppressLineNumbers" => 8,
        "pBdr" => 9,
        "shd" => 10,
        "tabs" => 11,
        "suppressAutoHyphens" => 12,
        "kinsoku" => 13,
        "wordWrap" => 14,
        "overflowPunct" => 15,
        "topLinePunct" => 16,
        "autoSpaceDE" => 17,
        "autoSpaceDN" => 18,
        "bidi" => 19,
        "adjustRightInd" => 20,
        "snapToGrid" => 21,
        "spacing" => 22,
        "ind" => 23,
        "contextualSpacing" => 24,
        "mirrorIndents" => 25,
        "suppressOverlap" => 26,
        "jc" => 27,
        "textDirection" => 28,
        "textAlignment" => 29,
        "textboxTightWrap" => 30,
        "outlineLvl" => 31,
        "divId" => 32,
        "cnfStyle" => 33,
        "rPr" => 34,
        "sectPr" => 35,
        "pPrChange" => 36,
        _ => 100,
    }
}

pub(super) fn ct_rpr_order(local: &str) -> usize {
    match local {
        "rStyle" => 1,
        "rFonts" => 2,
        "b" => 3,
        "bCs" => 4,
        "i" => 5,
        "iCs" => 6,
        "caps" => 7,
        "smallCaps" => 8,
        "strike" => 9,
        "dstrike" => 10,
        "outline" => 11,
        "shadow" => 12,
        "emboss" => 13,
        "imprint" => 14,
        "noProof" => 15,
        "snapToGrid" => 16,
        "vanish" => 17,
        "webHidden" => 18,
        "color" => 19,
        "spacing" => 20,
        "w" => 21,
        "kern" => 22,
        "position" => 23,
        "sz" => 24,
        "szCs" => 25,
        "highlight" => 26,
        "u" => 27,
        "effect" => 28,
        "bdr" => 29,
        "shd" => 30,
        "fitText" => 31,
        "vertAlign" => 32,
        "rtl" => 33,
        "cs" => 34,
        "em" => 35,
        "lang" => 36,
        "eastAsianLayout" => 37,
        "specVanish" => 38,
        "oMath" => 39,
        "rPrChange" => 40,
        _ => 100,
    }
}

fn build_spacing_fragment(spec: &TextStyleSpec) -> String {
    let before = pt_to_twips(spec.space_before_pt);
    let after = pt_to_twips(spec.space_after_pt);
    if spec.line_spacing_rule.eq_ignore_ascii_case("exact") {
        let line = pt_to_twips(spec.line_spacing_value);
        format!("<w:spacing w:before=\"{before}\" w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"exact\"/>")
    } else if spec.line_spacing_rule.eq_ignore_ascii_case("atLeast") {
        let line = pt_to_twips(spec.line_spacing_value);
        format!("<w:spacing w:before=\"{before}\" w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"atLeast\"/>")
    } else {
        let line = ((spec.line_spacing_value * 240.0).round() as i64).max(240);
        format!("<w:spacing w:before=\"{before}\" w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"auto\"/>")
    }
}

fn opt_bool_diff(a: Option<bool>, b: Option<bool>) -> bool {
    a.unwrap_or(false) != b.unwrap_or(false)
}

pub(super) fn style_role_diffs_present(
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
    suppress_num_pr: bool,
) -> (bool, bool) {
    let ppr_diff = suppress_num_pr
        || !snap
            .line_spacing_rule
            .eq_ignore_ascii_case(&eff.line_spacing_rule)
        || float_diff(snap.line_spacing_value, eff.line_spacing_value)
        || float_diff(snap.space_before_pt, eff.space_before_pt)
        || float_diff(snap.space_after_pt, eff.space_after_pt)
        || float_diff(snap.first_line_indent_chars, eff.first_line_indent_chars)
        || snap.align != eff.align
        || opt_bool_diff(snap.keep_with_next, eff.keep_with_next)
        || opt_bool_diff(snap.border_bottom, eff.border_bottom)
        || snap.background_color != eff.background_color;

    let rpr_diff = snap.font_zh != eff.font_zh
        || snap.font_en != eff.font_en
        || float_diff(snap.size_pt, eff.size_pt)
        || snap.bold != eff.bold
        || snap.italic != eff.italic
        || snap.color != eff.color;

    (ppr_diff, rpr_diff)
}

fn ct_pbdr_order(local: &str) -> usize {
    match local {
        "top" => 1,
        "left" => 2,
        "bottom" => 3,
        "right" => 4,
        "between" => 5,
        "bar" => 6,
        _ => 100,
    }
}

fn patch_pbdr_bottom(existing_pbdr: Option<&str>, enable: bool) -> Result<String, String> {
    let mut split = match existing_pbdr {
        Some(raw) => split_direct_children(raw)?,
        None => ContainerSplit {
            open_tag: "<w:pBdr>".to_string(),
            children: Vec::new(),
            close_tag: "</w:pBdr>".to_string(),
        },
    };
    let bottom_xml = if enable {
        "<w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"4\" w:color=\"CBD5E1\"/>".to_string()
    } else {
        "<w:bottom w:val=\"none\" w:sz=\"0\" w:space=\"0\" w:color=\"auto\"/>".to_string()
    };
    upsert_child_slot(&mut split.children, "bottom", Some(bottom_xml));
    split.children.sort_by_key(|(name, _)| ct_pbdr_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

pub(super) fn patch_ppr_element(
    ppr_raw: Option<&str>,
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
    suppress_num_pr: bool,
) -> Result<String, String> {
    let mut split = match ppr_raw {
        Some(raw) => split_direct_children(raw)?,
        None => ContainerSplit {
            open_tag: "<w:pPr>".to_string(),
            children: Vec::new(),
            close_tag: "</w:pPr>".to_string(),
        },
    };

    if suppress_num_pr {
        upsert_child_slot(
            &mut split.children,
            "numPr",
            Some("<w:numPr><w:numId w:val=\"0\"/></w:numPr>".to_string()),
        );
    }
    if opt_bool_diff(snap.keep_with_next, eff.keep_with_next) {
        if eff.keep_with_next.unwrap_or(false) {
            upsert_child_slot(
                &mut split.children,
                "keepNext",
                Some("<w:keepNext/>".to_string()),
            );
            upsert_child_slot(
                &mut split.children,
                "keepLines",
                Some("<w:keepLines/>".to_string()),
            );
        } else {
            upsert_child_slot(
                &mut split.children,
                "keepNext",
                Some("<w:keepNext w:val=\"0\"/>".to_string()),
            );
            upsert_child_slot(&mut split.children, "keepLines", None);
        }
    }
    if opt_bool_diff(snap.border_bottom, eff.border_bottom) {
        let existing_pbdr = split
            .children
            .iter()
            .find(|(n, _)| n == "pBdr")
            .map(|(_, s)| s.clone());
        let patched_pbdr =
            patch_pbdr_bottom(existing_pbdr.as_deref(), eff.border_bottom.unwrap_or(false))?;
        upsert_child_slot(&mut split.children, "pBdr", Some(patched_pbdr));
    }
    if snap.background_color != eff.background_color {
        let rep = eff
            .background_color
            .as_deref()
            .filter(|c| has_visible_color(c))
            .map(|c| {
                let fill = clean_hex(c, "F8FAFC");
                format!("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>")
            });
        upsert_child_slot(&mut split.children, "shd", rep);
    }
    if !snap
        .line_spacing_rule
        .eq_ignore_ascii_case(&eff.line_spacing_rule)
        || float_diff(snap.line_spacing_value, eff.line_spacing_value)
        || float_diff(snap.space_before_pt, eff.space_before_pt)
        || float_diff(snap.space_after_pt, eff.space_after_pt)
    {
        upsert_child_slot(
            &mut split.children,
            "spacing",
            Some(build_spacing_fragment(eff)),
        );
    }
    if float_diff(snap.first_line_indent_chars, eff.first_line_indent_chars) {
        let rep = if eff.first_line_indent_chars > 0.0 {
            let chars_v = (eff.first_line_indent_chars * 100.0).round() as i64;
            let twips_v = pt_to_twips(eff.first_line_indent_chars * eff.size_pt);
            format!("<w:ind w:firstLineChars=\"{chars_v}\" w:firstLine=\"{twips_v}\"/>")
        } else {
            "<w:ind w:firstLineChars=\"0\" w:firstLine=\"0\"/>".to_string()
        };
        upsert_child_slot(&mut split.children, "ind", Some(rep));
    }
    if snap.align != eff.align {
        let jc = map_align(&eff.align);
        upsert_child_slot(
            &mut split.children,
            "jc",
            Some(format!("<w:jc w:val=\"{jc}\"/>")),
        );
    }

    split.children.sort_by_key(|(name, _)| ct_ppr_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

pub(super) fn patch_rpr_element(
    rpr_raw: Option<&str>,
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
) -> Result<String, String> {
    let mut split = match rpr_raw {
        Some(raw) => split_direct_children(raw)?,
        None => {
            let mut w = new_writer();
            let override_bold = if snap.bold != eff.bold && !eff.bold {
                Some(false)
            } else {
                None
            };
            write_rpr_from_spec(&mut w, eff, override_bold, None, None, None, false)?;
            let raw_rpr = String::from_utf8(finish_writer(w)?).map_err(|e| e.to_string())?;
            let need_neg_bold = snap.bold != eff.bold && !eff.bold;
            let need_neg_italic = snap.italic != eff.italic && !eff.italic;
            if !need_neg_bold && !need_neg_italic {
                return Ok(raw_rpr);
            }
            let mut s = split_direct_children(&raw_rpr)?;
            if need_neg_bold {
                upsert_child_slot(&mut s.children, "b", Some("<w:b w:val=\"0\"/>".to_string()));
                upsert_child_slot(
                    &mut s.children,
                    "bCs",
                    Some("<w:bCs w:val=\"0\"/>".to_string()),
                );
            }
            if need_neg_italic {
                upsert_child_slot(&mut s.children, "i", Some("<w:i w:val=\"0\"/>".to_string()));
                upsert_child_slot(
                    &mut s.children,
                    "iCs",
                    Some("<w:iCs w:val=\"0\"/>".to_string()),
                );
            }
            s.children.sort_by_key(|(name, _)| ct_rpr_order(name));
            let body: String = s.children.into_iter().map(|(_, xml)| xml).collect();
            return Ok(format!("{}{body}{}", s.open_tag, s.close_tag));
        }
    };

    if snap.font_zh != eff.font_zh || snap.font_en != eff.font_en {
        let fe = escape_xml_attr(&eff.font_en);
        let fz = escape_xml_attr(&eff.font_zh);
        upsert_child_slot(
            &mut split.children,
            "rFonts",
            Some(format!(
                "<w:rFonts w:ascii=\"{fe}\" w:hAnsi=\"{fe}\" w:eastAsia=\"{fz}\" w:cs=\"{fe}\"/>"
            )),
        );
    }
    if snap.bold != eff.bold {
        if eff.bold {
            upsert_child_slot(&mut split.children, "b", Some("<w:b/>".to_string()));
            upsert_child_slot(&mut split.children, "bCs", Some("<w:bCs/>".to_string()));
        } else {
            upsert_child_slot(
                &mut split.children,
                "b",
                Some("<w:b w:val=\"0\"/>".to_string()),
            );
            upsert_child_slot(
                &mut split.children,
                "bCs",
                Some("<w:bCs w:val=\"0\"/>".to_string()),
            );
        }
    }
    if snap.italic != eff.italic {
        if eff.italic {
            upsert_child_slot(&mut split.children, "i", Some("<w:i/>".to_string()));
            upsert_child_slot(&mut split.children, "iCs", Some("<w:iCs/>".to_string()));
        } else {
            upsert_child_slot(
                &mut split.children,
                "i",
                Some("<w:i w:val=\"0\"/>".to_string()),
            );
            upsert_child_slot(
                &mut split.children,
                "iCs",
                Some("<w:iCs w:val=\"0\"/>".to_string()),
            );
        }
    }
    if snap.color != eff.color {
        let color_hex = clean_hex(&eff.color, "1E293B");
        upsert_child_slot(
            &mut split.children,
            "color",
            Some(format!("<w:color w:val=\"{color_hex}\"/>")),
        );
    }
    if float_diff(snap.size_pt, eff.size_pt) {
        let hp = pt_to_half_pt(eff.size_pt);
        upsert_child_slot(
            &mut split.children,
            "sz",
            Some(format!("<w:sz w:val=\"{hp}\"/>")),
        );
        upsert_child_slot(
            &mut split.children,
            "szCs",
            Some(format!("<w:szCs w:val=\"{hp}\"/>")),
        );
    }

    split.children.sort_by_key(|(name, _)| ct_rpr_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

pub(super) fn patch_single_style_xml(
    style_xml: &str,
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
    suppress_num_pr: bool,
) -> Result<String, String> {
    let (need_ppr, need_rpr) = style_role_diffs_present(snap, eff, suppress_num_pr);
    if !need_ppr && !need_rpr {
        return Ok(style_xml.to_string());
    }
    let mut split = split_direct_children(style_xml)?;
    if need_ppr {
        let existing_ppr = split
            .children
            .iter()
            .find(|(n, _)| n == "pPr")
            .map(|(_, s)| s.clone());
        let patched = patch_ppr_element(existing_ppr.as_deref(), snap, eff, suppress_num_pr)?;
        if !split.children.iter().any(|(n, _)| n == "pPr") {
            let insert_at = split
                .children
                .iter()
                .position(|(n, _)| n == "rPr" || n == "tblPr")
                .unwrap_or(split.children.len());
            split
                .children
                .insert(insert_at, ("pPr".to_string(), patched));
        } else {
            for (n, s) in &mut split.children {
                if n == "pPr" {
                    *s = patched.clone();
                }
            }
        }
    }
    if need_rpr {
        let existing_rpr = split
            .children
            .iter()
            .find(|(n, _)| n == "rPr")
            .map(|(_, s)| s.clone());
        let patched = patch_rpr_element(existing_rpr.as_deref(), snap, eff)?;
        if !split.children.iter().any(|(n, _)| n == "rPr") {
            let insert_at = split
                .children
                .iter()
                .position(|(n, _)| n == "tblPr")
                .unwrap_or(split.children.len());
            split
                .children
                .insert(insert_at, ("rPr".to_string(), patched));
        } else {
            for (n, s) in &mut split.children {
                if n == "rPr" {
                    *s = patched.clone();
                }
            }
        }
    }
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

/// Surgically diffs `effective` vs `snapshot` across mapped paragraph styles in `word/styles.xml`.
/// Untouched styles and unrelated sibling XML tags (`w:snapToGrid`, `w:kinsoku`, etc.) stay byte-identical.
pub(super) fn patch_styles_xml_diff(
    styles_xml: &str,
    role_map: &DotxRoleMap,
    snapshot: &StyleProfile,
    effective: &StyleProfile,
    suppress_heading_numbering: bool,
) -> Result<String, String> {
    let mut role_targets: HashMap<&str, (&TextStyleSpec, &TextStyleSpec, bool)> = HashMap::new();
    let candidates: [(Option<&str>, &TextStyleSpec, &TextStyleSpec, bool); 9] = [
        (
            role_map.title.as_deref(),
            &snapshot.typography.title,
            &effective.typography.title,
            false,
        ),
        (
            role_map.subtitle.as_deref(),
            &snapshot.typography.subtitle,
            &effective.typography.subtitle,
            false,
        ),
        (
            role_map.h1.as_deref(),
            &snapshot.typography.h1,
            &effective.typography.h1,
            suppress_heading_numbering,
        ),
        (
            role_map.h2.as_deref(),
            &snapshot.typography.h2,
            &effective.typography.h2,
            suppress_heading_numbering,
        ),
        (
            role_map.h3.as_deref(),
            &snapshot.typography.h3,
            &effective.typography.h3,
            suppress_heading_numbering,
        ),
        (
            role_map.h4.as_deref(),
            &snapshot.typography.h4,
            &effective.typography.h4,
            suppress_heading_numbering,
        ),
        (
            role_map.body.as_deref(),
            &snapshot.typography.body,
            &effective.typography.body,
            false,
        ),
        (
            role_map.quote.as_deref(),
            &snapshot.typography.quote,
            &effective.typography.quote,
            false,
        ),
        (
            role_map.caption.as_deref(),
            &snapshot.typography.caption,
            &effective.typography.caption,
            false,
        ),
    ];

    let mut any_work = false;
    for (sid_opt, snap, eff, sup) in candidates {
        if let Some(sid) = sid_opt.filter(|s| !s.trim().is_empty()) {
            let (p_diff, r_diff) = style_role_diffs_present(snap, eff, sup);
            if p_diff || r_diff {
                any_work = true;
            }
            role_targets.insert(sid, (snap, eff, sup));
        }
    }
    if !any_work {
        return Ok(styles_xml.to_string());
    }

    let mut reader = Reader::from_str(styles_xml);
    let mut buf = Vec::new();
    let mut out = String::with_capacity(styles_xml.len());
    let mut last_copied = 0usize;
    let mut depth = 0usize;
    let mut active_style_start: Option<(usize, String)> = None;

    loop {
        let pos_before = reader.buffer_position() as usize;
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if depth == 1 && local == "style" {
                    if let Some(sid) = attr_val(e, "w:styleId") {
                        if role_targets.contains_key(sid.as_str()) {
                            out.push_str(&styles_xml[last_copied..pos_before]);
                            active_style_start = Some((pos_before, sid));
                        }
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let local = local_name_str(e.name().as_ref());
                if depth == 1 && local == "style" {
                    if let Some(sid) = attr_val(e, "w:styleId") {
                        if let Some(&(snap, eff, sup)) = role_targets.get(sid.as_str()) {
                            out.push_str(&styles_xml[last_copied..pos_before]);
                            let raw_open = styles_xml[pos_before..pos_after]
                                .trim_end()
                                .strip_suffix("/>")
                                .map(|s| format!("{s}></w:style>"))
                                .unwrap_or_else(|| styles_xml[pos_before..pos_after].to_string());
                            out.push_str(&patch_single_style_xml(&raw_open, snap, eff, sup)?);
                            last_copied = pos_after;
                        }
                    }
                }
            }
            Ok(Event::End(_)) => {
                let pos_after = reader.buffer_position() as usize;
                depth = depth.saturating_sub(1);
                if depth == 1 {
                    if let Some((start_idx, sid)) = active_style_start.take() {
                        let raw_style = &styles_xml[start_idx..pos_after];
                        let patched =
                            if let Some(&(snap, eff, sup)) = role_targets.get(sid.as_str()) {
                                patch_single_style_xml(raw_style, snap, eff, sup)?
                            } else {
                                raw_style.to_string()
                            };
                        out.push_str(&patched);
                        last_copied = pos_after;
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 styles.xml 失败: {e}")),
            _ => {}
        }
        buf.clear();
    }
    out.push_str(&styles_xml[last_copied..]);
    Ok(out)
}

pub(super) struct NativeTocStylesPlan {
    pub(super) style_ids: [String; 4],
    pub(super) missing_styles_xml: Vec<String>,
}

pub(super) fn default_toc_style_ids() -> [String; 4] {
    [
        "TOC1".to_string(),
        "TOC2".to_string(),
        "TOC3".to_string(),
        "TOC4".to_string(),
    ]
}

fn match_toc_level(candidate: &str) -> Option<usize> {
    let lower = candidate.trim().to_ascii_lowercase();
    match lower.as_str() {
        "toc 1" | "toc1" | "目录 1" | "目录1" => Some(0),
        "toc 2" | "toc2" | "目录 2" | "目录2" => Some(1),
        "toc 3" | "toc3" | "目录 3" | "目录3" => Some(2),
        "toc 4" | "toc4" | "目录 4" | "目录4" => Some(3),
        _ => None,
    }
}

fn alloc_unique_toc_style_id(level: u8, used_lower: &mut HashSet<String>) -> String {
    let preferred = format!("TOC{level}");
    if used_lower.insert(preferred.to_ascii_lowercase()) {
        return preferred;
    }
    let onedoc = format!("OneDocTOC{level}");
    if used_lower.insert(onedoc.to_ascii_lowercase()) {
        return onedoc;
    }
    let mut n = 2usize;
    loop {
        let cand = format!("OneDocTOC{level}_{n}");
        if used_lower.insert(cand.to_ascii_lowercase()) {
            return cand;
        }
        n += 1;
    }
}

pub(super) fn plan_native_toc_styles(
    styles_xml: &str,
    body_role_id: Option<&str>,
    body_spec: &TextStyleSpec,
    need_toc_styles: bool,
) -> Result<NativeTocStylesPlan, String> {
    let mut style_ids = default_toc_style_ids();
    if !need_toc_styles {
        return Ok(NativeTocStylesPlan {
            style_ids,
            missing_styles_xml: Vec::new(),
        });
    }

    let mut used_ids_lower = HashSet::new();
    let mut default_para_id: Option<String> = None;
    let mut by_name: [Option<String>; 4] = Default::default();
    let mut by_id: [Option<String>; 4] = Default::default();

    let mut reader = Reader::from_str(styles_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut cur_para_id: Option<String> = None;
    let mut cur_name: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name_str(e.name().as_ref());
                if depth == 1 && local == "style" {
                    if let Some(sid) = attr_val(e, "w:styleId") {
                        used_ids_lower.insert(sid.to_ascii_lowercase());
                        let stype = attr_val(e, "w:type").unwrap_or_default();
                        if stype.is_empty() || stype == "paragraph" {
                            let is_def = attr_val(e, "w:default")
                                .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                            if is_def && default_para_id.is_none() {
                                default_para_id = Some(sid.clone());
                            }
                            if let Some(idx) = match_toc_level(&sid) {
                                by_id[idx].get_or_insert_with(|| sid.clone());
                            }
                            if is_start {
                                cur_para_id = Some(sid);
                                cur_name = None;
                            }
                        }
                    }
                } else if depth == 2 && cur_para_id.is_some() && local == "name" {
                    cur_name = attr_val(e, "w:val");
                }
                if is_start {
                    depth += 1;
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                depth = depth.saturating_sub(1);
                if depth == 1 && local == "style" {
                    if let (Some(sid), Some(name)) = (cur_para_id.take(), cur_name.take()) {
                        if let Some(idx) = match_toc_level(&name) {
                            by_name[idx].get_or_insert(sid);
                        }
                    } else {
                        cur_para_id = None;
                        cur_name = None;
                    }
                }
            }
            Err(e) => return Err(format!("解析 styles.xml 失败: {e}")),
            _ => {}
        }
        buf.clear();
    }

    let resolved_base = body_role_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && used_ids_lower.contains(&s.to_ascii_lowercase()))
        .map(ToOwned::to_owned)
        .or(default_para_id);

    let mut missing_styles_xml = Vec::new();
    for idx in 0..4 {
        if let Some(existing) = by_name[idx].take().or_else(|| by_id[idx].take()) {
            style_ids[idx] = existing;
            continue;
        }
        let level = (idx + 1) as u8;
        let sid = alloc_unique_toc_style_id(level, &mut used_ids_lower);
        let xml = build_toc_style_xml_string(
            &sid,
            &format!("toc {level}"),
            resolved_base.as_deref(),
            level,
            body_spec,
        )?;
        missing_styles_xml.push(xml);
        style_ids[idx] = sid;
    }

    Ok(NativeTocStylesPlan {
        style_ids,
        missing_styles_xml,
    })
}

pub(super) fn append_styles_xml_entries(
    styles_xml: &str,
    additions: &[String],
) -> Result<String, String> {
    if additions.is_empty() {
        return Ok(styles_xml.to_string());
    }
    if let Some(idx) = styles_xml.rfind("</w:styles>") {
        let mut out = String::with_capacity(
            styles_xml.len() + additions.iter().map(String::len).sum::<usize>(),
        );
        out.push_str(&styles_xml[..idx]);
        for item in additions {
            out.push_str(item);
        }
        out.push_str(&styles_xml[idx..]);
        return Ok(out);
    }
    if let Some(start_idx) = styles_xml.find("<w:styles") {
        if let Some(rel_end) = styles_xml[start_idx..].find("/>") {
            let end_idx = start_idx + rel_end;
            let mut out = String::with_capacity(
                styles_xml.len() + additions.iter().map(String::len).sum::<usize>() + 16,
            );
            out.push_str(&styles_xml[..end_idx]);
            out.push('>');
            for item in additions {
                out.push_str(item);
            }
            out.push_str("</w:styles>");
            out.push_str(&styles_xml[end_idx + 2..]);
            return Ok(out);
        }
    }
    Err("word/styles.xml 缺少 </w:styles> 结束标签".to_string())
}
