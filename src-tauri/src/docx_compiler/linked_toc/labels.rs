//! Compare the logical outline with the paragraph styles that actually
//! reach Word. A template's optional numbering report cannot establish that
//! an unreported heading style is free of inherited list properties.
use super::fixed::{attribute, Outline};
use super::numbering::NativeNumbers;
use super::{EmissionLedger, StyleRefContext};
use crate::docx_compiler::NativeTocPolicy;
use crate::models::{DocBlock, DocDocument};
use crate::template_pkg::SanitizedDotxShell;
use quick_xml::{events::Event, Reader};
use std::collections::{HashMap, HashSet};

const INVALID: &str = "多正文的原生标题编号与文档大纲不匹配，请检查模板的编号样式";

#[derive(Default)]
struct Heading {
    native_style: Option<String>,
    list_id: Option<u32>,
}

pub(in super::super) struct LabelCheck {
    styles: Outline,
    headings: HashMap<String, Heading>,
    active_lists: HashSet<u32>,
}

impl NativeTocPolicy<'_> {
    /// Check even the headings outside the visible contents depth and those
    /// in documents without contents. Suppressed paragraphs consume no number.
    pub(in super::super) fn check_native_labels(
        &self,
        doc: &DocDocument,
        ctx: &StyleRefContext,
        styles: &str,
        shell: &SanitizedDotxShell,
    ) -> Result<Option<LabelCheck>, String> {
        let Self::MultiBody { outline, .. } = self else {
            return Ok(None);
        };
        if outline.is_empty() {
            return Ok(None);
        }
        let styles = Outline::parse(styles)?;
        let mut numbers = NativeNumbers::new(
            ctx,
            &styles,
            shell.numbering_xml.as_deref(),
            &shell.prefix_xml,
        )?;
        let mut headings = HashMap::new();
        let mut active_lists = HashSet::new();
        let mut expected = outline.iter();
        for block in &doc.blocks {
            let DocBlock::Heading {
                id,
                level,
                text,
                numbered,
                ..
            } = block
            else {
                continue;
            };
            let entry = expected.next().ok_or(INVALID)?;
            if entry.block_id != *id || entry.level != *level {
                return Err(INVALID.into());
            }
            let mut heading = Heading::default();
            if let Some(label) = numbers.next(*level, *numbered)? {
                if label.trim_end() != entry.prefix.trim_end() || entry.text != *text {
                    return Err(INVALID.into());
                }
                let (style, list) = numbers.binding(*level).ok_or(INVALID)?;
                heading.native_style = Some(style.to_owned());
                if *numbered != Some(false) {
                    heading.list_id = Some(list);
                    active_lists.insert(list);
                }
            }
            if headings.insert(id.clone(), heading).is_some() {
                return Err(INVALID.into());
            }
        }
        if expected.next().is_some() {
            return Err(INVALID.into());
        }
        Ok(Some(LabelCheck {
            styles,
            headings,
            active_lists,
        }))
    }
}

impl LabelCheck {
    /// Resolve direct paragraph overrides before style inheritance. Include
    /// cell paragraphs, spacers and contents rows when checking list sharing.
    pub(in super::super) fn verify(
        mut self,
        xml: &[u8],
        ledger: &EmissionLedger,
    ) -> Result<(), String> {
        let mut positions = HashMap::new();
        for span in &ledger.spans {
            if span.kind == "heading" {
                let expected = self.headings.remove(&span.block_id).ok_or(INVALID)?;
                if span.elem_range.len() != 1
                    || positions.insert(span.elem_range.start, expected).is_some()
                {
                    return Err(INVALID.into());
                }
            }
        }
        let mut reader = Reader::from_reader(xml);
        reader.config_mut().expand_empty_elements = true;
        let mut body = false;
        let mut depth = 0;
        let mut child = 0;
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(tag) if tag.name().as_ref() == b"w:body" => body = true,
                Event::Start(tag) if body => {
                    let expected = if depth == 0 {
                        let expected = positions.remove(&child);
                        child += 1;
                        expected
                    } else {
                        None
                    };
                    if tag.name().as_ref() == b"w:p" {
                        self.paragraph(&mut reader, expected)?;
                    } else if expected.is_some() {
                        return Err(INVALID.into());
                    } else {
                        depth += 1;
                    }
                }
                Event::End(tag) if tag.name().as_ref() == b"w:body" => break,
                Event::End(_) if body => depth -= 1,
                Event::Eof => return Err(INVALID.into()),
                _ => {}
            }
        }
        if !self.headings.is_empty() || !positions.is_empty() {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn paragraph(
        &self,
        reader: &mut Reader<&[u8]>,
        heading: Option<Heading>,
    ) -> Result<(), String> {
        let mut style = None;
        let mut direct = None;
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(tag) => match tag.name().as_ref() {
                    b"w:p" => return Err(INVALID.into()),
                    b"w:pStyle" => {
                        let value = attribute(&tag, "w:val")?.ok_or(INVALID)?;
                        if style.replace(value).is_some() {
                            return Err(INVALID.into());
                        }
                    }
                    b"w:numId" => {
                        let id = attribute(&tag, "w:val")?
                            .and_then(|s| s.parse::<u32>().ok())
                            .ok_or(INVALID)?;
                        if direct.replace(id).is_some() {
                            return Err(INVALID.into());
                        }
                    }
                    _ => {}
                },
                Event::End(tag) if tag.name().as_ref() == b"w:p" => break,
                Event::Eof => return Err(INVALID.into()),
                _ => {}
            }
        }
        let effective = match direct {
            Some(id) => Some(id),
            None => self.styles.paragraph_num_id(style.as_deref())?,
        }
        .filter(|id| *id != 0);
        if let Some(expected) = heading {
            if effective != expected.list_id
                || (expected.native_style.is_some() && expected.native_style != style)
            {
                return Err(INVALID.into());
            }
        } else if effective.is_some_and(|id| self.active_lists.contains(&id)) {
            return Err("正文段落与原生标题共用编号列表，无法确定目录编号".into());
        }
        Ok(())
    }
}
