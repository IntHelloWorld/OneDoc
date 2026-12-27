use super::body_emitter::{push_raw_element, BodyElement, EmissionMode};
use super::style_builder::{
    write_ppr_from_spec, write_profile_run, write_styleref_ppr, write_styleref_run, RoleFormatting,
};
use super::table_layout::{
    write_cell_options, write_cell_paragraph, write_compact_spacing, write_row_options,
    write_table_options,
};
use crate::models::{
    resolve_table_layout, split_cell_paragraphs, StyleProfile, TableGrid, TableSlot, TextRun,
};
use crate::ooxml::color::{clean_hex, has_visible_color, resolve_auto_color_for_bg};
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
                        field_ref: None,
                        math: None,
                        text: after[..end].to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: None,
                        superscript: None,
                        typography: None,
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
                        field_ref: None,
                        math: None,
                        text: after[..end].to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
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
                        field_ref: None,
                        math: None,
                        text: after[..end].to_string(),
                        bold: None,
                        italic: Some(true),
                        underline: None,
                        superscript: None,
                        typography: None,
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
                        field_ref: None,
                        math: None,
                        text: after[..end].to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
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
                        field_ref: None,
                        math: None,
                        text: after[..end].to_string(),
                        bold: None,
                        italic: None,
                        underline: Some(true),
                        superscript: None,
                        typography: None,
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

fn compute_col_twips(
    content_twips: i64,
    col_count: usize,
    col_widths: Option<&[f64]>,
    exact_width: bool,
) -> Vec<i64> {
    if col_count <= 1 {
        return vec![content_twips];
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
            let min_col = if exact_width {
                1
            } else {
                300i64.min(content_twips / col_count as i64).max(1)
            };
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
    grid: Option<&TableGrid>,
    followed_by_text: bool,
    mode_emit: &EmissionMode,
) -> Result<(), String> {
    let expanded = grid
        .map(|grid| grid.expand(headers, rows, header_runs, row_runs))
        .transpose()?;
    let style_ref = mode_emit.style_ref_ctx();
    let mapped_tbl_style = style_ref.and_then(|c| c.role_map.table.as_deref());
    let body_size_pt = style.typography.body.size_pt;

    if let Some(cap) = caption {
        if !cap.trim().is_empty() {
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                let role = RoleFormatting::new(mode_emit, style, "caption", "OneDocCaption");
                role.paragraph(w, None, None)?;
                role.run(w, &TextRun::plain(cap))?;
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

    let layout = match grid {
        Some(grid) => resolve_table_layout(style.table_layouts.as_deref(), grid, col_count)?,
        None => None,
    };
    // Word's preferred width is independent of the grid. Explicit columns
    // retain their physical widths, even for an automatic preferred width.
    let columns = layout.and_then(|l| l.column_twips.as_deref());
    let preferred = layout.and_then(|l| l.width_twips).map(i64::from);
    let content = content_twips.max(2000);
    let total = preferred.unwrap_or(if columns.is_some() { 0 } else { content });
    let width_type = if total == 0 { "auto" } else { "dxa" };
    let col_twips = match columns {
        Some(columns) => columns.iter().copied().map(i64::from).collect(),
        None => {
            let exact = preferred.filter(|&n| n > 0);
            compute_col_twips(
                exact.unwrap_or(content),
                col_count,
                col_widths,
                exact.is_some(),
            )
        }
    };

    let tbl_spec = &style.table;
    let border_hex = clean_hex(&tbl_spec.border_color, "CBD5E1");
    let mode = tbl_spec.style.as_str();

    push_raw_element(elements, |w| {
        start_el(w, "w:tbl", &[])?;
        start_el(w, "w:tblPr", &[])?;
        if let Some(tid) = mapped_tbl_style {
            write_empty(w, "w:tblStyle", &[("w:val", tid)])?;
        }
        write_empty(
            w,
            "w:tblW",
            &[("w:w", &total.to_string()), ("w:type", width_type)],
        )?;
        if layout.and_then(|l| l.inherit_alignment) != Some(true) {
            write_empty(w, "w:jc", &[("w:val", "center")])?;
        }

        if let Some(layout) = layout {
            write_table_options(w, layout)?;
        } else if mapped_tbl_style.is_none() {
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
        }
        if mapped_tbl_style.is_some() {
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

        let has_header = !headers.is_empty() || header_runs.is_some_and(|hr| !hr.is_empty());
        let row_count = rows.len().max(row_runs.map_or(0, |rr| rr.len()));
        let height = row_count + usize::from(has_header);
        for index in 0..height {
            let (layout_index, layout_height) =
                grid.map_or((index, height), |g| g.layout_position(index, height));
            let rule_row =
                layout.map_or(layout_index, |l| l.pattern_row(layout_index, layout_height));
            let body_index = index.checked_sub(usize::from(has_header));
            let header = body_index.is_none();
            let (texts, rich, spec) = match body_index {
                None => (headers, header_runs, &style.typography.table_header),
                Some(i) => (
                    rows.get(i).map_or(&[][..], Vec::as_slice),
                    row_runs.and_then(|rr| rr.get(i)).map(Vec::as_slice),
                    &style.typography.table_cell,
                ),
            };
            let row = expanded.as_ref().map(|rows| &rows[index]);
            start_el(w, "w:tr", &[])?;
            start_el(w, "w:trPr", &[])?;
            if layout.is_none() {
                write_empty(w, "w:cantSplit", &[])?;
            }
            if let Some(row) = row {
                if row.before > 0 {
                    write_empty(w, "w:gridBefore", &[("w:val", &row.before.to_string())])?;
                }
                if row.after > 0 {
                    write_empty(w, "w:gridAfter", &[("w:val", &row.after.to_string())])?;
                }
                if row.before > 0 {
                    let width = col_twips[..row.before].iter().sum::<i64>();
                    write_empty(
                        w,
                        "w:wBefore",
                        &[("w:w", &width.to_string()), ("w:type", "dxa")],
                    )?;
                }
                if row.after > 0 {
                    let width = col_twips[col_count - row.after..].iter().sum::<i64>();
                    write_empty(
                        w,
                        "w:wAfter",
                        &[("w:w", &width.to_string()), ("w:type", "dxa")],
                    )?;
                }
            }
            if let Some(layout) = layout {
                write_row_options(w, layout, rule_row, header)?;
            } else if header && tbl_spec.repeat_header {
                write_empty(w, "w:tblHeader", &[])?;
            }
            end_el(w, "w:trPr")?;

            let header_fill = layout.is_none()
                && header
                && mode != "three_line"
                && has_visible_color(&tbl_spec.header_bg);
            let zebra = mode == "zebra"
                && body_index.is_some_and(|i| i % 2 == 1)
                && has_visible_color(&tbl_spec.zebra_bg);
            for c in 0..col_count {
                let (width, merge, paragraphs) = match row.map(|r| r.slots[c]) {
                    None => (1, None, false),
                    Some(TableSlot::Origin {
                        col_span,
                        row_span,
                        paragraphs,
                    }) => (col_span, (row_span > 1).then_some("restart"), paragraphs),
                    Some(TableSlot::Continuation { col_span }) => {
                        (col_span, Some("continue"), false)
                    }
                    Some(TableSlot::Covered | TableSlot::Omitted) => continue,
                };
                let cw = match layout.and_then(|l| l.preferred_cell_twips.as_deref()) {
                    Some(preferred) => i64::from(preferred[c]),
                    None => col_twips[c..c + width].iter().sum::<i64>(),
                };
                let col_align = col_aligns
                    .and_then(|a| a.get(c))
                    .map(String::as_str)
                    .filter(|s| !s.trim().is_empty());
                start_el(w, "w:tc", &[])?;
                start_el(w, "w:tcPr", &[])?;
                write_empty(w, "w:tcW", &[("w:w", &cw.to_string()), ("w:type", "dxa")])?;
                if width > 1 {
                    write_empty(w, "w:gridSpan", &[("w:val", &width.to_string())])?;
                }
                if let Some(kind) = merge {
                    write_empty(w, "w:vMerge", &[("w:val", kind)])?;
                }
                let cell = layout.map(|l| l.cell_style(rule_row, l.pattern_column(c, col_count)));
                if let Some(cell) = &cell {
                    write_cell_options(w, cell)?;
                } else if mapped_tbl_style.is_none() {
                    if header && mode == "three_line" {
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
                    if header_fill || zebra {
                        let fill = if header_fill {
                            clean_hex(&tbl_spec.header_bg, "1E3A8A")
                        } else {
                            clean_hex(&tbl_spec.zebra_bg, "F8FAFC")
                        };
                        write_empty(
                            w,
                            "w:shd",
                            &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
                        )?;
                    }
                }
                if layout.is_none() {
                    write_empty(w, "w:vAlign", &[("w:val", "center")])?;
                }
                end_el(w, "w:tcPr")?;

                // Structured cells are literal. Only legacy text-only tables allow
                // Markdown shortcuts in the compiler.
                let runs = match rich
                    .and_then(|cells| cells.get(c))
                    .filter(|r| !r.is_empty())
                {
                    Some(runs) => runs.clone(),
                    None if row.is_some() => vec![TextRun::plain(&texts[c])],
                    None => parse_inline_markdown_runs(texts.get(c).map_or("", String::as_str)),
                };
                let parts = if paragraphs {
                    split_cell_paragraphs(&runs)
                } else {
                    vec![runs]
                };
                let auto_color = cell
                    .as_ref()
                    .filter(|_| layout.and_then(|l| l.auto_text_color) == Some(true))
                    .map(|s| {
                        resolve_auto_color_for_bg(
                            s.paragraph_fill
                                .as_deref()
                                .filter(|&f| f != "none")
                                .or(s.fill.as_deref()),
                        )
                    });
                let paragraph_count = parts.len();
                for (paragraph, part) in parts.into_iter().enumerate() {
                    start_el(w, "w:p", &[])?;
                    if let Some(cell) = &cell {
                        write_cell_paragraph(
                            w,
                            cell,
                            mapped_tbl_style.is_none().then_some(spec),
                            col_align,
                            layout.and_then(|l| l.inherit_cell_alignment) == Some(true),
                            auto_color.as_deref(),
                            paragraph + 1 == paragraph_count,
                        )?;
                    } else if mapped_tbl_style.is_some() {
                        write_styleref_ppr(w, None, false, None, col_align, body_size_pt)?;
                    } else {
                        write_ppr_from_spec(w, spec, None, Some(false), col_align)?;
                    }
                    for mut run in part {
                        if layout.is_some() && run.text.is_empty() {
                            continue;
                        }
                        if run.color.is_none() {
                            run.color.clone_from(&auto_color);
                        }
                        if mapped_tbl_style.is_some() {
                            write_styleref_run(w, &run, (spec.size_pt - 1.0).max(8.5))?;
                        } else {
                            if header_fill
                                && has_visible_color(&tbl_spec.header_text_color)
                                && run.color.is_none()
                            {
                                run.color = Some(tbl_spec.header_text_color.clone());
                            }
                            write_profile_run(w, spec, &run, style_ref.is_some())?;
                        }
                    }
                    end_el(w, "w:p")?;
                }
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
        if layout.is_some_and(|l| l.compact_after == Some(true)) {
            write_compact_spacing(w)?;
            // Even one twip can shift the following baseline in Word. Hide only
            // the empty mark, retaining the paragraph for the redline ledger.
            if followed_by_text {
                start_el(w, "w:rPr", &[])?;
                write_empty(w, "w:vanish", &[])?;
                end_el(w, "w:rPr")?;
            }
        } else {
            write_empty(
                w,
                "w:spacing",
                &[("w:before", "0"), ("w:after", "120"), ("w:line", "240")],
            )?;
        }
        end_el(w, "w:pPr")?;
        end_el(w, "w:p")
    })
}
