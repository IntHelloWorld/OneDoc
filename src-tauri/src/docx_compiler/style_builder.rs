use super::body_emitter::{EmissionMode, NativeHeadingStyle};
use super::paragraph_layout::Layout;
use super::run_properties::{
    write_code_and_superscript, write_emphasis, write_fonts, write_metrics, write_snap,
};
use super::template_bake::{get_role_style_id, get_typography_spec, ROLE_DEFS};
use crate::models::{HeadingLayout, RunTypography, StyleProfile, TextRun, TextStyleSpec};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::{map_align, pt_to_twips, W_NS};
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
    run: Option<&TextRun>,
) -> Result<(), String> {
    write_profile_rpr(
        w,
        spec,
        override_bold,
        override_italic,
        run,
        run.and_then(|r| r.typography.as_deref()),
        MarkOverrides::default(),
    )
}

#[derive(Default)]
struct MarkOverrides<'a> {
    explicit_bold: bool,
    explicit_italic: bool,
    color: Option<&'a str>,
}

/// A mark's script settings are local to that mark. With a native binding,
/// keep every unedited property inherited from the paragraph style.
pub(super) fn write_mark_rpr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: Option<&TextStyleSpec>,
    weight: Option<bool>,
    italic: Option<bool>,
    properties: Option<&RunTypography>,
    color: Option<&str>,
) -> Result<(), String> {
    if let Some(role) = spec {
        return write_profile_rpr(
            w,
            role,
            Some(weight.unwrap_or(role.bold)),
            Some(italic.unwrap_or(role.italic)),
            None,
            properties,
            MarkOverrides {
                explicit_bold: weight.is_some(),
                explicit_italic: italic.is_some(),
                color,
            },
        );
    }
    if weight.is_some() || italic.is_some() || properties.is_some() || color.is_some() {
        start_el(w, "w:rPr", &[])?;
        write_fonts(w, properties, None, None)?;
        write_emphasis(
            w,
            ("w:b", "w:bCs"),
            weight,
            true,
            properties.and_then(|p| p.bold_cs),
        )?;
        write_emphasis(
            w,
            ("w:i", "w:iCs"),
            italic,
            true,
            properties.and_then(|p| p.italic_cs),
        )?;
        write_snap(w, properties)?;
        if let Some(color) = color {
            write_empty(w, "w:color", &[("w:val", color.trim_start_matches('#'))])?;
        }
        write_metrics(w, properties, None)?;
        end_el(w, "w:rPr")?;
    }
    Ok(())
}

fn write_profile_rpr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    override_bold: Option<bool>,
    override_italic: Option<bool>,
    run: Option<&TextRun>,
    properties: Option<&RunTypography>,
    mark: MarkOverrides<'_>,
) -> Result<(), String> {
    let is_code = run.and_then(|r| r.code) == Some(true);
    let override_color = run.and_then(|r| r.color.as_deref()).or(mark.color);
    start_el(w, "w:rPr", &[])?;
    let font_en = if is_code { "Consolas" } else { &spec.font_en };
    write_fonts(w, properties, Some(font_en), Some(&spec.font_zh))?;

    write_emphasis(
        w,
        ("w:b", "w:bCs"),
        override_bold.or(spec.bold.then_some(true)),
        mark.explicit_bold || run.is_some_and(|r| r.bold.is_some()),
        properties.and_then(|p| p.bold_cs),
    )?;
    write_emphasis(
        w,
        ("w:i", "w:iCs"),
        override_italic.or(spec.italic.then_some(true)),
        mark.explicit_italic || run.is_some_and(|r| r.italic.is_some()),
        properties.and_then(|p| p.italic_cs),
    )?;

    // Preserve the established profile ordering for runs without a reset.
    // When both occur, Word's highlight precedes the underline.
    let underline = run.and_then(|r| r.underline) == Some(true);
    let highlight = properties.is_some_and(|p| p.highlight.is_some());
    if underline && !highlight {
        write_empty(w, "w:u", &[("w:val", "single")])?;
    }
    write_snap(w, properties)?;
    let color_hex = override_color
        .map(|c| clean_hex(c, "1E293B"))
        .unwrap_or_else(|| clean_hex(&spec.color, "1E293B"));
    write_empty(w, "w:color", &[("w:val", &color_hex)])?;

    let sz_pt = if is_code {
        (spec.size_pt - 1.0).max(8.5)
    } else {
        spec.size_pt
    };
    write_metrics(w, properties, Some(sz_pt))?;
    if underline && highlight {
        write_empty(w, "w:u", &[("w:val", "single")])?;
    }
    write_code_and_superscript(w, run)?;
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

/// Use sparse references only for explicitly bound native styles. The standard
/// paragraph ID alone does not carry the user's profile in an imported shell.
pub(super) struct RoleFormatting<'a> {
    spec: &'a TextStyleSpec,
    bound_id: Option<&'a str>,
    native_heading: Option<&'a NativeHeadingStyle>,
    layout: Layout<'a>,
    standard_id: &'static str,
    profile: &'a StyleProfile,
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
            layout: Layout {
                preserve_body_spacing: role == "body" && ctx.is_some_and(|c| c.native_slot),
                ..Layout::default()
            },
            native_heading: def
                .outline_lvl
                .and_then(|_| ctx?.native_heading_styles.get(role)),
            standard_id,
            profile: style,
            native: ctx.is_some(),
            outline_level: def.outline_lvl,
            suppress_numbering: def.outline_lvl.is_some()
                && ctx.is_some_and(|c| c.suppress_heading_roles),
        }
    }

    // An explicit exception applies only to this paragraph. Retain its
    // native style ID and text so Word can resume the list on the next one.
    pub(super) fn with_heading_options(
        mut self,
        numbered: Option<bool>,
        layout: Option<&'a HeadingLayout>,
    ) -> Result<Self, String> {
        self.layout.heading = layout;
        if self.native_heading.is_some() && numbered == Some(false) {
            self.suppress_numbering = true;
        }
        self.with_paragraph_layout(layout.and_then(|l| l.paragraph_layout_ref.as_deref()))
    }

    pub(super) fn for_inline_picture(mut self) -> Self {
        let (height, rule) = line_spacing_attributes(self.spec);
        self.layout.picture_minimum = (rule == "exact").then_some(height);
        self
    }

    pub(super) fn with_paragraph_layout(mut self, id: Option<&str>) -> Result<Self, String> {
        self.layout.paragraph = id.map(|id| self.profile.paragraph_layout(id)).transpose()?;
        Ok(self)
    }

    pub(super) fn has_native_heading_style(&self) -> bool {
        self.native_heading.is_some()
    }

    /// A standalone page break shares the mark's font metrics.
    pub(super) fn break_run_properties(
        &self,
        w: &mut Writer<Cursor<Vec<u8>>>,
    ) -> Result<(), String> {
        // A manual break uses the mark's font and size, but the two
        // highlights are independent. Never copy a reset across this boundary.
        let layout = self.layout.paragraph;
        let mut properties = layout.and_then(|l| l.mark.clone()).unwrap_or_default();
        properties.highlight = layout.and_then(|l| l.break_highlight);
        // Preserve legacy paired weight on a break, but keep independent
        // paragraph-mark switches out of the break's run.
        let weight = layout
            .and_then(|l| l.end_mark_bold)
            .filter(|_| properties.bold_cs.is_none());
        properties.bold_cs = None;
        properties.italic_cs = None;
        write_mark_rpr(
            w,
            (self.native && self.bound_id.is_none()).then_some(self.spec),
            weight,
            None,
            (!properties.is_empty()).then_some(&properties),
            None,
        )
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
            return write_bound_ppr(
                w,
                Some(sid),
                self.suppress_numbering,
                indent,
                align,
                self.profile.typography.body.size_pt,
                self.layout,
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
            self.layout,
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
    write_profile_ppr(
        w,
        spec,
        style_id,
        override_indent,
        override_align,
        None,
        Layout::default(),
    )
}

fn write_profile_ppr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    style_id: Option<&str>,
    override_indent: Option<bool>,
    override_align: Option<&str>,
    manual: Option<&RoleFormatting<'_>>,
    layout: Layout<'_>,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    if let Some(sid) = style_id {
        write_empty(w, "w:pStyle", &[("w:val", sid)])?;
    }
    layout.write_pagination(w, Some(spec), manual.is_some())?;
    if manual.is_some_and(|m| m.suppress_numbering) {
        start_el(w, "w:numPr", &[])?;
        write_empty(w, "w:numId", &[("w:val", "0")])?;
        end_el(w, "w:numPr")?;
    }

    // Preserve the list level unless a deliberate reset or an unnumbered
    // paragraph requires a direct first-line value.
    let clear_indent =
        manual.is_some_and(|role| role.suppress_numbering || !role.has_native_heading_style());
    let chars = spec.first_line_indent_chars;
    let first_line = match override_indent {
        Some(false) => Some(0.0),
        Some(true) => Some(if chars > 0.0 { chars } else { 2.0 }),
        None => (chars > 0.0 || clear_indent).then_some(chars),
    };
    layout.write_properties(
        w,
        Some(spec),
        first_line,
        spec.size_pt,
        Some(override_align.unwrap_or(&spec.align)),
    )?;
    if let Some(level) = manual.and_then(|role| role.outline_level) {
        write_empty(w, "w:outlineLvl", &[("w:val", &level.to_string())])?;
    }
    layout.write_mark(w, manual.map(|role| role.spec))?;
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
    run.validate_typography()?;
    if run.math.is_some() {
        return super::inline_math::write_equation(w, &run.text);
    }
    start_el(w, "w:r", &[])?;
    write_rpr_from_spec(
        w,
        spec,
        run.bold.or(reset_inherited.then_some(spec.bold)),
        run.italic.or(reset_inherited.then_some(spec.italic)),
        Some(run),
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
    write_bound_ppr(
        w,
        style_id,
        suppress_num_pr,
        sparse_indent,
        sparse_align,
        body_size_pt,
        Layout::default(),
    )
}

fn write_bound_ppr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style_id: Option<&str>,
    suppress_num_pr: bool,
    sparse_indent: Option<bool>,
    sparse_align: Option<&str>,
    body_size_pt: f64,
    layout: Layout<'_>,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    if let Some(sid) = style_id {
        write_empty(w, "w:pStyle", &[("w:val", sid)])?;
    }
    layout.write_pagination(w, None, false)?;
    if suppress_num_pr {
        start_el(w, "w:numPr", &[])?;
        write_empty(w, "w:numId", &[("w:val", "0")])?;
        end_el(w, "w:numPr")?;
    }
    layout.write_properties(
        w,
        None,
        sparse_indent.map(|on| if on { 2.0 } else { 0.0 }),
        body_size_pt,
        sparse_align,
    )?;
    layout.write_mark(w, None)?;
    end_el(w, "w:pPr")
}

/// Sparse `<w:r>` writer for `StyleRef` mode: emits `<w:rPr>` only when inline deltas are present.
pub(super) fn write_styleref_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    run: &TextRun,
    code_size_pt: f64,
) -> Result<(), String> {
    run.validate_typography()?;
    if run.math.is_some() {
        return super::inline_math::write_equation(w, &run.text);
    }
    let is_code = run.code.unwrap_or(false);
    let has_delta = run.bold.is_some()
        || run.italic.is_some()
        || run.underline == Some(true)
        || run.superscript == Some(true)
        || run.typography.is_some()
        || run.color.as_deref().map(has_visible_color).unwrap_or(false)
        || is_code;

    start_el(w, "w:r", &[])?;
    if has_delta {
        start_el(w, "w:rPr", &[])?;
        let properties = run.typography.as_deref();
        write_fonts(w, properties, is_code.then_some("Consolas"), None)?;
        write_emphasis(
            w,
            ("w:b", "w:bCs"),
            run.bold,
            true,
            properties.and_then(|p| p.bold_cs),
        )?;
        write_emphasis(
            w,
            ("w:i", "w:iCs"),
            run.italic,
            true,
            properties.and_then(|p| p.italic_cs),
        )?;
        write_snap(w, properties)?;
        if let Some(c) = run.color.as_deref().filter(|c| has_visible_color(c)) {
            let color_hex = clean_hex(c, "1E293B");
            write_empty(w, "w:color", &[("w:val", &color_hex)])?;
        }
        write_metrics(w, properties, is_code.then_some(code_size_pt.max(8.5)))?;
        if run.underline == Some(true) {
            write_empty(w, "w:u", &[("w:val", "single")])?;
        }
        write_code_and_superscript(w, Some(run))?;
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
    Layout::default().write_spacing(w, Some(spec))?;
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

    write_rpr_from_spec(w, spec, None, None, None)?;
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
    write_rpr_from_spec(w, &toc_spec, override_bold, None, None)?;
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
    write_rpr_from_spec(&mut w, &style.typography.body, None, None, None)?;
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
