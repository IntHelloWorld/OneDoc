use super::outline::{
    aggregate_run_samples_with_bg, dominant_f64_half, dominant_string, ParsedTable, RunSample,
};
use super::style_resolve::resolve_para_base_style;
use super::styles_xml::ParsedStylesSheet;
use super::theme::{ParsedBorderEdge, ThemeInfo};
use crate::models::{StyleProfile, TextStyleSpec};
use crate::ooxml::color::is_white_hex;
use crate::ooxml::spec::round1;
use std::collections::HashMap;

pub(super) struct InferredTableInfo {
    pub(super) style: String,
    pub(super) border_color: Option<String>,
    pub(super) header_bg: Option<String>,
    pub(super) header_text_color: Option<String>,
    pub(super) zebra_bg: Option<String>,
    pub(super) repeat_header: bool,
    pub(super) cell_padding_pt: Option<f64>,
    pub(super) header_spec: Option<TextStyleSpec>,
    pub(super) cell_spec: Option<TextStyleSpec>,
    pub(super) table_count: usize,
}

struct SingleTableMetrics {
    kind: &'static str,
    border_colors: Vec<(String, usize)>,
    pub(super) header_bg: Option<String>,
    pub(super) zebra_bg: Option<String>,
    pub(super) repeat_header: bool,
    pub(super) cell_padding_pt: Option<f64>,
    header_run_samples: Vec<RunSample>,
    header_aligns: Vec<(String, usize)>,
    header_line_rules: Vec<(String, usize)>,
    header_line_vals: Vec<(f64, usize)>,
    cell_run_samples: Vec<RunSample>,
    cell_aligns: Vec<(String, usize)>,
    cell_line_rules: Vec<(String, usize)>,
    cell_line_vals: Vec<(f64, usize)>,
}

pub(super) fn infer_table_styles(
    tables: &[&ParsedTable],
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    base_profile: &StyleProfile,
) -> Option<InferredTableInfo> {
    if tables.is_empty() {
        return None;
    }

    let normal_props = resolve_para_base_style(styles, None);
    let mut style_votes: HashMap<&'static str, usize> = HashMap::new();
    let mut per_table: Vec<SingleTableMetrics> = Vec::with_capacity(tables.len());

    for tbl in tables {
        let style_def = tbl
            .tbl_style_id
            .as_deref()
            .and_then(|sid| styles.table_styles.get(sid));

        let resolve_edge =
            |inline: &Option<ParsedBorderEdge>,
             def: Option<&ParsedBorderEdge>|
             -> Option<ParsedBorderEdge> { inline.clone().or_else(|| def.cloned()) };

        let top_b = resolve_edge(
            &tbl.borders.top,
            style_def.and_then(|d| d.borders.top.as_ref()),
        );
        let bottom_b = resolve_edge(
            &tbl.borders.bottom,
            style_def.and_then(|d| d.borders.bottom.as_ref()),
        );
        let left_b = resolve_edge(
            &tbl.borders.left,
            style_def.and_then(|d| d.borders.left.as_ref()),
        );
        let right_b = resolve_edge(
            &tbl.borders.right,
            style_def.and_then(|d| d.borders.right.as_ref()),
        );
        let inside_h_b = resolve_edge(
            &tbl.borders.inside_h,
            style_def.and_then(|d| d.borders.inside_h.as_ref()),
        );
        let inside_v_b = resolve_edge(
            &tbl.borders.inside_v,
            style_def.and_then(|d| d.borders.inside_v.as_ref()),
        );

        let mut border_colors: Vec<(String, usize)> = Vec::new();
        for e in [
            &top_b,
            &bottom_b,
            &left_b,
            &right_b,
            &inside_h_b,
            &inside_v_b,
        ]
        .into_iter()
        .flatten()
        {
            if e.visible {
                if let Some(ref c) = e.color {
                    border_colors.push((c.clone(), 2));
                }
            }
        }

        // Cell padding from tblCellMar -> table style -> cell tcMar
        let cell_padding_pt = tbl
            .cell_mar
            .effective_padding_pt()
            .or_else(|| style_def.and_then(|d| d.cell_mar.effective_padding_pt()))
            .or_else(|| {
                let mut tc_pads = Vec::new();
                for row in &tbl.rows {
                    for cell in &row.cells {
                        if let Some(p) = cell.cell_mar.effective_padding_pt() {
                            tc_pads.push(p);
                        }
                    }
                }
                if tc_pads.is_empty() {
                    None
                } else {
                    Some(round1(tc_pads.iter().sum::<f64>() / tc_pads.len() as f64))
                }
            });

        let mut row0_has_top = false;
        let mut row0_has_bottom = false;
        let mut last_row_has_bottom = false;
        let mut any_cell_vert = false;
        let mut repeat_header = false;
        let mut row0_fills: Vec<(String, usize)> = Vec::new();

        let mut header_run_samples: Vec<RunSample> = Vec::new();
        let mut header_aligns: Vec<(String, usize)> = Vec::new();
        let mut header_line_rules: Vec<(String, usize)> = Vec::new();
        let mut header_line_vals: Vec<(f64, usize)> = Vec::new();

        let mut cell_run_samples: Vec<RunSample> = Vec::new();
        let mut cell_aligns: Vec<(String, usize)> = Vec::new();
        let mut cell_line_rules: Vec<(String, usize)> = Vec::new();
        let mut cell_line_vals: Vec<(f64, usize)> = Vec::new();

        if let Some(row0) = tbl.rows.first() {
            repeat_header = row0.is_tbl_header;
            for cell in &row0.cells {
                if cell
                    .borders
                    .top
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                {
                    row0_has_top = true;
                }
                if let Some(ref b) = cell.borders.bottom {
                    if b.visible {
                        row0_has_bottom = true;
                        if let Some(ref c) = b.color {
                            border_colors.push((c.clone(), 1));
                        }
                    }
                }
                if cell
                    .borders
                    .left
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                    || cell
                        .borders
                        .right
                        .as_ref()
                        .map(|b| b.visible)
                        .unwrap_or(false)
                {
                    any_cell_vert = true;
                }
                if let Some(ref f) = cell.shd_fill {
                    if !is_white_hex(f) {
                        row0_fills.push((f.clone(), 1));
                    }
                }
                header_run_samples.extend(cell.run_samples.iter().cloned());
                if let Some(ref a) = cell.align {
                    header_aligns.push((a.clone(), 1));
                }
                if let Some(ref r) = cell.line_spacing_rule {
                    header_line_rules.push((r.clone(), 1));
                }
                if let Some(v) = cell.line_spacing_value {
                    header_line_vals.push((v, 1));
                }
            }
        }

        let mut even_data_fills: Vec<Option<String>> = Vec::new();
        let mut odd_data_fills: Vec<Option<String>> = Vec::new();
        let last_idx = tbl.rows.len().saturating_sub(1);

        for (r_idx, row) in tbl.rows.iter().enumerate().skip(1) {
            let mut row_fills: Vec<(String, usize)> = Vec::new();
            for cell in &row.cells {
                if r_idx == last_idx {
                    if let Some(ref b) = cell.borders.bottom {
                        if b.visible {
                            last_row_has_bottom = true;
                            if let Some(ref c) = b.color {
                                border_colors.push((c.clone(), 1));
                            }
                        }
                    }
                }
                if cell
                    .borders
                    .left
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                    || cell
                        .borders
                        .right
                        .as_ref()
                        .map(|b| b.visible)
                        .unwrap_or(false)
                {
                    any_cell_vert = true;
                }
                if let Some(ref f) = cell.shd_fill {
                    if !is_white_hex(f) {
                        row_fills.push((f.clone(), 1));
                    }
                }
                cell_run_samples.extend(cell.run_samples.iter().cloned());
                if let Some(ref a) = cell.align {
                    cell_aligns.push((a.clone(), 1));
                }
                if let Some(ref r) = cell.line_spacing_rule {
                    cell_line_rules.push((r.clone(), 1));
                }
                if let Some(v) = cell.line_spacing_value {
                    cell_line_vals.push((v, 1));
                }
            }
            let dom_row_fill = dominant_string(&row_fills);
            let data_idx = r_idx - 1;
            if data_idx % 2 == 0 {
                even_data_fills.push(dom_row_fill);
            } else {
                odd_data_fills.push(dom_row_fill);
            }
        }

        let tbl_header_bg = dominant_string(&row0_fills);

        let mut tbl_zebra_bg: Option<String> = None;
        if !even_data_fills.is_empty() && !odd_data_fills.is_empty() {
            let even_non_empty: Vec<(String, usize)> = even_data_fills
                .iter()
                .filter_map(|o| o.as_ref().map(|s| (s.clone(), 1)))
                .collect();
            let odd_non_empty: Vec<(String, usize)> = odd_data_fills
                .iter()
                .filter_map(|o| o.as_ref().map(|s| (s.clone(), 1)))
                .collect();
            let even_dom = dominant_string(&even_non_empty);
            let odd_dom = dominant_string(&odd_non_empty);
            let even_ratio = even_non_empty.len() as f64 / even_data_fills.len() as f64;
            let odd_ratio = odd_non_empty.len() as f64 / odd_data_fills.len() as f64;

            if odd_ratio >= 0.5 && even_ratio < 0.5 {
                tbl_zebra_bg = odd_dom;
            } else if even_ratio >= 0.5 && odd_ratio < 0.5 {
                tbl_zebra_bg = even_dom;
            } else if odd_dom.is_some() && even_dom.is_some() && odd_dom != even_dom {
                tbl_zebra_bg = odd_dom;
            }
        }

        let has_top = top_b.as_ref().map(|b| b.visible).unwrap_or(false) || row0_has_top;
        let has_bottom =
            bottom_b.as_ref().map(|b| b.visible).unwrap_or(false) || last_row_has_bottom;
        let has_vert = left_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || right_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || inside_v_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || any_cell_vert;
        let has_inside_h = inside_h_b.as_ref().map(|b| b.visible).unwrap_or(false);

        let kind = if tbl_zebra_bg.is_some() {
            "zebra"
        } else if !has_vert
            && has_top
            && has_bottom
            && !has_inside_h
            && (tbl_header_bg.is_none() || row0_has_bottom)
        {
            "three_line"
        } else if !has_vert && has_inside_h && tbl_header_bg.is_some() {
            "zebra"
        } else if has_vert {
            "grid"
        } else if has_top && has_bottom && !has_inside_h {
            "three_line"
        } else {
            "grid"
        };

        *style_votes.entry(kind).or_insert(0) += 1;
        per_table.push(SingleTableMetrics {
            kind,
            border_colors,
            header_bg: tbl_header_bg,
            zebra_bg: tbl_zebra_bg,
            repeat_header,
            cell_padding_pt,
            header_run_samples,
            header_aligns,
            header_line_rules,
            header_line_vals,
            cell_run_samples,
            cell_aligns,
            cell_line_rules,
            cell_line_vals,
        });
    }

    let dominant_style = style_votes
        .into_iter()
        .max_by(|(k1, v1), (k2, v2)| v1.cmp(v2).then_with(|| k1.cmp(k2)))
        .map(|(k, _)| k)
        .unwrap_or("grid");

    // Aggregate metrics strictly from tables matching dominant_style so mixed tables don't cross-contaminate
    let matching: Vec<&SingleTableMetrics> = per_table
        .iter()
        .filter(|m| m.kind == dominant_style)
        .collect();

    let mut border_colors: Vec<(String, usize)> = Vec::new();
    let mut header_bgs: Vec<(String, usize)> = Vec::new();
    let mut zebra_bgs: Vec<(String, usize)> = Vec::new();
    let mut repeat_header_true = 0usize;
    let mut paddings: Vec<f64> = Vec::new();

    let mut header_run_samples: Vec<RunSample> = Vec::new();
    let mut header_aligns: Vec<(String, usize)> = Vec::new();
    let mut header_line_rules: Vec<(String, usize)> = Vec::new();
    let mut header_line_vals: Vec<(f64, usize)> = Vec::new();

    let mut cell_run_samples: Vec<RunSample> = Vec::new();
    let mut cell_aligns: Vec<(String, usize)> = Vec::new();
    let mut cell_line_rules: Vec<(String, usize)> = Vec::new();
    let mut cell_line_vals: Vec<(f64, usize)> = Vec::new();

    for m in &matching {
        border_colors.extend(m.border_colors.iter().cloned());
        if let Some(ref bg) = m.header_bg {
            header_bgs.push((bg.clone(), 1));
        }
        if let Some(ref zb) = m.zebra_bg {
            zebra_bgs.push((zb.clone(), 1));
        }
        if m.repeat_header {
            repeat_header_true += 1;
        }
        if let Some(pad) = m.cell_padding_pt {
            paddings.push(pad);
        }
        header_run_samples.extend(m.header_run_samples.iter().cloned());
        header_aligns.extend(m.header_aligns.iter().cloned());
        header_line_rules.extend(m.header_line_rules.iter().cloned());
        header_line_vals.extend(m.header_line_vals.iter().cloned());
        cell_run_samples.extend(m.cell_run_samples.iter().cloned());
        cell_aligns.extend(m.cell_aligns.iter().cloned());
        cell_line_rules.extend(m.cell_line_rules.iter().cloned());
        cell_line_vals.extend(m.cell_line_vals.iter().cloned());
    }

    let border_color = dominant_string(&border_colors);
    let header_bg = dominant_string(&header_bgs).or_else(|| Some("transparent".to_string()));
    let zebra_bg = dominant_string(&zebra_bgs).or_else(|| Some("transparent".to_string()));
    let repeat_header = repeat_header_true * 2 >= matching.len() && repeat_header_true > 0;
    let cell_padding_pt = if !paddings.is_empty() {
        Some(round1(paddings.iter().sum::<f64>() / paddings.len() as f64))
    } else {
        None
    };

    let header_bg_eff = header_bg.as_deref().filter(|s| *s != "transparent");
    let header_spec = if !header_run_samples.is_empty() {
        let mut s = aggregate_run_samples_with_bg(
            &header_run_samples,
            &normal_props,
            theme,
            &base_profile.typography.table_header,
            false,
            header_bg_eff,
        );
        if let Some(a) = dominant_string(&header_aligns) {
            s.align = a;
        }
        if let Some(r) = dominant_string(&header_line_rules) {
            s.line_spacing_rule = r;
        }
        if let Some(v) = dominant_f64_half(&header_line_vals) {
            s.line_spacing_value = v;
        }
        s.first_line_indent_chars = 0.0;
        s.space_before_pt = 0.0;
        s.space_after_pt = 0.0;
        Some(s)
    } else {
        None
    };

    let cell_bg_eff = zebra_bg.as_deref().filter(|s| *s != "transparent");
    let cell_spec = if !cell_run_samples.is_empty() {
        let mut s = aggregate_run_samples_with_bg(
            &cell_run_samples,
            &normal_props,
            theme,
            &base_profile.typography.table_cell,
            false,
            cell_bg_eff,
        );
        if let Some(a) = dominant_string(&cell_aligns) {
            s.align = a;
        }
        if let Some(r) = dominant_string(&cell_line_rules) {
            s.line_spacing_rule = r;
        }
        if let Some(v) = dominant_f64_half(&cell_line_vals) {
            s.line_spacing_value = v;
        }
        s.first_line_indent_chars = 0.0;
        s.space_before_pt = 0.0;
        s.space_after_pt = 0.0;
        Some(s)
    } else {
        None
    };

    let header_text_color = header_spec.as_ref().map(|s| s.color.clone());

    Some(InferredTableInfo {
        style: dominant_style.to_string(),
        border_color,
        header_bg,
        header_text_color,
        zebra_bg,
        repeat_header,
        cell_padding_pt,
        header_spec,
        cell_spec,
        table_count: tables.len(),
    })
}

// ---------------------------------------------------------------------------
// 6. Statistical Role Inference Engine (Shared by Style Analysis & AST Import)
// ---------------------------------------------------------------------------
