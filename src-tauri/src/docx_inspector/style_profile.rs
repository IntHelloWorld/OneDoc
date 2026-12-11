use super::header_footer::{parse_header_footer_xml, ParsedHeaderFooterPart, ParsedSectPr};
use super::style_analysis::analyze_docx_styles;
use super::styles_xml::ParsedStylesSheet;
use super::theme::ThemeInfo;
use super::{DocxStyleAnalysis, InferredRoleCluster};
use crate::models::{ExtractedStyleResult, StyleProfile, TextStyleSpec};
use crate::ooxml::color::is_chromatic_color;
use crate::ooxml::package::{DocumentRels, DocxPackage};
use crate::ooxml::spec::infer_page_size_name;
use std::collections::{HashMap, HashSet};
pub(super) fn retarget_pattern_level(pattern: &str, target_level: u8) -> String {
    let lvl = target_level.clamp(1, 4);
    // Keep multi-level dotted patterns like "{n1}.{n2} " untouched
    if pattern.contains("{n1}.{n2}") {
        return pattern.to_string();
    }
    let mut out = pattern.to_string();
    for from in 1..=4 {
        let zh_from = format!("{{zh{from}}}");
        let n_from = format!("{{n{from}}}");
        if out.contains(&zh_from) {
            out = out.replace(&zh_from, &format!("{{zh{lvl}}}"));
        }
        if out.contains(&n_from) {
            out = out.replace(&n_from, &format!("{{n{lvl}}}"));
        }
    }
    out
}

pub(super) fn summarize_spec(label: &str, spec: &TextStyleSpec) -> String {
    let line_summary = match spec.line_spacing_rule.as_str() {
        "exact" => format!("行距 {}pt", spec.line_spacing_value),
        "atLeast" => format!("行距 至少{}pt", spec.line_spacing_value),
        _ => format!("行距 {}倍", spec.line_spacing_value),
    };
    let mut parts = vec![
        format!("中文字体 {}", spec.font_zh),
        format!("西文字体 {}", spec.font_en),
        format!("字号 {}pt", spec.size_pt),
        line_summary,
    ];
    if spec.bold {
        parts.push("加粗".to_string());
    }
    if spec.first_line_indent_chars > 0.0 {
        parts.push(format!("首行缩进 {}字符", spec.first_line_indent_chars));
    }
    format!("{}：{}", label, parts.join(" · "))
}

// ---------------------------------------------------------------------------
// 7. Public Style Analysis & Role Mapping APIs
// ---------------------------------------------------------------------------

pub(super) fn finalize_heading_colors_and_primary(
    profile: &mut StyleProfile,
    observed_roles: &HashSet<&str>,
) -> Option<String> {
    let role_names = ["h1", "h2", "h3", "h4"];
    let display_names = ["H1", "H2", "H3", "H4"];
    let initial_colors = [
        profile.typography.h1.color.clone(),
        profile.typography.h2.color.clone(),
        profile.typography.h3.color.clone(),
        profile.typography.h4.color.clone(),
    ];
    let observed: [bool; 4] = [
        observed_roles.contains(role_names[0]),
        observed_roles.contains(role_names[1]),
        observed_roles.contains(role_names[2]),
        observed_roles.contains(role_names[3]),
    ];

    let mut inherited_records: Vec<(&'static str, &'static str, String)> = Vec::new();
    for i in 0..4 {
        if observed[i] {
            continue;
        }
        let nearest = (0..4)
            .filter(|&j| observed[j])
            .min_by_key(|&j| (i.abs_diff(j), j));
        let (target_color, source_label) = match nearest {
            Some(j) => (initial_colors[j].clone(), display_names[j]),
            None => (profile.typography.body.color.clone(), "正文"),
        };
        match i {
            0 => profile.typography.h1.color = target_color.clone(),
            1 => profile.typography.h2.color = target_color.clone(),
            2 => profile.typography.h3.color = target_color.clone(),
            _ => profile.typography.h4.color = target_color.clone(),
        }
        inherited_records.push((display_names[i], source_label, target_color));
    }

    let h1_color = &profile.typography.h1.color;
    if is_chromatic_color(h1_color) || observed[0] {
        profile.colors.primary = h1_color.clone();
    } else {
        profile.colors.primary = profile.typography.body.color.clone();
    }

    if inherited_records.is_empty() {
        return None;
    }

    let mut groups: Vec<(&'static str, String, Vec<&'static str>)> = Vec::new();
    for (lvl_name, src_label, col) in inherited_records {
        if let Some(g) = groups
            .iter_mut()
            .find(|(s, c, _)| *s == src_label && *c == col)
        {
            g.2.push(lvl_name);
        } else {
            groups.push((src_label, col, vec![lvl_name]));
        }
    }
    let parts: Vec<String> = groups
        .into_iter()
        .map(|(src, col, lvls)| {
            if src == "正文" {
                format!("{} 沿用正文颜色 ({})", lvls.join("、"), col)
            } else {
                format!("{} 沿用 {} 颜色 ({})", lvls.join("、"), src, col)
            }
        })
        .collect();
    Some(format!("未观测标题层级颜色继承：{}", parts.join("；")))
}

pub(super) fn resolve_effective_role_map<'a>(
    clusters: &'a [InferredRoleCluster],
    mapping: Option<&HashMap<String, String>>,
) -> (
    HashMap<&'static str, &'a InferredRoleCluster>,
    [Option<String>; 4],
    bool,
) {
    let mut candidates: Vec<(&str, bool, &InferredRoleCluster)> = Vec::new();
    for cluster in clusters {
        if let Some(override_role) = mapping.and_then(|m| m.get(&cluster.cluster_id)) {
            candidates.push((override_role.as_str(), true, cluster));
        } else {
            candidates.push((cluster.suggested_role.as_str(), false, cluster));
        }
    }

    candidates.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.paragraph_count.cmp(&a.2.paragraph_count))
            .then_with(|| {
                b.2.confidence
                    .partial_cmp(&a.2.confidence)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let mut role_map: HashMap<&'static str, &'a InferredRoleCluster> = HashMap::new();
    let mut mapped_patterns: [Option<String>; 4] = [None, None, None, None];
    for (role, _, cluster) in candidates {
        let canonical = match role {
            "title" => "title",
            "subtitle" => "subtitle",
            "h1" => "h1",
            "h2" => "h2",
            "h3" => "h3",
            "h4" => "h4",
            "body" => "body",
            "quote" => "quote",
            "caption" => "caption",
            _ => continue,
        };
        if role_map.contains_key(canonical) {
            continue;
        }
        role_map.insert(canonical, cluster);
        match canonical {
            "h1" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[0] = Some(retarget_pattern_level(pat, 1));
                }
            }
            "h2" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[1] = Some(retarget_pattern_level(pat, 2));
                }
            }
            "h3" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[2] = Some(retarget_pattern_level(pat, 3));
                }
            }
            "h4" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[3] = Some(retarget_pattern_level(pat, 4));
                }
            }
            _ => {}
        }
    }

    let has_consistent_h1_h2 = mapped_patterns[0].is_some() || mapped_patterns[1].is_some();
    (role_map, mapped_patterns, has_consistent_h1_h2)
}

#[derive(Default, Clone, Debug)]
pub(super) struct DetectedHeaderFooterInfo {
    pub(super) present: bool,
    pub(super) sample_excerpt: String,
    pub(super) occurrence_count: usize,
    pub(super) spec: Option<TextStyleSpec>,
    pub(super) style_id: Option<String>,
    pub(super) style_name: Option<String>,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_section_and_hf_to_profile(
    pkg: &mut DocxPackage,
    rels: &DocumentRels,
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    sections: &[ParsedSectPr],
    even_and_odd: bool,
    base_profile: &mut StyleProfile,
    summary: &mut Vec<String>,
) -> Result<DetectedHeaderFooterInfo, String> {
    // 6. Apply primary section page size, margins, and headers/footers
    let primary_sect = sections
        .iter()
        .enumerate()
        .max_by(|(i1, s1), (i2, s2)| s1.para_count.cmp(&s2.para_count).then_with(|| i1.cmp(i2)))
        .map(|(_, s)| s);

    if let Some(sect) = primary_sect {
        let new_w = sect.pg_w_mm.unwrap_or(base_profile.page.width_mm);
        let new_h = sect.pg_h_mm.unwrap_or(base_profile.page.height_mm);
        if new_w > 0.0 && new_h > 0.0 {
            base_profile.page.width_mm = new_w;
            base_profile.page.height_mm = new_h;
            base_profile.page.size = infer_page_size_name(new_w, new_h);
        }
        let mt = sect
            .margin_top_mm
            .unwrap_or(base_profile.page.margin_top_mm);
        let mb = sect
            .margin_bottom_mm
            .unwrap_or(base_profile.page.margin_bottom_mm);
        let ml = sect
            .margin_left_mm
            .unwrap_or(base_profile.page.margin_left_mm);
        let mr = sect
            .margin_right_mm
            .unwrap_or(base_profile.page.margin_right_mm);
        if mt >= 0.0 && mb >= 0.0 && mt + mb < base_profile.page.height_mm {
            base_profile.page.margin_top_mm = mt;
            base_profile.page.margin_bottom_mm = mb;
        }
        if ml >= 0.0 && mr >= 0.0 && ml + mr < base_profile.page.width_mm {
            base_profile.page.margin_left_mm = ml;
            base_profile.page.margin_right_mm = mr;
        }
        if sect.pg_w_mm.is_some() || sect.margin_top_mm.is_some() {
            summary.push(format!(
                "页面与边距：{} {}×{}mm（上{} 下{} 左{} 右{}mm）",
                base_profile.page.size,
                base_profile.page.width_mm,
                base_profile.page.height_mm,
                base_profile.page.margin_top_mm,
                base_profile.page.margin_bottom_mm,
                base_profile.page.margin_left_mm,
                base_profile.page.margin_right_mm
            ));
        }
    }

    // Headers & Footers extraction
    let different_first_page = sections.iter().any(|s| s.title_pg);
    let resolve_ref_part = |pkg: &mut DocxPackage,
                            rid: &str,
                            is_header: bool|
     -> Result<Option<ParsedHeaderFooterPart>, String> {
        let zip_path = if is_header {
            rels.headers.get(rid).or_else(|| rels.all_by_id.get(rid))
        } else {
            rels.footers.get(rid).or_else(|| rels.all_by_id.get(rid))
        };
        if let Some(p) = zip_path {
            if let Some(xml) = pkg.read_xml(p)? {
                return Ok(Some(parse_header_footer_xml(&xml, styles, theme)));
            }
        }
        Ok(None)
    };

    let find_ref = |kind: &str, is_header: bool| -> Option<String> {
        if let Some(sect) = primary_sect {
            let map = if is_header {
                &sect.header_refs
            } else {
                &sect.footer_refs
            };
            if let Some(rid) = map.get(kind) {
                return Some(rid.clone());
            }
        }
        for sect in sections {
            let map = if is_header {
                &sect.header_refs
            } else {
                &sect.footer_refs
            };
            if let Some(rid) = map.get(kind) {
                return Some(rid.clone());
            }
        }
        None
    };

    let default_hdr = match find_ref("default", true) {
        Some(rid) => resolve_ref_part(pkg, &rid, true)?,
        None => None,
    };
    let first_hdr = match find_ref("first", true) {
        Some(rid) => resolve_ref_part(pkg, &rid, true)?,
        None => None,
    };
    let even_hdr = match find_ref("even", true) {
        Some(rid) => resolve_ref_part(pkg, &rid, true)?,
        None => None,
    };
    let default_ftr = match find_ref("default", false) {
        Some(rid) => resolve_ref_part(pkg, &rid, false)?,
        None => None,
    };
    let first_ftr = match find_ref("first", false) {
        Some(rid) => resolve_ref_part(pkg, &rid, false)?,
        None => None,
    };

    let mut hf_summary_parts = Vec::new();
    if let Some(ref hdr) = default_hdr {
        if !hdr.text.is_empty() {
            base_profile.header_footer.show_header = true;
            base_profile.header_footer.header_text = hdr.text.clone();
            base_profile.header_footer.header_border_bottom = hdr.has_bottom_border;
            hf_summary_parts.push(format!(
                "页眉「{}」{}",
                hdr.text,
                if hdr.has_bottom_border {
                    "(带底线)"
                } else {
                    ""
                }
            ));
        } else {
            base_profile.header_footer.show_header = false;
            base_profile.header_footer.header_text.clear();
            base_profile.header_footer.header_border_bottom = false;
        }
    }

    if let Some(ref ftr) = default_ftr {
        let has_pn = ftr.has_page_field || ftr.has_numpages_field;
        if has_pn || !ftr.text.is_empty() {
            base_profile.header_footer.show_footer = true;
            base_profile.header_footer.footer_text = ftr.text.clone();
            base_profile.header_footer.show_page_number = has_pn;
            if let Some(ref fmt) = ftr.page_number_format {
                base_profile.header_footer.page_number_format = fmt.clone();
            }
            if let Some(ref al) = ftr.page_number_align {
                base_profile.header_footer.page_number_align = al.clone();
            }
            if has_pn {
                hf_summary_parts.push(format!(
                    "页码({}/{})",
                    base_profile.header_footer.page_number_format,
                    base_profile.header_footer.page_number_align
                ));
            }
            if !ftr.text.is_empty() {
                hf_summary_parts.push(format!("页脚「{}」", ftr.text));
            }
        } else {
            base_profile.header_footer.show_footer = false;
            base_profile.header_footer.footer_text.clear();
            base_profile.header_footer.show_page_number = false;
        }
    }

    if different_first_page {
        base_profile.header_footer.different_first_page = Some(true);
        hf_summary_parts.push("首页不同".to_string());
        if let Some(ref fh) = first_hdr {
            if !fh.text.is_empty() {
                base_profile.header_footer.first_page_header_text = Some(fh.text.clone());
            }
        }
        if let Some(ref ff) = first_ftr {
            if !ff.text.is_empty() {
                base_profile.header_footer.first_page_footer_text = Some(ff.text.clone());
            }
        }
    }
    if even_and_odd {
        base_profile.header_footer.different_odd_even = Some(true);
        hf_summary_parts.push("奇偶页不同".to_string());
        if let Some(ref eh) = even_hdr {
            if !eh.text.is_empty() {
                base_profile.header_footer.even_header_text = Some(eh.text.clone());
            }
        }
    }
    if !hf_summary_parts.is_empty() {
        summary.push(format!("页眉页脚：{}", hf_summary_parts.join(" · ")));
    }

    let mut hf_parts_count = 0usize;
    let mut excerpt_parts: Vec<String> = Vec::new();
    let mut active_part: Option<&ParsedHeaderFooterPart> = None;

    if let Some(ref hdr) = default_hdr {
        if !hdr.text.is_empty() {
            hf_parts_count += 1;
            excerpt_parts.push(hdr.text.clone());
            active_part = Some(hdr);
        }
    }
    if let Some(ref ftr) = default_ftr {
        let has_pn = ftr.has_page_field || ftr.has_numpages_field;
        if has_pn || !ftr.text.is_empty() {
            hf_parts_count += 1;
            if !ftr.text.is_empty() {
                excerpt_parts.push(ftr.text.clone());
            } else if has_pn {
                excerpt_parts.push("第 1 页".to_string());
            }
            if active_part.is_none() {
                active_part = Some(ftr);
            }
        }
    }
    if let Some(ref fh) = first_hdr {
        if !fh.text.is_empty() {
            hf_parts_count += 1;
            if active_part.is_none() {
                active_part = Some(fh);
            }
        }
    }
    if let Some(ref ff) = first_ftr {
        if !ff.text.is_empty() {
            hf_parts_count += 1;
            if active_part.is_none() {
                active_part = Some(ff);
            }
        }
    }
    if let Some(ref eh) = even_hdr {
        if !eh.text.is_empty() {
            hf_parts_count += 1;
            if active_part.is_none() {
                active_part = Some(eh);
            }
        }
    }

    let hf_info = if let Some(part) = active_part {
        let mut spec = base_profile.typography.body.clone();
        spec.bold = false;
        spec.italic = false;
        spec.first_line_indent_chars = 0.0;
        spec.space_before_pt = 0.0;
        spec.space_after_pt = 0.0;
        spec.line_spacing_rule = "multiple".to_string();
        spec.line_spacing_value = 1.15;
        spec.size_pt = part
            .size_pt
            .or(base_profile.header_footer.page_number_size_pt)
            .unwrap_or(9.0);
        if let Some(ref fz) = part.font_zh {
            spec.font_zh = fz.clone();
        } else if let Some(ref pnf) = base_profile.header_footer.page_number_font {
            spec.font_zh = pnf.clone();
        }
        if let Some(ref fe) = part.font_en {
            spec.font_en = fe.clone();
        }
        spec.align = part
            .align
            .clone()
            .or_else(|| part.page_number_align.clone())
            .unwrap_or_else(|| base_profile.header_footer.page_number_align.clone());
        DetectedHeaderFooterInfo {
            present: true,
            sample_excerpt: excerpt_parts.join(" · "),
            occurrence_count: hf_parts_count.max(1),
            spec: Some(spec),
            style_id: part.style_id.clone(),
            style_name: part.style_name.clone(),
        }
    } else {
        DetectedHeaderFooterInfo::default()
    };

    Ok(hf_info)
}

pub fn apply_role_mapping_to_profile(
    analysis: &DocxStyleAnalysis,
    mapping: &HashMap<String, String>,
) -> StyleProfile {
    let mut profile = analysis.profile.clone();
    let (role_map, mapped_patterns, has_consistent_h1_h2) =
        resolve_effective_role_map(&analysis.clusters, Some(mapping));

    let mut applied: HashSet<&str> = HashSet::new();
    for (&role, &cluster) in &role_map {
        applied.insert(role);
        match role {
            "title" => profile.typography.title = cluster.spec.clone(),
            "subtitle" => profile.typography.subtitle = cluster.spec.clone(),
            "h1" => profile.typography.h1 = cluster.spec.clone(),
            "h2" => profile.typography.h2 = cluster.spec.clone(),
            "h3" => profile.typography.h3 = cluster.spec.clone(),
            "h4" => profile.typography.h4 = cluster.spec.clone(),
            "body" => {
                profile.typography.body = cluster.spec.clone();
                profile.colors.text = cluster.spec.color.clone();
            }
            "quote" => {
                profile.typography.quote = cluster.spec.clone();
                if let Some(ref bg) = cluster.spec.background_color {
                    profile.colors.callout_bg = bg.clone();
                }
            }
            "caption" => profile.typography.caption = cluster.spec.clone(),
            _ => {}
        }
    }

    let _ = finalize_heading_colors_and_primary(&mut profile, &applied);

    profile.numbering.enabled = has_consistent_h1_h2;
    if has_consistent_h1_h2 {
        profile.numbering.h1_pattern = mapped_patterns[0].clone().unwrap_or_default();
        profile.numbering.h2_pattern = mapped_patterns[1].clone().unwrap_or_default();
        profile.numbering.h3_pattern = mapped_patterns[2].clone().unwrap_or_default();
        profile.numbering.h4_pattern = mapped_patterns[3].clone().unwrap_or_default();
    }
    profile
}

pub fn extract_docx_style_profile(
    path: &str,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    let analysis = analyze_docx_styles(path, base_profile)?;
    Ok(ExtractedStyleResult {
        profile: analysis.profile,
        summary: analysis.summary,
    })
}

// ---------------------------------------------------------------------------
// 8. AST Importer (Reuses Statistical Role Inference & Optional Mapping)
// ---------------------------------------------------------------------------
