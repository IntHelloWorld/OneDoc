use super::{DocBlock, StyleProfile};
use serde::{de::Error, Deserialize, Deserializer, Serialize};
use std::collections::HashSet;

const MAX_LAYOUTS: usize = 64;
const MAX_TWIPS: u16 = 31_680;

/// Named paragraph deltas for one heading level. Omission means inheritance,
/// including when another attribute on the same Word element is overridden.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HeadingLayout {
    pub id: String,
    pub name: String,
    pub level: u8,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after_twips: Option<u16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub left_twips: Option<i16>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub hanging_twips: Option<u16>,
}

// Omitted properties use serde's default. A present property must be typed.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

pub(super) fn deserialize_layout_ref<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    let id = String::deserialize(d)?;
    validate_layout_id(&id).map_err(D::Error::custom)?;
    Ok(Some(id))
}

pub(super) fn deserialize_layouts<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<HeadingLayout>>, D::Error> {
    let layouts = Vec::deserialize(d)?;
    validate_heading_layouts(&layouts).map_err(D::Error::custom)?;
    Ok(Some(layouts))
}

pub(crate) fn validate_layout_id(id: &str) -> Result<(), String> {
    if !(1..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err("标题版式 ID 需为 1 至 64 个英文字母、数字、下划线或连字符".into());
    }
    Ok(())
}

pub(crate) fn validate_heading_layouts(layouts: &[HeadingLayout]) -> Result<(), String> {
    if layouts.len() > MAX_LAYOUTS {
        return Err(format!("标题版式最多允许 {MAX_LAYOUTS} 项"));
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for layout in layouts {
        validate_layout_id(&layout.id)?;
        if !ids.insert(&layout.id) {
            return Err(format!("标题版式 ID 重复：{}", layout.id));
        }
        if !(1..=4).contains(&layout.level) {
            return Err("标题版式级别应为 1 至 4".into());
        }
        let name = layout.name.as_str();
        if name != name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            || !(1..=64).contains(&name.chars().count())
            || name.chars().any(char::is_control)
        {
            return Err("标题版式名称需为 1 至 64 个字符，不能含控制字符或首尾空白".into());
        }
        if !names.insert((layout.level, name)) {
            return Err(format!("同级标题版式重名：{name}"));
        }
        let values = [
            layout.before_twips,
            layout.after_twips,
            layout.left_twips.map(i16::unsigned_abs),
            layout.hanging_twips,
        ];
        if values.iter().all(Option::is_none) {
            return Err(format!("标题版式「{name}」至少需设置一个段距或缩进"));
        }
        if values.into_iter().flatten().any(|twips| twips > MAX_TWIPS) {
            return Err(format!("标题版式「{name}」的段距或缩进超出范围"));
        }
    }
    Ok(())
}

pub(crate) fn resolve_heading_layout<'a>(
    layouts: &'a [HeadingLayout],
    level: u8,
    id: &str,
) -> Result<&'a HeadingLayout, String> {
    validate_layout_id(id)?;
    let layout = layouts
        .iter()
        .find(|l| l.id == id)
        .ok_or_else(|| format!("找不到标题版式「{id}」，请选择其他版式或恢复继承"))?;
    if level != layout.level {
        return Err(format!(
            "标题版式「{}」仅适用于 {} 级标题",
            layout.name, layout.level
        ));
    }
    Ok(layout)
}

pub(crate) fn validate_heading_references(
    layouts: &[HeadingLayout],
    blocks: &[DocBlock],
) -> Result<(), String> {
    for block in blocks {
        if let DocBlock::Heading {
            level,
            layout_ref: Some(id),
            ..
        } = block
        {
            resolve_heading_layout(layouts, *level, id)?;
        }
    }
    Ok(())
}

impl StyleProfile {
    pub(crate) fn layouts(&self) -> &[HeadingLayout] {
        self.heading_layouts.as_deref().unwrap_or_default()
    }
}
