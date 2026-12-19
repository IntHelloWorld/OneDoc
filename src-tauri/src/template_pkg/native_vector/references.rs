use super::{attribute, format_of, read_table, BAD_XML};
use crate::ooxml::spec::{A_NS, PKG_RELS_NS, REL_FOOTER, REL_HEADER, REL_IMAGE, W_NS};
use crate::template_pkg::body_sanitize::{XmlNsStack, REL_NS, VML_OFFICE_NS};
use crate::template_pkg::{is_word_hf_part_path, SanitizedDotxShell, SanitizedRel};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

const INVALID: &str = "矢量图必须由保留的 Word 图片、页眉或页脚通过唯一的内部关系引用";
type Edges<'a> = HashMap<&'a str, &'a SanitizedRel>;

fn image_edges(rels: &[SanitizedRel]) -> Edges<'_> {
    rels.iter()
        .filter(|r| r.rel_type == REL_IMAGE && format_of(&r.target).is_some())
        .map(|r| (r.id.as_str(), r))
        .collect()
}

fn check_rels(xml: &[u8], edges: &Edges<'_>) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut matched = 0;
    read_table(xml, PKG_RELS_NS, "Relationships", |e| {
        if e.local_name().as_ref() != b"Relationship" {
            return Err(BAD_XML.into());
        }
        let id = attribute(e, "Id")?;
        if let Some(rel) = edges.get(id.as_str()) {
            let mode = e.try_get_attribute("TargetMode").map_err(|_| BAD_XML)?;
            if id.len() > 128
                || !id.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
                || mode.is_some_and(|a| a.value.as_ref() != b"Internal")
                || attribute(e, "Type")? != rel.rel_type
                || attribute(e, "Target")? != rel.target
            {
                return Err(INVALID.into());
            }
            matched += 1;
        }
        if !ids.insert(id) {
            return Err("矢量图所在部件的关系 ID 重复".into());
        }
        Ok(())
    })?;
    if matched != edges.len() {
        return Err(INVALID.into());
    }
    Ok(())
}

// Ordinary pruning tracks every namespace-aware relationship. For a retained
// metafile, additionally require the exact purpose of each use of that ID.
fn check_story(
    fragments: &[&str],
    root: &[(String, String)],
    edges: &Edges<'_>,
) -> Result<(), String> {
    let mut used = HashSet::new();
    for xml in fragments {
        let mut reader = Reader::from_str(xml);
        let mut stack = XmlNsStack::from_root_attrs(root);
        let mut ancestors = Vec::new();
        loop {
            let ev = reader.read_event().map_err(|_| BAD_XML)?;
            match ev {
                Event::Start(ref e) | Event::Empty(ref e) => {
                    stack.push_from_element(e);
                    let name = e.name();
                    let qname = std::str::from_utf8(name.as_ref()).map_err(|_| BAD_XML)?;
                    let (prefix, tag) = qname.split_once(':').unwrap_or(("", qname));
                    let ns = stack.resolve_prefix(prefix);
                    let refs = stack.collect_rel_attrs(e, false);
                    for (attr, id) in &refs {
                        let Some(edge) = edges.get(id.as_str()) else {
                            continue;
                        };
                        let valid = match (ns, tag, *attr) {
                            (Some(A_NS), "blip", "r:embed") => {
                                edge.rel_type == REL_IMAGE && ancestors.contains(&"drawing")
                            }
                            (
                                Some("urn:schemas-microsoft-com:vml"),
                                "imagedata",
                                "r:id" | "o:relid",
                            ) => edge.rel_type == REL_IMAGE && ancestors.contains(&"pict"),
                            (Some(W_NS), "headerReference", "r:id") => {
                                edge.rel_type == REL_HEADER && ancestors.last() == Some(&"sectPr")
                            }
                            (Some(W_NS), "footerReference", "r:id") => {
                                edge.rel_type == REL_FOOTER && ancestors.last() == Some(&"sectPr")
                            }
                            _ => false,
                        };
                        if !valid || refs.len() != 1 {
                            return Err(INVALID.into());
                        }
                        for a in e.attributes() {
                            let a = a.map_err(|_| BAD_XML)?;
                            if matches!(a.key.local_name().as_ref(), b"src" | b"href" | b"link") {
                                return Err(INVALID.into());
                            }
                            // Fragment parsing can infer conventional r/o prefixes. Retained
                            // native artwork requires a real in-scope namespace binding.
                            let key = std::str::from_utf8(a.key.as_ref()).map_err(|_| BAD_XML)?;
                            if matches!(key, "r:id" | "r:embed" | "o:relid") {
                                let (prefix, _) = key.split_once(':').unwrap();
                                let expected = if prefix == "o" { VML_OFFICE_NS } else { REL_NS };
                                if stack.resolve_prefix(prefix) != Some(expected) {
                                    return Err(INVALID.into());
                                }
                            }
                        }
                        used.insert(edge.id.as_str());
                    }
                    if matches!(ev, Event::Start(_)) {
                        ancestors.push(match (ns, tag) {
                            (Some(W_NS), "drawing") => "drawing",
                            (Some(W_NS), "pict") => "pict",
                            (Some(W_NS), "sectPr") => "sectPr",
                            _ => "",
                        });
                    } else {
                        stack.pop();
                    }
                }
                Event::End(_) => {
                    ancestors.pop().ok_or(BAD_XML)?;
                    stack.pop();
                }
                Event::Eof if ancestors.is_empty() => break,
                Event::Eof => return Err(BAD_XML.into()),
                _ => {}
            }
        }
    }
    if used.len() != edges.len() {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(super) fn validate(
    shell: &SanitizedDotxShell,
    entries: &HashMap<String, Vec<u8>>,
) -> Result<(), String> {
    let mut doc_edges = image_edges(&shell.doc_rels);
    for (path, xml) in shell.headers.iter().chain(&shell.footers) {
        let Some(name) = path.strip_prefix("word/") else {
            continue;
        };
        let key = format!("word/_rels/{name}.rels");
        let Some(rels) = shell.part_rels.get(&key) else {
            continue;
        };
        let edges = image_edges(rels);
        if edges.is_empty() {
            continue;
        }
        if !is_word_hf_part_path(path) {
            return Err(INVALID.into());
        }
        let kind = if shell.headers.contains_key(path) {
            REL_HEADER
        } else {
            REL_FOOTER
        };
        let mut owners = shell.doc_rels.iter().filter(|rel| rel.target == name);
        let owner = owners.next().ok_or(INVALID)?;
        if owner.rel_type != kind || owners.next().is_some() {
            return Err(INVALID.into());
        }
        doc_edges.insert(&owner.id, owner);
        check_rels(entries.get(&key).ok_or(INVALID)?, &edges)?;
        check_story(&[xml], &[], &edges)?;
    }
    let mut root = shell.doc_root_attrs.clone();
    root.extend(shell.body_attrs.clone());
    check_rels(
        entries.get("word/_rels/document.xml.rels").ok_or(INVALID)?,
        &doc_edges,
    )?;
    check_story(
        &[
            &shell.prefix_xml,
            &shell.suffix_xml,
            &shell.sect_pr_xml,
            &shell.slot_sect_pr_xml,
        ],
        &root,
        &doc_edges,
    )
}
