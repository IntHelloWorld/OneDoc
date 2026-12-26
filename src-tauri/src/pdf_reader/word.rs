//! Word pagination observations are evidence for a specific compilation.
//! Keep each destination occurrence. The ordinary reader's best-effort
//! first-match bookmark map would hide conflicting or duplicated targets.
use super::{decode_pdf_string_or_name, decode_pdf_text_string, resolve_explicit_dest_page};
use lopdf::{Dictionary, Document, Object, ObjectId};
use std::collections::{BTreeSet, HashMap, HashSet};

#[cfg(test)]
mod tests;

const INVALID: &str = "Word 返回的 PDF 页面或目录定位信息不完整";
type Named = HashMap<String, Vec<usize>>;

pub(crate) struct Observation {
    pub pages: usize,
    pub destinations: Vec<(String, usize)>,
    pub link_counts: HashMap<usize, usize>,
}

struct Reader<'a> {
    doc: &'a Document,
    pages: HashMap<ObjectId, usize>,
    required: &'a BTreeSet<&'a str>,
    seen: HashSet<ObjectId>,
    named: Named,
    referenced: HashSet<String>,
    targets: Vec<(String, usize)>,
}

impl<'pdf> Reader<'pdf> {
    fn record(&mut self, name: String, dest: &Object) -> Result<(), String> {
        let page = resolve_explicit_dest_page(self.doc, dest, &self.pages).ok_or(INVALID)?;
        self.named.entry(name.clone()).or_default().push(page);
        let key = name.to_ascii_lowercase();
        if self.required.contains(key.as_str()) {
            self.targets.push((key, page));
        }
        Ok(())
    }

    fn names(&mut self, node: &Object, depth: usize) -> Result<(), String> {
        let (id, resolved) = self.doc.dereference(node).map_err(|_| INVALID)?;
        if depth > 64 || id.is_some_and(|id| !self.seen.insert(id)) {
            return Err(INVALID.into());
        }
        let tree = resolved.as_dict().map_err(|_| INVALID)?;
        match (tree.get(b"Names"), tree.get(b"Kids")) {
            (Ok(pairs), Err(_)) => {
                let (_, Object::Array(entries)) =
                    self.doc.dereference(pairs).map_err(|_| INVALID)?
                else {
                    return Err(INVALID.into());
                };
                let mut pairs = entries.chunks_exact(2);
                for pair in pairs.by_ref() {
                    let name = decode_pdf_string_or_name(self.doc, &pair[0]).ok_or(INVALID)?;
                    self.record(name, &pair[1])?;
                }
                if !pairs.remainder().is_empty() {
                    return Err(INVALID.into());
                }
            }
            (Err(_), Ok(children)) => {
                let (_, Object::Array(kids)) =
                    self.doc.dereference(children).map_err(|_| INVALID)?
                else {
                    return Err(INVALID.into());
                };
                for child in kids {
                    self.names(child, depth + 1)?;
                }
            }
            _ => return Err(INVALID.into()),
        }
        Ok(())
    }

    fn outlines(&mut self, mut item: Option<&'pdf Object>, depth: usize) -> Result<(), String> {
        while let Some(obj) = item {
            let id = obj.as_reference().map_err(|_| INVALID)?;
            if depth > 64 || !self.seen.insert(id) {
                return Err(INVALID.into());
            }
            let entry = self.doc.get_dictionary(id).map_err(|_| INVALID)?;
            let title = entry
                .get(b"Title")
                .ok()
                .and_then(|o| decode_pdf_string_or_name(self.doc, o))
                .ok_or(INVALID)?
                .to_ascii_lowercase();
            if self.required.contains(title.as_str()) {
                let dest = match (entry.get(b"Dest"), entry.get(b"A")) {
                    (Ok(dest), Err(_)) => dest,
                    (Err(_), Ok(action)) => {
                        let dict = self.dictionary(action)?;
                        if dict.get(b"S").and_then(Object::as_name).ok() != Some(b"GoTo") {
                            return Err(INVALID.into());
                        }
                        dict.get(b"D").map_err(|_| INVALID)?
                    }
                    _ => return Err(INVALID.into()),
                };
                if let Some(name) = decode_pdf_string_or_name(self.doc, dest) {
                    let [page] = self.named.get(&name).ok_or(INVALID)?.as_slice() else {
                        return Err(INVALID.into());
                    };
                    // One reference may point to its own definition. Any
                    // further outline occurrence is a duplicate observation.
                    if !title.eq_ignore_ascii_case(&name) || !self.referenced.insert(title.clone())
                    {
                        self.targets.push((title, *page));
                    }
                } else {
                    let page =
                        resolve_explicit_dest_page(self.doc, dest, &self.pages).ok_or(INVALID)?;
                    self.targets.push((title, page));
                }
            }
            self.outlines(entry.get(b"First").ok(), depth + 1)?;
            item = entry.get(b"Next").ok();
        }
        Ok(())
    }

    fn link_page(&self, link: &Dictionary) -> Result<Option<usize>, String> {
        if link
            .get(b"Subtype")
            .and_then(Object::as_name)
            .map_err(|_| INVALID)?
            != b"Link"
        {
            return Ok(None);
        }
        let target = match (link.get(b"Dest"), link.get(b"A")) {
            (Ok(dest), Err(_)) => dest,
            (Err(_), Ok(action)) => {
                let dict = self.dictionary(action)?;
                if dict
                    .get(b"S")
                    .and_then(Object::as_name)
                    .map_err(|_| INVALID)?
                    != b"GoTo"
                {
                    return Ok(None);
                }
                dict.get(b"D").map_err(|_| INVALID)?
            }
            _ => return Err(INVALID.into()),
        };
        if let Some(name) = decode_pdf_string_or_name(self.doc, target) {
            let [page] = self.named.get(&name).ok_or(INVALID)?.as_slice() else {
                return Err(INVALID.into());
            };
            return Ok(Some(*page));
        }
        let page = resolve_explicit_dest_page(self.doc, target, &self.pages).ok_or(INVALID)?;
        Ok(Some(page))
    }

    fn inspect_pages(&self) -> Result<HashMap<usize, usize>, String> {
        let mut any_content = false;
        let mut counts = HashMap::new();
        for id in self.pages.keys() {
            let page = self.doc.get_dictionary(*id).map_err(|_| INVALID)?;
            if let Ok(contents) = page.get(b"Contents") {
                let (_, content) = self.doc.dereference(contents).map_err(|_| INVALID)?;
                let streams = match content {
                    Object::Array(items) => items.as_slice(),
                    object => std::slice::from_ref(object),
                };
                for item in streams {
                    let (_, Object::Stream(stream)) =
                        self.doc.dereference(item).map_err(|_| INVALID)?
                    else {
                        return Err(INVALID.into());
                    };
                    any_content |= !stream.content.trim_ascii().is_empty();
                }
            }
            if !self.required.is_empty() {
                if let Ok(annotations) = page.get(b"Annots") {
                    let (_, Object::Array(items)) =
                        self.doc.dereference(annotations).map_err(|_| INVALID)?
                    else {
                        return Err(INVALID.into());
                    };
                    for item in items {
                        if let Some(number) = self.link_page(self.dictionary(item)?)? {
                            *counts.entry(number).or_default() += 1;
                        }
                    }
                }
            }
        }
        // A section break may produce a blank page. A writing instance
        // with fixed material cannot produce a completely blank document.
        if !any_content {
            return Err(INVALID.into());
        }
        Ok(counts)
    }

    fn dictionary<'a>(&'a self, obj: &'a Object) -> Result<&'a Dictionary, String> {
        self.doc
            .dereference(obj)
            .and_then(|(_, o)| o.as_dict())
            .map_err(|_| INVALID.into())
    }
}

pub(crate) fn observe(bytes: &[u8], required: &BTreeSet<&str>) -> Result<Observation, String> {
    if !bytes.starts_with(b"%PDF-") || !bytes.trim_ascii_end().ends_with(b"%%EOF") {
        return Err(INVALID.into());
    }
    let doc = Document::load_mem(bytes).map_err(|_| INVALID)?;
    if doc.is_encrypted() {
        return Err(INVALID.into());
    }
    let catalog = doc.catalog().map_err(|_| INVALID)?;
    let pages = doc.get_pages();
    let count = pages.len();
    let page_map: HashMap<_, _> = pages.into_iter().map(|(i, id)| (id, i as usize)).collect();
    let declared = catalog
        .get(b"Pages")
        .and_then(|o| doc.dereference(o))
        .and_then(|(_, o)| o.as_dict())
        .and_then(|d| d.get(b"Count"))
        .and_then(Object::as_i64)
        .map_err(|_| INVALID)?;
    if count == 0 || declared != count as i64 || count != page_map.len() {
        return Err(INVALID.into());
    }
    let mut reader = Reader {
        doc: &doc,
        pages: page_map,
        required,
        seen: HashSet::new(),
        named: HashMap::new(),
        referenced: HashSet::new(),
        targets: vec![],
    };
    if !required.is_empty() {
        if let Ok(obj) = catalog.get(b"Dests") {
            let (_, Object::Dictionary(dests)) = doc.dereference(obj).map_err(|_| INVALID)? else {
                return Err(INVALID.into());
            };
            for (k, dest) in dests.iter() {
                reader.record(decode_pdf_text_string(k), dest)?;
            }
        }
        if let Ok(obj) = catalog.get(b"Names") {
            let (_, Object::Dictionary(names)) = doc.dereference(obj).map_err(|_| INVALID)? else {
                return Err(INVALID.into());
            };
            if let Ok(tree) = names.get(b"Dests") {
                reader.names(tree, 0)?;
            }
        }
        if let Ok(obj) = catalog.get(b"Outlines") {
            let (_, Object::Dictionary(entries)) = doc.dereference(obj).map_err(|_| INVALID)?
            else {
                return Err(INVALID.into());
            };
            reader.outlines(entries.get(b"First").ok(), 0)?;
        }
    }
    Ok(Observation {
        pages: count,
        link_counts: reader.inspect_pages()?,
        destinations: reader.targets,
    })
}
