use super::outline::{
    aggregate_run_samples_with_bg, dominant_f64_half, dominant_string, ParsedTable,
    ParsedTableCell, ParsedTableRow, RunSample,
};
use super::style_resolve::{
    apply_table_cond_to_para_props, parsed_props_to_spec_with_bg, resolve_para_base_style,
    resolve_table_normal_style, resolve_table_style_by_id, resolve_table_style_from_start,
};
use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use super::theme::{
    ParsedBorderEdge, ParsedBorders, ParsedCellMargins, ParsedTableConditionalStyle,
    ParsedTableStyleDefaults, ThemeInfo,
};
use crate::models::{StyleProfile, TextStyleSpec};
use crate::ooxml::color::is_white_hex;
use crate::ooxml::spec::round1;
use std::collections::HashMap;

pub(super) struct InferredTableInfo {
    pub(super) style: Option<String>,
    pub(super) border_color: Option<String>,
    pub(super) header_bg: Option<String>,
    pub(super) header_text_color: Option<String>,
    pub(super) zebra_bg: Option<String>,
    pub(super) repeat_header: bool,
    pub(super) cell_padding_pt: Option<f64>,
    pub(super) header_spec: Option<TextStyleSpec>,
    pub(super) cell_spec: Option<TextStyleSpec>,
    pub(super) table_count: usize,
    pub(super) header_sample_excerpt: Option<String>,
    pub(super) header_occurrence_count: usize,
    pub(super) body_sample_excerpt: Option<String>,
    pub(super) body_occurrence_count: usize,
    pub(super) table_style_id: Option<String>,
    pub(super) table_style_name: Option<String>,
}

#[derive(Default)]
struct CellSampleBucket {
    runs: Vec<RunSample>,
    aligns: Vec<(String, usize)>,
    line_rules: Vec<(String, usize)>,
    line_vals: Vec<(f64, usize)>,
}

impl CellSampleBucket {
    fn push_cell(&mut self, cell: &ParsedTableCell) {
        self.runs.extend(cell.run_samples.iter().cloned());
        if let Some(ref a) = cell.align {
            self.aligns.push((a.clone(), 1));
        }
        if let Some(ref r) = cell.line_spacing_rule {
            self.line_rules.push((r.clone(), 1));
        }
        if let Some(v) = cell.line_spacing_value {
            self.line_vals.push((v, 1));
        }
    }

    fn extend_from(&mut self, other: &Self) {
        self.runs.extend(other.runs.iter().cloned());
        self.aligns.extend(other.aligns.iter().cloned());
        self.line_rules.extend(other.line_rules.iter().cloned());
        self.line_vals.extend(other.line_vals.iter().cloned());
    }

    fn to_spec(
        &self,
        base_props: &ParsedStyleProps,
        theme: &ThemeInfo,
        fallback: &TextStyleSpec,
        bg_eff: Option<&str>,
    ) -> Option<TextStyleSpec> {
        if self.runs.is_empty() {
            return None;
        }
        let mut spec =
            aggregate_run_samples_with_bg(&self.runs, base_props, theme, fallback, false, bg_eff);
        if let Some(a) = dominant_string(&self.aligns) {
            spec.align = a;
        }
        if let Some(r) = dominant_string(&self.line_rules) {
            spec.line_spacing_rule = r;
        }
        if let Some(v) = dominant_f64_half(&self.line_vals) {
            spec.line_spacing_value = v;
        }
        spec.first_line_indent_chars = 0.0;
        spec.space_before_pt = 0.0;
        spec.space_after_pt = 0.0;
        Some(spec)
    }
}

struct SingleTableMetrics {
    kind: &'static str,
    has_visual_borders: bool,
    border_colors: Vec<(String, usize)>,
    header_bg: Option<String>,
    zebra_bg: Option<String>,
    repeat_header: bool,
    cell_padding_pt: Option<f64>,
    header_base: ParsedStyleProps,
    cell_base: ParsedStyleProps,
    header_samples: CellSampleBucket,
    cell_samples: CellSampleBucket,
}

fn non_white_fill(fill: Option<&String>) -> Option<String> {
    fill.filter(|f| !is_white_hex(f)).cloned()
}

fn edge_visible(inline: Option<&ParsedBorderEdge>, fallback: Option<&ParsedBorderEdge>) -> bool {
    inline.or(fallback).is_some_and(|b| b.visible)
}

fn record_edge_color(
    inline: Option<&ParsedBorderEdge>,
    fallback: Option<&ParsedBorderEdge>,
    weight: usize,
    border_colors: &mut Vec<(String, usize)>,
) -> bool {
    let Some(e) = inline.or(fallback) else {
        return false;
    };
    if e.visible {
        if let Some(ref c) = e.color {
            border_colors.push((c.clone(), weight));
        }
    }
    e.visible
}

fn classify_table_kind(
    has_top: bool,
    has_bottom: bool,
    has_vert: bool,
    has_inside_h: bool,
    row0_has_bottom: bool,
    header_bg: Option<&str>,
    zebra_bg: Option<&str>,
) -> &'static str {
    if zebra_bg.is_some() {
        "zebra"
    } else if !has_vert
        && has_top
        && has_bottom
        && !has_inside_h
        && (header_bg.is_none() || row0_has_bottom)
    {
        "three_line"
    } else if !has_vert && has_inside_h && header_bg.is_some() {
        "zebra"
    } else if has_vert {
        "grid"
    } else if has_top && has_bottom && !has_inside_h {
        "three_line"
    } else {
        "grid"
    }
}

fn band_zebra_fill(
    band1: Option<&ParsedTableConditionalStyle>,
    band2: Option<&ParsedTableConditionalStyle>,
) -> Option<String> {
    band1
        .and_then(|b| non_white_fill(b.shd_fill.as_ref()))
        .or_else(|| band2.and_then(|b| non_white_fill(b.shd_fill.as_ref())))
}

fn table_style_has_explicit_design(def: &ParsedTableStyleDefaults) -> bool {
    def.borders.has_any_visible()
        || def.whole_table.has_text_or_fill_overrides()
        || def.tbl_style_pr.values().any(|c| {
            c.borders.has_any_visible()
                || non_white_fill(c.shd_fill.as_ref()).is_some()
                || c.has_text_or_fill_overrides()
        })
}

fn empty_synthetic_cell() -> ParsedTableCell {
    ParsedTableCell {
        text: String::new(),
        shd_fill: None,
        borders: ParsedBorders::default(),
        cell_mar: ParsedCellMargins::default(),
        run_samples: Vec::new(),
        align: None,
        line_spacing_rule: None,
        line_spacing_value: None,
        grid_span: 1,
    }
}

fn infer_table_style_from_stylesheet(
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    base_profile: &StyleProfile,
) -> Option<InferredTableInfo> {
    if styles.table_styles.is_empty() {
        return None;
    }
    let table_normal = resolve_table_normal_style(styles);
    let mut entries: Vec<&ParsedTableStyleDefaults> = styles.table_styles.values().collect();
    entries.sort_by(|a, b| a.style_id.cmp(&b.style_id));
    let styled_candidate = entries
        .into_iter()
        .map(|s| resolve_table_style_from_start(&styles.table_styles, s))
        .find(table_style_has_explicit_design);

    let chosen = match (&table_normal, styled_candidate) {
        (Some(tn), Some(cand)) => {
            let tn_styled = tn.borders.has_any_visible()
                || tn
                    .tbl_style_pr
                    .get("firstRow")
                    .is_some_and(|c| c.borders.has_any_visible() || c.has_text_or_fill_overrides())
                || tn
                    .tbl_style_pr
                    .get("band1Horz")
                    .is_some_and(|c| non_white_fill(c.shd_fill.as_ref()).is_some());
            if tn_styled {
                tn.clone()
            } else {
                cand
            }
        }
        (Some(tn), None) => tn.clone(),
        (None, Some(cand)) => cand,
        (None, None) => return None,
    };

    let empty_row = || ParsedTableRow {
        is_tbl_header: false,
        cells: vec![empty_synthetic_cell()],
    };
    let synthetic_tbl = ParsedTable {
        tbl_style_id: Some(chosen.style_id.clone()),
        tbl_look_first_row: true,
        tbl_look_last_row: true,
        tbl_look_h_band: true,
        borders: ParsedBorders::default(),
        cell_mar: ParsedCellMargins::default(),
        rows: vec![empty_row(), empty_row()],
        has_merged_cells: false,
    };
    let empty_base = ParsedStyleProps::default();
    let metrics = analyze_single_table(&synthetic_tbl, styles, &empty_base, table_normal.as_ref());

    let has_visual =
        metrics.has_visual_borders || metrics.header_bg.is_some() || metrics.zebra_bg.is_some();
    let first_row = chosen.tbl_style_pr.get("firstRow");
    let header_spec = (first_row.is_some_and(|c| c.has_text_or_fill_overrides())
        || chosen.whole_table.has_text_or_fill_overrides())
    .then(|| {
        parsed_props_to_spec_with_bg(
            &metrics.header_base,
            theme,
            &base_profile.typography.table_header,
            false,
            metrics.header_bg.as_deref(),
        )
    });
    let cell_spec = chosen.whole_table.has_text_or_fill_overrides().then(|| {
        parsed_props_to_spec_with_bg(
            &metrics.cell_base,
            theme,
            &base_profile.typography.table_cell,
            false,
            metrics.zebra_bg.as_deref(),
        )
    });

    if !has_visual
        && metrics.cell_padding_pt.is_none()
        && header_spec.is_none()
        && cell_spec.is_none()
    {
        return None;
    }

    Some(InferredTableInfo {
        style: has_visual.then(|| metrics.kind.to_string()),
        border_color: dominant_string(&metrics.border_colors),
        header_bg: has_visual.then(|| {
            metrics
                .header_bg
                .unwrap_or_else(|| "transparent".to_string())
        }),
        header_text_color: header_spec.as_ref().map(|s| s.color.clone()),
        zebra_bg: has_visual.then(|| {
            metrics
                .zebra_bg
                .unwrap_or_else(|| "transparent".to_string())
        }),
        repeat_header: base_profile.table.repeat_header,
        cell_padding_pt: metrics.cell_padding_pt,
        header_spec,
        cell_spec,
        table_count: 0,
        header_sample_excerpt: None,
        header_occurrence_count: 0,
        body_sample_excerpt: None,
        body_occurrence_count: 0,
        table_style_id: Some(chosen.style_id.clone()),
        table_style_name: (!chosen.name.trim().is_empty()).then(|| chosen.name.clone()),
    })
}

fn analyze_single_table(
    tbl: &ParsedTable,
    styles: &ParsedStylesSheet,
    normal_props: &ParsedStyleProps,
    table_normal: Option<&ParsedTableStyleDefaults>,
) -> SingleTableMetrics {
    let style_def = tbl
        .tbl_style_id
        .as_deref()
        .and_then(|sid| resolve_table_style_by_id(styles, sid));
    let cond = |enabled: bool, key: &str| {
        enabled
            .then(|| style_def.as_ref().and_then(|d| d.tbl_style_pr.get(key)))
            .flatten()
    };
    let (first_row, last_row) = (
        cond(tbl.tbl_look_first_row, "firstRow"),
        cond(tbl.tbl_look_last_row, "lastRow"),
    );
    let (band1_horz, band2_horz) = (
        cond(tbl.tbl_look_h_band, "band1Horz"),
        cond(tbl.tbl_look_h_band, "band2Horz"),
    );

    let def_b = style_def.as_ref().map(|d| &d.borders);
    let mut border_colors = Vec::new();
    let tbl_top = record_edge_color(
        tbl.borders.top.as_ref(),
        def_b.and_then(|b| b.top.as_ref()),
        2,
        &mut border_colors,
    );
    let tbl_bottom = record_edge_color(
        tbl.borders.bottom.as_ref(),
        def_b.and_then(|b| b.bottom.as_ref()),
        2,
        &mut border_colors,
    );
    let tbl_left = record_edge_color(
        tbl.borders.left.as_ref(),
        def_b.and_then(|b| b.left.as_ref()),
        2,
        &mut border_colors,
    );
    let tbl_right = record_edge_color(
        tbl.borders.right.as_ref(),
        def_b.and_then(|b| b.right.as_ref()),
        2,
        &mut border_colors,
    );
    let tbl_inside_h = record_edge_color(
        tbl.borders.inside_h.as_ref(),
        def_b.and_then(|b| b.inside_h.as_ref()),
        2,
        &mut border_colors,
    );
    let tbl_inside_v = record_edge_color(
        tbl.borders.inside_v.as_ref(),
        def_b.and_then(|b| b.inside_v.as_ref()),
        2,
        &mut border_colors,
    );

    let cell_padding_pt = tbl
        .cell_mar
        .effective_padding_pt()
        .or_else(|| {
            style_def
                .as_ref()
                .and_then(|d| d.cell_mar.effective_padding_pt())
        })
        .or_else(|| table_normal.and_then(|tn| tn.cell_mar.effective_padding_pt()))
        .or_else(|| {
            let pads: Vec<f64> = tbl
                .rows
                .iter()
                .flat_map(|r| r.cells.iter())
                .filter_map(|c| c.cell_mar.effective_padding_pt())
                .collect();
            (!pads.is_empty()).then(|| round1(pads.iter().sum::<f64>() / pads.len() as f64))
        });

    let (mut row0_has_top, mut row0_has_bottom, mut last_row_has_bottom, mut any_cell_vert) =
        (false, false, false, false);
    let mut repeat_header = false;
    let mut row0_fills = Vec::new();
    let (mut header_samples, mut cell_samples) =
        (CellSampleBucket::default(), CellSampleBucket::default());

    let whole_fill = style_def
        .as_ref()
        .and_then(|d| non_white_fill(d.whole_table.shd_fill.as_ref()));
    let first_row_fill = first_row
        .and_then(|c| non_white_fill(c.shd_fill.as_ref()))
        .or(whole_fill);

    if let Some(row0) = tbl.rows.first() {
        repeat_header = row0.is_tbl_header;
        for cell in &row0.cells {
            row0_has_top |= edge_visible(
                cell.borders.top.as_ref(),
                first_row.and_then(|c| c.borders.top.as_ref()),
            );
            row0_has_bottom |= record_edge_color(
                cell.borders.bottom.as_ref(),
                first_row.and_then(|c| c.borders.bottom.as_ref()),
                1,
                &mut border_colors,
            );
            any_cell_vert |= edge_visible(
                cell.borders.left.as_ref(),
                first_row.and_then(|c| c.borders.left.as_ref()),
            ) || edge_visible(
                cell.borders.right.as_ref(),
                first_row.and_then(|c| c.borders.right.as_ref()),
            );
            if let Some(f) = cell
                .shd_fill
                .as_ref()
                .filter(|f| !is_white_hex(f))
                .or(first_row_fill.as_ref())
            {
                row0_fills.push((f.clone(), 1));
            }
            header_samples.push_cell(cell);
        }
    }

    let (mut even_data_fills, mut odd_data_fills) = (Vec::new(), Vec::new());
    let last_idx = tbl.rows.len().saturating_sub(1);
    for (r_idx, row) in tbl.rows.iter().enumerate().skip(1) {
        let mut row_fills = Vec::new();
        for cell in &row.cells {
            if r_idx == last_idx {
                last_row_has_bottom |= record_edge_color(
                    cell.borders.bottom.as_ref(),
                    last_row.and_then(|c| c.borders.bottom.as_ref()),
                    1,
                    &mut border_colors,
                );
            }
            any_cell_vert |= edge_visible(
                cell.borders.left.as_ref(),
                band1_horz.and_then(|c| c.borders.left.as_ref()),
            ) || edge_visible(
                cell.borders.right.as_ref(),
                band1_horz.and_then(|c| c.borders.right.as_ref()),
            );
            if let Some(ref f) = cell.shd_fill {
                if !is_white_hex(f) {
                    row_fills.push((f.clone(), 1));
                }
            }
            cell_samples.push_cell(cell);
        }
        let dom = dominant_string(&row_fills);
        if (r_idx - 1) % 2 == 0 {
            even_data_fills.push(dom);
        } else {
            odd_data_fills.push(dom);
        }
    }

    let tbl_header_bg = dominant_string(&row0_fills);
    let mut tbl_zebra_bg = None;
    if !even_data_fills.is_empty() && !odd_data_fills.is_empty() {
        let even_non: Vec<(String, usize)> = even_data_fills
            .iter()
            .flatten()
            .map(|s| (s.clone(), 1))
            .collect();
        let odd_non: Vec<(String, usize)> = odd_data_fills
            .iter()
            .flatten()
            .map(|s| (s.clone(), 1))
            .collect();
        let (even_dom, odd_dom) = (dominant_string(&even_non), dominant_string(&odd_non));
        let even_ratio = even_non.len() as f64 / even_data_fills.len() as f64;
        let odd_ratio = odd_non.len() as f64 / odd_data_fills.len() as f64;
        if odd_ratio >= 0.5 && even_ratio < 0.5 {
            tbl_zebra_bg = odd_dom;
        } else if even_ratio >= 0.5 && odd_ratio < 0.5 {
            tbl_zebra_bg = even_dom;
        } else if odd_dom.is_some() && even_dom.is_some() && odd_dom != even_dom {
            tbl_zebra_bg = odd_dom;
        }
    }
    if tbl_zebra_bg.is_none() {
        tbl_zebra_bg = band_zebra_fill(band1_horz, band2_horz);
    }

    let (has_top, has_bottom) = (tbl_top || row0_has_top, tbl_bottom || last_row_has_bottom);
    let has_vert = tbl_left || tbl_right || tbl_inside_v || any_cell_vert;
    let kind = classify_table_kind(
        has_top,
        has_bottom,
        has_vert,
        tbl_inside_h,
        row0_has_bottom,
        tbl_header_bg.as_deref(),
        tbl_zebra_bg.as_deref(),
    );
    let cell_base = style_def
        .as_ref()
        .map(|sd| apply_table_cond_to_para_props(normal_props, &sd.whole_table))
        .unwrap_or_else(|| normal_props.clone());
    let header_base = first_row
        .map(|fr| apply_table_cond_to_para_props(&cell_base, fr))
        .unwrap_or_else(|| cell_base.clone());

    SingleTableMetrics {
        kind,
        has_visual_borders: has_top || has_bottom || has_vert || tbl_inside_h || row0_has_bottom,
        border_colors,
        header_bg: tbl_header_bg,
        zebra_bg: tbl_zebra_bg,
        repeat_header,
        cell_padding_pt,
        header_base,
        cell_base,
        header_samples,
        cell_samples,
    }
}

pub(super) fn infer_table_styles(
    tables: &[&ParsedTable],
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    base_profile: &StyleProfile,
) -> Option<InferredTableInfo> {
    if tables.is_empty() {
        return infer_table_style_from_stylesheet(styles, theme, base_profile);
    }

    let normal_props = resolve_para_base_style(styles, None);
    let table_normal = resolve_table_normal_style(styles);
    let mut style_votes: HashMap<&'static str, usize> = HashMap::new();
    let per_table: Vec<SingleTableMetrics> = tables
        .iter()
        .map(|tbl| {
            let m = analyze_single_table(tbl, styles, &normal_props, table_normal.as_ref());
            *style_votes.entry(m.kind).or_insert(0) += 1;
            m
        })
        .collect();

    let dominant_style = style_votes
        .into_iter()
        .max_by(|(k1, v1), (k2, v2)| v1.cmp(v2).then_with(|| k1.cmp(k2)))
        .map(|(k, _)| k)
        .unwrap_or("grid");
    let matching: Vec<&SingleTableMetrics> = per_table
        .iter()
        .filter(|m| m.kind == dominant_style)
        .collect();

    let (mut border_colors, mut header_bgs, mut zebra_bgs, mut paddings) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut repeat_header_true = 0usize;
    let (mut h_samples, mut c_samples) = (CellSampleBucket::default(), CellSampleBucket::default());
    let header_base = matching
        .first()
        .map(|m| m.header_base.clone())
        .unwrap_or_else(|| normal_props.clone());
    let cell_base = matching
        .first()
        .map(|m| m.cell_base.clone())
        .unwrap_or(normal_props);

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
        h_samples.extend_from(&m.header_samples);
        c_samples.extend_from(&m.cell_samples);
    }

    let header_bg = dominant_string(&header_bgs).or_else(|| Some("transparent".to_string()));
    let zebra_bg = dominant_string(&zebra_bgs).or_else(|| Some("transparent".to_string()));
    let cell_padding_pt = (!paddings.is_empty())
        .then(|| round1(paddings.iter().sum::<f64>() / paddings.len() as f64));
    let header_spec = h_samples.to_spec(
        &header_base,
        theme,
        &base_profile.typography.table_header,
        header_bg.as_deref().filter(|s| *s != "transparent"),
    );
    let cell_spec = c_samples.to_spec(
        &cell_base,
        theme,
        &base_profile.typography.table_cell,
        zebra_bg.as_deref().filter(|s| *s != "transparent"),
    );

    let mut header_sample_excerpt: Option<String> = None;
    let mut header_occurrence_count = 0usize;
    let mut body_sample_excerpt: Option<String> = None;
    let mut body_occurrence_count = 0usize;
    let mut table_style_votes: Vec<(String, usize)> = Vec::new();
    for tbl in tables {
        if let Some(ref sid) = tbl.tbl_style_id {
            table_style_votes.push((sid.clone(), 1));
        }
        if let Some(row0) = tbl.rows.first() {
            header_occurrence_count += 1;
            if header_sample_excerpt.is_none() {
                let cells: Vec<String> = row0
                    .cells
                    .iter()
                    .map(|c| c.text.split_whitespace().collect::<Vec<_>>().join(" "))
                    .filter(|t| !t.is_empty())
                    .collect();
                if !cells.is_empty() {
                    header_sample_excerpt = Some(cells.join(" | "));
                }
            }
        }
        for row in tbl.rows.iter().skip(1) {
            body_occurrence_count += 1;
            if body_sample_excerpt.is_none() {
                let cells: Vec<String> = row
                    .cells
                    .iter()
                    .map(|c| c.text.split_whitespace().collect::<Vec<_>>().join(" "))
                    .filter(|t| !t.is_empty())
                    .collect();
                if !cells.is_empty() {
                    body_sample_excerpt = Some(cells.join(" | "));
                }
            }
        }
    }
    let table_style_id = dominant_string(&table_style_votes);
    let table_style_name = table_style_id.as_deref().and_then(|sid| {
        styles
            .table_styles
            .get(sid)
            .map(|d| d.name.clone())
            .filter(|n| !n.trim().is_empty())
    });

    Some(InferredTableInfo {
        style: Some(dominant_style.to_string()),
        border_color: dominant_string(&border_colors),
        header_bg,
        header_text_color: header_spec.as_ref().map(|s| s.color.clone()),
        zebra_bg,
        repeat_header: repeat_header_true * 2 >= matching.len() && repeat_header_true > 0,
        cell_padding_pt,
        header_spec,
        cell_spec,
        table_count: tables.len(),
        header_sample_excerpt,
        header_occurrence_count,
        body_sample_excerpt,
        body_occurrence_count,
        table_style_id,
        table_style_name,
    })
}
