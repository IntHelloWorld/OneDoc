use super::numbering_parse::ParsedNumberingDef;
use super::style_resolve::resolve_style_by_name_and_id;
use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use crate::models::{DotxRoleMap, DoubleNumberingReport, DoubleNumberingStyleHit};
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

fn find_numbering_pstyle_link(
    map: &HashMap<String, ParsedStyleProps>,
    numbering: &ParsedNumberingDef,
    start: &ParsedStyleProps,
) -> Option<(Option<String>, u8, String, Option<String>)> {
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
            if let Some(sample) = label {
                return Some((num_id, ilvl, sample, via));
            }
            return Some((num_id, ilvl, "native".to_string(), via));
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
        let lookup_node = styles.para_styles.get(&raw.style_id).unwrap_or(&raw);

        if let Some((num_id, ilvl, via_based_on)) =
            find_inherited_num_pr_source(&styles.para_styles, lookup_node)
        {
            let sample_format = numbering
                .resolve(&num_id, ilvl.unwrap_or(0))
                .map(|(fmt, txt)| {
                    if txt.is_empty() {
                        fmt.to_string()
                    } else {
                        format!("{fmt} ({txt})")
                    }
                });
            affected_roles.push(DoubleNumberingStyleHit {
                role: role.to_string(),
                style_id: lookup_node.style_id.clone(),
                style_name: lookup_node.name.clone(),
                num_id: Some(num_id),
                ilvl,
                via_based_on,
                sample_format,
            });
        } else if let Some((num_id, ilvl, sample, via_based_on)) =
            find_numbering_pstyle_link(&styles.para_styles, numbering, lookup_node)
        {
            affected_roles.push(DoubleNumberingStyleHit {
                role: role.to_string(),
                style_id: lookup_node.style_id.clone(),
                style_name: lookup_node.name.clone(),
                num_id,
                ilvl: Some(ilvl),
                via_based_on,
                sample_format: Some(sample),
            });
        }
    }

    if affected_roles.is_empty() {
        return DoubleNumberingReport {
            has_native_heading_numbering: false,
            affected_roles,
            recommended_choice: "none".to_string(),
            summary: String::new(),
        };
    }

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
    }
}
