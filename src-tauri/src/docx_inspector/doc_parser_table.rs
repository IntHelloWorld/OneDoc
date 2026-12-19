use super::outline::{
    ParsedBodyElement, ParsedTable, ParsedTableCell, ParsedTableRow, RunSample, VerticalMerge,
};
use super::theme::{
    extract_color, extract_rfonts, extract_shading_fill, parse_border_edge, parse_line_spacing,
    parse_on_off_attr, ExtractedColor, ThemeInfo,
};
use crate::common::xml::attr_val;
use crate::models::{TextRun, MAX_TABLE_GRID_COLUMNS, MAX_TABLE_GRID_PARAGRAPHS};
use crate::ooxml::color::resolve_auto_color_for_bg;
use crate::ooxml::spec::{map_word_align, round1, twips_to_pt};
use quick_xml::events::BytesStart;

#[derive(Default)]
pub(super) struct DocTableParser {
    pub(super) tbl_depth: usize,
    cur_tbl: Option<ParsedTable>,
    physical_paragraphs: usize,
    in_tbl_pr: bool,
    in_tbl_grid: bool,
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
    cell_r_underline: bool,
    cell_r_superscript: bool,
    cell_direct: super::run_typography::DirectTypography,
    previous_properties_depth: usize,
    cell_r_text: String,
    cell_r_font_zh: Option<String>,
    cell_r_font_en: Option<String>,
    cell_r_size_pt: Option<f64>,
    cell_r_bold: Option<bool>,
    cell_r_italic: Option<bool>,
    cell_r_color: ExtractedColor,
}

impl DocTableParser {
    fn recording(&self) -> bool {
        self.tbl_depth == 1
            && self
                .cur_tbl
                .as_ref()
                .is_some_and(|t| t.grid_error.is_none())
    }

    fn grid_error(&mut self, reason: impl Into<String>) {
        if let Some(table) = self.cur_tbl.as_mut() {
            if table.grid_error.is_none() {
                table.grid_error = Some(reason.into());
            }
        }
    }

    pub(super) fn unsupported_content(&mut self) {
        if let Some(table) = self.cur_tbl.as_mut() {
            table.unsupported_grid_content = true;
        }
    }

    pub(super) fn enter_table(&mut self) {
        self.tbl_depth += 1;
        if self.tbl_depth == 1 {
            self.cur_tbl = Some(ParsedTable {
                tbl_look_first_row: true,
                tbl_look_last_row: true,
                tbl_look_h_band: true,
                ..Default::default()
            });
        } else {
            self.unsupported_content();
        }
    }

    // Record invalid geometry on the source table. Inspection and native fixed
    // zones do not need to turn it into an editable table.
    fn grid_property(&mut self, local: &str, e: &BytesStart<'_>) -> Result<(), String> {
        let mut value = None;
        for attr in e.attributes() {
            let attr = attr.map_err(|err| format!("表格属性无效：{err}"))?;
            if attr.key.local_name().as_ref() == b"val" {
                if value.is_some() {
                    return Err(format!("表格 {local} 属性重复"));
                }
                value = Some(
                    attr.unescape_value()
                        .map_err(|err| format!("表格属性无效：{err}"))?
                        .into_owned(),
                );
            }
        }
        let number = || {
            value
                .as_deref()
                .filter(|v| v.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|&n| n <= MAX_TABLE_GRID_COLUMNS)
                .ok_or_else(|| format!("表格 {local} 数值无效"))
        };
        match local {
            "gridBefore" | "gridAfter" if self.in_tr_pr => {
                let row = self.cur_row.as_mut().ok_or("错列属性缺少对应行")?;
                let offset = if local == "gridBefore" {
                    &mut row.before
                } else {
                    &mut row.after
                };
                if offset.replace(number()?).is_some() {
                    return Err(format!("重复的表格属性 {local}"));
                }
            }
            "gridSpan" if self.in_tc_pr => {
                let cell = self.cur_cell.as_mut().ok_or("跨列属性缺少对应单元格")?;
                let span = number()?;
                if span == 0 || cell.grid_span.replace(span).is_some() {
                    return Err("表格跨列属性重复或为零".into());
                }
            }
            "vMerge" if self.in_tc_pr => {
                let cell = self.cur_cell.as_mut().ok_or("合并属性缺少对应单元格")?;
                let merge = match value.as_deref() {
                    Some("restart") => VerticalMerge::Restart,
                    None | Some("continue") => VerticalMerge::Continue,
                    _ => return Err("表格纵向合并属性无效".into()),
                };
                if cell.vertical_merge.replace(merge).is_some() {
                    return Err("表格纵向合并属性重复".into());
                }
            }
            "hMerge" => return Err("暂不支持旧式横向合并单元格".into()),
            _ => return Err(format!("表格属性 {local} 所在位置无效")),
        }
        Ok(())
    }

    pub(super) fn handle_start_or_empty(
        &mut self,
        local: &str,
        is_start: bool,
        e: &BytesStart<'_>,
        theme: &ThemeInfo,
        referenced_theme: &mut bool,
        losses: &mut super::inline_loss::InlineLosses,
    ) {
        if !self.recording() {
            return;
        }
        // Revisions contain complete prior property trees. Their closing tags
        // must not end the active table, row, cell, paragraph or run properties.
        if self.previous_properties_depth > 0
            || matches!(
                local,
                "tblGridChange"
                    | "tblPrChange"
                    | "tblPrExChange"
                    | "trPrChange"
                    | "tcPrChange"
                    | "pPrChange"
                    | "rPrChange"
                    | "sectPrChange"
            )
        {
            self.previous_properties_depth += usize::from(is_start);
            return;
        }
        if self.in_cell_rpr {
            self.cell_direct.observe(local, e, losses);
        }
        // Even an empty or vertically continued Word cell needs one paragraph.
        if local == "tc"
            || (local == "p"
                && self
                    .cur_cell
                    .as_ref()
                    .is_some_and(|c| !c.paragraphs.is_empty()))
        {
            if self.physical_paragraphs == MAX_TABLE_GRID_PARAGRAPHS {
                self.grid_error("表格中的段落总数超出范围");
                return;
            }
            self.physical_paragraphs += 1;
        }
        let local = local.to_string();
        match local.as_str() {
            "tblGrid" if is_start && self.cur_row.is_none() => self.in_tbl_grid = true,
            "gridCol" if self.in_tbl_grid => {
                if let Some(tbl) = self.cur_tbl.as_mut() {
                    if tbl.grid_columns.len() <= MAX_TABLE_GRID_COLUMNS {
                        tbl.grid_columns.push(
                            attr_val(e, "w:w")
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|w| w.is_finite() && *w > 0.0),
                        );
                    }
                }
            }
            "tblPr" if is_start && self.cur_row.is_none() => self.in_tbl_pr = true,
            "tblStyle" if self.in_tbl_pr => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    tbl.tbl_style_id = attr_val(e, "w:val");
                }
            }
            "tblLook" if self.in_tbl_pr => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    let val_bits =
                        attr_val(e, "w:val").and_then(|v| u32::from_str_radix(v.trim(), 16).ok());
                    tbl.tbl_look_first_row = attr_val(e, "w:firstRow")
                        .map(|v| v != "0" && !v.eq_ignore_ascii_case("false"))
                        .or_else(|| val_bits.map(|b| (b & 0x0020) != 0))
                        .unwrap_or(true);
                    tbl.tbl_look_last_row = attr_val(e, "w:lastRow")
                        .map(|v| v != "0" && !v.eq_ignore_ascii_case("false"))
                        .or_else(|| val_bits.map(|b| (b & 0x0040) != 0))
                        .unwrap_or(true);
                    tbl.tbl_look_h_band = attr_val(e, "w:noHBand")
                        .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
                        .or_else(|| val_bits.map(|b| (b & 0x0200) == 0))
                        .unwrap_or(true);
                }
            }
            "tblBorders" if is_start && self.in_tbl_pr => self.in_tbl_borders = true,
            "tblCellMar" if is_start && self.in_tbl_pr => self.in_tbl_cell_mar = true,
            "top" | "bottom" | "left" | "right" | "insideH" | "insideV" if self.in_tbl_borders => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    let edge = parse_border_edge(e, theme);
                    tbl.borders.set_edge(&local, edge);
                }
            }
            "top" | "bottom" | "left" | "right" if self.in_tbl_cell_mar => {
                if let Some(ref mut tbl) = self.cur_tbl {
                    if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok()) {
                        tbl.cell_mar.set_side_pt(&local, twips_to_pt(w));
                    }
                }
            }
            "tr" if self.cur_row.is_some() => self.grid_error("表格行不能嵌套"),
            "tr" if is_start => self.cur_row = Some(ParsedTableRow::default()),
            "tr" => self.unsupported_content(),
            "trPr" if is_start && self.cur_row.is_some() => self.in_tr_pr = true,
            "tblHeader" if self.in_tr_pr => {
                if let Some(ref mut row) = self.cur_row {
                    row.is_tbl_header = parse_on_off_attr(e);
                }
            }
            "tc" if self.cur_cell.is_some() || self.cur_row.is_none() => {
                self.grid_error("表格单元格嵌套或缺少行")
            }
            "tc" if is_start => {
                self.cur_cell = Some(ParsedTableCell::default());
            }
            "tc" => {
                if let Some(row) = self.cur_row.as_mut() {
                    row.cells.push(ParsedTableCell::default());
                }
            }
            "tcPr" if is_start && self.cur_cell.is_some() => self.in_tc_pr = true,
            "tcBorders" if is_start && self.in_tc_pr => self.in_tc_borders = true,
            "tcMar" if is_start && self.in_tc_pr => self.in_tc_mar = true,
            "gridSpan" | "vMerge" | "hMerge" | "gridBefore" | "gridAfter" => {
                if let Err(reason) = self.grid_property(&local, e) {
                    self.grid_error(reason);
                }
            }
            "drawing" | "pict" | "sym" | "altChunk" => self.unsupported_content(),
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
                    cell.borders.set_edge(&local, edge);
                }
            }
            "top" | "bottom" | "left" | "right" if self.in_tc_mar => {
                if let Some(ref mut cell) = self.cur_cell {
                    if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok()) {
                        cell.cell_mar.set_side_pt(&local, twips_to_pt(w));
                    }
                }
            }
            "p" => {
                if let Some(cell) = self.cur_cell.as_mut() {
                    self.in_cell_p = is_start;
                    cell.paragraphs.push(Vec::new());
                }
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
                                let (rule, val) =
                                    parse_line_spacing(line, attr_val(e, "w:lineRule").as_deref());
                                cell.line_spacing_rule = Some(rule);
                                cell.line_spacing_value = Some(val);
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
                self.cell_r_underline = false;
                self.cell_r_superscript = false;
                self.cell_direct = Default::default();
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
            "vertAlign" if self.in_cell_rpr => {
                self.cell_r_superscript = attr_val(e, "w:val").as_deref() == Some("superscript");
            }
            "u" if self.in_cell_rpr => {
                self.cell_r_underline = !matches!(
                    attr_val(e, "w:val").as_deref(),
                    Some("none" | "0" | "false" | "off")
                );
            }
            "color" if self.in_cell_rpr => {
                let extracted = extract_color(e, theme);
                if extracted.is_set() {
                    self.cell_r_color = extracted;
                }
            }
            "t" if is_start && self.in_cell_r => self.in_t = true,
            "t" | "noBreakHyphen" | "softHyphen" if !self.in_cell_r => self.unsupported_content(),
            "noBreakHyphen" => self.cell_r_text.push('\u{2011}'),
            "softHyphen" => self.cell_r_text.push('\u{00ad}'),
            "tab" if self.in_cell_r => self.cell_r_text.push('\t'),
            "br" | "cr" if self.in_cell_r => {
                if matches!(attr_val(e, "w:type").as_deref(), Some("page" | "column")) {
                    self.unsupported_content();
                }
                self.cell_r_text.push('\n');
            }
            _ => {}
        }
    }

    pub(super) fn handle_text(&mut self, txt: &str) {
        if self.recording() && self.previous_properties_depth == 0 && self.in_t && self.in_cell_r {
            self.cell_r_text.push_str(txt);
        }
    }

    pub(super) fn handle_end(&mut self, local: &str, elements: &mut Vec<ParsedBodyElement>) {
        if local == "tbl" {
            self.tbl_depth -= 1;
            if self.tbl_depth == 0 {
                if let Some(tbl) = self.cur_tbl.take() {
                    if !tbl.rows.is_empty() || tbl.grid_error.is_some() {
                        elements.push(ParsedBodyElement::Table(tbl));
                    }
                }
                // Rejected grids can end mid-cell. Reset all parser state so
                // the next table still imports at its original Studio anchor.
                *self = Self::default();
            }
            return;
        }
        if !self.recording() {
            return;
        }
        if self.previous_properties_depth > 0 {
            self.previous_properties_depth -= 1;
            return;
        }
        match local {
            "tblGrid" => self.in_tbl_grid = false,
            "tblBorders" => self.in_tbl_borders = false,
            "tblCellMar" => self.in_tbl_cell_mar = false,
            "tblPr" => {
                self.in_tbl_pr = false;
                self.in_tbl_borders = false;
                self.in_tbl_cell_mar = false;
            }
            "trPr" => self.in_tr_pr = false,
            "tcBorders" => self.in_tc_borders = false,
            "tcMar" => self.in_tc_mar = false,
            "tcPr" => {
                self.in_tc_pr = false;
                self.in_tc_borders = false;
                self.in_tc_mar = false;
            }
            "t" => self.in_t = false,
            "rPr" => self.in_cell_rpr = false,
            "r" if self.in_cell_r => {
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
                    if let Some(paragraph) =
                        self.cur_cell.as_mut().and_then(|c| c.paragraphs.last_mut())
                    {
                        let color = match &self.cell_r_color {
                            ExtractedColor::Explicit(value) => Some(value.clone()),
                            ExtractedColor::Auto | ExtractedColor::Unset => None,
                        };
                        paragraph.push(TextRun {
                            bold: self.cell_r_bold.filter(|&v| v),
                            italic: self.cell_r_italic.filter(|&v| v),
                            underline: self.cell_r_underline.then_some(true),
                            superscript: self.cell_r_superscript.then_some(true),
                            typography: self.cell_direct.properties(),
                            color,
                            ..TextRun::plain(std::mem::take(&mut self.cell_r_text))
                        });
                    }
                }
            }
            "pPr" => self.in_cell_ppr = false,
            "p" if self.in_cell_p => {
                self.in_cell_p = false;
                self.in_cell_ppr = false;
            }
            "tc" => {
                if let (Some(cell), Some(row)) = (self.cur_cell.take(), self.cur_row.as_mut()) {
                    row.cells.push(cell);
                }
            }
            "tr" => {
                if let Some(row) = self.cur_row.take() {
                    if row.cells.is_empty() && (row.before.is_some() || row.after.is_some()) {
                        self.grid_error("错列表格行中缺少单元格");
                    } else if row.cells.is_empty() {
                        self.unsupported_content();
                    } else if let Some(ref mut tbl) = self.cur_tbl {
                        tbl.rows.push(row);
                    }
                }
            }
            _ => {}
        }
    }
}
