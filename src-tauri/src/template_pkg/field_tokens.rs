use super::super::xml_sanitize::parse_field_instruction;
use super::{
    deterministic_fallback_key, is_onedoc_internal_prop, is_valid_ascii_field_key, AltBranch,
    AltScope, FieldScannerFrame, ScanRegistry,
};
use crate::common::xml::attr_val;
use crate::models::TemplateFieldLocation;
use quick_xml::events::BytesStart;

fn register_hit_in_alt(
    key: &str,
    raw_token: &str,
    alt_stack: &mut [AltScope],
    branch_stack: &[AltBranch],
) {
    if let (Some(scope), Some(branch)) = (alt_stack.last_mut(), branch_stack.last()) {
        match branch {
            AltBranch::Choice => {
                scope
                    .choice_tokens
                    .entry(key.to_string())
                    .or_insert_with(|| raw_token.to_string());
            }
            AltBranch::Fallback => {
                scope
                    .fallback_tokens
                    .entry(key.to_string())
                    .or_insert_with(|| raw_token.to_string());
            }
        }
    }
}

pub(super) fn close_alt_scope(scope: AltScope, part_name: &str, reg: &mut ScanRegistry) {
    let mut keys: Vec<String> = scope
        .choice_tokens
        .keys()
        .chain(scope.fallback_tokens.keys())
        .cloned()
        .collect();
    keys.sort();
    keys.dedup();

    for key in keys {
        let in_choice = scope.choice_tokens.get(&key);
        let in_fallback = scope.fallback_tokens.get(&key);
        match (in_choice, in_fallback) {
            (Some(_), Some(_)) => {
                if let Some(acc) = reg.fields.get_mut(&key) {
                    acc.covered_in_alt = true;
                }
            }
            (Some(tok), None) => {
                if let Some(acc) = reg.fields.get_mut(&key) {
                    acc.uncovered_in_alt = true;
                }
                reg.push_diag(
                    "unsupported_alt_branch",
                    "warning",
                    format!(
                        "字段 {tok} 仅存在于 {part_name} 的 AlternateContent Choice 分支，缺少 Fallback 同步覆盖"
                    ),
                    part_name,
                    Some(tok.clone()),
                );
            }
            (None, Some(tok)) => {
                if let Some(acc) = reg.fields.get_mut(&key) {
                    acc.uncovered_in_alt = true;
                }
                reg.push_diag(
                    "unsupported_alt_branch",
                    "warning",
                    format!(
                        "字段 {tok} 仅存在于 {part_name} 的 AlternateContent Fallback 分支，缺少 Choice 同步覆盖"
                    ),
                    part_name,
                    Some(tok.clone()),
                );
            }
            (None, None) => {}
        }
    }
}

fn find_next_brace_open(text: &str, from: usize) -> Option<(usize, usize, bool)> {
    let slice = &text[from..];
    for (idx, ch) in slice.char_indices() {
        if ch != '{' && ch != '｛' {
            continue;
        }
        let after_first = idx + ch.len_utf8();
        let Some(second) = slice[after_first..].chars().next() else {
            break;
        };
        if second == '{' || second == '｛' {
            let fullwidth = ch == '｛' || second == '｛';
            return Some((
                from + idx,
                from + after_first + second.len_utf8(),
                fullwidth,
            ));
        }
    }
    None
}

fn find_next_brace_close(text: &str, from: usize) -> Option<(usize, usize, bool)> {
    let slice = &text[from..];
    for (idx, ch) in slice.char_indices() {
        if ch != '}' && ch != '｝' {
            continue;
        }
        let after_first = idx + ch.len_utf8();
        let Some(second) = slice[after_first..].chars().next() else {
            break;
        };
        if second == '}' || second == '｝' {
            let fullwidth = ch == '｝' || second == '｝';
            return Some((
                from + idx,
                from + after_first + second.len_utf8(),
                fullwidth,
            ));
        }
    }
    None
}

pub(super) fn scan_flushed_text(
    text: &str,
    part_name: &str,
    location: TemplateFieldLocation,
    reg: &mut ScanRegistry,
    alt_stack: &mut [AltScope],
    branch_stack: &[AltBranch],
) {
    if text.is_empty() {
        return;
    }
    let mut cursor = 0usize;
    while let Some((open_start, inner_start, open_fw)) = find_next_brace_open(text, cursor) {
        let Some((close_start, close_end, close_fw)) = find_next_brace_close(text, inner_start)
        else {
            break;
        };
        let raw_token = &text[open_start..close_end];
        let inner = text[inner_start..close_start].trim();
        cursor = close_end;

        if inner.is_empty() {
            continue;
        }
        if open_fw || close_fw {
            reg.push_diag(
                "fullwidth_placeholder",
                "warning",
                format!("检测到全角花括号占位符 {raw_token}，请改为半角 {{{{key}}}}"),
                part_name,
                Some(raw_token.to_string()),
            );
            continue;
        }
        if inner == "body" {
            continue;
        }

        let (key, label) = if is_valid_ascii_field_key(inner) {
            (inner.to_string(), inner.to_string())
        } else if !inner.is_ascii() {
            let machine = deterministic_fallback_key("field", inner);
            reg.push_diag(
                "non_ascii_key",
                "warning",
                format!(
                    "检测到非 ASCII 字段键 {raw_token}；v1 将其映射为稳定机器键 \"{machine}\"（显示标签 \"{inner}\"）"
                ),
                part_name,
                Some(raw_token.to_string()),
            );
            (machine, inner.to_string())
        } else {
            let machine = deterministic_fallback_key("field", inner);
            reg.push_diag(
                "invalid_placeholder_key",
                "warning",
                format!(
                    "占位符 {raw_token} 不符合 ASCII 标识规范 [A-Za-z][A-Za-z0-9_.-]*，已映射为 \"{machine}\""
                ),
                part_name,
                Some(raw_token.to_string()),
            );
            (machine, inner.to_string())
        };

        let recorded_key = reg.record_field(key, label, "placeholder", true, location);
        register_hit_in_alt(&recorded_key, raw_token, alt_stack, branch_stack);
    }
}

pub(super) fn process_native_field_instr(
    instr: &str,
    part_name: &str,
    location: TemplateFieldLocation,
    reg: &mut ScanRegistry,
    alt_stack: &mut [AltScope],
    branch_stack: &[AltBranch],
) {
    let Some((cmd, arg)) = parse_field_instruction(instr) else {
        return;
    };
    let raw_tok = instr.trim().to_string();

    if cmd == "DOCPROPERTY" {
        let Some(prop_name) = arg else {
            return;
        };
        if is_onedoc_internal_prop(&prop_name) {
            return;
        }
        let (key, label) = if is_valid_ascii_field_key(&prop_name) {
            (prop_name.clone(), prop_name)
        } else if !prop_name.is_ascii() {
            let machine = deterministic_fallback_key("docprop", &prop_name);
            reg.push_diag(
                "non_ascii_key",
                "warning",
                format!(
                    "原生 DOCPROPERTY 使用非 ASCII 属性名 \"{prop_name}\"，已映射为稳定机器键 \"{machine}\""
                ),
                part_name,
                Some(raw_tok.clone()),
            );
            (machine, prop_name)
        } else {
            let machine = deterministic_fallback_key("docprop", &prop_name);
            (machine, prop_name)
        };
        let recorded = reg.record_field(key, label, "docproperty", false, location);
        register_hit_in_alt(&recorded, &raw_tok, alt_stack, branch_stack);
        return;
    }

    let core_label = match cmd.as_str() {
        "TITLE" => Some(("title", "Title")),
        "SUBJECT" => Some(("subject", "Subject")),
        "AUTHOR" => Some(("author", "Author")),
        "KEYWORDS" => Some(("keywords", "Keywords")),
        "COMMENTS" => Some(("comments", "Comments")),
        _ => None,
    };
    if let Some((key, label)) = core_label {
        let recorded = reg.record_field(
            key.to_string(),
            label.to_string(),
            "core_property",
            false,
            location,
        );
        register_hit_in_alt(&recorded, &raw_tok, alt_stack, branch_stack);
    }
}

pub(super) fn handle_fld_char_event(
    e: &BytesStart<'_>,
    part_name: &str,
    loc: TemplateFieldLocation,
    fld_frames: &mut Vec<FieldScannerFrame>,
    alt_stack: &mut [AltScope],
    branch_stack: &[AltBranch],
    reg: &mut ScanRegistry,
) {
    match attr_val(e, "w:fldCharType").as_deref() {
        Some("begin") => fld_frames.push(FieldScannerFrame {
            instr: String::new(),
            seen_separate: false,
        }),
        Some("separate") => {
            if let Some(top) = fld_frames.last_mut() {
                top.seen_separate = true;
            }
        }
        Some("end") => {
            if let Some(frame) = fld_frames.pop() {
                process_native_field_instr(
                    &frame.instr,
                    part_name,
                    loc,
                    reg,
                    alt_stack,
                    branch_stack,
                );
            }
        }
        _ => {}
    }
}
