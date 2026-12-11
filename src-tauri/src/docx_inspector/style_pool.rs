use std::collections::{HashMap, HashSet};

use super::dotx_inspect::build_role_map_from_styles;
use super::outline::ParsedParagraph;
use super::role_cluster::RoleInferenceOutput;
use super::style_profile::DetectedHeaderFooterInfo;
use super::style_resolve::{normalize_style_name, parsed_props_to_spec};
use super::styles_xml::ParsedStylesSheet;
use super::table_infer::InferredTableInfo;
use super::theme::ThemeInfo;
use crate::models::{
    ExemplarRoleSlotSummary, ExemplarSourceStyleCard, ExemplarStylePool, StyleProfile,
    TextStyleSpec,
};

const SLOT_DISPLAY_ORDER: &[&str] = &[
    "title",
    "subtitle",
    "h1",
    "h2",
    "h3",
    "h4",
    "body",
    "quote",
    "caption",
    "tableHeader",
    "tableBody",
    "headerFooter",
];

fn is_core_slot(role: &str) -> bool {
    matches!(
        role,
        "h1" | "h2"
            | "h3"
            | "h4"
            | "body"
            | "tableHeader"
            | "tableBody"
            | "caption"
            | "headerFooter"
    )
}

pub(super) fn make_sample_excerpt(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() > 60 {
        format!("{}…", chars[..59].iter().collect::<String>())
    } else {
        trimmed.to_string()
    }
}

fn is_default_body_style(
    sid: &str,
    sname: Option<&str>,
    default_para_style_id: Option<&str>,
) -> bool {
    if default_para_style_id == Some(sid) {
        return true;
    }
    let norm_sid = normalize_style_name(sid);
    let norm_name = sname.map(normalize_style_name).unwrap_or_default();
    matches!(norm_name.as_str(), "normal" | "正文" | "standard")
        || matches!(norm_sid.as_str(), "normal" | "正文" | "standard")
}

fn role_direct_display_name(role: &str) -> String {
    match role {
        "title" => "直接格式 · 主标题",
        "subtitle" => "直接格式 · 副标题",
        "h1" => "直接格式 · 一级标题",
        "h2" => "直接格式 · 二级标题",
        "h3" => "直接格式 · 三级标题",
        "h4" => "直接格式 · 四级标题",
        "quote" => "直接格式 · 引文",
        "caption" => "直接格式 · 题注",
        _ => "直接格式 · 段落",
    }
    .to_string()
}

fn alloc_unique_card_id(used: &mut HashSet<String>, base: String) -> String {
    if used.insert(base.clone()) {
        return base;
    }
    let mut seq = 2usize;
    loop {
        let candidate = format!("{base}#{seq}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        seq += 1;
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn assemble_exemplar_style_pool(
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    paragraphs: &[&ParsedParagraph],
    inference: &RoleInferenceOutput,
    table_info: Option<&InferredTableInfo>,
    hf_info: &DetectedHeaderFooterInfo,
    base_profile: &StyleProfile,
) -> ExemplarStylePool {
    let mut cards: Vec<ExemplarSourceStyleCard> = Vec::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut card_confidence: HashMap<String, f64> = HashMap::new();

    let mut paras_by_cluster: HashMap<&str, Vec<&ParsedParagraph>> = HashMap::new();
    let mut active_para_count = 0usize;
    for p in paragraphs {
        if !p.text.trim().is_empty() && !p.is_toc_entry {
            active_para_count += 1;
        }
        if let Some(cid) = inference.para_to_cluster.get(&p.para_index) {
            paras_by_cluster.entry(cid.as_str()).or_default().push(p);
        }
    }

    for cluster in &inference.clusters {
        let c_paras = paras_by_cluster
            .get(cluster.cluster_id.as_str())
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        if !c_paras.is_empty() && c_paras.iter().all(|p| p.is_list_item) {
            continue;
        }

        // Preserve first-appearance order while splitting clusters that mix distinct pStyleIds.
        let mut style_group_order: Vec<Option<String>> = Vec::new();
        let mut grouped_paras: HashMap<Option<String>, Vec<&ParsedParagraph>> = HashMap::new();
        for p in c_paras {
            let key = p.p_style_id.clone();
            if !grouped_paras.contains_key(&key) {
                style_group_order.push(key.clone());
            }
            grouped_paras.entry(key).or_default().push(*p);
        }

        if style_group_order.is_empty() {
            let excerpt = cluster
                .sample_texts
                .first()
                .map(|s| make_sample_excerpt(s))
                .unwrap_or_default();
            let auto_roles = if cluster.suggested_role == "ignore" {
                Vec::new()
            } else {
                vec![cluster.suggested_role.clone()]
            };
            let card_id = alloc_unique_card_id(&mut used_ids, cluster.cluster_id.clone());
            card_confidence.insert(card_id.clone(), cluster.confidence);
            cards.push(ExemplarSourceStyleCard {
                source_style_id: card_id,
                display_name: if auto_roles.is_empty() {
                    "未命名样式段".to_string()
                } else {
                    role_direct_display_name(&cluster.suggested_role)
                },
                source_kind: "directCluster".to_string(),
                preview_spec: cluster.spec.clone(),
                sample_excerpt: excerpt,
                occurrence_count: cluster.paragraph_count,
                auto_assigned_roles: auto_roles,
                word_style_id: None,
                detected_numbering_pattern: cluster.detected_numbering_pattern.clone(),
                header_bg: None,
            });
            continue;
        }

        let multi_style_split = style_group_order.len() >= 2;
        for sid_opt in style_group_order {
            let Some(group) = grouped_paras.remove(&sid_opt) else {
                continue;
            };
            let style_name_opt: Option<String> = group
                .iter()
                .find_map(|p| p.p_style_name.clone())
                .or_else(|| {
                    sid_opt
                        .as_deref()
                        .and_then(|sid| styles.para_styles.get(sid))
                        .map(|s| s.name.clone())
                        .filter(|n| !n.trim().is_empty())
                });

            let is_direct = match sid_opt.as_deref() {
                None => true,
                Some(sid) => {
                    is_default_body_style(
                        sid,
                        style_name_opt.as_deref(),
                        styles.default_para_style_id.as_deref(),
                    ) && cluster.suggested_role != "body"
                }
            };

            let spec: TextStyleSpec = if multi_style_split {
                group
                    .first()
                    .map(|p| p.effective_spec.clone())
                    .unwrap_or_else(|| cluster.spec.clone())
            } else {
                cluster.spec.clone()
            };

            let excerpt = group
                .iter()
                .map(|p| make_sample_excerpt(&p.text))
                .find(|s| !s.is_empty())
                .unwrap_or_default();
            let auto_roles = if cluster.suggested_role == "ignore" {
                Vec::new()
            } else {
                vec![cluster.suggested_role.clone()]
            };

            let (source_kind, word_style_id, base_id, display_name) = if is_direct {
                let label = if cluster.suggested_role != "ignore" {
                    role_direct_display_name(&cluster.suggested_role)
                } else if spec.bold {
                    "未命名加粗段".to_string()
                } else if spec.align == "center" {
                    "未命名居中段".to_string()
                } else {
                    "未命名直接格式".to_string()
                };
                (
                    "directCluster".to_string(),
                    None,
                    cluster.cluster_id.clone(),
                    label,
                )
            } else {
                let sid = sid_opt.unwrap_or_default();
                let name = style_name_opt
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| sid.clone());
                (
                    "paragraph".to_string(),
                    Some(sid.clone()),
                    format!("para:{sid}"),
                    name,
                )
            };

            let card_id = alloc_unique_card_id(&mut used_ids, base_id);
            card_confidence.insert(card_id.clone(), cluster.confidence);
            cards.push(ExemplarSourceStyleCard {
                source_style_id: card_id,
                display_name,
                source_kind,
                preview_spec: spec,
                sample_excerpt: excerpt,
                occurrence_count: group.len(),
                auto_assigned_roles: auto_roles,
                word_style_id,
                detected_numbering_pattern: cluster.detected_numbering_pattern.clone(),
                header_bg: None,
            });
        }
    }

    // Empty .dotx shells (0 active body paragraphs) can surface explicit stylesheet styles without
    // fabricating hits for unused Word built-in styles on populated .docx exemplars.
    if active_para_count == 0 && cards.is_empty() {
        let rm = build_role_map_from_styles(styles);
        let mapped: [(&str, Option<&str>, &TextStyleSpec, bool); 9] = [
            (
                "title",
                rm.title.as_deref(),
                &base_profile.typography.title,
                true,
            ),
            (
                "subtitle",
                rm.subtitle.as_deref(),
                &base_profile.typography.subtitle,
                false,
            ),
            ("h1", rm.h1.as_deref(), &base_profile.typography.h1, true),
            ("h2", rm.h2.as_deref(), &base_profile.typography.h2, true),
            ("h3", rm.h3.as_deref(), &base_profile.typography.h3, true),
            ("h4", rm.h4.as_deref(), &base_profile.typography.h4, true),
            (
                "body",
                rm.body.as_deref(),
                &base_profile.typography.body,
                false,
            ),
            (
                "quote",
                rm.quote.as_deref(),
                &base_profile.typography.quote,
                false,
            ),
            (
                "caption",
                rm.caption.as_deref(),
                &base_profile.typography.caption,
                false,
            ),
        ];

        let mut by_sid: HashMap<String, usize> = HashMap::new();
        for (role, sid_opt, fallback, prefer_major) in mapped {
            let Some(sid) = sid_opt else {
                continue;
            };
            if let Some(&card_idx) = by_sid.get(sid) {
                cards[card_idx].auto_assigned_roles.push(role.to_string());
                continue;
            }
            let Some(raw) = styles.para_styles.get(sid) else {
                continue;
            };
            let resolved = super::style_resolve::resolve_style_from_start(&styles.para_styles, raw);
            let spec = parsed_props_to_spec(&resolved, theme, fallback, prefer_major);
            let display_name = if raw.name.trim().is_empty() {
                sid.to_string()
            } else {
                raw.name.clone()
            };
            let card_id = alloc_unique_card_id(&mut used_ids, format!("para:{sid}"));
            card_confidence.insert(card_id.clone(), 0.9);
            let idx = cards.len();
            by_sid.insert(sid.to_string(), idx);
            cards.push(ExemplarSourceStyleCard {
                source_style_id: card_id,
                display_name,
                source_kind: "paragraph".to_string(),
                preview_spec: spec,
                sample_excerpt: String::new(),
                occurrence_count: 0,
                auto_assigned_roles: vec![role.to_string()],
                word_style_id: Some(sid.to_string()),
                detected_numbering_pattern: None,
                header_bg: None,
            });
        }
    }

    if let Some(tinfo) = table_info {
        let has_real_tables = tinfo.table_count > 0;
        if has_real_tables || tinfo.header_spec.is_some() {
            let card_id = alloc_unique_card_id(&mut used_ids, "tableHeader".to_string());
            let display_name = match &tinfo.table_style_name {
                Some(name) => format!("表格表头 · {name}"),
                None => "表格表头".to_string(),
            };
            let header_occ = if has_real_tables {
                tinfo.header_occurrence_count.max(tinfo.table_count)
            } else {
                0
            };
            card_confidence.insert(card_id.clone(), 0.9);
            cards.push(ExemplarSourceStyleCard {
                source_style_id: card_id,
                display_name,
                source_kind: "tableHeader".to_string(),
                preview_spec: tinfo
                    .header_spec
                    .clone()
                    .unwrap_or_else(|| base_profile.typography.table_header.clone()),
                sample_excerpt: tinfo
                    .header_sample_excerpt
                    .as_deref()
                    .map(make_sample_excerpt)
                    .unwrap_or_default(),
                occurrence_count: header_occ,
                auto_assigned_roles: vec!["tableHeader".to_string()],
                word_style_id: tinfo.table_style_id.clone(),
                detected_numbering_pattern: None,
                header_bg: tinfo.header_bg.clone(),
            });
        }

        if (has_real_tables && tinfo.body_occurrence_count > 0) || tinfo.cell_spec.is_some() {
            let card_id = alloc_unique_card_id(&mut used_ids, "tableBody".to_string());
            let display_name = match &tinfo.table_style_name {
                Some(name) => format!("表格正文 · {name}"),
                None => "表格正文".to_string(),
            };
            card_confidence.insert(card_id.clone(), 0.9);
            cards.push(ExemplarSourceStyleCard {
                source_style_id: card_id,
                display_name,
                source_kind: "tableBody".to_string(),
                preview_spec: tinfo
                    .cell_spec
                    .clone()
                    .unwrap_or_else(|| base_profile.typography.table_cell.clone()),
                sample_excerpt: tinfo
                    .body_sample_excerpt
                    .as_deref()
                    .map(make_sample_excerpt)
                    .unwrap_or_default(),
                occurrence_count: tinfo.body_occurrence_count,
                auto_assigned_roles: vec!["tableBody".to_string()],
                word_style_id: tinfo.table_style_id.clone(),
                detected_numbering_pattern: None,
                header_bg: None,
            });
        }
    }

    if hf_info.present {
        let card_id = alloc_unique_card_id(&mut used_ids, "headerFooter:default".to_string());
        card_confidence.insert(card_id.clone(), 0.9);
        let mut fallback_spec = base_profile.typography.body.clone();
        fallback_spec.size_pt = base_profile
            .header_footer
            .page_number_size_pt
            .unwrap_or(9.0);
        fallback_spec.bold = false;
        fallback_spec.italic = false;
        fallback_spec.align = base_profile.header_footer.page_number_align.clone();
        cards.push(ExemplarSourceStyleCard {
            source_style_id: card_id,
            display_name: hf_info
                .style_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "页眉页脚".to_string()),
            source_kind: "headerFooter".to_string(),
            preview_spec: hf_info.spec.clone().unwrap_or(fallback_spec),
            sample_excerpt: make_sample_excerpt(&hf_info.sample_excerpt),
            occurrence_count: hf_info.occurrence_count.max(1),
            auto_assigned_roles: vec!["headerFooter".to_string()],
            word_style_id: hf_info.style_id.clone(),
            detected_numbering_pattern: None,
            header_bg: None,
        });
    }

    let mut role_slots: Vec<ExemplarRoleSlotSummary> = Vec::new();
    for &role in SLOT_DISPLAY_ORDER {
        let matched_cards: Vec<(usize, &ExemplarSourceStyleCard)> = cards
            .iter()
            .enumerate()
            .filter(|(_, c)| c.auto_assigned_roles.iter().any(|r| r == role))
            .collect();

        if matched_cards.is_empty() && !is_core_slot(role) {
            continue;
        }

        let assigned_source_style_ids: Vec<String> = matched_cards
            .iter()
            .map(|(_, c)| c.source_style_id.clone())
            .collect();
        let primary_source_style_id = matched_cards
            .iter()
            .max_by(|(i1, c1), (i2, c2)| {
                c1.occurrence_count
                    .cmp(&c2.occurrence_count)
                    .then_with(|| i2.cmp(i1))
            })
            .map(|(_, c)| c.source_style_id.clone());
        let preset_fallback = assigned_source_style_ids.is_empty();
        let needs_confirmation = assigned_source_style_ids.len() >= 2
            || assigned_source_style_ids
                .iter()
                .any(|id| card_confidence.get(id).is_some_and(|&conf| conf < 0.75));

        role_slots.push(ExemplarRoleSlotSummary {
            role: role.to_string(),
            assigned_source_style_ids,
            primary_source_style_id,
            preset_fallback,
            needs_confirmation,
        });
    }

    let matched_role_count = role_slots.iter().filter(|s| !s.preset_fallback).count();
    let unassigned_card_count = cards
        .iter()
        .filter(|c| c.auto_assigned_roles.is_empty())
        .count();
    let pending_confirm_count =
        role_slots.iter().filter(|s| s.needs_confirmation).count() + unassigned_card_count;

    ExemplarStylePool {
        cards,
        role_slots,
        matched_role_count,
        pending_confirm_count,
    }
}
