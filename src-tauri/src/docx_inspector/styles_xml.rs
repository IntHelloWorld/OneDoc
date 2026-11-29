use super::theme::{
    extract_color, extract_rfonts, extract_shading_fill, parse_border_edge, parse_on_off_attr,
    ExtractedColor, ParsedTableStyleDefaults, ThemeInfo,
};
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::ooxml::color::is_white_hex;
use crate::ooxml::spec::{map_word_align, round1, round2, twips_to_pt};
use quick_xml::events::Event;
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
}

pub(super) struct ParsedStylesSheet {
    pub(super) para_styles: HashMap<String, ParsedStyleProps>,
    pub(super) default_para_style_id: Option<String>,
    pub(super) table_styles: HashMap<String, ParsedTableStyleDefaults>,
}

pub(super) fn parse_styles_xml(
    xml: &str,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> ParsedStylesSheet {
    let mut para_styles = HashMap::new();
    let mut table_styles = HashMap::new();
    let mut default_para_style_id: Option<String> = None;

    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_para: Option<ParsedStyleProps> = None;
    let mut cur_tbl: Option<(String, ParsedTableStyleDefaults)> = None;
    let mut in_doc_defaults = false;
    let mut in_ppr = false;
    let mut in_rpr = false;
    let mut in_pbdr = false;
    let mut in_numpr = false;
    let mut in_tbl_pr = false;
    let mut in_tbl_borders = false;
    let mut in_tbl_cell_mar = false;
    let mut in_tbl_style_pr = false;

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
                        let stype = attr_val(e, "w:type").unwrap_or_default();
                        let sid = attr_val(e, "w:styleId").unwrap_or_default();
                        let is_def = attr_val(e, "w:default")
                            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                            .unwrap_or(false);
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
                            cur_tbl = Some((sid, ParsedTableStyleDefaults::default()));
                        }
                    }
                    "tblStylePr" if is_start && cur_tbl.is_some() => in_tbl_style_pr = true,
                    "tblPr" if is_start && cur_tbl.is_some() && !in_tbl_style_pr => {
                        in_tbl_pr = true;
                    }
                    "tblBorders" if is_start && in_tbl_pr => in_tbl_borders = true,
                    "tblCellMar" if is_start && in_tbl_pr => in_tbl_cell_mar = true,
                    "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
                        if in_tbl_borders =>
                    {
                        if let Some((_, ref mut tdef)) = cur_tbl {
                            let edge = parse_border_edge(e, theme);
                            match local.as_str() {
                                "top" => tdef.borders.top = Some(edge),
                                "bottom" => tdef.borders.bottom = Some(edge),
                                "left" => tdef.borders.left = Some(edge),
                                "right" => tdef.borders.right = Some(edge),
                                "insideH" => tdef.borders.inside_h = Some(edge),
                                "insideV" => tdef.borders.inside_v = Some(edge),
                                _ => {}
                            }
                        }
                    }
                    "top" | "bottom" | "left" | "right" if in_tbl_cell_mar => {
                        if let Some((_, ref mut tdef)) = cur_tbl {
                            if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                            {
                                let pt = twips_to_pt(w);
                                match local.as_str() {
                                    "top" => tdef.cell_mar.top_pt = Some(pt),
                                    "bottom" => tdef.cell_mar.bottom_pt = Some(pt),
                                    "left" => tdef.cell_mar.left_pt = Some(pt),
                                    "right" => tdef.cell_mar.right_pt = Some(pt),
                                    _ => {}
                                }
                            }
                        }
                    }
                    "name" => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(v) = attr_val(e, "w:val") {
                                s.name = v;
                            }
                        }
                    }
                    "basedOn" => {
                        if let Some(ref mut s) = cur_para {
                            s.based_on = attr_val(e, "w:val");
                        }
                    }
                    "pPr" if is_start && (cur_para.is_some() || in_doc_defaults) => in_ppr = true,
                    "rPr" if is_start && (cur_para.is_some() || in_doc_defaults) => in_rpr = true,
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
                    "shd" if in_ppr && !in_rpr => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(fill) = extract_shading_fill(e, theme) {
                                if !is_white_hex(&fill) {
                                    s.background_color = Some(fill);
                                }
                            }
                        }
                    }
                    "numId" if in_numpr => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(v) = attr_val(e, "w:val") {
                                if v != "0" {
                                    s.num_id = Some(v);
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
                    "rFonts" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                            if zh.is_some() {
                                s.font_zh = zh;
                            }
                            if en.is_some() {
                                s.font_en = en;
                            }
                        }
                    }
                    "sz" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(v) =
                                attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok())
                            {
                                if v > 0.0 {
                                    s.size_pt = Some(round1(v / 2.0));
                                }
                            }
                        }
                    }
                    "b" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            s.bold = Some(parse_on_off_attr(e));
                        }
                    }
                    "i" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            s.italic = Some(parse_on_off_attr(e));
                        }
                    }
                    "color" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            let extracted = extract_color(e, theme);
                            if extracted.is_set() {
                                s.color = extracted;
                            }
                        }
                    }
                    "jc" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(v) = attr_val(e, "w:val") {
                                s.align = Some(map_word_align(&v));
                            }
                        }
                    }
                    "spacing" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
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
                            if let Some(line) =
                                attr_val(e, "w:line").and_then(|x| x.parse::<f64>().ok())
                            {
                                if line > 0.0 {
                                    let rule =
                                        attr_val(e, "w:lineRule").unwrap_or_else(|| "auto".into());
                                    if rule == "exact" || rule == "atLeast" {
                                        s.line_spacing_rule = Some("exact".to_string());
                                        s.line_spacing_value = Some(twips_to_pt(line));
                                    } else {
                                        s.line_spacing_rule = Some("multiple".to_string());
                                        s.line_spacing_value = Some(round2(line / 240.0));
                                    }
                                }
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
                    "tblStylePr" => in_tbl_style_pr = false,
                    "style" => {
                        in_ppr = false;
                        in_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                        in_tbl_style_pr = false;
                        if let Some(s) = cur_para.take() {
                            if !s.style_id.is_empty() {
                                para_styles.insert(s.style_id.clone(), s);
                            }
                        }
                        if let Some((sid, tdef)) = cur_tbl.take() {
                            table_styles.insert(sid, tdef);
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
    }
}
