use super::body_emitter::{push_raw_element, BodyElement, EmittedImage};
use super::media_renderer::{emit_image_block, emit_toc_block, HeadingPreview};
use super::sections::SectionGeometry;
use super::style_builder::{write_ppr_from_spec, write_run};
use super::table_renderer::emit_table_block;
use crate::models::{DocBlock, StyleProfile, TextRun};
use crate::numbering::{resolve_heading_display_text_for_export, ComputedHeadingDisplay};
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
    geom: &SectionGeometry,
    heading_display: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
    heading_previews: &[HeadingPreview],
    next_ordered_num_id: &mut usize,
    next_doc_pr_id: &mut usize,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(), String> {
    match block {
        DocBlock::Title { text, .. } => push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.title,
                Some("OneDocTitle"),
                Some(false),
                None,
            )?;
            write_run(w, &style.typography.title, &TextRun::plain(text))?;
            end_el(w, "w:p")
        }),
        DocBlock::Subtitle { text, .. } => push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.subtitle,
                Some("OneDocSubtitle"),
                Some(false),
                None,
            )?;
            write_run(w, &style.typography.subtitle, &TextRun::plain(text))?;
            end_el(w, "w:p")
        }),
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
                heading_display,
            );

            let (style_id, spec) = match lvl {
                1 => ("Heading1", &style.typography.h1),
                2 => ("Heading2", &style.typography.h2),
                3 => ("Heading3", &style.typography.h3),
                _ => ("Heading4", &style.typography.h4),
            };

            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                write_ppr_from_spec(w, spec, Some(style_id), Some(false), None)?;
                write_run(w, spec, &TextRun::plain(&display_text))?;
                end_el(w, "w:p")
            })
        }
        DocBlock::Paragraph {
            runs,
            indent,
            align,
            ..
        } => push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.body,
                Some("Normal"),
                *indent,
                align.as_deref(),
            )?;
            if runs.is_empty() {
                write_run(w, &style.typography.body, &TextRun::plain(""))?;
            } else {
                for r in runs {
                    write_run(w, &style.typography.body, r)?;
                }
            }
            end_el(w, "w:p")
        }),
        DocBlock::List { ordered, items, .. } => {
            let num_id = if *ordered {
                let id = *next_ordered_num_id;
                *next_ordered_num_id += 1;
                id.to_string()
            } else {
                "1".to_string()
            };
            for item_runs in items {
                push_raw_element(elements, |w| {
                    start_el(w, "w:p", &[])?;
                    start_el(w, "w:pPr", &[])?;
                    write_empty(w, "w:pStyle", &[("w:val", "Normal")])?;
                    start_el(w, "w:numPr", &[])?;
                    write_empty(w, "w:ilvl", &[("w:val", "0")])?;
                    write_empty(w, "w:numId", &[("w:val", &num_id)])?;
                    end_el(w, "w:numPr")?;
                    write_empty(
                        w,
                        "w:spacing",
                        &[("w:before", "40"), ("w:after", "80"), ("w:line", "320")],
                    )?;
                    end_el(w, "w:pPr")?;

                    for r in item_runs {
                        write_run(w, &style.typography.body, r)?;
                    }
                    end_el(w, "w:p")
                })?;
            }
            Ok(())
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

            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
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

                if let Some(t) = title {
                    if !t.trim().is_empty() {
                        let mut title_run = TextRun::plain(format!("{}\n", t));
                        title_run.bold = Some(true);
                        title_run.color = Some(style.colors.primary.clone());
                        write_run(w, qspec, &title_run)?;
                    }
                }
                write_run(w, qspec, &TextRun::plain(text))?;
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
        DocBlock::PageBreak { .. } => push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            start_el(w, "w:r", &[])?;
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
        ),
        DocBlock::SectionBreak { .. } => Ok(()),
    }
}
