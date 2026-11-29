use super::diff::{format_text_body_runs, render_diff_runs_xml, TrackChangeMeta};
use super::xml_helpers::{
    extract_plain_text_from_p_xml, inject_ppr_track_marker, scan_paragraphs, split_paragraph_outer,
};
use crate::common::xml::{attr_val, escape_xml_attr, local_name_bytes as local_name};
use quick_xml::events::Event;
use quick_xml::Reader;
#[derive(Debug, Clone)]
pub(super) enum BodyEl {
    Para {
        xml: String,
        text: String,
        style_id: Option<String>,
        has_sect_pr: bool,
        has_fld_begin: bool,
        has_fld_end: bool,
    },
    Table {
        xml: String,
    },
    Other {
        xml: String,
    },
}

pub(super) fn extract_body_elements(
    doc_xml: &str,
) -> Result<(String, Vec<BodyEl>, String), String> {
    let body_open_idx = doc_xml
        .find("<w:body>")
        .or_else(|| doc_xml.find("<w:body "))
        .ok_or_else(|| "word/document.xml 缺少 <w:body>".to_string())?;
    let body_open_end = body_open_idx
        + doc_xml[body_open_idx..]
            .find('>')
            .ok_or_else(|| "无效 <w:body> 标签".to_string())?
        + 1;
    let body_close_idx = doc_xml
        .rfind("</w:body>")
        .ok_or_else(|| "word/document.xml 缺少 </w:body>".to_string())?;

    let prefix = doc_xml[..body_open_end].to_string();
    let suffix = doc_xml[body_close_idx..].to_string();
    let body_inner = &doc_xml[body_open_end..body_close_idx];

    let mut reader = Reader::from_str(body_inner);
    let mut depth = 0usize;
    let mut cur_start: Option<usize> = None;
    let mut cur_kind: Option<&'static str> = None;
    let mut cur_style_id: Option<String> = None;
    let mut cur_has_sect_pr = false;
    let mut cur_has_fld_begin = false;
    let mut cur_has_fld_end = false;
    let mut elements = Vec::new();
    let mut trailing_sect_pr = String::new();

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event()
            .map_err(|e| format!("解析 body 元素失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        match ev {
            Event::Start(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                depth += 1;
                if depth == 1 {
                    cur_start = Some(pos_before);
                    cur_style_id = None;
                    cur_has_sect_pr = false;
                    cur_has_fld_begin = false;
                    cur_has_fld_end = false;
                    cur_kind = match local {
                        b"p" => Some("p"),
                        b"tbl" => Some("tbl"),
                        b"sectPr" => Some("sectPr"),
                        _ => Some("other"),
                    };
                } else if cur_kind == Some("p") {
                    if local == b"pStyle" {
                        cur_style_id = attr_val(e, "w:val");
                    } else if local == b"sectPr" {
                        cur_has_sect_pr = true;
                    } else if local == b"fldChar" {
                        match attr_val(e, "w:fldCharType").as_deref() {
                            Some("begin") => cur_has_fld_begin = true,
                            Some("end") => cur_has_fld_end = true,
                            _ => {}
                        }
                    }
                }
            }
            Event::Empty(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if depth == 0 {
                    let xml = body_inner[pos_before..pos_after].to_string();
                    match local {
                        b"p" => elements.push(BodyEl::Para {
                            xml,
                            text: String::new(),
                            style_id: None,
                            has_sect_pr: false,
                            has_fld_begin: false,
                            has_fld_end: false,
                        }),
                        b"sectPr" => trailing_sect_pr = xml,
                        _ => elements.push(BodyEl::Other { xml }),
                    }
                } else if cur_kind == Some("p") {
                    if local == b"pStyle" {
                        cur_style_id = attr_val(e, "w:val");
                    } else if local == b"sectPr" {
                        cur_has_sect_pr = true;
                    } else if local == b"fldChar" {
                        match attr_val(e, "w:fldCharType").as_deref() {
                            Some("begin") => cur_has_fld_begin = true,
                            Some("end") => cur_has_fld_end = true,
                            _ => {}
                        }
                    }
                }
            }
            Event::End(_) => {
                if depth == 1 {
                    if let Some(s) = cur_start.take() {
                        let xml = body_inner[s..pos_after].to_string();
                        match cur_kind.take() {
                            Some("p") => {
                                let text = extract_plain_text_from_p_xml(&xml);
                                elements.push(BodyEl::Para {
                                    xml,
                                    text,
                                    style_id: cur_style_id.take(),
                                    has_sect_pr: cur_has_sect_pr,
                                    has_fld_begin: cur_has_fld_begin,
                                    has_fld_end: cur_has_fld_end,
                                });
                            }
                            Some("tbl") => elements.push(BodyEl::Table { xml }),
                            Some("sectPr") => trailing_sect_pr = xml,
                            _ => elements.push(BodyEl::Other { xml }),
                        }
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok((prefix, elements, format!("{trailing_sect_pr}{suffix}")))
}

pub(super) fn mark_para_xml_as_track(
    p_xml: &str,
    is_del: bool,
    author: &str,
    date: &str,
    next_id: &mut u64,
) -> String {
    let Some((open_tag, ppr, inner)) = split_paragraph_outer(p_xml) else {
        return p_xml.to_string();
    };
    let text = extract_plain_text_from_p_xml(p_xml);
    let rpr = extract_first_rpr_from_p(p_xml);
    let esc_author = escape_xml_attr(author);
    let mark_id = *next_id;
    let body_id = *next_id + 1;
    *next_id += 2;

    if is_del {
        let marker = format!(
            "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
            mark_id, esc_author, date
        );
        let new_ppr =
            inject_ppr_track_marker(if ppr.is_empty() { None } else { Some(&ppr) }, &marker);
        if text.is_empty() {
            format!("{open_tag}{new_ppr}{inner}</w:p>")
        } else {
            format!(
                "{open_tag}{new_ppr}<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:del></w:p>",
                body_id,
                esc_author,
                date,
                rpr.as_deref().unwrap_or(""),
                format_text_body_runs("w:delText", &text)
            )
        }
    } else {
        let marker = format!(
            "<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
            mark_id, esc_author, date
        );
        let new_ppr =
            inject_ppr_track_marker(if ppr.is_empty() { None } else { Some(&ppr) }, &marker);
        if text.is_empty() {
            format!("{open_tag}{new_ppr}{inner}</w:p>")
        } else {
            format!(
                "{open_tag}{new_ppr}<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:ins></w:p>",
                body_id,
                esc_author,
                date,
                rpr.as_deref().unwrap_or(""),
                format_text_body_runs("w:t", &text)
            )
        }
    }
}

fn extract_first_rpr_from_p(p_xml: &str) -> Option<String> {
    let r_start = p_xml.find("<w:r>").or_else(|| p_xml.find("<w:r "))?;
    let tag_end = p_xml[r_start..].find('>')?;
    let rest = &p_xml[r_start + tag_end + 1..];
    if rest.starts_with("<w:rPr>") || rest.starts_with("<w:rPr ") {
        let end = rest.find("</w:rPr>")?;
        return Some(rest[..end + "</w:rPr>".len()].to_string());
    }
    None
}

pub(super) fn diff_para_xml(
    base_p_xml: &str,
    prop_p_xml: &str,
    author: &str,
    date: &str,
    next_id: &mut u64,
) -> String {
    let Some((open_tag, ppr, _)) = split_paragraph_outer(base_p_xml) else {
        return base_p_xml.to_string();
    };
    let old_text = extract_plain_text_from_p_xml(base_p_xml);
    let new_text = extract_plain_text_from_p_xml(prop_p_xml);
    let rpr = extract_first_rpr_from_p(base_p_xml);
    let mut track_count = 0usize;
    let mut meta = TrackChangeMeta {
        author,
        date,
        next_id,
        track_count: &mut track_count,
    };
    let runs = render_diff_runs_xml(&old_text, &new_text, rpr.as_deref(), true, &mut meta);
    format!("{open_tag}{ppr}{runs}</w:p>")
}

pub(super) fn mark_table_xml_as_track(
    tbl_xml: &str,
    is_del: bool,
    author: &str,
    date: &str,
    next_id: &mut u64,
) -> String {
    let Ok((paras, _, _)) = scan_paragraphs(tbl_xml) else {
        return tbl_xml.to_string();
    };
    let mut out = String::with_capacity(tbl_xml.len() + 512);
    let mut cursor = 0usize;
    for p in paras {
        if p.start > cursor {
            out.push_str(&tbl_xml[cursor..p.start]);
        }
        let marked =
            mark_para_xml_as_track(&tbl_xml[p.start..p.end], is_del, author, date, next_id);
        out.push_str(&marked);
        cursor = p.end;
    }
    if cursor < tbl_xml.len() {
        out.push_str(&tbl_xml[cursor..]);
    }
    out
}

pub(super) fn diff_table_xml(
    base_tbl_xml: &str,
    prop_tbl_xml: &str,
    author: &str,
    date: &str,
    next_id: &mut u64,
) -> String {
    fn extract_rows(tbl: &str) -> Vec<(usize, usize)> {
        let mut rows = Vec::new();
        let mut cursor = 0usize;
        while let Some(rel) = tbl[cursor..].find("<w:tr>") {
            let s = cursor + rel;
            if let Some(rel_end) = tbl[s..].find("</w:tr>") {
                let e = s + rel_end + "</w:tr>".len();
                rows.push((s, e));
                cursor = e;
            } else {
                break;
            }
        }
        rows
    }
    fn extract_cells(tr: &str) -> Vec<(usize, usize)> {
        let mut cells = Vec::new();
        let mut cursor = 0usize;
        while let Some(rel) = tr[cursor..].find("<w:tc>") {
            let s = cursor + rel;
            if let Some(rel_end) = tr[s..].find("</w:tc>") {
                let e = s + rel_end + "</w:tc>".len();
                cells.push((s, e));
                cursor = e;
            } else {
                break;
            }
        }
        cells
    }

    let base_rows = extract_rows(base_tbl_xml);
    let prop_rows = extract_rows(prop_tbl_xml);
    if base_rows.is_empty() {
        return base_tbl_xml.to_string();
    }

    let mut out = String::with_capacity(base_tbl_xml.len() + 1024);
    let first_row_start = base_rows[0].0;
    let last_row_end = base_rows.last().unwrap().1;
    out.push_str(&base_tbl_xml[..first_row_start]);

    let shared = base_rows.len().min(prop_rows.len());
    for r in 0..shared {
        let b_tr = &base_tbl_xml[base_rows[r].0..base_rows[r].1];
        let p_tr = &prop_tbl_xml[prop_rows[r].0..prop_rows[r].1];
        let b_cells = extract_cells(b_tr);
        let p_cells = extract_cells(p_tr);
        if b_cells.is_empty() || b_cells.len() != p_cells.len() {
            out.push_str(b_tr);
            continue;
        }
        let mut cursor = 0usize;
        for c in 0..b_cells.len() {
            out.push_str(&b_tr[cursor..b_cells[c].0]);
            let b_tc = &b_tr[b_cells[c].0..b_cells[c].1];
            let p_tc = &p_tr[p_cells[c].0..p_cells[c].1];
            if let (Ok((bp, _, _)), Ok((pp, _, _))) = (scan_paragraphs(b_tc), scan_paragraphs(p_tc))
            {
                if let (Some(b0), Some(p0)) = (bp.first(), pp.first()) {
                    out.push_str(&b_tc[..b0.start]);
                    out.push_str(&diff_para_xml(
                        &b_tc[b0.start..b0.end],
                        &p_tc[p0.start..p0.end],
                        author,
                        date,
                        next_id,
                    ));
                    out.push_str(&b_tc[b0.end..]);
                } else {
                    out.push_str(b_tc);
                }
            } else {
                out.push_str(b_tc);
            }
            cursor = b_cells[c].1;
        }
        out.push_str(&b_tr[cursor..]);
    }

    for r in shared..base_rows.len() {
        let b_tr = &base_tbl_xml[base_rows[r].0..base_rows[r].1];
        out.push_str(&mark_table_xml_as_track(b_tr, true, author, date, next_id));
    }
    for r in shared..prop_rows.len() {
        let p_tr = &prop_tbl_xml[prop_rows[r].0..prop_rows[r].1];
        out.push_str(&mark_table_xml_as_track(p_tr, false, author, date, next_id));
    }

    out.push_str(&base_tbl_xml[last_row_end..]);
    out
}
