use crate::common::xml::{attr_val, local_name_bytes as local_name};
use quick_xml::events::Event;
use quick_xml::Reader;

pub(super) fn scan_paragraph_spans(doc_xml: &str) -> Result<Vec<(usize, usize)>, String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut spans = Vec::new();
    let mut in_p = false;
    let mut p_rel_depth: usize = 0;
    let mut p_start: usize = 0;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event()
            .map_err(|e| format!("解析 word/document.xml 失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        match ev {
            Event::Start(ref e) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if !in_p && local == b"p" {
                    in_p = true;
                    p_rel_depth = 1;
                    p_start = pos_before;
                } else if in_p {
                    p_rel_depth += 1;
                }
            }
            Event::Empty(ref e) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if !in_p && local == b"p" {
                    spans.push((pos_before, pos_after));
                }
            }
            Event::End(ref e) => {
                let name = e.name();
                let local = local_name(name.as_ref());
                if in_p {
                    if p_rel_depth == 1 && local == b"p" {
                        in_p = false;
                        spans.push((p_start, pos_after));
                    } else {
                        p_rel_depth = p_rel_depth.saturating_sub(1);
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(spans)
}

pub(super) fn inject_ppr_track_marker(ppr: Option<&str>, marker: &str) -> String {
    match ppr {
        Some(existing) if !existing.is_empty() => {
            if let Some(pos) = existing.find("</w:rPr>") {
                let mut out = String::with_capacity(existing.len() + marker.len());
                out.push_str(&existing[..pos]);
                out.push_str(marker);
                out.push_str(&existing[pos..]);
                out
            } else if let Some(pos) = existing.rfind("</w:pPr>") {
                let mut out = String::with_capacity(existing.len() + marker.len() + 16);
                out.push_str(&existing[..pos]);
                out.push_str("<w:rPr>");
                out.push_str(marker);
                out.push_str("</w:rPr>");
                out.push_str(&existing[pos..]);
                out
            } else {
                existing.to_string()
            }
        }
        _ => format!("<w:pPr><w:rPr>{}</w:rPr></w:pPr>", marker),
    }
}

pub(super) fn split_paragraph_outer(p_xml: &str) -> Option<(String, String, String)> {
    let open_end = p_xml.find('>')?;
    let open_tag = if p_xml[..=open_end].ends_with("/>") {
        let trimmed = &p_xml[..open_end - 1];
        return Some((format!("{trimmed}>"), String::new(), String::new()));
    } else {
        p_xml[..=open_end].to_string()
    };

    let close_start = p_xml.rfind("</w:p>")?;
    let body = &p_xml[open_end + 1..close_start];
    if let Some(ppr_start) = body.find("<w:pPr") {
        if ppr_start == 0 || body[..ppr_start].trim().is_empty() {
            if let Some(ppr_self_end) = body[ppr_start..].find("/>") {
                let gt_pos = body[ppr_start..].find('>').unwrap_or(usize::MAX);
                if ppr_self_end < gt_pos {
                    let end = ppr_start + ppr_self_end + 2;
                    return Some((
                        open_tag,
                        body[ppr_start..end].to_string(),
                        body[end..].to_string(),
                    ));
                }
            }
            if let Some(ppr_close) = body[ppr_start..].find("</w:pPr>") {
                let end = ppr_start + ppr_close + "</w:pPr>".len();
                return Some((
                    open_tag,
                    body[ppr_start..end].to_string(),
                    body[end..].to_string(),
                ));
            }
        }
    }
    Some((open_tag, String::new(), body.to_string()))
}

pub(super) fn extract_plain_text_from_p_xml(p_xml: &str) -> String {
    let mut reader = Reader::from_str(p_xml);
    let mut text = String::new();
    let mut in_t = false;
    let mut run_depth = 0usize;
    let mut del_depth = 0usize;
    let mut instr_depth = 0usize;
    let mut txbx_depth = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if local == b"r" {
                    run_depth += 1;
                } else if local == b"del" {
                    del_depth += 1;
                } else if local == b"instrText" {
                    instr_depth += 1;
                } else if local == b"txbxContent" || local == b"textbox" {
                    txbx_depth += 1;
                } else if local == b"t" && del_depth == 0 && instr_depth == 0 && txbx_depth == 0 {
                    in_t = true;
                }
            }
            Ok(Event::Empty(ref e)) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                // Paragraph tab stops and inline tab characters share the same name.
                if run_depth == 0 || instr_depth != 0 {
                    continue;
                }
                if local == b"br"
                    && del_depth == 0
                    && txbx_depth == 0
                    && attr_val(e, "w:type").as_deref() != Some("page")
                {
                    text.push('\n');
                } else if local == b"tab" && del_depth == 0 && txbx_depth == 0 {
                    text.push('\t');
                }
            }
            Ok(Event::Text(ref e)) => {
                if in_t && del_depth == 0 && instr_depth == 0 && txbx_depth == 0 {
                    if let Ok(t) = e.unescape() {
                        text.push_str(&t);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if local == b"r" {
                    run_depth = run_depth.saturating_sub(1);
                } else if local == b"t" {
                    in_t = false;
                } else if local == b"del" {
                    del_depth = del_depth.saturating_sub(1);
                } else if local == b"instrText" {
                    instr_depth = instr_depth.saturating_sub(1);
                } else if local == b"txbxContent" || local == b"textbox" {
                    txbx_depth = txbx_depth.saturating_sub(1);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
    text
}
