use super::body_emitter::{
    push_raw_element, BodyElement, EmissionMode, EmittedImage, PreparedImage,
};
use super::style_builder::{
    write_ppr_from_spec, write_rpr_from_spec, write_run, write_styleref_ppr, write_styleref_run,
};
use crate::common::image::{
    classify_safe_img_src, decode_data_uri_image, parse_image_dimensions, sniff_image_format,
    ImageSrcKind,
};
use crate::models::{DocBlock, DocDocument, FieldCacheHints, StyleProfile, TextRun};
use crate::numbering::{
    compute_heading_display, resolve_heading_display_text_for_export, ComputedHeadingDisplay,
};
use crate::ooxml::spec::{map_align, A_NS, PIC_NS};
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::Writer;
use std::collections::{BTreeMap, HashMap};
use std::io::Cursor;
use std::path::Path;
fn resolve_image_source(
    src: &str,
    _base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    match classify_safe_img_src(src)? {
        ImageSrcKind::Empty => Err("图片源路径为空".to_string()),
        ImageSrcKind::HttpUrl(_) => Err("暂不支持直接嵌入远程 HTTP 图片".to_string()),
        ImageSrcKind::Asset(norm_key) | ImageSrcKind::LegacyAsset(norm_key) => {
            let assets = extra_assets
                .ok_or_else(|| format!("未提供 .od 内嵌资源映射，无法加载: {norm_key}"))?;
            let bytes = assets
                .get(&norm_key)
                .ok_or_else(|| format!("未在 .od 内嵌资源中找到图片: {norm_key}"))?;
            let (ext, mime) = sniff_image_format(bytes)
                .ok_or_else(|| format!("无法识别内嵌资源图片格式: {norm_key}"))?;
            Ok((bytes.clone(), ext, mime))
        }
        ImageSrcKind::RasterDataUri(uri) => decode_data_uri_image(&uri),
    }
}

pub(super) fn write_prepared_image_xml(
    w: &mut Writer<Cursor<Vec<u8>>>,
    img: &PreparedImage,
    rid: &str,
    filename: &str,
) -> Result<(), String> {
    let doc_pr_id_s = img.doc_pr_id.to_string();
    let cx_s = img.cx.to_string();
    let cy_s = img.cy.to_string();
    let shape_name = format!("Image {}", img.doc_pr_id);

    start_el(w, "w:p", &[])?;
    start_el(w, "w:pPr", &[])?;
    write_empty(w, "w:pStyle", &[("w:val", &img.body_style_id)])?;
    write_empty(
        w,
        "w:spacing",
        &[
            ("w:before", "120"),
            ("w:after", "120"),
            ("w:line", "240"),
            ("w:lineRule", "auto"),
        ],
    )?;
    write_empty(
        w,
        "w:ind",
        &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
    )?;
    write_empty(w, "w:jc", &[("w:val", img.align_val)])?;
    end_el(w, "w:pPr")?;

    start_el(w, "w:r", &[])?;
    start_el(w, "w:drawing", &[])?;
    start_el(
        w,
        "wp:inline",
        &[
            ("distT", "0"),
            ("distB", "0"),
            ("distL", "0"),
            ("distR", "0"),
        ],
    )?;
    write_empty(w, "wp:extent", &[("cx", &cx_s), ("cy", &cy_s)])?;
    write_empty(
        w,
        "wp:effectExtent",
        &[("l", "0"), ("t", "0"), ("r", "0"), ("b", "0")],
    )?;
    write_empty(
        w,
        "wp:docPr",
        &[
            ("id", &doc_pr_id_s),
            ("name", &shape_name),
            ("descr", &img.descr),
        ],
    )?;
    start_el(w, "wp:cNvGraphicFramePr", &[])?;
    write_empty(
        w,
        "a:graphicFrameLocks",
        &[("xmlns:a", A_NS), ("noChangeAspect", "1")],
    )?;
    end_el(w, "wp:cNvGraphicFramePr")?;

    start_el(w, "a:graphic", &[("xmlns:a", A_NS)])?;
    start_el(
        w,
        "a:graphicData",
        &[(
            "uri",
            "http://schemas.openxmlformats.org/drawingml/2006/picture",
        )],
    )?;
    start_el(w, "pic:pic", &[("xmlns:pic", PIC_NS)])?;
    start_el(w, "pic:nvPicPr", &[])?;
    write_empty(
        w,
        "pic:cNvPr",
        &[
            ("id", &doc_pr_id_s),
            ("name", filename),
            ("descr", &img.descr),
        ],
    )?;
    write_empty(w, "pic:cNvPicPr", &[])?;
    end_el(w, "pic:nvPicPr")?;

    start_el(w, "pic:blipFill", &[])?;
    write_empty(w, "a:blip", &[("r:embed", rid)])?;
    start_el(w, "a:stretch", &[])?;
    write_empty(w, "a:fillRect", &[])?;
    end_el(w, "a:stretch")?;
    end_el(w, "pic:blipFill")?;

    start_el(w, "pic:spPr", &[])?;
    start_el(w, "a:xfrm", &[])?;
    write_empty(w, "a:off", &[("x", "0"), ("y", "0")])?;
    write_empty(w, "a:ext", &[("cx", &cx_s), ("cy", &cy_s)])?;
    end_el(w, "a:xfrm")?;
    start_el(w, "a:prstGeom", &[("prst", "rect")])?;
    write_empty(w, "a:avLst", &[])?;
    end_el(w, "a:prstGeom")?;
    end_el(w, "pic:spPr")?;

    end_el(w, "pic:pic")?;
    end_el(w, "a:graphicData")?;
    end_el(w, "a:graphic")?;
    end_el(w, "wp:inline")?;
    end_el(w, "w:drawing")?;
    end_el(w, "w:r")?;
    end_el(w, "w:p")
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_image_block(
    elements: &mut Vec<BodyElement>,
    images: &mut Vec<EmittedImage>,
    style: &StyleProfile,
    next_doc_pr_id: &mut usize,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    content_w_mm: f64,
    content_h_mm: f64,
    src: &str,
    alt: Option<&str>,
    caption: Option<&str>,
    width_mm: Option<f64>,
    align: Option<&str>,
    mode: &EmissionMode,
) -> Result<(), String> {
    let style_ref = mode.style_ref_ctx();
    let body_style_id = mode.body_style_id().to_string();
    let align_val = map_align(align.unwrap_or("center"));

    match resolve_image_source(src, base_dir, extra_assets) {
        Ok((bytes, ext, mime)) => {
            let (px_w, px_h) = parse_image_dimensions(&bytes);
            let max_w_emu = (content_w_mm.max(20.0) * 36000.0).round() as i64;
            let max_h_emu = (content_h_mm.max(20.0) * 36000.0).round() as i64;

            let desired_cx = match width_mm {
                Some(mm) if mm.is_finite() && mm > 0.0 => (mm * 36000.0).round() as i64,
                _ => ((px_w as f64) * 9525.0).round() as i64,
            };
            let mut cx = desired_cx.max(36000).min(max_w_emu);
            let mut cy = ((cx as f64) * (px_h.max(1) as f64) / (px_w.max(1) as f64)).round() as i64;
            cy = cy.max(36000);
            if cy > max_h_emu && max_h_emu > 36000 {
                let scale = (max_h_emu as f64) / (cy as f64);
                cy = max_h_emu;
                cx = ((cx as f64) * scale).round() as i64;
                cx = cx.max(36000);
            }

            let doc_pr_id = *next_doc_pr_id;
            *next_doc_pr_id += 1;
            let image_idx = images.len();
            images.push(EmittedImage { bytes, ext, mime });
            elements.push(BodyElement::Image(PreparedImage {
                image_idx,
                doc_pr_id,
                descr: alt.unwrap_or("").to_string(),
                align_val,
                cx,
                cy,
                body_style_id: body_style_id.clone(),
            }));
        }
        Err(reason) => {
            let label = alt.filter(|s| !s.trim().is_empty()).unwrap_or(src);
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                if style_ref.is_some() {
                    write_styleref_ppr(
                        w,
                        Some(&body_style_id),
                        false,
                        Some(false),
                        Some(align_val),
                        style.typography.body.size_pt,
                    )?;
                } else {
                    write_ppr_from_spec(
                        w,
                        &style.typography.caption,
                        Some("Normal"),
                        Some(false),
                        Some(align_val),
                    )?;
                }
                let mut run = TextRun::plain(format!("[图片未加载: {} ({})]", label, reason));
                run.color = Some(style.colors.muted.clone());
                if style_ref.is_some() {
                    write_styleref_run(w, &run, (style.typography.caption.size_pt - 1.0).max(8.5))?;
                } else {
                    write_run(w, &style.typography.caption, &run)?;
                }
                end_el(w, "w:p")
            })?;
        }
    }

    if let Some(cap) = caption {
        if !cap.trim().is_empty() {
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                if let Some(ctx) = style_ref {
                    write_styleref_ppr(
                        w,
                        Some(ctx.role_style_id("caption", "OneDocCaption")),
                        false,
                        None,
                        None,
                        style.typography.body.size_pt,
                    )?;
                    write_styleref_run(
                        w,
                        &TextRun::plain(cap),
                        (style.typography.caption.size_pt - 1.0).max(8.5),
                    )?;
                } else {
                    write_ppr_from_spec(
                        w,
                        &style.typography.caption,
                        Some("OneDocCaption"),
                        Some(false),
                        None,
                    )?;
                    write_run(w, &style.typography.caption, &TextRun::plain(cap))?;
                }
                end_el(w, "w:p")
            })?;
        }
    }

    Ok(())
}

pub(super) struct HeadingPreview {
    pub(super) block_id: String,
    pub(super) level: u8,
    pub(super) display_text: String,
    pub(super) approx_page: usize,
}

pub(super) fn scan_document_outline(
    doc: &DocDocument,
    numbering: &crate::models::HeadingNumbering,
    heading_display: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
) -> (Vec<HeadingPreview>, usize, bool) {
    let mut previews = Vec::new();
    let mut ordered_list_count = 0usize;
    let mut has_toc = false;
    let mut approx_page = 1usize;
    let mut line_budget = 0usize;

    for block in &doc.blocks {
        match block {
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
                    numbering,
                    heading_display,
                );
                previews.push(HeadingPreview {
                    block_id: id.clone(),
                    level: lvl,
                    display_text,
                    approx_page,
                });
                line_budget += 2;
            }
            DocBlock::List { ordered, items, .. } => {
                if *ordered {
                    ordered_list_count += 1;
                }
                line_budget += items.len().max(1);
            }
            DocBlock::Toc { .. } => {
                has_toc = true;
                line_budget += 4;
            }
            DocBlock::PageBreak { .. } | DocBlock::SectionBreak { .. } => {
                approx_page += 1;
                line_budget = 0;
            }
            DocBlock::Table { rows, .. } => {
                line_budget += rows.len() + 3;
            }
            DocBlock::Paragraph { runs, .. } => {
                let chars: usize = runs.iter().map(|r| r.text.chars().count()).sum();
                line_budget += (chars / 36).max(1);
            }
            DocBlock::Image { .. } => {
                line_budget += 10;
            }
            DocBlock::CodeBlock { code, .. } => {
                line_budget += code.lines().count().max(2);
            }
            DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Quote { .. }
            | DocBlock::Divider { .. } => {
                line_budget += 2;
            }
        }
        if line_budget >= 32 {
            approx_page += line_budget / 32;
            line_budget %= 32;
        }
    }

    (previews, ordered_list_count, has_toc)
}

/// Computes initial heuristic page estimates for headings included in any `DocBlock::Toc`.
pub(crate) fn collect_toc_heading_estimates(
    doc: &DocDocument,
    style: &StyleProfile,
) -> BTreeMap<String, usize> {
    let max_toc_level = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            DocBlock::Toc { max_level, .. } => Some(max_level.unwrap_or(3).clamp(1, 4)),
            _ => None,
        })
        .max();
    let Some(max_lvl) = max_toc_level else {
        return BTreeMap::new();
    };
    let heading_display = if style.numbering.enabled {
        Some(compute_heading_display(&doc.blocks, &style.numbering))
    } else {
        None
    };
    let (previews, _, _) = scan_document_outline(doc, &style.numbering, heading_display.as_ref());
    previews
        .into_iter()
        .filter(|h| h.level <= max_lvl)
        .map(|h| (h.block_id, h.approx_page))
        .collect()
}

fn builtin_toc_style_id(level: u8) -> &'static str {
    match level {
        1 => "TOC1",
        2 => "TOC2",
        3 => "TOC3",
        _ => "TOC4",
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_toc_block(
    elements: &mut Vec<BodyElement>,
    style: &StyleProfile,
    content_twips: i64,
    title: Option<&str>,
    max_level: Option<u8>,
    heading_previews: &[HeadingPreview],
    field_cache_hints: Option<&FieldCacheHints>,
    mode: &EmissionMode,
) -> Result<(), String> {
    let style_ref = mode.style_ref_ctx();
    let body_style_id = mode.body_style_id();
    let converged = field_cache_hints.is_some_and(|h| h.converged);
    let max_lvl = max_level.unwrap_or(3).clamp(1, 4);
    let toc_title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("目录");

    // TOC heading paragraph (styled cleanly using Normal so it isn't included inside TOC itself)
    let mut title_spec = style.typography.h1.clone();
    title_spec.first_line_indent_chars = 0.0;
    title_spec.space_before_pt = 12.0;
    title_spec.space_after_pt = 8.0;
    push_raw_element(elements, |w| {
        start_el(w, "w:p", &[])?;
        if style_ref.is_some() {
            write_styleref_ppr(
                w,
                Some(body_style_id),
                false,
                Some(false),
                None,
                style.typography.body.size_pt,
            )?;
            write_styleref_run(
                w,
                &TextRun::plain(toc_title),
                (title_spec.size_pt - 1.0).max(8.5),
            )?;
        } else {
            write_ppr_from_spec(w, &title_spec, Some("Normal"), Some(false), None)?;
            write_run(w, &title_spec, &TextRun::plain(toc_title))?;
        }
        end_el(w, "w:p")
    })?;

    // Field begin + instruction + separate
    let instr = format!(" TOC \\o \"1-{}\" \\h \\z \\u ", max_lvl);
    push_raw_element(elements, |w| {
        start_el(w, "w:p", &[])?;
        start_el(w, "w:pPr", &[])?;
        write_empty(w, "w:pStyle", &[("w:val", body_style_id)])?;
        write_empty(
            w,
            "w:ind",
            &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
        )?;
        write_empty(
            w,
            "w:spacing",
            &[("w:before", "0"), ("w:after", "0"), ("w:line", "240")],
        )?;
        end_el(w, "w:pPr")?;
        start_el(w, "w:r", &[])?;
        if converged {
            write_empty(w, "w:fldChar", &[("w:fldCharType", "begin")])?;
        } else {
            write_empty(
                w,
                "w:fldChar",
                &[("w:fldCharType", "begin"), ("w:dirty", "true")],
            )?;
        }
        end_el(w, "w:r")?;
        start_el(w, "w:r", &[])?;
        {
            let mut el = BytesStart::new("w:instrText");
            el.push_attribute(("xml:space", "preserve"));
            w.write_event(Event::Start(el)).map_err(|e| e.to_string())?;
            w.write_event(Event::Text(BytesText::from_escaped(&instr)))
                .map_err(|e| e.to_string())?;
            w.write_event(Event::End(BytesEnd::new("w:instrText")))
                .map_err(|e| e.to_string())?;
        }
        end_el(w, "w:r")?;
        start_el(w, "w:r", &[])?;
        write_empty(w, "w:fldChar", &[("w:fldCharType", "separate")])?;
        end_el(w, "w:r")?;
        end_el(w, "w:p")
    })?;

    // Pre-populated static heading preview lines
    let filtered: Vec<&HeadingPreview> = heading_previews
        .iter()
        .filter(|h| h.level <= max_lvl)
        .collect();
    let tab_pos = content_twips.max(2000).to_string();
    let mut toc_item_spec = style.typography.body.clone();
    toc_item_spec.first_line_indent_chars = 0.0;
    toc_item_spec.size_pt = toc_item_spec.size_pt.min(11.5);

    if filtered.is_empty() {
        push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            if style_ref.is_some() {
                write_styleref_ppr(
                    w,
                    Some(body_style_id),
                    false,
                    Some(false),
                    Some("left"),
                    style.typography.body.size_pt,
                )?;
            } else {
                write_ppr_from_spec(w, &toc_item_spec, Some("Normal"), Some(false), Some("left"))?;
            }
            let mut r = TextRun::plain("（在 Word 中更新域即可刷新目录页码）");
            r.color = Some(style.colors.muted.clone());
            if style_ref.is_some() {
                write_styleref_run(w, &r, (toc_item_spec.size_pt - 1.0).max(8.5))?;
            } else {
                write_run(w, &toc_item_spec, &r)?;
            }
            end_el(w, "w:p")
        })?;
    } else {
        for h in filtered {
            let left_ind = ((h.level.saturating_sub(1)) as i64 * 320).to_string();
            let toc_style_id = style_ref
                .map(|c| c.toc_style_id(h.level))
                .unwrap_or_else(|| builtin_toc_style_id(h.level));
            let page_num = field_cache_hints
                .and_then(|hints| hints.heading_pages.get(&h.block_id).copied())
                .unwrap_or(h.approx_page);
            let page_str = page_num.to_string();

            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                start_el(w, "w:pPr", &[])?;
                write_empty(w, "w:pStyle", &[("w:val", toc_style_id)])?;
                start_el(w, "w:tabs", &[])?;
                write_empty(
                    w,
                    "w:tab",
                    &[("w:val", "right"), ("w:leader", "dot"), ("w:pos", &tab_pos)],
                )?;
                end_el(w, "w:tabs")?;
                if style_ref.is_none() {
                    write_empty(
                        w,
                        "w:spacing",
                        &[
                            ("w:before", "40"),
                            ("w:after", "60"),
                            ("w:line", "280"),
                            ("w:lineRule", "auto"),
                        ],
                    )?;
                    write_empty(
                        w,
                        "w:ind",
                        &[
                            ("w:left", &left_ind),
                            ("w:firstLineChars", "0"),
                            ("w:firstLine", "0"),
                        ],
                    )?;
                    write_empty(w, "w:jc", &[("w:val", "left")])?;
                }
                end_el(w, "w:pPr")?;

                let mut title_run = TextRun::plain(&h.display_text);
                if h.level == 1 {
                    title_run.bold = Some(true);
                }
                if style_ref.is_some() {
                    write_styleref_run(w, &title_run, (toc_item_spec.size_pt - 1.0).max(8.5))?;
                    start_el(w, "w:r", &[])?;
                    write_empty(w, "w:tab", &[])?;
                    end_el(w, "w:r")?;
                    write_styleref_run(
                        w,
                        &TextRun::plain(&page_str),
                        (toc_item_spec.size_pt - 1.0).max(8.5),
                    )?;
                } else {
                    write_run(w, &toc_item_spec, &title_run)?;

                    start_el(w, "w:r", &[])?;
                    write_rpr_from_spec(w, &toc_item_spec, None, None, None, None, false)?;
                    write_empty(w, "w:tab", &[])?;
                    end_el(w, "w:r")?;

                    write_run(w, &toc_item_spec, &TextRun::plain(&page_str))?;
                }
                end_el(w, "w:p")
            })?;
        }
    }

    // Field end paragraph
    push_raw_element(elements, |w| {
        start_el(w, "w:p", &[])?;
        start_el(w, "w:pPr", &[])?;
        write_empty(
            w,
            "w:spacing",
            &[("w:before", "0"), ("w:after", "140"), ("w:line", "240")],
        )?;
        end_el(w, "w:pPr")?;
        start_el(w, "w:r", &[])?;
        write_empty(w, "w:fldChar", &[("w:fldCharType", "end")])?;
        end_el(w, "w:r")?;
        end_el(w, "w:p")
    })
}
