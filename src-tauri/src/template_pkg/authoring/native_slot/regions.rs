//! A v5 carrier has one physical gap at the first writing span. Its two
//! edges hold all fixed children once, in source order. Only a checked
//! partition can place these children back between the independent writers.
use super::{
    bookmarks, equations, extract, parse_raw_body_children, section_xml, CheckedNativeSpans,
    SanitizedDotxShell,
};
use crate::common::crypto::sha256_hex;
use crate::models::{DocBlock, MultiBodyOwner, MultiBodyPolicy, TemplateSlotKind, TextRun};
use crate::template_pkg::authoring::multi_body::{MasterBody, MasterOwner};
use quick_xml::{events::Event, Reader};
use std::collections::BTreeMap;

mod fields;
mod hosts;
#[cfg(test)]
mod tests;

const BAD: &str = "[OD_PROTECTED] 原生固定内容与写作区顺序或位置不一致";

#[derive(Clone)]
pub(crate) struct Child {
    pub(crate) xml: String,
    pub(crate) tag: String,
    pub(crate) closes_section: bool,
    text: String,
    grid: Option<hosts::Table>,
    expected: Option<Box<DocBlock>>,
    cuts: Vec<(String, hosts::Cut)>,
}

impl Child {
    pub(crate) fn is_marker(&self) -> bool {
        matches!(self.tag.as_str(), "bookmarkStart" | "bookmarkEnd")
    }

    // A read-only search and editing projection. Never use its runs for
    // printing. A whole table owns one child regardless of its row count.
    fn view(&self, id: &str) -> DocBlock {
        if let Some(expected) = &self.expected {
            return expected.as_ref().clone();
        }
        if let Some(table) = &self.grid {
            let mut block = table.view.clone();
            *block.id_mut() = id.to_owned();
            return block;
        }
        self.plain(id)
    }

    fn plain(&self, id: &str) -> DocBlock {
        DocBlock::Paragraph {
            id: id.into(),
            runs: if self.text.is_empty() {
                Vec::new()
            } else {
                vec![TextRun::plain(&self.text)]
            },
            artwork: None,
            indent: Some(false),
            align: None,
            layout_ref: None,
        }
    }
}

fn visible_text(xml: &str) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut text = String::new();
    let mut visible = false;
    let mut in_run = false;
    let mut paragraph = false;
    loop {
        match reader.read_event().map_err(|_| BAD)? {
            Event::Start(e) => match e.name().as_ref() {
                b"w:r" => in_run = true,
                b"w:t" => visible = true,
                b"w:p" => {
                    if paragraph {
                        text.push(' ');
                    }
                    paragraph = true;
                }
                b"w:tab" | b"w:br" | b"w:cr" if in_run => text.push(' '),
                _ => {}
            },
            Event::End(e) if e.name().as_ref() == b"w:r" => in_run = false,
            Event::End(e) if e.name().as_ref() == b"w:t" => visible = false,
            Event::Text(t) if visible => text.push_str(&t.unescape().map_err(|_| BAD)?),
            Event::Eof => return Ok(text),
            _ => {}
        }
    }
}

fn children(fragment: &str) -> Result<Vec<Child>, String> {
    let (_, _, raw, terminal) = parse_raw_body_children(&format!(
        "<w:document><w:body>{fragment}</w:body></w:document>"
    ))?;
    if terminal.is_some() {
        return Err(BAD.into());
    }
    let mut remaining = fragment;
    let mut result = Vec::with_capacity(raw.len());
    for (kind, xml) in raw {
        if !matches!(kind.as_str(), "p" | "tbl" | "bookmarkStart" | "bookmarkEnd") {
            return Err("多写作区目前仅能保留完整的原生段落、表格和书签".into());
        }
        remaining = remaining.strip_prefix(&xml).ok_or(BAD)?;
        result.push(Child {
            grid: if kind == "tbl" {
                hosts::Table::read(&xml)?
            } else {
                None
            },
            cuts: vec![],
            expected: None,
            tag: kind,
            closes_section: !section_xml(&xml)?.is_empty(),
            text: visible_text(&xml)?,
            xml,
        });
    }
    if !remaining.is_empty() {
        return Err(BAD.into());
    }
    Ok(result)
}

/// No source coordinates escape the conversion. IDs must survive every
/// authoring replay, including Save As with a different profile ID.
pub(crate) fn layout(selection: &CheckedNativeSpans<'_>) -> Result<SanitizedDotxShell, String> {
    if selection.spans().len() < 2 {
        return Err(BAD.into());
    }
    extract(selection)
}

pub(crate) fn partition(
    selection: &CheckedNativeSpans<'_>,
    shell: &SanitizedDotxShell,
    groups: Vec<Vec<DocBlock>>,
    seed: &str,
) -> Result<MasterBody, String> {
    let spans = selection.spans();
    if groups.len() != spans.len() || spans.len() < 2 {
        return Err(BAD.into());
    }
    let mut fixed = children(&shell.prefix_xml)?;
    fixed.extend(children(&shell.suffix_xml)?);
    let mut fixed = fixed.into_iter();
    let mut owners = Vec::new();
    let mut add = |start: usize, end: usize, group: Option<Vec<DocBlock>>| -> Result<(), String> {
        if start == end {
            return Ok(());
        }
        let is_fixed = group.is_none();
        let key = sha256_hex(format!("{seed}:{start}:{end}:{is_fixed}").as_bytes());
        let mut blocks = group.unwrap_or_else(|| {
            fixed
                .by_ref()
                .take(end - start)
                .map(|child| child.view(""))
                .collect()
        });
        // Source fields are not part of this capability. A field group
        // cannot coalesce several source children into a single owner slot.
        if blocks.len() != end - start {
            return Err(BAD.into());
        }
        for (i, block) in blocks.iter_mut().enumerate() {
            let digest = sha256_hex(format!("{key}:{i}").as_bytes());
            *block.id_mut() = format!("b-{}", &digest[..32]);
        }
        owners.push(MasterOwner {
            id: format!("r_{}", &key[..32]),
            lineage_key: format!("l_{}", &key[32..]),
            fixed: is_fixed,
            blocks,
        });
        Ok(())
    };
    let mut cursor = 0;
    for (span, group) in spans.iter().zip(groups) {
        add(cursor, span.start, None)?;
        add(span.start, span.end, Some(group))?;
        cursor = span.end;
    }
    add(cursor, selection.report().total_top_level_children, None)?;
    if fixed.next().is_some() {
        return Err(BAD.into());
    }
    let body = MasterBody {
        owners,
        form: None,
        example_ids: vec![],
    };
    body.validate()?;
    Ok(body)
}

/// A binding is specific to the master or writing instance. The compiler
/// can read native children but cannot manufacture an unchecked binding.
#[derive(Clone)]
pub(crate) struct Regions {
    fixed: BTreeMap<String, Child>,
    digest: String,
}

impl Regions {
    pub(crate) fn master(shell: &SanitizedDotxShell, body: &MasterBody) -> Result<Self, String> {
        // Never accept a native instruction as an author-only example,
        // including a read-only table displayed as an ordinary paragraph.
        crate::template_pkg::authoring::examples::validate(
            body.owners
                .iter()
                .filter(|owner| !owner.fixed)
                .flat_map(|owner| &owner.blocks),
            &body.example_ids,
            None,
            body.form.as_ref(),
        )?;
        let owners: Vec<_> = body
            .owners
            .iter()
            .map(|owner| {
                if owner.fixed {
                    MultiBodyOwner::Fixed {
                        id: owner.id.clone(),
                        lineage_key: owner.lineage_key.clone(),
                        block_ids: owner.blocks.iter().map(|b| b.id().to_string()).collect(),
                    }
                } else {
                    MultiBodyOwner::Writable {
                        id: owner.id.clone(),
                        lineage_key: owner.lineage_key.clone(),
                    }
                }
            })
            .collect();
        let mut map = Self::bind(shell, &owners)?;
        if let Some(form) = &body.form {
            map.author_fields(form)?;
        }
        map.verify(body.owners.iter().flat_map(|o| &o.blocks))?;
        Ok(map)
    }

    pub(crate) fn writing(
        shell: &SanitizedDotxShell,
        policy: &MultiBodyPolicy,
    ) -> Result<Self, String> {
        let mut map = Self::bind(shell, &policy.owners)?;
        if let Some(form) = &policy.form {
            map.writing_fields(form)?;
        }
        Ok(map)
    }

    fn bind(shell: &SanitizedDotxShell, owners: &[MultiBodyOwner]) -> Result<Self, String> {
        if shell.slot_meta.kind != TemplateSlotKind::BodyTag || !shell.slot_meta.has_suffix {
            return Err(BAD.into());
        }
        let mut prefix = children(&shell.prefix_xml)?;
        let first = match owners.first() {
            Some(MultiBodyOwner::Fixed { block_ids, .. }) => block_ids.len(),
            _ => 0,
        };
        if prefix.len() != first {
            return Err(BAD.into());
        }
        prefix.extend(children(&shell.suffix_xml)?);
        let mut source = prefix.into_iter();
        let mut hashes = Vec::new();
        let mut fixed = BTreeMap::new();
        for owner in owners {
            let MultiBodyOwner::Fixed { block_ids, .. } = owner else {
                continue;
            };
            let mut fragment = String::new();
            for id in block_ids {
                let child = source.next().ok_or(BAD)?;
                hashes.push(sha256_hex(child.xml.as_bytes()));
                fragment.push_str(&child.xml);
                if fixed.insert(id.clone(), child).is_some() {
                    return Err(BAD.into());
                }
            }
            // A saved suffix can contain several fixed runs. No bookmark
            // can enclose writing content even if both ends are in the suffix.
            bookmarks::validate(&equations::project(&fragment)?, "")?;
        }
        if source.next().is_some() || fixed.is_empty() {
            return Err(BAD.into());
        }
        let digest = sha256_hex(&serde_json::to_vec(&(owners, hashes)).map_err(|_| BAD)?);
        Ok(Self { fixed, digest })
    }

    pub(crate) fn digest(&self) -> &str {
        &self.digest
    }

    pub(crate) fn child(&self, id: &str) -> Option<&Child> {
        self.fixed.get(id)
    }

    pub(crate) fn verify<'a>(
        &self,
        blocks: impl Iterator<Item = &'a DocBlock>,
    ) -> Result<(), String> {
        let mut seen = 0;
        for block in blocks {
            if matches!(block, DocBlock::SectionBreak { .. }) {
                return Err("原生分节不能随写作区增删".into());
            }
            if let Some(child) = self.child(block.id()) {
                // Older v5 masters represent even simple tables as one
                // read-only paragraph. This representation grants no fields.
                let legacy = child.tag == "tbl"
                    && child.cuts.is_empty()
                    && matches!(block, DocBlock::Paragraph { .. });
                let expected = if legacy {
                    child.plain(block.id())
                } else {
                    child.view(block.id())
                };
                if expected != *block {
                    return Err(BAD.into());
                }
                seen += 1;
            }
        }
        if seen != self.fixed.len() {
            return Err(BAD.into());
        }
        Ok(())
    }
}
