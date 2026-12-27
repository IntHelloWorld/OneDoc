use super::style_builder::{line_spacing_attributes, write_mark_rpr};
use crate::models::{HeadingLayout, ParagraphLayout, TextStyleSpec};
use crate::ooxml::color::{clean_hex, has_visible_color};
use crate::ooxml::spec::{map_align, pt_to_twips};
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use quick_xml::Writer;
use std::io::Cursor;

type XmlWriter = Writer<Cursor<Vec<u8>>>;

/// A heading override replaces both units on its side. An explicit pair
/// in a paragraph stays intact, without synthesizing a role's cached twips.
fn spacing_side(
    override_twips: Option<u16>,
    twips: Option<u16>,
    lines: Option<u16>,
    role_pt: Option<f64>,
) -> (Option<String>, Option<String>) {
    if let Some(value) = override_twips {
        (Some(value.to_string()), None)
    } else if twips.is_some() || lines.is_some() {
        (twips.map(|v| v.to_string()), lines.map(|v| v.to_string()))
    } else {
        (role_pt.map(|v| pt_to_twips(v).to_string()), None)
    }
}

/// A heading may reference the same paragraph settings as body text, with
/// four level-specific measurements taking precedence over those settings.
#[derive(Clone, Copy, Default)]
pub(super) struct Layout<'a> {
    pub(super) paragraph: Option<&'a ParagraphLayout>,
    pub(super) picture_minimum: Option<i64>,
    pub(super) preserve_body_spacing: bool,
    pub(super) heading: Option<&'a HeadingLayout>,
}

fn write_flag(w: &mut XmlWriter, name: &str, value: Option<bool>) -> Result<(), String> {
    match value {
        Some(true) => write_empty(w, name, &[]),
        Some(false) => write_empty(w, name, &[("w:val", "0")]),
        None => Ok(()),
    }
}

impl<'a> Layout<'a> {
    // These flags precede numPr and borders in CT_PPr.
    pub(super) fn write_pagination(
        self,
        w: &mut XmlWriter,
        spec: Option<&TextStyleSpec>,
        manual: bool,
    ) -> Result<(), String> {
        let keep = spec.and_then(|s| s.keep_with_next).filter(|v| *v);
        write_flag(
            w,
            "w:keepNext",
            self.paragraph
                .and_then(|l| l.keep_next)
                .or(keep)
                .or(manual.then_some(false)),
        )?;
        write_flag(
            w,
            "w:keepLines",
            self.paragraph.and_then(|l| l.keep_lines).or(keep),
        )?;
        write_flag(
            w,
            "w:widowControl",
            self.paragraph.and_then(|l| l.widow_control),
        )
    }

    fn write_border(self, w: &mut XmlWriter, spec: Option<&TextStyleSpec>) -> Result<(), String> {
        let (size, space, color);
        let attributes = if let Some(border) = self.paragraph.and_then(|l| l.bottom_border.as_ref())
        {
            border.validate()?;
            size = border.size_eighth_pt.to_string();
            space = border.space_pt.to_string();
            color = border.color[1..].to_ascii_uppercase();
            [
                ("w:val", border.style.as_str()),
                ("w:sz", size.as_str()),
                ("w:space", space.as_str()),
                ("w:color", color.as_str()),
            ]
        } else if spec.and_then(|s| s.border_bottom) == Some(true) {
            [
                ("w:val", "single"),
                ("w:sz", "6"),
                ("w:space", "4"),
                ("w:color", "CBD5E1"),
            ]
        } else {
            return Ok(());
        };
        start_el(w, "w:pBdr", &[])?;
        write_empty(w, "w:bottom", &attributes)?;
        end_el(w, "w:pBdr")
    }

    fn write_shading(self, w: &mut XmlWriter, spec: Option<&TextStyleSpec>) -> Result<(), String> {
        let fill = match self.paragraph.and_then(|l| l.fill.as_deref()) {
            Some("none") => return write_empty(w, "w:shd", &[("w:val", "nil")]),
            Some(color) => color.trim_start_matches('#').to_ascii_uppercase(),
            None => {
                let Some(bg) = spec
                    .and_then(|s| s.background_color.as_deref())
                    .filter(|c| has_visible_color(c))
                else {
                    return Ok(());
                };
                clean_hex(bg, "F8FAFC")
            }
        };
        write_empty(
            w,
            "w:shd",
            &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
        )
    }

    /// Emit each compound property once, in Word order, using only explicit
    /// attributes when a native style already supplies the role's defaults.
    pub(super) fn write_properties(
        self,
        w: &mut XmlWriter,
        spec: Option<&TextStyleSpec>,
        first_line_chars: Option<f64>,
        size_pt: f64,
        align: Option<&str>,
    ) -> Result<(), String> {
        self.write_border(w, spec)?;
        self.write_shading(w, spec)?;
        if let Some(l) = self.paragraph {
            if let Some(stops) = &l.tab_stops_twips {
                // Word merges tabs by position. An explicit left stop replaces
                // the inherited stop at that position and leaves others alone.
                start_el(w, "w:tabs", &[])?;
                for stop in stops {
                    write_empty(
                        w,
                        "w:tab",
                        &[("w:val", "left"), ("w:pos", &stop.to_string())],
                    )?;
                }
                end_el(w, "w:tabs")?;
            }
            for (key, value) in [
                ("w:wordWrap", l.word_wrap),
                ("w:overflowPunct", l.overflow_punct),
                ("w:autoSpaceDE", l.auto_space_de),
                ("w:autoSpaceDN", l.auto_space_dn),
                ("w:adjustRightInd", l.adjust_right_ind),
                ("w:snapToGrid", l.snap_to_grid),
            ] {
                write_flag(w, key, value)?;
            }
        }
        self.write_spacing(w, spec)?;
        self.write_indent(w, first_line_chars, size_pt)?;
        if let Some(value) = self
            .paragraph
            .and_then(|l| l.align)
            .map(|a| a.as_str())
            .or(align)
        {
            write_empty(w, "w:jc", &[("w:val", map_align(value))])?;
        }
        if let Some(value) = self.paragraph.and_then(|l| l.text_alignment) {
            write_empty(w, "w:textAlignment", &[("w:val", value.as_str())])?;
        }
        Ok(())
    }

    pub(super) fn write_spacing(
        self,
        w: &mut XmlWriter,
        spec: Option<&TextStyleSpec>,
    ) -> Result<(), String> {
        // The confirmed Word body already carries resolved spacing. Leave
        // missing values implicit in its retained styles and document grid.
        // Supplying the role defaults here shifts later fixed paragraphs.
        self.write_spacing_values(
            w,
            spec.filter(|_| !self.preserve_body_spacing),
            self.heading.and_then(|l| l.before_twips),
            self.heading.and_then(|l| l.after_twips),
            self.paragraph.and_then(|l| l.line),
        )
    }

    pub(super) fn write_spacing_values(
        self,
        w: &mut XmlWriter,
        spec: Option<&TextStyleSpec>,
        before: Option<u16>,
        after: Option<u16>,
        line: Option<crate::models::ParagraphLine>,
    ) -> Result<(), String> {
        let (before, before_lines) = spacing_side(
            before,
            self.paragraph.and_then(|l| l.before_twips),
            self.paragraph.and_then(|l| l.before_lines),
            spec.map(|s| s.space_before_pt),
        );
        let (after, after_lines) = spacing_side(
            after,
            self.paragraph.and_then(|l| l.after_twips),
            self.paragraph.and_then(|l| l.after_lines),
            spec.map(|s| s.space_after_pt),
        );
        let mut attrs = Vec::new();
        if let Some(value) = before.as_deref() {
            attrs.push(("w:before", value));
        }
        if let Some(value) = after.as_deref() {
            attrs.push(("w:after", value));
        }
        if let Some(value) = before_lines.as_deref() {
            attrs.push(("w:beforeLines", value));
        }
        if let Some(value) = after_lines.as_deref() {
            attrs.push(("w:afterLines", value));
        }
        let line = line
            .map(|line| (i64::from(line.value), line.rule.as_str()))
            // A captured exact body line is a minimum for inline drawings.
            // Keep explicit host spacing even in a sparse Word style reference.
            .or_else(|| self.picture_minimum.map(|height| (height, "atLeast")))
            .or_else(|| spec.map(line_spacing_attributes));
        let height;
        if let Some((value, rule)) = line {
            height = value.to_string();
            attrs.push(("w:line", &height));
            attrs.push(("w:lineRule", rule));
        }
        if !attrs.is_empty() {
            write_empty(w, "w:spacing", &attrs)?;
        }
        Ok(())
    }

    pub(super) fn write_indent(
        self,
        w: &mut XmlWriter,
        first_line_chars: Option<f64>,
        size_pt: f64,
    ) -> Result<(), String> {
        let mut attrs = Vec::new();
        let left = self.heading.and_then(|l| l.left_twips);
        let hanging = self.heading.and_then(|l| l.hanging_twips);
        if let Some(value) = left.or_else(|| self.paragraph.and_then(|l| l.left_twips)) {
            attrs.push(("w:left", value.to_string()));
        }
        if let Some(l) = self.paragraph {
            // Word prioritizes character units over twips for the same side.
            if let Some(value) = l.left_chars.filter(|_| left.is_none()) {
                attrs.push(("w:leftChars", value.to_string()));
            }
            if let Some(value) = l.right_twips {
                attrs.push(("w:right", value.to_string()));
            }
            if let Some(value) = l.right_chars {
                attrs.push(("w:rightChars", value.to_string()));
            }
        }
        // Replace the entire first-line/hanging group, even for zero. A side
        // indent alone preserves a native list level or an authored reset.
        let sides = attrs.len();
        if let Some(value) = hanging {
            attrs.push(("w:hanging", value.to_string()));
        } else if let Some(l) = self.paragraph {
            for (name, value) in [
                ("w:firstLineChars", l.first_line_chars),
                ("w:firstLine", l.first_line_twips),
                ("w:hangingChars", l.hanging_chars),
                ("w:hanging", l.hanging_twips),
            ] {
                if let Some(value) = value {
                    attrs.push((name, value.to_string()));
                }
            }
        }
        if attrs.len() == sides {
            if let Some(first) = first_line_chars {
                attrs.push((
                    "w:firstLineChars",
                    ((first * 100.0).round() as i64).to_string(),
                ));
                attrs.push(("w:firstLine", pt_to_twips(first * size_pt).to_string()));
            }
        }
        if !attrs.is_empty() {
            let refs: Vec<_> = attrs.iter().map(|(k, v)| (*k, v.as_str())).collect();
            write_empty(w, "w:ind", &refs)?;
        }
        Ok(())
    }

    pub(super) fn write_mark(
        self,
        w: &mut XmlWriter,
        spec: Option<&TextStyleSpec>,
    ) -> Result<(), String> {
        write_mark_rpr(
            w,
            spec,
            self.paragraph.and_then(|l| l.end_mark_bold),
            self.paragraph.and_then(|l| l.end_mark_italic),
            self.paragraph.and_then(|l| l.mark.as_ref()),
            None,
        )
    }
}
