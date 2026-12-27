//! Passive navigation marks remain in the fixed body exactly where Word
//! put them. IDs and names are global, but a range belongs to one edge.
use crate::common::xml::local_name_bytes;
use crate::template_pkg::bookmark_prune::scan_retained_refs;
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

#[cfg(test)]
mod tests;

const BAD: &str = "原生固定区只支持同侧闭合、无引用且标识唯一的 Word 导航书签";
// Keep the same ID headroom used by the compiler for preview bookmarks.
const MAX_ID: u32 = i32::MAX as u32 - 100_000;

struct Marker {
    number: u32,
    spelling: String,
    name: Option<String>,
}

fn navigation_name(name: &str) -> bool {
    name == "_GoBack"
        || (name.len() <= 40
            && name.strip_prefix("_Hlk").is_some_and(|digits| {
                !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
            }))
}

fn marker(e: &BytesStart<'_>) -> Result<Marker, String> {
    let start = match e.name().as_ref() {
        b"w:bookmarkStart" => true,
        b"w:bookmarkEnd" => false,
        _ => return Err(BAD.into()),
    };
    let mut id = None;
    let mut name = None;
    for attr in e.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        // The compiler scans literal w:id values when allocating new IDs.
        // An entity spelling could otherwise be invisible to that scan.
        let value = std::str::from_utf8(&attr.value).map_err(|_| BAD)?;
        match attr.key.as_ref() {
            b"w:id" if value.bytes().all(|b| b.is_ascii_digit()) => {
                let number = value.parse::<u32>().map_err(|_| BAD)?;
                if number > MAX_ID {
                    return Err(BAD.into());
                }
                id = Some((number, value.to_owned()));
            }
            b"w:name" if start && navigation_name(value) => name = Some(value.to_owned()),
            _ => return Err(BAD.into()),
        }
    }
    let (number, spelling) = id.ok_or(BAD)?;
    if start != name.is_some() {
        return Err(BAD.into());
    }
    Ok(Marker {
        number,
        spelling,
        name,
    })
}

pub(super) fn attributes(e: &BytesStart<'_>) -> Result<(), String> {
    marker(e).map(|_| ())
}

#[derive(Default)]
struct Inventory {
    ids: HashSet<u32>,
    names: HashSet<String>,
}

impl Inventory {
    fn edge(&mut self, xml: &str) -> Result<(), String> {
        let mut reader = Reader::from_str(xml);
        reader.config_mut().expand_empty_elements = true;
        let mut open = Vec::new();
        let mut depth = 0usize;
        let mut paragraph = false;
        let mut in_marker = false;
        loop {
            match reader.read_event().map_err(|_| BAD)? {
                Event::Start(e) if !in_marker => {
                    let qname = e.name();
                    let local = local_name_bytes(qname.as_ref());
                    if matches!(local, b"bookmarkStart" | b"bookmarkEnd") {
                        let mark = marker(&e)?;
                        // A mark may end immediately after a paragraph.
                        // It cannot start at body level or inside a run,
                        // property list, table cell or other nested story.
                        if !(depth == 1 && paragraph || depth == 0 && mark.name.is_none()) {
                            return Err(BAD.into());
                        }
                        if let Some(name) = mark.name {
                            if !self.ids.insert(mark.number) || !self.names.insert(name) {
                                return Err(BAD.into());
                            }
                            open.push(mark.spelling);
                        } else if open.pop() != Some(mark.spelling) {
                            return Err(BAD.into());
                        }
                        in_marker = true;
                    } else if depth == 0 {
                        paragraph = qname.as_ref() == b"w:p";
                        if paragraph
                            && e.attributes()
                                .any(|a| !a.is_ok_and(|a| a.key.as_ref() != b"xmlns:w"))
                        {
                            return Err(BAD.into());
                        }
                    }
                    depth += 1;
                }
                Event::End(_) => {
                    depth = depth.checked_sub(1).ok_or(BAD)?;
                    in_marker = false;
                }
                Event::Text(_) if !in_marker => {}
                Event::Eof if depth == 0 && open.is_empty() => return Ok(()),
                _ => return Err(BAD.into()),
            }
        }
    }
}

pub(super) fn validate(prefix: &str, suffix: &str) -> Result<(), String> {
    // Check complete field instructions, including codes split across runs.
    // The separate closed body and story grammars exclude other link types.
    let edges = [prefix, suffix];
    if edges
        .iter()
        .any(|xml| xml.contains("fld") || xml.contains("instrText") || xml.contains("hyperlink"))
    {
        let scan = scan_retained_refs(edges);
        if scan.has_uncertain_fields || !scan.referenced_names_lower.is_empty() {
            return Err("原生固定区的书签引用无法安全保留".into());
        }
    }
    let mut inventory = Inventory::default();
    for xml in edges {
        if xml.contains("bookmark") {
            inventory.edge(xml)?;
        }
    }
    Ok(())
}
