use super::{LinkedToc, Row};
use crate::docx_compiler::body_emitter::{push_raw_element, BodyElement, StyleRefContext};
use crate::docx_compiler::ooxml_patch::split_direct_children;
use crate::models::FieldCacheHints;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty, write_text_el};
use crate::template_pkg::PREFIX_TOC_ANCHOR;
use quick_xml::Writer;
use std::io::Cursor;

type Xml = Writer<Cursor<Vec<u8>>>;

fn field_char(w: &mut Xml, kind: &str, dirty: bool) -> Result<(), String> {
    start_el(w, "w:r", &[])?;
    let mut attrs = vec![("w:fldCharType", kind)];
    if dirty {
        attrs.push(("w:dirty", "true"));
    }
    write_empty(w, "w:fldChar", &attrs)?;
    end_el(w, "w:r")
}

fn open_field(w: &mut Xml, instruction: &str, dirty: bool) -> Result<(), String> {
    field_char(w, "begin", dirty)?;
    start_el(w, "w:r", &[])?;
    write_text_el(w, "w:instrText", &[("xml:space", "preserve")], instruction)?;
    end_el(w, "w:r")?;
    field_char(w, "separate", false)
}

fn tab(w: &mut Xml) -> Result<(), String> {
    start_el(w, "w:r", &[])?;
    write_empty(w, "w:tab", &[])?;
    end_el(w, "w:r")
}

fn text(w: &mut Xml, value: &str) -> Result<(), String> {
    write_text_el(w, "w:t", &[("xml:space", "preserve")], value)
}

impl LinkedToc {
    fn label(&self, w: &mut Xml, value: &str, row: &Row) -> Result<(), String> {
        start_el(w, "w:r", &[])?;
        start_el(w, "w:rPr", &[])?;
        if let Some(id) = &self.layout.hyperlink_style {
            write_empty(w, "w:rStyle", &[("w:val", id)])?;
        }
        if let Some(face) = &row.look.face {
            write_empty(w, "w:rFonts", &[("w:ascii", face), ("w:hAnsi", face)])?;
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
        if let Some(level) = variant.filter(|v| !v.tabs.is_empty()) {
            start_el(w, "w:tabs", &[])?;
            for t in &level.tabs {
                let pos = t.position.to_string();
                let mut attrs = vec![("w:val", t.alignment.as_str()), ("w:pos", pos.as_str())];
                if let Some(leader) = &t.leader {
                    attrs.push(("w:leader", leader.as_str()));
                }
                write_empty(w, "w:tab", &attrs)?;
            }
            end_el(w, "w:tabs")?;
        }
        if let Some(spacing) = variant.and_then(|v| v.spacing.as_ref()) {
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
        let mut first = true;
        for row in self.rows.iter().filter(|r| r.level <= max) {
            let page = hints
                .and_then(|h| h.heading_pages.get(&row.key).copied())
                .unwrap_or(row.estimate);
            push_raw_element(elements, |w| {
                start_el(w, "w:p", &[])?;
                self.paragraph_style(w, row, ctx)?;
                if first {
                    open_field(w, &instruction, dirty)?;
                }
                start_el(
                    w,
                    "w:hyperlink",
                    &[("w:anchor", &row.bookmark), ("w:history", "1")],
                )?;
                if !row.prefix.is_empty() {
                    self.label(w, &row.prefix, row)?;
                    tab(w)?;
                }
                self.label(w, &row.title, row)?;
                tab(w)?;
                open_field(w, &format!(" PAGEREF {} \\h ", row.bookmark), dirty)?;
                start_el(w, "w:r", &[])?;
                // Section assembly determines the target's own number format.
                // Keep the initial cache numeric for format_page_labels.
                text(w, &page.to_string())?;
                end_el(w, "w:r")?;
                field_char(w, "end", false)?;
                end_el(w, "w:hyperlink")?;
                end_el(w, "w:p")
            })?;
            first = false;
        }
        push_raw_element(elements, |w| {
            start_el(w, "w:p", &[])?;
            if first {
                open_field(w, &instruction, true)?;
            }
            field_char(w, "end", false)?;
            end_el(w, "w:p")
        })
    }
}
