use super::BUILTIN_STYLE_IDS;
use crate::common::crypto::{canonical_json_string, sha256_hex};
use crate::common::fs_io::is_windows_reserved_name;
use crate::models::{StyleProfile, TextStyleSpec};

pub fn compute_style_hash(profile: &StyleProfile) -> String {
    let val = serde_json::to_value(profile).unwrap_or(serde_json::Value::Null);
    let canonical = canonical_json_string(&val);
    sha256_hex(canonical.as_bytes())
}

pub fn is_builtin_style_id(id: &str) -> bool {
    BUILTIN_STYLE_IDS.contains(&id)
}

pub fn validate_style_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("样式模板 ID 不能为空且长度不得超过 128 个字符".to_string());
    }
    if id.contains("..") || id.contains('/') || id.contains('\\') || id.contains('\0') {
        return Err("样式模板 ID 包含非法路径字符".to_string());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("样式模板 ID 仅允许包含字母、数字、连字符 (-) 和下划线 (_)".to_string());
    }
    if is_windows_reserved_name(id) {
        return Err("样式模板 ID 不能使用系统保留文件名".to_string());
    }
    Ok(id)
}

pub(super) fn sanitize_legacy_style_id(raw: &str) -> Option<String> {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() || trimmed.len() > 128 || is_windows_reserved_name(&trimmed) {
        None
    } else {
        Some(trimmed)
    }
}

fn validate_text_spec(label: &str, spec: &TextStyleSpec) -> Result<(), String> {
    if !spec.size_pt.is_finite() || spec.size_pt <= 0.0 {
        return Err(format!("样式校验失败：{label}字号必须大于 0pt"));
    }
    if !spec.line_spacing_value.is_finite() || spec.line_spacing_value <= 0.0 {
        return Err(format!("样式校验失败：{label}行距必须大于 0"));
    }
    if !spec.space_before_pt.is_finite()
        || spec.space_before_pt < 0.0
        || !spec.space_after_pt.is_finite()
        || spec.space_after_pt < 0.0
    {
        return Err(format!("样式校验失败：{label}段前段后间距不能为负数"));
    }
    if !spec.first_line_indent_chars.is_finite() || spec.first_line_indent_chars < 0.0 {
        return Err(format!("样式校验失败：{label}首行缩进不能为负数"));
    }
    Ok(())
}

pub fn validate_style_profile(profile: &StyleProfile) -> Result<(), String> {
    let p = &profile.page;
    if !p.width_mm.is_finite() || p.width_mm <= 0.0 {
        return Err("样式校验失败：纸张宽度必须大于 0mm".to_string());
    }
    if !p.height_mm.is_finite() || p.height_mm <= 0.0 {
        return Err("样式校验失败：纸张高度必须大于 0mm".to_string());
    }
    if !p.margin_left_mm.is_finite()
        || p.margin_left_mm < 0.0
        || !p.margin_right_mm.is_finite()
        || p.margin_right_mm < 0.0
        || !p.margin_top_mm.is_finite()
        || p.margin_top_mm < 0.0
        || !p.margin_bottom_mm.is_finite()
        || p.margin_bottom_mm < 0.0
    {
        return Err("样式校验失败：页边距不能为负数或非法数值".to_string());
    }
    if p.margin_left_mm + p.margin_right_mm >= p.width_mm {
        return Err(format!(
            "样式校验失败：左右页边距之和 ({}mm) 必须小于纸张宽度 ({}mm)",
            p.margin_left_mm + p.margin_right_mm,
            p.width_mm
        ));
    }
    if p.margin_top_mm + p.margin_bottom_mm >= p.height_mm {
        return Err(format!(
            "样式校验失败：上下页边距之和 ({}mm) 必须小于纸张高度 ({}mm)",
            p.margin_top_mm + p.margin_bottom_mm,
            p.height_mm
        ));
    }
    if let Some(ref grid_type) = p.doc_grid_type {
        if !matches!(grid_type.as_str(), "none" | "lines" | "linesAndChars") {
            return Err(format!("样式校验失败：不支持的文档网格类型 ({grid_type})"));
        }
    }
    if let Some(pitch) = p.doc_grid_line_pitch_pt {
        if !pitch.is_finite() || pitch <= 0.0 {
            return Err("样式校验失败：文档网格行跨度必须大于 0pt".to_string());
        }
    }
    if let Some(char_space) = p.doc_grid_char_space_pt {
        if !char_space.is_finite() || char_space < 0.0 {
            return Err("样式校验失败：文档网格字符跨度不能为负数或非法数值".to_string());
        }
    }
    if let Some(hdr_dist) = p.header_distance_mm {
        if !hdr_dist.is_finite() || hdr_dist < 0.0 || hdr_dist >= p.height_mm {
            return Err("样式校验失败：页眉距边界必须在 [0, 纸张高度) 范围内".to_string());
        }
    }
    if let Some(ftr_dist) = p.footer_distance_mm {
        if !ftr_dist.is_finite() || ftr_dist < 0.0 || ftr_dist >= p.height_mm {
            return Err("样式校验失败：页脚距边界必须在 [0, 纸张高度) 范围内".to_string());
        }
    }
    if let Some(gutter) = p.gutter_mm {
        if !gutter.is_finite() || gutter < 0.0 {
            return Err("样式校验失败：装订线宽度不能为负数或非法数值".to_string());
        }
        if p.margin_left_mm + p.margin_right_mm + gutter >= p.width_mm {
            return Err(format!(
                "样式校验失败：左右页边距与装订线之和 ({}mm) 必须小于纸张宽度 ({}mm)",
                p.margin_left_mm + p.margin_right_mm + gutter,
                p.width_mm
            ));
        }
    }
    if let Some(pn_size) = profile.header_footer.page_number_size_pt {
        if !pn_size.is_finite() || pn_size <= 0.0 {
            return Err("样式校验失败：页码字号必须大于 0pt".to_string());
        }
    }

    let t = &profile.typography;
    validate_text_spec("主标题", &t.title)?;
    validate_text_spec("副标题", &t.subtitle)?;
    validate_text_spec("一级标题", &t.h1)?;
    validate_text_spec("二级标题", &t.h2)?;
    validate_text_spec("三级标题", &t.h3)?;
    validate_text_spec("四级标题", &t.h4)?;
    validate_text_spec("正文", &t.body)?;
    validate_text_spec("引用", &t.quote)?;
    validate_text_spec("题注", &t.caption)?;
    validate_text_spec("表头", &t.table_header)?;
    validate_text_spec("表格单元格", &t.table_cell)?;

    if !profile.table.cell_padding_pt.is_finite() || profile.table.cell_padding_pt < 0.0 {
        return Err("样式校验失败：表格单元格内边距不能为负数".to_string());
    }

    Ok(())
}
