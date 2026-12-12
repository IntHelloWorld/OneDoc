use super::body_regions::parse_raw_body_children;
use super::fixed_zone_para::{is_meaningful_para, InternalParaRecord};
use super::fixed_zone_walk::collect_story_para_records;
use super::sanitizer::{source_docx_zip_limits, SanitizedDotxShell};
use super::shell_hash::canonicalize_xml_for_shell_hash;
use crate::common::zip_guard::{read_archive_ordered_entries_safely, SafeZipEntry};
use crate::models::{
    DocxBodyStructureReport, FixedZoneAltBranch, FixedZoneAltPairingStatus, StudioZoneSelection,
    TemplateSlotKind,
};
use std::io::Cursor;
use zip::ZipArchive;

#[derive(Debug, Clone)]
pub(super) struct NormalizedAnchor {
    pub(super) exact: String,
    pub(super) skeleton: String,
    pub(super) static_prefix: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct SourceChildAnchors {
    pub(super) child_idx: usize,
    pub(super) anchor_id: Option<String>,
    pub(super) anchors: Vec<NormalizedAnchor>,
}

fn normalize_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn replace_field_placeholders_with_marker(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let open_ascii = chars.get(i) == Some(&'{') && chars.get(i + 1) == Some(&'{');
        let open_full = chars.get(i) == Some(&'｛') && chars.get(i + 1) == Some(&'｛');
        if open_ascii || open_full {
            let close_ch = if open_ascii { '}' } else { '｝' };
            if let Some(rel_end) = (i + 2..chars.len().saturating_sub(1))
                .find(|&j| chars[j] == close_ch && chars[j + 1] == close_ch)
            {
                out.push_str("_FIELD_");
                i = rel_end + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn collapse_blank_runs(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '_' || chars[i] == '＿' {
            let mut j = i;
            while j < chars.len() && (chars[j] == '_' || chars[j] == '＿') {
                j += 1;
            }
            if j - i >= 2 {
                out.push_str("_FIELD_");
                i = j;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub(super) fn build_normalized_anchor(text: &str) -> Option<NormalizedAnchor> {
    let exact = normalize_ws(text);
    if exact.is_empty() {
        return None;
    }
    let with_marker = replace_field_placeholders_with_marker(&exact);
    let skeleton = normalize_ws(&collapse_blank_runs(&with_marker)).to_ascii_lowercase();
    let static_prefix = skeleton
        .split("_field_")
        .next()
        .map(str::trim)
        .filter(|p| p.chars().count() >= 2)
        .map(|p| p.to_string());
    Some(NormalizedAnchor {
        exact: exact.to_ascii_lowercase(),
        skeleton,
        static_prefix,
    })
}

pub(super) fn anchors_match(saved: &NormalizedAnchor, cand: &NormalizedAnchor) -> bool {
    if saved.exact == cand.exact || (!saved.skeleton.is_empty() && saved.skeleton == cand.skeleton)
    {
        return true;
    }
    match (
        saved.static_prefix.as_deref(),
        cand.static_prefix.as_deref(),
    ) {
        (Some(sp), Some(cp)) => sp == cp,
        _ => false,
    }
}

pub(super) fn is_redundant_paired_fallback(rec: &InternalParaRecord) -> bool {
    rec.alt_path
        .last()
        .is_some_and(|(_, branch, _)| *branch == FixedZoneAltBranch::Fallback)
        && rec.alt_pairing_status == Some(FixedZoneAltPairingStatus::Paired)
}

pub(super) fn collect_shell_story_anchors(
    part: &str,
    zone: &str,
    xml: &str,
) -> Result<(Vec<NormalizedAnchor>, Vec<InternalParaRecord>), String> {
    if xml.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let recs = collect_story_para_records(part, zone, xml)?;
    let anchors = recs
        .iter()
        .filter(|rec| is_meaningful_para(rec) && !is_redundant_paired_fallback(rec))
        .filter_map(|rec| build_normalized_anchor(&rec.text))
        .collect();
    Ok((anchors, recs))
}

pub(super) fn read_source_body_child_anchors(
    source_bytes: &[u8],
    child_odp_indices: &[Option<usize>],
) -> Result<Vec<SourceChildAnchors>, String> {
    let mut zip = ZipArchive::new(Cursor::new(source_bytes))
        .map_err(|e| format!("无效的 .dotx / .docx 压缩包: {e}"))?;
    let entries = read_archive_ordered_entries_safely(&mut zip, ".docx", source_docx_zip_limits())?;
    let raw_doc = entries
        .into_iter()
        .find(|SafeZipEntry { name, is_dir, .. }| !is_dir && name == "word/document.xml")
        .map(|e| e.bytes)
        .ok_or_else(|| "无效模板：缺少 word/document.xml".to_string())?;
    let doc_xml = std::str::from_utf8(&raw_doc)
        .map_err(|_| "无效模板：word/document.xml 不是合法 UTF-8".to_string())?;
    let (_, _, raw_children, _) = parse_raw_body_children(doc_xml)?;

    let mut out = Vec::with_capacity(raw_children.len());
    for (child_idx, (_local, raw_xml)) in raw_children.into_iter().enumerate() {
        let anchor_id = child_odp_indices
            .get(child_idx)
            .and_then(|o| *o)
            .map(|i| format!("odp{i}"));
        let recs = collect_story_para_records(&format!("body#{child_idx}"), "body", &raw_xml)?;
        let anchors = recs
            .iter()
            .filter(|rec| is_meaningful_para(rec) && !is_redundant_paired_fallback(rec))
            .filter_map(|rec| build_normalized_anchor(&rec.text))
            .collect();
        out.push(SourceChildAnchors {
            child_idx,
            anchor_id,
            anchors,
        });
    }
    Ok(out)
}

fn is_legal_cut(report: &DocxBodyStructureReport, cut_idx: usize) -> bool {
    report
        .cut_boundaries
        .get(cut_idx)
        .is_some_and(|b| b.allowed)
}

fn nearest_legal_cut(
    report: &DocxBodyStructureReport,
    target: usize,
    min_bound: usize,
    max_bound: usize,
    prefer_forward: bool,
) -> Option<usize> {
    let clamped = target.clamp(min_bound, max_bound);
    if is_legal_cut(report, clamped) {
        return Some(clamped);
    }
    if let Some(hint) = report
        .cut_boundaries
        .get(clamped)
        .and_then(|b| b.nearest_legal_cut_index)
        .filter(|&c| c >= min_bound && c <= max_bound && is_legal_cut(report, c))
    {
        return Some(hint);
    }
    for d in 1..=max_bound.saturating_sub(min_bound) {
        let forward = clamped.saturating_add(d);
        let backward = clamped.saturating_sub(d);
        if prefer_forward {
            if forward <= max_bound && is_legal_cut(report, forward) {
                return Some(forward);
            }
            if clamped >= min_bound + d && is_legal_cut(report, backward) {
                return Some(backward);
            }
        } else {
            if clamped >= min_bound + d && is_legal_cut(report, backward) {
                return Some(backward);
            }
            if forward <= max_bound && is_legal_cut(report, forward) {
                return Some(forward);
            }
        }
    }
    None
}

fn match_sequential_prefix(
    saved_prefix: &[NormalizedAnchor],
    source_children: &[SourceChildAnchors],
) -> (usize, Option<usize>) {
    let mut matched = 0usize;
    let mut cursor = 0usize;
    let mut last_child: Option<usize> = None;
    for anchor in saved_prefix {
        if let Some(found) = source_children
            .iter()
            .skip(cursor)
            .find(|c| c.anchors.iter().any(|ca| anchors_match(anchor, ca)))
        {
            matched += 1;
            last_child = Some(found.child_idx);
            cursor = found.child_idx;
        }
    }
    (matched, last_child)
}

fn match_sequential_suffix(
    saved_suffix: &[NormalizedAnchor],
    source_children: &[SourceChildAnchors],
    min_child_idx: usize,
) -> (usize, Option<usize>) {
    let mut matched = 0usize;
    let mut cursor_rev = source_children.len();
    let mut first_child: Option<usize> = None;
    for anchor in saved_suffix.iter().rev() {
        if let Some(found) = source_children[min_child_idx..cursor_rev]
            .iter()
            .rev()
            .find(|c| c.anchors.iter().any(|ca| anchors_match(anchor, ca)))
        {
            matched += 1;
            first_child = Some(found.child_idx);
            cursor_rev = found.child_idx + 1;
        }
    }
    (matched, first_child)
}

pub(super) fn suggest_zone_from_anchors(
    saved_shell: &SanitizedDotxShell,
    report: &DocxBodyStructureReport,
    source_children: &[SourceChildAnchors],
    saved_prefix: &[NormalizedAnchor],
    saved_suffix: &[NormalizedAnchor],
) -> (Option<StudioZoneSelection>, usize) {
    let total = report.total_top_level_children;
    if saved_shell.slot_meta.kind == TemplateSlotKind::StyleOnly
        && !saved_shell.slot_meta.has_prefix
        && !saved_shell.slot_meta.has_suffix
    {
        return (Some(StudioZoneSelection::StyleOnly), 0);
    }
    if total == 0 {
        return (Some(StudioZoneSelection::AutoCompat), 0);
    }

    if let (Some(&lo), Some(&hi)) = (
        report.existing_slot_child_indices.first(),
        report.existing_slot_child_indices.last(),
    ) {
        if lo <= hi && is_legal_cut(report, lo) && is_legal_cut(report, hi + 1) {
            let (p_matched, _) = match_sequential_prefix(saved_prefix, &source_children[..lo]);
            let (s_matched, _) =
                match_sequential_suffix(saved_suffix, &source_children[hi + 1..], 0);
            return (
                Some(StudioZoneSelection::UserTopLevelRange {
                    start_child_idx: lo,
                    end_child_idx_exclusive: hi + 1,
                    excluded_ranges: Vec::new(),
                }),
                p_matched + s_matched,
            );
        }
    }

    let (p_matched, last_prefix_child) = match_sequential_prefix(saved_prefix, source_children);
    let min_suffix_idx = last_prefix_child.map(|c| c + 1).unwrap_or(0);
    let (s_matched, first_suffix_child) =
        match_sequential_suffix(saved_suffix, source_children, min_suffix_idx);

    let fallback_start = report
        .recommended_range
        .map(|r| r.start_child_idx)
        .unwrap_or(0);
    let fallback_end = report
        .recommended_range
        .map(|r| r.end_child_idx_exclusive)
        .unwrap_or(total);

    let desired_start = match last_prefix_child {
        Some(lp) => (lp + 1).min(total.saturating_sub(1)),
        None if !saved_shell.slot_meta.has_prefix => 0,
        None => fallback_start,
    };
    let desired_end = match first_suffix_child {
        Some(fs) if fs > desired_start => fs,
        _ if !saved_shell.slot_meta.has_suffix => total,
        _ => fallback_end.max(desired_start + 1).min(total),
    };

    let Some(start) = nearest_legal_cut(report, desired_start, 0, total.saturating_sub(1), true)
        .or_else(|| report.recommended_range.map(|r| r.start_child_idx))
    else {
        return (Some(StudioZoneSelection::AutoCompat), p_matched + s_matched);
    };
    let Some(end) = nearest_legal_cut(report, desired_end.max(start + 1), start + 1, total, false)
        .or_else(|| {
            report
                .recommended_range
                .map(|r| r.end_child_idx_exclusive)
                .filter(|&e| e > start)
        })
    else {
        return (Some(StudioZoneSelection::AutoCompat), p_matched + s_matched);
    };

    (
        Some(StudioZoneSelection::UserTopLevelRange {
            start_child_idx: start,
            end_child_idx_exclusive: end,
            excluded_ranges: Vec::new(),
        }),
        p_matched + s_matched,
    )
}

pub(super) fn find_source_anchor_id(
    saved_anchor: Option<&NormalizedAnchor>,
    source_children: &[SourceChildAnchors],
) -> Option<String> {
    let anchor = saved_anchor?;
    source_children
        .iter()
        .find(|c| c.anchors.iter().any(|ca| anchors_match(anchor, ca)))
        .and_then(|c| c.anchor_id.clone())
}

pub(super) fn canonical_fixed_zones_equal(a: &SanitizedDotxShell, b: &SanitizedDotxShell) -> bool {
    if a.slot_meta.has_prefix != b.slot_meta.has_prefix
        || a.slot_meta.has_suffix != b.slot_meta.has_suffix
        || canonicalize_xml_for_shell_hash(&a.prefix_xml)
            != canonicalize_xml_for_shell_hash(&b.prefix_xml)
        || canonicalize_xml_for_shell_hash(&a.suffix_xml)
            != canonicalize_xml_for_shell_hash(&b.suffix_xml)
        || a.headers.len() != b.headers.len()
        || a.footers.len() != b.footers.len()
    {
        return false;
    }
    a.headers.iter().all(|(k, v)| {
        b.headers.get(k).is_some_and(|bv| {
            canonicalize_xml_for_shell_hash(v) == canonicalize_xml_for_shell_hash(bv)
        })
    }) && a.footers.iter().all(|(k, v)| {
        b.footers.get(k).is_some_and(|bv| {
            canonicalize_xml_for_shell_hash(v) == canonicalize_xml_for_shell_hash(bv)
        })
    })
}
