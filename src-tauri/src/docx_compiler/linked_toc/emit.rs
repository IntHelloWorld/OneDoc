use super::{LinkedToc, Row};
use crate::docx_compiler::body_emitter::{push_raw_element, BodyElement, StyleRefContext};
use crate::docx_compiler::ooxml_patch::split_direct_children;
use crate::models::FieldCacheHints;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty, write_text_el};
use crate::template_pkg::PREFIX_TOC_ANCHOR;
use quick_xml::Writer;
use std::io::Cursor;

type Xml = Writer<Cursor<Vec<u8>>>;

fn start_run(w: &mut Xml, web_hidden: bool) -> Result<(), String> {
    start_el(w, "w:r", &[])?;
    if web_hidden {
        start_el(w, "w:rPr", &[])?;
        write_empty(w, "w:noProof", &[])?;
        write_empty(w, "w:webHidden", &[])?;
        end_el(w, "w:rPr")?;
    }
    Ok(())
}

fn field_char(w: &mut Xml, kind: &str, dirty: bool, web_hidden: bool) -> Result<(), String> {
    start_run(w, web_hidden)?;
    let mut attrs = vec![("w:fldCharType", kind)];
    if dirty {
        attrs.push(("w:dirty", "true"));
    }
    write_empty(w, "w:fldChar", &attrs)?;
    end_el(w, "w:r")
}

fn open_field(w: &mut Xml, instruction: &str, dirty: bool, web_hidden: bool) -> Result<(), String> {
    field_char(w, "begin", dirty, web_hidden)?;
    start_run(w, web_hidden)?;
    write_text_el(w, "w:instrText", &[("xml:space", "preserve")], instruction)?;
    end_el(w, "w:r")?;
    field_char(w, "separate", false, web_hidden)
}

fn tab(w: &mut Xml, web_hidden: bool) -> Result<(), String> {
    start_run(w, web_hidden)?;
    write_empty(w, "w:tab", &[])?;
    end_el(w, "w:r")
}

fn text(w: &mut Xml, value: &str) -> Result<(), String> {
    write_text_el(w, "w:t", &[("xml:space", "preserve")], value)
}

impl LinkedToc {
    pub(in super::super) fn page_reference(
        w: &mut Xml,
        anchor: &str,
        dirty: bool,
    ) -> Result<(), String> {
        open_field(w, &format!(" PAGEREF {anchor} \\h "), dirty, false)
    }

    pub(in super::super) fn end_reference(w: &mut Xml) -> Result<(), String> {
        field_char(w, "end", false, false)?;
        end_el(w, "w:hyperlink")
    }

    fn label(&self, w: &mut Xml, value: &str, row: &Row) -> Result<(), String> {
        start_el(w, "w:r", &[])?;
        start_el(w, "w:rPr", &[])?;
        let link = match &self.prefix_styles {
            Some(plan) => &plan.hyperlink,
            None => &self.layout.hyperlink_style,
        };
        if let Some(id) = link {
            write_empty(w, "w:rStyle", &[("w:val", id)])?;
        }
        let look = &row.look;
        let faces = if self.prefix_styles.is_some() {
            [
                &look.face,
                &look.high_ansi,
                &look.east_asia,
                &look.complex_script,
            ]
        } else {
            [&look.face, &look.face, &None, &None]
        };
        let fonts: Vec<_> = ["w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"]
            .into_iter()
            .zip(faces)
            .filter_map(|(key, face)| face.as_deref().map(|s| (key, s)))
            .collect();
        if !fonts.is_empty() {
            write_empty(w, "w:rFonts", &fonts)?;
        }
        write_empty(w, "w:noProof", &[])?;
        if let Some(fill) = &row.look.fill {
            write_empty(
                w,
                "w:shd",
                &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", fill)],
            )?;
        }
        end_el(w, "w:rPr")?;
        text(w, value)?;
        end_el(w, "w:r")
    }

    fn paragraph_style(&self, w: &mut Xml, row: &Row, ctx: &StyleRefContext) -> Result<(), String> {
        let numbered = !row.prefix.is_empty();
        let mut variants = self.layout.levels.iter().filter(|l| l.level == row.level);
        let variant = variants
            .clone()
            .find(|l| l.numbered == numbered)
            .or_else(|| variants.next());
        let style_id = variant
            .map(|v| v.style_id.as_str())
            .unwrap_or_else(|| ctx.toc_style_id(row.level));
        start_el(w, "w:pPr", &[])?;
        write_empty(w, "w:pStyle", &[("w:val", style_id)])?;
        let captured = variant.map_or(&[][..], |v| &v.tabs[..]);
        let tabs = match &self.prefix_styles {
            Some(plan) => plan.direct_tabs(style_id, captured, numbered),
            None => captured.iter().collect(),
        };
        if !tabs.is_empty() {
            start_el(w, "w:tabs", &[])?;
            for t in tabs {
                let pos = t.position.to_string();
                let mut attrs = vec![("w:val", t.alignment.as_str()), ("w:pos", pos.as_str())];
                if let Some(leader) = &t.leader {
                    attrs.push(("w:leader", leader.as_str()));
                }
                write_empty(w, "w:tab", &attrs)?;
            }
            end_el(w, "w:tabs")?;
        }
        let inherit_spacing = self
            .prefix_styles
            .as_ref()
            .is_some_and(|p| p.inherit_spacing);
        if let Some(spacing) = variant
            .and_then(|v| v.spacing.as_ref())
            .filter(|_| !inherit_spacing)
        {
            let before = spacing.before.map(|v| v.to_string());
            let after = spacing.after.map(|v| v.to_string());
            let line = spacing.line.to_string();
            let mut attrs = vec![("w:line", line.as_str()), ("w:lineRule", "auto")];
            if let Some(v) = before.as_deref() {
                attrs.push(("w:before", v));
            }
            if let Some(v) = after.as_deref() {
                attrs.push(("w:after", v));
            }
            write_empty(w, "w:spacing", &attrs)?;
        }
        end_el(w, "w:pPr")
    }

    pub(in super::super) fn emit(
        &self,
        elements: &mut Vec<BodyElement>,
        title: Option<&str>,
        max_level: Option<u8>,
        hints: Option<&FieldCacheHints>,
        ctx: &StyleRefContext,
    ) -> Result<(), String> {
        let max = max_level.unwrap_or(3).clamp(1, 4);
        let title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("目录");
        push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            if let Some(id) = self
                .layout
                .title_style
                .as_deref()
                .or(ctx.role_map.body.as_deref())
            {
                write_empty(w, "w:pStyle", &[("w:val", id)])?;
            }
            end_el(w, "w:pPr")?;
            start_el(w, "w:r", &[])?;
            text(w, title)?;
            end_el(w, "w:r")?;
            end_el(w, "w:p")
        })?;
        self.emit_rows(elements, max, hints, ctx)
    }

    /// A whole prefix field occupies one top-level child before and after
    /// expansion. Keep the independent title and the following section intact.
    pub(in super::super) fn fill_prefix(
        &self,
        prefix: &mut String,
        hints: Option<&FieldCacheHints>,
        ctx: &StyleRefContext,
    ) -> Result<(), String> {
        let Some(max) = self.layout.prefix_max_level else {
            return Ok(());
        };
        const BAD_ANCHOR: &str = "固定目录需要唯一、完整的顶层目录占位符";
        let (offset, _) = prefix
            .match_indices(PREFIX_TOC_ANCHOR)
            .next()
            .ok_or(BAD_ANCHOR)?;
        if prefix[offset + PREFIX_TOC_ANCHOR.len()..].contains(PREFIX_TOC_ANCHOR)
            || !split_direct_children(&format!("<w:body>{prefix}</w:body>"))?
                .children
                .iter()
                .any(|(_, xml)| xml == PREFIX_TOC_ANCHOR)
        {
            return Err(BAD_ANCHOR.into());
        }
        let mut elements = Vec::new();
        self.emit_rows(&mut elements, max, hints, ctx)?;
        let mut xml = String::from(
            r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>"#,
        );
        for element in elements {
            let BodyElement::RawXml(bytes) = element else {
                return Err("目录包含意外的非段落元素".into());
            };
            xml.push_str(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?);
        }
        xml.push_str("</w:sdtContent></w:sdt>");
        prefix.replace_range(offset..offset + PREFIX_TOC_ANCHOR.len(), &xml);
        Ok(())
    }

    fn emit_rows(
        &self,
        elements: &mut Vec<BodyElement>,
        max: u8,
        hints: Option<&FieldCacheHints>,
        ctx: &StyleRefContext,
    ) -> Result<(), String> {
        // The outer field starts inside the first row. Its own leading
        // paragraph would shift every baseline and the following page break.
        let instruction = format!(r#" TOC \o "1-{max}" \h \z \u "#);
        let dirty = !hints.is_some_and(|h| h.converged);
        // Word's \z switch hides the page leader and the nested PAGEREF
        // in web layout. The heading and any number separator stay visible.
        let hide_page_in_web = self.prefix_styles.is_some();
        let mut first = true;
        for row in self.rows.iter().filter(|r| r.level <= max) {
            let page = hints
                .and_then(|h| h.heading_pages.get(&row.key).copied())
                .unwrap_or(row.estimate);
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                self.paragraph_style(w, row, ctx)?;
                if first {
                    open_field(w, &instruction, dirty, false)?;
                }
                start_el(
                    w,
                    "w:hyperlink",
                    &[("w:anchor", &row.bookmark), ("w:history", "1")],
                )?;
                if !row.prefix.is_empty() {
                    self.label(w, &row.prefix, row)?;
                    tab(w, false)?;
                }
                self.label(w, &row.title, row)?;
                tab(w, hide_page_in_web)?;
                open_field(
                    w,
                    &format!(" PAGEREF {} \\h ", row.bookmark),
                    dirty,
                    hide_page_in_web,
                )?;
                start_run(w, hide_page_in_web)?;
                // Section assembly determines the target's own number format.
                // Keep the initial cache numeric for format_page_labels.
                text(w, &page.to_string())?;
                end_el(w, "w:r")?;
                field_char(w, "end", false, hide_page_in_web)?;
                end_el(w, "w:hyperlink")?;
                end_el(w, "w:p")
            })?;
            first = false;
        }
        push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            if first {
                open_field(w, &instruction, true, false)?;
            }
            field_char(w, "end", false, false)?;
            end_el(w, "w:p")
        })
    }
}
