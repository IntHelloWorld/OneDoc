//! Bind one native assembly to its logical owners without fragmenting the
//! document into slots or resetting the compiler's section/numbering state.
mod pictures;

use super::bookmarks::{block_bookmark_name, toc_bookmark_name};
use super::ooxml_patch::split_direct_children;
use super::{
    native_shell, sections, BookmarkInjectionMode, EmissionLedger, NativeShellCompileOptions,
    NativeTocOrigin, NativeTocPolicy,
};
use crate::common::xml::attr_val;
use crate::models::{DocBlock, DocDocument, FieldCacheHints, MultiBodyOwner, MultiBodyPolicy};
use crate::template_pkg::authoring::{multi_body::OpenWriting, regions::Regions};
use crate::template_pkg::validate_managed_odtpl_bytes;
use quick_xml::{events::Event, Reader};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::ops::Range;
use std::sync::OnceLock;
use zip::ZipArchive;

const INVALID: &str = "[OD_PROTECTED] 多正文的输出顺序、分节或定位信息不完整";

/// Zero-based, half-open direct child ranges. The trailing properties belong
/// to the section, never to the last editable paragraph.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BodyPlacement {
    pub owners: Vec<OwnerPlacement>,
    pub blocks: Vec<BlockPlacement>,
    /// One index for each section's closing paragraph or final body sectPr.
    pub section_properties: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerPlacement {
    pub owner_id: String,
    pub fixed: bool,
    pub blocks: Range<usize>,
    pub children: Range<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockPlacement {
    pub block_id: String,
    pub children: Range<usize>,
    /// A break configures the next section, even when its emitted paragraph
    /// closes the preceding one. A leading configuration emits no paragraph.
    pub section: usize,
    /// A table's bookmark belongs to its first cell, never its caption.
    /// A break can share the following block's anchor without owning it.
    pub anchor_child: Option<usize>,
}

impl<'a> NativeTocPolicy<'a> {
    fn regions(&self) -> Option<&'a Regions> {
        match self {
            Self::ReadOnly(_, regions) | Self::MultiBody { regions, .. } => *regions,
            Self::Normal(_) => None,
        }
    }
}

/// Emit one disposable carrier per native table. The ordinary table
/// emitter also inserts a spacing paragraph which cannot belong to the
/// original fixed span. Keep the typed grid for Word hit verification.
pub(super) fn carriers<'a>(
    policy: &NativeTocPolicy<'_>,
    doc: &'a DocDocument,
) -> std::borrow::Cow<'a, DocDocument> {
    let mut carriers = std::borrow::Cow::Borrowed(doc);
    if let Some(regions) = policy.regions() {
        for (index, block) in doc.blocks.iter().enumerate() {
            if matches!(block, DocBlock::Table { .. }) && regions.child(block.id()).is_some() {
                carriers.to_mut().blocks[index] = DocBlock::Paragraph {
                    id: block.id().into(),
                    runs: vec![],
                    artwork: None,
                    align: None,
                    indent: Some(false),
                    layout_ref: None,
                };
            }
        }
    }
    carriers
}

/// Native children are length-preserving substitutions, never post-build
/// patches. Numbering, bookmarks and relationship allocation see one body.
pub(super) fn interleave(
    policy: &NativeTocPolicy<'_>,
    shell: &crate::template_pkg::SanitizedDotxShell,
    transformed: &mut super::field_emitter::TransformedShellXml,
    doc: &DocDocument,
    body: &mut super::body_emitter::BodyFragment,
    ledger: &mut EmissionLedger,
) -> Result<(), String> {
    use super::body_emitter::BodyElement;
    let regions = policy.regions();
    let Some(regions) = regions else {
        return Ok(());
    };
    if super::slot_plan::native_slot_meta(shell).is_none() {
        return Err("原生写作区缺少受检版式".into());
    }
    regions.verify(doc.blocks.iter())?;
    let [section] = body.sections.as_mut_slice() else {
        return Err(INVALID.into());
    };
    if ledger.spans.len() != doc.blocks.len() {
        return Err(INVALID.into());
    }
    for (block, span) in doc.blocks.iter().zip(&mut ledger.spans) {
        if block.id() != span.block_id {
            return Err(INVALID.into());
        }
        let Some(child) = regions.child(block.id()) else {
            continue;
        };
        let [element @ BodyElement::RawXml(_)] = section
            .elements
            .get_mut(span.elem_range.clone())
            .ok_or(INVALID)?
        else {
            return Err(INVALID.into());
        };
        *element = BodyElement::RawXml(child.xml.as_bytes().to_vec());
        if child.is_marker() {
            // A body-level bookmark occupies a physical position but has
            // no page area. Never inject a paragraph or a preview anchor.
            span.anchor_elem = None;
        } else if child.tag == "tbl" {
            span.kind = "table".into();
        }
    }
    // Native children now occupy their ledger positions. Keep section
    // joins and resources but never print a second copy.
    transformed.prefix_xml.clear();
    transformed.suffix_xml.clear();
    Ok(())
}

pub(crate) fn compile_multi_body(
    writing: &OpenWriting,
    doc: &DocDocument,
    assets: &HashMap<String, Vec<u8>>,
    outline: &[crate::numbering::OwnedHeading],
    hints: Option<&FieldCacheHints>,
    mode: BookmarkInjectionMode,
    probe: Option<&OnceLock<NativeTocOrigin>>,
) -> Result<(Vec<u8>, BodyPlacement, EmissionLedger), String> {
    let policy = writing.policy();
    let (shell, _) = validate_managed_odtpl_bytes(writing.shell_bytes())?;
    let mut printable = doc.clone();
    let mut projected = None;
    if let Some(form) = &policy.form {
        form.project(&mut printable)?;
        if let Some(regions) = writing.regions() {
            regions.verify(doc.blocks.iter())?;
            projected = Some(regions.printed(&printable, false)?);
        }
    }
    let regions = projected.as_ref().or(writing.regions());
    sections::resolve_writing_sections(&mut printable.blocks, writing.profile())?;
    let (bytes, ledger) = native_shell::compile_with_toc_policy(
        &printable,
        writing.profile(),
        &shell,
        None,
        Some(assets),
        &NativeShellCompileOptions {
            bookmark_mode: mode,
            field_cache_hints: hints,
            ..Default::default()
        },
        NativeTocPolicy::MultiBody {
            probe,
            outline,
            regions,
        },
    )?;
    // Read the actual packaged XML including the final bookmark pass. The
    // pre-assembly ledger alone cannot prove the number or shape of children.
    let mut zip = ZipArchive::new(Cursor::new(bytes.as_slice())).map_err(|e| e.to_string())?;
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .map_err(|e| e.to_string())?
        .read_to_string(&mut xml)
        .map_err(|e| e.to_string())?;
    let mut pictures = pictures::PictureLinks::new(assets);
    let placement = map_body(policy, doc, &ledger, &xml, mode, &mut pictures, regions)?;
    pictures.verify(zip)?;
    Ok((bytes, placement, ledger))
}

fn map_body(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    ledger: &EmissionLedger,
    xml: &str,
    mode: BookmarkInjectionMode,
    pictures: &mut pictures::PictureLinks<'_>,
    regions: Option<&Regions>,
) -> Result<BodyPlacement, String> {
    let mut body = split_direct_children(xml)?
        .children
        .into_iter()
        .filter(|(tag, _)| tag == "body");
    let mut children = split_direct_children(&body.next().ok_or(INVALID)?.1)?.children;
    if body.next().is_some()
        || children.pop().is_none_or(|(tag, _)| tag != "sectPr")
        || !ledger.zones.prefix_range.is_empty()
        || !ledger.zones.suffix_range.is_empty()
        || ledger.zones.editable_range != (0..children.len())
        || ledger.spans.len() != doc.blocks.len()
    {
        return Err(INVALID.into());
    }
    let bookmarks = destinations(&children)?;
    let max_level = super::media_renderer::editable_toc_depths(doc).max();
    let mut blocks = Vec::with_capacity(doc.blocks.len());
    let mut owners: Vec<OwnerPlacement> = Vec::with_capacity(policy.owners.len());
    let mut section_properties = Vec::new();
    let mut offset = 0;
    for (i, (block, span)) in doc.blocks.iter().zip(&ledger.spans).enumerate() {
        if span.block_id != block.id() || span.elem_range.start != offset {
            return Err(INVALID.into());
        }
        let emitted = children.get(span.elem_range.clone()).ok_or(INVALID)?;
        let mut anchor = span.anchor_elem;
        // Native text belongs to the section which its paragraph closes.
        // An ordinary SectionBreak block identifies the following section.
        let mut section = section_properties.len();
        if let Some(child) = regions.and_then(|r| r.child(block.id())) {
            let [(tag, raw)] = emitted else {
                return Err(INVALID.into());
            };
            if tag != &child.tag
                || ((mode == BookmarkInjectionMode::Disabled || child.is_marker())
                    && raw != &child.xml)
                || child.closes_section != raw.contains("<w:sectPr")
            {
                return Err(INVALID.into());
            }
            if child.closes_section {
                section_properties.push(offset);
            }
        } else if matches!(block, DocBlock::SectionBreak { .. }) {
            if i == 0 {
                if !emitted.is_empty() {
                    return Err(INVALID.into());
                }
            } else if let [(tag, xml)] = emitted {
                if tag != "p" || !xml.contains("<w:sectPr") {
                    return Err(INVALID.into());
                }
                section_properties.push(offset);
                section = section_properties.len();
            } else {
                return Err(INVALID.into());
            }
        } else {
            if emitted.is_empty() || emitted.iter().any(|(_, xml)| xml.contains("<w:sectPr")) {
                return Err(INVALID.into());
            }
            if emitted
                .iter()
                .any(|(tag, _)| !matches!(tag.as_str(), "p" | "tbl"))
            {
                return Err(INVALID.into());
            }
            let tables = emitted.iter().filter(|(name, _)| name == "tbl").count();
            if tables != usize::from(matches!(block, DocBlock::Table { .. })) {
                return Err(INVALID.into());
            }
            if let DocBlock::Table { .. } = block {
                anchor = Some(
                    offset
                        + emitted
                            .iter()
                            .position(|(name, _)| name == "tbl")
                            .ok_or(INVALID)?,
                );
            }
            if let DocBlock::Image { src, layout, .. } = block {
                pictures.record(&emitted[0].1, layout.as_deref(), src)?;
            }
            if let DocBlock::Heading { level, .. } = block {
                if max_level.is_some_and(|max| *level <= max)
                    && bookmarks.get(&toc_bookmark_name(block.id())) != Some(&offset)
                {
                    return Err("目录标题与实际输出位置不匹配".into());
                }
            }
        }
        let owner_id = policy.block_owner_id(block.id())?;
        if owners.last().is_none_or(|o| o.owner_id != owner_id) {
            let owner = policy.owners.get(owners.len()).ok_or(INVALID)?;
            if owner.id() != owner_id {
                return Err(INVALID.into());
            }
            owners.push(OwnerPlacement {
                owner_id,
                fixed: matches!(owner, MultiBodyOwner::Fixed { .. }),
                blocks: i..i,
                children: offset..offset,
            });
        }
        offset = span.elem_range.end;
        let owner = owners.last_mut().ok_or(INVALID)?;
        owner.blocks.end = i + 1;
        owner.children.end = offset;
        blocks.push(BlockPlacement {
            block_id: span.block_id.clone(),
            children: span.elem_range.clone(),
            section,
            anchor_child: anchor,
        });
    }
    if offset != children.len() || owners.len() != policy.owners.len() {
        return Err(INVALID.into());
    }
    let mut next = None;
    for (block, placement) in doc.blocks.iter().zip(&mut blocks).rev() {
        if matches!(block, DocBlock::SectionBreak { .. }) {
            placement.anchor_child = next.or(placement.anchor_child);
        } else {
            next = placement.anchor_child;
        }
        if mode == BookmarkInjectionMode::Preview
            && bookmarks.get(&block_bookmark_name(block.id())).copied() != placement.anchor_child
        {
            return Err("输出书签与正文块的位置不符".into());
        }
    }
    section_properties.push(offset);
    Ok(BodyPlacement {
        owners,
        blocks,
        section_properties,
    })
}

fn destinations(children: &[(String, String)]) -> Result<HashMap<String, usize>, String> {
    let mut names = HashMap::new();
    let mut ids = HashSet::new();
    let mut references = HashSet::new();
    for (i, (kind, xml)) in children.iter().enumerate() {
        if !matches!(kind.as_str(), "p" | "tbl" | "bookmarkStart" | "bookmarkEnd") {
            return Err(INVALID.into());
        }
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(tag) | Event::Empty(tag)
                    if tag.name().as_ref() == b"w:bookmarkStart" =>
                {
                    let name = attr_val(&tag, "w:name")
                        .ok_or(INVALID)?
                        .to_ascii_lowercase();
                    let id = attr_val(&tag, "w:id").ok_or(INVALID)?;
                    if !ids.insert(id) || names.insert(name, i).is_some() {
                        return Err("正文中出现重复书签".into());
                    }
                }
                Event::Start(tag) if tag.name().as_ref() == b"w:hyperlink" => {
                    references.insert(
                        attr_val(&tag, "w:anchor")
                            .ok_or(INVALID)?
                            .to_ascii_lowercase(),
                    );
                }
                Event::Eof => break,
                _ => {}
            }
        }
    }
    if references.iter().any(|name| !names.contains_key(name)) {
        return Err("正文链接缺少对应目标".into());
    }
    Ok(names)
}
