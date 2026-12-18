use crate::common::text::contains_cjk;
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::ooxml::color::{apply_theme_tint_shade, normalize_hex_color};
use crate::ooxml::spec::{round1, round2, twips_to_pt};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashMap;
pub(super) fn parse_line_spacing(line: f64, line_rule: Option<&str>) -> (String, f64) {
    match line_rule.unwrap_or("auto").trim() {
        r if r.eq_ignore_ascii_case("exact") => ("exact".to_string(), twips_to_pt(line)),
        r if r.eq_ignore_ascii_case("atLeast") => ("atLeast".to_string(), twips_to_pt(line)),
        _ => ("multiple".to_string(), round2(line / 240.0)),
    }
}

pub(super) fn parse_on_off_attr(e: &BytesStart<'_>) -> bool {
    !matches!(
        attr_val(e, "w:val")
            .map(|v| v.to_ascii_lowercase())
            .as_deref(),
        Some("0" | "false" | "off")
    )
}

// ---------------------------------------------------------------------------
// 1. Theme Font & Color Resolution (word/theme/theme1.xml)
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Debug)]
pub(super) struct ThemeInfo {
    pub(super) loaded: bool,
    pub(super) major_latin: Option<String>,
    pub(super) major_ea: Option<String>,
    pub(super) major_script: Option<String>,
    pub(super) minor_latin: Option<String>,
    pub(super) minor_ea: Option<String>,
    pub(super) minor_script: Option<String>,
    pub(super) colors: HashMap<String, String>,
}

impl ThemeInfo {
    pub(super) fn major_zh(&self) -> Option<&str> {
        self.major_script.as_deref().or(self.major_ea.as_deref())
    }

    pub(super) fn minor_zh(&self) -> Option<&str> {
        self.minor_script.as_deref().or(self.minor_ea.as_deref())
    }

    pub(super) fn major_en(&self) -> Option<&str> {
        self.major_latin.as_deref()
    }

    pub(super) fn minor_en(&self) -> Option<&str> {
        self.minor_latin.as_deref()
    }

    pub(super) fn resolve_zh_theme(&self, theme_attr: &str) -> Option<String> {
        let key = theme_attr
            .trim()
            .trim_start_matches('+')
            .to_ascii_lowercase();
        if key.starts_with("major") {
            self.major_zh().map(|s| s.to_string())
        } else if key.starts_with("minor") {
            self.minor_zh().map(|s| s.to_string())
        } else {
            None
        }
    }

    pub(super) fn resolve_en_theme(&self, theme_attr: &str) -> Option<String> {
        let key = theme_attr
            .trim()
            .trim_start_matches('+')
            .to_ascii_lowercase();
        if key.starts_with("major") {
            self.major_en().map(|s| s.to_string())
        } else if key.starts_with("minor") {
            self.minor_en().map(|s| s.to_string())
        } else {
            None
        }
    }

    pub(super) fn resolve_theme_color_with_mod(
        &self,
        theme_color: &str,
        theme_shade: Option<&str>,
        theme_tint: Option<&str>,
    ) -> Option<String> {
        let lower = theme_color.to_ascii_lowercase();
        let k = match lower.as_str() {
            "dark1" | "text1" | "dk1" => "dk1",
            "light1" | "background1" | "lt1" => "lt1",
            "dark2" | "text2" | "dk2" => "dk2",
            "light2" | "background2" | "lt2" => "lt2",
            "accent1" => "accent1",
            "accent2" => "accent2",
            "accent3" => "accent3",
            "accent4" => "accent4",
            "accent5" => "accent5",
            "accent6" => "accent6",
            "hyperlink" | "hlink" => "hlink",
            "followedhyperlink" | "folhlink" => "folhlink",
            other => other,
        };
        let base = self.colors.get(k)?;
        Some(apply_theme_tint_shade(base, theme_shade, theme_tint))
    }
}

pub(super) fn parse_theme_xml(xml: &str) -> ThemeInfo {
    parse_theme_for_script(xml, Some("Hans"))
}

pub(super) fn parse_theme_for_script(xml: &str, east_asian_script: Option<&str>) -> ThemeInfo {
    let mut info = ThemeInfo {
        loaded: true,
        ..Default::default()
    };
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_major = false;
    let mut in_minor = false;
    let mut in_clr_scheme = false;
    let mut cur_clr_slot: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "majorFont" if is_start => in_major = true,
                    "minorFont" if is_start => in_minor = true,
                    "clrScheme" if is_start => in_clr_scheme = true,
                    "latin" if in_major || in_minor => {
                        if let Some(tf) = attr_val(e, "typeface").filter(|s| !s.trim().is_empty()) {
                            if in_major {
                                info.major_latin = Some(tf);
                            } else if in_minor {
                                info.minor_latin = Some(tf);
                            }
                        }
                    }
                    "ea" if in_major || in_minor => {
                        if let Some(tf) = attr_val(e, "typeface").filter(|s| !s.trim().is_empty()) {
                            if in_major {
                                info.major_ea = Some(tf);
                            } else if in_minor {
                                info.minor_ea = Some(tf);
                            }
                        }
                    }
                    "font" if in_major || in_minor => {
                        let script = attr_val(e, "script").unwrap_or_default();
                        if east_asian_script.is_some_and(|s| script.eq_ignore_ascii_case(s)) {
                            if let Some(tf) =
                                attr_val(e, "typeface").filter(|s| !s.trim().is_empty())
                            {
                                if in_major {
                                    info.major_script = Some(tf);
                                } else if in_minor {
                                    info.minor_script = Some(tf);
                                }
                            }
                        }
                    }
                    "dk1" | "lt1" | "dk2" | "lt2" | "accent1" | "accent2" | "accent3"
                    | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink"
                        if in_clr_scheme && is_start =>
                    {
                        cur_clr_slot = Some(local.to_ascii_lowercase());
                    }
                    "srgbClr" if cur_clr_slot.is_some() => {
                        if let Some(hex) = attr_val(e, "val").and_then(|v| normalize_hex_color(&v))
                        {
                            if let Some(ref slot) = cur_clr_slot {
                                info.colors.insert(slot.clone(), hex);
                            }
                        }
                    }
                    "sysClr" if cur_clr_slot.is_some() => {
                        if let Some(hex) = attr_val(e, "lastClr")
                            .or_else(|| attr_val(e, "val"))
                            .and_then(|v| normalize_hex_color(&v))
                        {
                            if let Some(ref slot) = cur_clr_slot {
                                info.colors.insert(slot.clone(), hex);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "majorFont" => in_major = false,
                    "minorFont" => in_minor = false,
                    "clrScheme" => {
                        in_clr_scheme = false;
                        cur_clr_slot = None;
                    }
                    "dk1" | "lt1" | "dk2" | "lt2" | "accent1" | "accent2" | "accent3"
                    | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink" => {
                        cur_clr_slot = None;
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    info
}

pub(super) fn extract_rfonts(
    e: &BytesStart<'_>,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> (Option<String>, Option<String>) {
    let mut font_zh: Option<String> = None;
    let mut font_en: Option<String> = None;

    if let Some(ea) = attr_val(e, "w:eastAsia").filter(|s| !s.trim().is_empty()) {
        if ea.trim().starts_with('+') {
            *referenced_theme = true;
            font_zh = theme.resolve_zh_theme(&ea);
        } else {
            font_zh = Some(ea.trim().to_string());
        }
    }
    if font_zh.is_none() {
        if let Some(ea_theme) = attr_val(e, "w:eastAsiaTheme").filter(|s| !s.trim().is_empty()) {
            *referenced_theme = true;
            font_zh = theme.resolve_zh_theme(&ea_theme);
        }
    }

    let raw_en = attr_val(e, "w:ascii")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| attr_val(e, "w:hAnsi").filter(|s| !s.trim().is_empty()));
    if let Some(en) = raw_en {
        if en.trim().starts_with('+') {
            *referenced_theme = true;
            font_en = theme.resolve_en_theme(&en);
        } else if contains_cjk(&en) {
            if font_zh.is_none() {
                font_zh = Some(en.trim().to_string());
            }
        } else {
            font_en = Some(en.trim().to_string());
        }
    }
    if font_en.is_none() {
        let en_theme = attr_val(e, "w:asciiTheme")
            .filter(|s| !s.trim().is_empty())
            .or_else(|| attr_val(e, "w:hAnsiTheme").filter(|s| !s.trim().is_empty()));
        if let Some(t) = en_theme {
            *referenced_theme = true;
            font_en = theme.resolve_en_theme(&t);
        }
    }

    (font_zh, font_en)
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Default)]
pub(super) enum ExtractedColor {
    Explicit(String),
    Auto,
    #[default]
    Unset,
}

impl ExtractedColor {
    pub(super) fn is_set(&self) -> bool {
        !matches!(self, ExtractedColor::Unset)
    }
}

pub(super) fn extract_color(e: &BytesStart<'_>, theme: &ThemeInfo) -> ExtractedColor {
    // OOXML spec: w:themeColor (with optional w:themeShade/w:themeTint) takes precedence over cached w:val
    if let Some(tc) = attr_val(e, "w:themeColor") {
        let shade = attr_val(e, "w:themeShade");
        let tint = attr_val(e, "w:themeTint");
        if let Some(hex) =
            theme.resolve_theme_color_with_mod(&tc, shade.as_deref(), tint.as_deref())
        {
            return ExtractedColor::Explicit(hex);
        }
    }
    if let Some(val) = attr_val(e, "w:val") {
        if val.trim().eq_ignore_ascii_case("auto") {
            return ExtractedColor::Auto;
        }
        if let Some(hex) = normalize_hex_color(&val) {
            return ExtractedColor::Explicit(hex);
        }
    }
    ExtractedColor::Unset
}

pub(super) fn extract_shading_fill(e: &BytesStart<'_>, theme: &ThemeInfo) -> Option<String> {
    if let Some(tf) = attr_val(e, "w:themeFill") {
        let shade = attr_val(e, "w:themeFillShade");
        let tint = attr_val(e, "w:themeFillTint");
        if let Some(hex) =
            theme.resolve_theme_color_with_mod(&tf, shade.as_deref(), tint.as_deref())
        {
            return Some(hex);
        }
    }
    attr_val(e, "w:fill").and_then(|v| normalize_hex_color(&v))
}

// ---------------------------------------------------------------------------
// Stylesheet & Numbering Parsers (word/styles.xml, word/numbering.xml)
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedBorderEdge {
    pub(super) visible: bool,
    pub(super) color: Option<String>,
}

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedBorders {
    pub(super) top: Option<ParsedBorderEdge>,
    pub(super) bottom: Option<ParsedBorderEdge>,
    pub(super) left: Option<ParsedBorderEdge>,
    pub(super) right: Option<ParsedBorderEdge>,
    pub(super) inside_h: Option<ParsedBorderEdge>,
    pub(super) inside_v: Option<ParsedBorderEdge>,
}

impl ParsedBorders {
    pub(super) fn set_edge(&mut self, side: &str, edge: ParsedBorderEdge) {
        match side {
            "top" => self.top = Some(edge),
            "bottom" => self.bottom = Some(edge),
            "left" => self.left = Some(edge),
            "right" => self.right = Some(edge),
            "insideH" => self.inside_h = Some(edge),
            "insideV" => self.inside_v = Some(edge),
            _ => {}
        }
    }

    pub(super) fn has_any_visible(&self) -> bool {
        [
            &self.top,
            &self.bottom,
            &self.left,
            &self.right,
            &self.inside_h,
            &self.inside_v,
        ]
        .into_iter()
        .flatten()
        .any(|e| e.visible)
    }
}

pub(super) fn parse_border_edge(e: &BytesStart<'_>, theme: &ThemeInfo) -> ParsedBorderEdge {
    let val = attr_val(e, "w:val")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let sz = attr_val(e, "w:sz").and_then(|v| v.parse::<f64>().ok());
    let visible = !val.is_empty() && val != "none" && val != "nil" && sz != Some(0.0);
    let color = if visible {
        attr_val(e, "w:themeColor")
            .and_then(|tc| {
                let shade = attr_val(e, "w:themeShade");
                let tint = attr_val(e, "w:themeTint");
                theme.resolve_theme_color_with_mod(&tc, shade.as_deref(), tint.as_deref())
            })
            .or_else(|| {
                attr_val(e, "w:color").and_then(|c| {
                    if c.eq_ignore_ascii_case("auto") {
                        Some("#000000".to_string())
                    } else {
                        normalize_hex_color(&c)
                    }
                })
            })
    } else {
        None
    };
    ParsedBorderEdge { visible, color }
}

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedCellMargins {
    pub(super) top_pt: Option<f64>,
    pub(super) bottom_pt: Option<f64>,
    pub(super) left_pt: Option<f64>,
    pub(super) right_pt: Option<f64>,
}

impl ParsedCellMargins {
    pub(super) fn set_side_pt(&mut self, side: &str, pt: f64) {
        match side {
            "top" => self.top_pt = Some(pt),
            "bottom" => self.bottom_pt = Some(pt),
            "left" => self.left_pt = Some(pt),
            "right" => self.right_pt = Some(pt),
            _ => {}
        }
    }

    pub(super) fn effective_padding_pt(&self) -> Option<f64> {
        let mut v_sum = 0.0;
        let mut v_cnt = 0;
        if let Some(t) = self.top_pt.filter(|v| *v > 0.0) {
            v_sum += t;
            v_cnt += 1;
        }
        if let Some(b) = self.bottom_pt.filter(|v| *v > 0.0) {
            v_sum += b;
            v_cnt += 1;
        }
        if v_cnt > 0 {
            return Some(round1(v_sum / v_cnt as f64));
        }
        let mut h_sum = 0.0;
        let mut h_cnt = 0;
        if let Some(l) = self.left_pt.filter(|v| *v > 0.0) {
            h_sum += l;
            h_cnt += 1;
        }
        if let Some(r) = self.right_pt.filter(|v| *v > 0.0) {
            h_sum += r;
            h_cnt += 1;
        }
        if h_cnt > 0 {
            return Some(round1(h_sum / h_cnt as f64));
        }
        None
    }
}

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedTableConditionalStyle {
    pub(super) borders: ParsedBorders,
    pub(super) cell_mar: ParsedCellMargins,
    pub(super) shd_fill: Option<String>,
    pub(super) font_zh: Option<String>,
    pub(super) font_en: Option<String>,
    pub(super) size_pt: Option<f64>,
    pub(super) bold: Option<bool>,
    pub(super) italic: Option<bool>,
    pub(super) color: ExtractedColor,
    pub(super) align: Option<String>,
    pub(super) line_spacing_rule: Option<String>,
    pub(super) line_spacing_value: Option<f64>,
}

impl ParsedTableConditionalStyle {
    pub(super) fn has_text_or_fill_overrides(&self) -> bool {
        self.shd_fill.is_some()
            || self.font_zh.is_some()
            || self.font_en.is_some()
            || self.size_pt.is_some()
            || self.bold.is_some()
            || self.italic.is_some()
            || self.color.is_set()
            || self.align.is_some()
            || self.line_spacing_rule.is_some()
            || self.line_spacing_value.is_some()
    }
}

#[derive(Default, Clone, Debug)]
pub(super) struct ParsedTableStyleDefaults {
    pub(super) style_id: String,
    pub(super) name: String,
    pub(super) is_default: bool,
    pub(super) based_on: Option<String>,
    pub(super) borders: ParsedBorders,
    pub(super) cell_mar: ParsedCellMargins,
    pub(super) whole_table: ParsedTableConditionalStyle,
    pub(super) tbl_style_pr: HashMap<String, ParsedTableConditionalStyle>,
}
