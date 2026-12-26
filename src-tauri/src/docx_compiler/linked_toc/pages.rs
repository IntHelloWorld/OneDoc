//! Keep page hints numeric. After section assembly, each generated PAGEREF
//! takes the numbering format at its target, even across a continuous section.
use super::{fixed::attribute, LinkedToc};
use crate::docx_compiler::bookmarks::{apply_byte_edits, ByteEdit};
use crate::docx_compiler::toc_origin::{LinkedPage, PageFormat};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;

const BAD_CACHE: &str = "目录页码缓存与目标不匹配";

fn roman(mut value: usize, lowercase: bool) -> Result<String, String> {
    if !(1..=3999).contains(&value) {
        return Err("罗马数字页码仅支持 1 至 3999".into());
    }
    let mut out = String::new();
    for (unit, token) in [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ] {
        while value >= unit {
            out.push_str(token);
            value -= unit;
        }
    }
    if lowercase {
        out.make_ascii_lowercase();
    }
    Ok(out)
}

impl LinkedPage {
    pub(crate) fn printed_label(&self, value: usize) -> Result<String, String> {
        match self.format {
            PageFormat::LowerRoman => roman(value, true),
            PageFormat::UpperRoman => roman(value, false),
            PageFormat::Decimal => Ok(value.to_string()),
            PageFormat::Unsupported => Err(BAD_CACHE.into()),
        }
    }
}

impl LinkedToc {
    pub(super) fn format_page_labels(
        &self,
        xml: Vec<u8>,
        pages: &[LinkedPage],
    ) -> Result<Vec<u8>, String> {
        if pages.iter().all(|p| p.format == PageFormat::Decimal) {
            return Ok(xml);
        }
        let mut pending = HashMap::new();
        for (page, row) in pages.iter().zip(&self.rows) {
            let lower = match page.format {
                PageFormat::UpperRoman => false,
                PageFormat::LowerRoman => true,
                PageFormat::Decimal => continue,
                PageFormat::Unsupported => return Err("目录页码格式不受支持".into()),
            };
            let count = self.references_at_level[usize::from(row.level - 1)];
            pending.insert(page.destination.as_str(), (lower, count));
        }

        // Only modify a generated hyperlink's numeric field result. An extra
        // reference, mismatched instruction or missing result is an error.
        let mut edits = Vec::new();
        let mut reader = Reader::from_str(std::str::from_utf8(&xml).map_err(|e| e.to_string())?);
        loop {
            let link = match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(e) if e.name().as_ref() == b"w:hyperlink" => e,
                Event::Eof => break,
                _ => continue,
            };
            let Some(anchor) = attribute(&link, "w:anchor")? else {
                continue;
            };
            let Some((lower, count)) = pending.get_mut(anchor.as_str()) else {
                continue;
            };
            *count = count.checked_sub(1).ok_or(BAD_CACHE)?;
            let mut instruction = false;
            let mut separate = false;
            let mut edited = false;
            loop {
                match reader.read_event().map_err(|e| e.to_string())? {
                    Event::Start(e) if e.name().as_ref() == b"w:instrText" => {
                        let code = reader.read_text(e.name()).map_err(|e| e.to_string())?;
                        if instruction || code != format!(" PAGEREF {anchor} \\h ") {
                            return Err(BAD_CACHE.into());
                        }
                        instruction = true;
                    }
                    Event::Empty(e) if instruction && e.name().as_ref() == b"w:fldChar" => {
                        if attribute(&e, "w:fldCharType")?.as_deref() == Some("separate") {
                            separate = true;
                        }
                    }
                    Event::Start(e) if separate && e.name().as_ref() == b"w:t" => {
                        if edited {
                            return Err(BAD_CACHE.into());
                        }
                        let pos = reader.buffer_position() as usize;
                        let raw = reader.read_text(e.name()).map_err(|e| e.to_string())?;
                        let number = raw.parse().map_err(|_| BAD_CACHE)?;
                        edits.push(ByteEdit {
                            pos,
                            delete_len: raw.len(),
                            insert: roman(number, *lower)?,
                        });
                        edited = true;
                    }
                    Event::End(e) if e.name() == link.name() && edited => break,
                    Event::Start(e) if e.name() == link.name() => return Err(BAD_CACHE.into()),
                    Event::End(e) if e.name() == link.name() => return Err(BAD_CACHE.into()),
                    Event::Eof => return Err(BAD_CACHE.into()),
                    _ => {}
                }
            }
        }
        if pending.values().any(|(_, n)| *n != 0) {
            return Err(BAD_CACHE.into());
        }
        apply_byte_edits(&xml, edits)
    }
}
