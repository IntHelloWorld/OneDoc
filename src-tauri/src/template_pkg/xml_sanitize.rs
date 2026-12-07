use super::body_sanitize::{sanitize_story_xml, StorySanitizeContext};
use crate::common::xml::{attr_val, local_name_str};
use crate::models::TemplateFieldDiagnostic;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashSet;
use std::io::Cursor;

pub fn is_dangerous_field_instruction(instr: &str) -> bool {
    let trimmed = instr.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("file:") || trimmed.contains("\\\\") {
        return true;
    }
    let first_tok = trimmed
        .split(|c: char| c.is_whitespace() || c == '\\')
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        first_tok.as_str(),
        "dde"
            | "ddeauto"
            | "link"
            | "includepicture"
            | "includetext"
            | "import"
            | "rd"
            | "database"
    )
}

pub fn parse_field_instruction(instr: &str) -> Option<(String, Option<String>)> {
    let trimmed = instr.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.char_indices().peekable();
    let mut cmd_end = trimmed.len();
    while let Some(&(idx, ch)) = chars.peek() {
        if ch.is_whitespace() || ch == '\\' {
            cmd_end = idx;
            break;
        }
        chars.next();
    }
    let cmd = trimmed[..cmd_end].trim().to_ascii_uppercase();
    if cmd.is_empty() {
        return None;
    }

    let rest = trimmed[cmd_end..].trim_start();
    if rest.is_empty() || rest.starts_with('\\') {
        return Some((cmd, None));
    }

    let arg = if let Some(after_quote) = rest.strip_prefix('"') {
        let mut out = String::new();
        let mut it = after_quote.chars().peekable();
        while let Some(c) = it.next() {
            if c == '\\' {
                if let Some(&next_c) = it.peek() {
                    if next_c == '"' || next_c == '\\' {
                        out.push(next_c);
                        it.next();
                        continue;
                    }
                }
            }
            if c == '"' {
                break;
            }
            out.push(c);
        }
        let cleaned = out.trim().to_string();
        if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        }
    } else {
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '\\')
            .unwrap_or(rest.len());
        let tok = rest[..end].trim().to_string();
        if tok.is_empty() {
            None
        } else {
            Some(tok)
        }
    };

    Some((cmd, arg))
}

pub(super) fn is_unsafe_link_target(target: &str) -> bool {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("file:")
        || lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("mhtml:")
        || trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
}

pub(super) fn should_skip_subtree_tag(local: &str) -> bool {
    matches!(
        local,
        "vbaProject"
            | "object"
            | "control"
            | "altChunk"
            | "subDoc"
            | "oleObject"
            | "ocx"
            | "del"
            | "moveFrom"
            | "comment"
            | "commentRangeStart"
            | "commentRangeEnd"
            | "commentReference"
            | "rPrChange"
            | "pPrChange"
            | "sectPrChange"
            | "tblPrChange"
            | "trPrChange"
            | "tcPrChange"
            | "moveFromRangeStart"
            | "moveFromRangeEnd"
            | "moveToRangeStart"
            | "moveToRangeEnd"
            | "customXmlDelRangeStart"
            | "customXmlDelRangeEnd"
            | "customXmlInsRangeStart"
            | "customXmlInsRangeEnd"
            | "attachedTemplate"
    )
}

pub(super) fn should_skip_settings_subtree_tag(local: &str) -> bool {
    matches!(local, "footnotePr" | "endnotePr" | "mailMerge" | "docVars")
}

pub(super) fn is_wps_alternate_choice(e: &BytesStart<'_>) -> bool {
    if local_name_str(e.name().as_ref()) != "Choice" {
        return false;
    }
    attr_val(e, "Requires")
        .map(|req| req.to_ascii_lowercase().contains("wpscustomdata"))
        .unwrap_or(false)
}

fn collect_attrs_impl(
    e: &BytesStart<'_>,
    drop_wps_ns: bool,
    unescape: bool,
) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref()).to_string();
        let v = if unescape {
            attr.unescape_value()
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).to_string())
        } else {
            String::from_utf8_lossy(&attr.value).to_string()
        };
        if drop_wps_ns && k == "xmlns:wpsCustomData" {
            continue;
        }
        if drop_wps_ns && k.eq_ignore_ascii_case("mc:Ignorable") {
            let filtered: Vec<&str> = v
                .split_whitespace()
                .filter(|tok| *tok != "wpsCustomData")
                .collect();
            if !filtered.is_empty() {
                attrs.push((k, filtered.join(" ")));
            }
            continue;
        }
        attrs.push((k, v));
    }
    attrs
}

pub(super) fn collect_attrs(e: &BytesStart<'_>, drop_wps_ns: bool) -> Vec<(String, String)> {
    collect_attrs_impl(e, drop_wps_ns, false)
}

pub(super) fn collect_unescaped_attrs(
    e: &BytesStart<'_>,
    drop_wps_ns: bool,
) -> Vec<(String, String)> {
    collect_attrs_impl(e, drop_wps_ns, true)
}

pub(super) enum FieldAction {
    Keep,
    Dangerous,
    StaleToc,
    StalePageRef,
}

pub(super) fn classify_field(instr: &str, ctx: &StorySanitizeContext<'_>) -> FieldAction {
    if is_dangerous_field_instruction(instr) {
        return FieldAction::Dangerous;
    }
    if !ctx.strip_stale_fields {
        return FieldAction::Keep;
    }
    let Some((cmd, arg)) = parse_field_instruction(instr) else {
        return FieldAction::Keep;
    };
    if cmd == "TOC" {
        return FieldAction::StaleToc;
    }
    if cmd == "REF" || cmd == "PAGEREF" {
        let stale = match arg.as_deref() {
            Some(target) => {
                ctx.removed_body_bookmarks.contains(target)
                    || !ctx.surviving_bookmarks.contains(target)
            }
            None => true,
        };
        if stale {
            return FieldAction::StalePageRef;
        }
    }
    FieldAction::Keep
}

pub(super) fn push_diag(
    diags: &mut Vec<TemplateFieldDiagnostic>,
    seen: &mut HashSet<(String, String, Option<String>)>,
    code: &str,
    severity: &str,
    message: String,
    part: &str,
    raw_token: Option<String>,
) {
    let key = (code.to_string(), part.to_string(), raw_token.clone());
    if seen.insert(key) {
        diags.push(TemplateFieldDiagnostic {
            severity: severity.to_string(),
            code: code.to_string(),
            message,
            part: Some(part.to_string()),
            raw_token,
        });
    }
}

pub(super) fn handle_fld_simple_action(
    action: FieldAction,
    instr: &str,
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) {
    match action {
        FieldAction::Dangerous => warnings.push(format!(
            "安全清理：已剥离危险 fldSimple 域 ({})",
            instr.trim()
        )),
        FieldAction::StaleToc => {
            warnings.push(format!(
                "固定区清理：已移除失效 fldSimple 目录域 TOC ({})",
                ctx.part_name
            ));
            push_diag(
                diags,
                diag_seen,
                "stale_toc_detected",
                "warning",
                format!("已从 {} 移除失效 TOC 目录域", ctx.part_name),
                ctx.part_name,
                Some(instr.trim().to_string()),
            );
        }
        FieldAction::StalePageRef => {
            warnings.push(format!(
                "固定区清理：已移除失效 fldSimple 引用域 ({})",
                instr.trim()
            ));
            push_diag(
                diags,
                diag_seen,
                "stale_pageref_detected",
                "warning",
                format!("已从 {} 移除失效 REF/PAGEREF 域", ctx.part_name),
                ctx.part_name,
                Some(instr.trim().to_string()),
            );
        }
        FieldAction::Keep => {}
    }
}

pub(super) fn write_ev(dst: &mut Vec<u8>, ev: Event<'_>) -> Result<(), String> {
    let mut w = Writer::new(Cursor::new(Vec::new()));
    w.write_event(ev)
        .map_err(|e| format!("XML 写入失败: {e}"))?;
    dst.extend_from_slice(&w.into_inner().into_inner());
    Ok(())
}

#[path = "xml_sanitize_fields.rs"]
mod field_pass;
pub(super) use field_pass::strip_fields_pass;

fn is_vanish_enabled(e: &BytesStart<'_>) -> bool {
    match attr_val(e, "w:val") {
        None => true,
        Some(raw) => {
            let v = raw.trim();
            !v.eq_ignore_ascii_case("0")
                && !v.eq_ignore_ascii_case("false")
                && !v.eq_ignore_ascii_case("off")
        }
    }
}

fn is_single_pure_placeholder_token(text: &str) -> bool {
    let trimmed = text.trim();
    let Some(after_open) = trimmed.strip_prefix("{{") else {
        return false;
    };
    let Some(inner) = after_open.strip_suffix("}}") else {
        return false;
    };
    !inner.contains("{{") && !inner.contains("}}") && !inner.trim().is_empty()
}

struct VanishRunFrame {
    raw_buf: Vec<u8>,
    elem_depth: usize,
    rpr_depth: usize,
    has_vanish: bool,
    has_field_marker: bool,
    has_media_or_object: bool,
    has_t: bool,
    in_t: bool,
    text_buf: String,
}

fn should_drop_vanish_run(frame: &VanishRunFrame) -> bool {
    if !frame.has_vanish || frame.has_field_marker || frame.has_media_or_object {
        return false;
    }
    if frame.has_t
        && (frame.text_buf.chars().all(char::is_whitespace)
            || is_single_pure_placeholder_token(&frame.text_buf))
    {
        return false;
    }
    true
}

fn emit_vanish_stripped_notice(
    ctx: &StorySanitizeContext<'_>,
    emitted_warning: &mut bool,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) {
    if !*emitted_warning {
        warnings.push(format!(
            "安全清理：已从 {} 剥离隐藏文字 (w:vanish)",
            ctx.part_name
        ));
        *emitted_warning = true;
    }
    push_diag(
        diags,
        diag_seen,
        "hidden_vanish_stripped",
        "warning",
        format!("已从 {} 剥离隐藏文字 (w:vanish)", ctx.part_name),
        ctx.part_name,
        None,
    );
}

pub(super) fn strip_hidden_vanish_pass(
    xml: &str,
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut run_stack: Vec<VanishRunFrame> = Vec::new();
    let mut emitted_warning = false;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if local == "r" {
                    let mut raw_buf = Vec::new();
                    write_ev(&mut raw_buf, Event::Start(e.to_owned()))?;
                    run_stack.push(VanishRunFrame {
                        raw_buf,
                        elem_depth: 1,
                        rpr_depth: 0,
                        has_vanish: false,
                        has_field_marker: false,
                        has_media_or_object: false,
                        has_t: false,
                        in_t: false,
                        text_buf: String::new(),
                    });
                } else if let Some(top) = run_stack.last_mut() {
                    if top.elem_depth == 1 && local == "rPr" {
                        top.rpr_depth = 1;
                    } else if top.rpr_depth > 0 {
                        if top.rpr_depth == 1 && local == "vanish" {
                            top.has_vanish = is_vanish_enabled(e);
                        }
                        top.rpr_depth += 1;
                    } else {
                        match local.as_str() {
                            "fldChar" | "instrText" => top.has_field_marker = true,
                            "drawing" | "pict" | "object" => top.has_media_or_object = true,
                            "t" => {
                                top.has_t = true;
                                top.in_t = true;
                            }
                            _ => {}
                        }
                    }
                    top.elem_depth += 1;
                    write_ev(&mut top.raw_buf, Event::Start(e.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Start(e.to_owned()))?;
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if let Some(top) = run_stack.last_mut() {
                    if top.rpr_depth == 1 && local == "vanish" {
                        top.has_vanish = is_vanish_enabled(e);
                    } else if top.rpr_depth == 0 {
                        match local.as_str() {
                            "fldChar" | "instrText" => top.has_field_marker = true,
                            "drawing" | "pict" | "object" => top.has_media_or_object = true,
                            "t" => top.has_t = true,
                            _ => {}
                        }
                    }
                    write_ev(&mut top.raw_buf, Event::Empty(e.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Empty(e.to_owned()))?;
                }
            }
            Event::End(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if let Some(top) = run_stack.last_mut() {
                    write_ev(&mut top.raw_buf, Event::End(e.to_owned()))?;
                    if top.rpr_depth > 0 {
                        top.rpr_depth -= 1;
                    }
                    if local == "t" && top.in_t {
                        top.in_t = false;
                    }
                    top.elem_depth -= 1;
                    if top.elem_depth == 0 {
                        let frame = run_stack.pop().unwrap();
                        if should_drop_vanish_run(&frame) {
                            emit_vanish_stripped_notice(
                                ctx,
                                &mut emitted_warning,
                                warnings,
                                diags,
                                diag_seen,
                            );
                        } else if let Some(parent) = run_stack.last_mut() {
                            parent.raw_buf.extend_from_slice(&frame.raw_buf);
                        } else {
                            out.extend_from_slice(&frame.raw_buf);
                        }
                    }
                } else {
                    write_ev(&mut out, Event::End(e.to_owned()))?;
                }
            }
            Event::Text(ref t) => {
                if let Some(top) = run_stack.last_mut() {
                    if top.in_t {
                        let decoded = t.unescape().map_err(|e| format!("XML 解码失败: {e}"))?;
                        top.text_buf.push_str(&decoded);
                    }
                    write_ev(&mut top.raw_buf, Event::Text(t.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Text(t.to_owned()))?;
                }
            }
            Event::CData(ref c) => {
                if let Some(top) = run_stack.last_mut() {
                    if top.in_t {
                        top.text_buf.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                    write_ev(&mut top.raw_buf, Event::CData(c.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::CData(c.to_owned()))?;
                }
            }
            other => {
                if let Some(top) = run_stack.last_mut() {
                    write_ev(&mut top.raw_buf, other.into_owned())?;
                } else {
                    write_ev(&mut out, other.into_owned())?;
                }
            }
        }
        buf.clear();
    }

    while let Some(frame) = run_stack.pop() {
        if should_drop_vanish_run(&frame) {
            emit_vanish_stripped_notice(ctx, &mut emitted_warning, warnings, diags, diag_seen);
        } else if let Some(parent) = run_stack.last_mut() {
            parent.raw_buf.extend_from_slice(&frame.raw_buf);
        } else {
            out.extend_from_slice(&frame.raw_buf);
        }
    }

    String::from_utf8(out).map_err(|e| format!("模板 XML UTF-8 编码错误: {e}"))
}

/// Sanitizes an arbitrary WordprocessingML XML part (`styles.xml`, `settings.xml`, `numbering.xml`,
/// `theme*.xml`, `header*`, `footer*`, or extracted `sectPr`).
pub fn sanitize_ooxml_xml(
    xml: &str,
    unsafe_rids: &HashSet<String>,
    strip_wps_custom_data: bool,
    warnings: &mut Vec<String>,
) -> Result<String, String> {
    let empty = HashSet::new();
    let mut diags = Vec::new();
    let ctx = StorySanitizeContext {
        part_name: if strip_wps_custom_data {
            "word/settings.xml"
        } else {
            "ooxml_part"
        },
        is_fragment: false,
        root_xmlns: &[],
        unsafe_rids,
        smartart_rids: &empty,
        surviving_bookmarks: &empty,
        removed_body_bookmarks: &empty,
        prunable_bookmark_ids: &empty,
        strip_dangling_footnotes: false,
        strip_stale_fields: false,
        strip_wps_custom_data,
        strip_hidden_vanish: false,
    };
    sanitize_story_xml(xml, &ctx, warnings, &mut diags)
}
