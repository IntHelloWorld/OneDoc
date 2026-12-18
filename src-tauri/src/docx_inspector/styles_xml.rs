use super::theme::{
    extract_color, extract_rfonts, extract_shading_fill, parse_border_edge, parse_line_spacing,
    parse_on_off_attr, ExtractedColor, ParsedTableConditionalStyle, ParsedTableStyleDefaults,
    ThemeInfo,
};
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::ooxml::color::is_white_hex;
use crate::ooxml::spec::{map_word_align, round1, twips_to_pt};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashMap;
#[derive(Default, Clone, Debug)]
pub(super) struct ParsedStyleProps {
    pub(super) style_id: String,
    pub(super) name: String,
    pub(super) is_default: bool,
    pub(super) based_on: Option<String>,
    pub(super) font_zh: Option<String>,
    pub(super) font_en: Option<String>,
    pub(super) size_pt: Option<f64>,
    pub(super) bold: Option<bool>,
    pub(super) italic: Option<bool>,
    pub(super) color: ExtractedColor,
    pub(super) align: Option<String>,
    pub(super) line_spacing_rule: Option<String>,
    pub(super) line_spacing_value: Option<f64>,
    pub(super) space_before_pt: Option<f64>,
    pub(super) space_before_lines: Option<f64>,
    pub(super) space_after_pt: Option<f64>,
    pub(super) space_after_lines: Option<f64>,
    pub(super) first_line_indent_chars: Option<f64>,
    pub(super) first_line_twips: Option<f64>,
    pub(super) left_indent_twips: Option<f64>,
    pub(super) outline_lvl: Option<u8>,
    pub(super) keep_with_next: Option<bool>,
    pub(super) border_bottom: Option<bool>,
    pub(super) border_left: Option<bool>,
    pub(super) background_color: Option<String>,
    pub(super) num_id: Option<String>,
    pub(super) ilvl: Option<u8>,
    pub(super) num_suppressed: bool,
}

pub(super) struct ParsedStylesSheet {
    pub(super) para_styles: HashMap<String, ParsedStyleProps>,
    pub(super) default_para_style_id: Option<String>,
    pub(super) table_styles: HashMap<String, ParsedTableStyleDefaults>,
    pub(super) default_table_style_id: Option<String>,
}

enum TextPropsSink<'a> {
    Para(&'a mut ParsedStyleProps),
    Table(&'a mut ParsedTableConditionalStyle),
}

fn select_table_cond<'a>(
    tdef: &'a mut ParsedTableStyleDefaults,
    cond_type: Option<&str>,
) -> &'a mut ParsedTableConditionalStyle {
    match cond_type {
        Some(kind) => tdef.tbl_style_pr.entry(kind.to_string()).or_default(),
        None => &mut tdef.whole_table,
    }
}

fn apply_rpr_element(
    sink: TextPropsSink<'_>,
    local: &str,
    e: &BytesStart<'_>,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) {
    match local {
        "rFonts" => {
            let (zh, en) = extract_rfonts(e, theme, referenced_theme);
            match sink {
                TextPropsSink::Para(s) => {
                    if zh.is_some() {
                        s.font_zh = zh;
                    }
                    if en.is_some() {
                        s.font_en = en;
                    }
                }
                TextPropsSink::Table(c) => {
                    if zh.is_some() {
                        c.font_zh = zh;
                    }
                    if en.is_some() {
                        c.font_en = en;
                    }
                }
            }
        }
        "sz" => {
            if let Some(v) = attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok()) {
                if v > 0.0 {
                    let sz = Some(round1(v / 2.0));
                    match sink {
                        TextPropsSink::Para(s) => s.size_pt = sz,
                        TextPropsSink::Table(c) => c.size_pt = sz,
                    }
                }
            }
        }
        "b" => {
            let b = Some(parse_on_off_attr(e));
            match sink {
                TextPropsSink::Para(s) => s.bold = b,
                TextPropsSink::Table(c) => c.bold = b,
            }
        }
        "i" => {
            let it = Some(parse_on_off_attr(e));
            match sink {
                TextPropsSink::Para(s) => s.italic = it,
                TextPropsSink::Table(c) => c.italic = it,
            }
        }
        "color" => {
            let extracted = extract_color(e, theme);
            if extracted.is_set() {
                match sink {
                    TextPropsSink::Para(s) => s.color = extracted,
                    TextPropsSink::Table(c) => c.color = extracted,
                }
            }
        }
        _ => {}
    }
}

pub(super) fn style_identity(e: &BytesStart<'_>) -> (String, String, bool) {
    let stype = attr_val(e, "w:type").unwrap_or_default();
    let sid = attr_val(e, "w:styleId").unwrap_or_default();
    let is_def = attr_val(e, "w:default")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    (stype, sid, is_def)
}

pub(super) fn parse_styles_xml(
    xml: &str,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> ParsedStylesSheet {
    let mut para_styles = HashMap::new();
    let mut table_styles = HashMap::new();
    let mut default_para_style_id: Option<String> = None;
    let mut default_table_style_id: Option<String> = None;

    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_para: Option<ParsedStyleProps> = None;
    let mut cur_tbl: Option<ParsedTableStyleDefaults> = None;
    let mut cur_tbl_cond_type: Option<String> = None;
    let mut in_doc_defaults = false;
    let mut in_ppr = false;
    let mut in_rpr = false;
    let mut in_pbdr = false;
    let mut in_numpr = false;
    let mut in_tbl_pr = false;
    let mut in_tbl_borders = false;
    let mut in_tbl_cell_mar = false;
    let mut in_tc_pr = false;
    let mut in_tc_borders = false;
    let mut in_tc_mar = false;

    let mut doc_default = ParsedStyleProps {
        style_id: "__doc_default__".to_string(),
        name: "DocDefaults".to_string(),
        ..Default::default()
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "docDefaults" if is_start => in_doc_defaults = true,
                    "style" if is_start => {
                        let (stype, sid, is_def) = style_identity(e);
                        cur_tbl_cond_type = None;
                        if stype == "paragraph" || stype.is_empty() {
                            if is_def && !sid.is_empty() {
                                default_para_style_id = Some(sid.clone());
                            }
                            cur_para = Some(ParsedStyleProps {
                                style_id: sid,
                                is_default: is_def,
                                ..Default::default()
                            });
                        } else if stype == "table" && !sid.is_empty() {
                            if is_def {
                                default_table_style_id = Some(sid.clone());
                            }
                            cur_tbl = Some(ParsedTableStyleDefaults {
                                style_id: sid,
                                is_default: is_def,
                                ..Default::default()
                            });
                        }
                    }
                    "tblStylePr" if is_start && cur_tbl.is_some() => {
                        cur_tbl_cond_type = attr_val(e, "w:type").filter(|v| !v.trim().is_empty());
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                        in_tc_pr = false;
                        in_tc_borders = false;
                        in_tc_mar = false;
                        in_ppr = false;
                        in_rpr = false;
                        in_pbdr = false;
                    }
                    "tblPr" if is_start && cur_tbl.is_some() => in_tbl_pr = true,
                    "tcPr" if is_start && cur_tbl.is_some() => in_tc_pr = true,
                    "tblBorders" if is_start && in_tbl_pr => in_tbl_borders = true,
                    "tblCellMar" if is_start && in_tbl_pr => in_tbl_cell_mar = true,
                    "tcBorders" if is_start && in_tc_pr => in_tc_borders = true,
                    "tcMar" if is_start && in_tc_pr => in_tc_mar = true,
                    "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
                        if in_tbl_borders || in_tc_borders =>
                    {
                        if let Some(ref mut tdef) = cur_tbl {
                            let edge = parse_border_edge(e, theme);
                            if in_tbl_borders && cur_tbl_cond_type.is_none() {
                                tdef.borders.set_edge(&local, edge);
                            } else {
                                let cond = select_table_cond(tdef, cur_tbl_cond_type.as_deref());
                                cond.borders.set_edge(&local, edge);
                            }
                        }
                    }
                    "top" | "bottom" | "left" | "right" if in_tbl_cell_mar || in_tc_mar => {
                        if let Some(ref mut tdef) = cur_tbl {
                            if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                            {
                                let pt = twips_to_pt(w);
                                if in_tbl_cell_mar && cur_tbl_cond_type.is_none() {
                                    tdef.cell_mar.set_side_pt(&local, pt);
                                } else {
                                    let cond =
                                        select_table_cond(tdef, cur_tbl_cond_type.as_deref());
                                    cond.cell_mar.set_side_pt(&local, pt);
                                }
                            }
                        }
                    }
                    "name" => {
                        if let Some(v) = attr_val(e, "w:val") {
                            if let Some(ref mut s) = cur_para {
                                s.name = v;
                            } else if let Some(ref mut tdef) = cur_tbl {
                                tdef.name = v;
                            }
                        }
                    }
                    "basedOn" => {
                        let base = attr_val(e, "w:val");
                        if let Some(ref mut s) = cur_para {
                            s.based_on = base;
                        } else if let Some(ref mut tdef) = cur_tbl {
                            tdef.based_on = base;
                        }
                    }
                    "pPr"
                        if is_start
                            && (cur_para.is_some() || cur_tbl.is_some() || in_doc_defaults) =>
                    {
                        in_ppr = true
                    }
                    "rPr"
                        if is_start
                            && (cur_para.is_some() || cur_tbl.is_some() || in_doc_defaults) =>
                    {
                        in_rpr = true
                    }
                    "pBdr" if is_start && in_ppr => in_pbdr = true,
                    "numPr" if is_start && in_ppr => in_numpr = true,
                    "bottom" if in_pbdr => {
                        if let Some(ref mut s) = cur_para {
                            let edge = parse_border_edge(e, theme);
                            s.border_bottom = Some(edge.visible);
                        }
                    }
                    "left" if in_pbdr => {
                        if let Some(ref mut s) = cur_para {
                            let edge = parse_border_edge(e, theme);
                            s.border_left = Some(edge.visible);
                        }
                    }
                    "shd" if (in_ppr || in_tc_pr || in_tbl_pr) && !in_rpr => {
                        if let Some(ref mut s) = cur_para {
                            if in_ppr {
                                if let Some(fill) = extract_shading_fill(e, theme) {
                                    if !is_white_hex(&fill) {
                                        s.background_color = Some(fill);
                                    }
                                }
                            }
                        } else if let Some(ref mut tdef) = cur_tbl {
                            if let Some(fill) = extract_shading_fill(e, theme) {
                                let cond = select_table_cond(tdef, cur_tbl_cond_type.as_deref());
                                cond.shd_fill = Some(fill);
                            }
                        }
                    }
                    "numId" if in_numpr => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(v) = attr_val(e, "w:val") {
                                if v == "0" {
                                    s.num_id = None;
                                    s.num_suppressed = true;
                                } else {
                                    s.num_id = Some(v);
                                    s.num_suppressed = false;
                                }
                            }
                        }
                    }
                    "ilvl" if in_numpr => {
                        if let Some(ref mut s) = cur_para {
                            s.ilvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                        }
                    }
                    "outlineLvl" if in_ppr => {
                        if let Some(ref mut s) = cur_para {
                            s.outline_lvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                        }
                    }
                    "keepNext" if in_ppr => {
                        if let Some(ref mut s) = cur_para {
                            s.keep_with_next = Some(parse_on_off_attr(e));
                        }
                    }
                    "rFonts" | "sz" | "b" | "i" | "color" if in_rpr => {
                        let sink = if let Some(ref mut s) = cur_para {
                            Some(TextPropsSink::Para(s))
                        } else if let Some(ref mut tdef) = cur_tbl {
                            Some(TextPropsSink::Table(select_table_cond(
                                tdef,
                                cur_tbl_cond_type.as_deref(),
                            )))
                        } else if in_doc_defaults {
                            Some(TextPropsSink::Para(&mut doc_default))
                        } else {
                            None
                        };
                        if let Some(sink) = sink {
                            apply_rpr_element(sink, &local, e, theme, referenced_theme);
                        }
                    }
                    "jc" if in_ppr => {
                        if let Some(v) = attr_val(e, "w:val") {
                            let aligned = Some(map_word_align(&v));
                            if let Some(ref mut s) = cur_para {
                                s.align = aligned;
                            } else if let Some(ref mut tdef) = cur_tbl {
                                select_table_cond(tdef, cur_tbl_cond_type.as_deref()).align =
                                    aligned;
                            } else if in_doc_defaults {
                                doc_default.align = aligned;
                            }
                        }
                    }
                    "spacing" if in_ppr => {
                        let line_parsed = attr_val(e, "w:line")
                            .and_then(|x| x.parse::<f64>().ok())
                            .filter(|&line| line > 0.0)
                            .map(|line| {
                                parse_line_spacing(line, attr_val(e, "w:lineRule").as_deref())
                            });
                        let para_target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = para_target {
                            if let Some(b) =
                                attr_val(e, "w:before").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_before_pt = Some(twips_to_pt(b));
                            } else if let Some(bl) =
                                attr_val(e, "w:beforeLines").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_before_lines = Some(bl / 100.0);
                            }
                            if let Some(a) =
                                attr_val(e, "w:after").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_after_pt = Some(twips_to_pt(a));
                            } else if let Some(al) =
                                attr_val(e, "w:afterLines").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_after_lines = Some(al / 100.0);
                            }
                            if let Some((rule, val)) = line_parsed {
                                s.line_spacing_rule = Some(rule);
                                s.line_spacing_value = Some(val);
                            }
                        } else if let Some(ref mut tdef) = cur_tbl {
                            if let Some((rule, val)) = line_parsed {
                                let cond = select_table_cond(tdef, cur_tbl_cond_type.as_deref());
                                cond.line_spacing_rule = Some(rule);
                                cond.line_spacing_value = Some(val);
                            }
                        }
                    }
                    "ind" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(chars) =
                                attr_val(e, "w:firstLineChars").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.first_line_indent_chars = Some(round1(chars / 100.0));
                                s.first_line_twips = None;
                            } else if let Some(fl) =
                                attr_val(e, "w:firstLine").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.first_line_twips = Some(fl);
                                s.first_line_indent_chars = None;
                            }
                            if let Some(left) =
                                attr_val(e, "w:left").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.left_indent_twips = Some(left);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "docDefaults" => {
                        in_doc_defaults = false;
                        in_ppr = false;
                        in_rpr = false;
                    }
                    "pBdr" => in_pbdr = false,
                    "numPr" => in_numpr = false,
                    "pPr" => {
                        in_ppr = false;
                        in_pbdr = false;
                        in_numpr = false;
                    }
                    "rPr" => in_rpr = false,
                    "tblBorders" => in_tbl_borders = false,
                    "tblCellMar" => in_tbl_cell_mar = false,
                    "tblPr" => {
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                    }
                    "tcBorders" => in_tc_borders = false,
                    "tcMar" => in_tc_mar = false,
                    "tcPr" => {
                        in_tc_pr = false;
                        in_tc_borders = false;
                        in_tc_mar = false;
                    }
                    "tblStylePr" => {
                        cur_tbl_cond_type = None;
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                        in_tc_pr = false;
                        in_tc_borders = false;
                        in_tc_mar = false;
                        in_ppr = false;
                        in_rpr = false;
                        in_pbdr = false;
                    }
                    "style" => {
                        in_ppr = false;
                        in_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                        in_tc_pr = false;
                        in_tc_borders = false;
                        in_tc_mar = false;
                        cur_tbl_cond_type = None;
                        if let Some(s) = cur_para.take() {
                            if !s.style_id.is_empty() {
                                para_styles.insert(s.style_id.clone(), s);
                            }
                        }
                        if let Some(tdef) = cur_tbl.take() {
                            if !tdef.style_id.is_empty() {
                                table_styles.insert(tdef.style_id.clone(), tdef);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    para_styles.insert("__doc_default__".to_string(), doc_default);
    ParsedStylesSheet {
        para_styles,
        default_para_style_id,
        table_styles,
        default_table_style_id,
    }
}
