use super::{run_typography::present, table_layout::present_record, validate_layout_id, DocBlock};
use serde::de::{value::MapAccessDeserializer, Error, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

mod placement;
pub use placement::PicturePlacementStyle;

const MAX_EMU: u32 = 20_116_800;

// Use one spelling for ODXML, JSON and Word. Only a string may select
// an enum variant, never a JSON object like {"column": null}.
macro_rules! picture_enum {
    ($name:ident, $($variant:ident => $wire:literal),+) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
        pub enum $name {
            $(#[serde(rename = $wire)] $variant),+
        }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $wire),+ }
            }
        }

        impl std::str::FromStr for $name {
            type Err = &'static str;

            fn from_str(value: &str) -> Result<Self, Self::Err> {
                match value {
                    $($wire => Ok(Self::$variant),)+
                    _ => Err(concat!("图片定位选项无效：", stringify!($name))),
                }
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                String::deserialize(d)?.parse().map_err(D::Error::custom)
            }
        }
    };
}

picture_enum!(PictureHorizontal, Column => "column", Margin => "margin", Page => "page");
picture_enum!(PictureVertical, Paragraph => "paragraph", Margin => "margin", Page => "page");
picture_enum!(PictureWrap, TopAndBottom => "topAndBottom", None => "none");

/// Crops are fractions of the original raster in units of 1/65536.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PictureCrop {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub left: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub top: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub right: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bottom: Option<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PictureAnchor {
    pub x_emu: i32,
    pub y_emu: i32,
    pub horizontal: PictureHorizontal,
    pub vertical: PictureVertical,
    pub wrap: PictureWrap,
    pub z_index: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub allow_overlap: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub behind_text: Option<bool>,
}

/// Explicit display extent after crop. Without an anchor, the drawing is inline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct PictureLayout {
    pub width_emu: u32,
    pub height_emu: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub crop: Option<PictureCrop>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub grayscale: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub bilevel: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub fill: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_record"
    )]
    pub anchor: Option<PictureAnchor>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub snap_to_grid: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub legacy_vml: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub paragraph_layout_ref: Option<String>,
    /// Literal text following the anchor in its host paragraph.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub text: Option<String>,
}

impl Serialize for PictureLayout {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.validate().map_err(serde::ser::Error::custom)?;
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for PictureLayout {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct NamedProperties;
        impl<'de> Visitor<'de> for NamedProperties {
            type Value = PictureLayout;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a picture layout object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                let layout = PictureLayout::deserialize(MapAccessDeserializer::new(map))?;
                layout.validate().map_err(A::Error::custom)?;
                Ok(layout)
            }
        }
        d.deserialize_map(NamedProperties)
    }
}

impl PictureLayout {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=MAX_EMU).contains(&self.width_emu) || !(1..=MAX_EMU).contains(&self.height_emu) {
            return Err(format!("图片宽高应为 1 至 {MAX_EMU} EMU"));
        }
        if let Some(crop) = self.crop {
            let empty = |a: Option<u16>, b: Option<u16>| {
                a.unwrap_or(0).checked_add(b.unwrap_or(0)).is_none()
            };
            if crop == PictureCrop::default()
                || empty(crop.left, crop.right)
                || empty(crop.top, crop.bottom)
            {
                return Err("图片裁剪需指定至少一条边，并保留可见区域".into());
            }
        }
        if let Some(fill) = &self.fill {
            if fill.len() != 7
                || !fill.starts_with('#')
                || !fill[1..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("图片填充色应为 #RRGGBB".into());
            }
        }
        if let Some(anchor) = self.anchor {
            if anchor.x_emu.unsigned_abs() > MAX_EMU || anchor.y_emu.unsigned_abs() > MAX_EMU {
                return Err(format!("图片偏移量应为 -{MAX_EMU} 至 {MAX_EMU} EMU"));
            }
            if anchor.z_index > i32::MAX as u32 {
                return Err("图片层级应为 0 至 2147483647".into());
            }
            if self.legacy_vml == Some(true)
                && (anchor.horizontal != PictureHorizontal::Column
                    || anchor.vertical != PictureVertical::Paragraph
                    || anchor.wrap != PictureWrap::TopAndBottom)
            {
                return Err("旧版图片仅支持相对栏与段落的上下环绕".into());
            }
            if anchor.behind_text == Some(true) && anchor.wrap != PictureWrap::None {
                return Err("衬于文字下方的图片必须禁用环绕".into());
            }
        }
        if let Some(id) = &self.paragraph_layout_ref {
            validate_layout_id(id)?;
        }
        if let Some(text) = &self.text {
            if self.anchor.is_none()
                || !(1..=32_768).contains(&text.chars().count())
                || text.chars().any(|c| {
                    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}')
                })
            {
                return Err("浮动图片的同段文字需为 1 至 32768 个字符的单行文本".into());
            }
        }
        Ok(())
    }
}

impl DocBlock {
    pub(super) fn check_picture_width(&self) -> Result<(), String> {
        if matches!(
            self,
            Self::Image {
                width_mm: Some(_),
                layout: Some(_),
                ..
            }
        ) {
            return Err("图片不能同时指定 widthMm 和精确版式".into());
        }
        Ok(())
    }

    pub(crate) fn validate_picture_layout(&self) -> Result<(), String> {
        if let Self::Image {
            layout: Some(layout),
            ..
        } = self
        {
            self.check_picture_width()?;
            layout.validate()?;
        }
        Ok(())
    }
}

pub(crate) fn validate_picture_layouts(blocks: &[DocBlock]) -> Result<(), String> {
    blocks
        .iter()
        .try_for_each(DocBlock::validate_picture_layout)
}
