//! Explicit legacy rendering for Word documents whose pictures were laid out
//! by the VML engine. Build each shape from validated geometry and local media.
use crate::models::PictureLayout;
use crate::ooxml::spec::R_NS;
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use quick_xml::Writer;
use std::io::Cursor;

pub(super) const VML: &str = "urn:schemas-microsoft-com:vml";
pub(super) const OFFICE: &str = "urn:schemas-microsoft-com:office:office";
pub(super) const WRAP: &str = "urn:schemas-microsoft-com:office:word";

pub(super) fn points(emu: impl Into<f64>) -> String {
    let pt = format!("{:.6}", emu.into() / 12_700.);
    format!("{}pt", pt.trim_end_matches('0').trim_end_matches('.'))
}

fn flag(value: bool) -> &'static str {
    if value {
        "t"
    } else {
        "f"
    }
}

pub(super) fn write_picture(
    w: &mut Writer<Cursor<Vec<u8>>>,
    layout: &PictureLayout,
    rid: &str,
    alt: &str,
    id: usize,
) -> Result<(), String> {
    start_el(
        w,
        "w:pict",
        &[
            ("xmlns:v", VML),
            ("xmlns:o", OFFICE),
            ("xmlns:r", R_NS),
            ("xmlns:w10", WRAP),
        ],
    )?;
    let kind = format!("OneDocPictureType{id}");
    let shape = format!("OneDocPicture{id}");
    start_el(
        w,
        "v:shapetype",
        &[
            ("id", &kind),
            ("coordsize", "21600,21600"),
            ("o:spt", "75"),
            ("o:preferrelative", "t"),
            ("path", "m0,0l0,21600,21600,21600,21600,0xe"),
            ("filled", "f"),
            ("stroked", "f"),
        ],
    )?;
    // This lock makes Word apply the legacy picture scale to the original
    // raster. It does not replace either of the two authored dimensions.
    write_empty(w, "o:lock", &[("v:ext", "edit"), ("aspectratio", "t")])?;
    end_el(w, "v:shapetype")?;
    let kind_ref = format!("#{kind}");
    let size = format!(
        "width:{};height:{}",
        points(layout.width_emu),
        points(layout.height_emu)
    );
    let style = if let Some(a) = layout.anchor {
        format!("position:absolute;left:0;text-align:left;margin-left:{};margin-top:{};{size};z-index:{}",points(a.x_emu),points(a.y_emu),a.z_index)
    } else {
        format!("{size};mso-position-horizontal-relative:page;mso-position-vertical-relative:page")
    };
    let mut attrs = vec![
        ("id", shape.as_str()),
        ("type", kind_ref.as_str()),
        ("style", style.as_str()),
        ("alt", alt),
    ];
    if let Some(anchor) = layout.anchor {
        attrs.push(("o:preferrelative", "f"));
        if let Some(enabled) = anchor.allow_overlap {
            attrs.push(("o:allowoverlap", flag(enabled)));
        }
    }
    if let Some(color) = layout.fill.as_deref() {
        attrs.extend([("filled", "t"), ("fillcolor", color)]);
    }
    start_el(w, "v:shape", &attrs)?;
    let mut props = vec![("r:id", rid)];
    let mut edges = Vec::new();
    if let Some(c) = layout.crop {
        for (key, value) in [
            ("cropleft", c.left),
            ("croptop", c.top),
            ("cropright", c.right),
            ("cropbottom", c.bottom),
        ] {
            if let Some(n) = value {
                edges.push((key, format!("{n}f")));
            }
        }
    }
    props.extend(edges.iter().map(|(k, v)| (*k, v.as_str())));
    if let Some(gray) = layout.grayscale {
        props.push(("grayscale", flag(gray)));
    }
    if let Some(bw) = layout.bilevel {
        props.push(("bilevel", flag(bw)));
    }
    write_empty(w, "v:imagedata", &props)?;
    if layout.anchor.is_some() {
        write_empty(w, "w10:wrap", &[("type", "topAndBottom")])?;
    }
    end_el(w, "v:shape")?;
    end_el(w, "w:pict")
}
