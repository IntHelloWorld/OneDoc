use super::package::W_NS;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;

/// A direct document fill, independent of paragraph shading and theme colors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolidBackground(u32);

const INVALID: &str = "word/document.xml 中的 w:background 无效";

impl SolidBackground {
    pub(crate) fn xml(self) -> String {
        format!(r#"<w:background w:color="{:06X}"/>"#, self.0)
    }

    fn from_attrs(
        reader: &NsReader<&[u8]>,
        element: &BytesStart<'_>,
    ) -> Result<Option<Self>, String> {
        let mut color = None;
        let mut unsupported = false;
        for attr in element.attributes() {
            let attr = attr.map_err(|e| format!("{INVALID}: {e}"))?;
            if attr.key.as_namespace_binding().is_some() {
                continue;
            }
            let (ns, name) = reader.resolve_attribute(attr.key);
            if ns != ResolveResult::Bound(Namespace(W_NS.as_bytes())) || name.as_ref() != b"color" {
                // A theme fallback or an extension is not an independent solid fill.
                unsupported = true;
                continue;
            }
            if color.is_some() {
                return Err(INVALID.into());
            }
            color = Some(
                attr.unescape_value()
                    .map_err(|e| format!("{INVALID}: {e}"))?,
            );
        }
        let Some(value) = color else { return Ok(None) };
        if value == "auto" {
            return Ok(None);
        }
        if value.len() != 6 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("{INVALID}: w:color 必须为六位十六进制 RGB 或 auto"));
        }
        let rgb = u32::from_str_radix(&value, 16).map_err(|_| INVALID)?;
        Ok((!unsupported).then_some(Self(rgb)))
    }
}

/// Inspect the document root separately from the slot and its editable children.
pub(super) fn read_background(xml: &str) -> Result<Option<SolidBackground>, String> {
    if !xml.contains("background") {
        return Ok(None);
    }
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut body_seen = false;
    let mut background_seen = false;
    let mut in_background = false;
    let mut fill = None;
    loop {
        match reader.read_event().map_err(|e| format!("{INVALID}: {e}"))? {
            Event::Start(element) => {
                if depth < 2 {
                    let (ns, name) = reader.resolve_element(element.name());
                    let word = ns == ResolveResult::Bound(Namespace(W_NS.as_bytes()));
                    match (depth, word, name.as_ref()) {
                        (0, true, b"document") => {}
                        (0, _, _) => return Ok(None),
                        (1, true, b"body") => body_seen = true,
                        (1, true, b"background") => {
                            if body_seen || background_seen {
                                return Err(INVALID.into());
                            }
                            background_seen = true;
                            in_background = true;
                            fill = SolidBackground::from_attrs(&reader, &element)?;
                        }
                        _ => {}
                    }
                } else if in_background {
                    // VML, drawings and other children cannot be flattened to their fallback.
                    fill = None;
                }
                depth += 1;
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or(INVALID)?;
                if depth == 1 {
                    in_background = false;
                }
            }
            Event::Text(t)
                if in_background && depth == 2 && !t.iter().all(u8::is_ascii_whitespace) =>
            {
                return Err(INVALID.into());
            }
            Event::CData(_) if in_background && depth == 2 => return Err(INVALID.into()),
            Event::Eof if depth == 0 => return Ok(fill),
            Event::Eof | Event::DocType(_) => return Err(INVALID.into()),
            _ => {}
        }
    }
}
