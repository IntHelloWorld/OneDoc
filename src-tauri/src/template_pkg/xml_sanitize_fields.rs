use super::super::body_sanitize::StorySanitizeContext;
use super::{classify_field, push_diag, write_ev, FieldAction};
use crate::common::xml::{attr_val, local_name_str};
use crate::models::TemplateFieldDiagnostic;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashSet;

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

pub(in super::super) fn strip_fields_pass(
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
