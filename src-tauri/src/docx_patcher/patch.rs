use crate::common::crypto::current_iso_utc;
use crate::common::text::{is_cjk_or_fullwidth, runs_plain_text};
use crate::common::xml::{
    attr_val, escape_xml_attr, escape_xml_text, local_name_bytes as local_name,
};
use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, SafeZipEntry as SafeDocxEntry, ZipLimits,
};
use crate::docx_compiler::compile_docx_bytes_with_assets;
use crate::models::{DocBlock, DocDocument, HeadingNumbering, StyleProfile};
use crate::numbering::{
    compute_heading_display, resolve_heading_display_text_for_export, ComputedHeadingDisplay,
};
use crate::ooxml::spec::{CT_COMMENTS, REL_COMMENTS, W_NS};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn read_docx_entries_safely<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Vec<SafeDocxEntry>, String> {
    read_archive_ordered_entries_safely(archive, ".docx", ZipLimits::default_archive())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphInfo {
    pub index: usize,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    pub in_table: bool,
    pub has_drawing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum DocxPatchOperation {
    ReplaceParagraph {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(rename = "newText", alias = "new_text")]
        new_text: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    FindReplace {
        find: String,
        replace: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurrence: Option<usize>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    InsertAfter {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        text: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "styleId",
            alias = "style_id"
        )]
        style_id: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    DeleteParagraph {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    AddComment {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "targetText",
            alias = "target_text"
        )]
        target_text: Option<String>,
        comment: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        author: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPatchResult {
    pub output_path: String,
    pub applied_count: usize,
    pub track_changes_count: usize,
    pub comments_added: usize,
    pub warnings: Vec<String>,
}

fn tokenize_cjk_aware(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if is_cjk_or_fullwidth(ch) {
            tokens.push(ch.to_string());
            i += 1;
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else if ch.is_whitespace() && ch != '\n' {
            let start = i;
            while i < chars.len() && chars[i].is_whitespace() && chars[i] != '\n' {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
        } else {
            tokens.push(ch.to_string());
            i += 1;
        }
    }
    tokens
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum DiffOp {
    Equal(String),
    Del(String),
    Ins(String),
}

fn compute_token_diff(old_text: &str, new_text: &str) -> Vec<DiffOp> {
    if old_text == new_text {
        return if old_text.is_empty() {
            Vec::new()
        } else {
            vec![DiffOp::Equal(old_text.to_string())]
        };
    }

    let old_toks = tokenize_cjk_aware(old_text);
    let new_toks = tokenize_cjk_aware(new_text);

    // Strip common prefix and suffix to keep DP compact
    let mut prefix = 0;
    while prefix < old_toks.len() && prefix < new_toks.len() && old_toks[prefix] == new_toks[prefix]
    {
        prefix += 1;
    }

    let mut old_end = old_toks.len();
    let mut new_end = new_toks.len();
    while old_end > prefix && new_end > prefix && old_toks[old_end - 1] == new_toks[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    let mut raw_ops: Vec<DiffOp> = Vec::new();
    for t in &old_toks[..prefix] {
        raw_ops.push(DiffOp::Equal(t.clone()));
    }

    let mid_old = &old_toks[prefix..old_end];
    let mid_new = &new_toks[prefix..new_end];
    let n = mid_old.len();
    let m = mid_new.len();

    if n == 0 && m == 0 {
        // nothing
    } else if n == 0 {
        raw_ops.push(DiffOp::Ins(mid_new.concat()));
    } else if m == 0 {
        raw_ops.push(DiffOp::Del(mid_old.concat()));
    } else if n.saturating_mul(m) > 400_000 {
        raw_ops.push(DiffOp::Del(mid_old.concat()));
        raw_ops.push(DiffOp::Ins(mid_new.concat()));
    } else {
        let cols = m + 1;
        let mut dp = vec![0u32; (n + 1) * cols];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                dp[i * cols + j] = if mid_old[i] == mid_new[j] {
                    1 + dp[(i + 1) * cols + (j + 1)]
                } else {
                    dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
                };
            }
        }
        let mut i = 0;
        let mut j = 0;
        while i < n && j < m {
            if mid_old[i] == mid_new[j] {
                raw_ops.push(DiffOp::Equal(mid_old[i].clone()));
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                raw_ops.push(DiffOp::Del(mid_old[i].clone()));
                i += 1;
            } else {
                raw_ops.push(DiffOp::Ins(mid_new[j].clone()));
                j += 1;
            }
        }
        while i < n {
            raw_ops.push(DiffOp::Del(mid_old[i].clone()));
            i += 1;
        }
        while j < m {
            raw_ops.push(DiffOp::Ins(mid_new[j].clone()));
            j += 1;
        }
    }

    for t in &old_toks[old_end..] {
        raw_ops.push(DiffOp::Equal(t.clone()));
    }

    // Coalesce consecutive ops of the same variant
    let mut merged: Vec<DiffOp> = Vec::new();
    for op in raw_ops {
        match (merged.last_mut(), op) {
            (Some(DiffOp::Equal(prev)), DiffOp::Equal(cur)) => prev.push_str(&cur),
            (Some(DiffOp::Del(prev)), DiffOp::Del(cur)) => prev.push_str(&cur),
            (Some(DiffOp::Ins(prev)), DiffOp::Ins(cur)) => prev.push_str(&cur),
            (_, op) => merged.push(op),
        }
    }
    merged
}

#[derive(Debug, Clone)]
struct ParsedParagraph {
    index: usize,
    start: usize,
    end: usize,
    open_tag: String,
    ppr_xml: Option<String>,
    first_rpr_xml: Option<String>,
    style_id: Option<String>,
    in_table: bool,
    tc_id: Option<usize>,
    has_drawing: bool,
    text: String,
    preserved_non_text_runs: Vec<String>,
}

type ScannedParagraphs = (Vec<ParsedParagraph>, HashMap<usize, usize>, u64);

fn scan_paragraphs(doc_xml: &str) -> Result<ScannedParagraphs, String> {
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

fn format_text_body_runs(tag: &str, text: &str) -> String {
    let parts: Vec<&str> = text.split('\n').collect();
    let mut out = String::new();
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            out.push_str("<w:br/>");
        }
        out.push('<');
        out.push_str(tag);
        out.push_str(" xml:space=\"preserve\">");
        out.push_str(&escape_xml_text(part));
        out.push_str("</");
        out.push_str(tag);
        out.push('>');
    }
    out
}

struct TrackChangeMeta<'a> {
    author: &'a str,
    date: &'a str,
    next_id: &'a mut u64,
    track_count: &'a mut usize,
}

fn render_diff_runs_xml(
    old_text: &str,
    new_text: &str,
    base_rpr: Option<&str>,
    as_track_change: bool,
    meta: &mut TrackChangeMeta<'_>,
) -> String {
    let rpr = base_rpr.unwrap_or("");
    if !as_track_change {
        return format!(
            "<w:r>{}{}</w:r>",
            rpr,
            format_text_body_runs("w:t", new_text)
        );
    }

    let ops = compute_token_diff(old_text, new_text);
    if ops.is_empty() {
        return format!("<w:r>{}<w:t xml:space=\"preserve\"/></w:r>", rpr);
    }

    let esc_author = escape_xml_attr(meta.author);
    let mut out = String::new();
    for op in ops {
        match op {
            DiffOp::Equal(t) => {
                out.push_str(&format!(
                    "<w:r>{}{}</w:r>",
                    rpr,
                    format_text_body_runs("w:t", &t)
                ));
            }
            DiffOp::Del(t) => {
                let id = *meta.next_id;
                *meta.next_id += 1;
                *meta.track_count += 1;
                out.push_str(&format!(
                    "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:del>",
                    id,
                    esc_author,
                    meta.date,
                    rpr,
                    format_text_body_runs("w:delText", &t)
                ));
            }
            DiffOp::Ins(t) => {
                let id = *meta.next_id;
                *meta.next_id += 1;
                *meta.track_count += 1;
                out.push_str(&format!(
                    "<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:ins>",
                    id,
                    esc_author,
                    meta.date,
                    rpr,
                    format_text_body_runs("w:t", &t)
                ));
            }
        }
    }
    out
}

fn strip_sect_pr_from_ppr(ppr: &str) -> String {
    if let (Some(s), Some(e)) = (ppr.find("<w:sectPr"), ppr.find("</w:sectPr>")) {
        let mut out = String::with_capacity(ppr.len());
        out.push_str(&ppr[..s]);
        out.push_str(&ppr[e + "</w:sectPr>".len()..]);
        out
    } else {
        ppr.to_string()
    }
}

fn inject_ppr_track_marker(ppr: Option<&str>, marker: &str) -> String {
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

fn split_paragraph_outer(p_xml: &str) -> Option<(String, String, String)> {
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

fn extract_plain_text_from_p_xml(p_xml: &str) -> String {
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

fn find_direct_run_match_and_wrap_comment(inner: &str, needle: &str, cid: u64) -> Option<String> {
    // Locate top-level <w:r>...</w:r> slices directly inside paragraph inner XML
    let mut reader = Reader::from_str(inner);
    let mut depth = 0usize;
    let mut run_start: Option<usize> = None;
    let mut rpr_start: Option<usize> = None;
    let mut current_rpr: Option<String> = None;
    let mut run_text = String::new();
    let mut in_t = false;
    let mut run_has_special = false;

    #[derive(Clone)]
    struct RunSpan {
        start: usize,
        end: usize,
        rpr: String,
        text: String,
        char_start: usize,
        char_end: usize,
    }

    let mut runs: Vec<RunSpan> = Vec::new();
    let mut total_chars = 0usize;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event() {
            Ok(e) => e,
            Err(_) => return None,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Start(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                depth += 1;
                if depth == 1 && local == b"r" {
                    run_start = Some(pos_before);
                    current_rpr = None;
                    run_text.clear();
                    in_t = false;
                    run_has_special = false;
                } else if run_start.is_some() {
                    if depth == 2 && local == b"rPr" {
                        rpr_start = Some(pos_before);
                    } else if local == b"t" && depth == 2 {
                        in_t = true;
                    } else if matches!(local, b"drawing" | b"pict" | b"fldChar" | b"instrText") {
                        run_has_special = true;
                    }
                }
            }
            Event::Empty(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if run_start.is_some()
                    && matches!(
                        local,
                        b"drawing" | b"pict" | b"fldChar" | b"br" | b"tab" | b"commentReference"
                    )
                {
                    run_has_special = true;
                }
            }
            Event::Text(ref e) => {
                if run_start.is_some() && in_t {
                    if let Ok(t) = e.unescape() {
                        run_text.push_str(&t);
                    }
                }
            }
            Event::End(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if run_start.is_some() {
                    if local == b"t" && depth == 2 {
                        in_t = false;
                    } else if depth == 2 && local == b"rPr" {
                        if let Some(s) = rpr_start.take() {
                            current_rpr = Some(inner[s..pos_after].to_string());
                        }
                    } else if depth == 1 && local == b"r" {
                        if let Some(rs) = run_start.take() {
                            if !run_has_special && !run_text.is_empty() {
                                let len = run_text.chars().count();
                                runs.push(RunSpan {
                                    start: rs,
                                    end: pos_after,
                                    rpr: current_rpr.take().unwrap_or_default(),
                                    text: std::mem::take(&mut run_text),
                                    char_start: total_chars,
                                    char_end: total_chars + len,
                                });
                                total_chars += len;
                            }
                        }
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Event::Eof => break,
            _ => {}
        }
    }

    if runs.is_empty() {
        return None;
    }

    let combined: String = runs.iter().map(|r| r.text.as_str()).collect();
    let byte_idx = combined.find(needle)?;
    let match_start_char = combined[..byte_idx].chars().count();
    let match_end_char = match_start_char + needle.chars().count();

    let first_idx = runs.iter().position(|r| r.char_end > match_start_char)?;
    let last_idx = runs.iter().rposition(|r| r.char_start < match_end_char)?;

    // Ensure no unrelated non-run elements sit strictly between first_idx and last_idx
    for w in runs[first_idx..=last_idx].windows(2) {
        if !inner[w[0].end..w[1].start].trim().is_empty() {
            return None;
        }
    }

    let mut replacement = String::new();
    let first_run = &runs[first_idx];
    let last_run = &runs[last_idx];
    let slice_start = first_run.start;
    let slice_end = last_run.end;

    // Prefix of first_run before match
    let local_start = match_start_char.saturating_sub(first_run.char_start);
    if local_start > 0 {
        let prefix: String = first_run.text.chars().take(local_start).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &prefix)
        ));
    }

    replacement.push_str(&format!("<w:commentRangeStart w:id=\"{}\"/>", cid));

    if first_idx == last_idx {
        let local_end = match_end_char.saturating_sub(first_run.char_start);
        let mid: String = first_run
            .text
            .chars()
            .skip(local_start)
            .take(local_end.saturating_sub(local_start))
            .collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &mid)
        ));
        replacement.push_str(&format!(
            "<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        ));
        let suffix: String = first_run.text.chars().skip(local_end).collect();
        if !suffix.is_empty() {
            replacement.push_str(&format!(
                "<w:r>{}{}</w:r>",
                first_run.rpr,
                format_text_body_runs("w:t", &suffix)
            ));
        }
    } else {
        let first_mid: String = first_run.text.chars().skip(local_start).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &first_mid)
        ));
        for mid_run in &runs[first_idx + 1..last_idx] {
            replacement.push_str(&inner[mid_run.start..mid_run.end]);
        }
        let local_end = match_end_char.saturating_sub(last_run.char_start);
        let last_mid: String = last_run.text.chars().take(local_end).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            last_run.rpr,
            format_text_body_runs("w:t", &last_mid)
        ));
        replacement.push_str(&format!(
            "<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        ));
        let suffix: String = last_run.text.chars().skip(local_end).collect();
        if !suffix.is_empty() {
            replacement.push_str(&format!(
                "<w:r>{}{}</w:r>",
                last_run.rpr,
                format_text_body_runs("w:t", &suffix)
            ));
        }
    }

    let mut out = String::with_capacity(inner.len() + replacement.len());
    out.push_str(&inner[..slice_start]);
    out.push_str(&replacement);
    out.push_str(&inner[slice_end..]);
    Some(out)
}

fn attach_comment_to_paragraph(
    p_xml: &str,
    target_text: Option<&str>,
    cid: u64,
    paragraph_index: usize,
    warnings: &mut Vec<String>,
) -> String {
    let Some((open_tag, ppr, inner)) = split_paragraph_outer(p_xml) else {
        return p_xml.to_string();
    };

    let new_inner = if let Some(needle) = target_text.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Some(wrapped) = find_direct_run_match_and_wrap_comment(&inner, needle, cid) {
            wrapped
        } else {
            warnings.push(format!(
                "段落 {} 中未找到可精确切分的批注目标 \"{}\"，已将批注挂载到整段",
                paragraph_index, needle
            ));
            format!(
                "<w:commentRangeStart w:id=\"{cid}\"/>{inner}<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
            )
        }
    } else {
        format!(
            "<w:commentRangeStart w:id=\"{cid}\"/>{inner}<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        )
    };

    format!("{open_tag}{ppr}{new_inner}</w:p>")
}

fn replace_occurrence_in_text(
    text: &str,
    find: &str,
    replace: &str,
    occurrence: Option<usize>,
    seen_matches: &mut usize,
) -> (String, bool) {
    if find.is_empty() {
        return (text.to_string(), false);
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    let mut changed = false;

    while let Some(rel_idx) = text[cursor..].find(find) {
        let abs_idx = cursor + rel_idx;
        *seen_matches += 1;
        let should_replace = match occurrence {
            None => true,
            Some(target) => *seen_matches == target.max(1),
        };
        out.push_str(&text[cursor..abs_idx]);
        if should_replace {
            out.push_str(replace);
            changed = true;
        } else {
            out.push_str(find);
        }
        cursor = abs_idx + find.len();
    }
    out.push_str(&text[cursor..]);
    (out, changed)
}

#[derive(Clone)]
struct PendingComment {
    id: u64,
    author: String,
    date: String,
    text: String,
}

fn build_comment_element_xml(c: &PendingComment) -> String {
    let initials: String = c
        .author
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .take(2)
        .collect();
    let mut xml = format!(
        "<w:comment w:id=\"{}\" w:author=\"{}\" w:date=\"{}\" w:initials=\"{}\">",
        c.id,
        escape_xml_attr(&c.author),
        c.date,
        escape_xml_attr(&initials)
    );
    for line in c.text.lines() {
        xml.push_str(&format!(
            "<w:p><w:r>{}</w:r></w:p>",
            format_text_body_runs("w:t", line)
        ));
    }
    if c.text.is_empty() {
        xml.push_str("<w:p><w:r><w:t xml:space=\"preserve\"/></w:r></w:p>");
    }
    xml.push_str("</w:comment>");
    xml
}

fn merge_comments_xml(existing: Option<&str>, comments: &[PendingComment]) -> Vec<u8> {
    let mut rendered = String::new();
    for c in comments {
        rendered.push_str(&build_comment_element_xml(c));
    }
    if let Some(raw) = existing {
        if let Some(pos) = raw.rfind("</w:comments>") {
            let mut out = String::with_capacity(raw.len() + rendered.len());
            out.push_str(&raw[..pos]);
            out.push_str(&rendered);
            out.push_str(&raw[pos..]);
            return out.into_bytes();
        }
        if let Some(pos) = raw.rfind("/>") {
            if raw[..pos].contains("<w:comments") {
                let mut out = String::with_capacity(raw.len() + rendered.len() + 16);
                out.push_str(&raw[..pos]);
                out.push('>');
                out.push_str(&rendered);
                out.push_str("</w:comments>");
                return out.into_bytes();
            }
        }
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:comments xmlns:w=\"{W_NS}\">{rendered}</w:comments>"
    )
    .into_bytes()
}

fn ensure_comments_rel(rels_xml: &str) -> Vec<u8> {
    if rels_xml.contains(REL_COMMENTS) {
        return rels_xml.as_bytes().to_vec();
    }

    // Find max rIdN
    let mut max_rid: u64 = 0;
    let mut rest = rels_xml;
    while let Some(pos) = rest.find("Id=\"rId") {
        let after = &rest[pos + 7..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<u64>() {
            max_rid = max_rid.max(n);
        }
        rest = after;
    }
    let next_rid = max_rid + 1;
    let rel_tag = format!(
        "<Relationship Id=\"rId{}\" Type=\"{}\" Target=\"comments.xml\"/>",
        next_rid, REL_COMMENTS
    );

    if let Some(pos) = rels_xml.rfind("</Relationships>") {
        let mut out = String::with_capacity(rels_xml.len() + rel_tag.len());
        out.push_str(&rels_xml[..pos]);
        out.push_str(&rel_tag);
        out.push_str(&rels_xml[pos..]);
        return out.into_bytes();
    }
    rels_xml.as_bytes().to_vec()
}

fn ensure_comments_content_type(ct_xml: &str) -> Vec<u8> {
    if ct_xml.contains("/word/comments.xml") {
        return ct_xml.as_bytes().to_vec();
    }
    let override_tag =
        format!("<Override PartName=\"/word/comments.xml\" ContentType=\"{CT_COMMENTS}\"/>");
    if let Some(pos) = ct_xml.rfind("</Types>") {
        let mut out = String::with_capacity(ct_xml.len() + override_tag.len());
        out.push_str(&ct_xml[..pos]);
        out.push_str(&override_tag);
        out.push_str(&ct_xml[pos..]);
        return out.into_bytes();
    }
    ct_xml.as_bytes().to_vec()
}

fn max_comment_id_in_xml(xml: &str) -> u64 {
    let mut reader = Reader::from_str(xml);
    let mut max_id = 0u64;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == b"comment" {
                    if let Some(v) = attr_val(e, "w:id") {
                        if let Ok(n) = v.parse::<u64>() {
                            max_id = max_id.max(n);
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    max_id
}

pub fn patch_docx(
    source_path: &str,
    output_path: &str,
    operations: Vec<DocxPatchOperation>,
    author: Option<String>,
) -> Result<DocxPatchResult, String> {
    let entries = {
        let file = File::open(source_path).map_err(|e| format!("读取源 .docx 失败: {e}"))?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .docx 压缩包: {e}"))?;
        read_docx_entries_safely(&mut archive)?
    };

    let doc_xml = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/document.xml")
        .ok_or_else(|| "源 .docx 缺少 word/document.xml".to_string())
        .and_then(|e| {
            std::str::from_utf8(&e.bytes)
                .map(|s| s.to_string())
                .map_err(|err| format!("读取 word/document.xml 失败: {err}"))
        })?;

    let existing_comments_xml = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/comments.xml")
        .and_then(|e| std::str::from_utf8(&e.bytes).ok().map(|s| s.to_string()));

    let (paragraphs, tc_p_counts, mut max_rev_id) = scan_paragraphs(&doc_xml)?;
    if let Some(ref cxml) = existing_comments_xml {
        max_rev_id = max_rev_id.max(max_comment_id_in_xml(cxml));
    }

    let mut next_id = max_rev_id + 1;
    let default_author = author
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("OneDoc AI")
        .to_string();
    let date = current_iso_utc();

    #[derive(Clone)]
    struct ParaState {
        orig: ParsedParagraph,
        current_xml: String,
        current_text: String,
        deleted_hard: bool,
        deleted_tracked: bool,
        inserted_after: Vec<String>,
    }

    let mut states: Vec<ParaState> = paragraphs
        .into_iter()
        .map(|p| {
            let current_xml = doc_xml[p.start..p.end].to_string();
            let current_text = p.text.clone();
            ParaState {
                orig: p,
                current_xml,
                current_text,
                deleted_hard: false,
                deleted_tracked: false,
                inserted_after: Vec::new(),
            }
        })
        .collect();

    let mut tc_remaining_counts = tc_p_counts;
    let mut applied_count = 0usize;
    let mut track_changes_count = 0usize;
    let mut pending_comments: Vec<PendingComment> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    for op in operations {
        match op {
            DocxPatchOperation::ReplaceParagraph {
                paragraph_index,
                new_text,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "replace_paragraph: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard || st.deleted_tracked {
                    warnings.push(format!(
                        "replace_paragraph: 段落 {} 已被删除，跳过替换",
                        paragraph_index
                    ));
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                let mut meta = TrackChangeMeta {
                    author: &default_author,
                    date: &date,
                    next_id: &mut next_id,
                    track_count: &mut track_changes_count,
                };
                let runs_xml = render_diff_runs_xml(
                    &st.current_text,
                    &new_text,
                    st.orig.first_rpr_xml.as_deref(),
                    track,
                    &mut meta,
                );
                let preserved: String = st.orig.preserved_non_text_runs.concat();
                let ppr = st.orig.ppr_xml.as_deref().unwrap_or("");
                st.current_xml =
                    format!("{}{}{}{}</w:p>", st.orig.open_tag, ppr, runs_xml, preserved);
                st.current_text = new_text;
                applied_count += 1;
            }
            DocxPatchOperation::FindReplace {
                find,
                replace,
                occurrence,
                as_track_change,
            } => {
                if find.is_empty() {
                    warnings.push("find_replace: 查找内容不能为空".to_string());
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                let mut seen_matches = 0usize;
                let mut matched_any = false;
                for st in states.iter_mut() {
                    if st.deleted_hard || st.deleted_tracked {
                        continue;
                    }
                    let (new_text, changed) = replace_occurrence_in_text(
                        &st.current_text,
                        &find,
                        &replace,
                        occurrence,
                        &mut seen_matches,
                    );
                    if changed {
                        matched_any = true;
                        let mut meta = TrackChangeMeta {
                            author: &default_author,
                            date: &date,
                            next_id: &mut next_id,
                            track_count: &mut track_changes_count,
                        };
                        let runs_xml = render_diff_runs_xml(
                            &st.current_text,
                            &new_text,
                            st.orig.first_rpr_xml.as_deref(),
                            track,
                            &mut meta,
                        );
                        let preserved: String = st.orig.preserved_non_text_runs.concat();
                        let ppr = st.orig.ppr_xml.as_deref().unwrap_or("");
                        st.current_xml =
                            format!("{}{}{}{}</w:p>", st.orig.open_tag, ppr, runs_xml, preserved);
                        st.current_text = new_text;
                        applied_count += 1;
                    }
                }
                if !matched_any {
                    warnings.push(format!("find_replace: 未找到匹配文本 \"{}\"", find));
                }
            }
            DocxPatchOperation::InsertAfter {
                paragraph_index,
                text,
                style_id,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "insert_after: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                let track = as_track_change.unwrap_or(true);
                let base_ppr = if let Some(ref sid) = style_id {
                    format!(
                        "<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>",
                        escape_xml_attr(sid)
                    )
                } else if let Some(ref orig_ppr) = st.orig.ppr_xml {
                    strip_sect_pr_from_ppr(orig_ppr)
                } else {
                    String::new()
                };
                let rpr = st.orig.first_rpr_xml.as_deref().unwrap_or("");
                let new_para_xml = if track {
                    let p_mark_id = next_id;
                    let run_ins_id = next_id + 1;
                    next_id += 2;
                    track_changes_count += 1;
                    let esc_author = escape_xml_attr(&default_author);
                    let marker = format!(
                        "<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
                        p_mark_id, esc_author, date
                    );
                    let ppr = inject_ppr_track_marker(
                        if base_ppr.is_empty() {
                            None
                        } else {
                            Some(&base_ppr)
                        },
                        &marker,
                    );
                    format!(
                        "<w:p>{}<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:ins></w:p>",
                        ppr,
                        run_ins_id,
                        esc_author,
                        date,
                        rpr,
                        format_text_body_runs("w:t", &text)
                    )
                } else {
                    format!(
                        "<w:p>{}<w:r>{}{}</w:r></w:p>",
                        base_ppr,
                        rpr,
                        format_text_body_runs("w:t", &text)
                    )
                };
                st.inserted_after.push(new_para_xml);
                applied_count += 1;
            }
            DocxPatchOperation::DeleteParagraph {
                paragraph_index,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "delete_paragraph: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard || st.deleted_tracked {
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                if track {
                    let p_mark_id = next_id;
                    let del_id = next_id + 1;
                    next_id += 2;
                    track_changes_count += 1;
                    let esc_author = escape_xml_attr(&default_author);
                    let marker = format!(
                        "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
                        p_mark_id, esc_author, date
                    );
                    let ppr = inject_ppr_track_marker(st.orig.ppr_xml.as_deref(), &marker);
                    let rpr = st.orig.first_rpr_xml.as_deref().unwrap_or("");
                    let del_body = if st.current_text.is_empty() {
                        String::new()
                    } else {
                        format!(
                            "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:del>",
                            del_id,
                            esc_author,
                            date,
                            rpr,
                            format_text_body_runs("w:delText", &st.current_text)
                        )
                    };
                    st.current_xml = format!("{}{}{}</w:p>", st.orig.open_tag, ppr, del_body);
                    st.current_text.clear();
                    st.deleted_tracked = true;
                    applied_count += 1;
                } else {
                    if let Some(tid) = st.orig.tc_id {
                        let count = tc_remaining_counts.entry(tid).or_insert(1);
                        if *count <= 1 {
                            st.current_xml = format!(
                                "{}{}</w:p>",
                                st.orig.open_tag,
                                st.orig.ppr_xml.as_deref().unwrap_or("")
                            );
                            st.current_text.clear();
                            warnings.push(format!(
                                "delete_paragraph: 段落 {} 为表格单元格唯一段落，已清空内容并保留空段落占位以保持结构有效",
                                paragraph_index
                            ));
                            applied_count += 1;
                            continue;
                        }
                        *count -= 1;
                    }
                    st.deleted_hard = true;
                    st.current_xml.clear();
                    st.current_text.clear();
                    applied_count += 1;
                }
            }
            DocxPatchOperation::AddComment {
                paragraph_index,
                target_text,
                comment,
                author: op_author,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "add_comment: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard {
                    warnings.push(format!(
                        "add_comment: 段落 {} 已被删除，无法添加批注",
                        paragraph_index
                    ));
                    continue;
                }
                let cid = next_id;
                next_id += 1;
                let comment_author = op_author
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&default_author)
                    .to_string();
                st.current_xml = attach_comment_to_paragraph(
                    &st.current_xml,
                    target_text.as_deref(),
                    cid,
                    paragraph_index,
                    &mut warnings,
                );
                pending_comments.push(PendingComment {
                    id: cid,
                    author: comment_author,
                    date: date.clone(),
                    text: comment,
                });
                applied_count += 1;
            }
        }
    }

    // Splice updated paragraphs back into word/document.xml, keeping everything else byte-for-byte
    let mut new_doc_xml = String::with_capacity(doc_xml.len() + 2048);
    let mut cursor = 0usize;
    for st in &states {
        if st.orig.start > cursor {
            new_doc_xml.push_str(&doc_xml[cursor..st.orig.start]);
        }
        new_doc_xml.push_str(&st.current_xml);
        for ins_p in &st.inserted_after {
            new_doc_xml.push_str(ins_p);
        }
        cursor = st.orig.end;
    }
    if cursor < doc_xml.len() {
        new_doc_xml.push_str(&doc_xml[cursor..]);
    }

    let comments_added = pending_comments.len();
    let updated_comments_bytes = if comments_added > 0 {
        Some(merge_comments_xml(
            existing_comments_xml.as_deref(),
            &pending_comments,
        ))
    } else {
        None
    };

    // Rebuild ZIP preserving every untouched entry byte-for-byte
    let out_buf = Cursor::new(Vec::new());
    let mut zip_out = ZipWriter::new(out_buf);
    let mut wrote_comments = false;

    for entry in entries {
        let opts = SimpleFileOptions::default().compression_method(entry.compression);

        if entry.is_dir {
            zip_out
                .add_directory(&entry.name, opts)
                .map_err(|e| e.to_string())?;
            continue;
        }

        let final_bytes: Vec<u8> = if entry.name == "word/document.xml" {
            new_doc_xml.as_bytes().to_vec()
        } else if entry.name == "word/comments.xml" {
            wrote_comments = true;
            updated_comments_bytes.clone().unwrap_or(entry.bytes)
        } else if entry.name == "word/_rels/document.xml.rels" && comments_added > 0 {
            let s = String::from_utf8_lossy(&entry.bytes);
            ensure_comments_rel(&s)
        } else if entry.name == "[Content_Types].xml" && comments_added > 0 {
            let s = String::from_utf8_lossy(&entry.bytes);
            ensure_comments_content_type(&s)
        } else {
            entry.bytes
        };

        zip_out
            .start_file(&entry.name, opts)
            .map_err(|e| e.to_string())?;
        zip_out.write_all(&final_bytes).map_err(|e| e.to_string())?;
    }

    if let Some(ref cbytes) = updated_comments_bytes {
        if !wrote_comments {
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip_out
                .start_file("word/comments.xml", opts)
                .map_err(|e| e.to_string())?;
            zip_out.write_all(cbytes).map_err(|e| e.to_string())?;
        }
    }

    let final_zip_bytes = zip_out.finish().map_err(|e| e.to_string())?.into_inner();
    let out_p = Path::new(output_path);
    if let Some(parent) = out_p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    fs::write(out_p, final_zip_bytes).map_err(|e| format!("写入导出文件失败: {e}"))?;

    Ok(DocxPatchResult {
        output_path: output_path.to_string(),
        applied_count,
        track_changes_count,
        comments_added,
        warnings,
    })
}

// ============================================================================
// export_docx_redline (AST comparison + compiled DOCX track changes)
// ============================================================================

#[derive(Debug, Clone)]
struct BlockSummary {
    id: String,
    kind: String,
    level: u8,
    text: String,
    display_text: String,
    list_items: Vec<String>,
    has_caption: bool,
}

fn summarize_block(
    block: &DocBlock,
    numbering: &HeadingNumbering,
    heading_display: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
) -> BlockSummary {
    match block {
        DocBlock::Title { id, text } => BlockSummary {
            id: id.clone(),
            kind: "title".to_string(),
            level: 1,
            text: text.clone(),
            display_text: text.clone(),
            list_items: Vec::new(),
            has_caption: false,
        },
        DocBlock::Subtitle { id, text } => BlockSummary {
            id: id.clone(),
            kind: "subtitle".to_string(),
            level: 1,
            text: text.clone(),
            display_text: text.clone(),
            list_items: Vec::new(),
            has_caption: false,
        },
        DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            ..
        } => {
            let lvl = (*level).clamp(1, 4);
            let display_text = resolve_heading_display_text_for_export(
                id,
                lvl,
                text,
                num_prefix.as_deref(),
                numbering,
                heading_display,
            );
            let clean_text = heading_display
                .and_then(|map| map.get(id))
                .map(|entry| entry.text.clone())
                .unwrap_or_else(|| text.clone());
            BlockSummary {
                id: id.clone(),
                kind: "heading".to_string(),
                level: *level,
                text: clean_text,
                display_text,
                list_items: Vec::new(),
                has_caption: false,
            }
        }
        DocBlock::Paragraph { id, runs, .. } => {
            let text = runs_plain_text(runs);
            BlockSummary {
                id: id.clone(),
                kind: "paragraph".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                list_items: Vec::new(),
                has_caption: false,
            }
        }
        DocBlock::Quote {
            id, title, text, ..
        } => {
            let trimmed_title = title.as_deref().map(str::trim).unwrap_or("");
            let combined = if trimmed_title.is_empty() {
                text.clone()
            } else {
                format!("{trimmed_title}\n{text}")
            };
            BlockSummary {
                id: id.clone(),
                kind: "quote".to_string(),
                level: 1,
                display_text: combined.clone(),
                text: combined,
                list_items: Vec::new(),
                has_caption: false,
            }
        }
        DocBlock::CodeBlock { id, code, .. } => BlockSummary {
            id: id.clone(),
            kind: "code_block".to_string(),
            level: 1,
            text: code.clone(),
            display_text: code.clone(),
            list_items: Vec::new(),
            has_caption: false,
        },
        DocBlock::List { id, items, .. } => {
            let list_items: Vec<String> = items.iter().map(|it| runs_plain_text(it)).collect();
            let text = list_items.join("\n");
            BlockSummary {
                id: id.clone(),
                kind: "list".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                list_items,
                has_caption: false,
            }
        }
        DocBlock::Table {
            id,
            caption,
            headers,
            rows,
            ..
        } => {
            let has_caption = caption.as_deref().is_some_and(|s| !s.trim().is_empty());
            let mut all_rows: Vec<&[String]> = Vec::new();
            if !headers.is_empty() {
                all_rows.push(headers.as_slice());
            }
            for r in rows {
                all_rows.push(r.as_slice());
            }
            let flat = all_rows
                .iter()
                .map(|r| r.join(" | "))
                .collect::<Vec<_>>()
                .join("\n");
            BlockSummary {
                id: id.clone(),
                kind: "table".to_string(),
                level: 1,
                display_text: flat.clone(),
                text: flat,
                list_items: Vec::new(),
                has_caption,
            }
        }
        DocBlock::Image {
            id, alt, caption, ..
        } => {
            let cap = caption.as_deref().filter(|s| !s.trim().is_empty());
            let text = cap
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| alt.clone().unwrap_or_default());
            BlockSummary {
                id: id.clone(),
                kind: "image".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                list_items: Vec::new(),
                has_caption: cap.is_some(),
            }
        }
        DocBlock::Divider { id, .. } => BlockSummary {
            id: id.clone(),
            kind: "divider".to_string(),
            level: 1,
            text: String::new(),
            display_text: String::new(),
            list_items: Vec::new(),
            has_caption: false,
        },
        DocBlock::PageBreak { id } => BlockSummary {
            id: id.clone(),
            kind: "page_break".to_string(),
            level: 1,
            text: String::new(),
            display_text: String::new(),
            list_items: Vec::new(),
            has_caption: false,
        },
        DocBlock::SectionBreak { id, label, .. } => {
            let text = label.clone().unwrap_or_default();
            BlockSummary {
                id: id.clone(),
                kind: "section_break".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                list_items: Vec::new(),
                has_caption: false,
            }
        }
        DocBlock::Toc { id, title, .. } => {
            let text = title.clone().unwrap_or_default();
            BlockSummary {
                id: id.clone(),
                kind: "toc".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                list_items: Vec::new(),
                has_caption: false,
            }
        }
    }
}

fn cjk_bigram_dice(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let grams = |s: &str| -> HashSet<String> {
        let chars: Vec<char> = s.chars().filter(|c| !c.is_whitespace()).collect();
        let mut set = HashSet::new();
        if chars.len() == 1 {
            set.insert(chars[0].to_string());
        } else {
            for w in chars.windows(2) {
                set.insert(w.iter().collect());
            }
        }
        set
    };
    let ga = grams(a);
    let gb = grams(b);
    if ga.is_empty() && gb.is_empty() {
        return 1.0;
    }
    if ga.is_empty() || gb.is_empty() {
        return 0.0;
    }
    let inter = ga.intersection(&gb).count();
    (2.0 * inter as f64) / (ga.len() + gb.len()) as f64
}

fn block_similarity(a: &BlockSummary, b: &BlockSummary) -> f64 {
    if a.kind != b.kind {
        return 0.0;
    }
    if a.kind == "heading" && a.level != b.level {
        return 0.0;
    }
    let sim = cjk_bigram_dice(&a.text, &b.text);
    let threshold = if a.kind == "heading" { 0.30 } else { 0.35 };
    if sim >= threshold {
        sim
    } else {
        0.0
    }
}

#[derive(Debug, Clone)]
enum AlignedBlock {
    Unchanged(usize),
    Modified(usize, usize),
    Deleted(usize),
    Added(usize),
}

fn align_blocks(base: &[BlockSummary], prop: &[BlockSummary]) -> Vec<AlignedBlock> {
    // 1. Find exact ID anchors in increasing order
    let mut prop_by_id: HashMap<&str, usize> = HashMap::new();
    for (j, b) in prop.iter().enumerate() {
        if !b.id.is_empty() {
            prop_by_id.entry(b.id.as_str()).or_insert(j);
        }
    }
    let mut anchors: Vec<(usize, usize)> = Vec::new();
    let mut last_j = 0usize;
    for (i, b) in base.iter().enumerate() {
        if let Some(&j) = prop_by_id.get(b.id.as_str()) {
            if j >= last_j {
                anchors.push((i, j));
                last_j = j + 1;
            }
        }
    }

    let mut out = Vec::new();
    let mut bi = 0usize;
    let mut pj = 0usize;

    let align_gap = |b_slice: &[BlockSummary],
                     p_slice: &[BlockSummary],
                     b_off: usize,
                     p_off: usize,
                     out: &mut Vec<AlignedBlock>| {
        let n = b_slice.len();
        let m = p_slice.len();
        if n == 0 {
            for j in 0..m {
                out.push(AlignedBlock::Added(p_off + j));
            }
            return;
        }
        if m == 0 {
            for i in 0..n {
                out.push(AlignedBlock::Deleted(b_off + i));
            }
            return;
        }
        let cols = m + 1;
        let mut dp = vec![0.0f64; (n + 1) * cols];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                let mut best = dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)]);
                let sim = block_similarity(&b_slice[i], &p_slice[j]);
                if sim > 0.0 {
                    best = best.max(sim + dp[(i + 1) * cols + (j + 1)]);
                }
                dp[i * cols + j] = best;
            }
        }
        let mut i = 0;
        let mut j = 0;
        while i < n && j < m {
            let sim = block_similarity(&b_slice[i], &p_slice[j]);
            let diag = if sim > 0.0 {
                sim + dp[(i + 1) * cols + (j + 1)]
            } else {
                -1.0
            };
            let cur = dp[i * cols + j];
            if sim > 0.0 && (diag - cur).abs() < 1e-6 {
                if b_slice[i].display_text == p_slice[j].display_text
                    && b_slice[i].kind == p_slice[j].kind
                    && b_slice[i].level == p_slice[j].level
                {
                    out.push(AlignedBlock::Unchanged(b_off + i));
                } else {
                    out.push(AlignedBlock::Modified(b_off + i, p_off + j));
                }
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                out.push(AlignedBlock::Deleted(b_off + i));
                i += 1;
            } else {
                out.push(AlignedBlock::Added(p_off + j));
                j += 1;
            }
        }
        while i < n {
            out.push(AlignedBlock::Deleted(b_off + i));
            i += 1;
        }
        while j < m {
            out.push(AlignedBlock::Added(p_off + j));
            j += 1;
        }
    };

    for (ai, aj) in anchors {
        align_gap(&base[bi..ai], &prop[pj..aj], bi, pj, &mut out);
        if base[ai].display_text == prop[aj].display_text
            && base[ai].kind == prop[aj].kind
            && base[ai].level == prop[aj].level
        {
            out.push(AlignedBlock::Unchanged(ai));
        } else {
            out.push(AlignedBlock::Modified(ai, aj));
        }
        bi = ai + 1;
        pj = aj + 1;
    }
    align_gap(&base[bi..], &prop[pj..], bi, pj, &mut out);
    out
}

#[derive(Debug, Clone)]
enum BodyEl {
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

fn extract_body_elements(doc_xml: &str) -> Result<(String, Vec<BodyEl>, String), String> {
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

fn map_blocks_to_body_slices(blocks: &[BlockSummary], elements: &[BodyEl]) -> Vec<Vec<usize>> {
    let mut result = Vec::with_capacity(blocks.len());
    let mut idx = 0usize;
    let mut seen_non_section_block = false;
    let mut merged_leading_section_break = false;

    for b in blocks {
        let mut indices = Vec::new();
        if b.kind != "section_break" {
            seen_non_section_block = true;
        }
        match b.kind.as_str() {
            "list" => {
                for _ in 0..b.list_items.len() {
                    if idx < elements.len() {
                        indices.push(idx);
                        idx += 1;
                    }
                }
            }
            "table" => {
                if b.has_caption
                    && idx < elements.len()
                    && matches!(elements[idx], BodyEl::Para { .. })
                {
                    indices.push(idx);
                    idx += 1;
                }
                if idx < elements.len() && matches!(elements[idx], BodyEl::Table { .. }) {
                    indices.push(idx);
                    idx += 1;
                }
                if idx < elements.len() {
                    if let BodyEl::Para { ref text, .. } = elements[idx] {
                        if text.trim().is_empty() {
                            indices.push(idx);
                            idx += 1;
                        }
                    }
                }
            }
            "image" => {
                if idx < elements.len() {
                    indices.push(idx);
                    idx += 1;
                }
                if b.has_caption && idx < elements.len() {
                    if let BodyEl::Para { ref style_id, .. } = elements[idx] {
                        if style_id.as_deref() == Some("OneDocCaption") {
                            indices.push(idx);
                            idx += 1;
                        }
                    }
                }
            }
            "toc" => {
                // Consume title + complex TOC field paragraphs up to fldChar end
                if idx < elements.len() {
                    indices.push(idx);
                    let mut in_field = matches!(
                        elements[idx],
                        BodyEl::Para {
                            has_fld_begin: true,
                            has_fld_end: false,
                            ..
                        }
                    );
                    idx += 1;
                    while idx < elements.len() {
                        if let BodyEl::Para {
                            has_fld_begin,
                            has_fld_end,
                            ..
                        } = elements[idx]
                        {
                            if in_field || has_fld_begin {
                                indices.push(idx);
                                idx += 1;
                                if has_fld_end {
                                    break;
                                }
                                in_field = true;
                                continue;
                            }
                        }
                        break;
                    }
                }
            }
            "section_break" => {
                // docx_compiler merges the first leading SectionBreak into section 0 without
                // emitting an inline <w:p><w:pPr><w:sectPr> paragraph; subsequent section breaks
                // emit a single inline sectPr paragraph.
                if !seen_non_section_block && !merged_leading_section_break {
                    merged_leading_section_break = true;
                } else if idx < elements.len()
                    && matches!(
                        elements[idx],
                        BodyEl::Para {
                            has_sect_pr: true,
                            ..
                        }
                    )
                {
                    indices.push(idx);
                    idx += 1;
                }
            }
            _ => {
                if idx < elements.len() {
                    indices.push(idx);
                    idx += 1;
                }
            }
        }
        result.push(indices);
    }

    result
}

fn mark_para_xml_as_track(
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

fn diff_para_xml(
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

fn mark_table_xml_as_track(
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

fn diff_table_xml(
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

pub fn export_docx_redline(
    base_doc: &DocDocument,
    proposed_doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    author: Option<String>,
    od_path: Option<String>,
) -> Result<String, String> {
    let assets_map = match od_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if Path::new(p).is_file() => {
            Some(crate::od_format::load_od_assets_map(Path::new(p))?)
        }
        _ => None,
    };
    let base_bytes = compile_docx_bytes_with_assets(base_doc, style, None, assets_map.as_ref())?;
    let prop_bytes =
        compile_docx_bytes_with_assets(proposed_doc, style, None, assets_map.as_ref())?;

    let mut base_zip = ZipArchive::new(Cursor::new(&base_bytes))
        .map_err(|e| format!("解析基准 .docx 失败: {e}"))?;
    let mut prop_zip = ZipArchive::new(Cursor::new(&prop_bytes))
        .map_err(|e| format!("解析修订版 .docx 失败: {e}"))?;

    let base_entries = read_docx_entries_safely(&mut base_zip)?;
    let prop_entries = read_docx_entries_safely(&mut prop_zip)?;

    let base_xml = base_entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/document.xml")
        .ok_or_else(|| "基准 .docx 缺少 word/document.xml".to_string())
        .and_then(|e| {
            std::str::from_utf8(&e.bytes)
                .map(|s| s.to_string())
                .map_err(|err| format!("读取基准 word/document.xml 失败: {err}"))
        })?;

    let prop_xml = prop_entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/document.xml")
        .ok_or_else(|| "修订版 .docx 缺少 word/document.xml".to_string())
        .and_then(|e| {
            std::str::from_utf8(&e.bytes)
                .map(|s| s.to_string())
                .map_err(|err| format!("读取修订版 word/document.xml 失败: {err}"))
        })?;

    let (body_prefix, base_elements, body_suffix) = extract_body_elements(&base_xml)?;
    let (_, prop_elements, _) = extract_body_elements(&prop_xml)?;

    let base_heading_display = if style.numbering.enabled {
        Some(compute_heading_display(&base_doc.blocks, &style.numbering))
    } else {
        None
    };
    let prop_heading_display = if style.numbering.enabled {
        Some(compute_heading_display(
            &proposed_doc.blocks,
            &style.numbering,
        ))
    } else {
        None
    };
    let base_summaries: Vec<BlockSummary> = base_doc
        .blocks
        .iter()
        .map(|b| summarize_block(b, &style.numbering, base_heading_display.as_ref()))
        .collect();
    let prop_summaries: Vec<BlockSummary> = proposed_doc
        .blocks
        .iter()
        .map(|b| summarize_block(b, &style.numbering, prop_heading_display.as_ref()))
        .collect();

    let base_map = map_blocks_to_body_slices(&base_summaries, &base_elements);
    let prop_map = map_blocks_to_body_slices(&prop_summaries, &prop_elements);
    let aligned = align_blocks(&base_summaries, &prop_summaries);

    let author_str = author
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("OneDoc AI");
    let date = current_iso_utc();
    let mut next_id = 1u64;

    let mut body_out = String::new();
    body_out.push_str(&body_prefix);

    let emit_deleted_block = |bi: usize, out: &mut String, next_id: &mut u64| {
        for &ei in &base_map[bi] {
            match &base_elements[ei] {
                BodyEl::Para { xml, .. } => {
                    out.push_str(&mark_para_xml_as_track(
                        xml, true, author_str, &date, next_id,
                    ));
                }
                BodyEl::Table { xml } => {
                    out.push_str(&mark_table_xml_as_track(
                        xml, true, author_str, &date, next_id,
                    ));
                }
                BodyEl::Other { xml } => out.push_str(xml),
            }
        }
    };

    let emit_added_block = |pi: usize, out: &mut String, next_id: &mut u64| {
        if prop_summaries[pi].kind == "image" {
            let label = if prop_summaries[pi].text.is_empty() {
                "新增图片".to_string()
            } else {
                format!("新增图片: {}", prop_summaries[pi].text)
            };
            let id1 = *next_id;
            let id2 = *next_id + 1;
            *next_id += 2;
            let esc_a = escape_xml_attr(author_str);
            out.push_str(&format!(
                "<w:p><w:pPr><w:rPr><w:ins w:id=\"{id1}\" w:author=\"{esc_a}\" w:date=\"{date}\"/></w:rPr></w:pPr><w:ins w:id=\"{id2}\" w:author=\"{esc_a}\" w:date=\"{date}\"><w:r>{}</w:r></w:ins></w:p>",
                format_text_body_runs("w:t", &label)
            ));
            return;
        }
        for &ei in &prop_map[pi] {
            match &prop_elements[ei] {
                BodyEl::Para { xml, .. } => {
                    out.push_str(&mark_para_xml_as_track(
                        xml, false, author_str, &date, next_id,
                    ));
                }
                BodyEl::Table { xml } => {
                    out.push_str(&mark_table_xml_as_track(
                        xml, false, author_str, &date, next_id,
                    ));
                }
                BodyEl::Other { xml } => out.push_str(xml),
            }
        }
    };

    for entry in aligned {
        match entry {
            AlignedBlock::Unchanged(bi) => {
                for &ei in &base_map[bi] {
                    match &base_elements[ei] {
                        BodyEl::Para { xml, .. }
                        | BodyEl::Table { xml }
                        | BodyEl::Other { xml } => body_out.push_str(xml),
                    }
                }
            }
            AlignedBlock::Deleted(bi) => emit_deleted_block(bi, &mut body_out, &mut next_id),
            AlignedBlock::Added(pi) => emit_added_block(pi, &mut body_out, &mut next_id),
            AlignedBlock::Modified(bi, pi) => {
                let b_idxs = &base_map[bi];
                let p_idxs = &prop_map[pi];
                match base_summaries[bi].kind.as_str() {
                    "list" => {
                        let shared = b_idxs.len().min(p_idxs.len());
                        for k in 0..shared {
                            if let (
                                BodyEl::Para { xml: bxml, .. },
                                BodyEl::Para { xml: pxml, .. },
                            ) = (&base_elements[b_idxs[k]], &prop_elements[p_idxs[k]])
                            {
                                body_out.push_str(&diff_para_xml(
                                    bxml,
                                    pxml,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                        for k in shared..b_idxs.len() {
                            if let BodyEl::Para { xml, .. } = &base_elements[b_idxs[k]] {
                                body_out.push_str(&mark_para_xml_as_track(
                                    xml,
                                    true,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                        for k in shared..p_idxs.len() {
                            if let BodyEl::Para { xml, .. } = &prop_elements[p_idxs[k]] {
                                body_out.push_str(&mark_para_xml_as_track(
                                    xml,
                                    false,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                    }
                    "table" => {
                        let b_tbl = b_idxs.iter().find_map(|&ei| match &base_elements[ei] {
                            BodyEl::Table { xml } => Some(xml),
                            _ => None,
                        });
                        let p_tbl = p_idxs.iter().find_map(|&ei| match &prop_elements[ei] {
                            BodyEl::Table { xml } => Some(xml),
                            _ => None,
                        });
                        if base_summaries[bi].has_caption || prop_summaries[pi].has_caption {
                            let b_cap = base_summaries[bi]
                                .has_caption
                                .then(|| {
                                    b_idxs.first().and_then(|&ei| match &base_elements[ei] {
                                        BodyEl::Para { xml, .. } => Some(xml.as_str()),
                                        _ => None,
                                    })
                                })
                                .flatten();
                            let p_cap = prop_summaries[pi]
                                .has_caption
                                .then(|| {
                                    p_idxs.first().and_then(|&ei| match &prop_elements[ei] {
                                        BodyEl::Para { xml, .. } => Some(xml.as_str()),
                                        _ => None,
                                    })
                                })
                                .flatten();
                            match (b_cap, p_cap) {
                                (Some(bc), Some(pc)) => body_out.push_str(&diff_para_xml(
                                    bc,
                                    pc,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                )),
                                (Some(bc), None) => body_out.push_str(&mark_para_xml_as_track(
                                    bc,
                                    true,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                )),
                                (None, Some(pc)) => body_out.push_str(&mark_para_xml_as_track(
                                    pc,
                                    false,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                )),
                                (None, None) => {}
                            }
                        }
                        if let (Some(bt), Some(pt)) = (b_tbl, p_tbl) {
                            body_out.push_str(&diff_table_xml(
                                bt,
                                pt,
                                author_str,
                                &date,
                                &mut next_id,
                            ));
                        }
                        // Trailing spacing paragraph
                        body_out.push_str("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"120\" w:line=\"240\"/></w:pPr></w:p>");
                    }
                    _ if b_idxs.len() == 1 && p_idxs.len() == 1 => {
                        if let (BodyEl::Para { xml: bxml, .. }, BodyEl::Para { xml: pxml, .. }) =
                            (&base_elements[b_idxs[0]], &prop_elements[p_idxs[0]])
                        {
                            body_out.push_str(&diff_para_xml(
                                bxml,
                                pxml,
                                author_str,
                                &date,
                                &mut next_id,
                            ));
                        } else {
                            emit_deleted_block(bi, &mut body_out, &mut next_id);
                            emit_added_block(pi, &mut body_out, &mut next_id);
                        }
                    }
                    _ => {
                        emit_deleted_block(bi, &mut body_out, &mut next_id);
                        emit_added_block(pi, &mut body_out, &mut next_id);
                    }
                }
            }
        }
    }

    body_out.push_str(&body_suffix);

    let out_buf = Cursor::new(Vec::new());
    let mut zip_out = ZipWriter::new(out_buf);
    for entry in base_entries {
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        if entry.is_dir {
            zip_out
                .add_directory(&entry.name, opts)
                .map_err(|e| e.to_string())?;
            continue;
        }
        zip_out
            .start_file(&entry.name, opts)
            .map_err(|e| e.to_string())?;
        if entry.name == "word/document.xml" {
            zip_out
                .write_all(body_out.as_bytes())
                .map_err(|e| e.to_string())?;
        } else {
            zip_out.write_all(&entry.bytes).map_err(|e| e.to_string())?;
        }
    }
    let final_bytes = zip_out.finish().map_err(|e| e.to_string())?.into_inner();
    let out_p = Path::new(output_path);
    if let Some(parent) = out_p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    fs::write(out_p, final_bytes).map_err(|e| format!("写入红线修订文档失败: {e}"))?;
    Ok(output_path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::compile_docx_bytes;
    use crate::models::{DocBlock, TextRun};
    use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
    use crate::test_support::TempTestDir;

    fn assert_valid_xml(xml: &str, label: &str) {
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Eof) => break,
                Ok(_) => {}
                Err(e) => panic!("Invalid XML in {label}: {e}\n{xml}"),
            }
        }
    }

    fn build_sample_doc_with_custom_entries(path: &Path) -> (Vec<u8>, Vec<u8>) {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "d1".to_string(),
            title: "测试文档".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "t1".to_string(),
                    text: "关于开展数字化专项工作的通知".to_string(),
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain(
                        "各部门应当按照甲方要求于本月底完成材料报送。",
                    )],
                    indent: None,
                    align: None,
                },
                DocBlock::Paragraph {
                    id: "p2".to_string(),
                    runs: vec![TextRun::plain("第二段待删除内容。")],
                    indent: None,
                    align: None,
                },
            ],
        };
        let compiled = compile_docx_bytes(&doc, &style).unwrap();
        let mut zip_in = ZipArchive::new(Cursor::new(&compiled)).unwrap();
        let buf = Cursor::new(Vec::new());
        let mut zip_out = ZipWriter::new(buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        for i in 0..zip_in.len() {
            let mut e = zip_in.by_index(i).unwrap();
            let name = e.name().to_string();
            let mut bytes = Vec::new();
            e.read_to_end(&mut bytes).unwrap();
            zip_out.start_file(&name, opts).unwrap();
            zip_out.write_all(&bytes).unwrap();
        }

        let seal_png = b"\x89PNG\r\n\x1a\nCUSTOM_SEAL_BINARY_PAYLOAD_12345".to_vec();
        let theme_xml = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"GovTheme\"/>".to_vec();

        zip_out.start_file("word/media/seal.png", opts).unwrap();
        zip_out.write_all(&seal_png).unwrap();
        zip_out.start_file("word/theme/theme1.xml", opts).unwrap();
        zip_out.write_all(&theme_xml).unwrap();

        let bytes = zip_out.finish().unwrap().into_inner();
        fs::write(path, bytes).unwrap();
        (seal_png, theme_xml)
    }

    #[test]
    fn test_patch_docx_preserves_zip_entries_track_changes_and_comments() {
        let tmp_dir = TempTestDir::new("onedoc_docx_patcher_test");
        let dir = tmp_dir.path();

        let src_path = dir.join("source.docx");
        let out_path = dir.join("patched.docx");
        let (seal_png, theme_xml) = build_sample_doc_with_custom_entries(&src_path);

        let paras = inspect_docx_paragraphs(&src_path.to_string_lossy()).unwrap();
        assert_eq!(paras.len(), 3);
        assert_eq!(paras[0].style_id.as_deref(), Some("OneDocTitle"));
        assert!(paras[1].text.contains("甲方"));

        let ops = vec![
            DocxPatchOperation::FindReplace {
                find: "甲方".to_string(),
                replace: "采购方".to_string(),
                occurrence: Some(1),
                as_track_change: Some(true),
            },
            DocxPatchOperation::InsertAfter {
                paragraph_index: 1,
                text: "补充条款：逾期未报送将予以通报。".to_string(),
                style_id: None,
                as_track_change: Some(true),
            },
            DocxPatchOperation::DeleteParagraph {
                paragraph_index: 2,
                as_track_change: Some(true),
            },
            DocxPatchOperation::AddComment {
                paragraph_index: 0,
                target_text: Some("数字化".to_string()),
                comment: "请核对标题文号规范".to_string(),
                author: Some("法务审核".to_string()),
            },
        ];

        let res = patch_docx(
            &src_path.to_string_lossy(),
            &out_path.to_string_lossy(),
            ops,
            Some("张审校".to_string()),
        )
        .unwrap();
        assert_eq!(res.applied_count, 4);
        assert!(res.track_changes_count >= 3);
        assert_eq!(res.comments_added, 1);

        let mut out_zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();

        // (a) Custom ZIP entries survive byte-for-byte
        let mut got_seal = Vec::new();
        out_zip
            .by_name("word/media/seal.png")
            .unwrap()
            .read_to_end(&mut got_seal)
            .unwrap();
        assert_eq!(got_seal, seal_png);

        let mut got_theme = Vec::new();
        out_zip
            .by_name("word/theme/theme1.xml")
            .unwrap()
            .read_to_end(&mut got_theme)
            .unwrap();
        assert_eq!(got_theme, theme_xml);

        // (b) <w:del>/<w:ins> valid XML with author & date
        let mut doc_xml = String::new();
        out_zip
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert_valid_xml(&doc_xml, "word/document.xml");
        assert!(doc_xml.contains("<w:del "));
        assert!(doc_xml.contains("<w:ins "));
        assert!(doc_xml.contains("w:author=\"张审校\""));
        assert!(doc_xml.contains("w:date=\""));
        assert!(doc_xml.contains("w:delText"));
        assert!(doc_xml.contains("采购"));
        assert!(doc_xml.contains("甲"));
        let patched_paras = inspect_docx_paragraphs(&out_path.to_string_lossy()).unwrap();
        assert_eq!(patched_paras.len(), 4);
        assert!(patched_paras[1].text.contains("采购方"));
        assert!(patched_paras[2].text.contains("补充条款"));
        assert!(doc_xml.contains("<w:commentRangeStart "));
        assert!(doc_xml.contains("<w:commentRangeEnd "));
        assert!(doc_xml.contains("<w:commentReference "));

        // (c) word/comments.xml + rels + [Content_Types].xml
        let mut comments_xml = String::new();
        out_zip
            .by_name("word/comments.xml")
            .unwrap()
            .read_to_string(&mut comments_xml)
            .unwrap();
        assert_valid_xml(&comments_xml, "word/comments.xml");
        assert!(comments_xml.contains("w:author=\"法务审核\""));
        assert!(comments_xml.contains("请核对标题文号规范"));

        let mut rels_xml = String::new();
        out_zip
            .by_name("word/_rels/document.xml.rels")
            .unwrap()
            .read_to_string(&mut rels_xml)
            .unwrap();
        assert_valid_xml(&rels_xml, "word/_rels/document.xml.rels");
        assert!(rels_xml.contains("relationships/comments"));

        let mut ct_xml = String::new();
        out_zip
            .by_name("[Content_Types].xml")
            .unwrap()
            .read_to_string(&mut ct_xml)
            .unwrap();
        assert_valid_xml(&ct_xml, "[Content_Types].xml");
        assert!(ct_xml.contains("/word/comments.xml"));
    }

    #[test]
    fn test_patch_operation_serde_camel_and_snake_case() {
        let camel = r#"{"op":"replace_paragraph","paragraphIndex":1,"newText":"abc","asTrackChange":false}"#;
        let snake = r#"{"op":"replace_paragraph","paragraph_index":1,"new_text":"abc","as_track_change":false}"#;
        let a: DocxPatchOperation = serde_json::from_str(camel).unwrap();
        let b: DocxPatchOperation = serde_json::from_str(snake).unwrap();
        match (a, b) {
            (
                DocxPatchOperation::ReplaceParagraph {
                    paragraph_index: i1,
                    new_text: t1,
                    as_track_change: f1,
                },
                DocxPatchOperation::ReplaceParagraph {
                    paragraph_index: i2,
                    new_text: t2,
                    as_track_change: f2,
                },
            ) => {
                assert_eq!(i1, 1);
                assert_eq!(i2, 1);
                assert_eq!(t1, "abc");
                assert_eq!(t2, "abc");
                assert_eq!(f1, Some(false));
                assert_eq!(f2, Some(false));
            }
            _ => panic!("unexpected variant"),
        }

        let comment_json =
            r#"{"op":"add_comment","paragraphIndex":0,"targetText":"关键词","comment":"意见"}"#;
        assert!(serde_json::from_str::<DocxPatchOperation>(comment_json).is_ok());
    }

    #[test]
    fn test_export_docx_redline_produces_ins_and_del() {
        let tmp_dir = TempTestDir::new("onedoc_redline_test");
        let dir = tmp_dir.path();
        let out_path = dir.join("redline.docx");

        let style = sample_gbt9704_style();
        let base = DocDocument {
            id: "doc".to_string(),
            title: "方案".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "b1".to_string(),
                    text: "智能办公系统建设方案".to_string(),
                },
                DocBlock::Paragraph {
                    id: "b2".to_string(),
                    runs: vec![TextRun::plain("一期投资预算为五百万元人民币。")],
                    indent: None,
                    align: None,
                },
                DocBlock::Paragraph {
                    id: "b3".to_string(),
                    runs: vec![TextRun::plain("旧版冗余条款应当予以删除。")],
                    indent: None,
                    align: None,
                },
            ],
        };
        let proposed = DocDocument {
            id: "doc".to_string(),
            title: "方案".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T01:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "b1".to_string(),
                    text: "智能办公系统建设方案".to_string(),
                },
                DocBlock::Paragraph {
                    id: "b2".to_string(),
                    runs: vec![TextRun::plain("一期投资预算为八百万元人民币，含税。")],
                    indent: None,
                    align: None,
                },
                DocBlock::Paragraph {
                    id: "b4".to_string(),
                    runs: vec![TextRun::plain("新增风险控制与合规审计章节。")],
                    indent: None,
                    align: None,
                },
            ],
        };

        export_docx_redline(
            &base,
            &proposed,
            &style,
            &out_path.to_string_lossy(),
            Some("审校专家".to_string()),
            None,
        )
        .unwrap();

        let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert_valid_xml(&doc_xml, "redline word/document.xml");
        assert!(doc_xml.contains("<w:ins "));
        assert!(doc_xml.contains("<w:del "));
        assert!(doc_xml.contains("w:author=\"审校专家\""));
        assert!(doc_xml.contains("八"));
        assert!(doc_xml.contains("五"));
    }

    #[test]
    fn test_delete_tracked_not_overwritten_by_same_batch_find_replace() {
        let tmp_dir = TempTestDir::new("onedoc_patch_del_find_test");
        let dir = tmp_dir.path();
        let src_path = dir.join("src.docx");
        let out_path = dir.join("out.docx");

        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "d-del".to_string(),
            title: "测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Paragraph {
                    id: "p0".to_string(),
                    runs: vec![TextRun::plain("待删除条款包含关键字")],
                    indent: None,
                    align: None,
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("保留条款包含关键字")],
                    indent: None,
                    align: None,
                },
            ],
        };
        crate::docx_compiler::compile_docx_to_file(&doc, &style, &src_path.to_string_lossy())
            .unwrap();

        let ops = vec![
            DocxPatchOperation::DeleteParagraph {
                paragraph_index: 0,
                as_track_change: Some(true),
            },
            DocxPatchOperation::FindReplace {
                find: "关键字".to_string(),
                replace: "新词".to_string(),
                occurrence: None,
                as_track_change: Some(true),
            },
        ];
        patch_docx(
            &src_path.to_string_lossy(),
            &out_path.to_string_lossy(),
            ops,
            Some("审校".to_string()),
        )
        .unwrap();

        let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert_valid_xml(&doc_xml, "del+find word/document.xml");
        // Paragraph 0 remains tracked-deleted with original text, never overwritten by 新词
        assert!(
            doc_xml.contains("<w:delText xml:space=\"preserve\">待删除条款包含关键字</w:delText>")
        );
        let paras = inspect_docx_paragraphs(&out_path.to_string_lossy()).unwrap();
        assert_eq!(paras[0].text, "");
        assert_eq!(paras[1].text, "保留条款包含新词");
    }

    #[test]
    fn test_export_docx_redline_leading_section_break_and_toc() {
        let tmp_dir = TempTestDir::new("onedoc_redline_sb_test");
        let dir = tmp_dir.path();
        let out_path = dir.join("redline_sb.docx");

        let style = sample_gbt9704_style();
        let make_doc = |body_text: &str| DocDocument {
            id: "doc-sb".to_string(),
            title: "分节红线".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::SectionBreak {
                    id: "sb0".to_string(),
                    break_type: None,
                    orientation: Some("portrait".to_string()),
                    page_number_style: Some("none".to_string()),
                    page_number_start: None,
                    different_first_page: Some(true),
                    header_text: None,
                    footer_text: None,
                    label: Some("封面节".to_string()),
                },
                DocBlock::Title {
                    id: "t1".to_string(),
                    text: "封面主标题".to_string(),
                },
                DocBlock::SectionBreak {
                    id: "sb1".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("portrait".to_string()),
                    page_number_style: Some("decimal".to_string()),
                    page_number_start: Some(1),
                    different_first_page: Some(false),
                    header_text: None,
                    footer_text: None,
                    label: Some("正文节".to_string()),
                },
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("目录".to_string()),
                    max_level: Some(2),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "总则".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain(body_text)],
                    indent: None,
                    align: None,
                },
            ],
        };

        let base = make_doc("原条款金额为一百万元。");
        let proposed = make_doc("新条款金额为二百万元。");
        export_docx_redline(
            &base,
            &proposed,
            &style,
            &out_path.to_string_lossy(),
            Some("审校".to_string()),
            None,
        )
        .unwrap();

        let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert_valid_xml(&doc_xml, "redline leading section break word/document.xml");
        assert!(doc_xml.contains("<w:del "));
        assert!(doc_xml.contains("<w:ins "));
        assert!(doc_xml.contains("一"));
        assert!(doc_xml.contains("二"));
    }

    #[test]
    fn test_b5_docx_patcher_rejects_zip_slip_and_zip_bomb() {
        let tmp_dir = TempTestDir::new("onedoc_docx_patcher_sec");
        let dir = tmp_dir.path();
        let out_path = dir.join("should_not_exist.docx");
        let out_str = out_path.to_string_lossy().to_string();

        // 1. Zip-Slip traversal entry (../evil.xml)
        let slip_path = dir.join("slip.docx");
        {
            let f = File::create(&slip_path).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("../evil.xml", opts).unwrap();
            zw.write_all(b"pwned").unwrap();
            zw.start_file("word/document.xml", opts).unwrap();
            zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
            zw.finish().unwrap();
        }
        let slip_str = slip_path.to_string_lossy().to_string();
        let err_inspect = inspect_docx_paragraphs(&slip_str).unwrap_err();
        assert!(err_inspect.contains("安全拦截"), "got: {err_inspect}");
        let err_patch = patch_docx(&slip_str, &out_str, vec![], None).unwrap_err();
        assert!(err_patch.contains("安全拦截"), "got: {err_patch}");
        assert!(!out_path.exists());

        // 2. Single-entry Zip-Bomb (> 20 MiB uncompressed)
        let single_bomb = dir.join("single_bomb.docx");
        {
            let f = File::create(&single_bomb).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zw.start_file("word/document.xml", opts).unwrap();
            let chunk = vec![b'A'; 1024 * 1024];
            for _ in 0..21 {
                zw.write_all(&chunk).unwrap();
            }
            zw.finish().unwrap();
        }
        let single_str = single_bomb.to_string_lossy().to_string();
        let err_single_inspect = inspect_docx_paragraphs(&single_str).unwrap_err();
        assert!(
            err_single_inspect.contains("20MB"),
            "got: {err_single_inspect}"
        );
        let err_single_patch = patch_docx(&single_str, &out_str, vec![], None).unwrap_err();
        assert!(err_single_patch.contains("20MB"), "got: {err_single_patch}");
        assert!(!out_path.exists());

        // 3. Total uncompressed Zip-Bomb (4 x 17 MiB = 68 MiB > 64 MiB)
        let total_bomb = dir.join("total_bomb.docx");
        {
            let f = File::create(&total_bomb).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zw.start_file("word/document.xml", opts).unwrap();
            zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
            let chunk = vec![b'B'; 1024 * 1024];
            for idx in 0..4 {
                zw.start_file(format!("word/media/blob{idx}.bin"), opts)
                    .unwrap();
                for _ in 0..17 {
                    zw.write_all(&chunk).unwrap();
                }
            }
            zw.finish().unwrap();
        }
        let total_str = total_bomb.to_string_lossy().to_string();
        let err_total_inspect = inspect_docx_paragraphs(&total_str).unwrap_err();
        assert!(
            err_total_inspect.contains("64MB"),
            "got: {err_total_inspect}"
        );
        let err_total_patch = patch_docx(&total_str, &out_str, vec![], None).unwrap_err();
        assert!(err_total_patch.contains("64MB"), "got: {err_total_patch}");
        assert!(!out_path.exists());

        // 4. Entry count limit (> 1024 entries)
        let many_entries = dir.join("many_entries.docx");
        {
            let f = File::create(&many_entries).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zw.start_file("word/document.xml", opts).unwrap();
            zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
            for idx in 0..1025 {
                zw.start_file(format!("word/extra/e{idx:04}.xml"), opts)
                    .unwrap();
                zw.write_all(b"<a/>").unwrap();
            }
            zw.finish().unwrap();
        }
        let many_str = many_entries.to_string_lossy().to_string();
        let err_many_inspect = inspect_docx_paragraphs(&many_str).unwrap_err();
        assert!(err_many_inspect.contains("1024"), "got: {err_many_inspect}");
        let err_many_patch = patch_docx(&many_str, &out_str, vec![], None).unwrap_err();
        assert!(err_many_patch.contains("1024"), "got: {err_many_patch}");
        assert!(!out_path.exists());
    }

    #[test]
    fn test_od3b_export_docx_redline_embeds_od_assets_images() {
        use base64::engine::general_purpose::STANDARD;
        use base64::Engine;
        use std::collections::BTreeMap;

        const TINY_PNG_B64: &str =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let expected_png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();

        let tmp_dir = TempTestDir::new("onedoc_redline_od_assets");
        let dir = tmp_dir.path();
        let od_path = dir.join("illustrated.od");
        let redline_with_od = dir.join("redline_with_od.docx");
        let redline_without_od = dir.join("redline_without_od.docx");

        let style = sample_gbt9704_style();
        let initial_doc = DocDocument {
            id: "doc-od-redline".to_string(),
            title: "带图红线测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("初版方案描述。")],
                    indent: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                    alt: Some("核心架构".to_string()),
                    caption: Some("图1 架构图".to_string()),
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
            ],
        };

        crate::od_format::write_od_file(
            &od_path,
            &initial_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
        )
        .expect("write .od failed");
        let loaded = crate::od_format::read_od_file(&od_path).expect("read .od failed");
        let mut proposed = loaded.document.clone();
        if let DocBlock::Paragraph { runs, .. } = &mut proposed.blocks[0] {
            *runs = vec![TextRun::plain("终版方案描述。")];
        }

        // With od_path: image is embedded as real word/media/image1.png + <w:drawing>, not placeholder
        export_docx_redline(
            &loaded.document,
            &proposed,
            &loaded.template_snapshot,
            &redline_with_od.to_string_lossy(),
            Some("审校人".to_string()),
            Some(od_path.to_string_lossy().to_string()),
        )
        .expect("export_docx_redline with od_path failed");

        let mut zip_with = ZipArchive::new(File::open(&redline_with_od).unwrap()).unwrap();
        let mut media_bytes = Vec::new();
        zip_with
            .by_name("word/media/image1.png")
            .expect("redline .docx must embed word/media/image1.png from .od")
            .read_to_end(&mut media_bytes)
            .unwrap();
        assert_eq!(media_bytes, expected_png_bytes);
        let mut xml_with = String::new();
        zip_with
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml_with)
            .unwrap();
        assert_valid_xml(&xml_with, "redline with od_path document.xml");
        assert!(xml_with.contains("<w:drawing>"));
        assert!(!xml_with.contains("[图片占位"));
        assert!(xml_with.contains("<w:del "));
        assert!(xml_with.contains("<w:ins "));

        // Without od_path: assets/... cannot be resolved and falls back to placeholder
        export_docx_redline(
            &loaded.document,
            &proposed,
            &loaded.template_snapshot,
            &redline_without_od.to_string_lossy(),
            Some("审校人".to_string()),
            None,
        )
        .expect("export_docx_redline without od_path failed");
        let mut zip_without = ZipArchive::new(File::open(&redline_without_od).unwrap()).unwrap();
        assert!(zip_without.by_name("word/media/image1.png").is_err());
    }

    #[test]
    fn test_od1_export_docx_redline_tracks_native_heading_renumbering_and_unnumbered_toggle() {
        let tmp_dir = TempTestDir::new("onedoc_od1_redline_numbering");
        let out_path = tmp_dir.path().join("redline_od1_numbering.docx");

        let mut style = sample_gbt9704_style();
        style.numbering.enabled = true;

        // Pure OD-1 B ASTs (no TS prepareDocForCompile, all num_prefix = None)
        let base_doc = DocDocument {
            id: "doc-od1-rl".to_string(),
            title: "原生编号红线修订测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-30T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h-abs".to_string(),
                    level: 1,
                    text: "摘要".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-goal".to_string(),
                    level: 1,
                    text: "总体目标".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-sub".to_string(),
                    level: 2,
                    text: "实施步骤".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-appendix".to_string(),
                    level: 1,
                    text: "附则".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
            ],
        };

        // Insert a new H1 before "总体目标" (shifting "总体目标" from 一、 -> 二、)
        // and toggle "附则" to numbered = Some(false) (removing 二、 prefix).
        let proposed_doc = DocDocument {
            id: "doc-od1-rl".to_string(),
            title: "原生编号红线修订测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-30T00:01:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h-abs".to_string(),
                    level: 1,
                    text: "摘要".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-bg".to_string(),
                    level: 1,
                    text: "编制背景".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-goal".to_string(),
                    level: 1,
                    text: "总体目标".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-sub".to_string(),
                    level: 2,
                    text: "实施步骤".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h-appendix".to_string(),
                    level: 1,
                    text: "附则".to_string(),
                    num_prefix: None,
                    numbered: Some(false),
                },
            ],
        };

        export_docx_redline(
            &base_doc,
            &proposed_doc,
            &style,
            &out_path.to_string_lossy(),
            Some("编号审校".to_string()),
            None,
        )
        .expect("export_docx_redline with OD-1 B native numbering failed");

        let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert_valid_xml(&doc_xml, "od1 redline document.xml");

        let (_, elements, _) = extract_body_elements(&doc_xml).unwrap();
        let paras: Vec<&str> = elements
            .iter()
            .filter_map(|e| match e {
                BodyEl::Para { xml, .. } => Some(xml.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(paras.len(), 5, "expected 5 heading paragraphs in redline");

        // 0. Unnumbered "摘要": stays completely unchanged (no <w:del> or <w:ins>)
        assert!(paras[0].contains("摘要"));
        assert!(!paras[0].contains("一、"));
        assert!(!paras[0].contains("<w:ins"));
        assert!(!paras[0].contains("<w:del"));

        // 1. Inserted H1 "编制背景": wrapped in <w:ins> with native "一、"
        assert!(paras[1].contains("<w:ins"));
        assert!(paras[1].contains("一、编制背景"));

        // 2. Shifted H1 "总体目标": tracks deletion of "一" and insertion of "二"
        assert!(paras[2].contains("<w:del"));
        assert!(paras[2].contains("<w:delText xml:space=\"preserve\">一</w:delText>"));
        assert!(paras[2].contains("<w:ins"));
        assert!(paras[2].contains("<w:t xml:space=\"preserve\">二</w:t>"));
        assert!(paras[2].contains("、总体目标"));

        // 3. Nested H2 "实施步骤": still "（一）实施步骤" under new parent -> unchanged!
        assert!(paras[3].contains("（一）实施步骤"));
        assert!(!paras[3].contains("<w:ins"));
        assert!(!paras[3].contains("<w:del"));

        // 4. "附则" toggled to numbered=false: tracks deletion of "二、" while preserving "附则"
        assert!(paras[4].contains("<w:del"));
        assert!(paras[4].contains("<w:delText xml:space=\"preserve\">二、</w:delText>"));
        assert!(paras[4].contains("附则"));
        assert!(!paras[4].contains("<w:ins"));
    }
}
