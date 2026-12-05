use super::block_emitters::emit_block;
use super::media_renderer::{scan_document_outline, HeadingPreview};
use super::sections::{
    compute_section_geometry, split_into_sections, SectionConfig, SectionGeometry,
};
use crate::models::{DocDocument, StyleProfile};
use crate::numbering::compute_heading_display;
use crate::ooxml::xml_writer::{finish_writer, new_writer};
use quick_xml::Writer;
use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;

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

/// Emits the shell-agnostic `BodyFragment` (section geometries, body elements, images, and counts).
pub(super) fn emit_body_fragment(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<BodyFragment, String> {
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
    let mut next_ordered_num_id = 2usize;
    let mut next_doc_pr_id = 1usize;

    for sec in section_plans {
        let geom = compute_section_geometry(style, sec.cfg.orientation.as_deref());
        let mut elements = Vec::new();

        for block in &sec.blocks {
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
            )?;
        }

        sections.push(BodySection {
            cfg: sec.cfg,
            geom,
            elements,
        });
    }

    Ok(BodyFragment {
        sections,
        images,
        ordered_list_count,
        has_toc,
    })
}
