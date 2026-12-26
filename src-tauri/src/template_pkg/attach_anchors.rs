use super::body_regions::parse_raw_body_children;
use super::fixed_zone_para::{is_meaningful_para, InternalParaRecord};
use super::fixed_zone_walk::collect_story_para_records;
use super::sanitizer::{source_docx_zip_limits, SanitizedDotxShell};
use super::shell_hash::canonicalize_xml_for_shell_hash;
use crate::common::zip_guard::{read_archive_ordered_entries_safely, SafeZipEntry};
use crate::models::{FixedZoneAltBranch, FixedZoneAltPairingStatus};
use std::io::Cursor;
use zip::ZipArchive;

/// Ordered, section-aware identities for every protected host. Free text
/// never participates in matching, even when it repeats a fixed passage.
pub(super) fn protected_hosts<'a>(
    writing: &super::authoring::multi_body::OpenWriting,
    doc: &'a crate::models::DocDocument,
) -> Result<Vec<ProtectedHost<'a>>, String> {
    use crate::models::{DocBlock, MultiBodyOwner};
    let policy = writing.policy();
    let owners: std::collections::HashMap<_, _> = policy
        .owners
        .iter()
        .enumerate()
        .map(|(i, o)| (o.id(), (i, matches!(o, MultiBodyOwner::Fixed { .. }))))
        .collect();
    let mut hosts = Vec::new();
    let mut section = 0;
    for block in &doc.blocks {
        let owner = policy.block_owner_id(block.id())?;
        let &(index, fixed) = owners.get(owner.as_str()).ok_or("未知的写作区域")?;
        let carrier = matches!(block, DocBlock::SectionBreak { .. });
        let anchor = writing.binds_anchor(block.id());
        let field = block.has_field_refs();
        if fixed || carrier || anchor || field {
            hosts.push(ProtectedHost {
                id: block.id(),
                location: (index, section, carrier, anchor, field),
            });
        }
        section += usize::from(carrier);
    }
    Ok(hosts)
}

pub(super) struct ProtectedHost<'a> {
    pub id: &'a str,
    pub location: (usize, usize, bool, bool, bool),
}

#[derive(Debug, Clone)]
pub(super) struct NormalizedAnchor {
    pub(super) exact: String,
    pub(super) skeleton: String,
    pub(super) static_prefix: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct SourceChildAnchors {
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
        out.push(SourceChildAnchors { anchor_id, anchors });
    }
    Ok(out)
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
