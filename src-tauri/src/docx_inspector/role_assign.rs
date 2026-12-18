use super::numbering_parse::NumberingPrefixKind;
use super::outline::{is_heiti_like, is_kaiti_like, ParsedParagraph};
use super::role_cluster::{build_raw_clusters, role_sort_order, RawCluster, RoleInferenceOutput};
use super::InferredRoleCluster;
use crate::models::DotxRoleMap;
use crate::ooxml::color::is_chromatic_color;
use crate::ooxml::spec::round2;
use std::collections::{HashMap, HashSet};

/// Studio content roles are exact, explicit bindings. Shared IDs have no
/// implicit owner, including when an alias overlaps a primary style.
pub(super) fn studio_content_roles(map: &DotxRoleMap) -> HashMap<&str, &'static str> {
    let mut by_style: HashMap<&str, Vec<&'static str>> = HashMap::new();
    for (role, primary) in [
        ("title", &map.title),
        ("subtitle", &map.subtitle),
        ("h1", &map.h1),
        ("h2", &map.h2),
        ("h3", &map.h3),
        ("h4", &map.h4),
        ("body", &map.body),
        ("quote", &map.quote),
        ("caption", &map.caption),
    ] {
        let aliases = map.role_aliases.as_ref().and_then(|m| m.get(role));
        for id in primary.iter().chain(aliases.into_iter().flatten()) {
            if id.trim().is_empty() {
                continue;
            }
            let roles = by_style.entry(id).or_default();
            if !roles.contains(&role) {
                roles.push(role);
            }
        }
    }
    by_style
        .into_iter()
        .filter_map(|(id, roles)| {
            let role = match roles.as_slice() {
                [only] => *only,
                _ => {
                    let owner = map
                        .primary_content_owners
                        .as_ref()?
                        .get(&format!("para:{id}"))?;
                    roles.into_iter().find(|role| *role == owner)?
                }
            };
            Some((id, role))
        })
        .collect()
}

pub(super) fn infer_roles(paragraphs: &[&ParsedParagraph]) -> RoleInferenceOutput {
    let active_paras: Vec<&ParsedParagraph> = paragraphs
        .iter()
        .copied()
        .filter(|p| !p.text.is_empty() && !p.is_toc_entry)
        .collect();

    if active_paras.is_empty() {
        return RoleInferenceOutput {
            clusters: Vec::new(),
            para_to_cluster: HashMap::new(),
            cluster_roles: HashMap::new(),
            used_direct_heading_inference: false,
            has_low_confidence_heading: false,
        };
    }

    let total_doc_chars: usize = active_paras.iter().map(|p| p.text.chars().count()).sum();
    let mut clusters = build_raw_clusters(&active_paras);
    // Stage 3: Assign roles
    let mut used_direct_heading_inference = false;
    let mut assigned_roles: HashSet<String> = HashSet::new();

    // 3a. Explicit style roles first
    for c in &mut clusters {
        if let Some(role) = c.explicit_role {
            c.suggested_role = role.to_string();
            c.confidence = if matches!(role, "title" | "h1" | "h2" | "h3" | "h4") {
                0.97
            } else {
                0.95
            };
            assigned_roles.insert(role.to_string());
        } else if c.is_list {
            c.suggested_role = "ignore".to_string();
            c.confidence = 0.85;
        } else if c.is_quote {
            c.suggested_role = "quote".to_string();
            c.confidence = 0.86;
            assigned_roles.insert("quote".to_string());
        } else if c.is_caption {
            c.suggested_role = "caption".to_string();
            c.confidence = 0.86;
            assigned_roles.insert("caption".to_string());
        }
    }

    // 3b. Identify Body cluster (highest character + paragraph score among unassigned)
    let body_idx = clusters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.suggested_role.is_empty())
        .max_by(|(_, a), (_, b)| {
            let score = |c: &RawCluster| -> f64 {
                let n = c.para_indices.len() as f64;
                let avg_len = c.total_chars as f64 / n.max(1.0);
                let mut s = c.total_chars as f64 + n * 12.0;
                if c.spec.align == "center" {
                    s *= 0.15;
                }
                if c.spec.size_pt >= 20.0 {
                    s *= 0.25;
                }
                if c.prefix_ratio >= 0.6 && avg_len < 30.0 {
                    s *= 0.15;
                }
                if avg_len >= 25.0 {
                    s *= 1.5;
                }
                if c.spec.first_line_indent_chars >= 1.5 {
                    s *= 1.15;
                }
                if c.spec.align == "justify" {
                    s *= 1.1;
                }
                s
            };
            score(a)
                .partial_cmp(&score(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, _)| i);

    let (body_size_pt, body_font_zh, body_bold, body_color) = if let Some(bi) = body_idx {
        let share = if total_doc_chars > 0 {
            clusters[bi].total_chars as f64 / total_doc_chars as f64
        } else {
            0.5
        };
        clusters[bi].suggested_role = "body".to_string();
        clusters[bi].confidence = round2((0.65 + 0.30 * share).clamp(0.65, 0.97));
        assigned_roles.insert("body".to_string());
        (
            clusters[bi].spec.size_pt,
            clusters[bi].spec.font_zh.clone(),
            clusters[bi].spec.bold,
            clusters[bi].spec.color.clone(),
        )
    } else {
        (12.0, "宋体".to_string(), false, "#000000".to_string())
    };

    // 3c. Identify Title & Subtitle (if not explicitly assigned)
    let mut title_para_pos: Option<usize> = None;
    let mut title_size_pt: Option<f64> = None;
    let mut title_align: Option<String> = None;

    if let Some(existing_title) = clusters.iter().find(|c| c.suggested_role == "title") {
        title_para_pos = Some(existing_title.min_para_index);
        title_size_pt = Some(existing_title.spec.size_pt);
        title_align = Some(existing_title.spec.align.clone());
    } else {
        let title_cand = clusters
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                if !c.suggested_role.is_empty() {
                    return false;
                }
                let n = c.para_indices.len();
                let avg_len = c.total_chars as f64 / n.max(1) as f64;
                if c.min_para_index > 2 || n > 2 || avg_len > 60.0 || c.prefix_ratio >= 0.5 {
                    return false;
                }
                let size_prominent = c.spec.size_pt >= body_size_pt + 2.0;
                let center_prominent = c.spec.align == "center"
                    && (c.spec.size_pt >= body_size_pt + 1.0
                        || (c.spec.bold && !body_bold)
                        || c.spec.font_zh != body_font_zh);
                size_prominent || center_prominent
            })
            .max_by(|(_, a), (_, b)| {
                let score = |c: &RawCluster| -> f64 {
                    let mut s = (c.spec.size_pt - body_size_pt) * 10.0;
                    if c.spec.align == "center" {
                        s += 25.0;
                    }
                    if c.min_para_index == 0 {
                        s += 20.0;
                    }
                    if c.spec.bold {
                        s += 5.0;
                    }
                    s
                };
                score(a)
                    .partial_cmp(&score(b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(i, _)| i);

        if let Some(ti) = title_cand {
            let c = &mut clusters[ti];
            c.suggested_role = "title".to_string();
            c.confidence = if c.spec.align == "center" && c.spec.size_pt >= body_size_pt + 4.0 {
                0.92
            } else if c.spec.size_pt >= body_size_pt + 2.0 {
                0.84
            } else {
                0.76
            };
            assigned_roles.insert("title".to_string());
            title_para_pos = Some(c.min_para_index);
            title_size_pt = Some(c.spec.size_pt);
            title_align = Some(c.spec.align.clone());
        }
    }

    if !assigned_roles.contains("subtitle") {
        if let (Some(t_pos), Some(t_sz)) = (title_para_pos, title_size_pt) {
            let sub_cand = clusters
                .iter()
                .enumerate()
                .filter(|(_, c)| {
                    if !c.suggested_role.is_empty() {
                        return false;
                    }
                    let n = c.para_indices.len();
                    let avg_len = c.total_chars as f64 / n.max(1) as f64;
                    if n > 2 || avg_len > 70.0 || c.prefix_ratio >= 0.5 {
                        return false;
                    }
                    let right_after = c.min_para_index > t_pos && c.min_para_index <= t_pos + 2;
                    let smaller_than_title = c.spec.size_pt < t_sz;
                    let styled_like_sub = c.spec.align == "center"
                        || title_align.as_deref() == Some(c.spec.align.as_str())
                        || c.spec.italic
                        || c.spec.border_bottom == Some(true)
                        || c.spec.color != body_color
                        || c.spec.font_zh != body_font_zh;
                    right_after && smaller_than_title && styled_like_sub
                })
                .min_by_key(|(_, c)| c.min_para_index)
                .map(|(i, _)| i);

            if let Some(si) = sub_cand {
                clusters[si].suggested_role = "subtitle".to_string();
                clusters[si].confidence = 0.78;
                assigned_roles.insert("subtitle".to_string());
            }
        }
    }

    // 3d. Identify H1 ~ H4 candidates among remaining unassigned clusters
    let mut heading_candidates: Vec<usize> = Vec::new();
    for (idx, c) in clusters.iter().enumerate() {
        if !c.suggested_role.is_empty() {
            continue;
        }
        let n = c.para_indices.len() as f64;
        let avg_len = c.total_chars as f64 / n.max(1.0);
        let punct_ratio = c.sentence_punct_count as f64 / n.max(1.0);
        let caption_ratio = c.caption_text_count as f64 / n.max(1.0);
        if caption_ratio >= 0.6 {
            continue;
        }
        if avg_len > 55.0 || c.max_chars > 95 {
            continue;
        }
        let has_prefix = c.prefix_ratio >= 0.5 && c.dominant_prefix.is_some();
        if punct_ratio >= 0.6 && !has_prefix {
            continue;
        }

        let size_diff = c.spec.size_pt >= body_size_pt + 0.9;
        let bold_diff = c.spec.bold && !body_bold;
        let font_diff = !c.spec.font_zh.is_empty() && c.spec.font_zh != body_font_zh;
        let structural_diff =
            c.spec.keep_with_next == Some(true) || c.spec.border_bottom == Some(true);
        let color_diff = c.spec.color != body_color && is_chromatic_color(&c.spec.color);

        if has_prefix || size_diff || bold_diff || font_diff || structural_diff || color_diff {
            heading_candidates.push(idx);
        }
    }

    // Sort heading candidates from highest level (H1) to lowest (H4)
    let has_zh_top = heading_candidates.iter().any(|&i| {
        matches!(
            clusters[i].dominant_prefix,
            Some(NumberingPrefixKind::ZhDunhao) | Some(NumberingPrefixKind::ZhParenFull)
        )
    });
    let has_chapter = heading_candidates.iter().any(|&i| {
        matches!(
            clusters[i].dominant_prefix,
            Some(NumberingPrefixKind::ChapterZh(_)) | Some(NumberingPrefixKind::ChapterArabic(_))
        )
    });

    let visual_prominence = |c: &RawCluster| -> f64 {
        let mut s = c.spec.size_pt * 10.0;
        if c.spec.bold {
            s += 15.0;
        }
        if c.spec.border_bottom == Some(true) {
            s += 8.0;
        }
        if c.spec.align == "center" {
            s += 5.0;
        }
        if c.spec.space_before_pt >= 10.0 {
            s += 4.0;
        }
        if is_heiti_like(&c.spec.font_zh) {
            s += 6.0;
        } else if is_kaiti_like(&c.spec.font_zh) {
            s += 3.0;
        }
        s
    };

    heading_candidates.sort_by(|&ia, &ib| {
        let a = &clusters[ia];
        let b = &clusters[ib];

        // If both have explicit numbering prefixes:
        if let (Some(ref pa), Some(ref pb)) = (&a.dominant_prefix, &b.dominant_prefix) {
            let ra = pa.natural_rank(has_zh_top, has_chapter);
            let rb = pb.natural_rank(has_zh_top, has_chapter);
            let multi_pair = matches!(
                pa,
                NumberingPrefixKind::MultiLevel2
                    | NumberingPrefixKind::MultiLevel3
                    | NumberingPrefixKind::MultiLevel4
            ) && matches!(
                pb,
                NumberingPrefixKind::MultiLevel2
                    | NumberingPrefixKind::MultiLevel3
                    | NumberingPrefixKind::MultiLevel4
            );
            // If sizes are close (< 1.5pt) or both are dotted multi-level numbers, numbering rank decides!
            if (multi_pair || (a.spec.size_pt - b.spec.size_pt).abs() < 1.5)
                && (ra - rb).abs() > 0.01
            {
                return ra.partial_cmp(&rb).unwrap_or(std::cmp::Ordering::Equal);
            }
        }

        // Visual prominence descending
        let va = visual_prominence(a);
        let vb = visual_prominence(b);
        if (va - vb).abs() > 0.5 {
            return vb.partial_cmp(&va).unwrap_or(std::cmp::Ordering::Equal);
        }

        // Document order tie-breaker
        a.min_para_index.cmp(&b.min_para_index)
    });

    let available_heading_slots: Vec<&'static str> = ["h1", "h2", "h3", "h4"]
        .into_iter()
        .filter(|r| !assigned_roles.contains(*r))
        .collect();

    let mut has_low_confidence_heading = false;
    for (slot_idx, cand_idx) in heading_candidates.into_iter().enumerate() {
        if let Some(&role) = available_heading_slots.get(slot_idx) {
            let c = &mut clusters[cand_idx];
            c.suggested_role = role.to_string();
            let mut conf: f64 = 0.55;
            if c.prefix_ratio >= 0.5 && c.dominant_prefix.is_some() {
                conf += 0.25;
            }
            if c.spec.size_pt >= body_size_pt + 1.5 {
                conf += 0.12;
            }
            if (c.spec.bold && !body_bold) || c.spec.font_zh != body_font_zh {
                conf += 0.08;
            }
            if c.spec.keep_with_next == Some(true) || c.spec.border_bottom == Some(true) {
                conf += 0.05;
            }
            c.confidence = round2(conf.clamp(0.50, 0.94));
            if c.confidence < 0.70 {
                has_low_confidence_heading = true;
            }
            assigned_roles.insert(role.to_string());
            used_direct_heading_inference = true;
        }
    }

    // 3e. Remaining unassigned clusters -> caption (if caption-like) or ignore
    for c in &mut clusters {
        if c.suggested_role.is_empty() {
            let n = c.para_indices.len().max(1) as f64;
            if c.caption_text_count as f64 / n >= 0.5 && !assigned_roles.contains("caption") {
                c.suggested_role = "caption".to_string();
                c.confidence = 0.80;
                assigned_roles.insert("caption".to_string());
            } else {
                c.suggested_role = "ignore".to_string();
                c.confidence = 0.45;
            }
        }
    }

    // 3f. Populate detected_numbering_pattern on heading clusters (and any numbered clusters)
    for c in &mut clusters {
        if let Some(ref pk) = c.dominant_prefix {
            let level = match c.suggested_role.as_str() {
                "h1" => 1,
                "h2" => 2,
                "h3" => 3,
                "h4" => 4,
                _ => 1,
            };
            c.detected_numbering_pattern = pk.to_pattern(level);
        } else if !c.prefix_counts.is_empty()
            && matches!(c.suggested_role.as_str(), "h1" | "h2" | "h3" | "h4")
        {
            // Even if some H1s are unnumbered (like "摘要"/"参考文献"), if >= 1/3 share a pattern, capture it
            if let Some((pk, &cnt)) = c.prefix_counts.iter().max_by_key(|(_, v)| *v) {
                if cnt * 3 >= c.para_indices.len() {
                    let level = match c.suggested_role.as_str() {
                        "h1" => 1,
                        "h2" => 2,
                        "h3" => 3,
                        "h4" => 4,
                        _ => 1,
                    };
                    c.detected_numbering_pattern = pk.to_pattern(level);
                }
            }
        }
    }

    // Deterministic ordering & stable cluster IDs
    clusters.sort_by(|a, b| {
        role_sort_order(&a.suggested_role)
            .cmp(&role_sort_order(&b.suggested_role))
            .then_with(|| a.min_para_index.cmp(&b.min_para_index))
            .then_with(|| b.para_indices.len().cmp(&a.para_indices.len()))
    });

    let mut para_to_cluster: HashMap<usize, String> = HashMap::new();
    let mut cluster_roles: HashMap<String, String> = HashMap::new();
    let mut out_clusters: Vec<InferredRoleCluster> = Vec::with_capacity(clusters.len());

    for (idx, c) in clusters.iter_mut().enumerate() {
        let cid = format!("cluster-{}", idx + 1);
        c.cluster_id = cid.clone();
        for &pidx in &c.para_indices {
            para_to_cluster.insert(pidx, cid.clone());
        }
        cluster_roles.insert(cid.clone(), c.suggested_role.clone());
        out_clusters.push(InferredRoleCluster {
            cluster_id: cid,
            suggested_role: c.suggested_role.clone(),
            confidence: c.confidence,
            paragraph_count: c.para_indices.len(),
            sample_texts: c.sample_texts.clone(),
            spec: c.spec.clone(),
            detected_numbering_pattern: c.detected_numbering_pattern.clone(),
        });
    }

    RoleInferenceOutput {
        clusters: out_clusters,
        para_to_cluster,
        cluster_roles,
        used_direct_heading_inference,
        has_low_confidence_heading,
    }
}
