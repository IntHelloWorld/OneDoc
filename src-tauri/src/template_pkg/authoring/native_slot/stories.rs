//! Native edges keep the original, live Word stories. Check the complete
//! reference graph on every open, including explicit but inactive slots.
use super::{SafeZipEntry, SanitizedDotxShell, REL_NS, W_NS};
use crate::common::zip_guard::resolve_ooxml_target;
use crate::template_pkg::{
    direct_sections::slots,
    hf_sections::parse_doc_rels_xml,
    xml_doc_parts::{is_word_footer_part_path, is_word_header_part_path, is_word_hf_part_path},
    SanitizedRel,
};
use quick_xml::{events::Event, Reader};
use std::collections::{HashMap, HashSet};

mod grammar;
#[cfg(test)]
mod tests;

const BAD: &str = "原生页眉、页脚与分节关系缺失、重复或类型不符";
const LOSS: &str = "原生页眉或页脚不能完整保留";
const RELS: &str = "word/_rels/document.xml.rels";

fn relationships(rels: &[SanitizedRel]) -> Result<HashMap<&str, (&str, &str)>, String> {
    let mut ids = HashSet::new();
    let mut stories = HashMap::new();
    for rel in rels {
        if !ids.insert(rel.id.as_str()) {
            return Err(BAD.into());
        }
        let kind = rel
            .rel_type
            .strip_prefix(REL_NS)
            .and_then(|s| s.strip_prefix('/'));
        if let Some(kind @ ("header" | "footer")) = kind {
            if rel.id.trim().is_empty()
                || rel.id.contains(char::is_whitespace)
                || rel.target.starts_with("//")
                || rel.target.contains(['\\', '?', '#', '%'])
                || rel.target.trim() != rel.target
            {
                return Err(BAD.into());
            }
            stories.insert(rel.id.as_str(), (kind, rel.target.as_str()));
        } else if resolve_ooxml_target("word", &rel.target)
            .is_some_and(|p| is_word_hf_part_path(&p))
        {
            return Err(BAD.into());
        }
    }
    Ok(stories)
}

pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<(), String> {
    if !shell.part_rels.is_empty() {
        return Err("原生页眉、页脚暂不支持间接引用".into());
    }
    let links = relationships(&shell.doc_rels)?;
    if !links.is_empty()
        && !shell
            .doc_root_attrs
            .iter()
            .chain(&shell.body_attrs)
            .any(|(k, v)| k == "xmlns:r" && v == REL_NS)
    {
        return Err(BAD.into());
    }
    let mut used = HashSet::new();
    let mut parts = HashSet::new();
    // The slot mirror does not own any story. An absent variant continues
    // to inherit, so only explicit references count as owners.
    let sections = super::section_xml(&shell.prefix_xml)?
        .into_iter()
        .chain(super::section_xml(&shell.suffix_xml)?)
        .chain([shell.sect_pr_xml.as_str()]);
    for section in sections {
        for ((expected, _), id) in slots(section)? {
            let &(kind, target) = links.get(id.as_str()).ok_or(BAD)?;
            if kind != expected {
                return Err(BAD.into());
            }
            if !used.insert(id) {
                continue;
            }
            let path = resolve_ooxml_target("word", target).ok_or(BAD)?;
            let (stories, root) = match kind {
                "header" if is_word_header_part_path(&path) => (&shell.headers, "hdr"),
                "footer" if is_word_footer_part_path(&path) => (&shell.footers, "ftr"),
                _ => return Err(BAD.into()),
            };
            if parts.insert(path.clone()) {
                grammar::check(stories.get(&path).ok_or(BAD)?, root)?;
            }
        }
    }
    if used.len() != links.len() || parts.len() != shell.headers.len() + shell.footers.len() {
        return Err(BAD.into());
    }
    Ok(())
}

// Story sanitation canonicalizes the XML declaration (including its
// quoting). No byte inside the actual story may be lost or rewritten.
fn payload(xml: &str) -> Result<&str, String> {
    let mut reader = Reader::from_str(xml);
    if let Event::Decl(decl) = reader.read_event().map_err(|_| LOSS)? {
        if decl.version().is_err()
            || decl
                .encoding()
                .is_some_and(|enc| !enc.is_ok_and(|value| value.eq_ignore_ascii_case(b"UTF-8")))
        {
            return Err(LOSS.into());
        }
        return Ok(&xml[reader.buffer_position() as usize..]);
    }
    Ok(xml)
}

pub(super) fn header(xml: &str) -> Result<String, String> {
    grammar::check(xml, "hdr")?;
    let body = payload(xml)?;
    Ok(if body.len() == xml.len() {
        body.to_string()
    } else {
        format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>{body}"#)
    })
}

pub(super) fn check_original(
    entries: &[SafeZipEntry],
    shell: &SanitizedDotxShell,
) -> Result<(), String> {
    let mut seen = HashSet::new();
    let mut original = Vec::new();
    for entry in entries.iter().filter(|e| !e.is_dir) {
        let path = entry.name.as_str();
        if path == RELS {
            original = parse_doc_rels_xml(std::str::from_utf8(&entry.bytes).map_err(|_| BAD)?);
        } else if is_word_hf_part_path(path) {
            let raw = std::str::from_utf8(&entry.bytes).map_err(|_| LOSS)?;
            let saved = if is_word_header_part_path(path) {
                &shell.headers
            } else {
                &shell.footers
            };
            if !seen.insert(path) || payload(raw)? != payload(saved.get(path).ok_or(LOSS)?)? {
                return Err(LOSS.into());
            }
        }
    }
    if seen.len() != shell.headers.len() + shell.footers.len()
        || relationships(&original)? != relationships(&shell.doc_rels)?
    {
        return Err(LOSS.into());
    }
    Ok(())
}
