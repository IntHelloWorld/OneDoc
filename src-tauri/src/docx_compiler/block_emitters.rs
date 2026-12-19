use super::body_emitter::{push_raw_element, BodyElement, EmissionMode, EmittedImage};
use super::media_renderer::{emit_image_block, emit_toc_block, HeadingPreview};
use super::sections::SectionGeometry;
use super::style_builder::{write_run, RoleFormatting};
use super::table_renderer::emit_table_block;
use crate::models::{DocBlock, FieldCacheHints, ParagraphArtwork, StyleProfile, TextRun};
use crate::numbering::{plan::heading_display_runs, ComputedHeadingDisplay};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::pt_to_eighth_pt;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

/// Emits top-level `<w:body>` elements for one `DocBlock` into `elements`.
#[allow(clippy::too_many_arguments)]
pub(super) fn emit_block(
    elements: &mut Vec<BodyElement>,
    images: &mut Vec<EmittedImage>,
    style: &StyleProfile,
    block: &DocBlock,
    next_block: Option<&DocBlock>,
    geom: &SectionGeometry,
    heading_display: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
    heading_previews: &[HeadingPreview],
    field_cache_hints: Option<&FieldCacheHints>,
    next_ordered_num_id: &mut usize,
    next_doc_pr_id: &mut usize,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    mode: &EmissionMode,
) -> Result<(), String> {
    let style_ref = mode.style_ref_ctx();
    match block {
        DocBlock::Title { text, .. } | DocBlock::Subtitle { text, .. } => {
            push_raw_element(elements, |w| {
                let role = if matches!(block, DocBlock::Title { .. }) {
                    RoleFormatting::new(mode, style, "title", "OneDocTitle")
                } else {
                    RoleFormatting::new(mode, style, "subtitle", "OneDocSubtitle")
                };
                start_el(w, "w:p", &[])?;
                role.paragraph(w, None, None)?;
                role.run(w, &TextRun::plain(text))?;
                end_el(w, "w:p")
            })
        }
        DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            numbered,
            layout_ref,
            runs,
        } => {
            let lvl = (*level).clamp(1, 4);
            let (key, standard_id) = match lvl {
                1 => ("h1", "Heading1"),
                2 => ("h2", "Heading2"),
                3 => ("h3", "Heading3"),
                _ => ("h4", "Heading4"),
            };
            let layout = layout_ref
                .as_deref()
                .map(|id| crate::models::resolve_heading_layout(style.layouts(), *level, id))
                .transpose()?;
            let role = RoleFormatting::new(mode, style, key, standard_id)
                .with_heading_options(*numbered, layout)?;
            if let Some(runs) = runs {
                crate::models::validate_heading_runs(text, runs)?;
            }
            let (prefix, display) = if role.has_native_heading_style() {
                (None, None)
            } else {
                (num_prefix.as_deref(), heading_display)
            };
            let display_runs = heading_display_runs(
                id,
                lvl,
                text,
                runs.as_deref(),
                prefix,
                &style.numbering,
                display,
            );
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                role.paragraph(w, None, None)?;
                role.runs(w, &display_runs)?;
                end_el(w, "w:p")
            })
        }
        DocBlock::Paragraph {
            runs,
            indent,
            align,
            layout_ref,
            artwork,
            ..
        } => {
            let role = RoleFormatting::new(mode, style, "body", "Normal")
                .with_paragraph_layout(layout_ref.as_deref())?;
            let anchors = match artwork.as_deref() {
                Some(ParagraphArtwork::Inline {
                    display,
                    width_emu,
                    height_emu,
                }) => {
                    elements.push(super::artwork::inline(
                        &role,
                        *indent,
                        align.as_deref(),
                        display,
                        (*width_emu, *height_emu),
                        images,
                        next_doc_pr_id,
                    )?);
                    return Ok(());
                }
                Some(ParagraphArtwork::Wrap { shapes }) => shapes.as_slice(),
                None => &[],
            };
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                role.paragraph(w, *indent, align.as_deref())?;
                super::artwork::write_wrap(w, anchors, next_doc_pr_id)?;
                // An authored blank uses the mark in pPr as its sole font source.
                let named_blank = layout_ref.is_some()
                    && runs.iter().all(|run| {
                        run.text.is_empty() && run.math.is_none() && !run.has_text_style()
                    });
                if runs.is_empty() && layout_ref.is_none() {
                    role.run(w, &TextRun::plain(""))?;
                } else if !named_blank {
                    role.runs(w, runs)?;
                }
                end_el(w, "w:p")
            })
        }
        DocBlock::List { ordered, items, .. } => {
            let num_id = if *ordered {
                let id = *next_ordered_num_id;
                *next_ordered_num_id += 1;
                id.to_string()
            } else {
                style_ref
                    .map(|c| c.list_bullet_num_id.clone())
                    .unwrap_or_else(|| "1".to_string())
            };
            let list_style_id = mode.body_style_id();
            let role = RoleFormatting::new(mode, style, "body", "Normal");
            for item_runs in items {
                push_raw_element(elements, |w| {
                    start_el(w, "w:p", &[])?;
                    start_el(w, "w:pPr", &[])?;
                    write_empty(w, "w:pStyle", &[("w:val", list_style_id)])?;
                    start_el(w, "w:numPr", &[])?;
                    write_empty(w, "w:ilvl", &[("w:val", "0")])?;
                    write_empty(w, "w:numId", &[("w:val", &num_id)])?;
                    end_el(w, "w:numPr")?;
                    if style_ref.is_none() {
                        write_empty(
                            w,
                            "w:spacing",
                            &[("w:before", "40"), ("w:after", "80"), ("w:line", "320")],
                        )?;
                    }
                    end_el(w, "w:pPr")?;

                    role.runs(w, item_runs)?;
                    end_el(w, "w:p")
                })?;
            }
            Ok(())
        }
        DocBlock::Quote { title, text, .. } => {
            let qspec = &style.typography.quote;
            let role = RoleFormatting::new(mode, style, "quote", "OneDocQuote");
            let border_hex = clean_hex(&style.colors.primary, "2563EB");
            let fill_hex = qspec
                .background_color
                .as_deref()
                .filter(|c| has_visible_color(c))
                .map(|c| clean_hex(c, "EFF6FF"))
                .unwrap_or_else(|| clean_hex(&style.colors.callout_bg, "F1F5F9"));

            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                if style_ref.is_some() {
                    role.paragraph(w, None, None)?;
                } else {
                    start_el(w, "w:pPr", &[])?;
                    write_empty(w, "w:pStyle", &[("w:val", "OneDocQuote")])?;
                    start_el(w, "w:pBdr", &[])?;
                    write_empty(
                        w,
                        "w:left",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "24"),
                            ("w:space", "10"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    end_el(w, "w:pBdr")?;
                    write_empty(
                        w,
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", &fill_hex),
                        ],
                    )?;
                    write_empty(w, "w:ind", &[("w:left", "280"), ("w:right", "180")])?;
                    write_empty(
                        w,
                        "w:spacing",
                        &[("w:before", "120"), ("w:after", "140"), ("w:line", "320")],
                    )?;
                    end_el(w, "w:pPr")?;
                }

                if let Some(t) = title {
                    if !t.trim().is_empty() {
                        let mut title_run = TextRun::plain(format!("{}\n", t));
                        title_run.bold = Some(true);
                        title_run.color = Some(style.colors.primary.clone());
                        role.run(w, &title_run)?;
                    }
                }
                role.run(w, &TextRun::plain(text))?;
                end_el(w, "w:p")
            })
        }
        DocBlock::CodeBlock { code, .. } => push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            start_el(w, "w:pBdr", &[])?;
            for edge in ["w:top", "w:left", "w:bottom", "w:right"] {
                write_empty(
                    w,
                    edge,
                    &[
                        ("w:val", "single"),
                        ("w:sz", "4"),
                        ("w:space", "6"),
                        ("w:color", "E2E8F0"),
                    ],
                )?;
            }
            end_el(w, "w:pBdr")?;
            write_empty(
                w,
                "w:shd",
                &[
                    ("w:val", "clear"),
                    ("w:color", "auto"),
                    ("w:fill", "F8FAFC"),
                ],
            )?;
            write_empty(w, "w:ind", &[("w:left", "180"), ("w:right", "180")])?;
            write_empty(
                w,
                "w:spacing",
                &[("w:before", "100"), ("w:after", "140"), ("w:line", "270")],
            )?;
            end_el(w, "w:pPr")?;

            let mut code_spec = style.typography.body.clone();
            code_spec.font_en = "Consolas".to_string();
            code_spec.size_pt = 9.5;
            code_spec.color = "#1E293B".to_string();
            code_spec.bold = false;
            write_run(w, &code_spec, &TextRun::plain(code))?;
            end_el(w, "w:p")
        }),
        DocBlock::Table {
            caption,
            headers,
            rows,
            col_widths,
            col_aligns,
            header_runs,
            row_runs,
            grid,
            ..
        } => emit_table_block(
            elements,
            style,
            geom.content_twips,
            caption.as_deref(),
            headers,
            rows,
            col_widths.as_deref(),
            col_aligns.as_deref(),
            header_runs.as_deref(),
            row_runs.as_deref(),
            grid.as_deref(),
            matches!(
                next_block,
                Some(DocBlock::Paragraph { .. } | DocBlock::Heading { .. })
            ),
            mode,
        ),
        DocBlock::Divider {
            style: div_style, ..
        } => {
            let is_red = div_style.as_deref() == Some("double_red");
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                start_el(w, "w:pPr", &[])?;
                start_el(w, "w:pBdr", &[])?;
                if is_red {
                    write_empty(
                        w,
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
                        w,
                        "w:bottom",
                        &[
                            ("w:val", "single"),
                            ("w:sz", &sz),
                            ("w:space", "4"),
                            ("w:color", &b_hex),
                        ],
                    )?;
                }
                end_el(w, "w:pBdr")?;
                write_empty(
                    w,
                    "w:spacing",
                    &[("w:before", "100"), ("w:after", "160"), ("w:line", "120")],
                )?;
                end_el(w, "w:pPr")?;
                end_el(w, "w:p")
            })
        }
        DocBlock::PageBreak { layout_ref, .. } => push_raw_element(elements, |w| {
            let role = layout_ref
                .as_deref()
                .map(|id| {
                    RoleFormatting::new(mode, style, "body", "Normal")
                        .with_paragraph_layout(Some(id))
                })
                .transpose()?;
            start_el(w, "w:p", &[])?;
            if let Some(role) = &role {
                role.paragraph(w, None, None)?;
            }
            start_el(w, "w:r", &[])?;
            if let Some(role) = &role {
                role.break_run_properties(w)?;
            }
            write_empty(w, "w:br", &[("w:type", "page")])?;
            end_el(w, "w:r")?;
            end_el(w, "w:p")
        }),
        DocBlock::Image {
            src,
            alt,
            caption,
            width_mm,
            align,
            layout,
            ..
        } => emit_image_block(
            elements,
            images,
            style,
            next_doc_pr_id,
            base_dir,
            extra_assets,
            geom.content_w_mm,
            geom.content_h_mm,
            src,
            alt.as_deref(),
            caption.as_deref(),
            *width_mm,
            align.as_deref(),
            layout.as_deref(),
            mode,
        ),
        DocBlock::Toc {
            title, max_level, ..
        } => emit_toc_block(
            elements,
            style,
            geom.content_twips,
            title.as_deref(),
            *max_level,
            heading_previews,
            field_cache_hints,
            mode,
        ),
        DocBlock::SectionBreak { .. } => Ok(()),
    }
}
