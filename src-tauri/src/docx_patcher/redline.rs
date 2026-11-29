use super::alignment::{align_blocks, summarize_block, AlignedBlock, BlockSummary};
use super::diff::format_text_body_runs;
use super::read_docx_entries_safely;
use super::redline_xml::{
    diff_para_xml, diff_table_xml, extract_body_elements, mark_para_xml_as_track,
    mark_table_xml_as_track, BodyEl,
};
use crate::common::crypto::current_iso_utc;
use crate::common::xml::escape_xml_attr;
use crate::docx_compiler::compile_docx_bytes_with_assets;
use crate::models::{DocDocument, StyleProfile};
use crate::numbering::compute_heading_display;
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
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
