use super::field_emitter::{process_seq_items, FieldEmitCtx, SeqItem};
use crate::common::xml::{attr_val, local_name_bytes, local_name_str};
use quick_xml::events::Event;
use quick_xml::Reader;

fn advance_to_matching_end(reader: &mut Reader<&[u8]>, buf: &mut Vec<u8>) -> Result<usize, String> {
    let mut sub_depth = 1usize;
    loop {
        buf.clear();
        let ev = reader
            .read_event_into(buf)
            .map_err(|e| format!("XML 子树解析失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Start(_) => sub_depth += 1,
            Event::End(_) => {
                sub_depth -= 1;
                if sub_depth == 0 {
                    return Ok(pos_after);
                }
            }
            Event::Eof => return Err("XML 子树未正常闭合".to_string()),
            _ => {}
        }
    }
}

fn extract_single_attr(xml: &str, attr_key: &str) -> Option<String> {
    let mut rdr = Reader::from_str(xml);
    let mut buf = Vec::new();
    while let Ok(ev) = rdr.read_event_into(&mut buf) {
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => return attr_val(e, attr_key),
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn extract_first_rpr_and_text(raw_xml: &str) -> (Option<String>, String) {
    let mut reader = Reader::from_str(raw_xml);
    let mut buf = Vec::new();
    let mut first_rpr = None;
    let mut text = String::new();
    let mut in_t = false;
    let mut rpr_start = None;
    let mut rpr_depth = 0usize;
    loop {
        let pos_before = reader.buffer_position() as usize;
        let Ok(ev) = reader.read_event_into(&mut buf) else {
            break;
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if rpr_start.is_some() {
                    rpr_depth += 1;
                } else if local == b"rPr" && first_rpr.is_none() {
                    rpr_start = Some(pos_before);
                    rpr_depth = 1;
                } else if local == b"t" {
                    in_t = true;
                }
            }
            Event::Empty(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"rPr" && first_rpr.is_none() && rpr_start.is_none() {
                    first_rpr = Some(raw_xml[pos_before..pos_after].to_string());
                }
            }
            Event::Text(ref t) if in_t => {
                if let Ok(d) = t.unescape() {
                    text.push_str(&d);
                }
            }
            Event::End(ref e) => {
                let qn = e.name();
                if let Some(s) = rpr_start {
                    rpr_depth = rpr_depth.saturating_sub(1);
                    if rpr_depth == 0 {
                        first_rpr = Some(raw_xml[s..pos_after].to_string());
                        rpr_start = None;
                    }
                } else if local_name_bytes(qn.as_ref()) == b"t" {
                    in_t = false;
                }
            }
            _ => {}
        }
        buf.clear();
    }
    (first_rpr, text)
}

fn split_text_el(t_xml: &str) -> (String, String) {
    let Some(open_end) = t_xml.find('>') else {
        return ("<w:t>".to_string(), String::new());
    };
    if t_xml[..=open_end].ends_with("/>") {
        return (format!("{}>", &t_xml[..open_end - 1]), String::new());
    }
    let t_open = t_xml[..=open_end].to_string();
    let mut reader = Reader::from_str(t_xml);
    let mut buf = Vec::new();
    let mut text = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Text(ref t)) => {
                if let Ok(d) = t.unescape() {
                    text.push_str(&d);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    (t_open, text)
}

fn parse_run_into_items(
    raw_run: &str,
    items: &mut Vec<SeqItem>,
    ctx: &mut FieldEmitCtx<'_>,
) -> Result<(), String> {
    let Some(open_end) = raw_run.find('>') else {
        items.push(SeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    };
    if raw_run[..=open_end].ends_with("/>") {
        items.push(SeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    }
    let r_open = raw_run[..=open_end].to_string();
    let Some(close_start) = raw_run.rfind("</") else {
        items.push(SeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    };
    let inner = &raw_run[open_end + 1..close_start];
    let mut rpr: Option<String> = None;
    let mut children: Vec<(String, String)> = Vec::new();
    let mut reader = Reader::from_str(inner);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("解析 run 失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let end = advance_to_matching_end(&mut reader, &mut buf)?;
                let el_xml = inner[pos_before..end].to_string();
                if local == "rPr" && rpr.is_none() {
                    rpr = Some(el_xml);
                } else {
                    children.push((local, el_xml));
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let el_xml = inner[pos_before..pos_after].to_string();
                if local == "rPr" && rpr.is_none() {
                    rpr = Some(el_xml);
                } else {
                    children.push((local, el_xml));
                }
            }
            _ => {}
        }
    }

    if children.len() == 1 && children[0].0 == "t" {
        let (t_open, text) = split_text_el(&children[0].1);
        items.push(SeqItem::TextAtom {
            r_open,
            rpr,
            t_open,
            text,
            raw_if_whole_run: Some(raw_run.to_string()),
        });
        return Ok(());
    }
    if children.len() == 1 && children[0].0 == "fldChar" {
        let fc_xml = children.remove(0).1;
        match extract_single_attr(&fc_xml, "w:fldCharType").as_deref() {
            Some("begin") => items.push(SeqItem::FldBegin {
                raw: raw_run.to_string(),
                rpr,
                fld_char_xml: fc_xml,
            }),
            Some("separate") => items.push(SeqItem::FldSeparate {
                raw: raw_run.to_string(),
            }),
            Some("end") => items.push(SeqItem::FldEnd {
                raw: raw_run.to_string(),
            }),
            _ => items.push(SeqItem::Barrier(raw_run.to_string())),
        }
        return Ok(());
    }
    if children.len() == 1 && children[0].0 == "instrText" {
        let (_, text) = split_text_el(&children[0].1);
        items.push(SeqItem::InstrText {
            raw: raw_run.to_string(),
            rpr,
            text,
        });
        return Ok(());
    }

    let rpr_str = rpr.as_deref().unwrap_or("");
    for (local, child_xml) in children {
        if local == "t" {
            let (t_open, text) = split_text_el(&child_xml);
            items.push(SeqItem::TextAtom {
                r_open: r_open.clone(),
                rpr: rpr.clone(),
                t_open,
                text,
                raw_if_whole_run: None,
            });
        } else if local == "fldChar" {
            let wrapped = format!("{r_open}{rpr_str}{child_xml}</w:r>");
            match extract_single_attr(&child_xml, "w:fldCharType").as_deref() {
                Some("begin") => items.push(SeqItem::FldBegin {
                    raw: wrapped,
                    rpr: rpr.clone(),
                    fld_char_xml: child_xml,
                }),
                Some("separate") => items.push(SeqItem::FldSeparate { raw: wrapped }),
                Some("end") => items.push(SeqItem::FldEnd { raw: wrapped }),
                _ => items.push(SeqItem::Barrier(wrapped)),
            }
        } else if local == "instrText" {
            let (_, text) = split_text_el(&child_xml);
            items.push(SeqItem::InstrText {
                raw: format!("{r_open}{rpr_str}{child_xml}</w:r>"),
                rpr: rpr.clone(),
                text,
            });
        } else if matches!(
            local.as_str(),
            "drawing" | "pict" | "AlternateContent" | "object"
        ) {
            let transformed = transform_xml_fragment_inner(&child_xml, ctx)?;
            items.push(SeqItem::Barrier(format!(
                "{r_open}{rpr_str}{transformed}</w:r>"
            )));
        } else {
            items.push(SeqItem::Barrier(format!(
                "{r_open}{rpr_str}{child_xml}</w:r>"
            )));
        }
    }
    Ok(())
}

fn parse_seq_container_inner(
    inner_xml: &str,
    ctx: &mut FieldEmitCtx<'_>,
) -> Result<String, String> {
    let mut items: Vec<SeqItem> = Vec::new();
    let mut reader = Reader::from_str(inner_xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("解析段落序列失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let end = advance_to_matching_end(&mut reader, &mut buf)?;
                let raw_el = inner_xml[pos_before..end].to_string();
                match local.as_str() {
                    "r" => parse_run_into_items(&raw_el, &mut items, ctx)?,
                    "proofErr" => items.push(SeqItem::ProofErr(raw_el)),
                    "bookmarkStart" | "bookmarkEnd" | "permStart" | "permEnd" => {
                        items.push(SeqItem::Marker(raw_el))
                    }
                    "fldSimple" => {
                        let instr = extract_single_attr(&raw_el, "w:instr").unwrap_or_default();
                        let (first_rpr, cached_text) = extract_first_rpr_and_text(&raw_el);
                        items.push(SeqItem::FldSimple {
                            instr,
                            first_rpr,
                            cached_text,
                            raw: raw_el,
                        });
                    }
                    "pPr" => items.push(SeqItem::Barrier(raw_el)),
                    _ => items.push(SeqItem::Barrier(transform_xml_fragment_inner(
                        &raw_el, ctx,
                    )?)),
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let raw_el = inner_xml[pos_before..pos_after].to_string();
                match local.as_str() {
                    "proofErr" => items.push(SeqItem::ProofErr(raw_el)),
                    "bookmarkStart" | "bookmarkEnd" | "permStart" | "permEnd" => {
                        items.push(SeqItem::Marker(raw_el))
                    }
                    "fldSimple" => {
                        let instr = extract_single_attr(&raw_el, "w:instr").unwrap_or_default();
                        items.push(SeqItem::FldSimple {
                            instr,
                            first_rpr: None,
                            cached_text: String::new(),
                            raw: raw_el,
                        });
                    }
                    _ => items.push(SeqItem::Barrier(raw_el)),
                }
            }
            _ => {
                let raw_other = &inner_xml[pos_before..pos_after];
                if !raw_other.is_empty() {
                    if raw_other.trim().is_empty() {
                        items.push(SeqItem::ProofErr(raw_other.to_string()));
                    } else {
                        items.push(SeqItem::Barrier(raw_other.to_string()));
                    }
                }
            }
        }
    }
    Ok(process_seq_items(items, ctx))
}

fn transform_paragraph_or_inline_branch(
    raw_el: &str,
    ctx: &mut FieldEmitCtx<'_>,
) -> Result<String, String> {
    let Some(open_end) = raw_el.find('>') else {
        return Ok(raw_el.to_string());
    };
    if raw_el[..=open_end].ends_with("/>") {
        return Ok(raw_el.to_string());
    }
    let Some(close_start) = raw_el.rfind("</") else {
        return Ok(raw_el.to_string());
    };
    let transformed_inner = parse_seq_container_inner(&raw_el[open_end + 1..close_start], ctx)?;
    Ok(format!(
        "{}{transformed_inner}{}",
        &raw_el[..=open_end],
        &raw_el[close_start..]
    ))
}

fn has_direct_block_child(inner_xml: &str) -> bool {
    let mut reader = Reader::from_str(inner_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                if depth == 0 {
                    let qn = e.name();
                    if matches!(local_name_bytes(qn.as_ref()), b"p" | b"tbl" | b"sdt") {
                        return true;
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if depth == 0 {
                    let qn = e.name();
                    if matches!(local_name_bytes(qn.as_ref()), b"p" | b"tbl" | b"sdt") {
                        return true;
                    }
                }
            }
            Ok(Event::End(_)) => depth = depth.saturating_sub(1),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    false
}

pub(super) fn transform_xml_fragment_inner(
    xml: &str,
    ctx: &mut FieldEmitCtx<'_>,
) -> Result<String, String> {
    if xml.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::with_capacity(xml.len() + 64);
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("固定区 XML 转换失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"p" {
                    let end = advance_to_matching_end(&mut reader, &mut buf)?;
                    out.push_str(&transform_paragraph_or_inline_branch(
                        &xml[pos_before..end],
                        ctx,
                    )?);
                } else if matches!(
                    local,
                    b"Choice" | b"Fallback" | b"sdtContent" | b"hyperlink"
                ) {
                    let end = advance_to_matching_end(&mut reader, &mut buf)?;
                    let raw_branch = &xml[pos_before..end];
                    if let (Some(open_end), Some(close_start)) =
                        (raw_branch.find('>'), raw_branch.rfind("</"))
                    {
                        if open_end < close_start
                            && has_direct_block_child(&raw_branch[open_end + 1..close_start])
                        {
                            out.push_str(&raw_branch[..=open_end]);
                            out.push_str(&transform_xml_fragment_inner(
                                &raw_branch[open_end + 1..close_start],
                                ctx,
                            )?);
                            out.push_str(&raw_branch[close_start..]);
                        } else {
                            out.push_str(&transform_paragraph_or_inline_branch(raw_branch, ctx)?);
                        }
                    } else {
                        out.push_str(raw_branch);
                    }
                } else {
                    out.push_str(&xml[pos_before..pos_after]);
                }
            }
            _ => out.push_str(&xml[pos_before..pos_after]),
        }
    }
    Ok(out)
}
