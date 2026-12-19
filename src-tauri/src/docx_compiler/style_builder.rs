use super::body_emitter::{EmissionMode, NativeHeadingStyle};
use super::template_bake::{get_role_style_id, get_typography_spec, ROLE_DEFS};
use crate::models::{StyleProfile, TextRun, TextStyleSpec};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::{map_align, pt_to_half_pt, pt_to_twips, W_NS};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_text_el, write_xml_decl,
};
use quick_xml::Writer;
use std::io::Cursor;
pub(super) fn write_rpr_from_spec(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    override_bold: Option<bool>,
    override_italic: Option<bool>,
    override_underline: Option<bool>,
    override_color: Option<&str>,
    is_code: bool,
) -> Result<(), String> {
    start_el(w, "w:rPr", &[])?;
    let font_en = if is_code { "Consolas" } else { &spec.font_en };
    let font_zh = &spec.font_zh;
    write_empty(
        w,
        "w:rFonts",
        &[
            ("w:ascii", font_en),
            ("w:hAnsi", font_en),
            ("w:eastAsia", font_zh),
            ("w:cs", font_en),
        ],
    )?;

    let bold = override_bold.unwrap_or(spec.bold);
    if bold {
        write_empty(w, "w:b", &[])?;
        write_empty(w, "w:bCs", &[])?;
    } else if override_bold == Some(false) {
        write_empty(w, "w:b", &[("w:val", "0")])?;
    }

    let italic = override_italic.unwrap_or(spec.italic);
    if italic {
        write_empty(w, "w:i", &[])?;
        write_empty(w, "w:iCs", &[])?;
    } else if override_italic == Some(false) {
        write_empty(w, "w:i", &[("w:val", "0")])?;
    }

    if override_underline == Some(true) {
        write_empty(w, "w:u", &[("w:val", "single")])?;
    }

    let color_hex = override_color
        .map(|c| clean_hex(c, "1E293B"))
        .unwrap_or_else(|| clean_hex(&spec.color, "1E293B"));
    write_empty(w, "w:color", &[("w:val", &color_hex)])?;

    let sz_pt = if is_code {
        (spec.size_pt - 1.0).max(8.5)
    } else {
        spec.size_pt
    };
    let half_pt = pt_to_half_pt(sz_pt).to_string();
    write_empty(w, "w:sz", &[("w:val", &half_pt)])?;
    write_empty(w, "w:szCs", &[("w:val", &half_pt)])?;

    if is_code {
        write_empty(
            w,
            "w:shd",
            &[
                ("w:val", "clear"),
                ("w:color", "auto"),
                ("w:fill", "F1F5F9"),
            ],
        )?;
    }
    write_empty(w, "w:lang", &[("w:val", "en-US"), ("w:eastAsia", "zh-CN")])?;
    end_el(w, "w:rPr")
}

pub(super) fn line_spacing_attributes(spec: &TextStyleSpec) -> (i64, &'static str) {
    if spec.line_spacing_rule.eq_ignore_ascii_case("exact") {
        (pt_to_twips(spec.line_spacing_value), "exact")
    } else if spec.line_spacing_rule.eq_ignore_ascii_case("atLeast") {
        (pt_to_twips(spec.line_spacing_value), "atLeast")
    } else {
        ((spec.line_spacing_value * 240.0).round() as i64, "auto")
    }
}

fn write_spacing_from_spec(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
) -> Result<(), String> {
    let before = pt_to_twips(spec.space_before_pt).to_string();
    let after = pt_to_twips(spec.space_after_pt).to_string();
    let (line, rule) = line_spacing_attributes(spec);
    write_empty(
        w,
        "w:spacing",
        &[
            ("w:before", &before),
            ("w:after", &after),
            ("w:line", &line.to_string()),
            ("w:lineRule", rule),
        ],
    )
}

/// Use sparse references only for explicitly bound native styles. The standard
/// paragraph ID alone does not carry the user's profile in an imported shell.
pub(super) struct RoleFormatting<'a> {
    spec: &'a TextStyleSpec,
    bound_id: Option<&'a str>,
    native_heading: Option<&'a NativeHeadingStyle>,
    standard_id: &'static str,
    body_size: f64,
    native: bool,
    outline_level: Option<u8>,
    suppress_numbering: bool,
}

impl<'a> RoleFormatting<'a> {
    pub(super) fn new(
        mode: &'a EmissionMode,
        style: &'a StyleProfile,
        role: &'static str,
        standard_id: &'static str,
    ) -> Self {
        let def = ROLE_DEFS
            .iter()
            .find(|d| d.key == role)
            .expect("known paragraph role");
        let ctx = mode.style_ref_ctx();
        Self {
            spec: get_typography_spec(&style.typography, role),
            bound_id: ctx.and_then(|c| get_role_style_id(&c.role_map, role)),
            native_heading: def
                .outline_lvl
                .and_then(|_| ctx?.native_heading_styles.get(role)),
            standard_id,
            body_size: style.typography.body.size_pt,
            native: ctx.is_some(),
            outline_level: def.outline_lvl,
            suppress_numbering: def.outline_lvl.is_some()
                && ctx.is_some_and(|c| c.suppress_heading_roles),
        }
    }

    // An explicit exception applies only to this paragraph. Retain its
    // native style ID and text so Word can resume the list on the next one.
    pub(super) fn with_heading_numbering(mut self, numbered: Option<bool>) -> Self {
        if self.native_heading.is_some() && numbered == Some(false) {
            self.suppress_numbering = true;
        }
        self
    }

    pub(super) fn has_native_heading_style(&self) -> bool {
        self.native_heading.is_some()
    }

    pub(super) fn paragraph(
        &self,
        w: &mut Writer<Cursor<Vec<u8>>>,
        indent: Option<bool>,
        align: Option<&str>,
    ) -> Result<(), String> {
        // Apply a deliberate reset at paragraph precedence, including when
        // the bound style competes with indentation from the list level.
        let indent = indent.or_else(|| {
            self.native_heading
                .filter(|heading| heading.reset_indent)
                .map(|_| false)
        });
        if let Some(sid) = self.bound_id {
            return write_styleref_ppr(
                w,
                Some(sid),
                self.suppress_numbering,
                indent,
                align,
                self.body_size,
            );
        }
        let indent = if !self.native && self.standard_id != "Normal" {
            Some(false)
        } else {
            indent
        };
        write_profile_ppr(
            w,
            self.spec,
            // Inherit the detected numbering, but keep profile formatting
            // explicit for an unbound heading just like any other manual role.
            Some(
                self.native_heading
                    .map_or(self.standard_id, |heading| &heading.id),
            ),
            indent,
            align,
            self.native.then_some(self),
        )
    }

    /// Word joins consecutive Office Math elements when opening a document.
    /// Keep a real editing boundary without injecting characters into the text.
    pub(super) fn runs(
        &self,
        w: &mut Writer<Cursor<Vec<u8>>>,
        runs: &[TextRun],
    ) -> Result<(), String> {
        let mut after_math = false;
        for run in runs {
            if after_math && run.math.is_some() {
                start_el(w, "w:sdt", &[])?;
                start_el(w, "w:sdtPr", &[])?;
                write_empty(
                    w,
                    "w:tag",
                    &[("w:val", crate::ooxml::spec::INLINE_MATH_TAG)],
                )?;
                write_empty(w, "w:richText", &[])?;
                end_el(w, "w:sdtPr")?;
                start_el(w, "w:sdtContent", &[])?;
                self.run(w, run)?;
                end_el(w, "w:sdtContent")?;
                end_el(w, "w:sdt")?;
            } else {
                self.run(w, run)?;
            }
            if !run.text.is_empty() {
                after_math = run.math.is_some();
            }
        }
        Ok(())
    }

    pub(super) fn run(&self, w: &mut Writer<Cursor<Vec<u8>>>, run: &TextRun) -> Result<(), String> {
        if self.bound_id.is_some() {
            write_styleref_run(w, run, (self.spec.size_pt - 1.0).max(8.5))
        } else {
            write_profile_run(w, self.spec, run, self.native)
        }
    }
}

pub(super) fn write_ppr_from_spec(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    style_id: Option<&str>,
    override_indent: Option<bool>,
    override_align: Option<&str>,
) -> Result<(), String> {
    write_profile_ppr(w, spec, style_id, override_indent, override_align, None)
}

fn write_profile_ppr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    style_id: Option<&str>,
    override_indent: Option<bool>,
    override_align: Option<&str>,
    manual: Option<&RoleFormatting<'_>>,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    if let Some(sid) = style_id {
        write_empty(w, "w:pStyle", &[("w:val", sid)])?;
    }
    if spec.keep_with_next.unwrap_or(false) {
        write_empty(w, "w:keepNext", &[])?;
        write_empty(w, "w:keepLines", &[])?;
    } else if manual.is_some() {
        write_empty(w, "w:keepNext", &[("w:val", "0")])?;
    }
    if manual.is_some_and(|m| m.suppress_numbering) {
        start_el(w, "w:numPr", &[])?;
        write_empty(w, "w:numId", &[("w:val", "0")])?;
        end_el(w, "w:numPr")?;
    }

    if spec.border_bottom.unwrap_or(false) {
        start_el(w, "w:pBdr", &[])?;
        write_empty(
            w,
            "w:bottom",
            &[
                ("w:val", "single"),
                ("w:sz", "6"),
                ("w:space", "4"),
                ("w:color", "CBD5E1"),
            ],
        )?;
        end_el(w, "w:pBdr")?;
    }

    if let Some(bg) = &spec.background_color {
        if has_visible_color(bg) {
            let fill = clean_hex(bg, "F8FAFC");
            write_empty(
                w,
                "w:shd",
                &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
            )?;
        }
    }

    write_spacing_from_spec(w, spec)?;

    let effective_indent = match override_indent {
        Some(false) => 0.0,
        Some(true) => {
            if spec.first_line_indent_chars > 0.0 {
                spec.first_line_indent_chars
            } else {
                2.0
            }
        }
        None => spec.first_line_indent_chars,
    };
    if effective_indent > 0.0 {
        let chars_val = (effective_indent * 100.0).round() as i64;
        let twips_val = pt_to_twips(effective_indent * spec.size_pt);
        let chars_s = chars_val.to_string();
        let twips_s = twips_val.to_string();
        write_empty(
            w,
            "w:ind",
            &[("w:firstLineChars", &chars_s), ("w:firstLine", &twips_s)],
        )?;
    } else if override_indent == Some(false)
        || manual.is_some_and(|role| role.suppress_numbering || !role.has_native_heading_style())
    {
        // A direct firstLine of zero cancels the hanging indent supplied by
        // Word's list level. Native headings inherit it until explicitly reset.
        write_empty(
            w,
            "w:ind",
            &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
        )?;
    }

    let jc = map_align(override_align.unwrap_or(&spec.align));
    write_empty(w, "w:jc", &[("w:val", jc)])?;
    if let Some(role) = manual {
        if let Some(level) = role.outline_level {
            write_empty(w, "w:outlineLvl", &[("w:val", &level.to_string())])?;
        }
        // Word uses the paragraph mark's font metrics even when the body is empty.
        write_rpr_from_spec(
            w,
            spec,
            Some(spec.bold),
            Some(spec.italic),
            None,
            None,
            false,
        )?;
    }
    end_el(w, "w:pPr")
}

fn write_run_text_fragments(w: &mut Writer<Cursor<Vec<u8>>>, text: &str) -> Result<(), String> {
    let parts: Vec<&str> = text.split('\n').collect();
    for (idx, part) in parts.iter().enumerate() {
        if idx > 0 {
            write_empty(w, "w:br", &[])?;
        }
        for (tab_index, span) in part.split('\t').enumerate() {
            if tab_index > 0 {
                write_empty(w, "w:tab", &[])?;
            }
            write_text_el(w, "w:t", &[("xml:space", "preserve")], span)?;
        }
    }
    Ok(())
}

pub(super) fn write_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    run: &TextRun,
) -> Result<(), String> {
    write_profile_run(w, spec, run, false)
}

pub(super) fn write_profile_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    run: &TextRun,
    reset_inherited: bool,
) -> Result<(), String> {
    if run.math.is_some() {
        return super::inline_math::write_equation(w, &run.text);
    }
    start_el(w, "w:r", &[])?;
    write_rpr_from_spec(
        w,
        spec,
        run.bold.or(reset_inherited.then_some(spec.bold)),
        run.italic.or(reset_inherited.then_some(spec.italic)),
        run.underline,
        run.color.as_deref(),
        run.code.unwrap_or(false),
    )?;
    write_run_text_fragments(w, &run.text)?;
    end_el(w, "w:r")
}

/// Sparse `<w:pPr>` writer for `StyleRef` mode: only references `w:pStyle` plus explicit AST overrides.
pub(super) fn write_styleref_ppr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style_id: Option<&str>,
    suppress_num_pr: bool,
    sparse_indent: Option<bool>,
    sparse_align: Option<&str>,
    body_size_pt: f64,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    if let Some(sid) = style_id {
        write_empty(w, "w:pStyle", &[("w:val", sid)])?;
    }
    if suppress_num_pr {
        start_el(w, "w:numPr", &[])?;
        write_empty(w, "w:numId", &[("w:val", "0")])?;
        end_el(w, "w:numPr")?;
    }
    if let Some(indent) = sparse_indent {
        if indent {
            let twips_s = pt_to_twips(2.0 * body_size_pt).to_string();
            write_empty(
                w,
                "w:ind",
                &[("w:firstLineChars", "200"), ("w:firstLine", &twips_s)],
            )?;
        } else {
            write_empty(
                w,
                "w:ind",
                &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
            )?;
        }
    }
    if let Some(align) = sparse_align {
        let jc = map_align(align);
        write_empty(w, "w:jc", &[("w:val", jc)])?;
    }
    end_el(w, "w:pPr")
}

/// Sparse `<w:r>` writer for `StyleRef` mode: emits `<w:rPr>` only when inline deltas are present.
pub(super) fn write_styleref_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    run: &TextRun,
    code_size_pt: f64,
) -> Result<(), String> {
    if run.math.is_some() {
        return super::inline_math::write_equation(w, &run.text);
    }
    let is_code = run.code.unwrap_or(false);
    let has_delta = run.bold.is_some()
        || run.italic.is_some()
        || run.underline == Some(true)
        || run.color.as_deref().map(has_visible_color).unwrap_or(false)
        || is_code;

    start_el(w, "w:r", &[])?;
    if has_delta {
        start_el(w, "w:rPr", &[])?;
        if is_code {
            write_empty(
                w,
                "w:rFonts",
                &[
                    ("w:ascii", "Consolas"),
                    ("w:hAnsi", "Consolas"),
                    ("w:cs", "Consolas"),
                ],
            )?;
        }
        match run.bold {
            Some(true) => {
                write_empty(w, "w:b", &[])?;
                write_empty(w, "w:bCs", &[])?;
            }
            Some(false) => {
                write_empty(w, "w:b", &[("w:val", "0")])?;
            }
            None => {}
        }
        match run.italic {
            Some(true) => {
                write_empty(w, "w:i", &[])?;
                write_empty(w, "w:iCs", &[])?;
            }
            Some(false) => {
                write_empty(w, "w:i", &[("w:val", "0")])?;
            }
            None => {}
        }
        if let Some(c) = run.color.as_deref().filter(|c| has_visible_color(c)) {
            let color_hex = clean_hex(c, "1E293B");
            write_empty(w, "w:color", &[("w:val", &color_hex)])?;
        }
        if is_code {
            let half_pt = pt_to_half_pt(code_size_pt.max(8.5)).to_string();
            write_empty(w, "w:sz", &[("w:val", &half_pt)])?;
            write_empty(w, "w:szCs", &[("w:val", &half_pt)])?;
        }
        if run.underline == Some(true) {
            write_empty(w, "w:u", &[("w:val", "single")])?;
        }
        if is_code {
            write_empty(
                w,
                "w:shd",
                &[
                    ("w:val", "clear"),
                    ("w:color", "auto"),
                    ("w:fill", "F1F5F9"),
                ],
            )?;
        }
        end_el(w, "w:rPr")?;
    }
    write_run_text_fragments(w, &run.text)?;
    end_el(w, "w:r")
}

fn write_style_definition(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style_id: &str,
    name: &str,
    is_default: bool,
    based_on: Option<&str>,
    outline_lvl: Option<u8>,
    spec: &TextStyleSpec,
) -> Result<(), String> {
    let mut attrs = vec![("w:type", "paragraph"), ("w:styleId", style_id)];
    if is_default {
        attrs.push(("w:default", "1"));
    }
    start_el(w, "w:style", &attrs)?;
    write_empty(w, "w:name", &[("w:val", name)])?;
    if let Some(base) = based_on {
        write_empty(w, "w:basedOn", &[("w:val", base)])?;
    }
    if outline_lvl.is_some() {
        write_empty(w, "w:next", &[("w:val", "Normal")])?;
    }
    write_empty(w, "w:qFormat", &[])?;

    start_el(w, "w:pPr", &[])?;
    if let Some(lvl) = outline_lvl {
        let lvl_str = lvl.to_string();
        write_empty(w, "w:outlineLvl", &[("w:val", &lvl_str)])?;
    }
    if spec.keep_with_next.unwrap_or(false) {
        write_empty(w, "w:keepNext", &[])?;
        write_empty(w, "w:keepLines", &[])?;
    }
    write_spacing_from_spec(w, spec)?;
    if spec.first_line_indent_chars > 0.0 {
        let chars_val = ((spec.first_line_indent_chars * 100.0).round() as i64).to_string();
        let twips_val = pt_to_twips(spec.first_line_indent_chars * spec.size_pt).to_string();
        write_empty(
            w,
            "w:ind",
            &[
                ("w:firstLineChars", &chars_val),
                ("w:firstLine", &twips_val),
            ],
        )?;
    }
    write_empty(w, "w:jc", &[("w:val", map_align(&spec.align))])?;
    end_el(w, "w:pPr")?;

    write_rpr_from_spec(w, spec, None, None, None, None, false)?;
    end_el(w, "w:style")
}

fn write_toc_style_definition(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style_id: &str,
    name: &str,
    based_on: Option<&str>,
    level: u8,
    body_spec: &TextStyleSpec,
) -> Result<(), String> {
    start_el(
        w,
        "w:style",
        &[("w:type", "paragraph"), ("w:styleId", style_id)],
    )?;
    write_empty(w, "w:name", &[("w:val", name)])?;
    if let Some(base) = based_on {
        write_empty(w, "w:basedOn", &[("w:val", base)])?;
        write_empty(w, "w:next", &[("w:val", base)])?;
    }
    write_empty(w, "w:qFormat", &[])?;

    let left_ind = (i64::from(level.saturating_sub(1)) * 320).to_string();
    start_el(w, "w:pPr", &[])?;
    write_empty(
        w,
        "w:spacing",
        &[
            ("w:before", "40"),
            ("w:after", "60"),
            ("w:line", "280"),
            ("w:lineRule", "auto"),
        ],
    )?;
    write_empty(
        w,
        "w:ind",
        &[
            ("w:left", &left_ind),
            ("w:firstLineChars", "0"),
            ("w:firstLine", "0"),
        ],
    )?;
    write_empty(w, "w:jc", &[("w:val", "left")])?;
    end_el(w, "w:pPr")?;

    let mut toc_spec = body_spec.clone();
    toc_spec.size_pt = toc_spec.size_pt.min(11.5);
    toc_spec.bold = level == 1;
    toc_spec.italic = false;
    let override_bold = if level == 1 {
        Some(true)
    } else if body_spec.bold {
        Some(false)
    } else {
        None
    };
    write_rpr_from_spec(w, &toc_spec, override_bold, None, None, None, false)?;
    end_el(w, "w:style")
}

pub(super) fn build_toc_style_xml_string(
    style_id: &str,
    name: &str,
    based_on: Option<&str>,
    level: u8,
    body_spec: &TextStyleSpec,
) -> Result<String, String> {
    let mut w = new_writer();
    write_toc_style_definition(&mut w, style_id, name, based_on, level, body_spec)?;
    String::from_utf8(finish_writer(w)?).map_err(|e| e.to_string())
}

pub(super) fn build_styles_xml(style: &StyleProfile) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:styles", &[("xmlns:w", W_NS)])?;

    // DocDefaults
    start_el(&mut w, "w:docDefaults", &[])?;
    start_el(&mut w, "w:rPrDefault", &[])?;
    write_rpr_from_spec(
        &mut w,
        &style.typography.body,
        None,
        None,
        None,
        None,
        false,
    )?;
    end_el(&mut w, "w:rPrDefault")?;
    start_el(&mut w, "w:pPrDefault", &[])?;
    start_el(&mut w, "w:pPr", &[])?;
    write_empty(
        &mut w,
        "w:spacing",
        &[("w:after", "0"), ("w:line", "240"), ("w:lineRule", "auto")],
    )?;
    end_el(&mut w, "w:pPr")?;
    end_el(&mut w, "w:pPrDefault")?;
    end_el(&mut w, "w:docDefaults")?;

    write_style_definition(
        &mut w,
        "Normal",
        "Normal",
        true,
        None,
        None,
        &style.typography.body,
    )?;
    write_style_definition(
        &mut w,
        "OneDocTitle",
        "Title",
        false,
        Some("Normal"),
        None,
        &style.typography.title,
    )?;
    write_style_definition(
        &mut w,
        "OneDocSubtitle",
        "Subtitle",
        false,
        Some("Normal"),
        None,
        &style.typography.subtitle,
    )?;
    write_style_definition(
        &mut w,
        "Heading1",
        "heading 1",
        false,
        Some("Normal"),
        Some(0),
        &style.typography.h1,
    )?;
    write_style_definition(
        &mut w,
        "Heading2",
        "heading 2",
        false,
        Some("Normal"),
        Some(1),
        &style.typography.h2,
    )?;
    write_style_definition(
        &mut w,
        "Heading3",
        "heading 3",
        false,
        Some("Normal"),
        Some(2),
        &style.typography.h3,
    )?;
    write_style_definition(
        &mut w,
        "Heading4",
        "heading 4",
        false,
        Some("Normal"),
        Some(3),
        &style.typography.h4,
    )?;
    write_style_definition(
        &mut w,
        "OneDocQuote",
        "Quote",
        false,
        Some("Normal"),
        None,
        &style.typography.quote,
    )?;
    write_style_definition(
        &mut w,
        "OneDocCaption",
        "Caption",
        false,
        Some("Normal"),
        None,
        &style.typography.caption,
    )?;
    for level in 1u8..=4 {
        let style_id = format!("TOC{level}");
        let name = format!("toc {level}");
        write_toc_style_definition(
            &mut w,
            &style_id,
            &name,
            Some("Normal"),
            level,
            &style.typography.body,
        )?;
    }

    end_el(&mut w, "w:styles")?;
    finish_writer(w)
}
