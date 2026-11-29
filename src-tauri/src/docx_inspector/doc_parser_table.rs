use super::outline::{ParsedBodyElement, ParsedTable, ParsedTableCell, ParsedTableRow, RunSample};
use super::theme::{
    extract_color, extract_rfonts, extract_shading_fill, parse_border_edge, parse_on_off_attr,
    ExtractedColor, ParsedBorders, ParsedCellMargins, ThemeInfo,
};
use crate::common::xml::attr_val;
use crate::ooxml::color::resolve_auto_color_for_bg;
use crate::ooxml::spec::{map_word_align, round1, round2, twips_to_pt};
use quick_xml::events::BytesStart;

#[derive(Default)]
pub(super) struct DocTableParser {
    pub(super) tbl_depth: usize,
    cur_tbl: Option<ParsedTable>,
    in_tbl_pr: bool,
    in_tbl_borders: bool,
    in_tbl_cell_mar: bool,
    cur_row: Option<ParsedTableRow>,
    in_tr_pr: bool,
    cur_cell: Option<ParsedTableCell>,
    in_tc_pr: bool,
    in_tc_borders: bool,
    in_tc_mar: bool,
    in_cell_p: bool,
    in_cell_ppr: bool,
    in_cell_r: bool,
    in_cell_rpr: bool,
    in_t: bool,
    cell_p_text: String,
    cell_paragraphs: Vec<String>,
    cell_r_text: String,
    cell_r_font_zh: Option<String>,
    cell_r_font_en: Option<String>,
    cell_r_size_pt: Option<f64>,
    cell_r_bold: Option<bool>,
    cell_r_italic: Option<bool>,
    cell_r_color: ExtractedColor,
}

impl DocTableParser {
    pub(super) fn enter_table(&mut self) {
        self.tbl_depth += 1;
        if self.tbl_depth == 1 {
            self.cur_tbl = Some(ParsedTable {
                tbl_style_id: None,
                borders: ParsedBorders::default(),
                cell_mar: ParsedCellMargins::default(),
                rows: Vec::new(),
                has_merged_cells: false,
            });
        }
    }

    pub(super) fn handle_start_or_empty(
        &mut self,
        local: &str,
        is_start: bool,
        e: &BytesStart<'_>,
        theme: &ThemeInfo,
        referenced_theme: &mut bool,
    ) {
        if self.tbl_depth != 1 {
            return;
        }
        let local = local.to_string();
        match local.as_str() {
            "tblPr" if is_start && self.cur_row.is_none() => self.in_tbl_pr = true,
            "tblStyle" if self.in_tbl_pr => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    tbl.tbl_style_id = attr_val(e, "w:val");
                }
            }
            "tblBorders" if is_start && self.in_tbl_pr => self.in_tbl_borders = true,
            "tblCellMar" if is_start && self.in_tbl_pr => self.in_tbl_cell_mar = true,
            "top" | "bottom" | "left" | "right" | "insideH" | "insideV" if self.in_tbl_borders => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    let edge = parse_border_edge(e, theme);
                    match local.as_str() {
                        "top" => tbl.borders.top = Some(edge),
                        "bottom" => tbl.borders.bottom = Some(edge),
                        "left" => tbl.borders.left = Some(edge),
                        "right" => tbl.borders.right = Some(edge),
                        "insideH" => tbl.borders.inside_h = Some(edge),
                        "insideV" => tbl.borders.inside_v = Some(edge),
                        _ => {}
                    }
                }
            }
            "top" | "bottom" | "left" | "right" if self.in_tbl_cell_mar => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok()) {
                        let pt = twips_to_pt(w);
                        match local.as_str() {
                            "top" => tbl.cell_mar.top_pt = Some(pt),
                            "bottom" => tbl.cell_mar.bottom_pt = Some(pt),
                            "left" => tbl.cell_mar.left_pt = Some(pt),
                            "right" => tbl.cell_mar.right_pt = Some(pt),
                            _ => {}
                        }
                    }
                }
            }
            "tr" if is_start => {
                self.cur_row = Some(ParsedTableRow {
                    is_tbl_header: false,
                    cells: Vec::new(),
                });
            }
            "trPr" if is_start && self.cur_row.is_some() => self.in_tr_pr = true,
            "tblHeader" if self.in_tr_pr => {
                if let Some(ref mut row) = self.cur_row {
                    row.is_tbl_header = parse_on_off_attr(e);
                }
            }
            "tc" if is_start && self.cur_row.is_some() => {
                self.cur_cell = Some(ParsedTableCell {
                    text: String::new(),
                    shd_fill: None,
                    borders: ParsedBorders::default(),
                    cell_mar: ParsedCellMargins::default(),
                    run_samples: Vec::new(),
                    align: None,
                    line_spacing_rule: None,
                    line_spacing_value: None,
                    grid_span: 1,
                });
                self.cell_paragraphs.clear();
            }
            "tcPr" if is_start && self.cur_cell.is_some() => self.in_tc_pr = true,
            "tcBorders" if is_start && self.in_tc_pr => self.in_tc_borders = true,
            "tcMar" if is_start && self.in_tc_pr => self.in_tc_mar = true,
            "gridSpan" if self.in_tc_pr => {
                if let Some(ref mut cell) = self.cur_cell {
                    if let Some(span) = attr_val(e, "w:val")
                        .and_then(|v| v.parse::<usize>().ok())
                        .filter(|&n| (2..=64).contains(&n))
                    {
                        cell.grid_span = span;
                        if let Some(ref mut tbl) = self.cur_tbl {
                            tbl.has_merged_cells = true;
                        }
                    }
                }
            }
            "vMerge" if self.in_tc_pr => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    tbl.has_merged_cells = true;
                }
            }
            "shd" if self.in_tc_pr => {
                if let Some(ref mut cell) = self.cur_cell {
                    if let Some(fill) = extract_shading_fill(e, theme) {
                        cell.shd_fill = Some(fill);
                    }
                }
            }
            "top" | "bottom" | "left" | "right" if self.in_tc_borders => {
                if let Some(ref mut cell) = self.cur_cell {
                    let edge = parse_border_edge(e, theme);
                    match local.as_str() {
                        "top" => cell.borders.top = Some(edge),
                        "bottom" => cell.borders.bottom = Some(edge),
                        "left" => cell.borders.left = Some(edge),
                        "right" => cell.borders.right = Some(edge),
                        _ => {}
                    }
                }
            }
            "top" | "bottom" | "left" | "right" if self.in_tc_mar => {
                if let Some(ref mut cell) = self.cur_cell {
                    if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok()) {
                        let pt = twips_to_pt(w);
                        match local.as_str() {
                            "top" => cell.cell_mar.top_pt = Some(pt),
                            "bottom" => cell.cell_mar.bottom_pt = Some(pt),
                            "left" => cell.cell_mar.left_pt = Some(pt),
                            "right" => cell.cell_mar.right_pt = Some(pt),
                            _ => {}
                        }
                    }
                }
            }
            "p" if is_start && self.cur_cell.is_some() => {
                self.in_cell_p = true;
                self.cell_p_text.clear();
            }
            "pPr" if is_start && self.in_cell_p => self.in_cell_ppr = true,
            "jc" if self.in_cell_ppr => {
                if let Some(ref mut cell) = self.cur_cell {
                    if cell.align.is_none() {
                        if let Some(v) = attr_val(e, "w:val") {
                            cell.align = Some(map_word_align(&v));
                        }
                    }
                }
            }
            "spacing" if self.in_cell_ppr => {
                if let Some(ref mut cell) = self.cur_cell {
                    if cell.line_spacing_value.is_none() {
                        if let Some(line) =
                            attr_val(e, "w:line").and_then(|x| x.parse::<f64>().ok())
                        {
                            if line > 0.0 {
                                let rule =
                                    attr_val(e, "w:lineRule").unwrap_or_else(|| "auto".into());
                                if rule == "exact" || rule == "atLeast" {
                                    cell.line_spacing_rule = Some("exact".to_string());
                                    cell.line_spacing_value = Some(twips_to_pt(line));
                                } else {
                                    cell.line_spacing_rule = Some("multiple".to_string());
                                    cell.line_spacing_value = Some(round2(line / 240.0));
                                }
                            }
                        }
                    }
                }
            }
            "r" if is_start && self.in_cell_p => {
                self.in_cell_r = true;
                self.cell_r_text.clear();
                self.cell_r_font_zh = None;
                self.cell_r_font_en = None;
                self.cell_r_size_pt = None;
                self.cell_r_bold = None;
                self.cell_r_italic = None;
                self.cell_r_color = ExtractedColor::Unset;
            }
            "rPr" if is_start && self.in_cell_r => self.in_cell_rpr = true,
            "rFonts" if self.in_cell_rpr => {
                let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                if zh.is_some() {
                    self.cell_r_font_zh = zh;
                }
                if en.is_some() {
                    self.cell_r_font_en = en;
                }
            }
            "sz" if self.in_cell_rpr => {
                if let Some(v) = attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok()) {
                    if v > 0.0 {
                        self.cell_r_size_pt = Some(round1(v / 2.0));
                    }
                }
            }
            "b" if self.in_cell_rpr => {
                self.cell_r_bold = Some(parse_on_off_attr(e));
            }
            "i" if self.in_cell_rpr => {
                self.cell_r_italic = Some(parse_on_off_attr(e));
            }
            "color" if self.in_cell_rpr => {
                let extracted = extract_color(e, theme);
                if extracted.is_set() {
                    self.cell_r_color = extracted;
                }
            }
            "t" if is_start && self.in_cell_r => self.in_t = true,
            "br" if self.in_cell_r => {
                self.cell_r_text.push('\n');
            }
            _ => {}
        }
    }

    pub(super) fn handle_text(&mut self, txt: &str) {
        if self.tbl_depth == 1 && self.in_t && self.in_cell_r {
            self.cell_r_text.push_str(txt);
        }
    }

    pub(super) fn handle_end(&mut self, local: &str, elements: &mut Vec<ParsedBodyElement>) {
        let local = local.to_string();
        match local.as_str() {
            "tbl" => {
                if self.tbl_depth == 1 {
                    if let Some(tbl) = self.cur_tbl.take() {
                        if !tbl.rows.is_empty() {
                            elements.push(ParsedBodyElement::Table(tbl));
                        }
                    }
                    self.in_tbl_pr = false;
                    self.in_tbl_borders = false;
                    self.in_tbl_cell_mar = false;
                    self.cur_row = None;
                    self.cur_cell = None;
                }
                self.tbl_depth -= 1;
            }
            "tblBorders" if self.tbl_depth == 1 => self.in_tbl_borders = false,
            "tblCellMar" if self.tbl_depth == 1 => self.in_tbl_cell_mar = false,
            "tblPr" if self.tbl_depth == 1 => {
                self.in_tbl_pr = false;
                self.in_tbl_borders = false;
                self.in_tbl_cell_mar = false;
            }
            "trPr" if self.tbl_depth == 1 => self.in_tr_pr = false,
            "tcBorders" if self.tbl_depth == 1 => self.in_tc_borders = false,
            "tcMar" if self.tbl_depth == 1 => self.in_tc_mar = false,
            "tcPr" if self.tbl_depth == 1 => {
                self.in_tc_pr = false;
                self.in_tc_borders = false;
                self.in_tc_mar = false;
            }
            "t" if self.tbl_depth == 1 => self.in_t = false,
            "rPr" if self.tbl_depth == 1 && self.in_cell_rpr => self.in_cell_rpr = false,
            "r" if self.tbl_depth == 1 && self.in_cell_r => {
                self.in_cell_r = false;
                self.in_cell_rpr = false;
                if !self.cell_r_text.is_empty() {
                    let w = self
                        .cell_r_text
                        .chars()
                        .filter(|c| !c.is_whitespace())
                        .count();
                    if w > 0 {
                        if let Some(ref mut cell) = self.cur_cell {
                            let resolved_color = if self.cell_r_color == ExtractedColor::Auto {
                                if let Some(ref fill) = cell.shd_fill {
                                    ExtractedColor::Explicit(resolve_auto_color_for_bg(Some(fill)))
                                } else {
                                    ExtractedColor::Auto
                                }
                            } else {
                                self.cell_r_color.clone()
                            };
                            cell.run_samples.push(RunSample {
                                char_weight: w,
                                font_zh: self.cell_r_font_zh.clone(),
                                font_en: self.cell_r_font_en.clone(),
                                size_pt: self.cell_r_size_pt,
                                bold: self.cell_r_bold,
                                italic: self.cell_r_italic,
                                color: resolved_color,
                            });
                        }
                    }
                    self.cell_p_text.push_str(&self.cell_r_text);
                }
            }
            "pPr" if self.tbl_depth == 1 && self.in_cell_ppr => self.in_cell_ppr = false,
            "p" if self.tbl_depth == 1 && self.in_cell_p => {
                self.in_cell_p = false;
                self.in_cell_ppr = false;
                let trimmed = self.cell_p_text.trim();
                if !trimmed.is_empty() {
                    self.cell_paragraphs.push(trimmed.to_string());
                }
            }
            "tc" if self.tbl_depth == 1 => {
                if let Some(mut cell) = self.cur_cell.take() {
                    cell.text = self.cell_paragraphs.join("\n").trim().to_string();
                    if let Some(ref mut row) = self.cur_row {
                        row.cells.push(cell);
                    }
                }
                self.cell_paragraphs.clear();
            }
            "tr" if self.tbl_depth == 1 => {
                if let Some(row) = self.cur_row.take() {
                    if !row.cells.is_empty() {
                        if let Some(ref mut tbl) = self.cur_tbl {
                            tbl.rows.push(row);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}
