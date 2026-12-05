use super::body_emitter::{push_raw_element, BodyElement, EmissionMode};
use super::style_builder::{
    write_ppr_from_spec, write_run, write_styleref_ppr, write_styleref_run,
};
use crate::models::{StyleProfile, TextRun};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::pt_to_twips;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
fn parse_inline_markdown_runs(input: &str) -> Vec<TextRun> {
    if input.is_empty() {
        return vec![TextRun::plain("")];
    }
    let mut runs = Vec::new();
    let mut plain_buf = String::new();
    let mut i = 0usize;

    let flush_plain = |buf: &mut String, out: &mut Vec<TextRun>| {
        if !buf.is_empty() {
            out.push(TextRun::plain(std::mem::take(buf)));
        }
    };

    while i < input.len() {
        let rest = &input[i..];
        if let Some(after) = rest.strip_prefix("***") {
            if let Some(end) = after.find("***") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: after[..end].to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 3 + end + 3;
                    continue;
                }
            }
        }
        if let Some(after) = rest.strip_prefix("**") {
            if let Some(end) = after.find("**") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: after[..end].to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 2 + end + 2;
                    continue;
                }
            }
        }
        if let Some(after) = rest.strip_prefix('*') {
            if let Some(end) = after.find('*') {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: after[..end].to_string(),
                        bold: None,
                        italic: Some(true),
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 1 + end + 1;
                    continue;
                }
            }
        }
        if let Some(after) = rest.strip_prefix('`') {
            if let Some(end) = after.find('`') {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: after[..end].to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        code: Some(true),
                        color: None,
                    });
                    i += 1 + end + 1;
                    continue;
                }
            }
        }
        if let Some(after) = rest.strip_prefix("<u>") {
            if let Some(end) = after.find("</u>") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: after[..end].to_string(),
                        bold: None,
                        italic: None,
                        underline: Some(true),
                        code: None,
                        color: None,
                    });
                    i += 3 + end + 4;
                    continue;
                }
            }
        }

        if let Some(ch) = rest.chars().next() {
            plain_buf.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    flush_plain(&mut plain_buf, &mut runs);
    if runs.is_empty() {
        runs.push(TextRun::plain(input));
    }
    runs
}

fn compute_col_twips(content_twips: i64, col_count: usize, col_widths: Option<&[f64]>) -> Vec<i64> {
    if col_count <= 1 {
        return vec![content_twips.max(400)];
    }

    if let Some(raw_weights) = col_widths {
        let positives: Vec<f64> = raw_weights
            .iter()
            .copied()
            .filter(|w| w.is_finite() && *w > 0.0)
            .collect();
        if !positives.is_empty() {
            let avg = positives.iter().sum::<f64>() / positives.len() as f64;
            let weights: Vec<f64> = (0..col_count)
                .map(|c| {
                    raw_weights
                        .get(c)
                        .copied()
                        .filter(|w| w.is_finite() && *w > 0.0)
                        .unwrap_or(avg)
                })
                .collect();
            let total_w = weights.iter().sum::<f64>().max(1e-6);
            let min_col = 300i64.min(content_twips / col_count as i64).max(1);
            let mut widths = Vec::with_capacity(col_count);
            let mut remaining = content_twips;
            for (idx, w) in weights.iter().enumerate() {
                if idx + 1 == col_count {
                    widths.push(remaining.max(min_col));
                } else {
                    let cols_left = (col_count - 1 - idx) as i64;
                    let max_allowed = (remaining - min_col * cols_left).max(min_col);
                    let ideal = ((content_twips as f64) * (*w / total_w)).round() as i64;
                    let chosen = ideal.clamp(min_col, max_allowed);
                    widths.push(chosen);
                    remaining -= chosen;
                }
            }
            return widths;
        }
    }

    let base = content_twips / col_count as i64;
    let rem = content_twips % col_count as i64;
    (0..col_count)
        .map(|i| base + if (i as i64) < rem { 1 } else { 0 })
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_table_block(
    elements: &mut Vec<BodyElement>,
    style: &StyleProfile,
    content_twips: i64,
    caption: Option<&str>,
    headers: &[String],
    rows: &[Vec<String>],
    col_widths: Option<&[f64]>,
    col_aligns: Option<&[String]>,
    header_runs: Option<&[Vec<TextRun>]>,
    row_runs: Option<&[Vec<Vec<TextRun>>]>,
    mode_emit: &EmissionMode,
) -> Result<(), String> {
    let style_ref = mode_emit.style_ref_ctx();
    let mapped_tbl_style = style_ref.and_then(|c| c.role_map.table.as_deref());
    let body_size_pt = style.typography.body.size_pt;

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
                        body_size_pt,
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
                        None,
                        None,
                    )?;
                    write_run(w, &style.typography.caption, &TextRun::plain(cap))?;
                }
                end_el(w, "w:p")
            })?;
        }
    }

    let hr_cols = header_runs.map(|hr| hr.len()).unwrap_or(0);
    let r_cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let rr_cols = row_runs
        .map(|rr| rr.iter().map(|r| r.len()).max().unwrap_or(0))
        .unwrap_or(0);
    let col_count = headers.len().max(hr_cols).max(r_cols).max(rr_cols).max(1);

    let effective_content_twips = content_twips.max(2000);
    let col_twips = compute_col_twips(effective_content_twips, col_count, col_widths);
    let total_w_str = effective_content_twips.to_string();

    let tbl_spec = &style.table;
    let border_hex = clean_hex(&tbl_spec.border_color, "CBD5E1");
    let mode = tbl_spec.style.as_str();

    push_raw_element(elements, |w| {
        start_el(w, "w:tbl", &[])?;
        start_el(w, "w:tblPr", &[])?;
        if let Some(tid) = mapped_tbl_style {
            write_empty(w, "w:tblStyle", &[("w:val", tid)])?;
        }
        write_empty(w, "w:tblW", &[("w:w", &total_w_str), ("w:type", "dxa")])?;
        write_empty(w, "w:jc", &[("w:val", "center")])?;

        if mapped_tbl_style.is_none() {
            // Table borders
            start_el(w, "w:tblBorders", &[])?;
            match mode {
                "three_line" => {
                    write_empty(
                        w,
                        "w:top",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "12"),
                            ("w:space", "0"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    write_empty(w, "w:left", &[("w:val", "none")])?;
                    write_empty(
                        w,
                        "w:bottom",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "12"),
                            ("w:space", "0"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    write_empty(w, "w:right", &[("w:val", "none")])?;
                    write_empty(w, "w:insideH", &[("w:val", "none")])?;
                    write_empty(w, "w:insideV", &[("w:val", "none")])?;
                }
                "zebra" => {
                    write_empty(
                        w,
                        "w:top",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "6"),
                            ("w:space", "0"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    write_empty(w, "w:left", &[("w:val", "none")])?;
                    write_empty(
                        w,
                        "w:bottom",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "6"),
                            ("w:space", "0"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    write_empty(w, "w:right", &[("w:val", "none")])?;
                    write_empty(
                        w,
                        "w:insideH",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "4"),
                            ("w:space", "0"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    write_empty(w, "w:insideV", &[("w:val", "none")])?;
                }
                _ => {
                    for edge in [
                        "w:top",
                        "w:left",
                        "w:bottom",
                        "w:right",
                        "w:insideH",
                        "w:insideV",
                    ] {
                        write_empty(
                            w,
                            edge,
                            &[
                                ("w:val", "single"),
                                ("w:sz", "4"),
                                ("w:space", "0"),
                                ("w:color", &border_hex),
                            ],
                        )?;
                    }
                }
            }
            end_el(w, "w:tblBorders")?;

            // Cell padding
            let pad_v = pt_to_twips(tbl_spec.cell_padding_pt.max(2.0)).to_string();
            let pad_h = pt_to_twips((tbl_spec.cell_padding_pt * 1.4).max(5.0)).to_string();
            start_el(w, "w:tblCellMar", &[])?;
            write_empty(w, "w:top", &[("w:w", &pad_v), ("w:type", "dxa")])?;
            write_empty(w, "w:left", &[("w:w", &pad_h), ("w:type", "dxa")])?;
            write_empty(w, "w:bottom", &[("w:w", &pad_v), ("w:type", "dxa")])?;
            write_empty(w, "w:right", &[("w:w", &pad_h), ("w:type", "dxa")])?;
            end_el(w, "w:tblCellMar")?;
        } else {
            write_empty(
                w,
                "w:tblLook",
                &[
                    ("w:val", "04A0"),
                    ("w:firstRow", "1"),
                    ("w:lastRow", "0"),
                    ("w:firstColumn", "1"),
                    ("w:lastColumn", "0"),
                    ("w:noHBand", "0"),
                    ("w:noVBand", "1"),
                ],
            )?;
        }
        end_el(w, "w:tblPr")?;

        // tblGrid
        start_el(w, "w:tblGrid", &[])?;
        for cw in &col_twips {
            let cw_str = cw.to_string();
            write_empty(w, "w:gridCol", &[("w:w", &cw_str)])?;
        }
        end_el(w, "w:tblGrid")?;

        // Header row
        let has_header =
            !headers.is_empty() || header_runs.map(|hr| !hr.is_empty()).unwrap_or(false);
        if has_header {
            start_el(w, "w:tr", &[])?;
            start_el(w, "w:trPr", &[])?;
            write_empty(w, "w:cantSplit", &[])?;
            if tbl_spec.repeat_header {
                write_empty(w, "w:tblHeader", &[])?;
            }
            end_el(w, "w:trPr")?;

            let header_spec = &style.typography.table_header;
            for (c, cw) in col_twips.iter().enumerate() {
                let cw_str = cw.to_string();
                let col_align = col_aligns
                    .and_then(|a| a.get(c))
                    .map(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty());

                start_el(w, "w:tc", &[])?;
                start_el(w, "w:tcPr", &[])?;
                write_empty(w, "w:tcW", &[("w:w", &cw_str), ("w:type", "dxa")])?;
                if mapped_tbl_style.is_none() {
                    if mode == "three_line" {
                        start_el(w, "w:tcBorders", &[])?;
                        write_empty(
                            w,
                            "w:bottom",
                            &[
                                ("w:val", "single"),
                                ("w:sz", "6"),
                                ("w:space", "0"),
                                ("w:color", &border_hex),
                            ],
                        )?;
                        end_el(w, "w:tcBorders")?;
                    }
                    if has_visible_color(&tbl_spec.header_bg) && mode != "three_line" {
                        let fill = clean_hex(&tbl_spec.header_bg, "1E3A8A");
                        write_empty(
                            w,
                            "w:shd",
                            &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
                        )?;
                    }
                }
                write_empty(w, "w:vAlign", &[("w:val", "center")])?;
                end_el(w, "w:tcPr")?;

                start_el(w, "w:p", &[])?;
                if style_ref.is_some() {
                    write_styleref_ppr(w, None, false, None, col_align, body_size_pt)?;
                } else {
                    write_ppr_from_spec(w, header_spec, None, Some(false), col_align)?;
                }
                let runs: Vec<TextRun> = header_runs
                    .and_then(|hr| hr.get(c))
                    .filter(|r| !r.is_empty())
                    .cloned()
                    .unwrap_or_else(|| {
                        let cell_text = headers.get(c).map(|s| s.as_str()).unwrap_or("");
                        parse_inline_markdown_runs(cell_text)
                    });
                for mut run in runs {
                    if style_ref.is_some() {
                        write_styleref_run(w, &run, (header_spec.size_pt - 1.0).max(8.5))?;
                    } else {
                        if mode != "three_line"
                            && has_visible_color(&tbl_spec.header_text_color)
                            && run.color.is_none()
                        {
                            run.color = Some(tbl_spec.header_text_color.clone());
                        }
                        write_run(w, header_spec, &run)?;
                    }
                }
                end_el(w, "w:p")?;
                end_el(w, "w:tc")?;
            }
            end_el(w, "w:tr")?;
        }

        // Body rows
        let row_count = rows.len().max(row_runs.map(|rr| rr.len()).unwrap_or(0));
        let cell_spec = &style.typography.table_cell;
        for row_idx in 0..row_count {
            start_el(w, "w:tr", &[])?;
            start_el(w, "w:trPr", &[])?;
            write_empty(w, "w:cantSplit", &[])?;
            end_el(w, "w:trPr")?;

            let apply_zebra = mapped_tbl_style.is_none()
                && mode == "zebra"
                && row_idx % 2 == 1
                && has_visible_color(&tbl_spec.zebra_bg);
            for (c, cw) in col_twips.iter().enumerate() {
                let cw_str = cw.to_string();
                let col_align = col_aligns
                    .and_then(|a| a.get(c))
                    .map(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty());

                start_el(w, "w:tc", &[])?;
                start_el(w, "w:tcPr", &[])?;
                write_empty(w, "w:tcW", &[("w:w", &cw_str), ("w:type", "dxa")])?;
                if apply_zebra {
                    let fill = clean_hex(&tbl_spec.zebra_bg, "F8FAFC");
                    write_empty(
                        w,
                        "w:shd",
                        &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
                    )?;
                }
                write_empty(w, "w:vAlign", &[("w:val", "center")])?;
                end_el(w, "w:tcPr")?;

                start_el(w, "w:p", &[])?;
                if style_ref.is_some() {
                    write_styleref_ppr(w, None, false, None, col_align, body_size_pt)?;
                } else {
                    write_ppr_from_spec(w, cell_spec, None, Some(false), col_align)?;
                }
                let runs: Vec<TextRun> = row_runs
                    .and_then(|rr| rr.get(row_idx))
                    .and_then(|r| r.get(c))
                    .filter(|r| !r.is_empty())
                    .cloned()
                    .unwrap_or_else(|| {
                        let cell_text = rows
                            .get(row_idx)
                            .and_then(|r| r.get(c))
                            .map(|s| s.as_str())
                            .unwrap_or("");
                        parse_inline_markdown_runs(cell_text)
                    });
                for run in runs {
                    if style_ref.is_some() {
                        write_styleref_run(w, &run, (cell_spec.size_pt - 1.0).max(8.5))?;
                    } else {
                        write_run(w, cell_spec, &run)?;
                    }
                }
                end_el(w, "w:p")?;
                end_el(w, "w:tc")?;
            }
            end_el(w, "w:tr")?;
        }

        end_el(w, "w:tbl")
    })?;

    // Spacing paragraph after table so consecutive tables never merge
    push_raw_element(elements, |w| {
        start_el(w, "w:p", &[])?;
        start_el(w, "w:pPr", &[])?;
        write_empty(
            w,
            "w:spacing",
            &[("w:before", "0"), ("w:after", "120"), ("w:line", "240")],
        )?;
        end_el(w, "w:pPr")?;
        end_el(w, "w:p")
    })
}
