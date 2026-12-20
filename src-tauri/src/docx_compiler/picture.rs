use super::body_emitter::{EmissionMode, PreparedImage};
use super::style_builder::RoleFormatting;
use crate::models::{PictureAnchor, PictureLayout, PictureWrap, StyleProfile, TextRun};
use crate::ooxml::spec::{A_NS, PIC_NS, R_NS, WP_NS};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_text_el,
};
use quick_xml::Writer;
use std::io::{Cursor, Write};

pub(super) enum PicturePlacement {
    Legacy {
        cx: i64,
        cy: i64,
        align_val: &'static str,
        body_style_id: String,
    },
    Authored {
        layout: Box<PictureLayout>,
        paragraph_properties: Vec<u8>,
        text_run: Vec<u8>,
    },
}

impl PicturePlacement {
    /// Resolve the host style while the body emission mode is known. The media
    /// relationship is allocated later by the selected package assembler.
    pub(super) fn authored(
        layout: &PictureLayout,
        style: &StyleProfile,
        mode: &EmissionMode,
        align: Option<&str>,
    ) -> Result<Self, String> {
        let role = RoleFormatting::new(mode, style, "body", "Normal")
            .with_paragraph_layout(layout.paragraph_layout_ref.as_deref())?;
        let mut properties = new_writer();
        let mut run = new_writer();
        let mut layout = Box::new(layout.clone());
        if let Some(text) = layout.text.take() {
            role.paragraph(&mut properties, None, align)?;
            // The text typed at a floating picture starts with the host mark's formatting.
            let mut typed = TextRun::plain(text);
            if let Some(id) = &layout.paragraph_layout_ref {
                typed.typography = style.paragraph_layout(id)?.mark.clone().map(Box::new);
            }
            role.run(&mut run, &typed)?;
        } else {
            let role = if layout.anchor.is_none() && layout.legacy_vml.is_none() {
                role.for_inline_picture()
            } else {
                role
            };
            role.paragraph(
                &mut properties,
                Some(false),
                Some(align.unwrap_or("center")),
            )?;
        }
        Ok(Self::Authored {
            layout,
            paragraph_properties: finish_writer(properties)?,
            text_run: finish_writer(run)?,
        })
    }
}

fn write_legacy_properties(
    w: &mut Writer<Cursor<Vec<u8>>>,
    body_style_id: &str,
    align_val: &str,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    write_empty(w, "w:pStyle", &[("w:val", body_style_id)])?;
    write_empty(
        w,
        "w:spacing",
        &[
            ("w:before", "120"),
            ("w:after", "120"),
            ("w:line", "240"),
            ("w:lineRule", "auto"),
        ],
    )?;
    write_empty(
        w,
        "w:ind",
        &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
    )?;
    write_empty(w, "w:jc", &[("w:val", align_val)])?;
    end_el(w, "w:pPr")
}

fn write_anchor_start(
    w: &mut Writer<Cursor<Vec<u8>>>,
    anchor: PictureAnchor,
) -> Result<(), String> {
    start_el(
        w,
        "wp:anchor",
        &[
            ("distT", "0"),
            ("distB", "0"),
            ("distL", "0"),
            ("distR", "0"),
            ("simplePos", "0"),
            ("relativeHeight", &anchor.z_index.to_string()),
            (
                "behindDoc",
                if anchor.behind_text == Some(true) {
                    "1"
                } else {
                    "0"
                },
            ),
            ("locked", "0"),
            ("layoutInCell", "1"),
            (
                "allowOverlap",
                if anchor.allow_overlap == Some(false) {
                    "0"
                } else {
                    "1"
                },
            ),
        ],
    )?;
    write_empty(w, "wp:simplePos", &[("x", "0"), ("y", "0")])?;
    for (tag, base, offset) in [
        ("wp:positionH", anchor.horizontal.as_str(), anchor.x_emu),
        ("wp:positionV", anchor.vertical.as_str(), anchor.y_emu),
    ] {
        start_el(w, tag, &[("relativeFrom", base)])?;
        write_text_el(w, "wp:posOffset", &[], &offset.to_string())?;
        end_el(w, tag)?;
    }
    Ok(())
}

// DrawingML stores thousandths of a percent. Round each 16.16 edge
// independently without narrowing the intermediate product.
fn crop_percentage(edge: u16) -> u64 {
    (u64::from(edge) * 100_000 + 32_768) / 65_536
}

fn write_blip(
    w: &mut Writer<Cursor<Vec<u8>>>,
    rid: &str,
    layout: Option<&PictureLayout>,
) -> Result<(), String> {
    let grayscale = layout.and_then(|l| l.grayscale) == Some(true);
    let bilevel = layout.and_then(|l| l.bilevel) == Some(true);
    if grayscale || bilevel {
        start_el(w, "a:blip", &[("r:embed", rid)])?;
        if grayscale {
            write_empty(w, "a:grayscl", &[])?;
        }
        if bilevel {
            write_empty(w, "a:biLevel", &[("thresh", "50000")])?;
        }
        end_el(w, "a:blip")?;
    } else {
        write_empty(w, "a:blip", &[("r:embed", rid)])?;
    }
    if let Some(crop) = layout.and_then(|l| l.crop) {
        let edges = [
            ("l", crop.left),
            ("t", crop.top),
            ("r", crop.right),
            ("b", crop.bottom),
        ];
        let values: Vec<_> = edges
            .iter()
            .filter_map(|&(key, edge)| edge.map(|v| (key, crop_percentage(v).to_string())))
            .collect();
        let attrs: Vec<_> = values.iter().map(|(k, v)| (*k, v.as_str())).collect();
        write_empty(w, "a:srcRect", &attrs)?;
    }
    Ok(())
}

pub(super) fn write_prepared_image_xml(
    w: &mut Writer<Cursor<Vec<u8>>>,
    img: &PreparedImage,
    rid: &str,
    filename: &str,
) -> Result<(), String> {
    start_el(w, "w:p", &[])?;
    let (cx, cy, layout, text_run): (_, _, _, &[u8]) = match &img.placement {
        PicturePlacement::Legacy {
            cx,
            cy,
            body_style_id,
            align_val,
        } => {
            write_legacy_properties(w, body_style_id, align_val)?;
            (*cx, *cy, None, &[])
        }
        PicturePlacement::Authored {
            layout,
            paragraph_properties,
            text_run,
        } => {
            w.get_mut()
                .write_all(paragraph_properties)
                .map_err(|e| e.to_string())?;
            (
                i64::from(layout.width_emu),
                i64::from(layout.height_emu),
                Some(layout.as_ref()),
                text_run,
            )
        }
    };
    let doc_pr_id_s = img.doc_pr_id.to_string();
    let cx_s = cx.to_string();
    let cy_s = cy.to_string();
    let shape_name = format!("Image {}", img.doc_pr_id);

    start_el(w, "w:r", &[])?;
    if let Some(snap) = layout.and_then(|l| l.snap_to_grid) {
        start_el(w, "w:rPr", &[])?;
        write_empty(
            w,
            "w:snapToGrid",
            &[("w:val", if snap { "1" } else { "0" })],
        )?;
        end_el(w, "w:rPr")?;
    }
    if let Some(old) = layout.filter(|l| l.legacy_vml == Some(true)) {
        super::vml_picture::write_picture(w, old, rid, &img.descr, img.doc_pr_id)?;
        end_el(w, "w:r")?;
        w.get_mut().write_all(text_run).map_err(|e| e.to_string())?;
        return end_el(w, "w:p");
    }
    if layout.is_some() {
        start_el(w, "w:drawing", &[("xmlns:wp", WP_NS), ("xmlns:r", R_NS)])?;
    } else {
        start_el(w, "w:drawing", &[])?;
    }
    let anchor = layout.and_then(|l| l.anchor);
    if let Some(anchor) = anchor {
        write_anchor_start(w, anchor)?;
    } else {
        start_el(
            w,
            "wp:inline",
            &[
                ("distT", "0"),
                ("distB", "0"),
                ("distL", "0"),
                ("distR", "0"),
            ],
        )?;
    }
    write_empty(w, "wp:extent", &[("cx", &cx_s), ("cy", &cy_s)])?;
    write_empty(
        w,
        "wp:effectExtent",
        &[("l", "0"), ("t", "0"), ("r", "0"), ("b", "0")],
    )?;
    if let Some(anchor) = anchor {
        let tag = match anchor.wrap {
            PictureWrap::TopAndBottom => "wp:wrapTopAndBottom",
            PictureWrap::None => "wp:wrapNone",
        };
        write_empty(w, tag, &[])?;
    }
    write_empty(
        w,
        "wp:docPr",
        &[
            ("id", &doc_pr_id_s),
            ("name", &shape_name),
            ("descr", &img.descr),
        ],
    )?;
    start_el(w, "wp:cNvGraphicFramePr", &[])?;
    write_empty(
        w,
        "a:graphicFrameLocks",
        &[("xmlns:a", A_NS), ("noChangeAspect", "1")],
    )?;
    end_el(w, "wp:cNvGraphicFramePr")?;

    start_el(w, "a:graphic", &[("xmlns:a", A_NS)])?;
    start_el(
        w,
        "a:graphicData",
        &[(
            "uri",
            "http://schemas.openxmlformats.org/drawingml/2006/picture",
        )],
    )?;
    start_el(w, "pic:pic", &[("xmlns:pic", PIC_NS)])?;
    start_el(w, "pic:nvPicPr", &[])?;
    write_empty(
        w,
        "pic:cNvPr",
        &[
            ("id", &doc_pr_id_s),
            ("name", filename),
            ("descr", &img.descr),
        ],
    )?;
    write_empty(w, "pic:cNvPicPr", &[])?;
    end_el(w, "pic:nvPicPr")?;

    start_el(w, "pic:blipFill", &[])?;
    write_blip(w, rid, layout)?;
    start_el(w, "a:stretch", &[])?;
    write_empty(w, "a:fillRect", &[])?;
    end_el(w, "a:stretch")?;
    end_el(w, "pic:blipFill")?;

    start_el(w, "pic:spPr", &[])?;
    start_el(w, "a:xfrm", &[])?;
    write_empty(w, "a:off", &[("x", "0"), ("y", "0")])?;
    write_empty(w, "a:ext", &[("cx", &cx_s), ("cy", &cy_s)])?;
    end_el(w, "a:xfrm")?;
    start_el(w, "a:prstGeom", &[("prst", "rect")])?;
    write_empty(w, "a:avLst", &[])?;
    end_el(w, "a:prstGeom")?;
    if let Some(fill) = layout.and_then(|l| l.fill.as_deref()) {
        start_el(w, "a:solidFill", &[])?;
        write_empty(w, "a:srgbClr", &[("val", &fill[1..])])?;
        end_el(w, "a:solidFill")?;
    }
    end_el(w, "pic:spPr")?;

    end_el(w, "pic:pic")?;
    end_el(w, "a:graphicData")?;
    end_el(w, "a:graphic")?;
    end_el(
        w,
        if anchor.is_some() {
            "wp:anchor"
        } else {
            "wp:inline"
        },
    )?;
    end_el(w, "w:drawing")?;
    end_el(w, "w:r")?;
    w.get_mut().write_all(text_run).map_err(|e| e.to_string())?;
    end_el(w, "w:p")
}
