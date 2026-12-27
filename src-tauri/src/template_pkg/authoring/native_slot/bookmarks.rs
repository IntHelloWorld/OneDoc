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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Legacy,
    Contents,
    Highlight,
    BodyPoint,
    LinkLabel,
    Named,
}

struct Marker {
    number: u32,
    spelling: String,
    name: Option<(String, Kind)>,
}

fn digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit())
}

// Recognize automatic navigation marks separately from passive user IDs.
// A short free-form label or a reserved OneDoc destination is not a user ID.
fn navigation_name(name: &str) -> Option<Kind> {
    if name.chars().count() > 40 {
        return None;
    }
    if name == "_GoBack" || name.strip_prefix("_Hlk").is_some_and(digits) {
        return Some(Kind::Legacy);
    }
    for (prefix, kind) in [("_Toc", Kind::Contents), ("_Hlt", Kind::Highlight)] {
        if let Some(n) = name.strip_prefix(prefix) {
            return ((8..=10).contains(&n.len()) && digits(n) && n.parse::<u32>().is_ok())
                .then_some(kind);
        }
    }
    if let Some(n) = name.strip_prefix('_') {
        return digits(n).then_some(Kind::BodyPoint);
    }
    // This is an unreferenced bookmark label only. It grants no permission
    // for relationships, OLE elements or embedded parts.
    if let Some(n) = name.strip_prefix("OLE_LINK") {
        return digits(n).then_some(Kind::LinkLabel);
    }
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("od") || lower.starts_with("ole_link") {
        return None;
    }
    let letter = |c: char| c.is_ascii_alphabetic() || ('\u{4e00}'..='\u{9fff}').contains(&c);
    let mut chars = name.chars();
    if !letter(chars.next()?) {
        return None;
    }
    let mut qualified = false;
    for c in chars {
        if !letter(c) && !c.is_ascii_digit() && c != '_' {
            return None;
        }
        qualified |= c.is_ascii_digit() || c.is_ascii_uppercase() || c == '_';
    }
    qualified.then_some(Kind::Named)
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
            b"w:name" if start => {
                name = Some((value.to_owned(), navigation_name(value).ok_or(BAD)?))
            }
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Node {
    Paragraph,
    Table,
    Row,
    Cell,
    Marker,
    Other,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Host {
    Body,
    Paragraph,
    Cell,
}

fn host(path: &[Node]) -> Result<Host, String> {
    match path {
        [] => Ok(Host::Body),
        [Node::Paragraph] => Ok(Host::Paragraph),
        [Node::Table, Node::Row, Node::Cell, Node::Paragraph] => Ok(Host::Cell),
        _ => Err(BAD.into()),
    }
}

struct Active {
    spelling: String,
    kind: Kind,
    host: Host,
    paragraph: usize,
    position: usize,
}

impl Active {
    fn permits_end(&self, host: Host, paragraph: usize, position: usize) -> bool {
        let same_paragraph = self.host == host && self.paragraph == paragraph;
        match self.kind {
            Kind::Legacy | Kind::Contents => host != Host::Cell,
            Kind::BodyPoint | Kind::Highlight => same_paragraph && self.position == position,
            Kind::LinkLabel => same_paragraph,
            Kind::Named => same_paragraph && (host == Host::Cell || self.position == position),
        }
    }

    fn shared_start(&self, other: &Self) -> bool {
        self.position == other.position
            && matches!(
                (self.kind, other.kind),
                (Kind::BodyPoint, Kind::BodyPoint)
                    | (
                        Kind::Contents | Kind::Highlight,
                        Kind::Contents | Kind::Highlight
                    )
            )
    }
}

// Word pairs by ID. A group of navigation aliases can start at the
// same insertion point and close in arbitrary order. Retain nesting for
// every other range. Bound the search even on an adversarial fragment.
fn close(
    open: &mut Vec<Active>,
    spelling: &str,
    host: Host,
    paragraph: usize,
    position: usize,
) -> Result<(), String> {
    let distance = open
        .iter()
        .rev()
        .take(64)
        .position(|m| m.spelling == spelling)
        .ok_or(BAD)?;
    let index = open.len() - 1 - distance;
    let start = &open[index];
    if !start.permits_end(host, paragraph, position)
        || open[index + 1..]
            .iter()
            .any(|other| !start.shared_start(other))
    {
        return Err(BAD.into());
    }
    open.remove(index);
    Ok(())
}

impl Inventory {
    fn edge(&mut self, xml: &str) -> Result<(), String> {
        let mut reader = Reader::from_str(xml);
        reader.config_mut().expand_empty_elements = true;
        let mut open = Vec::new();
        let mut path = Vec::new();
        let mut paragraph = 0;
        // Only adjacent zero-width markers share a position. Any other
        // opening or closing element, including a run, ends that group.
        let mut position = 0;
        loop {
            match reader.read_event().map_err(|_| BAD)? {
                Event::Start(e) if path.last() != Some(&Node::Marker) => {
                    let qname = e.name();
                    let local = local_name_bytes(qname.as_ref());
                    if matches!(local, b"bookmarkStart" | b"bookmarkEnd") {
                        let mark = marker(&e)?;
                        let host = host(&path)?;
                        if let Some((name, kind)) = mark.name {
                            let allowed = match kind {
                                Kind::BodyPoint => host == Host::Body,
                                Kind::Named => host != Host::Body,
                                Kind::Legacy
                                | Kind::Contents
                                | Kind::Highlight
                                | Kind::LinkLabel => host == Host::Paragraph,
                            };
                            if !allowed
                                || !self.ids.insert(mark.number)
                                || !self.names.insert(name.to_ascii_lowercase())
                            {
                                return Err(BAD.into());
                            }
                            open.push(Active {
                                spelling: mark.spelling,
                                kind,
                                host,
                                paragraph,
                                position,
                            });
                        } else {
                            close(&mut open, &mark.spelling, host, paragraph, position)?;
                        }
                        path.push(Node::Marker);
                    } else {
                        let node = match qname.as_ref() {
                            b"w:p" => {
                                paragraph += 1;
                                Node::Paragraph
                            }
                            b"w:tbl" => Node::Table,
                            b"w:tr" => Node::Row,
                            b"w:tc" => Node::Cell,
                            _ => Node::Other,
                        };
                        if node != Node::Other
                            && e.attributes()
                                .any(|a| !a.is_ok_and(|a| a.key.as_ref() != b"xmlns:w"))
                        {
                            return Err(BAD.into());
                        }
                        position += 1;
                        path.push(node);
                    }
                }
                Event::End(_) => {
                    if path.pop().ok_or(BAD)? != Node::Marker {
                        position += 1;
                    }
                }
                Event::Text(t) if path.last() != Some(&Node::Marker) => {
                    if !t.iter().all(u8::is_ascii_whitespace) {
                        position += 1;
                    }
                }
                Event::Eof if path.is_empty() && open.is_empty() => return Ok(()),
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
