use super::redline_pkg::allocate_unique_zip_target;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::ooxml::spec::{PKG_RELS_NS, REL_CUSTOM_PROPS, REL_OFFICE_DOCUMENT};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_xml_decl,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[derive(Clone)]
pub(super) struct RelsEntry {
    pub(super) id: String,
    pub(super) rel_type: String,
    pub(super) target: String,
    pub(super) target_mode: Option<String>,
}

pub(super) fn parse_rels(xml: &str, label: &str) -> Result<Vec<RelsEntry>, String> {
    let mut reader = Reader::from_str(xml);
    let mut entries = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Relationship" {
                    let id = attr_val(e, "Id").ok_or_else(|| format!("{label} 缺少 Id"))?;
                    let rel_type =
                        attr_val(e, "Type").ok_or_else(|| format!("{label} 缺少 Type"))?;
                    let target =
                        attr_val(e, "Target").ok_or_else(|| format!("{label} 缺少 Target"))?;
                    let target_mode = attr_val(e, "TargetMode");
                    entries.push(RelsEntry {
                        id,
                        rel_type,
                        target,
                        target_mode,
                    });
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 {label} 失败: {e}")),
            _ => {}
        }
    }
    Ok(entries)
}

pub(super) fn serialize_rels(entries: &[RelsEntry]) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "Relationships", &[("xmlns", PKG_RELS_NS)])?;
    for rel in entries {
        let mut attrs = vec![
            ("Id", rel.id.as_str()),
            ("Type", rel.rel_type.as_str()),
            ("Target", rel.target.as_str()),
        ];
        if let Some(ref mode) = rel.target_mode {
            attrs.push(("TargetMode", mode.as_str()));
        }
        write_empty(&mut w, "Relationship", &attrs)?;
    }
    end_el(&mut w, "Relationships")?;
    finish_writer(w)
}

pub(super) fn is_custom_xml_rel(rel_type: &str, target: &str) -> bool {
    let rt = rel_type.to_ascii_lowercase();
    let tg = target.to_ascii_lowercase();
    rt.contains("/customxml") || tg.contains("customxml/") || tg == "customxml"
}

pub(super) fn part_rels_zip_path(zip_path: &str) -> String {
    match zip_path.rfind('/') {
        Some(pos) => format!("{}/_rels/{}.rels", &zip_path[..pos], &zip_path[pos + 1..]),
        None => format!("_rels/{zip_path}.rels"),
    }
}

fn normalize_zip_segments(raw: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
        } else {
            parts.push(seg);
        }
    }
    parts.join("/")
}

pub(super) fn resolve_zip_target(source_zip_path: &str, target: &str) -> String {
    if let Some(stripped) = target.strip_prefix('/') {
        return normalize_zip_segments(stripped);
    }
    let dir = match source_zip_path.rfind('/') {
        Some(pos) => &source_zip_path[..pos],
        None => "",
    };
    if dir.is_empty() {
        normalize_zip_segments(target)
    } else {
        normalize_zip_segments(&format!("{dir}/{target}"))
    }
}

fn relative_target_from_part(source_zip_path: &str, dest_zip_path: &str) -> String {
    let src_dir: Vec<&str> = match source_zip_path.rfind('/') {
        Some(pos) => source_zip_path[..pos]
            .split('/')
            .filter(|s| !s.is_empty())
            .collect(),
        None => Vec::new(),
    };
    let dst_parts: Vec<&str> = dest_zip_path.split('/').filter(|s| !s.is_empty()).collect();
    let mut common = 0usize;
    while common < src_dir.len()
        && common + 1 < dst_parts.len()
        && src_dir[common] == dst_parts[common]
    {
        common += 1;
    }
    let mut rel_parts: Vec<String> = Vec::new();
    for _ in common..src_dir.len() {
        rel_parts.push("..".to_string());
    }
    for seg in &dst_parts[common..] {
        rel_parts.push((*seg).to_string());
    }
    rel_parts.join("/")
}

pub(super) fn part_and_rels_match(
    base_zip_path: &str,
    p_zip_path: &str,
    p_bytes: &[u8],
    base_bytes_by_name: &HashMap<String, Vec<u8>>,
    prop_bytes_by_name: &HashMap<&str, &[u8]>,
) -> bool {
    let Some(b_bytes) = base_bytes_by_name.get(base_zip_path) else {
        return false;
    };
    if b_bytes.as_slice() != p_bytes {
        return false;
    }
    let b_rels_path = part_rels_zip_path(base_zip_path);
    let p_rels_path = part_rels_zip_path(p_zip_path);
    match (
        base_bytes_by_name.get(&b_rels_path).map(|v| v.as_slice()),
        prop_bytes_by_name.get(p_rels_path.as_str()).copied(),
    ) {
        (None, None) => true,
        (Some(br), Some(pr)) => {
            if br == pr {
                return true;
            }
            let (Ok(br_str), Ok(pr_str)) = (std::str::from_utf8(br), std::str::from_utf8(pr))
            else {
                return false;
            };
            let (Ok(b_entries), Ok(p_entries)) = (
                parse_rels(br_str, &b_rels_path),
                parse_rels(pr_str, &p_rels_path),
            ) else {
                return false;
            };
            if b_entries.len() != p_entries.len() {
                return false;
            }
            b_entries.iter().zip(p_entries.iter()).all(|(be, pe)| {
                if be.id != pe.id || be.rel_type != pe.rel_type || be.target_mode != pe.target_mode
                {
                    return false;
                }
                if be.target_mode.as_deref() == Some("External") {
                    return be.target == pe.target;
                }
                let bz = resolve_zip_target(base_zip_path, &be.target);
                let pz = resolve_zip_target(p_zip_path, &pe.target);
                base_bytes_by_name.get(&bz).map(|v| v.as_slice())
                    == prop_bytes_by_name.get(pz.as_str()).copied()
            })
        }
        _ => false,
    }
}

pub(super) struct PartRelsCopyCtx<'a> {
    pub(super) existing_zip_paths: &'a mut HashSet<String>,
    pub(super) base_bytes_by_name: &'a mut HashMap<String, Vec<u8>>,
    pub(super) prop_bytes_by_name: &'a HashMap<&'a str, &'a [u8]>,
    pub(super) prop_override_map: &'a HashMap<String, String>,
    pub(super) seen_overrides: &'a mut HashSet<String>,
    pub(super) merged_ct_overrides: &'a mut Vec<(String, String)>,
    pub(super) added_parts: &'a mut Vec<(String, Vec<u8>)>,
    pub(super) visited_sources: &'a mut HashSet<String>,
}

pub(super) fn copy_part_rels_and_media(
    p_source_zip_path: &str,
    new_source_zip_path: &str,
    ctx: &mut PartRelsCopyCtx<'_>,
) -> Result<(), String> {
    if !ctx.visited_sources.insert(p_source_zip_path.to_string()) {
        return Ok(());
    }
    let p_rels_path = part_rels_zip_path(p_source_zip_path);
    let Some(&p_rels_bytes) = ctx.prop_bytes_by_name.get(p_rels_path.as_str()) else {
        return Ok(());
    };
    let p_rels_str =
        std::str::from_utf8(p_rels_bytes).map_err(|e| format!("读取 {p_rels_path} 失败: {e}"))?;
    let parsed = parse_rels(p_rels_str, &p_rels_path)?;
    let mut rewritten: Vec<RelsEntry> = Vec::with_capacity(parsed.len());

    for rel in parsed {
        if rel.target_mode.as_deref() == Some("External") {
            rewritten.push(rel);
            continue;
        }
        if is_custom_xml_rel(&rel.rel_type, &rel.target) {
            continue;
        }
        let p_child_zip = resolve_zip_target(p_source_zip_path, &rel.target);
        let Some(&child_bytes) = ctx.prop_bytes_by_name.get(p_child_zip.as_str()) else {
            continue;
        };

        let target_child_zip = if ctx
            .base_bytes_by_name
            .get(&p_child_zip)
            .is_some_and(|existing| existing.as_slice() == child_bytes)
        {
            p_child_zip.clone()
        } else if let Some((reused_zip, _)) = ctx
            .base_bytes_by_name
            .iter()
            .find(|(k, v)| k.starts_with("word/media/") && v.as_slice() == child_bytes)
        {
            reused_zip.clone()
        } else {
            let word_rel_target = p_child_zip.strip_prefix("word/").unwrap_or(&p_child_zip);
            let unique_rel = allocate_unique_zip_target(word_rel_target, ctx.existing_zip_paths);
            let allocated_zip = if p_child_zip.starts_with("word/") {
                format!("word/{unique_rel}")
            } else {
                unique_rel
            };
            ctx.existing_zip_paths.insert(allocated_zip.clone());
            ctx.base_bytes_by_name
                .insert(allocated_zip.clone(), child_bytes.to_vec());
            ctx.added_parts
                .push((allocated_zip.clone(), child_bytes.to_vec()));

            let old_pn = format!("/{p_child_zip}");
            let new_pn = format!("/{allocated_zip}");
            if let Some(ctype) = ctx.prop_override_map.get(&old_pn) {
                if ctx.seen_overrides.insert(new_pn.clone()) {
                    ctx.merged_ct_overrides.push((new_pn, ctype.clone()));
                }
            }
            copy_part_rels_and_media(&p_child_zip, &allocated_zip, ctx)?;
            allocated_zip
        };

        rewritten.push(RelsEntry {
            id: rel.id,
            rel_type: rel.rel_type,
            target: relative_target_from_part(new_source_zip_path, &target_child_zip),
            target_mode: None,
        });
    }

    let new_rels_path = part_rels_zip_path(new_source_zip_path);
    if ctx.existing_zip_paths.insert(new_rels_path.clone()) {
        let rels_bytes = serialize_rels(&rewritten)?;
        ctx.base_bytes_by_name
            .insert(new_rels_path.clone(), rels_bytes.clone());
        ctx.added_parts.push((new_rels_path, rels_bytes));
    }
    Ok(())
}

pub(super) fn build_redline_root_rels(
    base_root_bytes: Option<&[u8]>,
    has_custom_props: bool,
) -> Result<Vec<u8>, String> {
    let mut rels = match base_root_bytes.and_then(|b| std::str::from_utf8(b).ok()) {
        Some(xml) => parse_rels(xml, "_rels/.rels")?,
        None => vec![RelsEntry {
            id: "rId1".to_string(),
            rel_type: REL_OFFICE_DOCUMENT.to_string(),
            target: "word/document.xml".to_string(),
            target_mode: None,
        }],
    };
    rels.retain(|r| r.rel_type != REL_CUSTOM_PROPS && !is_custom_xml_rel(&r.rel_type, &r.target));
    if !rels.iter().any(|r| r.rel_type == REL_OFFICE_DOCUMENT) {
        rels.insert(
            0,
            RelsEntry {
                id: "rId1".to_string(),
                rel_type: REL_OFFICE_DOCUMENT.to_string(),
                target: "word/document.xml".to_string(),
                target_mode: None,
            },
        );
    }
    if has_custom_props {
        let used: HashSet<String> = rels.iter().map(|r| r.id.clone()).collect();
        let mut idx = 1usize;
        let id = loop {
            let cand = format!("rId{idx}");
            if !used.contains(&cand) {
                break cand;
            }
            idx += 1;
        };
        rels.push(RelsEntry {
            id,
            rel_type: REL_CUSTOM_PROPS.to_string(),
            target: "docProps/custom.xml".to_string(),
            target_mode: None,
        });
    }
    serialize_rels(&rels)
}
