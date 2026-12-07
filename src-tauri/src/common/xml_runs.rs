use super::xml::{attr_val, escape_xml_text, local_name_bytes, local_name_str};
use quick_xml::events::Event;
use quick_xml::Reader;

/// Represents a single element or run-level item inside a paragraph or inline container sequence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlRunSeqItem {
    TextAtom {
        r_open: String,
        rpr: Option<String>,
        t_open: String,
        text: String,
        raw_if_whole_run: Option<String>,
    },
    FldBegin {
        raw: String,
        rpr: Option<String>,
        fld_char_xml: String,
    },
    FldSeparate {
        raw: String,
    },
    FldEnd {
        raw: String,
    },
    InstrText {
        raw: String,
        rpr: Option<String>,
        text: String,
    },
    ProofErr(String),
    Marker(String),
    FldSimple {
        instr: String,
        first_rpr: Option<String>,
        cached_text: String,
        raw: String,
    },
    Barrier(String),
}

/// Maps a `TextAtom`'s byte span within a flattened paragraph/slice text string back to its run metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextAtomSpan<'a> {
    pub byte_start: usize,
    pub byte_end: usize,
    pub r_open: &'a str,
    pub rpr: Option<&'a str>,
    pub t_open: &'a str,
}

/// Advances `reader` past the matching closing tag of an already-entered `Event::Start`,
/// returning the byte offset immediately after that closing tag.
pub fn advance_to_matching_end(
    reader: &mut Reader<&[u8]>,
    buf: &mut Vec<u8>,
) -> Result<usize, String> {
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

/// Extracts the first element's matching attribute value (ignoring namespace prefix differences) from `xml`.
pub fn extract_single_attr(xml: &str, attr_key: &str) -> Option<String> {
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

/// Extracts the first `<w:rPr>...</w:rPr>` raw XML and concatenated `<w:t>` text from `raw_xml`.
pub fn extract_first_rpr_and_text(raw_xml: &str) -> (Option<String>, String) {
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

/// Splits a `<w:t...>...` or `<w:instrText...>...` element into `(opening_tag, unescaped_text)`.
pub fn split_text_el(t_xml: &str) -> (String, String) {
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

/// Returns `true` if `inner_xml` has a direct top-level `<w:p>`, `<w:tbl>`, or `<w:sdt>` child.
pub fn has_direct_block_child(inner_xml: &str) -> bool {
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

/// Emits an unmodified `XmlRunSeqItem` back to XML.
pub fn emit_raw_seq_item(item: &XmlRunSeqItem, out: &mut String) {
    match item {
        XmlRunSeqItem::TextAtom {
            raw_if_whole_run: Some(raw),
            ..
        } => out.push_str(raw),
        XmlRunSeqItem::TextAtom {
            r_open,
            rpr,
            t_open,
            text,
            raw_if_whole_run: None,
        } => {
            out.push_str(r_open);
            if let Some(rp) = rpr {
                out.push_str(rp);
            }
            out.push_str(t_open);
            out.push_str(&escape_xml_text(text));
            out.push_str("</w:t></w:r>");
        }
        XmlRunSeqItem::FldBegin { raw, .. }
        | XmlRunSeqItem::FldSeparate { raw }
        | XmlRunSeqItem::FldEnd { raw }
        | XmlRunSeqItem::InstrText { raw, .. }
        | XmlRunSeqItem::ProofErr(raw)
        | XmlRunSeqItem::Marker(raw)
        | XmlRunSeqItem::FldSimple { raw, .. }
        | XmlRunSeqItem::Barrier(raw) => out.push_str(raw),
    }
}

/// Flattens `TextAtom`s in `items` into `(combined_text, atom_spans, item_byte_positions)`.
pub fn flatten_text_atoms<'a>(
    items: &'a [XmlRunSeqItem],
) -> (String, Vec<TextAtomSpan<'a>>, Vec<usize>) {
    let mut combined = String::new();
    let mut atoms: Vec<TextAtomSpan<'a>> = Vec::new();
    let mut item_byte_pos: Vec<usize> = Vec::with_capacity(items.len());
    for item in items {
        item_byte_pos.push(combined.len());
        if let XmlRunSeqItem::TextAtom {
            r_open,
            rpr,
            t_open,
            text,
            ..
        } = item
        {
            let start = combined.len();
            combined.push_str(text);
            atoms.push(TextAtomSpan {
                byte_start: start,
                byte_end: combined.len(),
                r_open,
                rpr: rpr.as_deref(),
                t_open,
            });
        }
    }
    (combined, atoms, item_byte_pos)
}

/// Emits the sub-slice `combined[seg_start..seg_end]` across overlapping `atoms`,
/// preserving `<w:rPr>` and ensuring `<w:t xml:space="preserve">`.
pub fn emit_unmatched_text_segment(
    atoms: &[TextAtomSpan<'_>],
    combined: &str,
    seg_start: usize,
    seg_end: usize,
    out: &mut String,
) {
    if seg_start >= seg_end {
        return;
    }
    for atom in atoms {
        let (ov_s, ov_e) = (seg_start.max(atom.byte_start), seg_end.min(atom.byte_end));
        if ov_s < ov_e {
            out.push_str(atom.r_open);
            if let Some(rp) = atom.rpr {
                out.push_str(rp);
            }
            let t_open_pres = if atom.t_open.contains("xml:space") {
                atom.t_open
            } else {
                "<w:t xml:space=\"preserve\">"
            };
            out.push_str(t_open_pres);
            out.push_str(&escape_xml_text(&combined[ov_s..ov_e]));
            out.push_str("</w:t></w:r>");
        }
    }
}

fn classify_fld_char(raw: String, rpr: Option<String>, fld_char_xml: String) -> XmlRunSeqItem {
    match extract_single_attr(&fld_char_xml, "w:fldCharType").as_deref() {
        Some("begin") => XmlRunSeqItem::FldBegin {
            raw,
            rpr,
            fld_char_xml,
        },
        Some("separate") => XmlRunSeqItem::FldSeparate { raw },
        Some("end") => XmlRunSeqItem::FldEnd { raw },
        _ => XmlRunSeqItem::Barrier(raw),
    }
}

fn parse_run_into_items_dyn(
    raw_run: &str,
    items: &mut Vec<XmlRunSeqItem>,
    transform_nested: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<(), String> {
    let Some(open_end) = raw_run.find('>') else {
        items.push(XmlRunSeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    };
    if raw_run[..=open_end].ends_with("/>") {
        items.push(XmlRunSeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    }
    let r_open = raw_run[..=open_end].to_string();
    let Some(close_start) = raw_run.rfind("</") else {
        items.push(XmlRunSeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    };
    if open_end >= close_start {
        items.push(XmlRunSeqItem::Barrier(raw_run.to_string()));
        return Ok(());
    }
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
        items.push(XmlRunSeqItem::TextAtom {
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
        items.push(classify_fld_char(raw_run.to_string(), rpr, fc_xml));
        return Ok(());
    }
    if children.len() == 1 && children[0].0 == "instrText" {
        let (_, text) = split_text_el(&children[0].1);
        items.push(XmlRunSeqItem::InstrText {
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
            items.push(XmlRunSeqItem::TextAtom {
                r_open: r_open.clone(),
                rpr: rpr.clone(),
                t_open,
                text,
                raw_if_whole_run: None,
            });
        } else if local == "fldChar" {
            let wrapped = format!("{r_open}{rpr_str}{child_xml}</w:r>");
            items.push(classify_fld_char(wrapped, rpr.clone(), child_xml));
        } else if local == "instrText" {
            let (_, text) = split_text_el(&child_xml);
            items.push(XmlRunSeqItem::InstrText {
                raw: format!("{r_open}{rpr_str}{child_xml}</w:r>"),
                rpr: rpr.clone(),
                text,
            });
        } else if matches!(
            local.as_str(),
            "drawing" | "pict" | "AlternateContent" | "object"
        ) {
            let transformed = transform_nested(&child_xml)?;
            items.push(XmlRunSeqItem::Barrier(format!(
                "{r_open}{rpr_str}{transformed}</w:r>"
            )));
        } else {
            items.push(XmlRunSeqItem::Barrier(format!(
                "{r_open}{rpr_str}{child_xml}</w:r>"
            )));
        }
    }
    Ok(())
}

/// Parses a `<w:r>...</w:r>` run into `items`, passing embedded nested XML containers to `transform_nested`.
pub fn parse_run_into_items_with<F>(
    raw_run: &str,
    items: &mut Vec<XmlRunSeqItem>,
    transform_nested: &mut F,
) -> Result<(), String>
where
    F: FnMut(&str) -> Result<String, String>,
{
    parse_run_into_items_dyn(raw_run, items, transform_nested)
}

fn parse_seq_container_dyn(
    inner_xml: &str,
    transform_nested: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Vec<XmlRunSeqItem>, String> {
    let mut items: Vec<XmlRunSeqItem> = Vec::new();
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
                    "r" => parse_run_into_items_dyn(&raw_el, &mut items, transform_nested)?,
                    "proofErr" => items.push(XmlRunSeqItem::ProofErr(raw_el)),
                    "bookmarkStart" | "bookmarkEnd" | "permStart" | "permEnd" => {
                        items.push(XmlRunSeqItem::Marker(raw_el))
                    }
                    "fldSimple" => {
                        let instr = extract_single_attr(&raw_el, "w:instr").unwrap_or_default();
                        let (first_rpr, cached_text) = extract_first_rpr_and_text(&raw_el);
                        items.push(XmlRunSeqItem::FldSimple {
                            instr,
                            first_rpr,
                            cached_text,
                            raw: raw_el,
                        });
                    }
                    "pPr" => items.push(XmlRunSeqItem::Barrier(raw_el)),
                    _ => items.push(XmlRunSeqItem::Barrier(transform_nested(&raw_el)?)),
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let raw_el = inner_xml[pos_before..pos_after].to_string();
                match local.as_str() {
                    "proofErr" => items.push(XmlRunSeqItem::ProofErr(raw_el)),
                    "bookmarkStart" | "bookmarkEnd" | "permStart" | "permEnd" => {
                        items.push(XmlRunSeqItem::Marker(raw_el))
                    }
                    "fldSimple" => {
                        let instr = extract_single_attr(&raw_el, "w:instr").unwrap_or_default();
                        items.push(XmlRunSeqItem::FldSimple {
                            instr,
                            first_rpr: None,
                            cached_text: String::new(),
                            raw: raw_el,
                        });
                    }
                    _ => items.push(XmlRunSeqItem::Barrier(raw_el)),
                }
            }
            _ => {
                let raw_other = &inner_xml[pos_before..pos_after];
                if !raw_other.is_empty() {
                    if raw_other.trim().is_empty() {
                        items.push(XmlRunSeqItem::ProofErr(raw_other.to_string()));
                    } else {
                        items.push(XmlRunSeqItem::Barrier(raw_other.to_string()));
                    }
                }
            }
        }
    }
    Ok(items)
}

/// Parses the inner XML of a paragraph or inline container into `XmlRunSeqItem`s,
/// delegating nested element barriers to `transform_nested`.
pub fn parse_seq_container_with<F>(
    inner_xml: &str,
    transform_nested: &mut F,
) -> Result<Vec<XmlRunSeqItem>, String>
where
    F: FnMut(&str) -> Result<String, String>,
{
    parse_seq_container_dyn(inner_xml, transform_nested)
}

fn transform_paragraph_or_inline_branch_dyn(
    raw_el: &str,
    on_seq: &mut dyn FnMut(Vec<XmlRunSeqItem>) -> Result<String, String>,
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
    if open_end >= close_start {
        return Ok(raw_el.to_string());
    }
    let mut nested = |frag: &str| transform_xml_fragment_dyn(frag, on_seq);
    let items = parse_seq_container_dyn(&raw_el[open_end + 1..close_start], &mut nested)?;
    let transformed_inner = on_seq(items)?;
    Ok(format!(
        "{}{transformed_inner}{}",
        &raw_el[..=open_end],
        &raw_el[close_start..]
    ))
}

/// Parses a single `<w:p>` or inline container element into `XmlRunSeqItem`s and transforms
/// its inner sequence using `on_seq` while recursing into nested XML fragments.
pub fn transform_paragraph_or_inline_branch_with<F>(
    raw_el: &str,
    on_seq: &mut F,
) -> Result<String, String>
where
    F: FnMut(Vec<XmlRunSeqItem>) -> Result<String, String>,
{
    transform_paragraph_or_inline_branch_dyn(raw_el, on_seq)
}

fn transform_xml_fragment_dyn(
    xml: &str,
    on_seq: &mut dyn FnMut(Vec<XmlRunSeqItem>) -> Result<String, String>,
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
                    out.push_str(&transform_paragraph_or_inline_branch_dyn(
                        &xml[pos_before..end],
                        on_seq,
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
                            out.push_str(&transform_xml_fragment_dyn(
                                &raw_branch[open_end + 1..close_start],
                                on_seq,
                            )?);
                            out.push_str(&raw_branch[close_start..]);
                        } else {
                            out.push_str(&transform_paragraph_or_inline_branch_dyn(
                                raw_branch, on_seq,
                            )?);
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

/// Traverses an OOXML fragment, descending into `<w:p>`, `<mc:Choice>`, `<mc:Fallback>`,
/// `<w:sdtContent>`, and `<w:hyperlink>` branches and applying `on_seq` to every sequence.
pub fn transform_xml_fragment_with<F>(xml: &str, on_seq: &mut F) -> Result<String, String>
where
    F: FnMut(Vec<XmlRunSeqItem>) -> Result<String, String>,
{
    transform_xml_fragment_dyn(xml, on_seq)
}

#[cfg(test)]
#[path = "xml_runs_tests.rs"]
mod tests;
