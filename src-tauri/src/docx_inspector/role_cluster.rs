use super::numbering_parse::NumberingPrefixKind;
use super::outline::{
    dominant_bool, dominant_f64_half, dominant_string, ends_with_sentence_punct, ParsedParagraph,
};
use super::InferredRoleCluster;
use crate::models::TextStyleSpec;
use std::collections::{HashMap, HashSet};
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct VisualSig {
    font_zh: String,
    size_half_pt: i64,
    bold: bool,
    italic: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum ClusterKey {
    Explicit {
        role: &'static str,
        vis: VisualSig,
    },
    List {
        ordered: bool,
        vis: VisualSig,
    },
    Quote {
        vis: VisualSig,
    },
    Caption {
        vis: VisualSig,
    },
    Visual {
        vis: VisualSig,
        align_bucket: &'static str,
        color: String,
        num_split: Option<NumberingPrefixKind>,
    },
}

pub(super) struct RawCluster {
    pub(super) para_indices: Vec<usize>,
    pub(super) explicit_role: Option<&'static str>,
    pub(super) is_list: bool,
    pub(super) is_quote: bool,
    pub(super) is_caption: bool,
    pub(super) total_chars: usize,
    pub(super) max_chars: usize,
    pub(super) min_para_index: usize,
    pub(super) sentence_punct_count: usize,
    pub(super) caption_text_count: usize,
    pub(super) prefix_counts: HashMap<NumberingPrefixKind, usize>,
    pub(super) dominant_prefix: Option<NumberingPrefixKind>,
    pub(super) prefix_ratio: f64,
    pub(super) spec: TextStyleSpec,
    pub(super) sample_texts: Vec<String>,
    pub(super) suggested_role: String,
    pub(super) confidence: f64,
    pub(super) detected_numbering_pattern: Option<String>,
    pub(super) cluster_id: String,
}

#[derive(Default)]
pub(super) struct RoleInferenceOutput {
    pub(super) clusters: Vec<InferredRoleCluster>,
    pub(super) para_to_cluster: HashMap<usize, String>,
    pub(super) cluster_roles: HashMap<String, String>,
    pub(super) used_direct_heading_inference: bool,
    pub(super) has_low_confidence_heading: bool,
}

fn visual_sig_of(spec: &TextStyleSpec) -> VisualSig {
    VisualSig {
        font_zh: spec.font_zh.trim().to_string(),
        size_half_pt: (spec.size_pt * 2.0).round() as i64,
        bold: spec.bold,
        italic: spec.italic,
    }
}

fn align_bucket(align: &str) -> &'static str {
    match align {
        "center" => "center",
        "right" => "right",
        _ => "left",
    }
}

fn build_cluster_spec(paras: &[&ParsedParagraph]) -> TextStyleSpec {
    let first = paras[0].effective_spec.clone();
    let mut zhs = Vec::new();
    let mut ens = Vec::new();
    let mut szs = Vec::new();
    let mut bolds = Vec::new();
    let mut italics = Vec::new();
    let mut colors = Vec::new();
    let mut aligns = Vec::new();
    let mut lrules = Vec::new();
    let mut lvals = Vec::new();
    let mut sbs = Vec::new();
    let mut sas = Vec::new();
    let mut inds = Vec::new();
    let mut kwn_true = 0usize;
    let mut bdr_true = 0usize;
    let mut bgs = Vec::new();

    for p in paras {
        let w = p.text.chars().count().max(1);
        let s = &p.effective_spec;
        zhs.push((s.font_zh.clone(), w));
        ens.push((s.font_en.clone(), w));
        szs.push((s.size_pt, w));
        bolds.push((s.bold, w));
        italics.push((s.italic, w));
        colors.push((s.color.clone(), w));
        aligns.push((s.align.clone(), 1));
        lrules.push((s.line_spacing_rule.clone(), 1));
        lvals.push((s.line_spacing_value, 1));
        sbs.push((s.space_before_pt, 1));
        sas.push((s.space_after_pt, 1));
        inds.push((s.first_line_indent_chars, 1));
        if s.keep_with_next == Some(true) {
            kwn_true += 1;
        }
        if s.border_bottom == Some(true) {
            bdr_true += 1;
        }
        if let Some(ref bg) = s.background_color {
            bgs.push((bg.clone(), 1));
        }
    }

    TextStyleSpec {
        font_zh: dominant_string(&zhs).unwrap_or(first.font_zh),
        font_en: dominant_string(&ens).unwrap_or(first.font_en),
        size_pt: dominant_f64_half(&szs).unwrap_or(first.size_pt),
        bold: dominant_bool(&bolds).unwrap_or(first.bold),
        italic: dominant_bool(&italics).unwrap_or(first.italic),
        color: dominant_string(&colors).unwrap_or(first.color),
        align: dominant_string(&aligns).unwrap_or(first.align),
        line_spacing_rule: dominant_string(&lrules).unwrap_or(first.line_spacing_rule),
        line_spacing_value: dominant_f64_half(&lvals).unwrap_or(first.line_spacing_value),
        space_before_pt: dominant_f64_half(&sbs).unwrap_or(first.space_before_pt),
        space_after_pt: dominant_f64_half(&sas).unwrap_or(first.space_after_pt),
        first_line_indent_chars: dominant_f64_half(&inds).unwrap_or(first.first_line_indent_chars),
        keep_with_next: if kwn_true * 2 >= paras.len() && kwn_true > 0 {
            Some(true)
        } else {
            None
        },
        border_bottom: if bdr_true * 2 >= paras.len() && bdr_true > 0 {
            Some(true)
        } else {
            None
        },
        background_color: dominant_string(&bgs),
    }
}

pub(super) fn role_sort_order(role: &str) -> usize {
    match role {
        "title" => 0,
        "subtitle" => 1,
        "h1" => 2,
        "h2" => 3,
        "h3" => 4,
        "h4" => 5,
        "body" => 6,
        "quote" => 7,
        "caption" => 8,
        _ => 9,
    }
}

pub(super) fn build_raw_clusters(active_paras: &[&ParsedParagraph]) -> Vec<RawCluster> {
    // Stage 1: Estimate dominant body visual signature so short numbered headings
    // that share the body font (like GB/T 9704 H4) separate cleanly from body.
    let mut vis_scores: HashMap<VisualSig, (usize, usize, usize)> = HashMap::new(); // (chars, count, non_centered_chars)
    for p in active_paras {
        if p.explicit_role.is_some() || p.is_list_item || p.is_quote_styled || p.is_caption_text {
            continue;
        }
        let sig = visual_sig_of(&p.effective_spec);
        let len = p.text.chars().count();
        let entry = vis_scores.entry(sig).or_insert((0, 0, 0));
        entry.0 += len;
        entry.1 += 1;
        if p.effective_spec.align != "center" {
            entry.2 += len;
        }
    }
    let approx_body_vis: Option<VisualSig> = vis_scores
        .into_iter()
        .max_by(|(s1, (c1, n1, nc1)), (s2, (c2, n2, nc2))| {
            let score1 = *nc1 as f64 + *c1 as f64 * 0.5 + (*n1 as f64) * 8.0
                - if s1.size_half_pt >= 40 { 200.0 } else { 0.0 };
            let score2 = *nc2 as f64 + *c2 as f64 * 0.5 + (*n2 as f64) * 8.0
                - if s2.size_half_pt >= 40 { 200.0 } else { 0.0 };
            score1
                .partial_cmp(&score2)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(sig, _)| sig);

    // Pre-scan: detect if any non-explicit visual group contains multiple distinct numbering kinds
    // (e.g., H1 and H2 both styled as 14pt bold Heiti, distinguished only by "一、" vs "（一）").
    let mut vis_group_prefixes: HashMap<
        (VisualSig, &'static str, String),
        HashSet<NumberingPrefixKind>,
    > = HashMap::new();
    for p in active_paras {
        if p.explicit_role.is_some() || p.is_list_item || p.is_quote_styled || p.is_caption_text {
            continue;
        }
        let len = p.text.chars().count();
        if len <= 50 && !ends_with_sentence_punct(&p.text) {
            if let Some(ref pk) = p.prefix_kind {
                let key = (
                    visual_sig_of(&p.effective_spec),
                    align_bucket(&p.effective_spec.align),
                    p.effective_spec.color.clone(),
                );
                vis_group_prefixes
                    .entry(key)
                    .or_default()
                    .insert(pk.clone());
            }
        }
    }

    // Stage 2: Group paragraphs into feature clusters
    let mut key_order: Vec<ClusterKey> = Vec::new();
    let mut grouped: HashMap<ClusterKey, Vec<&ParsedParagraph>> = HashMap::new();

    for p in active_paras {
        let vis = visual_sig_of(&p.effective_spec);
        let key = if let Some(role) = p.explicit_role {
            ClusterKey::Explicit { role, vis }
        } else if p.is_list_item {
            ClusterKey::List {
                ordered: p.list_ordered,
                vis,
            }
        } else if p.is_quote_styled {
            ClusterKey::Quote { vis }
        } else if p.is_caption_text {
            ClusterKey::Caption { vis }
        } else {
            let ab = align_bucket(&p.effective_spec.align);
            let col = p.effective_spec.color.clone();
            let len = p.text.chars().count();
            let is_body_vis = approx_body_vis.as_ref() == Some(&vis);
            let multi_prefix_in_group = vis_group_prefixes
                .get(&(vis.clone(), ab, col.clone()))
                .map(|set| set.len() >= 2)
                .unwrap_or(false);

            let num_split = if (is_body_vis || multi_prefix_in_group)
                && len <= 45
                && !ends_with_sentence_punct(&p.text)
            {
                p.prefix_kind.clone()
            } else {
                None
            };

            ClusterKey::Visual {
                vis,
                align_bucket: ab,
                color: col,
                num_split,
            }
        };

        if !grouped.contains_key(&key) {
            key_order.push(key.clone());
        }
        grouped.entry(key).or_default().push(p);
    }

    // Build RawClusters
    let mut clusters: Vec<RawCluster> = Vec::with_capacity(key_order.len());

    for key in key_order {
        let Some(paras) = grouped.remove(&key) else {
            continue;
        };
        let para_indices: Vec<usize> = paras.iter().map(|p| p.para_index).collect();
        let total_chars: usize = paras.iter().map(|p| p.text.chars().count()).sum();
        let max_chars = paras
            .iter()
            .map(|p| p.text.chars().count())
            .max()
            .unwrap_or(0);
        let min_para_index = paras
            .iter()
            .map(|p| p.para_index)
            .min()
            .unwrap_or(usize::MAX);
        let sentence_punct_count = paras
            .iter()
            .filter(|p| ends_with_sentence_punct(&p.text))
            .count();
        let caption_text_count = paras.iter().filter(|p| p.is_caption_text).count();

        let mut prefix_counts: HashMap<NumberingPrefixKind, usize> = HashMap::new();
        let mut prefix_total = 0usize;
        for p in &paras {
            if let Some(ref pk) = p.prefix_kind {
                *prefix_counts.entry(pk.clone()).or_insert(0) += 1;
                prefix_total += 1;
            }
        }
        let dominant_prefix = prefix_counts
            .iter()
            .max_by(|(_, c1), (_, c2)| c1.cmp(c2))
            .filter(|(_, &c)| c * 2 >= paras.len())
            .map(|(k, _)| k.clone());
        let prefix_ratio = prefix_total as f64 / paras.len() as f64;

        let spec = build_cluster_spec(&paras);
        let sample_texts: Vec<String> = paras
            .iter()
            .take(3)
            .map(|p| {
                let chars: Vec<char> = p.text.chars().collect();
                if chars.len() > 60 {
                    format!("{}…", chars[..60].iter().collect::<String>())
                } else {
                    p.text.clone()
                }
            })
            .collect();

        let (explicit_role, is_list, is_quote, is_caption) = match key {
            ClusterKey::Explicit { role, .. } => {
                (Some(role), false, role == "quote", role == "caption")
            }
            ClusterKey::List { .. } => (None, true, false, false),
            ClusterKey::Quote { .. } => (None, false, true, false),
            ClusterKey::Caption { .. } => (None, false, false, true),
            ClusterKey::Visual { .. } => (None, false, false, false),
        };

        clusters.push(RawCluster {
            para_indices,
            explicit_role,
            is_list,
            is_quote,
            is_caption,
            total_chars,
            max_chars,
            min_para_index,
            sentence_punct_count,
            caption_text_count,
            prefix_counts,
            dominant_prefix,
            prefix_ratio,
            spec,
            sample_texts,
            suggested_role: String::new(),
            confidence: 0.0,
            detected_numbering_pattern: None,
            cluster_id: String::new(),
        });
    }
    clusters
}
