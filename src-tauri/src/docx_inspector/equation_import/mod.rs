//! Import a narrow inert MathType object shape as an editable native run.
//! Display bytes never become part of the document model.
mod parts;
#[cfg(test)]
mod tests;

use super::inline_loss::{classify, Kind};
use super::legacy_equation;
use crate::models::TextRun;
use crate::ooxml::package::DocxPackage;
use crate::ooxml::spec::{R_NS, W_NS};
use parts::{valid_id, Parts};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;

const VML_NS: &[u8] = b"urn:schemas-microsoft-com:vml";
const OFFICE_NS: &[u8] = b"urn:schemas-microsoft-com:office:office";
const WORD_VML_NS: &[u8] = b"urn:schemas-microsoft-com:office:word";

struct Binding {
    shape: String,
    display_id: String,
    object_id: String,
}

#[derive(Default)]
struct Wrapper {
    shape: Option<String>,
    display_id: Option<String>,
    object_id: Option<String>,
}

fn plain(e: &BytesStart<'_>, key: &str) -> Option<String> {
    let a = e.try_get_attribute(key).ok()??;
    let text = a.unescape_value().ok()?;
    valid_id(&text).then(|| text.into_owned())
}

fn relationship(reader: &NsReader<&[u8]>, e: &BytesStart<'_>) -> Result<Option<String>, ()> {
    let mut id = None;
    for (i, a) in e.attributes().enumerate() {
        if i >= 48 {
            return Err(());
        }
        let a = a.map_err(|_| ())?;
        let (ns, local) = reader.resolve_attribute(a.key);
        if ns == ResolveResult::Bound(Namespace(R_NS.as_bytes())) {
            if local.as_ref() != b"id" || id.is_some() {
                return Err(());
            }
            let value = a.unescape_value().map_err(|_| ())?;
            if !valid_id(&value) {
                return Err(());
            }
            id = Some(value.into_owned());
        } else if matches!(
            local.as_ref(),
            b"src" | b"href" | b"link" | b"TargetMode" | b"codebase" | b"relid"
        ) {
            return Err(());
        }
    }
    Ok(id)
}

impl Wrapper {
    fn element(
        &mut self,
        reader: &NsReader<&[u8]>,
        e: &BytesStart<'_>,
        depth: usize,
    ) -> Option<()> {
        let ResolveResult::Bound(Namespace(ns)) = reader.resolve_element(e.name()).0 else {
            return None;
        };
        let link = relationship(reader, e).ok()?;
        if link.is_some() && !matches!(e.local_name().as_ref(), b"OLEObject" | b"imagedata") {
            return None;
        }
        match (depth, ns, e.local_name().as_ref()) {
            (1, VML_NS, b"shape") if self.shape.is_none() => {
                self.shape = Some(plain(e, "id")?);
            }
            (2, VML_NS, b"imagedata") if self.display_id.is_none() && self.object_id.is_none() => {
                self.display_id = Some(link?);
            }
            (2, VML_NS, b"fill" | b"stroke" | b"path")
            | (2, OFFICE_NS, b"lock")
            | (2, WORD_VML_NS, b"wrap" | b"anchorlock")
                if self.object_id.is_none() => {}
            (1, OFFICE_NS, b"OLEObject")
                if self.object_id.is_none() && self.display_id.is_some() =>
            {
                if plain(e, "Type")? != "Embed"
                    || !plain(e, "ProgID")?.eq_ignore_ascii_case("Equation.DSMT4")
                    || plain(e, "ShapeID")? != *self.shape.as_ref()?
                {
                    return None;
                }
                if e.try_get_attribute("DrawAspect").ok()?.is_some()
                    && plain(e, "DrawAspect")? != "Content"
                {
                    return None;
                }
                self.object_id = Some(link?);
            }
            (2, OFFICE_NS, b"LockedField") if self.object_id.is_some() => {}
            _ => return None,
        }
        Some(())
    }

    fn bind(self) -> Option<Binding> {
        Some(Binding {
            shape: self.shape?,
            display_id: self.display_id?,
            object_id: self.object_id?,
        })
    }
}

pub(super) struct EquationImport<'a> {
    package: &'a mut DocxPackage,
    parts: Option<Parts>,
    remaining: usize,
    body_run: [bool; 4],
}

impl<'a> EquationImport<'a> {
    pub(super) fn new(
        package: &'a mut DocxPackage,
        doc: &str,
        rels: Option<&str>,
    ) -> Result<Self, String> {
        let parts = match rels {
            Some(rels) if doc.contains("OLEObject") && package.has_unique_object_inventory() => {
                package
                    .read_xml("[Content_Types].xml")?
                    .and_then(|types| Parts::parse(doc, rels, &types))
            }
            _ => None,
        };
        Ok(Self {
            package,
            parts,
            remaining: 128,
            body_run: [false; 4],
        })
    }

    pub(super) fn enter(
        &mut self,
        reader: &NsReader<&[u8]>,
        e: &BytesStart<'_>,
        depth: usize,
        local: &str,
    ) {
        if depth < self.body_run.len() {
            self.body_run[depth] = local == ["document", "body", "p", "r"][depth]
                && reader.resolve_element(e.name()).0
                    == ResolveResult::Bound(Namespace(W_NS.as_bytes()));
        }
    }

    fn convert(&mut self, binding: &Binding) -> Option<TextRun> {
        let (object, display) = self.parts.as_ref()?.bind(binding)?;
        self.remaining = self.remaining.checked_sub(1)?;
        let bytes = self.package.read_equation_container(
            object,
            display,
            legacy_equation::MAX_CONTAINER_BYTES,
        )?;
        // Any unsupported container or expression is surfaced by the caller as
        // a location-specific loss, never passed through or made executable.
        let source = legacy_equation::decode(&bytes).ok()?;
        TextRun::equation(source).ok()
    }

    /// Consume the full wrapper, including unsupported data. The descendant
    /// preview and any unexpected nested markup cannot create ordinary runs.
    pub(super) fn read(
        &mut self,
        reader: &mut NsReader<&[u8]>,
        start: u64,
        wrapper: &BytesStart<'_>,
        eligible: bool,
    ) -> Result<Result<TextRun, Kind>, String> {
        let mut candidate = (eligible
            && self.body_run.iter().all(|&b| b)
            && self.parts.is_some()
            && matches!(relationship(reader, wrapper), Ok(None)))
        .then(Wrapper::default);
        let mut kind = None;
        let mut depth = 1usize;
        let mut count = 0;
        let mut locked_field = false;
        loop {
            let event = reader
                .read_event()
                .map_err(|e| format!("对象 XML 无效: {e}"))?;
            if reader.buffer_position() - start > 64 * 1024 || count > 128 {
                candidate = None;
            }
            match event {
                Event::Start(ref e) | Event::Empty(ref e) => {
                    count += 1;
                    if kind.is_none() {
                        let raw = e.local_name();
                        let local =
                            std::str::from_utf8(raw.as_ref()).map_err(|_| "对象元素名称无效")?;
                        kind = classify(reader, e, local)?;
                    }
                    if let Some(wrapper) = &mut candidate {
                        if wrapper.element(reader, e, depth).is_none() {
                            candidate = None;
                        }
                    }
                    if matches!(event, Event::Start(_)) {
                        locked_field = e.local_name().as_ref() == b"LockedField";
                        depth += 1;
                    }
                }
                Event::Text(t)
                    if t.iter().all(u8::is_ascii_whitespace)
                        || (locked_field && matches!(&t[..], b"false" | b"true" | b"1" | b"0")) => {
                }
                Event::End(_) => {
                    locked_field = false;
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                Event::Comment(_) => {}
                Event::Eof => return Err("对象 XML 未闭合".into()),
                _ => candidate = None,
            }
        }
        Ok(candidate
            .and_then(Wrapper::bind)
            .and_then(|b| self.convert(&b))
            .ok_or(kind.unwrap_or(Kind::EmbeddedObject)))
    }
}
