mod picture;

use crate::common::image::{asset_bytes_to_data_uri, classify_safe_img_src, ImageSrcKind};
use crate::common::xml::{escape_html, is_safe_color_value};
use crate::models::{
    split_cell_paragraphs, DocBlock, DocDocument, ExpandedTableRow, ParagraphLayout,
    ParagraphLineRule, RunFontHint, RunTypography, StyleProfile, TableSlot, TextRun, TextStyleSpec,
};
use std::collections::HashMap;
use std::fmt::Write;

fn sanitize_css_align(raw: &str, default: &'static str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left" => "left",
        "center" => "center",
        "right" => "right",
        "justify" => "justify",
        _ => default,
    }
}

// CSS string quotes live inside a double-quoted HTML attribute. Keep the
// containing role intact when a run inherits just some of its font slots.
fn css_font(name: &str) -> String {
    let mut quoted = String::from("\"");
    for c in name.chars() {
        if c == '"' || c == '\\' || c.is_control() {
            write!(quoted, "\\{:x} ", c as u32).unwrap();
        } else {
            quoted.push(c);
        }
    }
    quoted.push('"');
    escape_html(&quoted)
}

pub(super) fn spec_css(
    spec: &TextStyleSpec,
    indent_override: Option<bool>,
    align_override: Option<&str>,
) -> String {
    let indent = match indent_override {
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
    let line_height = if spec.line_spacing_rule == "exact" || spec.line_spacing_rule == "atLeast" {
        format!("{}pt", spec.line_spacing_value)
    } else {
        format!("{}", spec.line_spacing_value)
    };
    let align = sanitize_css_align(align_override.unwrap_or(&spec.align), "left");
    let mut css = format!(
        "font-family:{},{},&quot;Microsoft YaHei&quot;,serif;font-size:{}pt;font-weight:{};font-style:{};color:{};text-align:{};line-height:{};margin-top:{}pt;margin-bottom:{}pt;text-indent:{}em;",
        css_font(&spec.font_en),
        css_font(&spec.font_zh),
        spec.size_pt,
        if spec.bold { 700 } else { 400 },
        if spec.italic { "italic" } else { "normal" },
        escape_html(&spec.color),
        align,
        line_height,
        spec.space_before_pt,
        spec.space_after_pt,
        indent
    );
    if spec.border_bottom.unwrap_or(false) {
        css.push_str("border-bottom:1px solid #CBD5E1;padding-bottom:4pt;");
    }
    css
}

// Headless printing approximates Word's metrics. A paragraph mark can size a
// blank line, but its font must not be applied to visible text.
fn append_layout_css(css: &mut String, layout: &ParagraphLayout, empty: bool) {
    if let Some(border) = &layout.bottom_border {
        write!(
            css,
            "border-bottom:{}pt solid {};padding-bottom:{}pt;",
            f64::from(border.size_eighth_pt) / 8.0,
            escape_html(&border.color),
            border.space_pt
        )
        .unwrap();
    }
    for (key, value) in [
        ("margin-top", layout.before_twips),
        ("margin-bottom", layout.after_twips),
    ] {
        if let Some(twips) = value {
            write!(css, "{key}:{}pt;", f64::from(twips) / 20.0).unwrap();
        }
    }
    for (key, chars, twips) in [
        (
            "margin-left",
            layout.left_chars.map(i32::from),
            layout.left_twips.map(i32::from),
        ),
        (
            "margin-right",
            layout.right_chars.map(i32::from),
            layout.right_twips.map(i32::from),
        ),
        (
            "text-indent",
            layout.first_line_chars.map(i32::from),
            layout.first_line_twips.map(i32::from),
        ),
        (
            "text-indent",
            layout.hanging_chars.map(|v| -i32::from(v)),
            layout.hanging_twips.map(|v| -i32::from(v)),
        ),
    ] {
        if let Some(value) = chars {
            write!(css, "{key}:{}em;", f64::from(value) / 100.0).unwrap();
        } else if let Some(value) = twips {
            write!(css, "{key}:{}pt;", f64::from(value) / 20.0).unwrap();
        }
    }
    if let Some(line) = layout.line {
        let value = f64::from(line.value);
        match line.rule {
            ParagraphLineRule::Auto => write!(css, "line-height:{};", value / 240.0),
            ParagraphLineRule::Exact => write!(css, "line-height:{}pt;", value / 20.0),
            ParagraphLineRule::AtLeast => write!(css, "line-height:max(1em,{}pt);", value / 20.0),
        }
        .unwrap();
    }
    if let Some(align) = layout.align {
        write!(css, "text-align:{};", align.as_str()).unwrap();
    }
    if let Some(fill) = &layout.fill {
        write!(css, "background:{};", escape_html(fill)).unwrap();
    }
    for (key, flag) in [
        ("break-after", layout.keep_next),
        ("break-inside", layout.keep_lines),
    ] {
        if let Some(enabled) = flag {
            write!(css, "{key}:{};", if enabled { "avoid" } else { "auto" }).unwrap();
        }
    }
    if let Some(enabled) = layout.widow_control {
        let count = if enabled { 2 } else { 1 };
        write!(css, "orphans:{count};widows:{count};").unwrap();
    }
    if let Some(stops) = &layout.tab_stops_twips {
        css.push_str("white-space:pre-wrap;");
        if let Some(&step) = stops.iter().find(|&&v| v > 0) {
            write!(css, "tab-size:{}pt;", f64::from(step) / 20.0).unwrap();
        }
    }
    if let Some(mark) = layout.mark.as_ref().filter(|_| empty) {
        if let Some(size) = mark.size_half_pt {
            write!(css, "font-size:{}pt;", f64::from(size) / 2.0).unwrap();
        }
        if let Some(font) = mark
            .ascii
            .as_ref()
            .or(mark.east_asia.as_ref())
            .or(mark.h_ansi.as_ref())
        {
            write!(css, "font-family:{};", css_font(font)).unwrap();
        }
    }
}

// Approximate the preview's script slots. Grid alignment belongs to Word.
fn character_font(c: char, p: &RunTypography) -> Option<&str> {
    if c.is_ascii() {
        return p.ascii.as_deref();
    }
    let eastern = crate::common::text::is_cjk_or_fullwidth(c)
        || matches!(c as u32, 0x1100..=0x11ff | 0x3040..=0x31ff | 0xac00..=0xd7af | 0x20000..=0x323af)
        || (p.hint == Some(RunFontHint::EastAsia)
            && matches!(c as u32, 0xa0..=0xbf | 0x2000..=0x206f));
    if eastern {
        p.east_asia.as_deref()
    } else {
        p.h_ansi.as_deref()
    }
}

fn render_run_text(run: &TextRun) -> String {
    let text = |s: &str| escape_html(s).replace('\n', "<br/>");
    let Some(p) = &run.typography else {
        return text(&run.text);
    };
    run.validate_typography()
        .expect("validated run at PDF export");
    let mut out = String::new();
    let mut start = 0;
    let mut font = None;
    let mut append = |fragment: &str, name: Option<&str>| {
        if let Some(name) = name {
            write!(
                out,
                r#"<span style="font-family:{}">{}</span>"#,
                css_font(name),
                text(fragment)
            )
            .unwrap();
        } else {
            out.push_str(&text(fragment));
        }
    };
    for (i, c) in run.text.char_indices() {
        if matches!(c as u32, 0x300..=0x36f | 0xfe00..=0xfe0f) {
            continue;
        }
        let next = character_font(c, p);
        if next != font {
            append(&run.text[start..i], font);
            font = next;
            start = i;
        }
    }
    append(&run.text[start..], font);
    out
}

fn render_runs_html(runs: &[TextRun]) -> String {
    let mut out = String::new();
    for r in runs {
        let mut s = render_run_text(r);
        if r.code == Some(true) {
            s = format!(
                "<code style=\"font-family:Consolas,monospace;background:#F1F5F9;padding:1px 4px;border-radius:3px;\">{s}</code>"
            );
        }
        if r.superscript == Some(true) {
            s = format!("<sup>{s}</sup>");
        }
        if let Some(p) = &r.typography {
            let mut css = String::from("white-space:pre-wrap;");
            if let Some(size) = p.size_half_pt {
                write!(css, "font-size:{}pt;", f64::from(size) / 2.0).unwrap();
            }
            if let Some(spacing) = p.spacing_twips {
                write!(css, "letter-spacing:{}pt;", f64::from(spacing) / 20.0).unwrap();
            }
            s = format!(r#"<span style="{css}">{s}</span>"#);
        }
        if r.bold == Some(true) {
            s = format!("<strong>{s}</strong>");
        } else if r.bold == Some(false) {
            s = format!(r#"<span style="font-weight:normal">{s}</span>"#);
        }
        if r.italic == Some(true) {
            s = format!("<em>{s}</em>");
        } else if r.italic == Some(false) {
            s = format!(r#"<span style="font-style:normal">{s}</span>"#);
        }
        if r.underline == Some(true) {
            s = format!("<u>{s}</u>");
        }
        if let Some(color) = r.color.as_deref() {
            let trimmed = color.trim();
            if is_safe_color_value(trimmed) {
                s = format!("<span style=\"color:{}\">{s}</span>", escape_html(trimmed));
            }
        }
        out.push_str(&s);
    }
    out
}

fn append_table_cell(
    body: &mut String,
    row: Option<&ExpandedTableRow>,
    col: usize,
    tag: &str,
    style: &str,
    text: &str,
    runs: Option<&[TextRun]>,
) {
    let mut attrs = String::new();
    let mut paragraphs = false;
    if let Some(layout) = row {
        match layout.slots[col] {
            TableSlot::Origin {
                col_span,
                row_span,
                paragraphs: split,
            } => {
                paragraphs = split;
                if col_span > 1 {
                    attrs.push_str(&format!(" colspan=\"{col_span}\""));
                }
                if row_span > 1 {
                    attrs.push_str(&format!(" rowspan=\"{row_span}\""));
                }
            }
            TableSlot::Omitted => {
                body.push_str("<td aria-hidden=\"true\" style=\"border:none;padding:0\"></td>");
                return;
            }
            TableSlot::Continuation { .. } | TableSlot::Covered => return,
        }
    }
    let html = if paragraphs {
        let plain;
        let cell = match runs {
            Some(r) => r,
            None => {
                plain = [TextRun::plain(text)];
                &plain
            }
        };
        split_cell_paragraphs(cell)
            .iter()
            .map(|part| {
                let html = if part.is_empty() {
                    "<br/>".to_owned()
                } else {
                    render_runs_html(part)
                };
                format!("<p style=\"margin:0\">{html}</p>")
            })
            .collect()
    } else if let Some(cell) = runs.filter(|r| !r.is_empty()) {
        render_runs_html(cell)
    } else {
        escape_html(text).replace('\n', "<br/>")
    };
    body.push_str(&format!("<{tag}{attrs} style=\"{style}\">{html}</{tag}>"));
}

pub fn render_document_html(
    doc: &DocDocument,
    style: &StyleProfile,
    workspace_root: Option<&str>,
) -> String {
    render_document_html_with_assets(doc, style, workspace_root, None)
}

pub fn render_document_html_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    _workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> String {
    let heading_display = if style.numbering.enabled {
        Some(crate::numbering::compute_heading_display(
            &doc.blocks,
            &style.numbering,
        ))
    } else {
        None
    };
    let mut body = String::new();

    for block in &doc.blocks {
        match block {
            DocBlock::Title { text, .. } => {
                body.push_str(&format!(
                    "<h1 style=\"{}\">{}</h1>\n",
                    spec_css(&style.typography.title, Some(false), None),
                    escape_html(text)
                ));
            }
            DocBlock::Subtitle { text, .. } => {
                body.push_str(&format!(
                    "<div style=\"{}\">{}</div>\n",
                    spec_css(&style.typography.subtitle, Some(false), None),
                    escape_html(text)
                ));
            }
            DocBlock::Heading {
                id,
                level,
                text,
                num_prefix,
                layout_ref,
                runs,
                ..
            } => {
                let lvl = (*level).clamp(1, 4);
                let display = crate::numbering::plan::heading_display_runs(
                    id,
                    lvl,
                    text,
                    runs.as_deref(),
                    num_prefix.as_deref(),
                    &style.numbering,
                    heading_display.as_ref(),
                );
                let spec = match lvl {
                    1 => &style.typography.h1,
                    2 => &style.typography.h2,
                    3 => &style.typography.h3,
                    _ => &style.typography.h4,
                };
                let mut css = spec_css(spec, Some(false), None);
                if let Some(id) = layout_ref {
                    let layout = crate::models::resolve_heading_layout(style.layouts(), *level, id)
                        .expect("validated heading layout at PDF export");
                    if let Some(id) = &layout.paragraph_layout_ref {
                        let base = style
                            .paragraph_layout(id)
                            .expect("validated heading base at PDF export");
                        append_layout_css(
                            &mut css,
                            base,
                            display.iter().all(|run| run.text.is_empty()),
                        );
                    }
                    for (key, twips) in [
                        ("margin-top", layout.before_twips.map(i32::from)),
                        ("margin-bottom", layout.after_twips.map(i32::from)),
                        ("margin-left", layout.left_twips.map(i32::from)),
                        ("text-indent", layout.hanging_twips.map(|v| -i32::from(v))),
                    ] {
                        if let Some(value) = twips {
                            css.push_str(&format!("{key}:{}pt;", f64::from(value) / 20.0));
                        }
                    }
                }
                let tag = format!("h{}", lvl);
                body.push_str(&format!(
                    "<{tag} style=\"{}\">{}</{tag}>\n",
                    css,
                    render_runs_html(&display)
                ));
            }
            DocBlock::Paragraph {
                runs,
                indent,
                align,
                layout_ref,
                ..
            } => {
                let inner = render_runs_html(runs);
                let mut css = spec_css(&style.typography.body, *indent, align.as_deref());
                if let Some(id) = layout_ref {
                    let layout = style
                        .paragraph_layout(id)
                        .expect("validated paragraph layout at PDF export");
                    append_layout_css(&mut css, layout, inner.is_empty());
                }
                body.push_str(&format!(
                    "<p style=\"{}\">{}</p>\n",
                    css,
                    if inner.is_empty() {
                        "&nbsp;".to_string()
                    } else {
                        inner
                    }
                ));
            }
            DocBlock::List { ordered, items, .. } => {
                let tag = if *ordered { "ol" } else { "ul" };
                body.push_str(&format!(
                    "<{tag} style=\"{}margin-left:2em;text-indent:0;\">\n",
                    spec_css(&style.typography.body, Some(false), None)
                ));
                for it in items {
                    body.push_str(&format!("<li>{}</li>\n", render_runs_html(it)));
                }
                body.push_str(&format!("</{tag}>\n"));
            }
            DocBlock::Quote { title, text, .. } => {
                let bg = style
                    .typography
                    .quote
                    .background_color
                    .as_deref()
                    .unwrap_or(&style.colors.callout_bg);
                body.push_str(&format!(
                    "<blockquote style=\"{}border-left:4px solid {};background:{};padding:8pt 12pt;margin:8pt 0;text-indent:0;\">",
                    spec_css(&style.typography.quote, Some(false), None),
                    escape_html(&style.colors.primary),
                    escape_html(bg)
                ));
                if let Some(t) = title.as_deref().filter(|s| !s.trim().is_empty()) {
                    body.push_str(&format!(
                        "<div style=\"font-weight:700;color:{};margin-bottom:4pt;\">{}</div>",
                        escape_html(&style.colors.primary),
                        escape_html(t)
                    ));
                }
                body.push_str(&escape_html(text).replace('\n', "<br/>"));
                body.push_str("</blockquote>\n");
            }
            DocBlock::CodeBlock { code, .. } => {
                body.push_str(&format!(
                    "<pre style=\"font-family:Consolas,monospace;font-size:9.5pt;background:#F8FAFC;border:1px solid #E2E8F0;padding:8pt 10pt;border-radius:4px;white-space:pre-wrap;\">{}</pre>\n",
                    escape_html(code)
                ));
            }
            DocBlock::Table {
                caption,
                headers,
                rows,
                header_runs,
                row_runs,
                grid,
                ..
            } => {
                let layout = grid.as_ref().map(|grid| {
                    grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())
                        .expect("invalid internal table grid")
                });
                let shares_body = !headers.is_empty()
                    && layout.as_ref().is_some_and(|g| {
                        g[0].slots.iter().any(
                            |slot| matches!(slot, TableSlot::Origin{row_span,..} if *row_span>1),
                        )
                    });

                if let Some(cap) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                    body.push_str(&format!(
                        "<div style=\"{}\">{}</div>\n",
                        spec_css(&style.typography.caption, Some(false), None),
                        escape_html(cap)
                    ));
                }
                let border_color = escape_html(&style.table.border_color);
                let is_three_line = style.table.style == "three_line";
                let tbl_border = if is_three_line {
                    format!(
                        "border-top:2px solid {border_color};border-bottom:2px solid {border_color};border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;"
                    )
                } else {
                    format!(
                        "border:1px solid {border_color};border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;"
                    )
                };
                body.push_str(&format!("<table style=\"{tbl_border}\">\n"));

                let pad = style.table.cell_padding_pt.max(2.0);
                let bg = if !is_three_line
                    && !style.table.header_bg.eq_ignore_ascii_case("transparent")
                {
                    format!("background:{};", escape_html(&style.table.header_bg))
                } else {
                    String::new()
                };
                let th_border = if is_three_line {
                    format!("border-bottom:1px solid {border_color};")
                } else {
                    format!("border:1px solid {border_color};")
                };
                if !headers.is_empty() {
                    body.push_str(if shares_body {
                        "<tbody><tr>"
                    } else {
                        "<thead><tr>"
                    });
                    let header_css = format!(
                        "{}{bg}{th_border}padding:{pad}pt;text-indent:0;",
                        spec_css(&style.typography.table_header, Some(false), None)
                    );
                    for (ci, h) in headers.iter().enumerate() {
                        append_table_cell(
                            &mut body,
                            layout.as_ref().map(|g| &g[0]),
                            ci,
                            "th",
                            &header_css,
                            h,
                            header_runs
                                .as_ref()
                                .and_then(|cells| cells.get(ci))
                                .map(Vec::as_slice),
                        );
                    }
                    body.push_str(if shares_body {
                        "</tr>\n"
                    } else {
                        "</tr></thead>\n"
                    });
                }
                if !shares_body {
                    body.push_str("<tbody>");
                }

                let td_border = if is_three_line {
                    String::new()
                } else {
                    format!("border:1px solid {border_color};")
                };
                for (ri, row) in rows.iter().enumerate() {
                    let zebra = if style.table.style == "zebra"
                        && ri % 2 == 1
                        && !style.table.zebra_bg.eq_ignore_ascii_case("transparent")
                    {
                        format!("background:{};", escape_html(&style.table.zebra_bg))
                    } else {
                        String::new()
                    };
                    body.push_str(&format!("<tr style=\"{zebra}\">"));
                    let cell_css = format!(
                        "{}{td_border}padding:{pad}pt;text-indent:0;",
                        spec_css(&style.typography.table_cell, Some(false), None)
                    );
                    let layout_row = layout
                        .as_ref()
                        .map(|g| &g[ri + usize::from(!headers.is_empty())]);
                    for (ci, cell) in row.iter().enumerate() {
                        append_table_cell(
                            &mut body,
                            layout_row,
                            ci,
                            "td",
                            &cell_css,
                            cell,
                            row_runs
                                .as_ref()
                                .and_then(|rr| rr.get(ri))
                                .and_then(|r| r.get(ci))
                                .map(Vec::as_slice),
                        );
                    }
                    body.push_str("</tr>\n");
                }
                body.push_str("</tbody>");
                body.push_str("</table>\n");
            }
            DocBlock::Divider {
                style: dstyle_opt, ..
            } => {
                let dstyle = dstyle_opt.as_deref().unwrap_or("solid");
                if dstyle == "double_red" {
                    body.push_str(
                        "<hr style=\"border:none;border-top:3px double #CC0000;margin:10pt 0;\"/>\n",
                    );
                } else {
                    body.push_str(&format!(
                        "<hr style=\"border:none;border-top:1px solid {};margin:10pt 0;\"/>\n",
                        escape_html(&style.colors.border)
                    ));
                }
            }
            DocBlock::PageBreak {
                layout_ref: Some(id),
                ..
            } => {
                let layout = style
                    .paragraph_layout(id)
                    .expect("validated paragraph layout at PDF export");
                let mut css = String::from("page-break-before:always;break-before:page;");
                append_layout_css(&mut css, layout, true);
                body.push_str(&format!("<div style=\"{css}\"></div>\n"));
            }
            DocBlock::PageBreak {
                layout_ref: None, ..
            }
            | DocBlock::SectionBreak { .. } => {
                body.push_str(
                    "<div style=\"page-break-before:always;break-before:page;\"></div>\n",
                );
            }
            DocBlock::Image {
                src,
                alt,
                caption,
                width_mm,
                layout,
                align,
                ..
            } => {
                let alt_str = alt.as_deref().unwrap_or("");
                let cap_str = caption.as_deref().unwrap_or("");
                let align_str = sanitize_css_align(align.as_deref().unwrap_or("center"), "center");
                let resolved_src = match classify_safe_img_src(src) {
                    Ok(ImageSrcKind::RasterDataUri(u)) | Ok(ImageSrcKind::HttpUrl(u)) => u,
                    Ok(ImageSrcKind::Asset(key)) | Ok(ImageSrcKind::LegacyAsset(key)) => od_assets
                        .and_then(|map| map.get(&key))
                        .map(|bytes| asset_bytes_to_data_uri(&key, bytes))
                        .unwrap_or_default(),
                    Ok(ImageSrcKind::Empty) | Err(_) => String::new(),
                };
                if let Some(layout) = layout {
                    block
                        .validate_picture_layout()
                        .expect("invalid internal picture layout");
                    picture::append_picture(
                        &mut body,
                        layout,
                        &resolved_src,
                        alt_str,
                        align.as_deref(),
                        style,
                    );
                } else {
                    let width_css = width_mm
                        .filter(|w| w.is_finite() && *w > 0.0)
                        .map(|w| format!("max-width:100%;width:{w}mm;"))
                        .unwrap_or_else(|| "max-width:100%;".to_string());
                    body.push_str(&format!(
                        "<figure style=\"text-align:{};margin:8pt 0;\"><img src=\"{}\" alt=\"{}\" style=\"{}\"/>",
                        align_str,
                        escape_html(&resolved_src),
                        escape_html(alt_str),
                        width_css
                    ));
                }
                if !cap_str.trim().is_empty() {
                    body.push_str(&format!(
                        "<figcaption style=\"{}\">{}</figcaption>",
                        spec_css(&style.typography.caption, Some(false), None),
                        escape_html(cap_str)
                    ));
                }
                body.push_str("</figure>\n");
            }
            DocBlock::Toc { title, .. } => {
                let title_str = title
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("目录");
                body.push_str(&format!(
                    "<div style=\"margin:8pt 0 12pt 0;\"><div style=\"{}\">{}</div></div>\n",
                    spec_css(&style.typography.h2, Some(false), None),
                    escape_html(title_str)
                ));
            }
        }
    }

    format!(
        "<!DOCTYPE html>
<html lang=\"zh-CN\">
<head>
<meta charset=\"UTF-8\"/>
<title>{}</title>
<style>
@page {{
  size: {}mm {}mm;
  margin: {}mm {}mm {}mm {}mm;
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  padding: 0;
  background: #FFFFFF;
  color: {};
}}
</style>
</head>
<body>
{}
</body>
</html>",
        escape_html(&doc.title),
        style.page.width_mm,
        style.page.height_mm,
        style.page.margin_top_mm,
        style.page.margin_right_mm,
        style.page.margin_bottom_mm,
        style.page.margin_left_mm,
        escape_html(&style.colors.text),
        body
    )
}
