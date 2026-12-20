use super::{present, DocBlock, PictureLayout};
use crate::models::StyleProfile;
use serde::de::{value::MapAccessDeserializer, Error, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

/// Reusable picture geometry contains no source bytes, caption or anchor prose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct PicturePlacementStyle {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub align: Option<String>,
    pub layout: PictureLayout,
}

impl Serialize for PicturePlacementStyle {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.validate_shape().map_err(serde::ser::Error::custom)?;
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for PicturePlacementStyle {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Placement;
        impl<'de> Visitor<'de> for Placement {
            type Value = PicturePlacementStyle;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a picture placement object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                let value = PicturePlacementStyle::deserialize(MapAccessDeserializer::new(map))?;
                value.validate_shape().map_err(A::Error::custom)?;
                Ok(value)
            }
        }
        d.deserialize_map(Placement)
    }
}

impl PicturePlacementStyle {
    fn validate_shape(&self) -> Result<(), String> {
        if !matches!(
            self.align.as_deref(),
            None | Some("left" | "center" | "right")
        ) {
            return Err("图片版式仅支持居左、居中或居右".into());
        }
        if self.layout.text.is_some() || self.layout.legacy_vml.is_some() {
            return Err("可复用图片版式不能包含同段文字或旧版图片设置".into());
        }
        self.layout.validate()
    }

    pub(crate) fn validate(&self, profile: &StyleProfile) -> Result<(), String> {
        self.validate_shape()?;
        if let Some(id) = &self.layout.paragraph_layout_ref {
            profile.paragraph_layout(id)?;
        }
        Ok(())
    }

    /// Apply only after all placement and destination checks have succeeded.
    pub(crate) fn place(&self, block: &mut DocBlock, profile: &StyleProfile) -> Result<(), String> {
        self.validate(profile)?;
        block.validate_picture_layout()?;
        let DocBlock::Image {
            align,
            layout,
            width_mm,
            ..
        } = block
        else {
            return Err("请选择一张图片".into());
        };
        if layout.as_ref().is_some_and(|old| old.legacy_vml.is_some()) {
            return Err("旧版图片不能更换为此版式".into());
        }
        let mut next = self.layout.clone();
        if let Some(old) = layout.as_ref() {
            if old.text.is_some() && next.anchor.is_none() {
                return Err("嵌入式版式无法保留浮动图片的同段文字".into());
            }
            next.text.clone_from(&old.text);
        }
        next.validate()?;
        if align == &self.align && layout.as_deref() == Some(&next) {
            return Err("当前图片已使用此版式".into());
        }
        *layout = Some(Box::new(next));
        *width_mm = None;
        align.clone_from(&self.align);
        Ok(())
    }
}
