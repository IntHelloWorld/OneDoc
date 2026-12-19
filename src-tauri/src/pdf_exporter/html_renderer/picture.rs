use super::{append_layout_css, render_runs_html, spec_css};
use crate::common::xml::escape_html;
use crate::models::{PictureLayout, PictureWrap, StyleProfile, TextRun};
use std::fmt::Write;

// Browser printing approximates floating offsets relative to the figure.
// Word resolves the actual page/column bases and performs text wrapping.
fn picture_html(layout: &PictureLayout, src: &str, alt: &str) -> String {
    let pt = |v: f64| v / 12_700.0;
    let mut frame = format!(
        "display:inline-block;overflow:hidden;vertical-align:bottom;width:{}pt;height:{}pt;",
        pt(f64::from(layout.width_emu)),
        pt(f64::from(layout.height_emu))
    );
    if let Some(fill) = &layout.fill {
        write!(frame, "background-color:{fill};").unwrap();
    }
    if let Some(a) = layout.anchor {
        let x = pt(f64::from(a.x_emu));
        let y = pt(f64::from(a.y_emu));
        let z = if a.behind_text == Some(true) {
            -1
        } else {
            a.z_index as i32
        };
        match a.wrap {
            PictureWrap::None => {
                write!(frame, "position:absolute;left:{x}pt;top:{y}pt;z-index:{z};")
            }
            PictureWrap::TopAndBottom => write!(
                frame,
                "display:block;position:relative;left:{x}pt;margin-top:{y}pt;z-index:{z};"
            ),
        }
        .unwrap();
    }
    let mut image = String::from("display:block;width:100%;height:100%;");
    if let Some(crop) = layout.crop {
        let axis = |a: Option<u16>, b: Option<u16>| {
            let left = f64::from(a.unwrap_or(0));
            let visible = 65_536.0 - left - f64::from(b.unwrap_or(0));
            (-100.0 * left / visible, 65_536.0 / visible)
        };
        let (x, sx) = axis(crop.left, crop.right);
        let (y, sy) = axis(crop.top, crop.bottom);
        write!(
            image,
            "transform-origin:top left;transform:translate({x}%,{y}%) scale({sx},{sy});"
        )
        .unwrap();
    }
    if layout.bilevel == Some(true) {
        image.push_str("filter:grayscale(1) contrast(1000);");
    } else if layout.grayscale == Some(true) {
        image.push_str("filter:grayscale(1);");
    }
    format!(
        r#"<span style="{frame}"><img src="{}" alt="{}" style="{image}"/></span>"#,
        escape_html(src),
        escape_html(alt)
    )
}

pub(super) fn append_picture(
    body: &mut String,
    layout: &PictureLayout,
    resolved_src: &str,
    alt_str: &str,
    align: Option<&str>,
    style: &StyleProfile,
) {
    let align_str = super::sanitize_css_align(align.unwrap_or("center"), "center");
    let mut css =
        format!("text-align:{align_str};margin:8pt 0;position:relative;isolation:isolate;");
    let host = layout.paragraph_layout_ref.as_deref().map(|id| {
        style
            .paragraph_layout(id)
            .expect("validated picture host at PDF export")
    });
    if let Some(base) = host {
        append_layout_css(&mut css, base, false);
    }
    write!(
        body,
        r#"<figure style="{css}">{}"#,
        picture_html(layout, resolved_src, alt_str)
    )
    .unwrap();
    if let Some(text) = &layout.text {
        let mut run = TextRun::plain(text.clone());
        let mut css = spec_css(&style.typography.body, None, align);
        if let Some(base) = host {
            run.typography = base.mark.clone().map(Box::new);
            if let Some(align) = base.align {
                write!(css, "text-align:{};", align.as_str()).unwrap();
            }
        }
        write!(
            body,
            r#"<div style="{css}margin:0;white-space:pre-wrap;">{}</div>"#,
            render_runs_html(&[run])
        )
        .unwrap();
    }
}
