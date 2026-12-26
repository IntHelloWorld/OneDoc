use super::span::span_attributes;
use crate::common::image::{classify_safe_img_src, ImageSrcKind};
use crate::common::xml::{
    escape_cdata_content, escape_xml_attr, escape_xml_text, escape_xml_text_with_br,
    format_clean_f64,
};
use crate::models::{split_cell_paragraphs, DocBlock, ExpandedTableRow, TableSlot, TextRun};
use std::collections::BTreeMap;

fn serialize_runs_xml(runs: &[TextRun]) -> Result<String, String> {
    let mut out = String::new();
    for run in runs {
        run.validate_typography()?;
        if run.math.is_some() {
            out.push_str("<math>");
            out.push_str(&escape_xml_text(&run.text));
            out.push_str("</math>");
            continue;
        }
        if run.text.is_empty() && !run.has_text_style() {
            continue;
        }
        let mut s = match &run.field_ref {
            Some(id) => format!(r#"<od-ref id="{id}"/>"#),
            None => escape_xml_text_with_br(&run.text),
        };
        let attrs = span_attributes(run);
        if !attrs.is_empty() {
            s = format!("<span{attrs}>{s}</span>");
        }
        if run.code == Some(true) {
            s = format!("<code>{}</code>", s);
        }
        if run.superscript == Some(true) {
            s = format!("<sup>{s}</sup>");
        }
        if run.underline == Some(true) {
            s = format!("<u>{}</u>", s);
        }
        if run.italic == Some(true) {
            s = format!("<i>{}</i>", s);
        }
        if run.bold == Some(true) {
            s = format!("<b>{}</b>", s);
        }
        out.push_str(&s);
    }
    Ok(out)
}

fn write_grid_row(
    out: &mut String,
    extra_indent: &str,
    row: &ExpandedTableRow,
    tag: &str,
    text: &[String],
    rich: Option<&[Vec<TextRun>]>,
) -> Result<(), String> {
    out.push_str(extra_indent);
    out.push_str("      <tr");
    if row.before > 0 {
        out.push_str(&format!(" data-grid-before=\"{}\"", row.before));
    }
    if row.after > 0 {
        out.push_str(&format!(" data-grid-after=\"{}\"", row.after));
    }
    out.push('>');
    for (col, slot) in row.slots.iter().enumerate() {
        let TableSlot::Origin {
            col_span,
            row_span,
            paragraphs,
        } = *slot
        else {
            continue;
        };
        out.push_str(&format!("<{tag}"));
        if col_span > 1 {
            out.push_str(&format!(" colspan=\"{col_span}\""));
        }
        if row_span > 1 {
            out.push_str(&format!(" rowspan=\"{row_span}\""));
        }
        out.push('>');
        match (paragraphs, rich) {
            (true, Some(cells)) => {
                for runs in split_cell_paragraphs(&cells[col]) {
                    out.push_str(&format!("<p>{}</p>", serialize_runs_xml(&runs)?));
                }
            }
            (true, None) => {
                for value in text[col].split('\n') {
                    out.push_str(&format!("<p>{}</p>", escape_xml_text(value)));
                }
            }
            (false, Some(cells)) => out.push_str(&serialize_runs_xml(&cells[col])?),
            (false, None) => out.push_str(&escape_xml_text_with_br(&text[col])),
        }
        out.push_str(&format!("</{tag}>"));
    }
    out.push_str("</tr>\n");
    Ok(())
}

fn write_layout_ref(out: &mut String, layout_ref: Option<&str>) -> Result<(), String> {
    if let Some(id) = layout_ref {
        crate::models::validate_layout_id(id)?;
        out.push_str(&format!(" layoutRef=\"{}\"", escape_xml_attr(id)));
    }
    Ok(())
}

pub fn blocks_to_od_xml(blocks: &[DocBlock]) -> String {
    document_to_od_xml(blocks, None)
}

pub fn document_to_od_xml(
    blocks: &[DocBlock],
    fields: Option<&BTreeMap<String, String>>,
) -> String {
    try_document_to_od_xml(blocks, fields).expect("invalid internal document")
}

pub(crate) fn try_document_to_od_xml(
    blocks: &[DocBlock],
    fields: Option<&BTreeMap<String, String>>,
) -> Result<String, String> {
    write_document(blocks, fields, None)
}

// Shared block grammar. The protected codec supplies a checked policy and
// requests explicit identities. Ordinary documents keep the original bytes.
pub(super) fn write_document(
    blocks: &[DocBlock],
    fields: Option<&BTreeMap<String, String>>,
    policy: Option<&crate::models::MultiBodyPolicy>,
) -> Result<String, String> {
    let mut normalized_fields: BTreeMap<&str, &str> = BTreeMap::new();
    if let Some(raw) = fields {
        for (k, v) in raw {
            let trimmed = k.trim();
            if !trimmed.is_empty() {
                normalized_fields.insert(trimmed, v.as_str());
            }
        }
    }

    crate::models::validate_paragraph_artwork(blocks)?;
    let mut out = String::with_capacity(blocks.len() * 128 + normalized_fields.len() * 64 + 64);
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    let indent = if policy.is_some() { "  " } else { "" };
    if policy.is_some() {
        out.push_str("<od-multibody version=\"1\">\n");
    } else {
        out.push_str("<od-doc version=\"1\">\n");
    }

    if !normalized_fields.is_empty() {
        out.push_str("  <od-fields>\n");
        for (k, v) in normalized_fields {
            out.push_str(&format!(
                "    <od-field key=\"{}\">{}</od-field>\n",
                escape_xml_attr(k),
                escape_xml_text(v),
            ));
        }
        out.push_str("  </od-fields>\n");
    }

    let mut current_owner = None;
    for block in blocks {
        let id = if let Some(policy) = policy {
            let owner = policy.block_owner_id(block.id())?;
            if current_owner.as_ref() != Some(&owner) {
                if current_owner.is_some() {
                    out.push_str("  </od-owner>\n");
                }
                out.push_str(&format!("  <od-owner id=\"{owner}\">\n"));
                current_owner = Some(owner);
            }
            format!(" id=\"{}\"", block.id())
        } else {
            String::new()
        };
        out.push_str(indent);
        match block {
            DocBlock::Title { text, .. } => {
                out.push_str(&format!(
                    "  <od-title{id}>{}</od-title>\n",
                    escape_xml_text(text)
                ));
            }
            DocBlock::Subtitle { text, .. } => {
                out.push_str(&format!(
                    "  <od-subtitle{id}>{}</od-subtitle>\n",
                    escape_xml_text(text)
                ));
            }
            DocBlock::Heading {
                level,
                text,
                runs,
                num_prefix,
                numbered,
                layout_ref,
                ..
            } => {
                let lvl = (*level).clamp(1, 4);
                let num_attr = match *numbered {
                    Some(true) => " numbered=\"true\"",
                    Some(false) => " numbered=\"false\"",
                    None => "",
                };
                out.push_str(&format!("  <h{lvl}{id}{num_attr}"));
                write_layout_ref(&mut out, layout_ref.as_deref())?;
                out.push('>');
                if let Some(prefix) = num_prefix.as_deref().filter(|p| !p.trim().is_empty()) {
                    out.push_str(&format!("<num>{}</num>", escape_xml_text(prefix)));
                }
                if let Some(runs) = runs {
                    crate::models::validate_heading_runs(text, runs)?;
                    out.push_str(&serialize_runs_xml(runs)?);
                } else {
                    out.push_str(&escape_xml_text(text));
                }
                out.push_str(&format!("</h{}>\n", lvl));
            }
            DocBlock::Paragraph {
                artwork,
                layout_ref,
                runs,
                indent,
                align,
                ..
            } => {
                out.push_str("  <p");
                out.push_str(&id);
                if let Some(a) = align.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" align=\"{}\"", escape_xml_attr(a)));
                }
                if let Some(ind) = indent {
                    out.push_str(&format!(
                        " indent=\"{}\"",
                        if *ind { "true" } else { "false" }
                    ));
                }
                write_layout_ref(&mut out, layout_ref.as_deref())?;
                if let Some(art) = artwork {
                    let json = serde_json::to_string(art).map_err(|e| e.to_string())?;
                    out.push_str(&format!(" artwork=\"{}\"", escape_xml_attr(&json)));
                }
                out.push('>');
                out.push_str(&serialize_runs_xml(runs)?);
                out.push_str("</p>\n");
            }
            DocBlock::List { ordered, items, .. } => {
                let tag = if *ordered { "ol" } else { "ul" };
                out.push_str(&format!("  <{}{id}>\n", tag));
                for item in items {
                    out.push_str(indent);
                    out.push_str("    <li>");
                    out.push_str(&serialize_runs_xml(item)?);
                    out.push_str("</li>\n");
                }
                out.push_str(&format!("{indent}  </{}>\n", tag));
            }
            DocBlock::Quote {
                title,
                text,
                variant,
                ..
            } => {
                out.push_str("  <blockquote");
                out.push_str(&id);
                if let Some(v) = variant.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-variant=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(t) = title.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-title=\"{}\"", escape_xml_attr(t)));
                }
                out.push('>');
                out.push_str(&escape_xml_text_with_br(text));
                out.push_str("</blockquote>\n");
            }
            DocBlock::CodeBlock { language, code, .. } => {
                out.push_str("  <pre");
                out.push_str(&id);
                if let Some(lang) = language.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-lang=\"{}\"", escape_xml_attr(lang)));
                }
                out.push_str("><code><![CDATA[");
                out.push_str(&escape_cdata_content(code));
                out.push_str("]]></code></pre>\n");
            }
            DocBlock::Table {
                caption,
                headers,
                rows,
                col_widths,
                col_aligns,
                header_runs,
                row_runs,
                grid,
                ..
            } => {
                out.push_str("  <table");
                out.push_str(&id);
                if let Some(grid) = grid {
                    if let Some(id) = &grid.layout_ref {
                        out.push_str(&format!(" data-layout-ref=\"{}\"", escape_xml_attr(id)));
                    } else if grid.rows.is_empty() && grid.cells.is_empty() {
                        out.push_str(" data-grid=\"true\"");
                    }
                    if !grid.repeat_rows.is_empty() {
                        crate::models::RepeatInstance::validate(&grid.repeat_rows)?;
                        let records =
                            serde_json::to_string(&grid.repeat_rows).map_err(|e| e.to_string())?;
                        out.push_str(&format!(
                            " data-repeat-rows=\"{}\"",
                            escape_xml_attr(&records)
                        ));
                    }
                }
                if let Some(widths) = col_widths.as_ref().filter(|w| !w.is_empty()) {
                    let s: Vec<String> = widths.iter().map(|w| format_clean_f64(*w)).collect();
                    out.push_str(&format!(
                        " data-col-widths=\"{}\"",
                        escape_xml_attr(&s.join(","))
                    ));
                }
                if let Some(aligns) = col_aligns.as_ref().filter(|a| !a.is_empty()) {
                    out.push_str(&format!(
                        " data-col-aligns=\"{}\"",
                        escape_xml_attr(&aligns.join(","))
                    ));
                }
                out.push_str(">\n");
                if let Some(cap) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(
                        "{indent}    <caption>{}</caption>\n",
                        escape_xml_text(cap)
                    ));
                }

                if let Some(grid) = grid {
                    let layout =
                        grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
                    let has_header = !headers.is_empty();
                    if has_header {
                        out.push_str(&format!("{indent}    <thead>\n"));
                        write_grid_row(
                            &mut out,
                            indent,
                            &layout[0],
                            "th",
                            headers,
                            header_runs.as_deref(),
                        )?;
                        out.push_str(&format!("{indent}    </thead>\n"));
                    }
                    out.push_str(&format!("{indent}    <tbody>\n"));
                    for (index, text) in rows.iter().enumerate() {
                        let rich = row_runs.as_ref().map(|matrix| matrix[index].as_slice());
                        write_grid_row(
                            &mut out,
                            indent,
                            &layout[index + usize::from(has_header)],
                            "td",
                            text,
                            rich,
                        )?;
                    }
                    out.push_str(&format!("{indent}    </tbody>\n{indent}  </table>\n"));
                    continue;
                }
                let header_cols = headers
                    .len()
                    .max(header_runs.as_ref().map(|h| h.len()).unwrap_or(0));
                if header_cols > 0 {
                    out.push_str(&format!("{indent}    <thead>\n{indent}      <tr>"));
                    for c in 0..header_cols {
                        let cell_xml = header_runs
                            .as_ref()
                            .and_then(|hr| hr.get(c))
                            .filter(|r| !r.is_empty())
                            .map(|r| serialize_runs_xml(r))
                            .transpose()?
                            .unwrap_or_else(|| {
                                escape_xml_text_with_br(
                                    headers.get(c).map(String::as_str).unwrap_or(""),
                                )
                            });
                        out.push_str(&format!("<th>{}</th>", cell_xml));
                    }
                    out.push_str(&format!("</tr>\n{indent}    </thead>\n"));
                }

                let row_count = rows
                    .len()
                    .max(row_runs.as_ref().map(|rr| rr.len()).unwrap_or(0));
                out.push_str(&format!("{indent}    <tbody>\n"));
                for r in 0..row_count {
                    let cols = rows
                        .get(r)
                        .map(|row| row.len())
                        .unwrap_or(0)
                        .max(
                            row_runs
                                .as_ref()
                                .and_then(|rr| rr.get(r))
                                .map(|row| row.len())
                                .unwrap_or(0),
                        )
                        .max(header_cols);
                    out.push_str(&format!("{indent}      <tr>"));
                    for c in 0..cols {
                        let cell_xml = row_runs
                            .as_ref()
                            .and_then(|rr| rr.get(r))
                            .and_then(|row| row.get(c))
                            .filter(|runs| !runs.is_empty())
                            .map(|runs| serialize_runs_xml(runs))
                            .transpose()?
                            .unwrap_or_else(|| {
                                escape_xml_text_with_br(
                                    rows.get(r)
                                        .and_then(|row| row.get(c))
                                        .map(String::as_str)
                                        .unwrap_or(""),
                                )
                            });
                        out.push_str(&format!("<td>{}</td>", cell_xml));
                    }
                    out.push_str("</tr>\n");
                }
                out.push_str(&format!("{indent}    </tbody>\n{indent}  </table>\n"));
            }
            DocBlock::Image {
                src,
                alt,
                caption,
                width_mm,
                align,
                layout,
                ..
            } => {
                out.push_str("  <figure");
                out.push_str(&id);
                if let Some(a) = align.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-align=\"{}\"", escape_xml_attr(a)));
                }
                if let Some(w) = width_mm.filter(|w| w.is_finite() && *w > 0.0) {
                    out.push_str(&format!(" data-width-mm=\"{}\"", format_clean_f64(w)));
                }
                if let Some(layout) = layout {
                    block.validate_picture_layout()?;
                    super::picture::write_layout(&mut out, layout);
                }
                let safe_src = match classify_safe_img_src(src) {
                    Ok(ImageSrcKind::Asset(s))
                    | Ok(ImageSrcKind::RasterDataUri(s))
                    | Ok(ImageSrcKind::HttpUrl(s)) => s,
                    Ok(ImageSrcKind::Empty) | Ok(ImageSrcKind::LegacyAsset(_)) | Err(_) => {
                        String::new()
                    }
                };
                out.push_str("><img src=\"");
                out.push_str(&escape_xml_attr(&safe_src));
                out.push('"');
                if let Some(alt_s) = alt.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" alt=\"{}\"", escape_xml_attr(alt_s)));
                }
                out.push_str(" />");
                if let Some(cap) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(
                        "<figcaption>{}</figcaption>",
                        escape_xml_text(cap)
                    ));
                }
                out.push_str("</figure>\n");
            }
            DocBlock::Toc {
                title, max_level, ..
            } => {
                out.push_str("  <od-toc");
                out.push_str(&id);
                if let Some(t) = title.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" title=\"{}\"", escape_xml_attr(t)));
                }
                if let Some(ml) = max_level {
                    out.push_str(&format!(" max-level=\"{}\"", (*ml).clamp(1, 4)));
                }
                out.push_str(" />\n");
            }
            DocBlock::SectionBreak {
                break_type,
                orientation,
                page_number_style,
                page_number_start,
                different_first_page,
                header_text,
                footer_text,
                label,
                ..
            } => {
                out.push_str("  <od-section-break");
                out.push_str(&id);
                if let Some(v) = break_type.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" break-type=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = orientation.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" orientation=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = page_number_style
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                {
                    out.push_str(&format!(" page-number-style=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = page_number_start {
                    out.push_str(&format!(" page-number-start=\"{}\"", v));
                }
                if let Some(v) = different_first_page {
                    out.push_str(&format!(
                        " different-first-page=\"{}\"",
                        if *v { "true" } else { "false" }
                    ));
                }
                if let Some(v) = header_text.as_deref() {
                    out.push_str(&format!(" header-text=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = footer_text.as_deref() {
                    out.push_str(&format!(" footer-text=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = label.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" label=\"{}\"", escape_xml_attr(v)));
                }
                out.push_str(" />\n");
            }
            DocBlock::Divider { style, .. } => {
                out.push_str("  <hr");
                out.push_str(&id);
                if let Some(st) = style.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-style=\"{}\"", escape_xml_attr(st)));
                }
                out.push_str(" />\n");
            }
            DocBlock::PageBreak { layout_ref, .. } => {
                out.push_str("  <od-page-break");
                out.push_str(&id);
                write_layout_ref(&mut out, layout_ref.as_deref())?;
                out.push_str(" />\n");
            }
        }
    }

    if policy.is_some() {
        out.push_str("  </od-owner>\n</od-multibody>\n");
    } else {
        out.push_str("</od-doc>\n");
    }
    Ok(out)
}
