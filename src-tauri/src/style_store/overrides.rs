use super::validation::validate_style_profile;
use crate::models::StyleProfile;
use std::borrow::Cow;
use std::collections::BTreeMap;

pub(super) fn decode_json_pointer(pointer: &str) -> Result<Vec<String>, String> {
    if !pointer.starts_with('/') || pointer.len() <= 1 {
        return Err(format!("非法 JSON Pointer 路径: {pointer}"));
    }
    let mut tokens = Vec::new();
    for raw in pointer[1..].split('/') {
        let mut decoded = String::with_capacity(raw.len());
        let mut chars = raw.chars();
        while let Some(ch) = chars.next() {
            if ch == '~' {
                match chars.next() {
                    Some('1') => decoded.push('/'),
                    Some('0') => decoded.push('~'),
                    _ => return Err(format!("非法 JSON Pointer 转义序列: {pointer}")),
                }
            } else {
                decoded.push(ch);
            }
        }
        tokens.push(decoded);
    }
    Ok(tokens)
}

pub(super) fn is_known_optional_style_pointer(tokens: &[String]) -> bool {
    match tokens.len() {
        1 => matches!(
            tokens[0].as_str(),
            "schemaVersion"
                | "headingLayouts"
                | "tableLayouts"
                | "paragraphLayouts"
                | "picturePlacement"
        ),
        2 => {
            (tokens[0] == "page"
                && matches!(
                    tokens[1].as_str(),
                    "docGridType"
                        | "docGridLinePitchPt"
                        | "docGridCharSpacePt"
                        | "headerDistanceMm"
                        | "footerDistanceMm"
                        | "gutterMm"
                ))
                || (tokens[0] == "headerFooter"
                    && matches!(
                        tokens[1].as_str(),
                        "differentFirstPage"
                            | "differentOddEven"
                            | "evenHeaderText"
                            | "firstPageHeaderText"
                            | "firstPageFooterText"
                            | "evenFooterAlign"
                            | "evenPageNumberAlign"
                            | "pageNumberSizePt"
                            | "pageNumberFont"
                    ))
                || (tokens[0] == "numbering"
                    && matches!(
                        tokens[1].as_str(),
                        "schemeId" | "suffix" | "unnumberedTitles" | "exportMode"
                    ))
        }
        3 => {
            tokens[0] == "typography"
                && matches!(
                    tokens[1].as_str(),
                    "title"
                        | "subtitle"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "h4"
                        | "body"
                        | "quote"
                        | "caption"
                        | "tableHeader"
                        | "tableCell"
                )
                && matches!(
                    tokens[2].as_str(),
                    "keepWithNext" | "borderBottom" | "backgroundColor"
                )
        }
        _ => false,
    }
}

// Replace layout collections and picture placement atomically before
// checking references, independent of ordinary style warnings on .od save.
pub(crate) fn resolve_layout_overrides<'a>(
    base: &'a StyleProfile,
    overrides: &BTreeMap<String, serde_json::Value>,
) -> Result<Cow<'a, StyleProfile>, String> {
    let mut profile = Cow::Borrowed(base);
    if let Some(value) = overrides.get("/headingLayouts") {
        profile.to_mut().heading_layouts = Some(
            serde_json::from_value(value.clone()).map_err(|e| format!("标题版式覆写无效：{e}"))?,
        );
    }
    if let Some(value) = overrides.get("/tableLayouts") {
        profile.to_mut().table_layouts = crate::models::parse_table_layout_override(value)?;
    }
    if let Some(value) = overrides.get("/paragraphLayouts") {
        let layouts: Vec<_> =
            serde_json::from_value(value.clone()).map_err(|e| format!("段落版式覆写无效：{e}"))?;
        // [] clears the override target. Profiles represent absence by omission.
        profile.to_mut().paragraph_layouts = (!layouts.is_empty()).then_some(layouts);
    }
    if let Some(value) = overrides.get("/picturePlacement") {
        profile.to_mut().picture_placement = Some(
            serde_json::from_value(value.clone()).map_err(|e| format!("图片版式覆写无效：{e}"))?,
        );
    }
    if matches!(profile, Cow::Owned(_)) {
        // Never let a replacement hide malformed base definitions. A missing
        // cross-reference, however, can be repaired by the replacement itself.
        base.validate_layout_collections()?;
    }
    profile.validate_layouts()?;
    Ok(profile)
}

pub fn apply_style_overrides(
    base: &StyleProfile,
    overrides: &BTreeMap<String, serde_json::Value>,
) -> Result<(StyleProfile, Vec<String>), String> {
    if overrides.is_empty() {
        validate_style_profile(base)?;
        return Ok((base.clone(), Vec::new()));
    }

    let effective_layouts = resolve_layout_overrides(base, overrides)?;
    let mut root = serde_json::to_value(effective_layouts.as_ref())
        .map_err(|e| format!("序列化基准样式失败: {e}"))?;
    let mut warnings = Vec::new();

    for (pointer, val) in overrides {
        let tokens = match decode_json_pointer(pointer) {
            Ok(t) => t,
            Err(msg) => {
                warnings.push(format!("忽略非法样式覆写路径 ({msg})"));
                continue;
            }
        };

        if matches!(
            pointer.as_str(),
            "/headingLayouts" | "/tableLayouts" | "/paragraphLayouts" | "/picturePlacement"
        ) {
            continue;
        }
        if tokens[0] == "picturePlacement" {
            warnings.push(format!("图片版式只支持整体覆写: {pointer}"));
            continue;
        }
        let (parents, leaf) = tokens.split_at(tokens.len() - 1);
        let leaf_key = &leaf[0];

        let mut cursor: Option<&mut serde_json::Value> = Some(&mut root);
        for seg in parents {
            cursor = cursor
                .and_then(|v| v.as_object_mut())
                .and_then(|map| map.get_mut(seg));
        }

        let Some(map) = cursor.and_then(|v| v.as_object_mut()) else {
            warnings.push(format!("忽略孤儿样式覆写路径（父节点不存在）: {pointer}"));
            continue;
        };

        if map.contains_key(leaf_key) {
            // Whole-value replacement (including arrays)
            map.insert(leaf_key.clone(), val.clone());
        } else if is_known_optional_style_pointer(&tokens) {
            if !val.is_null() {
                map.insert(leaf_key.clone(), val.clone());
            }
        } else {
            warnings.push(format!("忽略孤儿样式覆写路径（字段不存在）: {pointer}"));
        }
    }

    let effective: StyleProfile = serde_json::from_value(root)
        .map_err(|e| format!("合并样式覆写失败，字段值类型不合法: {e}"))?;
    validate_style_profile(&effective)?;
    Ok((effective, warnings))
}
