use super::header_footer::instr_contains_field_token;
use super::numbering_parse::{
    detect_numbering_prefix, infer_numbering_kind_from_word_num, ParsedNumberingDef,
};
use super::outline::{
    aggregate_run_samples, detect_explicit_style_role, is_caption_text, ParsedBodyElement,
    ParsedImageInfo, ParsedParagraph, RunSample,
};
use super::style_resolve::{merge_style_props, resolve_para_base_style};
use super::styles_xml::{ParsedStyleProps, ParsedStylesSheet};
use super::theme::{
    extract_color, extract_rfonts, extract_shading_fill, parse_border_edge, parse_line_spacing,
    parse_on_off_attr, ExtractedColor, ThemeInfo,
};
use crate::common::xml::attr_val;
use crate::models::{TextRun, TextStyleSpec};
use crate::ooxml::color::{is_white_hex, resolve_auto_color_for_bg};
use crate::ooxml::spec::{map_word_align, round1, twips_to_pt};
use quick_xml::events::BytesStart;

#[derive(Default)]
pub(super) struct DocParaParser {
    preserve_empty: bool,
    toc_fld_depth: usize,
    in_toc_field: bool,
    cur_fld_instr: String,
    in_instr_text: bool,
    doc_fld_depth: usize,
    in_p: bool,
    in_ppr: bool,
    in_ppr_rpr: bool,
    in_pbdr: bool,
    in_numpr: bool,
    in_r: bool,
    in_r_rpr: bool,
    in_t: bool,
    cur_p_props: ParsedStyleProps,
    cur_p_style: Option<String>,
    cur_direct_align: Option<String>,
    cur_runs: Vec<(TextRun, ExtractedColor)>,
    cur_run_samples: Vec<RunSample>,
    cur_run_text: String,
    cur_r_font_zh: Option<String>,
    cur_r_font_en: Option<String>,
    cur_r_size_pt: Option<f64>,
    cur_r_bold: Option<bool>,
    cur_r_italic: Option<bool>,
    cur_r_underline: bool,
    cur_r_superscript: bool,
    direct: super::run_typography::DirectTypography,
    previous_properties_depth: usize,
    cur_r_color: ExtractedColor,
    cur_image_rid: Option<String>,
    cur_image_alt: Option<String>,
    cur_image_width_mm: Option<f64>,
    cur_is_page_break: bool,
    cur_p_in_toc: bool,
}

impl DocParaParser {
    pub(super) fn new(preserve_empty: bool) -> Self {
        Self {
            preserve_empty,
            ..Self::default()
        }
    }

    pub(super) fn accepts_equation(&self) -> bool {
        self.in_p && !self.in_ppr && !self.in_r && !self.cur_p_in_toc
    }

    pub(super) fn accepts_embedded_equation(&self) -> bool {
        self.in_p
            && self.in_r
            && !self.in_ppr
            && !self.in_r_rpr
            && !self.cur_p_in_toc
            && !self.in_t
            && !self.in_instr_text
    }

    fn flush_text_run(&mut self) {
        if !self.cur_run_text.is_empty() {
            let w = self
                .cur_run_text
                .chars()
                .filter(|c| !c.is_whitespace())
                .count();
            if w > 0 {
                self.cur_run_samples.push(RunSample {
                    char_weight: w,
                    font_zh: self.cur_r_font_zh.clone(),
                    font_en: self.cur_r_font_en.clone(),
                    size_pt: self.cur_r_size_pt,
                    bold: self.cur_r_bold,
                    italic: self.cur_r_italic,
                    color: self.cur_r_color.clone(),
                });
            }
            self.cur_runs.push((
                TextRun {
                    text: std::mem::take(&mut self.cur_run_text),
                    field_ref: None,
                    math: None,
                    bold: if self.cur_r_bold == Some(true) {
                        Some(true)
                    } else {
                        None
                    },
                    italic: if self.cur_r_italic == Some(true) {
                        Some(true)
                    } else {
                        None
                    },
                    superscript: self.cur_r_superscript.then_some(true),
                    typography: self.direct.properties(),
                    underline: if self.cur_r_underline {
                        Some(true)
                    } else {
                        None
                    },
                    code: None,
                    color: None,
                },
                self.cur_r_color.clone(),
            ));
        }
    }

    pub(super) fn push_equation(&mut self, run: TextRun) {
        if self.in_r {
            self.flush_text_run();
        }
        self.cur_runs.push((run, ExtractedColor::Unset));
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
        // w:rPrChange contains the old properties, including a complete w:rPr.
        // Do not let that subtree override the current marks or close the active run.
        if self.previous_properties_depth > 0 || local == "rPrChange" {
            self.previous_properties_depth += usize::from(is_start);
            return;
        }
        if self.in_r_rpr {
            self.direct.observe(local, e, losses);
        }
        let local = local.to_string();
        match local.as_str() {
            "p" if is_start => {
                self.in_p = true;
                self.in_ppr = false;
                self.in_ppr_rpr = false;
                self.in_pbdr = false;
                self.in_numpr = false;
                self.cur_p_props = ParsedStyleProps::default();
                self.cur_p_style = None;
                self.cur_direct_align = None;
                self.cur_runs.clear();
                self.cur_run_samples.clear();
                self.cur_image_rid = None;
                self.cur_image_alt = None;
                self.cur_image_width_mm = None;
                self.cur_is_page_break = false;
                self.cur_p_in_toc = self.in_toc_field;
            }
            "pPr" if is_start && self.in_p => self.in_ppr = true,
            "rPr" if is_start && self.in_ppr && !self.in_r => self.in_ppr_rpr = true,
            "pBdr" if is_start && self.in_ppr => self.in_pbdr = true,
            "numPr" if is_start && self.in_ppr => self.in_numpr = true,
            "pStyle" if self.in_ppr => {
                self.cur_p_style = attr_val(e, "w:val");
            }
            "jc" if self.in_ppr => {
                if let Some(v) = attr_val(e, "w:val") {
                    let mapped = map_word_align(&v);
                    self.cur_direct_align = Some(mapped.clone());
                    self.cur_p_props.align = Some(mapped);
                }
            }
            "outlineLvl" if self.in_ppr => {
                self.cur_p_props.outline_lvl =
                    attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
            }
            "keepNext" if self.in_ppr => {
                self.cur_p_props.keep_with_next = Some(parse_on_off_attr(e));
            }
            "bottom" if self.in_pbdr => {
                self.cur_p_props.border_bottom = Some(parse_border_edge(e, theme).visible);
            }
            "left" if self.in_pbdr => {
                self.cur_p_props.border_left = Some(parse_border_edge(e, theme).visible);
            }
            "shd" if self.in_ppr && !self.in_ppr_rpr => {
                if let Some(fill) = extract_shading_fill(e, theme) {
                    if !is_white_hex(&fill) {
                        self.cur_p_props.background_color = Some(fill);
                    }
                }
            }
            "numId" if self.in_numpr => {
                if let Some(v) = attr_val(e, "w:val") {
                    if v != "0" {
                        self.cur_p_props.num_id = Some(v);
                    }
                }
            }
            "ilvl" if self.in_numpr => {
                self.cur_p_props.ilvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
            }
            "spacing" if self.in_ppr => {
                if let Some(b) = attr_val(e, "w:before").and_then(|x| x.parse::<f64>().ok()) {
                    self.cur_p_props.space_before_pt = Some(twips_to_pt(b));
                } else if let Some(bl) =
                    attr_val(e, "w:beforeLines").and_then(|x| x.parse::<f64>().ok())
                {
                    self.cur_p_props.space_before_lines = Some(bl / 100.0);
                }
                if let Some(a) = attr_val(e, "w:after").and_then(|x| x.parse::<f64>().ok()) {
                    self.cur_p_props.space_after_pt = Some(twips_to_pt(a));
                } else if let Some(al) =
                    attr_val(e, "w:afterLines").and_then(|x| x.parse::<f64>().ok())
                {
                    self.cur_p_props.space_after_lines = Some(al / 100.0);
                }
                if let Some(line) = attr_val(e, "w:line").and_then(|x| x.parse::<f64>().ok()) {
                    if line > 0.0 {
                        let (rule, val) =
                            parse_line_spacing(line, attr_val(e, "w:lineRule").as_deref());
                        self.cur_p_props.line_spacing_rule = Some(rule);
                        self.cur_p_props.line_spacing_value = Some(val);
                    }
                }
            }
            "ind" if self.in_ppr => {
                if let Some(chars) =
                    attr_val(e, "w:firstLineChars").and_then(|x| x.parse::<f64>().ok())
                {
                    self.cur_p_props.first_line_indent_chars = Some(round1(chars / 100.0));
                    self.cur_p_props.first_line_twips = None;
                } else if let Some(fl) =
                    attr_val(e, "w:firstLine").and_then(|x| x.parse::<f64>().ok())
                {
                    self.cur_p_props.first_line_twips = Some(fl);
                    self.cur_p_props.first_line_indent_chars = None;
                }
                if let Some(left) = attr_val(e, "w:left").and_then(|x| x.parse::<f64>().ok()) {
                    self.cur_p_props.left_indent_twips = Some(left);
                }
            }
            "r" if is_start && self.in_p => {
                self.in_r = true;
                self.in_r_rpr = false;
                self.cur_run_text.clear();
                self.cur_r_font_zh = None;
                self.cur_r_font_en = None;
                self.cur_r_size_pt = None;
                self.cur_r_bold = None;
                self.cur_r_italic = None;
                self.cur_r_underline = false;
                self.cur_r_superscript = false;
                self.direct = Default::default();
                self.cur_r_color = ExtractedColor::Unset;
            }
            "rPr" if is_start && self.in_r => self.in_r_rpr = true,
            "rFonts" if self.in_r_rpr => {
                let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                if zh.is_some() {
                    self.cur_r_font_zh = zh;
                }
                if en.is_some() {
                    self.cur_r_font_en = en;
                }
            }
            "sz" if self.in_r_rpr => {
                if let Some(v) = attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok()) {
                    if v > 0.0 {
                        self.cur_r_size_pt = Some(round1(v / 2.0));
                    }
                }
            }
            "b" if self.in_r_rpr => {
                self.cur_r_bold = Some(parse_on_off_attr(e));
            }
            "i" if self.in_r_rpr => {
                self.cur_r_italic = Some(parse_on_off_attr(e));
            }
            "vertAlign" if self.in_r_rpr => {
                self.cur_r_superscript = attr_val(e, "w:val").as_deref() == Some("superscript");
            }
            "u" if self.in_r_rpr => {
                let val = attr_val(e, "w:val").unwrap_or_default();
                self.cur_r_underline = !val.eq_ignore_ascii_case("none");
            }
            "color" if self.in_r_rpr => {
                let extracted = extract_color(e, theme);
                if extracted.is_set() {
                    self.cur_r_color = extracted;
                }
            }
            "fldChar" if self.in_r => {
                let ftype = attr_val(e, "w:fldCharType").unwrap_or_default();
                match ftype.as_str() {
                    "begin" => {
                        self.doc_fld_depth += 1;
                        if self.doc_fld_depth == 1 {
                            self.cur_fld_instr.clear();
                        }
                    }
                    "separate" => {
                        if instr_contains_field_token(&self.cur_fld_instr, "TOC") {
                            self.in_toc_field = true;
                            self.toc_fld_depth = self.doc_fld_depth;
                            self.cur_p_in_toc = true;
                        }
                    }
                    "end" => {
                        if self.in_toc_field && self.doc_fld_depth == self.toc_fld_depth {
                            self.in_toc_field = false;
                            self.toc_fld_depth = 0;
                            self.cur_p_in_toc = true;
                        }
                        self.doc_fld_depth = self.doc_fld_depth.saturating_sub(1);
                        if self.doc_fld_depth == 0 {
                            self.cur_fld_instr.clear();
                        }
                    }
                    _ => {}
                }
            }
            "instrText" if is_start && self.in_r => self.in_instr_text = true,
            "docPr" | "cNvPr" if self.in_p => {
                if self.cur_image_alt.is_none() {
                    self.cur_image_alt = attr_val(e, "descr").filter(|s| !s.trim().is_empty());
                }
            }
            "extent" if self.in_p => {
                if self.cur_image_width_mm.is_none() {
                    self.cur_image_width_mm = attr_val(e, "cx")
                        .and_then(|v| v.parse::<f64>().ok())
                        .filter(|cx| *cx > 0.0)
                        .map(|cx| round1(cx / 36000.0));
                }
            }
            "blip" if self.in_p => {
                self.cur_image_rid = attr_val(e, "r:embed").or_else(|| attr_val(e, "embed"));
            }
            "t" if is_start && self.in_r => self.in_t = true,
            "tab" if self.in_r && !self.in_r_rpr => self.cur_run_text.push('\t'),
            "br" if self.in_r => {
                if attr_val(e, "w:type").as_deref() == Some("page") {
                    self.cur_is_page_break = true;
                } else {
                    self.cur_run_text.push('\n');
                }
            }
            _ => {}
        }
    }

    pub(super) fn handle_text(&mut self, txt: &str) {
        if self.in_instr_text && self.doc_fld_depth > 0 {
            self.cur_fld_instr.push_str(txt);
        } else if self.in_t && self.in_r {
            self.cur_run_text.push_str(txt);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_end(
        &mut self,
        local: &str,
        styles: &ParsedStylesSheet,
        numbering: &ParsedNumberingDef,
        theme: &ThemeInfo,
        fallback_spec: &TextStyleSpec,
        elements: &mut Vec<ParsedBodyElement>,
        paras_in_current_section: &mut usize,
        next_para_index: &mut usize,
    ) {
        if self.previous_properties_depth > 0 {
            self.previous_properties_depth -= 1;
            return;
        }
        let local = local.to_string();
        match local.as_str() {
            "t" => self.in_t = false,
            "instrText" => self.in_instr_text = false,
            "pBdr" => self.in_pbdr = false,
            "numPr" => self.in_numpr = false,
            "rPr" => {
                if self.in_r_rpr {
                    self.in_r_rpr = false;
                } else if self.in_ppr_rpr {
                    self.in_ppr_rpr = false;
                }
            }
            "pPr" if self.in_p => {
                self.in_ppr = false;
                self.in_ppr_rpr = false;
                self.in_pbdr = false;
                self.in_numpr = false;
            }
            "r" if self.in_r => {
                self.in_r = false;
                self.in_r_rpr = false;
                self.flush_text_run();
            }
            "p" if self.in_p => {
                self.in_p = false;
                self.in_ppr = false;
                self.in_ppr_rpr = false;
                self.in_pbdr = false;
                self.in_numpr = false;

                let full_text: String =
                    self.cur_runs.iter().map(|(r, _)| r.text.as_str()).collect();
                let trimmed = full_text.trim().to_string();
                let has_image = self.cur_image_rid.is_some();

                if !self.preserve_empty
                    && trimmed.is_empty()
                    && !has_image
                    && !self.cur_is_page_break
                {
                    return;
                }

                // Resolve effective paragraph props: docDefaults -> style chain -> direct pPr
                let mut base_props = resolve_para_base_style(styles, self.cur_p_style.as_deref());
                let style_name = if base_props.name.is_empty() {
                    None
                } else {
                    Some(base_props.name.clone())
                };
                merge_style_props(&mut base_props, &self.cur_p_props);

                let p_bg = base_props.background_color.as_deref();
                let settled_runs: Vec<TextRun> = self
                    .cur_runs
                    .drain(..)
                    .map(|(mut r, col)| {
                        r.color = match col {
                            ExtractedColor::Explicit(hex) => Some(hex),
                            ExtractedColor::Auto => Some(resolve_auto_color_for_bg(p_bg)),
                            ExtractedColor::Unset => None,
                        };
                        r
                    })
                    .collect();

                let is_bullet_list = base_props.num_id.as_ref().is_some_and(|num_id| {
                    let ilvl = base_props.ilvl.unwrap_or(0);
                    numbering
                        .resolve(num_id, ilvl)
                        .is_some_and(|(num_fmt, _)| num_fmt.eq_ignore_ascii_case("bullet"))
                });
                let explicit_role = if is_bullet_list {
                    None
                } else {
                    detect_explicit_style_role(
                        self.cur_p_style.as_deref(),
                        style_name.as_deref(),
                        base_props.outline_lvl,
                        &trimmed,
                    )
                };
                let prefer_major =
                    matches!(explicit_role, Some("title" | "h1" | "h2" | "h3" | "h4"));
                let effective_spec = aggregate_run_samples(
                    &self.cur_run_samples,
                    &base_props,
                    theme,
                    fallback_spec,
                    prefer_major,
                );

                // Numbering / list detection
                let mut is_list_item = false;
                let mut list_ordered = false;
                let mut prefix_kind = detect_numbering_prefix(&trimmed);
                if let Some(ref num_id) = base_props.num_id {
                    let ilvl = base_props.ilvl.unwrap_or(0);
                    if let Some((num_fmt, lvl_text)) = numbering.resolve(num_id, ilvl) {
                        if explicit_role
                            .map(|r| matches!(r, "h1" | "h2" | "h3" | "h4"))
                            .unwrap_or(false)
                        {
                            if prefix_kind.is_none() {
                                prefix_kind = infer_numbering_kind_from_word_num(num_fmt, lvl_text);
                            }
                        } else {
                            is_list_item = true;
                            list_ordered = !num_fmt.eq_ignore_ascii_case("bullet");
                        }
                    } else if explicit_role.is_none() {
                        is_list_item = true;
                        list_ordered = false;
                    }
                }

                let is_quote_styled = explicit_role == Some("quote")
                    || base_props.border_left == Some(true)
                    || (base_props.background_color.is_some()
                        && explicit_role.is_none()
                        && trimmed.chars().count() >= 4);

                let caption_flag = explicit_role == Some("caption")
                    || (!trimmed.is_empty()
                        && explicit_role.is_none()
                        && is_caption_text(&trimmed));

                let image = self.cur_image_rid.take().map(|rid| ParsedImageInfo {
                    rid,
                    alt: self.cur_image_alt.take(),
                    width_mm: self.cur_image_width_mm.take(),
                });

                let para_index = *next_para_index;
                if !trimmed.is_empty() && !self.cur_p_in_toc {
                    *next_para_index += 1;
                    *paras_in_current_section += 1;
                }

                let p_style_name = self.cur_p_style.as_deref().and(style_name);

                elements.push(ParsedBodyElement::Paragraph(ParsedParagraph {
                    para_index,
                    p_style_id: self.cur_p_style.clone(),
                    p_style_name,
                    text: trimmed,
                    runs: settled_runs,
                    direct_align: self.cur_direct_align.clone(),
                    explicit_role,
                    effective_spec,
                    prefix_kind,
                    is_caption_text: caption_flag,
                    is_quote_styled,
                    is_list_item,
                    list_ordered,
                    is_toc_entry: self.cur_p_in_toc,
                    is_page_break: self.cur_is_page_break,
                    image,
                }));
            }
            _ => {}
        }
    }
}
