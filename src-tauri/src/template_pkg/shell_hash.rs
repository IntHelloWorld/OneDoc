use super::sanitizer::SanitizedDotxShell;
use crate::common::crypto::sha256_hex;
use crate::common::xml::{attr_val, local_name_str};
use crate::models::{TemplateSlotFlowMode, TemplateSlotKind};
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;

pub(super) fn is_volatile_hash_attr(key: &str) -> bool {
    let local = key.rsplit(':').next().unwrap_or(key);
    local.starts_with("rsid")
        || key.eq_ignore_ascii_case("w14:paraId")
        || key.eq_ignore_ascii_case("w14:textId")
        || matches!(
            key,
            "xmlns:w14"
                | "xmlns:w15"
                | "xmlns:w16"
                | "xmlns:w16se"
                | "xmlns:w16cid"
                | "xmlns:w16cex"
        )
}

fn clean_start<'a>(e: &BytesStart<'a>) -> BytesStart<'static> {
    let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
    let mut attrs: Vec<(String, String)> = e
        .attributes()
        .flatten()
        .filter_map(|a| {
            let k = String::from_utf8_lossy(a.key.as_ref()).to_string();
            if is_volatile_hash_attr(&k) {
                None
            } else {
                Some((k, String::from_utf8_lossy(&a.value).to_string()))
            }
        })
        .collect();
    attrs.sort_by(|a, b| a.0.cmp(&b.0));
    let mut out = BytesStart::new(name);
    for (k, v) in attrs {
        if v.contains('"') {
            let safe = v.replace('"', "&quot;");
            out.push_attribute((k.as_bytes(), safe.as_bytes()));
        } else {
            out.push_attribute((k.as_bytes(), v.as_bytes()));
        }
    }
    out
}

fn should_drop_volatile_node(e: &BytesStart<'_>, goback_ids: &HashSet<String>) -> bool {
    let local = local_name_str(e.name().as_ref());
    if matches!(local.as_str(), "rsids" | "rsidRoot" | "rsid" | "docId") {
        return true;
    }
    if matches!(local.as_str(), "bookmarkStart" | "bookmarkEnd") {
        if let Some(id) = attr_val(e, "w:id") {
            return goback_ids.contains(&id);
        }
    }
    false
}

fn next_space_preserve(e: &BytesStart<'_>, current: bool) -> bool {
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref());
        if k == "xml:space" {
            let v = String::from_utf8_lossy(&attr.value);
            return match v.trim() {
                "preserve" => true,
                "default" => false,
                _ => current,
            };
        }
    }
    current
}

/// Strips volatile metadata (`w:rsids`, `w14:docId`, `w15:docId`, `w:rsid*`, `w14:paraId`,
/// `w14:textId`, `_GoBack` bookmarks) while honoring `xml:space="preserve"` so significant
/// whitespace edits inside fixed zones or headers/footers trigger shell hash changes accurately.
pub fn canonicalize_xml_for_shell_hash(xml: &str) -> Vec<u8> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut skip_depth = 0usize;
    let mut goback_ids: HashSet<String> = HashSet::new();
    let mut space_preserve_stack: Vec<bool> = vec![false];

    let mut pre = Reader::from_str(xml);
    let mut pbuf = Vec::new();
    loop {
        match pre.read_event_into(&mut pbuf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_str(e.name().as_ref()) == "bookmarkStart"
                    && attr_val(e, "w:name").as_deref() == Some("_GoBack")
                {
                    if let Some(id) = attr_val(e, "w:id") {
                        goback_ids.insert(id);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        pbuf.clear();
    }

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                let cur_preserve = *space_preserve_stack.last().unwrap_or(&false);
                space_preserve_stack.push(next_space_preserve(e, cur_preserve));
                if skip_depth > 0 {
                    skip_depth += 1;
                } else if should_drop_volatile_node(e, &goback_ids) {
                    skip_depth = 1;
                } else {
                    let _ = writer.write_event(Event::Start(clean_start(e)));
                }
            }
            Ok(Event::Empty(ref e)) => {
                if skip_depth == 0 && !should_drop_volatile_node(e, &goback_ids) {
                    let _ = writer.write_event(Event::Empty(clean_start(e)));
                }
            }
            Ok(Event::End(ref e)) => {
                if space_preserve_stack.len() > 1 {
                    space_preserve_stack.pop();
                }
                if skip_depth > 0 {
                    skip_depth -= 1;
                } else {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    let _ = writer.write_event(Event::End(BytesEnd::new(tag)));
                }
            }
            Ok(Event::Text(ref t)) => {
                if skip_depth == 0 {
                    if let Ok(decoded) = t.unescape() {
                        let preserve = *space_preserve_stack.last().unwrap_or(&false);
                        if preserve {
                            if !decoded.is_empty() {
                                let _ = writer.write_event(Event::Text(BytesText::new(&decoded)));
                            }
                        } else {
                            let trimmed = decoded.trim();
                            if !trimmed.is_empty() {
                                let _ = writer.write_event(Event::Text(BytesText::new(trimmed)));
                            }
                        }
                    }
                }
            }
            Ok(Event::CData(ref c)) if skip_depth == 0 => {
                let _ = writer.write_event(Event::CData(c.to_owned()));
            }
            _ => {}
        }
        buf.clear();
    }

    writer.into_inner().into_inner()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CanonicalSlotBoundaryHashInput {
    has_slot: bool,
    prefix_flow: Option<TemplateSlotFlowMode>,
    suffix_flow: Option<TemplateSlotFlowMode>,
    has_prefix: bool,
    has_suffix: bool,
    slot_section_index: usize,
}

fn serialize_semantic_rels(shell: &SanitizedDotxShell) -> Vec<u8> {
    let mut rows: Vec<(String, String, String)> = Vec::new();
    for rel in &shell.doc_rels {
        if !rel.rel_type.to_ascii_lowercase().ends_with("/customxml") {
            rows.push((
                "word/_rels/document.xml.rels".to_string(),
                rel.rel_type.clone(),
                rel.target.clone(),
            ));
        }
    }
    for (part_path, rels) in &shell.part_rels {
        for rel in rels {
            if !rel.rel_type.to_ascii_lowercase().ends_with("/customxml") {
                rows.push((part_path.clone(), rel.rel_type.clone(), rel.target.clone()));
            }
        }
    }
    rows.sort();
    let mut out = String::new();
    for (part, rel_type, target) in rows {
        out.push_str(&part);
        out.push('\0');
        out.push_str(&rel_type);
        out.push('\0');
        out.push_str(&target);
        out.push('\n');
    }
    out.into_bytes()
}

pub fn compute_shell_hash(shell: &SanitizedDotxShell) -> String {
    let mut parts: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    parts.insert("__hash_version__".to_string(), b"v2".to_vec());
    if let Some(background) = shell.background {
        parts.insert("__background__".to_string(), background.xml().into_bytes());
    }

    if let Some(ref s) = shell.styles_xml {
        parts.insert(
            "word/styles.xml".to_string(),
            canonicalize_xml_for_shell_hash(s),
        );
    }
    if let Some(ref n) = shell.numbering_xml {
        parts.insert(
            "word/numbering.xml".to_string(),
            canonicalize_xml_for_shell_hash(n),
        );
    }
    if let Some(ref st) = shell.settings_xml {
        parts.insert(
            "word/settings.xml".to_string(),
            canonicalize_xml_for_shell_hash(st),
        );
    }
    if let Some(ref ft) = shell.font_table_xml {
        parts.insert(
            "word/fontTable.xml".to_string(),
            canonicalize_xml_for_shell_hash(ft),
        );
    }
    for (path, bytes) in &shell.theme_entries {
        if let Ok(xml) = std::str::from_utf8(bytes) {
            parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
        } else {
            parts.insert(path.clone(), bytes.clone());
        }
    }
    for (path, xml) in &shell.headers {
        parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
    }
    for (path, xml) in &shell.footers {
        parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
    }
    for (path, bytes) in &shell.media {
        parts.insert(path.clone(), bytes.clone());
    }
    parts.insert(
        "__sectPr__".to_string(),
        canonicalize_xml_for_shell_hash(&shell.sect_pr_xml),
    );
    parts.insert(
        "__slotSectPr__".to_string(),
        canonicalize_xml_for_shell_hash(&shell.slot_sect_pr_xml),
    );
    parts.insert(
        "__prefixXml__".to_string(),
        canonicalize_xml_for_shell_hash(&shell.prefix_xml),
    );
    parts.insert(
        "__suffixXml__".to_string(),
        canonicalize_xml_for_shell_hash(&shell.suffix_xml),
    );
    let canonical_slot = CanonicalSlotBoundaryHashInput {
        has_slot: shell.slot_meta.kind != TemplateSlotKind::StyleOnly,
        prefix_flow: shell.slot_meta.prefix_flow,
        suffix_flow: shell.slot_meta.suffix_flow,
        has_prefix: shell.slot_meta.has_prefix,
        has_suffix: shell.slot_meta.has_suffix,
        slot_section_index: shell.slot_meta.slot_section_index,
    };
    parts.insert(
        "__slotMeta__".to_string(),
        serde_json::to_vec(&canonical_slot).unwrap_or_default(),
    );
    parts.insert(
        "__relsSemantic__".to_string(),
        serialize_semantic_rels(shell),
    );

    let mut root_meta: Vec<(String, String)> = shell
        .doc_root_attrs
        .iter()
        .filter(|(k, _)| !is_volatile_hash_attr(k))
        .cloned()
        .collect();
    root_meta.sort();
    parts.insert(
        "__docAttrs__".to_string(),
        root_meta
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("\n")
            .into_bytes(),
    );

    let mut body_meta: Vec<(String, String)> = shell
        .body_attrs
        .iter()
        .filter(|(k, _)| !is_volatile_hash_attr(k))
        .cloned()
        .collect();
    body_meta.sort();
    parts.insert(
        "__bodyAttrs__".to_string(),
        body_meta
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("\n")
            .into_bytes(),
    );

    let mut payload = Vec::new();
    for (k, v) in parts {
        payload.extend_from_slice(&(k.len() as u64).to_le_bytes());
        payload.extend_from_slice(k.as_bytes());
        payload.extend_from_slice(&(v.len() as u64).to_le_bytes());
        payload.extend_from_slice(&v);
    }
    sha256_hex(&payload)
}
