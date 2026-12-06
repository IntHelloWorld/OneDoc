use super::block_emitters::emit_block;
use super::media_renderer::{scan_document_outline, HeadingPreview};
use super::sections::{
    compute_section_geometry, split_into_sections, SectionConfig, SectionGeometry,
};
use crate::models::{DocBlock, DocDocument, DotxRoleMap, StyleProfile};
use crate::numbering::compute_heading_display;
use crate::ooxml::xml_writer::{finish_writer, new_writer};
use quick_xml::Writer;
use std::collections::HashMap;
use std::io::Cursor;
use std::ops::Range;
use std::path::Path;

/// Context controlling `StyleRef` emission against an existing OOXML shell.
#[derive(Debug, Clone)]
pub(super) struct StyleRefContext {
    pub(super) role_map: DotxRoleMap,
    pub(super) heading_numbering_mode: String,
    pub(super) suppress_heading_roles: bool,
    pub(super) base_doc_pr_id: usize,
    pub(super) list_bullet_num_id: String,
    pub(super) list_ordered_start_num_id: usize,
}

impl StyleRefContext {
    pub(super) fn role_style_id<'a>(&'a self, role: &str, fallback: &'a str) -> &'a str {
        let mapped = match role {
            "title" => self.role_map.title.as_deref(),
            "subtitle" => self.role_map.subtitle.as_deref(),
            "h1" => self.role_map.h1.as_deref(),
            "h2" => self.role_map.h2.as_deref(),
            "h3" => self.role_map.h3.as_deref(),
            "h4" => self.role_map.h4.as_deref(),
            "body" => self.role_map.body.as_deref(),
            "quote" => self.role_map.quote.as_deref(),
            "caption" => self.role_map.caption.as_deref(),
            "table" => self.role_map.table.as_deref(),
            _ => None,
        };
        mapped.filter(|s| !s.trim().is_empty()).unwrap_or(fallback)
    }
}

/// Switches body emission between legacy inline formatting and shell `StyleRef` mode.
#[derive(Debug, Clone)]
pub(super) enum EmissionMode {
    InlineFull,
    StyleRef(Box<StyleRefContext>),
}

impl EmissionMode {
    pub(super) fn style_ref_ctx(&self) -> Option<&StyleRefContext> {
        match self {
            EmissionMode::InlineFull => None,
            EmissionMode::StyleRef(ctx) => Some(ctx),
        }
    }

    pub(super) fn body_style_id(&self) -> &str {
        self.style_ref_ctx()
            .map(|c| c.role_style_id("body", "Normal"))
            .unwrap_or("Normal")
    }
}

/// Raw image asset emitted during body traversal, awaiting ZIP and rId binding in `assembler`.
pub(super) struct EmittedImage {
    pub(super) bytes: Vec<u8>,
    pub(super) ext: &'static str,
    pub(super) mime: &'static str,
}

/// Resolved image placement metadata whose `r:embed` rId and media filename are bound by `assembler`.
pub(super) struct PreparedImage {
    pub(super) image_idx: usize,
    pub(super) doc_pr_id: usize,
    pub(super) descr: String,
    pub(super) align_val: &'static str,
    pub(super) cx: i64,
    pub(super) cy: i64,
    pub(super) body_style_id: String,
}

/// One top-level `<w:body>` child element (`<w:p>` or `<w:tbl>`).
pub(super) enum BodyElement {
    RawXml(Vec<u8>),
    Image(PreparedImage),
}

/// One compiled document section with its resolved geometry and top-level body elements.
pub(super) struct BodySection {
    pub(super) cfg: SectionConfig,
    pub(super) geom: SectionGeometry,
    pub(super) elements: Vec<BodyElement>,
}

/// Intermediate body representation emitted prior to shell compilation and final assembly.
pub(super) struct BodyFragment {
    pub(super) sections: Vec<BodySection>,
    pub(super) images: Vec<EmittedImage>,
    pub(super) ordered_list_count: usize,
    pub(super) has_toc: bool,
}

/// Top-level `<w:body>` element span emitted for a single `DocBlock`.
#[derive(Debug, Clone)]
pub(crate) struct BlockEmissionSpan {
    pub(crate) block_id: String,
    pub(crate) kind: String,
    pub(crate) elem_range: Range<usize>,
    pub(crate) anchor_elem: Option<usize>,
}

/// Contiguous `<w:body>` child-element ranges separating fixed prefix, editable body, and fixed suffix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BodyZoneRanges {
    pub(crate) prefix_range: Range<usize>,
    pub(crate) editable_range: Range<usize>,
    pub(crate) suffix_range: Range<usize>,
}

/// Authoritative per-block emission index mapping `DocDocument.blocks` to `<w:body>` child indices.
#[derive(Debug, Clone)]
pub(crate) struct EmissionLedger {
    pub(crate) spans: Vec<BlockEmissionSpan>,
    pub(crate) zones: BodyZoneRanges,
}

fn doc_block_meta(block: &DocBlock) -> (&str, &'static str) {
    match block {
        DocBlock::Title { id, .. } => (id, "title"),
        DocBlock::Subtitle { id, .. } => (id, "subtitle"),
        DocBlock::Heading { id, .. } => (id, "heading"),
        DocBlock::Paragraph { id, .. } => (id, "paragraph"),
        DocBlock::List { id, .. } => (id, "list"),
        DocBlock::Quote { id, .. } => (id, "quote"),
        DocBlock::CodeBlock { id, .. } => (id, "code_block"),
        DocBlock::Table { id, .. } => (id, "table"),
        DocBlock::Divider { id, .. } => (id, "divider"),
        DocBlock::PageBreak { id } => (id, "page_break"),
        DocBlock::Image { id, .. } => (id, "image"),
        DocBlock::Toc { id, .. } => (id, "toc"),
        DocBlock::SectionBreak { id, .. } => (id, "section_break"),
    }
}

/// Serializes one top-level XML element into `BodyElement::RawXml`.
pub(super) fn push_raw_element<F>(
    elements: &mut Vec<BodyElement>,
    write_fn: F,
) -> Result<(), String>
where
    F: FnOnce(&mut Writer<Cursor<Vec<u8>>>) -> Result<(), String>,
{
    let mut w = new_writer();
    write_fn(&mut w)?;
    elements.push(BodyElement::RawXml(finish_writer(w)?));
    Ok(())
}

/// Emits the shell-agnostic `BodyFragment` alongside its authoritative `EmissionLedger`
/// using the specified `EmissionMode`.
pub(super) fn emit_body_fragment_with_mode(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    mode: &EmissionMode,
) -> Result<(BodyFragment, EmissionLedger), String> {
    let heading_display = if style.numbering.enabled {
        Some(compute_heading_display(&doc.blocks, &style.numbering))
    } else {
        None
    };
    let (heading_previews, ordered_list_count, has_toc): (Vec<HeadingPreview>, usize, bool) =
        scan_document_outline(doc, &style.numbering, heading_display.as_ref());
    let section_plans = split_into_sections(&doc.blocks);

    let mut sections = Vec::with_capacity(section_plans.len());
    let mut images = Vec::new();
    let mut next_ordered_num_id = mode
        .style_ref_ctx()
        .map(|c| c.list_ordered_start_num_id)
        .unwrap_or(2);
    let mut next_doc_pr_id = mode.style_ref_ctx().map(|c| c.base_doc_pr_id).unwrap_or(1);
    let mut emitted_counts: Vec<usize> = Vec::with_capacity(doc.blocks.len());

    for sec in section_plans {
        let geom = compute_section_geometry(style, sec.cfg.orientation.as_deref());
        let mut elements = Vec::new();

        for block in &sec.blocks {
            let before = elements.len();
            emit_block(
                &mut elements,
                &mut images,
                style,
                block,
                &geom,
                heading_display.as_ref(),
                &heading_previews,
                &mut next_ordered_num_id,
                &mut next_doc_pr_id,
                base_dir,
                extra_assets,
                mode,
            )?;
            emitted_counts.push(elements.len() - before);
        }

        sections.push(BodySection {
            cfg: sec.cfg,
            geom,
            elements,
        });
    }

    let mut spans = Vec::with_capacity(doc.blocks.len());
    let mut count_iter = emitted_counts.into_iter();
    let mut cursor = 0usize;
    let mut seen_non_section = false;

    for block in &doc.blocks {
        let (raw_id, raw_kind) = doc_block_meta(block);
        let kind = raw_kind.to_string();
        let block_id = raw_id.to_string();
        if matches!(block, DocBlock::SectionBreak { .. }) {
            // Leading SectionBreak(s) before the first non-section block configure Section 0
            // without emitting an inline <w:sectPr> paragraph; subsequent SectionBreaks emit 1.
            if !seen_non_section {
                spans.push(BlockEmissionSpan {
                    block_id,
                    kind,
                    elem_range: cursor..cursor,
                    anchor_elem: None,
                });
            } else {
                let start = cursor;
                cursor += 1;
                spans.push(BlockEmissionSpan {
                    block_id,
                    kind,
                    elem_range: start..cursor,
                    anchor_elem: Some(start),
                });
            }
        } else {
            seen_non_section = true;
            let count = count_iter.next().unwrap_or(0);
            let start = cursor;
            cursor += count;
            // All blocks with >= 1 emitted element start with a non-complex-field element
            // (for Toc, elem 0 is the TOC heading paragraph before fldChar begin..end).
            let anchor_elem = if count > 0 { Some(start) } else { None };
            spans.push(BlockEmissionSpan {
                block_id,
                kind,
                elem_range: start..cursor,
                anchor_elem,
            });
        }
    }
    debug_assert!(count_iter.next().is_none());

    Ok((
        BodyFragment {
            sections,
            images,
            ordered_list_count,
            has_toc,
        },
        EmissionLedger {
            spans,
            zones: BodyZoneRanges {
                prefix_range: 0..0,
                editable_range: 0..cursor,
                suffix_range: cursor..cursor,
            },
        },
    ))
}

/// Emits the shell-agnostic `BodyFragment` alongside its authoritative `EmissionLedger`.
pub(super) fn emit_body_fragment_with_ledger(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(BodyFragment, EmissionLedger), String> {
    emit_body_fragment_with_mode(
        doc,
        style,
        base_dir,
        extra_assets,
        &EmissionMode::InlineFull,
    )
}

/// Emits the shell-agnostic `BodyFragment` (section geometries, body elements, images, and counts).
pub(super) fn emit_body_fragment(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<BodyFragment, String> {
    let (body, _) = emit_body_fragment_with_ledger(doc, style, base_dir, extra_assets)?;
    Ok(body)
}
