use crate::common::xml::escape_xml_attr;
use crate::models::{PictureAnchor, PictureCrop, PictureLayout};
use std::collections::{HashMap, HashSet};
use std::fmt::{Display, Write};
use std::str::FromStr;

const LAYOUT_KEYS: &[&str] = &[
    "data-width-emu",
    "data-height-emu",
    "data-crop-left",
    "data-crop-top",
    "data-crop-right",
    "data-crop-bottom",
    "data-grayscale",
    "data-bilevel",
    "data-picture-fill",
    "data-picture-snap",
    "data-legacy-vml",
    "data-paragraph-layout-ref",
];

const ANCHOR_KEYS: &[&str] = &[
    "data-x-emu",
    "data-y-emu",
    "data-relative-x",
    "data-relative-y",
    "data-wrap",
    "data-z-index",
    "data-allow-overlap",
    "data-behind-text",
    "data-anchor-text",
];

pub(super) fn picture_key(name: &str) -> Option<&'static str> {
    LAYOUT_KEYS
        .iter()
        .chain(ANCHOR_KEYS)
        .copied()
        .find(|key| name.eq_ignore_ascii_case(key))
}

type Attributes = HashMap<String, String>;

pub(super) fn has_layout(attrs: &Attributes) -> bool {
    LAYOUT_KEYS
        .iter()
        .chain(ANCHOR_KEYS)
        .any(|&key| attrs.contains_key(key))
}

pub(super) fn check_attributes(attrs: &Attributes) -> Result<(), String> {
    let mut names = HashSet::new();
    for key in attrs.keys() {
        if key.eq_ignore_ascii_case("data-width-mm") {
            return Err("图片不能同时指定 data-width-mm 和精确版式".into());
        }
        if !names.insert(key.to_ascii_lowercase()) {
            return Err(format!("图片属性 {key} 重复"));
        }
    }
    Ok(())
}

// The integer parsers accept a leading '+', which ODXML does not.
fn optional<T: FromStr>(attrs: &Attributes, key: &str) -> Result<Option<T>, String> {
    attrs
        .get(key)
        .map(|s| {
            if s.starts_with('+') {
                return Err(format!("图片属性 {key} 不能带加号"));
            }
            s.parse().map_err(|_| format!("图片属性 {key} 无效"))
        })
        .transpose()
}

fn required<T: FromStr>(attrs: &Attributes, key: &str) -> Result<T, String> {
    optional(attrs, key)?.ok_or_else(|| format!("图片缺少属性 {key}"))
}

pub(super) fn parse_layout(attrs: &Attributes) -> Result<Option<Box<PictureLayout>>, String> {
    if !has_layout(attrs) {
        return Ok(None);
    }
    check_attributes(attrs)?;
    let crop = PictureCrop {
        left: optional(attrs, "data-crop-left")?,
        top: optional(attrs, "data-crop-top")?,
        right: optional(attrs, "data-crop-right")?,
        bottom: optional(attrs, "data-crop-bottom")?,
    };
    let anchor = if ANCHOR_KEYS.iter().any(|&key| attrs.contains_key(key)) {
        Some(PictureAnchor {
            x_emu: required(attrs, "data-x-emu")?,
            y_emu: required(attrs, "data-y-emu")?,
            horizontal: required(attrs, "data-relative-x")?,
            vertical: required(attrs, "data-relative-y")?,
            wrap: required(attrs, "data-wrap")?,
            z_index: required(attrs, "data-z-index")?,
            allow_overlap: optional(attrs, "data-allow-overlap")?,
            behind_text: optional(attrs, "data-behind-text")?,
        })
    } else {
        None
    };
    let layout = PictureLayout {
        width_emu: required(attrs, "data-width-emu")?,
        height_emu: required(attrs, "data-height-emu")?,
        crop: (crop != PictureCrop::default()).then_some(crop),
        grayscale: optional(attrs, "data-grayscale")?,
        bilevel: optional(attrs, "data-bilevel")?,
        fill: attrs.get("data-picture-fill").cloned(),
        anchor,
        snap_to_grid: optional(attrs, "data-picture-snap")?,
        legacy_vml: optional(attrs, "data-legacy-vml")?,
        paragraph_layout_ref: attrs.get("data-paragraph-layout-ref").cloned(),
        text: attrs.get("data-anchor-text").cloned(),
    };
    layout.validate()?;
    Ok(Some(Box::new(layout)))
}

fn attr(out: &mut String, name: &str, value: Option<impl Display>) {
    if let Some(v) = value {
        write!(out, " {name}=\"{v}\"").unwrap();
    }
}

/// Free text is escaped. The other string values have a restricted alphabet
/// checked by the model before writing.
pub(super) fn write_layout(out: &mut String, layout: &PictureLayout) {
    attr(out, "data-width-emu", Some(layout.width_emu));
    attr(out, "data-height-emu", Some(layout.height_emu));
    if let Some(crop) = layout.crop {
        attr(out, "data-crop-left", crop.left);
        attr(out, "data-crop-top", crop.top);
        attr(out, "data-crop-right", crop.right);
        attr(out, "data-crop-bottom", crop.bottom);
    }
    attr(out, "data-grayscale", layout.grayscale);
    attr(out, "data-bilevel", layout.bilevel);
    attr(out, "data-picture-fill", layout.fill.as_deref());
    if let Some(anchor) = layout.anchor {
        attr(out, "data-x-emu", Some(anchor.x_emu));
        attr(out, "data-y-emu", Some(anchor.y_emu));
        attr(out, "data-relative-x", Some(anchor.horizontal.as_str()));
        attr(out, "data-relative-y", Some(anchor.vertical.as_str()));
        attr(out, "data-wrap", Some(anchor.wrap.as_str()));
        attr(out, "data-z-index", Some(anchor.z_index));
        attr(out, "data-allow-overlap", anchor.allow_overlap);
        attr(out, "data-behind-text", anchor.behind_text);
    }
    attr(out, "data-picture-snap", layout.snap_to_grid);
    attr(out, "data-legacy-vml", layout.legacy_vml);
    attr(
        out,
        "data-paragraph-layout-ref",
        layout.paragraph_layout_ref.as_deref(),
    );
    attr(
        out,
        "data-anchor-text",
        layout.text.as_deref().map(escape_xml_attr),
    );
}
