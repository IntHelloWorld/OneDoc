//! Validate the emitted picture host and follow its own relationship back
//! to the checked raster. Two occurrences can have identical source bytes.
use super::super::vml_picture::points;
use crate::common::zip_guard::resolve_ooxml_target;
use crate::models::{PictureLayout, PictureWrap};
use crate::ooxml::spec::REL_IMAGE;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[cfg(test)]
mod tests;

const INVALID: &str = "图片、定位信息或媒体关系未保留";

fn attribute(tag: &BytesStart<'_>, key: &str) -> Result<String, String> {
    tag.try_get_attribute(key)
        .map_err(|e| e.to_string())?
        .ok_or(INVALID)?
        .unescape_value()
        .map(|v| v.into_owned())
        .map_err(|e| e.to_string())
}

fn picture_id(host: &str, layout: Option<&PictureLayout>) -> Result<String, String> {
    let legacy = layout.is_some_and(|l| l.legacy_vml == Some(true));
    let anchor = layout.and_then(|l| l.anchor);
    // Check the exact sequence of placement and media tags, excluding
    // unrelated run formatting, crop effects and injected preview markers.
    let expected: &[&str] = match (legacy, anchor.map(|a| a.wrap)) {
        (true, None) => &["w:pict", "v:shape", "v:imagedata"],
        (true, Some(PictureWrap::TopAndBottom)) => {
            &["w:pict", "v:shape", "v:imagedata", "w10:wrap"]
        }
        (true, Some(PictureWrap::None)) => return Err(INVALID.into()),
        (false, None) => &["w:drawing", "wp:inline", "a:blip"],
        (false, Some(PictureWrap::TopAndBottom)) => &[
            "w:drawing",
            "wp:anchor",
            "wp:positionH",
            "wp:positionV",
            "wp:wrapTopAndBottom",
            "a:blip",
        ],
        (false, Some(PictureWrap::None)) => &[
            "w:drawing",
            "wp:anchor",
            "wp:positionH",
            "wp:positionV",
            "wp:wrapNone",
            "a:blip",
        ],
    };
    let mut next = expected.iter().copied();
    let mut rid = None;
    let mut reader = Reader::from_str(host);
    loop {
        let tag = match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(tag) | Event::Empty(tag) => tag,
            Event::Eof => break,
            _ => continue,
        };
        let name = tag.name();
        let name = std::str::from_utf8(name.as_ref()).map_err(|e| e.to_string())?;
        match name {
            "v:shape" => {
                let style = attribute(&tag, "style")?;
                let has = |property: &str| style.split(';').any(|part| part == property);
                if has("position:absolute") != anchor.is_some() {
                    return Err(INVALID.into());
                }
                if let Some(a) = anchor {
                    if !has(&format!("margin-left:{}", points(a.x_emu)))
                        || !has(&format!("margin-top:{}", points(a.y_emu)))
                        || !has(&format!("z-index:{}", a.z_index))
                    {
                        return Err(INVALID.into());
                    }
                }
            }
            "w10:wrap" => {
                if attribute(&tag, "type")? != "topAndBottom" {
                    return Err(INVALID.into());
                }
            }
            "wp:anchor" => {
                if attribute(&tag, "relativeHeight")? != anchor.ok_or(INVALID)?.z_index.to_string()
                {
                    return Err(INVALID.into());
                }
            }
            "wp:positionH" | "wp:positionV" => {
                let a = anchor.ok_or(INVALID)?;
                let (base, offset) = if name == "wp:positionH" {
                    (a.horizontal.as_str(), a.x_emu)
                } else {
                    (a.vertical.as_str(), a.y_emu)
                };
                let Event::Start(pos) = reader.read_event().map_err(|e| e.to_string())? else {
                    return Err(INVALID.into());
                };
                if attribute(&tag, "relativeFrom")? != base
                    || pos.name().as_ref() != b"wp:posOffset"
                    || reader.read_text(pos.name()).map_err(|e| e.to_string())?
                        != offset.to_string()
                {
                    return Err(INVALID.into());
                }
            }
            "v:imagedata" => rid = Some(attribute(&tag, "r:id")?),
            "a:blip" => rid = Some(attribute(&tag, "r:embed")?),
            "w:pict" | "w:drawing" | "wp:inline" | "wp:wrapNone" | "wp:wrapTopAndBottom" => {}
            _ => continue,
        }
        if next.next() != Some(name) {
            return Err(INVALID.into());
        }
    }
    if next.next().is_some() {
        return Err(INVALID.into());
    }
    rid.filter(|s| !s.is_empty()).ok_or_else(|| INVALID.into())
}

pub(super) struct PictureLinks<'a> {
    assets: &'a HashMap<String, Vec<u8>>,
    expected: HashMap<String, &'a [u8]>,
}

impl<'a> PictureLinks<'a> {
    pub(super) fn new(assets: &'a HashMap<String, Vec<u8>>) -> Self {
        Self {
            assets,
            expected: HashMap::new(),
        }
    }

    pub(super) fn record(
        &mut self,
        host: &str,
        layout: Option<&PictureLayout>,
        src: &str,
    ) -> Result<(), String> {
        let rid = picture_id(host, layout)?;
        let bytes = self.assets.get(src).ok_or(INVALID)?;
        if self.expected.insert(rid, bytes).is_some() {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub(super) fn verify(mut self, mut zip: ZipArchive<Cursor<&[u8]>>) -> Result<(), String> {
        if self.expected.is_empty() {
            return Ok(());
        }
        let mut rels = String::new();
        zip.by_name("word/_rels/document.xml.rels")
            .map_err(|e| e.to_string())?
            .read_to_string(&mut rels)
            .map_err(|e| e.to_string())?;
        let mut reader = Reader::from_str(&rels);
        let mut ids = HashSet::new();
        let mut bytes = Vec::new();
        loop {
            let tag = match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(tag) | Event::Empty(tag) if tag.name().as_ref() == b"Relationship" => {
                    tag
                }
                Event::Eof => break,
                _ => continue,
            };
            let id = attribute(&tag, "Id")?;
            let image = self.expected.remove(&id);
            if !ids.insert(id) {
                return Err(INVALID.into());
            }
            let Some(image) = image else {
                continue;
            };
            if attribute(&tag, "Type")? != REL_IMAGE
                || tag
                    .try_get_attribute("TargetMode")
                    .map_err(|e| e.to_string())?
                    .is_some()
            {
                return Err(INVALID.into());
            }
            let path = resolve_ooxml_target("word", &attribute(&tag, "Target")?)
                .filter(|path| path.starts_with("word/media/"))
                .ok_or(INVALID)?;
            bytes.clear();
            zip.by_name(&path)
                .map_err(|e| e.to_string())?
                .take(image.len() as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes != image {
                return Err(INVALID.into());
            }
        }
        if !self.expected.is_empty() {
            return Err(INVALID.into());
        }
        Ok(())
    }
}
