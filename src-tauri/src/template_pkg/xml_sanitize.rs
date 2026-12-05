use crate::common::xml::{attr_val, local_name_str};
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashSet;
use std::io::Cursor;

enum BufferedFieldToken {
    Run(Vec<u8>),
    Structural(Vec<u8>),
}

#[derive(Debug, Clone)]
enum ElemAction {
    Emit,
    SkipSubtree,
    UnwrapTag,
}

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

fn is_unsafe_link_target(target: &str) -> bool {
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

fn should_skip_subtree_tag(local: &str) -> bool {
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

fn should_skip_settings_subtree_tag(local: &str) -> bool {
    matches!(local, "footnotePr" | "endnotePr" | "mailMerge")
}

fn is_wps_alternate_choice(e: &BytesStart<'_>) -> bool {
    if local_name_str(e.name().as_ref()) != "Choice" {
        return false;
    }
    attr_val(e, "Requires")
        .map(|req| req.to_ascii_lowercase().contains("wpscustomdata"))
        .unwrap_or(false)
}

pub(super) fn collect_attrs(e: &BytesStart<'_>, drop_wps_ns: bool) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref()).to_string();
        let v = String::from_utf8_lossy(&attr.value).to_string();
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

fn start_with_attrs(name: &[u8], attrs: &[(String, String)]) -> BytesStart<'static> {
    let tag = String::from_utf8_lossy(name).to_string();
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((k.as_str(), v.as_str()));
    }
    el
}

fn references_unsafe_rid(e: &BytesStart<'_>, unsafe_rids: &HashSet<String>) -> bool {
    if unsafe_rids.is_empty() {
        return false;
    }
    for attr_name in ["r:id", "r:embed", "r:link", "o:relid"] {
        if let Some(val) = attr_val(e, attr_name) {
            if unsafe_rids.contains(&val) {
                return true;
            }
        }
    }
    false
}

fn write_ev(dst: &mut Vec<u8>, ev: Event<'_>) -> Result<(), String> {
    let mut w = Writer::new(Cursor::new(Vec::new()));
    w.write_event(ev)
        .map_err(|e| format!("XML 写入失败: {e}"))?;
    dst.extend_from_slice(&w.into_inner().into_inner());
    Ok(())
}

fn flush_field_tokens(
    tokens: Vec<BufferedFieldToken>,
    instr: &str,
    dangerous: bool,
    fld_stack: &mut [(Vec<BufferedFieldToken>, String)],
    out: &mut Vec<u8>,
) {
    for tok in tokens {
        match (dangerous, tok) {
            (true, BufferedFieldToken::Run(_)) => {}
            (_, kept) => {
                if let Some((parent_tokens, parent_instr)) = fld_stack.last_mut() {
                    if !dangerous && !instr.is_empty() {
                        parent_instr.push_str(instr);
                    }
                    parent_tokens.push(kept);
                } else {
                    match kept {
                        BufferedFieldToken::Run(bytes) | BufferedFieldToken::Structural(bytes) => {
                            out.extend_from_slice(&bytes);
                        }
                    }
                }
            }
        }
    }
}

/// Strips dangerous complex Word fields (`DDE`, `DDEAUTO`, `LINK`, `INCLUDEPICTURE`,
/// `INCLUDETEXT`, `file:`, `\\` UNC) cleanly from `<w:r>` complex field sequences while
/// preserving non-`<w:r>` structural elements across paragraph boundaries.
fn strip_dangerous_complex_fields(xml: &str, warnings: &mut Vec<String>) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();

    let mut run_buf: Option<Vec<u8>> = None;
    let mut fld_stack: Vec<(Vec<BufferedFieldToken>, String)> = Vec::new();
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
                } else if let Some((ref mut runs, _)) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Start(e.to_owned()))?;
                    runs.push(BufferedFieldToken::Structural(raw));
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
                } else if let Some((ref mut runs, _)) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Empty(e.to_owned()))?;
                    runs.push(BufferedFieldToken::Structural(raw));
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
                            Some("begin") => {
                                fld_stack
                                    .push((vec![BufferedFieldToken::Run(raw)], cur_instr.clone()));
                            }
                            Some("end") => {
                                if let Some((mut runs, instr)) = fld_stack.pop() {
                                    runs.push(BufferedFieldToken::Run(raw));
                                    let dangerous = is_dangerous_field_instruction(&instr);
                                    if dangerous {
                                        warnings.push(format!(
                                            "安全清理：已剥离危险 Word 域 ({})",
                                            instr.trim()
                                        ));
                                    }
                                    flush_field_tokens(
                                        runs,
                                        &instr,
                                        dangerous,
                                        &mut fld_stack,
                                        &mut out,
                                    );
                                } else {
                                    out.extend_from_slice(&raw);
                                }
                            }
                            _ => {
                                if let Some((ref mut runs, ref mut instr)) = fld_stack.last_mut() {
                                    runs.push(BufferedFieldToken::Run(raw));
                                    if !cur_instr.is_empty() {
                                        instr.push(' ');
                                        instr.push_str(&cur_instr);
                                    }
                                } else {
                                    out.extend_from_slice(&raw);
                                }
                            }
                        }
                    } else {
                        run_buf = Some(raw);
                    }
                } else if let Some((ref mut runs, _)) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::End(e.to_owned()))?;
                    runs.push(BufferedFieldToken::Structural(raw));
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
                } else if let Some((ref mut runs, _)) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, Event::Text(t.to_owned()))?;
                    runs.push(BufferedFieldToken::Structural(raw));
                } else {
                    write_ev(&mut out, Event::Text(t.to_owned()))?;
                }
            }
            other => {
                if let Some(ref mut raw) = run_buf {
                    write_ev(raw, other.into_owned())?;
                } else if let Some((ref mut runs, _)) = fld_stack.last_mut() {
                    let mut raw = Vec::new();
                    write_ev(&mut raw, other.into_owned())?;
                    runs.push(BufferedFieldToken::Structural(raw));
                } else {
                    write_ev(&mut out, other.into_owned())?;
                }
            }
        }
        buf.clear();
    }

    for (runs, instr) in fld_stack {
        let dangerous = is_dangerous_field_instruction(&instr);
        for tok in runs {
            match (dangerous, tok) {
                (true, BufferedFieldToken::Run(_)) => {}
                (_, BufferedFieldToken::Run(b) | BufferedFieldToken::Structural(b)) => {
                    out.extend_from_slice(&b);
                }
            }
        }
    }
    if let Some(raw) = run_buf {
        out.extend_from_slice(&raw);
    }

    String::from_utf8(out).map_err(|e| format!("模板 XML UTF-8 编码错误: {e}"))
}

fn strip_containers_referencing_unsafe_rids(
    xml: &str,
    unsafe_rids: &HashSet<String>,
) -> Result<String, String> {
    if unsafe_rids.is_empty() {
        return Ok(xml.to_string());
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut container_depth = 0usize;
    let mut container_buf: Vec<u8> = Vec::new();
    let mut container_has_unsafe = false;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if container_depth == 0 && matches!(local.as_str(), "drawing" | "pict") {
                    container_depth = 1;
                    container_buf.clear();
                    container_has_unsafe = references_unsafe_rid(e, unsafe_rids);
                    write_ev(&mut container_buf, Event::Start(e.to_owned()))?;
                } else if container_depth > 0 {
                    container_depth += 1;
                    if references_unsafe_rid(e, unsafe_rids) {
                        container_has_unsafe = true;
                    }
                    write_ev(&mut container_buf, Event::Start(e.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Start(e.to_owned()))?;
                }
            }
            Event::Empty(ref e) => {
                if container_depth > 0 {
                    if references_unsafe_rid(e, unsafe_rids) {
                        container_has_unsafe = true;
                    }
                    write_ev(&mut container_buf, Event::Empty(e.to_owned()))?;
                } else {
                    write_ev(&mut out, Event::Empty(e.to_owned()))?;
                }
            }
            Event::End(ref e) => {
                if container_depth > 0 {
                    write_ev(&mut container_buf, Event::End(e.to_owned()))?;
                    container_depth -= 1;
                    if container_depth == 0 {
                        if !container_has_unsafe {
                            out.extend_from_slice(&container_buf);
                        }
                        container_buf.clear();
                    }
                } else {
                    write_ev(&mut out, Event::End(e.to_owned()))?;
                }
            }
            other => {
                if container_depth > 0 {
                    write_ev(&mut container_buf, other.into_owned())?;
                } else {
                    write_ev(&mut out, other.into_owned())?;
                }
            }
        }
        buf.clear();
    }

    if !container_buf.is_empty() && !container_has_unsafe {
        out.extend_from_slice(&container_buf);
    }
    String::from_utf8(out).map_err(|e| format!("模板 XML UTF-8 编码错误: {e}"))
}

/// Sanitizes an arbitrary WordprocessingML XML part (`header*`, `footer*`, `styles.xml`,
/// `settings.xml`, `numbering.xml`, or extracted `sectPr`).
/// When `strip_wps_custom_data` is true (`word/settings.xml`), also strips dangling
/// `settings.xml`-only `footnotePr`, `endnotePr`, and `mailMerge` elements whose target parts
/// (`footnotes.xml`, `endnotes.xml`, external mail-merge sources) are not retained.
pub fn sanitize_ooxml_xml(
    xml: &str,
    unsafe_rids: &HashSet<String>,
    strip_wps_custom_data: bool,
    warnings: &mut Vec<String>,
) -> Result<String, String> {
    let field_clean = strip_dangerous_complex_fields(xml, warnings)?;
    let media_clean = strip_containers_referencing_unsafe_rids(&field_clean, unsafe_rids)?;
    let mut reader = Reader::from_str(&media_clean);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut stack: Vec<ElemAction> = Vec::new();
    let mut skip_depth = 0usize;

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("模板 XML 校验失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                if skip_depth > 0 {
                    skip_depth += 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if should_skip_subtree_tag(&local)
                    || (strip_wps_custom_data
                        && (is_wps_alternate_choice(e) || should_skip_settings_subtree_tag(&local)))
                {
                    skip_depth = 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                if local == "fldSimple" {
                    let instr = attr_val(e, "w:instr").unwrap_or_default();
                    if is_dangerous_field_instruction(&instr) {
                        warnings.push(format!(
                            "安全清理：已剥离危险 fldSimple 域 ({})",
                            instr.trim()
                        ));
                        skip_depth = 1;
                        stack.push(ElemAction::SkipSubtree);
                        buf.clear();
                        continue;
                    }
                }
                if matches!(local.as_str(), "drawing" | "pict" | "blip" | "imagedata")
                    && references_unsafe_rid(e, unsafe_rids)
                {
                    skip_depth = 1;
                    stack.push(ElemAction::SkipSubtree);
                    buf.clear();
                    continue;
                }
                if local == "ins"
                    || (local == "hyperlink"
                        && (references_unsafe_rid(e, unsafe_rids)
                            || attr_val(e, "w:anchor")
                                .as_deref()
                                .is_some_and(is_unsafe_link_target)))
                    || (strip_wps_custom_data
                        && matches!(local.as_str(), "AlternateContent" | "Fallback"))
                {
                    stack.push(ElemAction::UnwrapTag);
                    buf.clear();
                    continue;
                }

                stack.push(ElemAction::Emit);
                let attrs = collect_attrs(e, strip_wps_custom_data);
                let clean_el = start_with_attrs(e.name().as_ref(), &attrs);
                writer
                    .write_event(Event::Start(clean_el))
                    .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
            }
            Event::Empty(ref e) => {
                if skip_depth > 0 {
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if should_skip_subtree_tag(&local)
                    || (strip_wps_custom_data
                        && (is_wps_alternate_choice(e) || should_skip_settings_subtree_tag(&local)))
                {
                    buf.clear();
                    continue;
                }
                if local == "fldSimple" {
                    let instr = attr_val(e, "w:instr").unwrap_or_default();
                    if is_dangerous_field_instruction(&instr) {
                        warnings.push(format!(
                            "安全清理：已剥离危险 fldSimple 域 ({})",
                            instr.trim()
                        ));
                        buf.clear();
                        continue;
                    }
                }
                if matches!(local.as_str(), "blip" | "imagedata" | "drawing" | "pict")
                    && references_unsafe_rid(e, unsafe_rids)
                {
                    buf.clear();
                    continue;
                }
                let attrs = collect_attrs(e, strip_wps_custom_data);
                let clean_el = start_with_attrs(e.name().as_ref(), &attrs);
                writer
                    .write_event(Event::Empty(clean_el))
                    .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
            }
            Event::End(ref e) => {
                let action = stack.pop().unwrap_or(ElemAction::Emit);
                match action {
                    ElemAction::SkipSubtree => {
                        skip_depth = skip_depth.saturating_sub(1);
                    }
                    ElemAction::UnwrapTag => {}
                    ElemAction::Emit => {
                        let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                        writer
                            .write_event(Event::End(BytesEnd::new(tag)))
                            .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                    }
                }
            }
            Event::Text(ref t) => {
                if skip_depth == 0 {
                    writer
                        .write_event(Event::Text(t.to_owned()))
                        .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                }
            }
            Event::CData(ref c) => {
                if skip_depth == 0 {
                    writer
                        .write_event(Event::CData(c.to_owned()))
                        .map_err(|err| format!("写入清理后 XML 失败: {err}"))?;
                }
            }
            Event::Decl(_) => {
                writer
                    .write_event(Event::Text(BytesText::from_escaped(
                        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
                    )))
                    .map_err(|err| format!("写入 XML 声明失败: {err}"))?;
            }
            Event::Comment(_) | Event::PI(_) | Event::DocType(_) => {}
        }
        buf.clear();
    }

    String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("清理后 XML 非合法 UTF-8: {e}"))
}
