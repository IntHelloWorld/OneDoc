use super::media_renderer::{scan_document_outline, write_image_block, write_toc_block};
use super::numbering_xml::{build_settings_xml, PackageManifest};
use super::sections::{
    compute_section_geometry, prepare_section_headers_footers, split_into_sections, write_sect_pr,
};
use super::style_builder::{write_ppr_from_spec, write_run};
use super::table_renderer::write_table_block;
use crate::models::{DocBlock, DocDocument, StyleProfile, TextRun};
use crate::numbering::{compute_heading_display, resolve_heading_display_text_for_export};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::{pt_to_eighth_pt, A_NS, PIC_NS, R_NS, WP_NS, W_NS};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_xml_decl,
};
use std::collections::HashMap;
use std::path::Path;
pub(super) fn build_document_xml_and_manifest(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, PackageManifest, usize), String> {
    let heading_display = if style.numbering.enabled {
        Some(compute_heading_display(&doc.blocks, &style.numbering))
    } else {
        None
    };
    let (heading_previews, ordered_list_count, has_toc) =
        scan_document_outline(doc, &style.numbering, heading_display.as_ref());
    let sections = split_into_sections(&doc.blocks);
    let mut manifest = PackageManifest::new();

    // Prepare section header/footer parts upfront so Section 0 gets header1.xml (rId3) and footer1.xml (rId4)
    let mut section_hf_refs = Vec::with_capacity(sections.len());
    let mut section_geoms = Vec::with_capacity(sections.len());
    for (s_idx, sec) in sections.iter().enumerate() {
        section_hf_refs.push(prepare_section_headers_footers(
            style,
            &mut manifest,
            &sec.cfg,
            s_idx,
        )?);
        section_geoms.push(compute_section_geometry(
            style,
            sec.cfg.orientation.as_deref(),
        ));
    }

    let has_even_odd = style.header_footer.different_odd_even.unwrap_or(false);
    if has_toc || has_even_odd {
        manifest.add_settings(build_settings_xml(has_toc, has_even_odd)?);
    }

    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "w:document",
        &[
            ("xmlns:w", W_NS),
            ("xmlns:r", R_NS),
            ("xmlns:wp", WP_NS),
            ("xmlns:a", A_NS),
            ("xmlns:pic", PIC_NS),
        ],
    )?;
    start_el(&mut w, "w:body", &[])?;

    let mut next_ordered_num_id = 2usize;
    let mut next_doc_pr_id = 1usize;

    for (s_idx, sec) in sections.iter().enumerate() {
        let geom = &section_geoms[s_idx];

        for block in &sec.blocks {
            match block {
                DocBlock::Title { text, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.title,
                        Some("OneDocTitle"),
                        Some(false),
                        None,
                    )?;
                    write_run(&mut w, &style.typography.title, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Subtitle { text, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.subtitle,
                        Some("OneDocSubtitle"),
                        Some(false),
                        None,
                    )?;
                    write_run(&mut w, &style.typography.subtitle, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Heading {
                    id,
                    level,
                    text,
                    num_prefix,
                    ..
                } => {
                    let lvl = (*level).clamp(1, 4);
                    let display_text = resolve_heading_display_text_for_export(
                        id,
                        lvl,
                        text,
                        num_prefix.as_deref(),
                        &style.numbering,
                        heading_display.as_ref(),
                    );

                    let (style_id, spec) = match lvl {
                        1 => ("Heading1", &style.typography.h1),
                        2 => ("Heading2", &style.typography.h2),
                        3 => ("Heading3", &style.typography.h3),
                        _ => ("Heading4", &style.typography.h4),
                    };

                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(&mut w, spec, Some(style_id), Some(false), None)?;
                    write_run(&mut w, spec, &TextRun::plain(&display_text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Paragraph {
                    runs,
                    indent,
                    align,
                    ..
                } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.body,
                        Some("Normal"),
                        *indent,
                        align.as_deref(),
                    )?;
                    if runs.is_empty() {
                        write_run(&mut w, &style.typography.body, &TextRun::plain(""))?;
                    } else {
                        for r in runs {
                            write_run(&mut w, &style.typography.body, r)?;
                        }
                    }
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::List { ordered, items, .. } => {
                    let num_id = if *ordered {
                        let id = next_ordered_num_id;
                        next_ordered_num_id += 1;
                        id.to_string()
                    } else {
                        "1".to_string()
                    };
                    for item_runs in items {
                        start_el(&mut w, "w:p", &[])?;
                        start_el(&mut w, "w:pPr", &[])?;
                        write_empty(&mut w, "w:pStyle", &[("w:val", "Normal")])?;
                        start_el(&mut w, "w:numPr", &[])?;
                        write_empty(&mut w, "w:ilvl", &[("w:val", "0")])?;
                        write_empty(&mut w, "w:numId", &[("w:val", &num_id)])?;
                        end_el(&mut w, "w:numPr")?;
                        write_empty(
                            &mut w,
                            "w:spacing",
                            &[("w:before", "40"), ("w:after", "80"), ("w:line", "320")],
                        )?;
                        end_el(&mut w, "w:pPr")?;

                        for r in item_runs {
                            write_run(&mut w, &style.typography.body, r)?;
                        }
                        end_el(&mut w, "w:p")?;
                    }
                }
                DocBlock::Quote { title, text, .. } => {
                    let qspec = &style.typography.quote;
                    let border_hex = clean_hex(&style.colors.primary, "2563EB");
                    let fill_hex = qspec
                        .background_color
                        .as_deref()
                        .filter(|c| has_visible_color(c))
                        .map(|c| clean_hex(c, "EFF6FF"))
                        .unwrap_or_else(|| clean_hex(&style.colors.callout_bg, "F1F5F9"));

                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    write_empty(&mut w, "w:pStyle", &[("w:val", "OneDocQuote")])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    write_empty(
                        &mut w,
                        "w:left",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "24"),
                            ("w:space", "10"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", &fill_hex),
                        ],
                    )?;
                    write_empty(&mut w, "w:ind", &[("w:left", "280"), ("w:right", "180")])?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "120"), ("w:after", "140"), ("w:line", "320")],
                    )?;
                    end_el(&mut w, "w:pPr")?;

                    if let Some(t) = title {
                        if !t.trim().is_empty() {
                            let mut title_run = TextRun::plain(format!("{}\n", t));
                            title_run.bold = Some(true);
                            title_run.color = Some(style.colors.primary.clone());
                            write_run(&mut w, qspec, &title_run)?;
                        }
                    }
                    write_run(&mut w, qspec, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::CodeBlock { code, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    for edge in ["w:top", "w:left", "w:bottom", "w:right"] {
                        write_empty(
                            &mut w,
                            edge,
                            &[
                                ("w:val", "single"),
                                ("w:sz", "4"),
                                ("w:space", "6"),
                                ("w:color", "E2E8F0"),
                            ],
                        )?;
                    }
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", "F8FAFC"),
                        ],
                    )?;
                    write_empty(&mut w, "w:ind", &[("w:left", "180"), ("w:right", "180")])?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "100"), ("w:after", "140"), ("w:line", "270")],
                    )?;
                    end_el(&mut w, "w:pPr")?;

                    let mut code_spec = style.typography.body.clone();
                    code_spec.font_en = "Consolas".to_string();
                    code_spec.size_pt = 9.5;
                    code_spec.color = "#1E293B".to_string();
                    code_spec.bold = false;
                    write_run(&mut w, &code_spec, &TextRun::plain(code))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Table {
                    caption,
                    headers,
                    rows,
                    col_widths,
                    col_aligns,
                    header_runs,
                    row_runs,
                    ..
                } => {
                    write_table_block(
                        &mut w,
                        style,
                        geom.content_twips,
                        caption.as_deref(),
                        headers,
                        rows,
                        col_widths.as_deref(),
                        col_aligns.as_deref(),
                        header_runs.as_deref(),
                        row_runs.as_deref(),
                    )?;
                }
                DocBlock::Divider {
                    style: div_style, ..
                } => {
                    let is_red = div_style.as_deref() == Some("double_red");
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    if is_red {
                        write_empty(
                            &mut w,
                            "w:bottom",
                            &[
                                ("w:val", "thickThinSmallGap"),
                                ("w:sz", "18"),
                                ("w:space", "4"),
                                ("w:color", "CC0000"),
                            ],
                        )?;
                    } else {
                        let b_hex = clean_hex(&style.colors.border, "CBD5E1");
                        let sz = pt_to_eighth_pt(0.75).to_string();
                        write_empty(
                            &mut w,
                            "w:bottom",
                            &[
                                ("w:val", "single"),
                                ("w:sz", &sz),
                                ("w:space", "4"),
                                ("w:color", &b_hex),
                            ],
                        )?;
                    }
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "100"), ("w:after", "160"), ("w:line", "120")],
                    )?;
                    end_el(&mut w, "w:pPr")?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::PageBreak { .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:r", &[])?;
                    write_empty(&mut w, "w:br", &[("w:type", "page")])?;
                    end_el(&mut w, "w:r")?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Image {
                    src,
                    alt,
                    caption,
                    width_mm,
                    align,
                    ..
                } => {
                    write_image_block(
                        &mut w,
                        style,
                        &mut manifest,
                        &mut next_doc_pr_id,
                        base_dir,
                        extra_assets,
                        geom.content_w_mm,
                        geom.content_h_mm,
                        src,
                        alt.as_deref(),
                        caption.as_deref(),
                        *width_mm,
                        align.as_deref(),
                    )?;
                }
                DocBlock::Toc {
                    title, max_level, ..
                } => {
                    write_toc_block(
                        &mut w,
                        style,
                        geom.content_twips,
                        title.as_deref(),
                        *max_level,
                        &heading_previews,
                    )?;
                }
                DocBlock::SectionBreak { .. } => {}
            }
        }

        // Section properties: inline paragraph sectPr for non-final sections, body-level for last section
        if s_idx + 1 < sections.len() {
            start_el(&mut w, "w:p", &[])?;
            start_el(&mut w, "w:pPr", &[])?;
            write_sect_pr(
                &mut w,
                style,
                &sec.cfg,
                geom,
                &section_hf_refs[s_idx],
                s_idx == 0,
            )?;
            end_el(&mut w, "w:pPr")?;
            end_el(&mut w, "w:p")?;
        } else {
            write_sect_pr(
                &mut w,
                style,
                &sec.cfg,
                geom,
                &section_hf_refs[s_idx],
                s_idx == 0,
            )?;
        }
    }

    end_el(&mut w, "w:body")?;
    end_el(&mut w, "w:document")?;
    let doc_xml = finish_writer(w)?;
    Ok((doc_xml, manifest, ordered_list_count))
}
