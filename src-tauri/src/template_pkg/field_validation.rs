use super::super::field_markers::{
    is_valid_ascii_field_key, marker_spans, preserve_placeholder_labels,
};
use super::super::fixed_zone_para::{
    count_non_overlapping_before, InternalParaRecord, ParaSegment,
};
use crate::models::{
    FixedZoneFieldAction as Action, FixedZoneFieldLabel, FixedZoneFieldRewriteOp, TemplateFieldDef,
};
use std::collections::HashSet;

fn validate_key(key: &str) -> Result<(), String> {
    if !is_valid_ascii_field_key(key) || key == "body" {
        return Err(format!(
            "字段键 `{key}` 不合法：仅允许 [A-Za-z][A-Za-z0-9_.-]* 且不能使用保留键 `body`"
        ));
    }
    Ok(())
}

fn invalid_text(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
}

pub(super) fn apply_labels(
    fields: &mut [TemplateFieldDef],
    base: &[TemplateFieldDef],
    labels: &[FixedZoneFieldLabel],
) -> Result<(), String> {
    preserve_placeholder_labels(fields, base);
    let mut seen = HashSet::new();
    for item in labels {
        validate_key(&item.field_key)?;
        if !seen.insert(&item.field_key) {
            return Err(format!("同一字段键 `{}` 只能设置一个名称", item.field_key));
        }
        if item.label.trim().is_empty() || invalid_text(&item.label) {
            return Err("填写项名称不能为空或含控制字符".into());
        }
        let field = fields
            .iter_mut()
            .find(|f| f.key == item.field_key && f.source_kind == "placeholder")
            .ok_or_else(|| {
                format!(
                    "未找到可更名的填写项 `{}`，请重新核对固定区",
                    item.field_key
                )
            })?;
        field.label = item.label.trim().to_string();
    }
    Ok(())
}

pub(super) fn validate_operation(op: &FixedZoneFieldRewriteOp) -> Result<(), String> {
    validate_key(&op.field_key)?;
    let action = op.action.unwrap_or(Action::Mark);
    match (action, op.replacement_text.as_deref()) {
        (Action::Replace, None) => {
            return Err("移除已保存的填写项时必须明确指定替换文字或留空".into())
        }
        (Action::Replace, Some(text)) => {
            if invalid_text(text)
                || marker_spans(text).next().is_some()
                || ["{{", "}}", "｛｛", "｝｝"]
                    .iter()
                    .any(|s| text.contains(s))
            {
                return Err("替换文字不能含控制字符或字段占位符".into());
            }
        }
        (_, Some(_)) => return Err("仅移除已保存的填写项时允许指定替换文字".into()),
        (_, None) => {}
    }
    if action == Action::InsertCell {
        if op.char_start != 0
            || op.char_end != 0
            || !op.expected_selected_text.is_empty()
            || op.occurrence_index != 0
        {
            return Err("空单元格只允许在段首明确插入一个填写项".into());
        }
    } else if op.char_start >= op.char_end || op.expected_selected_text.is_empty() {
        return Err("字段改写选区为空或字符范围无效".to_string());
    }
    Ok(())
}

/// Concatenation itself can create a marker. For example, replacing the
/// first of two adjacent placeholders with "{" damages the next key.
pub(super) fn validate_marker_boundaries(
    text: &str,
    edits: &[super::ByteRewrite<'_>],
) -> Result<(), String> {
    let mut projected = String::new();
    let mut expected = Vec::new();
    let mut append = |piece: &str| {
        let offset = projected.len();
        expected.extend(
            marker_spans(piece).map(|(range, _, _)| offset + range.start..offset + range.end),
        );
        projected.push_str(piece);
    };
    let mut cursor = 0;
    for edit in edits {
        append(&text[cursor..edit.b_start]);
        append(edit.token);
        cursor = edit.b_end;
    }
    append(&text[cursor..]);
    if marker_spans(&projected)
        .map(|(range, _, _)| range)
        .ne(expected)
    {
        return Err("替换会改变相邻字段的占位符边界，请重新选择或修改替换文字".into());
    }
    Ok(())
}

pub(super) fn validate_op_in_record(
    rec: &InternalParaRecord,
    op: &FixedZoneFieldRewriteOp,
) -> Result<(), String> {
    let action = op.action.unwrap_or(Action::Mark);
    if action == Action::InsertCell {
        return if rec.insertable_cell {
            Ok(())
        } else {
            Err("此处不是可写的空单元格，请选择单元格中的原文或合并区域的起始单元格".into())
        };
    }

    let (start, end) = (op.char_start, op.char_end);
    let (byte_start, byte_end) = super::char_range_to_byte_range(&rec.text, start, end)?;
    if rec.text[byte_start..byte_end] != op.expected_selected_text {
        return Err(format!(
            "段落 #{} 选区内容已变化，请刷新后重试",
            rec.para_index + 1
        ));
    }
    let actual_occ = count_non_overlapping_before(&rec.text, &op.expected_selected_text, start);
    if actual_occ != op.occurrence_index {
        return Err(format!(
            "段落 #{} 重复文字位置不一致，请重新选择或刷新列表",
            rec.para_index + 1
        ));
    }
    if let Some(lock) = rec
        .locked_spans
        .iter()
        .find(|s| s.char_start < end && s.char_end > start)
    {
        if lock.kind == super::super::rebindable_title::KIND
            && op.action == Some(Action::Mark)
            && lock.char_start == start
            && lock.char_end == end
        {
            if op.field_key.eq_ignore_ascii_case("title") {
                return Err("请为此处的独立填写项指定与 Word 标题属性不同的字段键".into());
            }
            return Ok(());
        }
        return Err(format!(
            "选区包含受保护的{}（{}），不支持跨区自动改写，请仅选择纯文本范围或使用「在 Word 中微调固定区」",
            lock.label, lock.kind
        ));
    }

    let token = rec
        .existing_tokens
        .iter()
        .find(|tok| tok.char_start < end && tok.char_end > start);
    match action {
        Action::Mark | Action::InsertCell => {
            if token.is_some() {
                return Err("选区与已保存的字段占位符重叠，请从填写项列表更改或移除原字段".into());
            }
        }
        Action::Rename | Action::Replace => {
            let token = token
                .filter(|t| t.char_start == start && t.char_end == end)
                .ok_or("请完整选中一个已保存的字段占位符")?;
            if action == Action::Replace && token.field_key != op.field_key {
                return Err("要移除的字段键与原占位符不一致，请刷新后重试".into());
            }
        }
    }

    let in_single_slice = rec.segments.iter().any(|seg| match seg {
        ParaSegment::EditableSlice {
            char_start,
            char_end,
            ..
        } => *char_start <= start && end <= *char_end,
        _ => false,
    });
    if !in_single_slice {
        return Err(
            "选区跨越了非文本屏障或受保护结构（域/超链接/换行/表格边界），不支持自动改写，请使用「在 Word 中微调固定区」".to_string(),
        );
    }
    Ok(())
}
