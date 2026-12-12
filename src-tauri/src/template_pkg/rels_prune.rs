use super::sanitizer::SanitizedRel;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::resolve_ooxml_target;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

/// Collects all `r:id` values appearing on `<w:headerReference>` / `<w:footerReference>` in raw `word/document.xml`.
pub(super) fn collect_doc_hf_ref_rids(doc_xml: &str) -> (HashSet<String>, HashSet<String>) {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();
    let mut hdr_rids = HashSet::new();
    let mut ftr_rids = HashSet::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"headerReference" {
                    if let Some(rid) = attr_val(e, "r:id").filter(|s| !s.is_empty()) {
                        hdr_rids.insert(rid);
                    }
                } else if local == b"footerReference" {
                    if let Some(rid) = attr_val(e, "r:id").filter(|s| !s.is_empty()) {
                        ftr_rids.insert(rid);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    (hdr_rids, ftr_rids)
}

pub(super) fn filter_part_rels(
    rels: Vec<SanitizedRel>,
    referenced_rids: &HashSet<String>,
    rel_media_paths: &HashMap<String, String>,
    used_media_paths: &mut HashSet<String>,
    prune_unreferenced_images: bool,
) -> Vec<SanitizedRel> {
    let mut out = Vec::with_capacity(rels.len());
    for rel in rels {
        let lower_t = rel.rel_type.to_ascii_lowercase();
        if lower_t.ends_with("/customxml") {
            continue;
        }
        if lower_t.ends_with("/hyperlink") && !referenced_rids.contains(&rel.id) {
            continue;
        }
        if lower_t.ends_with("/image") {
            if prune_unreferenced_images && !referenced_rids.contains(&rel.id) {
                continue;
            }
            if let Some(path) = rel_media_paths.get(&rel.id) {
                used_media_paths.insert(path.clone());
            }
        }
        out.push(rel);
    }
    out
}

pub(super) struct DocRelPrunePlan<'a> {
    pub(super) referenced_rids: &'a HashSet<String>,
    pub(super) orig_hdr_rids: &'a HashSet<String>,
    pub(super) orig_ftr_rids: &'a HashSet<String>,
}

pub(super) struct DocRelPruneOutcome {
    pub(super) surviving_rels: Vec<SanitizedRel>,
    pub(super) pruned_hdr_paths: HashSet<String>,
    pub(super) pruned_ftr_paths: HashSet<String>,
}

/// Filters `word/_rels/document.xml.rels`, pruning `/header` and `/footer` entries referenced
/// exclusively by removed body/excluded `<w:sectPr>` elements while keeping surviving/shared parts.
pub(super) fn filter_doc_rels_and_collect_pruned_hf(
    rels: Vec<SanitizedRel>,
    plan: &DocRelPrunePlan<'_>,
    rel_media_paths: &HashMap<String, String>,
    used_media_paths: &mut HashSet<String>,
) -> DocRelPruneOutcome {
    let mut surviving_rels = Vec::with_capacity(rels.len());
    let mut surviving_hdr_paths = HashSet::new();
    let mut surviving_ftr_paths = HashSet::new();
    let mut removed_hdr_paths = HashSet::new();
    let mut removed_ftr_paths = HashSet::new();

    for rel in rels {
        let lower_t = rel.rel_type.to_ascii_lowercase();
        if lower_t.ends_with("/customxml") {
            continue;
        }
        if lower_t.ends_with("/hyperlink") && !plan.referenced_rids.contains(&rel.id) {
            continue;
        }
        if lower_t.ends_with("/header") {
            let exclusively_removed =
                plan.orig_hdr_rids.contains(&rel.id) && !plan.referenced_rids.contains(&rel.id);
            let target_path =
                if !rel.target.starts_with("http://") && !rel.target.starts_with("https://") {
                    resolve_ooxml_target("word", &rel.target)
                } else {
                    None
                };
            if exclusively_removed {
                if let Some(p) = target_path {
                    removed_hdr_paths.insert(p);
                }
                continue;
            }
            if let Some(p) = target_path {
                surviving_hdr_paths.insert(p);
            }
        }
        if lower_t.ends_with("/footer") {
            let exclusively_removed =
                plan.orig_ftr_rids.contains(&rel.id) && !plan.referenced_rids.contains(&rel.id);
            let target_path =
                if !rel.target.starts_with("http://") && !rel.target.starts_with("https://") {
                    resolve_ooxml_target("word", &rel.target)
                } else {
                    None
                };
            if exclusively_removed {
                if let Some(p) = target_path {
                    removed_ftr_paths.insert(p);
                }
                continue;
            }
            if let Some(p) = target_path {
                surviving_ftr_paths.insert(p);
            }
        }
        if lower_t.ends_with("/image") {
            if !plan.referenced_rids.contains(&rel.id) {
                continue;
            }
            if let Some(path) = rel_media_paths.get(&rel.id) {
                used_media_paths.insert(path.clone());
            }
        }
        surviving_rels.push(rel);
    }

    let pruned_hdr_paths = removed_hdr_paths
        .difference(&surviving_hdr_paths)
        .cloned()
        .collect();
    let pruned_ftr_paths = removed_ftr_paths
        .difference(&surviving_ftr_paths)
        .cloned()
        .collect();

    DocRelPruneOutcome {
        surviving_rels,
        pruned_hdr_paths,
        pruned_ftr_paths,
    }
}
