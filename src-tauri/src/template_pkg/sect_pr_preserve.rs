use crate::common::xml::{attr_val, local_name_bytes, local_name_str};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Default)]
pub(super) struct SectPrMeta {
    pub(super) break_type: Option<String>,
    pub(super) page_number_format: Option<String>,
    pub(super) page_number_restart: Option<u32>,
    pub(super) hf_refs: BTreeMap<(bool, String), String>,
    pub(super) ambiguous_refs: HashSet<(bool, String)>,
    pub(super) has_title_pg: bool,
}

struct ParsedSectPr {
    open_tag: String,
    children: Vec<(String, String)>,
    close_tag: String,
}

fn ct_sectpr_order_local(local: &str) -> usize {
    match local {
        "headerReference" => 1,
        "footerReference" => 2,
        "footnotePr" => 3,
        "endnotePr" => 4,
        "type" => 5,
        "pgSz" => 6,
        "pgMar" => 7,
        "paperSrc" => 8,
        "pgBorders" => 9,
        "lnNumType" => 10,
        "pgNumType" => 11,
        "cols" => 12,
        "formProt" => 13,
        "vAlign" => 14,
        "noEndnote" => 15,
        "titlePg" => 16,
        "textDirection" => 17,
        "bidi" => 18,
        "rtlGutter" => 19,
        "docGrid" => 20,
        "printerSettings" => 21,
        "sectPrChange" => 22,
        _ => 100,
    }
}

fn split_sect_pr_children(sect_pr_xml: &str) -> Option<ParsedSectPr> {
    let mut reader = Reader::from_str(sect_pr_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut open_tag = String::new();
    let mut close_tag = String::new();
    let mut children = Vec::new();
    let mut cur_child_local = String::new();
    let mut cur_child_start = 0usize;
    let mut root_name = String::new();

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event_into(&mut buf) {
            Ok(ev) => ev,
            Err(_) => return None,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if depth == 0 {
                    if local != "sectPr" {
                        return None;
                    }
                    root_name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    open_tag = sect_pr_xml[pos_before..pos_after].to_string();
                } else if depth == 1 {
                    cur_child_local = local;
                    cur_child_start = pos_before;
                }
                depth += 1;
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if depth == 0 {
                    if local != "sectPr" {
                        return None;
                    }
                    let raw = sect_pr_xml[pos_before..pos_after].trim_end();
                    let open = raw
                        .strip_suffix("/>")
                        .map(|s| format!("{s}>"))
                        .unwrap_or_else(|| raw.to_string());
                    let rn = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    return Some(ParsedSectPr {
                        open_tag: open,
                        children: Vec::new(),
                        close_tag: format!("</{rn}>"),
                    });
                } else if depth == 1 {
                    children.push((local, sect_pr_xml[pos_before..pos_after].to_string()));
                }
            }
            Event::End(_) => {
                if depth == 0 {
                    break;
                }
                depth -= 1;
                if depth == 1 {
                    children.push((
                        std::mem::take(&mut cur_child_local),
                        sect_pr_xml[cur_child_start..pos_after].to_string(),
                    ));
                } else if depth == 0 {
                    close_tag = sect_pr_xml[pos_before..pos_after].to_string();
                    break;
                }
            }
            _ => {}
        }
        buf.clear();
    }

    if open_tag.is_empty() {
        return None;
    }
    if close_tag.is_empty() {
        close_tag = format!("</{root_name}>");
    }
    Some(ParsedSectPr {
        open_tag,
        children,
        close_tag,
    })
}

fn parse_hf_ref_entry(tag_xml: &str) -> Option<((bool, String), String)> {
    let mut reader = Reader::from_str(tag_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"headerReference" || local == b"footerReference" {
                    let is_hdr = local == b"headerReference";
                    let hf_type = attr_val(e, "w:type")
                        .unwrap_or_else(|| "default".to_string())
                        .trim()
                        .to_ascii_lowercase();
                    let rid = attr_val(e, "r:id").unwrap_or_default();
                    return Some(((is_hdr, hf_type), rid));
                }
                break;
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn parse_single_tag_attrs(tag_xml: &str) -> (Option<String>, Option<String>, Option<String>) {
    let mut reader = Reader::from_str(tag_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                return (
                    attr_val(e, "w:val"),
                    attr_val(e, "w:fmt"),
                    attr_val(e, "w:start"),
                );
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    (None, None, None)
}

pub(super) fn parse_sect_pr_meta(sect_pr_xml: &str) -> SectPrMeta {
    let mut meta = SectPrMeta::default();
    let Some(parsed) = split_sect_pr_children(sect_pr_xml) else {
        return meta;
    };
    for (local, child_xml) in &parsed.children {
        match local.as_str() {
            "headerReference" | "footerReference" => {
                if let Some((key, rid)) = parse_hf_ref_entry(child_xml) {
                    if meta.hf_refs.insert(key.clone(), rid).is_some() {
                        meta.ambiguous_refs.insert(key);
                    }
                }
            }
            "type" => {
                let (val, _, _) = parse_single_tag_attrs(child_xml);
                meta.break_type = val.map(|v| v.trim().to_ascii_lowercase());
            }
            "pgNumType" => {
                let (_, fmt, start) = parse_single_tag_attrs(child_xml);
                meta.page_number_format =
                    fmt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                meta.page_number_restart = start.and_then(|s| s.trim().parse::<u32>().ok());
            }
            "titlePg" => {
                let (val, _, _) = parse_single_tag_attrs(child_xml);
                let enabled = match val {
                    Some(v) => !matches!(
                        v.trim().to_ascii_lowercase().as_str(),
                        "0" | "false" | "off"
                    ),
                    None => true,
                };
                if enabled {
                    meta.has_title_pg = true;
                }
            }
            _ => {}
        }
    }
    meta
}

/// Propagates effective section layout properties (`headerReference`, `footerReference`,
/// `pgSz`, `pgMar`, `pgNumType`, `titlePg`, `docGrid`) from excluded/preceding `<w:sectPr>`
/// sources into `target_sect_pr` when `target_sect_pr` does not explicitly override them,
/// maintaining strict ECMA-376 `CT_SectPr` child element ordering.
pub(super) fn propagate_sect_pr_properties(
    target_sect_pr: &str,
    pending_sources: &[String],
) -> String {
    if pending_sources.is_empty() {
        return target_sect_pr.to_string();
    }
    let Some(mut target) = split_sect_pr_children(target_sect_pr) else {
        return target_sect_pr.to_string();
    };

    let mut inherited_hf_map: HashMap<(bool, String), String> = HashMap::new();
    let mut ordered_hf_keys: Vec<(bool, String)> = Vec::new();
    let mut inherited_pg_sz: Option<String> = None;
    let mut inherited_pg_mar: Option<String> = None;
    let mut inherited_pg_num_type: Option<String> = None;
    let mut inherited_title_pg: Option<String> = None;
    let mut inherited_doc_grid: Option<String> = None;

    for src in pending_sources {
        let Some(parsed) = split_sect_pr_children(src) else {
            continue;
        };
        for (local, child_xml) in parsed.children {
            match local.as_str() {
                "headerReference" | "footerReference" => {
                    if let Some((key, _)) = parse_hf_ref_entry(&child_xml) {
                        if !inherited_hf_map.contains_key(&key) {
                            ordered_hf_keys.push(key.clone());
                        }
                        inherited_hf_map.insert(key, child_xml);
                    }
                }
                "pgSz" => inherited_pg_sz = Some(child_xml),
                "pgMar" => inherited_pg_mar = Some(child_xml),
                "pgNumType" => inherited_pg_num_type = Some(child_xml),
                "titlePg" => {
                    let (val, _, _) = parse_single_tag_attrs(&child_xml);
                    let enabled = match val {
                        Some(v) => !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false"),
                        None => true,
                    };
                    if enabled {
                        inherited_title_pg = Some(child_xml);
                    }
                }
                "docGrid" => inherited_doc_grid = Some(child_xml),
                _ => {}
            }
        }
    }

    let mut present_hf_keys: HashSet<(bool, String)> = HashSet::new();
    let mut has_pg_sz = false;
    let mut has_pg_mar = false;
    let mut has_pg_num_type = false;
    let mut has_title_pg = false;
    let mut has_doc_grid = false;

    for (local, child_xml) in &target.children {
        match local.as_str() {
            "headerReference" | "footerReference" => {
                if let Some((key, _)) = parse_hf_ref_entry(child_xml) {
                    present_hf_keys.insert(key);
                }
            }
            "pgSz" => has_pg_sz = true,
            "pgMar" => has_pg_mar = true,
            "pgNumType" => has_pg_num_type = true,
            "titlePg" => has_title_pg = true,
            "docGrid" => has_doc_grid = true,
            _ => {}
        }
    }

    let mut additions: Vec<(String, String)> = Vec::new();
    let mut inherited_first_hf = false;
    for key in ordered_hf_keys {
        if !present_hf_keys.contains(&key) {
            if let Some(tag) = inherited_hf_map.get(&key) {
                if key.1 == "first" {
                    inherited_first_hf = true;
                }
                additions.push((
                    if key.0 {
                        "headerReference".to_string()
                    } else {
                        "footerReference".to_string()
                    },
                    tag.clone(),
                ));
            }
        }
    }
    if !has_pg_sz {
        if let Some(xml) = inherited_pg_sz {
            additions.push(("pgSz".to_string(), xml));
        }
    }
    if !has_pg_mar {
        if let Some(xml) = inherited_pg_mar {
            additions.push(("pgMar".to_string(), xml));
        }
    }
    if !has_pg_num_type {
        if let Some(xml) = inherited_pg_num_type {
            additions.push(("pgNumType".to_string(), xml));
        }
    }
    if !has_title_pg && inherited_first_hf {
        if let Some(xml) = inherited_title_pg {
            additions.push(("titlePg".to_string(), xml));
        } else {
            additions.push(("titlePg".to_string(), "<w:titlePg/>".to_string()));
        }
    }
    if !has_doc_grid {
        if let Some(xml) = inherited_doc_grid {
            additions.push(("docGrid".to_string(), xml));
        }
    }

    if additions.is_empty() {
        return target_sect_pr.to_string();
    }

    target.children.extend(additions);
    target
        .children
        .sort_by_key(|(local, _)| ct_sectpr_order_local(local));
    let inner: String = target.children.into_iter().map(|(_, xml)| xml).collect();
    format!("{}{inner}{}", target.open_tag, target.close_tag)
}
