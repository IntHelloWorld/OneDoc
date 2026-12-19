use super::body_emitter::{BodyElement, BodyFragment, BodySection, EmissionLedger};
use super::bookmarks::{inject_preview_bookmarks_into_doc_xml, BookmarkInjectionMode};
use super::builtin_shell::{
    build_content_types, build_document_rels, build_root_rels, ShellPackage,
};
use super::picture::write_prepared_image_xml;
use super::sections::{write_sect_pr, SectionHeaderFooterRefs};
use crate::ooxml::spec::{A_NS, PIC_NS, R_NS, WP_NS, W_NS};
use crate::ooxml::xml_writer::{end_el, finish_writer, new_writer, start_el, write_xml_decl};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub(super) fn write_body_sections_to_writer<F>(
    w: &mut quick_xml::Writer<Cursor<Vec<u8>>>,
    doc_root_attrs: &[(&str, &str)],
    body_attrs: &[(&str, &str)],
    sections: &[BodySection],
    image_bindings: &[(String, String)],
    mut write_section_sect_pr: F,
) -> Result<(), String>
where
    F: FnMut(&mut quick_xml::Writer<Cursor<Vec<u8>>>, usize) -> Result<(), String>,
{
    write_xml_decl(w)?;
    start_el(w, "w:document", doc_root_attrs)?;
    start_el(w, "w:body", body_attrs)?;

    for (s_idx, sec) in sections.iter().enumerate() {
        for elem in &sec.elements {
            match elem {
                BodyElement::RawXml(bytes) => {
                    w.get_mut().write_all(bytes).map_err(|e| e.to_string())?;
                }
                BodyElement::Image(img) => {
                    let (ref rid, ref filename) = image_bindings[img.image_idx];
                    write_prepared_image_xml(w, img, rid, filename)?;
                }
            }
        }

        // Section properties: inline paragraph sectPr for non-final sections, body-level for last section
        if s_idx + 1 < sections.len() {
            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            write_section_sect_pr(w, s_idx)?;
            end_el(w, "w:pPr")?;
            end_el(w, "w:p")?;
        } else {
            write_section_sect_pr(w, s_idx)?;
        }
    }

    end_el(w, "w:body")?;
    end_el(w, "w:document")?;
    Ok(())
}

fn assemble_document_xml(
    sections: &[BodySection],
    section_hf_refs: &[SectionHeaderFooterRefs],
    image_bindings: &[(String, String)],
) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_body_sections_to_writer(
        &mut w,
        &[
            ("xmlns:w", W_NS),
            ("xmlns:r", R_NS),
            ("xmlns:wp", WP_NS),
            ("xmlns:a", A_NS),
            ("xmlns:pic", PIC_NS),
        ],
        &[],
        sections,
        image_bindings,
        |writer, s_idx| {
            write_sect_pr(
                writer,
                &sections[s_idx].cfg,
                &sections[s_idx].geom,
                &section_hf_refs[s_idx],
                s_idx == 0,
            )
        },
    )?;
    finish_writer(w)
}

/// Writes slotted `<w:document><w:body>` containing fixed prefix, editable sections,
/// optional body-closing inline section break, fixed suffix, and single trailing `<w:sectPr>`.
#[allow(clippy::too_many_arguments)]
pub(super) fn write_slotted_body_sections_to_writer(
    w: &mut quick_xml::Writer<Cursor<Vec<u8>>>,
    doc_root_attrs: &[(&str, &str)],
    background: Option<crate::template_pkg::SolidBackground>,
    body_attrs: &[(&str, &str)],
    prefix_elements: &[String],
    sections: &[BodySection],
    image_bindings: &[(String, String)],
    section_sect_prs: &[String],
    emit_body_closing_sect_break: bool,
    suffix_elements: &[String],
    trailing_sect_pr: &str,
) -> Result<(), String> {
    write_xml_decl(w)?;
    start_el(w, "w:document", doc_root_attrs)?;
    if let Some(fill) = background {
        w.get_mut()
            .write_all(fill.xml().as_bytes())
            .map_err(|e| e.to_string())?;
    }
    start_el(w, "w:body", body_attrs)?;

    for raw in prefix_elements {
        w.get_mut()
            .write_all(raw.as_bytes())
            .map_err(|e| e.to_string())?;
    }

    for (s_idx, sec) in sections.iter().enumerate() {
        for elem in &sec.elements {
            match elem {
                BodyElement::RawXml(bytes) => {
                    w.get_mut().write_all(bytes).map_err(|e| e.to_string())?;
                }
                BodyElement::Image(img) => {
                    let (ref rid, ref filename) = image_bindings[img.image_idx];
                    write_prepared_image_xml(w, img, rid, filename)?;
                }
            }
        }

        if s_idx + 1 < sections.len() || emit_body_closing_sect_break {
            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            w.get_mut()
                .write_all(section_sect_prs[s_idx].as_bytes())
                .map_err(|e| e.to_string())?;
            end_el(w, "w:pPr")?;
            end_el(w, "w:p")?;
        }
    }

    for raw in suffix_elements {
        w.get_mut()
            .write_all(raw.as_bytes())
            .map_err(|e| e.to_string())?;
    }

    w.get_mut()
        .write_all(trailing_sect_pr.as_bytes())
        .map_err(|e| e.to_string())?;

    end_el(w, "w:body")?;
    end_el(w, "w:document")?;
    Ok(())
}

/// Combines `ShellPackage`, `BodyFragment`, and optional preview bookmark injection into `.docx` ZIP bytes.
pub(super) fn assemble_docx_bytes_with_bookmarks(
    shell: ShellPackage,
    body: BodyFragment,
    compression: CompressionMethod,
    bookmark_ctx: Option<(&EmissionLedger, BookmarkInjectionMode)>,
) -> Result<Vec<u8>, String> {
    let ShellPackage {
        mut manifest,
        styles_xml,
        numbering_xml,
        section_hf_refs,
    } = shell;

    let mut image_bindings = Vec::with_capacity(body.images.len());
    for img in body.images {
        image_bindings.push(manifest.add_image(img.bytes, img.ext, img.mime));
    }

    let raw_doc_xml = assemble_document_xml(&body.sections, &section_hf_refs, &image_bindings)?;
    let doc_xml = match bookmark_ctx {
        Some((ledger, BookmarkInjectionMode::Preview)) => {
            let start_bm_id = (image_bindings.len() as u64).saturating_add(1);
            inject_preview_bookmarks_into_doc_xml(&raw_doc_xml, ledger, start_bm_id, None)?
        }
        _ => raw_doc_xml,
    };

    let buf = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(buf);
    let options = SimpleFileOptions::default().compression_method(compression);

    let fixed_entries: [(&str, Vec<u8>); 5] = [
        ("[Content_Types].xml", build_content_types(&manifest)?),
        ("_rels/.rels", build_root_rels()?),
        (
            "word/_rels/document.xml.rels",
            build_document_rels(&manifest)?,
        ),
        ("word/styles.xml", styles_xml),
        ("word/numbering.xml", numbering_xml),
    ];

    for (name, bytes) in fixed_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }

    for (name, bytes) in &manifest.extra_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(bytes).map_err(|e| e.to_string())?;
    }

    zip.start_file("word/document.xml", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&doc_xml).map_err(|e| e.to_string())?;

    let cursor = zip.finish().map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}
