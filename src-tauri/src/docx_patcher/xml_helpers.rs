use super::{read_docx_entries_safely, DocxParagraphInfo};
use crate::common::xml::{attr_val, local_name_bytes as local_name};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
use std::fs::File;
use zip::ZipArchive;
#[derive(Debug, Clone)]
pub(super) struct ParsedParagraph {
    pub(super) index: usize,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) open_tag: String,
    pub(super) ppr_xml: Option<String>,
    pub(super) first_rpr_xml: Option<String>,
    pub(super) style_id: Option<String>,
    pub(super) in_table: bool,
    pub(super) tc_id: Option<usize>,
    pub(super) has_drawing: bool,
    pub(super) text: String,
    pub(super) preserved_non_text_runs: Vec<String>,
}

pub(super) type ScannedParagraphs = (Vec<ParsedParagraph>, HashMap<usize, usize>, u64);

pub(super) fn scan_paragraphs(doc_xml: &str) -> Result<ScannedParagraphs, String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut paragraphs = Vec::new();
    let mut tc_p_counts: HashMap<usize, usize> = HashMap::new();
    let mut max_rev_id: u64 = 0;

    let mut tbl_depth: usize = 0;
    let mut tc_stack: Vec<usize> = Vec::new();
    let mut next_tc_id: usize = 1;
    let mut txbx_depth: usize = 0;

    // Active top-level paragraph tracking
    let mut in_p = false;
    let mut p_rel_depth: usize = 0;
    let mut p_start: usize = 0;
    let mut p_open_tag = String::new();
    let mut p_ppr_start: Option<usize> = None;
    let mut p_ppr_xml: Option<String> = None;
    let mut p_first_rpr_xml: Option<String> = None;
    let mut p_rpr_start: Option<usize> = None;
    let mut p_rpr_depth: usize = 0;
    let mut p_style_id: Option<String> = None;
    let mut p_in_table = false;
    let mut p_tc_id: Option<usize> = None;
    let mut p_has_drawing = false;
    let mut p_text = String::new();
    let mut p_del_depth: usize = 0;
    let mut p_instr_depth: usize = 0;
    let mut p_in_t = false;
    let mut p_run_start: Option<usize> = None;
    let mut p_run_depth: usize = 0;
    let mut p_run_has_drawing = false;
    let mut p_preserved_runs: Vec<String> = Vec::new();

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

                if matches!(
                    local,
                    b"ins" | b"del" | b"commentRangeStart" | b"commentRangeEnd"
                ) {
                    if let Some(id_s) = attr_val(e, "w:id") {
                        if let Ok(id_num) = id_s.parse::<u64>() {
                            max_rev_id = max_rev_id.max(id_num);
                        }
                    }
                }

                if local == b"tbl" {
                    tbl_depth += 1;
                } else if local == b"tc" {
                    let id = next_tc_id;
                    next_tc_id += 1;
                    tc_stack.push(id);
                    tc_p_counts.insert(id, 0);
                } else if local == b"txbxContent" || local == b"textbox" {
                    txbx_depth += 1;
                }

                if !in_p && local == b"p" {
                    in_p = true;
                    p_rel_depth = 1;
                    p_start = pos_before;
                    p_open_tag = doc_xml[pos_before..pos_after].to_string();
                    p_ppr_start = None;
                    p_ppr_xml = None;
                    p_first_rpr_xml = None;
                    p_rpr_start = None;
                    p_rpr_depth = 0;
                    p_style_id = None;
                    p_in_table = tbl_depth > 0;
                    p_tc_id = tc_stack.last().copied();
                    p_has_drawing = false;
                    p_text.clear();
                    p_del_depth = 0;
                    p_instr_depth = 0;
                    p_in_t = false;
                    p_run_start = None;
                    p_run_depth = 0;
                    p_run_has_drawing = false;
                    p_preserved_runs.clear();
                } else if in_p {
                    p_rel_depth += 1;
                    if p_rel_depth == 2 && local == b"pPr" {
                        p_ppr_start = Some(pos_before);
                    } else if p_ppr_start.is_some() && p_rel_depth == 3 && local == b"pStyle" {
                        p_style_id = attr_val(e, "w:val");
                    }

                    if (p_rel_depth == 2 || p_rel_depth == 3)
                        && local == b"r"
                        && p_run_start.is_none()
                        && txbx_depth == 0
                    {
                        p_run_start = Some(pos_before);
                        p_run_depth = p_rel_depth;
                        p_run_has_drawing = false;
                    }

                    if p_run_start.is_some()
                        && p_rel_depth == p_run_depth + 1
                        && local == b"rPr"
                        && p_first_rpr_xml.is_none()
                        && p_del_depth == 0
                    {
                        p_rpr_start = Some(pos_before);
                        p_rpr_depth = p_rel_depth;
                    }

                    if local == b"del" {
                        p_del_depth += 1;
                    } else if local == b"instrText" {
                        p_instr_depth += 1;
                    } else if local == b"drawing" || local == b"pict" {
                        p_has_drawing = true;
                        if p_run_start.is_some() {
                            p_run_has_drawing = true;
                        }
                    } else if local == b"t"
                        && p_del_depth == 0
                        && p_instr_depth == 0
                        && txbx_depth == 0
                    {
                        p_in_t = true;
                    }
                }
            }
            Event::Empty(ref e) => {
                let name = e.name();
                let local = local_name(name.as_ref());

                if matches!(
                    local,
                    b"ins" | b"del" | b"commentRangeStart" | b"commentRangeEnd"
                ) {
                    if let Some(id_s) = attr_val(e, "w:id") {
                        if let Ok(id_num) = id_s.parse::<u64>() {
                            max_rev_id = max_rev_id.max(id_num);
                        }
                    }
                }

                if !in_p && local == b"p" {
                    let raw = &doc_xml[pos_before..pos_after];
                    let open_tag = if let Some(stripped) = raw.strip_suffix("/>") {
                        format!("{stripped}>")
                    } else {
                        "<w:p>".to_string()
                    };
                    let tc_id = tc_stack.last().copied();
                    if let Some(tid) = tc_id {
                        *tc_p_counts.entry(tid).or_insert(0) += 1;
                    }
                    paragraphs.push(ParsedParagraph {
                        index: paragraphs.len(),
                        start: pos_before,
                        end: pos_after,
                        open_tag,
                        ppr_xml: None,
                        first_rpr_xml: None,
                        style_id: None,
                        in_table: tbl_depth > 0,
                        tc_id,
                        has_drawing: false,
                        text: String::new(),
                        preserved_non_text_runs: Vec::new(),
                    });
                } else if in_p {
                    if p_ppr_start.is_some() && p_rel_depth == 2 && local == b"pStyle" {
                        p_style_id = attr_val(e, "w:val");
                    } else if local == b"drawing" || local == b"pict" {
                        p_has_drawing = true;
                        if p_run_start.is_some() {
                            p_run_has_drawing = true;
                        }
                    } else if local == b"br"
                        && p_del_depth == 0
                        && txbx_depth == 0
                        && attr_val(e, "w:type").as_deref() != Some("page")
                    {
                        p_text.push('\n');
                    } else if local == b"tab" && p_del_depth == 0 && txbx_depth == 0 {
                        p_text.push('\t');
                    }
                }
            }
            Event::Text(ref e) => {
                if in_p && p_in_t && p_del_depth == 0 && p_instr_depth == 0 && txbx_depth == 0 {
                    if let Ok(t) = e.unescape() {
                        p_text.push_str(&t);
                    }
                }
            }
            Event::End(ref e) => {
                let name = e.name();
                let local = local_name(name.as_ref());

                if in_p {
                    if local == b"t" {
                        p_in_t = false;
                    } else if local == b"instrText" {
                        p_instr_depth = p_instr_depth.saturating_sub(1);
                    } else if local == b"del" {
                        p_del_depth = p_del_depth.saturating_sub(1);
                    }

                    if p_rpr_start.is_some() && p_rel_depth == p_rpr_depth && local == b"rPr" {
                        if let Some(s) = p_rpr_start.take() {
                            p_first_rpr_xml = Some(doc_xml[s..pos_after].to_string());
                        }
                    }

                    if p_run_start.is_some() && p_rel_depth == p_run_depth && local == b"r" {
                        if let Some(s) = p_run_start.take() {
                            if p_run_has_drawing {
                                p_preserved_runs.push(doc_xml[s..pos_after].to_string());
                            }
                        }
                    }

                    if p_ppr_start.is_some() && p_rel_depth == 2 && local == b"pPr" {
                        if let Some(s) = p_ppr_start.take() {
                            p_ppr_xml = Some(doc_xml[s..pos_after].to_string());
                        }
                    }

                    if p_rel_depth == 1 && local == b"p" {
                        in_p = false;
                        if let Some(tid) = p_tc_id {
                            *tc_p_counts.entry(tid).or_insert(0) += 1;
                        }
                        paragraphs.push(ParsedParagraph {
                            index: paragraphs.len(),
                            start: p_start,
                            end: pos_after,
                            open_tag: p_open_tag.clone(),
                            ppr_xml: p_ppr_xml.take(),
                            first_rpr_xml: p_first_rpr_xml.take(),
                            style_id: p_style_id.take(),
                            in_table: p_in_table,
                            tc_id: p_tc_id,
                            has_drawing: p_has_drawing,
                            text: std::mem::take(&mut p_text),
                            preserved_non_text_runs: std::mem::take(&mut p_preserved_runs),
                        });
                    } else {
                        p_rel_depth = p_rel_depth.saturating_sub(1);
                    }
                }

                if local == b"tbl" {
                    tbl_depth = tbl_depth.saturating_sub(1);
                } else if local == b"tc" {
                    tc_stack.pop();
                } else if local == b"txbxContent" || local == b"textbox" {
                    txbx_depth = txbx_depth.saturating_sub(1);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok((paragraphs, tc_p_counts, max_rev_id))
}

pub fn inspect_docx_paragraphs(path: &str) -> Result<Vec<DocxParagraphInfo>, String> {
    let file = File::open(path).map_err(|e| format!("无法打开文件 {path}: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .docx 压缩包: {e}"))?;
    let entries = read_docx_entries_safely(&mut archive)?;
    let doc_entry = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/document.xml")
        .ok_or_else(|| "该 .docx 文件缺少 word/document.xml".to_string())?;
    let doc_xml = std::str::from_utf8(&doc_entry.bytes)
        .map_err(|e| format!("读取 word/document.xml 失败: {e}"))?;

    let (paragraphs, _, _) = scan_paragraphs(doc_xml)?;
    Ok(paragraphs
        .into_iter()
        .map(|p| DocxParagraphInfo {
            index: p.index,
            text: p.text,
            style_id: p.style_id,
            in_table: p.in_table,
            has_drawing: p.has_drawing,
        })
        .collect())
}

pub(super) fn strip_sect_pr_from_ppr(ppr: &str) -> String {
    if let (Some(s), Some(e)) = (ppr.find("<w:sectPr"), ppr.find("</w:sectPr>")) {
        let mut out = String::with_capacity(ppr.len());
        out.push_str(&ppr[..s]);
        out.push_str(&ppr[e + "</w:sectPr>".len()..]);
        out
    } else {
        ppr.to_string()
    }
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
    let mut del_depth = 0usize;
    let mut instr_depth = 0usize;
    let mut txbx_depth = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if local == b"del" {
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
                if local == b"t" {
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
