use super::style_resolve::resolve_style_from_start;
use super::styles_xml::ParsedStylesSheet;
use super::theme::{extract_rfonts, parse_border_edge, parse_on_off_attr, ThemeInfo};
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::ooxml::package::{DocumentRels, DocxPackage};
use crate::ooxml::spec::round1;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
pub(super) fn parse_settings_even_odd(xml: &str) -> bool {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == "evenAndOddHeaders" {
                    return parse_on_off_attr(e);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    false
}

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedSectPr {
    pub(super) pg_w_mm: Option<f64>,
    pub(super) pg_h_mm: Option<f64>,
    pub(super) margin_top_mm: Option<f64>,
    pub(super) margin_bottom_mm: Option<f64>,
    pub(super) margin_left_mm: Option<f64>,
    pub(super) margin_right_mm: Option<f64>,
    pub(super) title_pg: bool,
    pub(super) header_refs: HashMap<String, String>, // "default"|"first"|"even" -> rId
    pub(super) footer_refs: HashMap<String, String>, // "default"|"first"|"even" -> rId
    pub(super) para_count: usize,
}

#[derive(Default, Debug)]
pub(super) struct ParsedHeaderFooterPart {
    pub(super) has_math: bool,
    pub(super) text: String,
    pub(super) has_bottom_border: bool,
    pub(super) has_page_field: bool,
    pub(super) has_numpages_field: bool,
    pub(super) page_number_format: Option<String>,
    pub(super) page_number_align: Option<String>,
    pub(super) style_id: Option<String>,
    pub(super) style_name: Option<String>,
    pub(super) font_zh: Option<String>,
    pub(super) font_en: Option<String>,
    pub(super) size_pt: Option<f64>,
    pub(super) align: Option<String>,
}

pub(super) fn instr_contains_field_token(instr: &str, token: &str) -> bool {
    instr
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|tok| tok.eq_ignore_ascii_case(token))
}

fn clean_page_field_decorations(annotated: &str) -> String {
    // Strip standard page-number wrappers around \x01PAGE\x01 and \x01NUMPAGES\x01
    let mut s = annotated.to_string();
    // Collapse common Chinese/English wrappers like "第 \x01PAGE\x01 页 / 共 \x01NUMPAGES\x01 页"
    let patterns = [
        "第\x01PAGE\x01页/共\x01NUMPAGES\x01页",
        "第 \x01PAGE\x01 页 / 共 \x01NUMPAGES\x01 页",
        "第\x01PAGE\x01页 共\x01NUMPAGES\x01页",
        "第 \x01PAGE\x01 页 共 \x01NUMPAGES\x01 页",
        "第\x01PAGE\x01页",
        "第 \x01PAGE\x01 页",
        "共\x01NUMPAGES\x01页",
        "共 \x01NUMPAGES\x01 页",
        "Page \x01PAGE\x01 of \x01NUMPAGES\x01",
        "PAGE \x01PAGE\x01 OF \x01NUMPAGES\x01",
        "page \x01PAGE\x01 of \x01NUMPAGES\x01",
        "\x01PAGE\x01 / \x01NUMPAGES\x01",
        "\x01PAGE\x01/\x01NUMPAGES\x01",
        "— \x01PAGE\x01 —",
        "—\x01PAGE\x01—",
        "– \x01PAGE\x01 –",
        "–\x01PAGE\x01–",
        "― \x01PAGE\x01 ―",
        "－ \x01PAGE\x01 －",
        "- \x01PAGE\x01 -",
        "-\x01PAGE\x01-",
        "Page \x01PAGE\x01",
        "\x01PAGE\x01",
        "\x01NUMPAGES\x01",
    ];
    for pat in patterns {
        s = s.replace(pat, " ");
    }
    // Remove any leftover isolated page decoration symbols if only whitespace + decoration remained
    let trimmed = s.trim();
    if trimmed.chars().all(|c| {
        matches!(
            c,
            ' ' | '\t' | '—' | '–' | '―' | '－' | '-' | '/' | '第' | '页' | '共'
        )
    }) {
        return String::new();
    }
    // Trim stray trailing/leading separators left next to stripped page numbers
    let cleaned = trimmed
        .trim_end_matches([' ', '\t', '—', '–', '-', '/', '|'])
        .trim_start_matches([' ', '\t', '—', '–', '-', '/', '|'])
        .trim();
    cleaned.to_string()
}

fn detect_page_num_format(has_page: bool, has_numpages: bool, annotated: &str) -> Option<String> {
    if !has_page && !has_numpages {
        return None;
    }
    if has_numpages {
        return Some("of_total".to_string());
    }
    if annotated.contains('—')
        || annotated.contains('–')
        || annotated.contains('―')
        || annotated.contains('－')
    {
        return Some("dash".to_string());
    }
    if let Some(pos) = annotated.find("\x01PAGE\x01") {
        let before = annotated[..pos].trim_end();
        let after = annotated[pos + "\x01PAGE\x01".len()..].trim_start();
        if before.ends_with('-') && after.starts_with('-') {
            return Some("dash".to_string());
        }
    }
    Some("plain".to_string())
}

/// Load only internal stories referenced by a section. Style analysis and
/// conversion warnings share the same parsed copy and XML read budget.
pub(super) fn read_stories(
    pkg: &mut DocxPackage,
    rels: &DocumentRels,
    sections: &[ParsedSectPr],
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
) -> Result<HashMap<String, ParsedHeaderFooterPart>, String> {
    let mut stories = HashMap::new();
    let mut visited = std::collections::HashSet::new();
    for section in sections {
        let headers = section
            .header_refs
            .values()
            .filter_map(|rid| rels.headers.get(rid));
        let footers = section
            .footer_refs
            .values()
            .filter_map(|rid| rels.footers.get(rid));
        for path in headers.chain(footers) {
            if visited.insert(path) {
                if let Some(xml) = pkg.read_xml(path)? {
                    stories.insert(path.clone(), parse_header_footer_xml(&xml, styles, theme));
                }
            }
        }
    }
    Ok(stories)
}

pub(super) fn parse_header_footer_xml(
    xml: &str,
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
) -> ParsedHeaderFooterPart {
    let mut part = ParsedHeaderFooterPart::default();
    let mut reader = quick_xml::NsReader::from_str(xml);
    let mut math_depth = 0usize;
    let mut buf = Vec::new();

    let mut in_p = false;
    let mut in_ppr = false;
    let mut in_pbdr = false;
    let mut in_r = false;
    let mut in_r_rpr = false;
    let mut in_t = false;
    let mut in_instr = false;
    let mut cur_p_style: Option<String> = None;
    let mut cur_jc: Option<String> = None;
    let mut cur_ptab_align: Option<String> = None;
    let mut cur_bottom_border = false;
    let mut referenced_theme = false;

    // Field tracking
    let mut fld_depth: usize = 0;
    let mut fld_in_result = false;
    let mut fld_instr_buf = String::new();
    let mut fld_is_page_related = false;
    let mut simple_fld_page_related = false;

    let mut para_has_page = false;
    let mut para_has_numpages = false;
    let mut para_annotated = String::new();
    let mut text_lines: Vec<String> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                if math_depth > 0 || super::office_math::is_math(&reader, e, &local) {
                    part.has_math = true;
                    math_depth += usize::from(is_start);
                    buf.clear();
                    continue;
                }
                match local.as_str() {
                    "p" if is_start => {
                        in_p = true;
                        in_ppr = false;
                        in_pbdr = false;
                        in_r = false;
                        in_r_rpr = false;
                        cur_p_style = None;
                        cur_jc = None;
                        cur_ptab_align = None;
                        cur_bottom_border = false;
                        fld_depth = 0;
                        fld_in_result = false;
                        fld_instr_buf.clear();
                        fld_is_page_related = false;
                        simple_fld_page_related = false;
                        para_has_page = false;
                        para_has_numpages = false;
                        para_annotated.clear();
                    }
                    "pPr" if is_start && in_p && !in_r => in_ppr = true,
                    "pBdr" if is_start && in_ppr => in_pbdr = true,
                    "r" if is_start && in_p => {
                        in_r = true;
                        in_r_rpr = false;
                    }
                    "rPr" if is_start && in_r => in_r_rpr = true,
                    "rFonts" if in_r_rpr => {
                        let (zh, en) = extract_rfonts(e, theme, &mut referenced_theme);
                        if part.font_zh.is_none() {
                            part.font_zh = zh;
                        }
                        if part.font_en.is_none() {
                            part.font_en = en;
                        }
                    }
                    "sz" if in_r_rpr && part.size_pt.is_none() => {
                        if let Some(v) = attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok()) {
                            if v > 0.0 {
                                part.size_pt = Some(round1(v / 2.0));
                            }
                        }
                    }
                    "pStyle" if in_ppr => {
                        cur_p_style = attr_val(e, "w:val");
                    }
                    "jc" if in_ppr => {
                        if let Some(v) = attr_val(e, "w:val") {
                            cur_jc = Some(match v.to_ascii_lowercase().as_str() {
                                "center" => "center".to_string(),
                                "right" | "end" => "right".to_string(),
                                _ => "left".to_string(),
                            });
                        }
                    }
                    "bottom" if in_pbdr => {
                        if parse_border_edge(e, theme).visible {
                            cur_bottom_border = true;
                        }
                    }
                    "ptab" if in_p => {
                        if let Some(al) = attr_val(e, "w:alignment") {
                            let mapped = match al.to_ascii_lowercase().as_str() {
                                "center" => Some("center".to_string()),
                                "right" => Some("right".to_string()),
                                "left" => Some("left".to_string()),
                                _ => None,
                            };
                            if mapped.is_some() {
                                cur_ptab_align = mapped;
                            }
                        }
                    }
                    "fldSimple" if in_p => {
                        let instr = attr_val(e, "w:instr").unwrap_or_default();
                        let is_page = instr_contains_field_token(&instr, "PAGE");
                        let is_numpages = instr_contains_field_token(&instr, "NUMPAGES")
                            || instr_contains_field_token(&instr, "SECTIONPAGES");
                        if is_page {
                            para_has_page = true;
                            para_annotated.push_str("\x01PAGE\x01");
                        }
                        if is_numpages {
                            para_has_numpages = true;
                            para_annotated.push_str("\x01NUMPAGES\x01");
                        }
                        if is_start {
                            simple_fld_page_related = is_page || is_numpages;
                        }
                    }
                    "fldChar" if in_p => {
                        let ftype = attr_val(e, "w:fldCharType").unwrap_or_default();
                        match ftype.as_str() {
                            "begin" => {
                                fld_depth += 1;
                                if fld_depth == 1 {
                                    fld_in_result = false;
                                    fld_instr_buf.clear();
                                    fld_is_page_related = false;
                                }
                            }
                            "separate" => {
                                if fld_depth == 1 {
                                    fld_in_result = true;
                                    let is_page =
                                        instr_contains_field_token(&fld_instr_buf, "PAGE");
                                    let is_numpages =
                                        instr_contains_field_token(&fld_instr_buf, "NUMPAGES")
                                            || instr_contains_field_token(
                                                &fld_instr_buf,
                                                "SECTIONPAGES",
                                            );
                                    if is_page {
                                        para_has_page = true;
                                        para_annotated.push_str("\x01PAGE\x01");
                                    }
                                    if is_numpages {
                                        para_has_numpages = true;
                                        para_annotated.push_str("\x01NUMPAGES\x01");
                                    }
                                    fld_is_page_related = is_page || is_numpages;
                                }
                            }
                            "end" => {
                                if fld_depth == 1 && !fld_in_result {
                                    let is_page =
                                        instr_contains_field_token(&fld_instr_buf, "PAGE");
                                    let is_numpages =
                                        instr_contains_field_token(&fld_instr_buf, "NUMPAGES")
                                            || instr_contains_field_token(
                                                &fld_instr_buf,
                                                "SECTIONPAGES",
                                            );
                                    if is_page {
                                        para_has_page = true;
                                        para_annotated.push_str("\x01PAGE\x01");
                                    }
                                    if is_numpages {
                                        para_has_numpages = true;
                                        para_annotated.push_str("\x01NUMPAGES\x01");
                                    }
                                }
                                fld_depth = fld_depth.saturating_sub(1);
                                if fld_depth == 0 {
                                    fld_in_result = false;
                                    fld_is_page_related = false;
                                    fld_instr_buf.clear();
                                }
                            }
                            _ => {}
                        }
                    }
                    "instrText" if is_start && in_p => in_instr = true,
                    "t" if is_start && in_p => in_t = true,
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) if math_depth == 0 => {
                if let Ok(txt) = e.unescape() {
                    if in_instr && fld_depth > 0 && !fld_in_result {
                        fld_instr_buf.push_str(&txt);
                    } else if in_t {
                        let skip =
                            simple_fld_page_related || (fld_depth > 0 && fld_is_page_related);
                        if !skip {
                            para_annotated.push_str(&txt);
                        }
                    }
                }
            }
            Ok(Event::End(_)) if math_depth > 0 => math_depth -= 1,
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "t" => in_t = false,
                    "instrText" => in_instr = false,
                    "fldSimple" => simple_fld_page_related = false,
                    "pBdr" => in_pbdr = false,
                    "rPr" => in_r_rpr = false,
                    "r" => {
                        in_r = false;
                        in_r_rpr = false;
                    }
                    "pPr" => {
                        in_ppr = false;
                        in_pbdr = false;
                    }
                    "p" if in_p => {
                        in_p = false;
                        in_r = false;
                        in_r_rpr = false;
                        let style_props = cur_p_style
                            .as_deref()
                            .and_then(|sid| styles.para_styles.get(sid))
                            .map(|s| resolve_style_from_start(&styles.para_styles, s));
                        if part.style_id.is_none() {
                            if let Some(ref sid) = cur_p_style {
                                part.style_id = Some(sid.clone());
                                part.style_name = style_props
                                    .as_ref()
                                    .map(|s| s.name.clone())
                                    .filter(|n| !n.is_empty());
                            }
                        }
                        if part.font_zh.is_none() {
                            part.font_zh = style_props.as_ref().and_then(|s| s.font_zh.clone());
                        }
                        if part.font_en.is_none() {
                            part.font_en = style_props.as_ref().and_then(|s| s.font_en.clone());
                        }
                        if part.size_pt.is_none() {
                            part.size_pt = style_props.as_ref().and_then(|s| s.size_pt);
                        }
                        if part.align.is_none() {
                            part.align = cur_ptab_align
                                .clone()
                                .or_else(|| cur_jc.clone())
                                .or_else(|| style_props.as_ref().and_then(|s| s.align.clone()));
                        }
                        let has_bdr = cur_bottom_border
                            || style_props
                                .as_ref()
                                .and_then(|s| s.border_bottom)
                                .unwrap_or(false);
                        if has_bdr {
                            part.has_bottom_border = true;
                        }

                        if para_has_page || para_has_numpages {
                            part.has_page_field |= para_has_page;
                            part.has_numpages_field |= para_has_numpages;
                            if let Some(fmt) = detect_page_num_format(
                                para_has_page,
                                para_has_numpages,
                                &para_annotated,
                            ) {
                                // Prefer of_total > dash > plain
                                let should_replace = match part.page_number_format.as_deref() {
                                    None => true,
                                    Some("plain") => fmt == "dash" || fmt == "of_total",
                                    Some("dash") => fmt == "of_total",
                                    _ => false,
                                };
                                if should_replace {
                                    part.page_number_format = Some(fmt);
                                }
                            }
                            let eff_align = cur_ptab_align
                                .clone()
                                .or_else(|| cur_jc.clone())
                                .or_else(|| {
                                    style_props.as_ref().and_then(|s| s.align.clone()).map(|a| {
                                        if a == "justify" {
                                            "left".to_string()
                                        } else {
                                            a
                                        }
                                    })
                                });
                            if eff_align.is_some() {
                                part.page_number_align = eff_align;
                            }
                            let cleaned = clean_page_field_decorations(&para_annotated);
                            if !cleaned.is_empty() {
                                text_lines.push(cleaned);
                            }
                        } else {
                            let t = para_annotated.trim();
                            if !t.is_empty() {
                                text_lines.push(t.to_string());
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

    part.text = text_lines.join(" ").trim().to_string();
    part
}
