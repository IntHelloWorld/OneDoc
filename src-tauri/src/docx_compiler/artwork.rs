//! Body artwork never enters the raster resolver. Only validated commands
//! are encoded and registered in the current package's image manifest.
use super::body_emitter::{BodyElement, EmittedImage, PreparedImage};
use super::picture::PicturePlacement;
use super::style_builder::RoleFormatting;
use super::vml_picture::{points, OFFICE, VML, WRAP};
use crate::models::{DrawingDisplay, PictureLayout, WrapShape};
use crate::ooxml::xml_writer::{end_el, finish_writer, new_writer, start_el, write_empty};
use quick_xml::Writer;
use std::io::Cursor;

pub(super) fn inline(
    role: &RoleFormatting<'_>,
    indent: Option<bool>,
    align: Option<&str>,
    display: &DrawingDisplay,
    size: (u32, u32),
    images: &mut Vec<EmittedImage>,
    next_id: &mut usize,
) -> Result<BodyElement, String> {
    let mut host = new_writer();
    role.paragraph(&mut host, indent, align)?;
    let layout = Box::new(PictureLayout {
        width_emu: size.0,
        height_emu: size.1,
        crop: None,
        grayscale: None,
        bilevel: None,
        fill: None,
        anchor: None,
        snap_to_grid: None,
        legacy_vml: Some(true),
        paragraph_layout_ref: None,
        text: None,
    });
    let placement = PicturePlacement::Authored {
        layout,
        paragraph_properties: finish_writer(host)?,
        text_run: Vec::new(),
    };
    let image_idx = images.len();
    images.push(EmittedImage {
        bytes: display.encode_wmf()?,
        ext: "wmf",
        mime: "image/x-wmf",
    });
    let doc_pr_id = *next_id;
    *next_id += 1;
    Ok(BodyElement::Image(PreparedImage {
        image_idx,
        doc_pr_id,
        placement,
        descr: String::new(),
    }))
}

/// Only the bounding box affects layout. No paths, relationships or user
/// strings are allowed on these invisible top-and-bottom wrap anchors.
pub(super) fn write_wrap(
    w: &mut Writer<Cursor<Vec<u8>>>,
    shapes: &[WrapShape],
    next_id: &mut usize,
) -> Result<(), String> {
    for shape in shapes {
        let id = format!("OneDocWrap{}", *next_id);
        *next_id += 1;
        let style=format!("position:absolute;left:0;text-align:left;margin-left:{};margin-top:{};width:{};height:{};z-index:{}",
            points(shape.x_emu),points(shape.y_emu),points(shape.width_emu),points(shape.height_emu),shape.z_index);
        start_el(w, "w:r", &[])?;
        start_el(w, "w:rPr", &[])?;
        write_empty(w, "w:snapToGrid", &[("w:val", "0")])?;
        end_el(w, "w:rPr")?;
        start_el(
            w,
            "w:pict",
            &[("xmlns:v", VML), ("xmlns:o", OFFICE), ("xmlns:w10", WRAP)],
        )?;
        start_el(
            w,
            "v:rect",
            &[
                ("id", &id),
                ("style", &style),
                ("o:allowincell", "f"),
                ("filled", "f"),
                ("stroked", "f"),
            ],
        )?;
        write_empty(w, "w10:wrap", &[("type", "topAndBottom")])?;
        end_el(w, "v:rect")?;
        end_el(w, "w:pict")?;
        end_el(w, "w:r")?;
    }
    Ok(())
}
