//! Direct Word input owns an ordered set of section stories. A missing slot
//! follows the previous section. Do not materialize that link as a new owner,
//! or remove explicit first/even slots when they are currently inactive.
use super::body_sanitize::{sanitize_story_xml, StorySanitizeContext, REL_NS};
use super::package::W_NS;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::{NsReader, Reader};
use std::collections::{BTreeMap, HashSet};

pub(super) const INVALID: &str = "页眉、页脚或其资源的引用缺失、重复或类型不符";
const INVALID_SECTION: &str = "Word 分节属性或页眉页脚引用的位置无效";
type Slots = BTreeMap<(&'static str, String), String>;

#[derive(Default)]
pub(super) struct DirectSections {
    // One-based body child and explicit declarations, including empty maps.
    pub(super) inline: Vec<(usize, Slots)>,
}

fn register(
    slots: &mut Slots,
    e: &BytesStart<'_>,
    reader: Option<&NsReader<&[u8]>>,
) -> Result<(), String> {
    let kind = match e.local_name().as_ref() {
        b"headerReference" => "header",
        b"footerReference" => "footer",
        _ => return Ok(()),
    };
    let mut variant = None;
    let mut id = None;
    for attr in e.attributes() {
        let attr = attr.map_err(|e| e.to_string())?;
        if attr.key.as_namespace_binding().is_some() {
            continue;
        }
        let (slot, expected) = match attr.key.local_name().as_ref() {
            b"type" => (&mut variant, W_NS.as_bytes()),
            b"id" => (&mut id, REL_NS.as_bytes()),
            _ => continue,
        };
        if slot.is_some()
            || reader.is_some_and(|r| {
                r.resolve_attribute(attr.key).0 != ResolveResult::Bound(Namespace(expected))
            })
        {
            return Err(INVALID.into());
        }
        *slot = Some(
            std::str::from_utf8(&attr.value)
                .map_err(|_| INVALID)?
                .to_owned(),
        );
    }
    let variant = variant.ok_or(INVALID)?;
    let id = id.ok_or(INVALID)?;
    if !matches!(variant.as_str(), "default" | "first" | "even")
        || id.trim().is_empty()
        || slots.insert((kind, variant), id).is_some()
    {
        return Err(INVALID.into());
    }
    Ok(())
}

/// Isolated shell fragments have already lost the document's namespace context.
pub(super) fn slots(xml: &str) -> Result<Slots, String> {
    let mut result = Slots::new();
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) => register(&mut result, &e, None)?,
            Event::Eof => return Ok(result),
            _ => {}
        }
    }
}

#[derive(PartialEq, Eq)]
enum Node {
    Document,
    Body,
    Paragraph,
    Properties,
    Section,
    Reference,
    Other,
}

impl DirectSections {
    /// Check placement against the actual document tree before the generic
    /// StyleOnly path can prune relationships belonging to earlier sections.
    pub(super) fn collect(
        &mut self,
        xml: &str,
        ctx: &StorySanitizeContext<'_>,
        shell_section: &str,
        referenced: &mut HashSet<String>,
    ) -> Result<(), String> {
        use Node::*;
        let mut reader = NsReader::from_str(xml);
        reader.config_mut().expand_empty_elements = true;
        let mut path = Vec::new();
        let mut start = 0;
        let mut child = 0;
        let mut document_seen = false;
        let mut body_seen = false;
        let mut properties_seen = false;
        let mut terminal = None;
        let mut declarations = Slots::new();
        loop {
            let offset = reader.buffer_position() as usize;
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(e) => {
                    let (ns, name) = reader.resolve_element(e.name());
                    let word = ns == ResolveResult::Bound(Namespace(W_NS.as_bytes()));
                    if path == [Document, Body] {
                        if terminal.is_some() {
                            return Err(INVALID_SECTION.into());
                        }
                        // A sliced paragraph loses its ancestor declarations. Verify
                        // its Word binding here, before any direct rule is read.
                        if e.name().as_ref() == b"w:p" && !word {
                            return Err("无法核对正文段落的 Word 命名空间".into());
                        }
                        child += 1;
                        properties_seen = false;
                    }
                    if path.last() == Some(&Reference) {
                        return Err(INVALID_SECTION.into());
                    }
                    let node = match name.as_ref() {
                        b"document" => {
                            if !word || !path.is_empty() || document_seen {
                                return Err(INVALID_SECTION.into());
                            }
                            document_seen = true;
                            Document
                        }
                        _ if path.is_empty() => return Err(INVALID_SECTION.into()),
                        b"body" => {
                            if !word || path != [Document] || body_seen {
                                return Err(INVALID_SECTION.into());
                            }
                            body_seen = true;
                            Body
                        }
                        b"p" if word => Paragraph,
                        b"pPr" if word && path == [Document, Body, Paragraph] => {
                            if properties_seen {
                                return Err(INVALID_SECTION.into());
                            }
                            properties_seen = true;
                            Properties
                        }
                        b"sectPr" => {
                            let inline = path == [Document, Body, Paragraph, Properties]
                                && self.inline.last().is_none_or(|(i, _)| *i != child);
                            if !word || (path != [Document, Body] && !inline) {
                                return Err(INVALID_SECTION.into());
                            }
                            start = offset;
                            Section
                        }
                        b"headerReference" | b"footerReference" => {
                            if !word || path.last() != Some(&Section) {
                                return Err(INVALID_SECTION.into());
                            }
                            register(&mut declarations, &e, Some(&reader))?;
                            Reference
                        }
                        _ => Other,
                    };
                    path.push(node);
                }
                Event::End(_) => {
                    if path.pop() == Some(Section) {
                        let explicit = std::mem::take(&mut declarations);
                        if path == [Document, Body] {
                            terminal = Some(explicit);
                        } else {
                            let raw = &xml[start..reader.buffer_position() as usize];
                            let clean =
                                sanitize_story_xml(raw, ctx, &mut Vec::new(), &mut Vec::new())?;
                            if slots(&clean)? != explicit {
                                return Err(INVALID.into());
                            }
                            referenced.extend(explicit.values().cloned());
                            self.inline.push((child, explicit));
                        }
                    }
                }
                Event::Text(t)
                    if matches!(
                        path.last(),
                        None | Some(Document | Body | Reference | Section | Properties)
                    ) && !t.iter().all(u8::is_ascii_whitespace) =>
                {
                    return Err(INVALID_SECTION.into())
                }
                Event::CData(_) | Event::DocType(_) => return Err(INVALID_SECTION.into()),
                Event::Eof => break,
                _ => {}
            }
        }
        // StyleOnly selects the last inline section when the source omits
        // a terminal sectPr. Its references must still match after sanitizing.
        let expected = terminal
            .as_ref()
            .or_else(|| self.inline.last().map(|(_, s)| s));
        let retained = slots(shell_section)?;
        if !path.is_empty()
            || !body_seen
            || expected.map_or(!retained.is_empty(), |s| *s != retained)
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}
