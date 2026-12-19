//! Bind equation objects only to uniquely owned, internal Word parts.
use crate::ooxml::spec::{PKG_CONTENT_TYPES_NS, PKG_RELS_NS, REL_IMAGE, R_NS};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;
use std::collections::{HashMap, HashSet};

const REL_OLE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject";
const OLE_MIME: &str = "application/vnd.openxmlformats-officedocument.oleObject";
const WMF_MIME: &str = "image/x-wmf";
const MAX_ROWS: usize = 4096;

pub(super) fn valid_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}

// A single ambiguous row invalidates the equation lookup. This stricter table
// is local to object import; ordinary styles and media keep their own reader.
fn table(
    xml: &str,
    ns: &str,
    root: &[u8],
    mut row: impl FnMut(&BytesStart<'_>) -> Option<()>,
) -> Option<()> {
    if xml.len() > 2 * 1024 * 1024 {
        return None;
    }
    let mut reader = NsReader::from_str(xml);
    let mut depth = 0usize;
    let mut began = false;
    let mut count = 0;
    loop {
        let (binding, event) = reader.read_resolved_event().ok()?;
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                if binding != ResolveResult::Bound(Namespace(ns.as_bytes())) {
                    return None;
                }
                for (i, a) in e.attributes().enumerate() {
                    let a = a.ok()?;
                    if i >= 16
                        || (a.key.as_ref().contains(&b':')
                            && !a.key.as_ref().starts_with(b"xmlns:"))
                    {
                        return None;
                    }
                }
                match depth {
                    0 if !began && e.local_name().as_ref() == root => began = true,
                    1 if count < MAX_ROWS => {
                        count += 1;
                        row(e)?;
                    }
                    _ => return None,
                }
                depth += usize::from(matches!(event, Event::Start(_)));
            }
            Event::End(_) if depth > 0 => depth -= 1,
            Event::Decl(_) if !began => {}
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Comment(_) => {}
            Event::Eof if began && depth == 0 => return Some(()),
            _ => return None,
        }
    }
}

fn field(e: &BytesStart<'_>, name: &str) -> Option<String> {
    let a = e.try_get_attribute(name).ok()??;
    let s = a.unescape_value().ok()?;
    (!s.is_empty() && s.len() <= 512).then(|| s.into_owned())
}

#[derive(Default)]
struct Usage {
    seen: HashSet<String>,
    repeated: HashSet<String>,
}

impl Usage {
    fn add(&mut self, id: String) -> Option<()> {
        if !self.seen.insert(id.clone()) {
            self.repeated.insert(id);
        }
        (self.seen.len() <= MAX_ROWS).then_some(())
    }
    fn unique(&self, id: &str) -> bool {
        self.seen.contains(id) && !self.repeated.contains(id)
    }
}

pub(super) struct Parts {
    targets: HashMap<String, String>,
    shapes: Usage,
    shape_owners: Usage,
    references: Usage,
}

impl Parts {
    pub(super) fn bind(&self, equation: &super::Binding) -> Option<(&str, &str)> {
        if !self.shapes.unique(&equation.shape)
            || !self.shape_owners.unique(&equation.shape)
            || !self.references.unique(&equation.display_id)
            || !self.references.unique(&equation.object_id)
        {
            return None;
        }
        let object = self.targets.get(&equation.object_id)?;
        let display = self.targets.get(&equation.display_id)?;
        (object.starts_with("word/embeddings/") && display.starts_with("word/media/"))
            .then_some((object, display))
    }

    pub(super) fn parse(doc: &str, rels: &str, types: &str) -> Option<Self> {
        let mut declared = HashMap::new();
        table(types, PKG_CONTENT_TYPES_NS, b"Types", |e| {
            let key = match e.local_name().as_ref() {
                b"Default" => {
                    let ext = field(e, "Extension")?;
                    if !ext.bytes().all(|c| c.is_ascii_alphanumeric()) {
                        return None;
                    }
                    ext
                }
                b"Override" => {
                    let part = field(e, "PartName")?;
                    let s = part.strip_prefix('/')?;
                    if s.contains(['%', '?', '#'])
                        || crate::common::zip_guard::validate_zip_entry_path(s).is_err()
                    {
                        return None;
                    }
                    part
                }
                _ => return None,
            };
            declared
                .insert(key.to_ascii_lowercase(), field(e, "ContentType")?)
                .is_none()
                .then_some(())
        })?;
        let mut targets = HashMap::new();
        let mut ids = HashSet::new();
        let mut owners = Usage::default();
        table(rels, PKG_RELS_NS, b"Relationships", |e| {
            let id = field(e, "Id")?;
            if e.local_name().as_ref() != b"Relationship"
                || !valid_id(&id)
                || !ids.insert(id.clone())
            {
                return None;
            }
            if e.try_get_attribute("TargetMode").ok()?.is_some()
                && field(e, "TargetMode")? != "Internal"
            {
                return Some(());
            }
            let target = field(e, "Target")?;
            if target.contains(['%', '?', '#']) {
                return None;
            }
            let resolved = crate::common::zip_guard::resolve_ooxml_target("word", &target)?;
            owners.add(resolved.to_ascii_lowercase())?;
            let (prefix, ext, mime) = match field(e, "Type")?.as_str() {
                REL_OLE => ("embeddings/", "bin", OLE_MIME),
                REL_IMAGE => ("media/", "wmf", WMF_MIME),
                _ => return Some(()),
            };
            let Some((stem, extension)) =
                target.strip_prefix(prefix).and_then(|s| s.rsplit_once('.'))
            else {
                return Some(());
            };
            if extension != ext || !valid_id(stem) || stem.contains('.') {
                return Some(());
            }
            let key = format!("/{}", resolved.to_ascii_lowercase());
            let default = declared.get(ext);
            let specific = declared.get(&key);
            if (default.is_some() || specific.is_some())
                && [default, specific].into_iter().flatten().all(|s| s == mime)
            {
                targets.insert(id, resolved);
            }
            Some(())
        })?;
        targets.retain(|_, path| owners.unique(&path.to_ascii_lowercase()));
        let mut parts = Self {
            targets,
            shapes: Usage::default(),
            shape_owners: Usage::default(),
            references: Usage::default(),
        };
        let mut reader = NsReader::from_str(doc);
        loop {
            match reader.read_event().ok()? {
                Event::Start(e) | Event::Empty(e) => {
                    if e.local_name().as_ref() == b"shape"
                        && reader.resolve_element(e.name()).0
                            == ResolveResult::Bound(Namespace(super::VML_NS))
                    {
                        if let Some(id) = field(&e, "id") {
                            parts.shapes.add(id)?;
                        }
                    }
                    if e.local_name().as_ref() == b"OLEObject"
                        && reader.resolve_element(e.name()).0
                            == ResolveResult::Bound(Namespace(super::OFFICE_NS))
                    {
                        if let Some(id) = field(&e, "ShapeID") {
                            parts.shape_owners.add(id)?;
                        }
                    }
                    for (i, attr) in e.attributes().enumerate() {
                        if i >= 128 {
                            return None;
                        }
                        let a = attr.ok()?;
                        if !a.key.as_ref().contains(&b':') {
                            continue;
                        }
                        if reader.resolve_attribute(a.key).0
                            == ResolveResult::Bound(Namespace(R_NS.as_bytes()))
                        {
                            let value = a.unescape_value().ok()?;
                            if !valid_id(&value) {
                                return None;
                            }
                            parts.references.add(value.into_owned())?;
                        }
                    }
                }
                Event::Eof => return Some(parts),
                _ => {}
            }
        }
    }
}
