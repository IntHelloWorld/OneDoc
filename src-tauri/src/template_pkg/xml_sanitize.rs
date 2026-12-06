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
    matches!(local, "footnotePr" | "endnotePr" | "mailMerge")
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

enum BufferedFieldToken {
    Run(Vec<u8>),
    HyperlinkTag(Vec<u8>),
    Structural(Vec<u8>),
}

struct FieldFrame {
    tokens: Vec<BufferedFieldToken>,
    instr: String,
    seen_separate: bool,
}

fn flush_field_tokens(
    tokens: Vec<BufferedFieldToken>,
    strip_runs: bool,
    fld_stack: &mut [FieldFrame],
    out: &mut Vec<u8>,
) {
    for tok in tokens {
        match (strip_runs, tok) {
            (true, BufferedFieldToken::Run(_) | BufferedFieldToken::HyperlinkTag(_)) => {}
            (_, kept) => {
                if let Some(parent) = fld_stack.last_mut() {
                    parent.tokens.push(kept);
                } else {
                    match kept {
                        BufferedFieldToken::Run(b)
                        | BufferedFieldToken::HyperlinkTag(b)
                        | BufferedFieldToken::Structural(b) => out.extend_from_slice(&b),
                    }
                }
            }
        }
    }
}

pub(super) fn strip_fields_pass(
    xml: &str,
    ctx: &StorySanitizeContext<'_>,
    warnings: &mut Vec<String>,
    diags: &mut Vec<TemplateFieldDiagnostic>,
    diag_seen: &mut HashSet<(String, String, Option<String>)>,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();

    let mut run_buf: Option<Vec<u8>> = None;
    let mut fld_stack: Vec<FieldFrame> = Vec::new();
    let mut run_depth = 0usize;
    let mut in_instr_text = false;
    let mut cur_instr = String::new();
    let mut run_fld_kind: Option<String> = None;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if run_buf.is_none() && local == "r" {
                    run_depth = 1;
                    run_fld_kind = None;
                    cur_instr.clear();
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Start(e.to_owned()))?;
                    run_buf = Some(raw);
                } else if let Some(ref mut raw) = run_buf {
                    if local == "r" {
                        run_depth += 1;
                    } else if local == "instrText" {
                        in_instr_text = true;
                    } else if local == "fldChar" {
                        if let Some(ft) = attr_val(e, "w:fldCharType") {
                            run_fld_kind = Some(ft);
                        }
                    }
                    write_ev(raw, Event::Start(e.to_owned()))?;
                } else if let Some(top) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Start(e.to_owned()))?;
                    if local == "hyperlink" {
                        top.tokens.push(BufferedFieldToken::HyperlinkTag(raw));
                    } else {
                        top.tokens.push(BufferedFieldToken::Structural(raw));
                    }
                } else {
                    write_ev(&mut out, Event::Start(e.to_owned()))?;
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if let Some(ref mut raw) = run_buf {
                    if local == "fldChar" {
                        if let Some(ft) = attr_val(e, "w:fldCharType") {
                            run_fld_kind = Some(ft);
                        }
                    }
                    write_ev(raw, Event::Empty(e.to_owned()))?;
                } else if let Some(top) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Empty(e.to_owned()))?;
                    if local == "hyperlink" {
                        top.tokens.push(BufferedFieldToken::HyperlinkTag(raw));
                    } else {
                        top.tokens.push(BufferedFieldToken::Structural(raw));
                    }
                } else {
                    write_ev(&mut out, Event::Empty(e.to_owned()))?;
                }
            }
            Event::End(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if let Some(mut raw) = run_buf.take() {
                    write_ev(&mut raw, Event::End(e.to_owned()))?;
                    if local == "instrText" {
                        in_instr_text = false;
                    }
                    if local == "r" {
                        run_depth -= 1;
                    }
                    if run_depth == 0 {
                        match run_fld_kind.as_deref() {
                            Some("begin") => fld_stack.push(FieldFrame {
                                tokens: vec![BufferedFieldToken::Run(raw)],
                                instr: cur_instr.clone(),
                                seen_separate: false,
                            }),
                            Some("separate") => {
                                if let Some(top) = fld_stack.last_mut() {
                                    top.seen_separate = true;
                                    top.tokens.push(BufferedFieldToken::Run(raw));
                                } else {
                                    out.extend_from_slice(&raw);
                                }
                            }
                            Some("end") => {
                                if let Some(mut frame) = fld_stack.pop() {
                                    frame.tokens.push(BufferedFieldToken::Run(raw));
                                    let action = classify_field(&frame.instr, ctx);
                                    let strip = !matches!(action, FieldAction::Keep);
                                    match action {
                                        FieldAction::Dangerous => warnings.push(format!(
                                            "安全清理：已剥离危险 Word 域 ({})",
                                            frame.instr.trim()
                                        )),
                                        FieldAction::StaleToc => {
                                            warnings.push(format!(
                                                "固定区清理：已移除失效目录域 TOC ({})",
                                                ctx.part_name
                                            ));
                                            push_diag(
                                                diags,
                                                diag_seen,
                                                "stale_toc_detected",
                                                "warning",
                                                format!(
                                                    "已从 {} 移除失效 TOC 目录域及旧页码缓存",
                                                    ctx.part_name
                                                ),
                                                ctx.part_name,
                                                Some(frame.instr.trim().to_string()),
                                            );
                                        }
                                        FieldAction::StalePageRef => {
                                            warnings.push(format!(
                                                "固定区清理：已移除指向已移除/缺失书签的域 ({})",
                                                frame.instr.trim()
                                            ));
                                            push_diag(
                                                diags,
                                                diag_seen,
                                                "stale_pageref_detected",
                                                "warning",
                                                format!(
                                                    "已从 {} 移除指向缺失或已移除正文书签的交叉引用/页码域",
                                                    ctx.part_name
                                                ),
                                                ctx.part_name,
                                                Some(frame.instr.trim().to_string()),
                                            );
                                        }
                                        FieldAction::Keep => {}
                                    }
                                    flush_field_tokens(
                                        frame.tokens,
                                        strip,
                                        &mut fld_stack,
                                        &mut out,
                                    );
                                } else {
                                    out.extend_from_slice(&raw);
                                }
                            }
                            _ => {
                                if let Some(top) = fld_stack.last_mut() {
                                    top.tokens.push(BufferedFieldToken::Run(raw));
                                    if !top.seen_separate && !cur_instr.is_empty() {
                                        top.instr.push_str(&cur_instr);
                                    }
                                } else {
                                    out.extend_from_slice(&raw);
                                }
                            }
                        }
                    } else {
                        run_buf = Some(raw);
                    }
                } else if let Some(top) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::End(e.to_owned()))?;
                    if local == "hyperlink" {
                        top.tokens.push(BufferedFieldToken::HyperlinkTag(raw));
                    } else {
                        top.tokens.push(BufferedFieldToken::Structural(raw));
                    }
                } else {
                    write_ev(&mut out, Event::End(e.to_owned()))?;
                }
            }
            Event::Text(ref t) => {
                if in_instr_text {
                    cur_instr.push_str(&t.unescape().map_err(|e| format!("XML 解码失败: {e}"))?);
                }
                if let Some(ref mut raw) = run_buf {
                    write_ev(raw, Event::Text(t.to_owned()))?;
                } else if let Some(top) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Text(t.to_owned()))?;
                    top.tokens.push(BufferedFieldToken::Structural(raw));
                } else {
                    write_ev(&mut out, Event::Text(t.to_owned()))?;
                }
            }
            other => {
                if let Some(ref mut raw) = run_buf {
                    write_ev(raw, other.into_owned())?;
                } else if let Some(top) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, other.into_owned())?;
                    top.tokens.push(BufferedFieldToken::Structural(raw));
                } else {
                    write_ev(&mut out, other.into_owned())?;
                }
            }
        }
        buf.clear();
    }

    for frame in fld_stack {
        let strip = !matches!(classify_field(&frame.instr, ctx), FieldAction::Keep);
        for tok in frame.tokens {
            match (strip, tok) {
                (true, BufferedFieldToken::Run(_) | BufferedFieldToken::HyperlinkTag(_)) => {}
                (
                    _,
                    BufferedFieldToken::Run(b)
                    | BufferedFieldToken::HyperlinkTag(b)
                    | BufferedFieldToken::Structural(b),
                ) => out.extend_from_slice(&b),
            }
        }
    }
    if let Some(raw) = run_buf {
        out.extend_from_slice(&raw);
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
        strip_dangling_footnotes: false,
        strip_stale_fields: false,
        strip_wps_custom_data,
    };
    sanitize_story_xml(xml, &ctx, warnings, &mut diags)
}
