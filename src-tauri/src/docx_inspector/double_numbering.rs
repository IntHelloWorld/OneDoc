use super::numbering_parse::{split_numbering_prefix, ParsedNumberingDef};
use super::style_resolve::resolve_style_by_name_and_id;
use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use crate::models::{
    DotxRoleMap, DoubleNumberingReport, DoubleNumberingStyleHit, HeadingNumbering,
};
use crate::numbering::{format_heading_number_by_pattern, get_pattern_for_level};
use std::collections::{HashMap, HashSet};

fn find_inherited_num_pr_source(
    map: &HashMap<String, ParsedStyleProps>,
    start: &ParsedStyleProps,
) -> Option<(String, Option<u8>, Option<String>)> {
    let mut visited: HashSet<&str> = HashSet::new();
    visited.insert(start.style_id.as_str());
    let mut cur = start;

    for hop in 0..=10 {
        if cur.num_suppressed {
            return None;
        }
        if let Some(ref num_id) = cur.num_id {
            let via = if hop == 0 {
                None
            } else {
                Some(cur.style_id.clone())
            };
            return Some((num_id.clone(), cur.ilvl, via));
        }
        let Some(ref base_id) = cur.based_on else {
            break;
        };
        if visited.contains(base_id.as_str()) {
            break;
        }
        let Some(parent) = map.get(base_id) else {
            break;
        };
        visited.insert(parent.style_id.as_str());
        cur = parent;
    }

    None
}

struct NumberingPStyleLink {
    num_id: Option<String>,
    ilvl: u8,
    sample: String,
    via_based_on: Option<String>,
    num_fmt: String,
    lvl_text: String,
}

fn find_numbering_pstyle_link(
    map: &HashMap<String, ParsedStyleProps>,
    numbering: &ParsedNumberingDef,
    start: &ParsedStyleProps,
) -> Option<NumberingPStyleLink> {
    let mut visited: HashSet<&str> = HashSet::new();
    visited.insert(start.style_id.as_str());
    let mut cur = start;

    for hop in 0..=10 {
        if cur.num_suppressed {
            return None;
        }
        if let Some((num_id, ilvl, fmt, txt)) = numbering.resolve_by_style_id(&cur.style_id) {
            let label = match (fmt.trim(), txt.trim()) {
                ("", "") => None,
                (f, "") => Some(f.to_string()),
                ("", t) => Some(t.to_string()),
                (f, t) => Some(format!("{f} ({t})")),
            };
            let via = if hop == 0 {
                None
            } else {
                Some(cur.style_id.clone())
            };
            let sample = label.unwrap_or_else(|| "native".to_string());
            return Some(NumberingPStyleLink {
                num_id,
                ilvl,
                sample,
                via_based_on: via,
                num_fmt: fmt,
                lvl_text: txt,
            });
        }
        let Some(ref base_id) = cur.based_on else {
            break;
        };
        if visited.contains(base_id.as_str()) {
            break;
        }
        let Some(parent) = map.get(base_id) else {
            break;
        };
        visited.insert(parent.style_id.as_str());
        cur = parent;
    }

    None
}

fn default_sample_body_for_role(role: &str) -> &'static str {
    match role {
        "h1" => "项目说明",
        "h2" => "研究背景",
        "h3" => "关键技术",
        _ => "实施细节",
    }
}

fn render_native_preview_prefix(
    num_fmt: Option<&str>,
    lvl_text: Option<&str>,
    role: &str,
) -> String {
    let txt = lvl_text.unwrap_or("").trim();
    if txt.is_empty() {
        return match role {
            "h1" => "第一章 ".to_string(),
            "h2" => "1.1 ".to_string(),
            "h3" => "1.1.1 ".to_string(),
            _ => "（1）".to_string(),
        };
    }
    let is_zh = num_fmt
        .map(|f| {
            let low = f.to_ascii_lowercase();
            low.contains("chinese") || low.contains("ideograph")
        })
        .unwrap_or(false);
    let rep = if is_zh { "一" } else { "1" };
    let mut out = txt.to_string();
    for ph in ["%1", "%2", "%3", "%4"] {
        out = out.replace(ph, rep);
    }
    if !out.ends_with(' ') && !out.ends_with('、') && !out.ends_with('）') && !out.ends_with(')')
    {
        out.push(' ');
    }
    out
}

fn join_prefix_and_heading(prefix: &str, text: &str) -> String {
    let clean_text = text.trim();
    if prefix.is_empty() {
        return clean_text.to_string();
    }
    if prefix.ends_with(char::is_whitespace)
        || prefix.ends_with('、')
        || prefix.ends_with('）')
        || prefix.ends_with(')')
    {
        format!("{prefix}{clean_text}")
    } else {
        format!("{prefix} {clean_text}")
    }
}

fn normalize_single_line_heading(raw: &str) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        None
    } else {
        let chars: Vec<char> = trimmed.chars().collect();
        if chars.len() > 36 {
            Some(format!("{}…", chars[..35].iter().collect::<String>()))
        } else {
            Some(trimmed.to_string())
        }
    }
}

fn build_hit_comparison(
    role: &str,
    num_fmt: Option<&str>,
    lvl_text: Option<&str>,
    samples: Option<&Vec<String>>,
    profile_numbering: Option<&HeadingNumbering>,
) -> (String, String, String) {
    let native_prefix = render_native_preview_prefix(num_fmt, lvl_text, role);
    let clean_samples: Vec<String> = samples
        .map(|list| {
            list.iter()
                .filter_map(|s| normalize_single_line_heading(s))
                .collect()
        })
        .unwrap_or_default();
    let literal_sample = clean_samples
        .iter()
        .find(|s| split_numbering_prefix(s).is_some())
        .cloned();
    let first_sample = literal_sample
        .clone()
        .or_else(|| clean_samples.into_iter().next());

    let level = match role {
        "h1" => 1,
        "h2" => 2,
        "h3" => 3,
        "h4" => 4,
        _ => 1,
    };
    let active_onedoc_prefix = profile_numbering.and_then(|pn| {
        if !pn.enabled {
            return None;
        }
        let pat = get_pattern_for_level(level, pn);
        if pat.trim().is_empty() {
            None
        } else {
            Some(format_heading_number_by_pattern(level, [1, 1, 1, 1], pn))
        }
    });

    let is_confirmed = literal_sample.is_some() || active_onedoc_prefix.is_some();
    let severity = if is_confirmed {
        "confirmed".to_string()
    } else {
        "suspected".to_string()
    };

    let (expected_heading, actual_combined_preview) = match first_sample {
        Some(sample) => {
            if split_numbering_prefix(&sample).is_some() {
                let actual = join_prefix_and_heading(&native_prefix, &sample);
                (sample, actual)
            } else if let Some(ref onedoc_prefix) = active_onedoc_prefix {
                let expected = join_prefix_and_heading(onedoc_prefix, &sample);
                let actual = join_prefix_and_heading(&native_prefix, &expected);
                (expected, actual)
            } else {
                let expected = join_prefix_and_heading(&native_prefix, &sample);
                let actual = join_prefix_and_heading(&native_prefix, &expected);
                (expected, actual)
            }
        }
        None => {
            let body = default_sample_body_for_role(role);
            if let Some(ref onedoc_prefix) = active_onedoc_prefix {
                let expected = join_prefix_and_heading(onedoc_prefix, body);
                let actual = join_prefix_and_heading(&native_prefix, &expected);
                (expected, actual)
            } else {
                let expected = join_prefix_and_heading(&native_prefix, body);
                let actual = join_prefix_and_heading(&native_prefix, &expected);
                (expected, actual)
            }
        }
    };

    (expected_heading, actual_combined_preview, severity)
}

struct HeadingRoleSpec<'a> {
    role: &'a str,
    mapped_sid: Option<&'a str>,
    name_cands: &'a [&'a str],
    id_cands: &'a [&'a str],
}

pub(super) fn detect_double_heading_numbering(
    styles: &ParsedStylesSheet,
    numbering: &ParsedNumberingDef,
    role_map: &DotxRoleMap,
) -> DoubleNumberingReport {
    detect_double_heading_numbering_with_samples(styles, numbering, role_map, None, None)
}

pub(super) enum HeadingSamples<'a> {
    ByRole(&'a HashMap<String, Vec<String>>),
    ByStyle(&'a HashMap<String, Vec<String>>),
}

pub(super) fn detect_double_heading_numbering_with_samples(
    styles: &ParsedStylesSheet,
    numbering: &ParsedNumberingDef,
    role_map: &DotxRoleMap,
    heading_samples: Option<HeadingSamples<'_>>,
    profile_numbering: Option<&HeadingNumbering>,
) -> DoubleNumberingReport {
    let specs = [
        HeadingRoleSpec {
            role: "h1",
            mapped_sid: role_map.h1.as_deref(),
            name_cands: &["heading 1", "heading1", "onedocheading1", "标题 1", "标题1"],
            id_cands: &["Heading1", "heading 1", "标题 1"],
        },
        HeadingRoleSpec {
            role: "h2",
            mapped_sid: role_map.h2.as_deref(),
            name_cands: &["heading 2", "heading2", "onedocheading2", "标题 2", "标题2"],
            id_cands: &["Heading2", "heading 2", "标题 2"],
        },
        HeadingRoleSpec {
            role: "h3",
            mapped_sid: role_map.h3.as_deref(),
            name_cands: &["heading 3", "heading3", "onedocheading3", "标题 3", "标题3"],
            id_cands: &["Heading3", "heading 3", "标题 3"],
        },
        HeadingRoleSpec {
            role: "h4",
            mapped_sid: role_map.h4.as_deref(),
            name_cands: &["heading 4", "heading4", "onedocheading4", "标题 4", "标题4"],
            id_cands: &["Heading4", "heading 4", "标题 4"],
        },
    ];

    let mut affected_roles = Vec::new();
    for spec in specs {
        let role = spec.role;
        let mapped_sid = spec.mapped_sid;
        let name_cands = spec.name_cands;
        let id_cands = spec.id_cands;
        let raw_style = mapped_sid
            .and_then(|sid| styles.para_styles.get(sid).cloned())
            .or_else(|| resolve_style_by_name_and_id(&styles.para_styles, name_cands, id_cands));

        let Some(raw) = raw_style else {
            continue;
        };
        let samples = match &heading_samples {
            Some(HeadingSamples::ByRole(map)) => map.get(role),
            Some(HeadingSamples::ByStyle(map)) => map.get(&raw.style_id),
            None => None,
        };
        let lookup_node = styles.para_styles.get(&raw.style_id).unwrap_or(&raw);

        if let Some((num_id, ilvl, via_based_on)) =
            find_inherited_num_pr_source(&styles.para_styles, lookup_node)
        {
            let resolved_num = numbering.resolve(&num_id, ilvl.unwrap_or(0));
            let sample_format = resolved_num.map(|(fmt, txt)| {
                if txt.is_empty() {
                    fmt.to_string()
                } else {
                    format!("{fmt} ({txt})")
                }
            });
            let (expected_heading, actual_combined_preview, severity) = build_hit_comparison(
                role,
                resolved_num.map(|(f, _)| f),
                resolved_num.map(|(_, t)| t),
                samples,
                profile_numbering,
            );
            affected_roles.push(DoubleNumberingStyleHit {
                role: role.to_string(),
                style_id: lookup_node.style_id.clone(),
                style_name: lookup_node.name.clone(),
                explicit_zero_indent: None,
                num_id: Some(num_id),
                ilvl,
                via_based_on,
                sample_format,
                expected_heading: Some(expected_heading),
                actual_combined_preview: Some(actual_combined_preview),
                severity: Some(severity),
            });
        } else if let Some(link) =
            find_numbering_pstyle_link(&styles.para_styles, numbering, lookup_node)
        {
            let (expected_heading, actual_combined_preview, severity) = build_hit_comparison(
                role,
                Some(link.num_fmt.as_str()),
                Some(link.lvl_text.as_str()),
                samples,
                profile_numbering,
            );
            affected_roles.push(DoubleNumberingStyleHit {
                role: role.to_string(),
                style_id: lookup_node.style_id.clone(),
                style_name: lookup_node.name.clone(),
                explicit_zero_indent: None,
                num_id: link.num_id,
                ilvl: Some(link.ilvl),
                via_based_on: link.via_based_on,
                sample_format: Some(link.sample),
                expected_heading: Some(expected_heading),
                actual_combined_preview: Some(actual_combined_preview),
                severity: Some(severity),
            });
        }
    }

    if affected_roles.is_empty() {
        return DoubleNumberingReport {
            has_native_heading_numbering: false,
            affected_roles,
            recommended_choice: "none".to_string(),
            summary: String::new(),
            severity: None,
            sample_expected_heading: None,
            sample_actual_combined_preview: None,
        };
    }

    let any_confirmed = affected_roles
        .iter()
        .any(|h| h.severity.as_deref() == Some("confirmed"));
    let report_severity = if any_confirmed {
        "confirmed"
    } else {
        "suspected"
    }
    .to_string();
    let primary_hit = affected_roles
        .iter()
        .find(|h| h.severity.as_deref() == Some("confirmed"))
        .or_else(|| affected_roles.first());
    let sample_expected_heading = primary_hit.and_then(|h| h.expected_heading.clone());
    let sample_actual_combined_preview =
        primary_hit.and_then(|h| h.actual_combined_preview.clone());

    let role_desc: Vec<String> = affected_roles
        .iter()
        .map(|h| {
            let name = if h.style_name.is_empty() {
                h.style_id.as_str()
            } else {
                h.style_name.as_str()
            };
            format!("{} ({})", h.role.to_ascii_uppercase(), name)
        })
        .collect();
    let summary = format!(
        "检测到母版标题样式 {} 已包含 Word 原生 w:numPr 自动编号；绑定时请明确选择「采用母版原生编号 (native)」或「抑制母版编号」，防止出现“第1章 第1章”双重编号。",
        role_desc.join("、")
    );

    DoubleNumberingReport {
        has_native_heading_numbering: true,
        affected_roles,
        recommended_choice: "native".to_string(),
        summary,
        severity: Some(report_severity),
        sample_expected_heading,
        sample_actual_combined_preview,
    }
}
