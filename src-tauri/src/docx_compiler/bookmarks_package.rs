use super::bookmarks::{
    apply_byte_edits, collect_bookmark_edits, is_onedoc_block_bookmark_name, ScanTargetMode,
};
use super::ooxml_patch::scan_shell_max_ids;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{validate_archive_entry_size, validate_zip_entry_path};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashSet;
use std::io::{Cursor, Read, Write};
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MAX_DOCX_DOC_XML_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SCAN_XML_BYTES: u64 = 16 * 1024 * 1024;

fn find_od_bookmark_removal_spans(doc_xml: &[u8]) -> Result<Vec<(usize, usize)>, String> {
    let mut reader = Reader::from_reader(doc_xml);
    let mut buf = Vec::new();
    let mut od_ids: HashSet<String> = HashSet::new();
    let mut start_spans: Vec<(usize, usize)> = Vec::new();
    let mut end_candidates: Vec<(String, usize, usize)> = Vec::new();
    let mut active_bm: Option<(bool, Option<String>, usize, usize)> = None;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("解析 word/document.xml 失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        match ev {
            Event::Eof => break,
            Event::Empty(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"bookmarkStart" {
                    if let (Some(id), Some(name)) = (attr_val(e, "w:id"), attr_val(e, "w:name")) {
                        if is_onedoc_block_bookmark_name(&name) {
                            od_ids.insert(id);
                            start_spans.push((pos_before, pos_after));
                        }
                    }
                } else if local == b"bookmarkEnd" {
                    if let Some(id) = attr_val(e, "w:id") {
                        end_candidates.push((id, pos_before, pos_after));
                    }
                }
            }
            Event::Start(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if let Some((_, _, ref mut depth, _)) = active_bm {
                    *depth += 1;
                } else if local == b"bookmarkStart" {
                    let is_od = attr_val(e, "w:name")
                        .as_deref()
                        .is_some_and(is_onedoc_block_bookmark_name);
                    let id = attr_val(e, "w:id");
                    if is_od {
                        if let Some(ref bm_id) = id {
                            od_ids.insert(bm_id.clone());
                        }
                        active_bm = Some((true, id, 1, pos_before));
                    }
                } else if local == b"bookmarkEnd" {
                    let id = attr_val(e, "w:id");
                    if id.is_some() {
                        active_bm = Some((false, id, 1, pos_before));
                    }
                }
            }
            Event::End(_) => {
                if let Some((is_start, ref id_opt, ref mut depth, start_pos)) = active_bm {
                    *depth = depth.saturating_sub(1);
                    if *depth == 0 {
                        if is_start {
                            start_spans.push((start_pos, pos_after));
                        } else if let Some(id) = id_opt.clone() {
                            end_candidates.push((id, start_pos, pos_after));
                        }
                        active_bm = None;
                    }
                }
            }
            _ => {}
        }
        buf.clear();
    }

    if od_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut spans = start_spans;
    for (id, s, e) in end_candidates {
        if od_ids.contains(&id) {
            spans.push((s, e));
        }
    }
    spans.sort_by_key(|&(s, _)| s);
    Ok(spans)
}

fn remove_byte_spans(src: &[u8], spans: &[(usize, usize)]) -> Result<Vec<u8>, String> {
    if spans.is_empty() {
        return Ok(src.to_vec());
    }
    let total_drop: usize = spans.iter().map(|&(s, e)| e.saturating_sub(s)).sum();
    let mut out = Vec::with_capacity(src.len().saturating_sub(total_drop));
    let mut cursor = 0usize;
    for &(start, end) in spans {
        if start < cursor || end < start || end > src.len() {
            return Err("XML 书签剥离区间越界或重叠".to_string());
        }
        out.extend_from_slice(&src[cursor..start]);
        cursor = end;
    }
    out.extend_from_slice(&src[cursor..]);
    Ok(out)
}

fn rewrite_docx_document_xml(
    docx_bytes: &[u8],
    transform_doc_xml: impl FnOnce(&[u8], &[&str]) -> Result<Option<Vec<u8>>, String>,
) -> Result<Vec<u8>, String> {
    let mut archive = ZipArchive::new(Cursor::new(docx_bytes))
        .map_err(|e| format!("无法打开 .docx ZIP 容器: {e}"))?;
    let entry_count = archive.len();

    let mut doc_index: Option<usize> = None;
    let mut scan_blobs: Vec<String> = Vec::new();
    for i in 0..entry_count {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 .docx ZIP 条目失败: {e}"))?;
        let name = entry.name().to_string();
        validate_zip_entry_path(&name)?;
        if entry.enclosed_name().is_none() {
            return Err(format!("安全拦截：.docx ZIP 路径逃逸 ({name})"));
        }
        if entry.is_dir() {
            continue;
        }
        if name == "word/document.xml" {
            validate_archive_entry_size(
                &name,
                entry.size(),
                ".docx",
                "声明解压大小",
                MAX_DOCX_DOC_XML_BYTES,
            )?;
            doc_index = Some(i);
        } else if crate::template_pkg::is_word_hf_part_path(&name)
            && entry.size() <= MAX_SCAN_XML_BYTES
        {
            let mut limited = entry.take(MAX_SCAN_XML_BYTES.saturating_add(1));
            let mut buf = Vec::new();
            if limited.read_to_end(&mut buf).is_ok() && buf.len() as u64 <= MAX_SCAN_XML_BYTES {
                if let Ok(text) = String::from_utf8(buf) {
                    scan_blobs.push(text);
                }
            }
        }
    }

    let doc_idx = doc_index.ok_or_else(|| ".docx 缺少 word/document.xml".to_string())?;
    let (doc_bytes, doc_opts) = {
        let entry = archive
            .by_index(doc_idx)
            .map_err(|e| format!("读取 word/document.xml 失败: {e}"))?;
        let method = match entry.compression() {
            CompressionMethod::Stored => CompressionMethod::Stored,
            _ => CompressionMethod::Deflated,
        };
        let doc_opts = entry.options().compression_method(method);
        let mut limited = entry.take(MAX_DOCX_DOC_XML_BYTES.saturating_add(1));
        let mut buf = Vec::new();
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 word/document.xml 失败: {e}"))?;
        validate_archive_entry_size(
            "word/document.xml",
            buf.len() as u64,
            ".docx",
            "实际解压大小",
            MAX_DOCX_DOC_XML_BYTES,
        )?;
        (buf, doc_opts)
    };

    let scan_refs: Vec<&str> = scan_blobs.iter().map(String::as_str).collect();
    let transformed_opt = transform_doc_xml(&doc_bytes, &scan_refs)?;

    let mut out_cursor = Cursor::new(Vec::with_capacity(docx_bytes.len()));
    {
        let mut writer = ZipWriter::new(&mut out_cursor);
        for i in 0..entry_count {
            if i == doc_idx {
                if let Some(ref new_doc_bytes) = transformed_opt {
                    writer
                        .start_file("word/document.xml", doc_opts)
                        .map_err(|e| format!("写入 word/document.xml 失败: {e}"))?;
                    writer
                        .write_all(new_doc_bytes)
                        .map_err(|e| format!("写入 word/document.xml 内容失败: {e}"))?;
                    continue;
                }
            }
            let entry = archive
                .by_index(i)
                .map_err(|e| format!("读取 .docx ZIP 条目失败: {e}"))?;
            if entry.is_dir() {
                let name = entry.name().to_string();
                let opts = entry.options();
                writer
                    .add_directory(name, opts)
                    .map_err(|e| format!("复制 .docx 目录条目失败: {e}"))?;
            } else {
                writer
                    .raw_copy_file(entry)
                    .map_err(|e| format!("复制 .docx ZIP 条目失败: {e}"))?;
            }
        }
        writer
            .finish()
            .map_err(|e| format!("完成 .docx ZIP 打包失败: {e}"))?;
    }
    Ok(out_cursor.into_inner())
}

/// Strips ONLY OneDoc block/stride bookmarks (`od*`) from `word/document.xml` while preserving
/// ZIP entry order, compression methods, timestamps, permissions, and all user/_Toc/_Ref bookmarks.
pub fn strip_od_bookmarks(docx_bytes: &[u8]) -> Result<Vec<u8>, String> {
    rewrite_docx_document_xml(docx_bytes, |doc_bytes, _| {
        let spans = find_od_bookmark_removal_spans(doc_bytes)?;
        if spans.is_empty() {
            return Ok(None);
        }
        Ok(Some(remove_byte_spans(doc_bytes, &spans)?))
    })
}

#[derive(Default)]
pub(super) struct ExistingBookmarks {
    pub(super) names: HashSet<String>,
    pub(super) max_id: u64,
}

impl ExistingBookmarks {
    // Word resolves XML character references before comparing bookmark identities.
    // Decode once for allocation only. Retained XML must remain byte-for-byte intact.
    fn record(&mut self, element: &BytesStart<'_>, start: bool) -> Result<(), String> {
        let mut id = None;
        let mut name = None;
        for attr in element.attributes() {
            let attr = attr.map_err(|e| format!("书签属性无效: {e}"))?;
            let slot = match local_name_bytes(attr.key.as_ref()) {
                b"id" => &mut id,
                b"name" if start => &mut name,
                _ => continue,
            };
            if slot.is_some() {
                return Err("书签属性重复".into());
            }
            *slot = Some(
                attr.unescape_value()
                    .map_err(|e| format!("书签属性解码失败: {e}"))?,
            );
        }
        let value = id
            .ok_or("书签缺少编号")?
            .trim_matches([' ', '\t', '\n', '\r'])
            .parse::<u32>()
            .ok()
            .filter(|n| *n <= i32::MAX as u32)
            .ok_or("书签编号无效")?;
        self.max_id = self.max_id.max(u64::from(value));
        if start {
            let name = name.ok_or("书签缺少名称")?;
            if name.trim().is_empty()
                || name
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
            {
                return Err("书签名称无效".into());
            }
            self.names.insert(name.into_owned());
        }
        Ok(())
    }
}

pub(super) fn collect_existing_bookmarks(doc_xml: &[u8]) -> Result<ExistingBookmarks, String> {
    let mut reader = Reader::from_reader(doc_xml);
    let mut buf = Vec::new();
    let mut existing = ExistingBookmarks::default();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                match local_name_bytes(e.name().as_ref()) {
                    b"bookmarkStart" => existing.record(e, true)?,
                    b"bookmarkEnd" => existing.record(e, false)?,
                    _ => {}
                }
            }
            Ok(_) => {}
            Err(e) => return Err(format!("扫描外部 .docx 书签失败: {e}")),
        }
        buf.clear();
    }
    Ok(existing)
}

pub(super) fn collect_existing_bookmark_names(doc_xml: &[u8]) -> Result<HashSet<String>, String> {
    Ok(collect_existing_bookmarks(doc_xml)?.names)
}

/// Injects `odp<n>` paragraph/table-start bookmarks into an external `.docx` byte buffer without
/// modifying the source file on disk, avoiding complex fields and existing bookmark collisions.
pub fn inject_external_docx_paragraph_bookmarks(docx_bytes: &[u8]) -> Result<Vec<u8>, String> {
    rewrite_docx_document_xml(docx_bytes, |doc_bytes, extra_blobs| {
        let doc_str = std::str::from_utf8(doc_bytes)
            .map_err(|e| format!("外部 .docx word/document.xml 非有效 UTF-8: {e}"))?;
        let mut blobs = Vec::with_capacity(extra_blobs.len() + 1);
        blobs.push(doc_str);
        blobs.extend_from_slice(extra_blobs);
        let mut id_scan = scan_shell_max_ids(&blobs);
        let mut existing_names = HashSet::new();
        for xml in blobs {
            let existing = collect_existing_bookmarks(xml.as_bytes())?;
            id_scan.max_bookmark_id = id_scan.max_bookmark_id.max(existing.max_id);
            existing_names.extend(existing.names.into_iter().map(|s| s.to_ascii_lowercase()));
        }
        let edits = collect_bookmark_edits(
            doc_bytes,
            ScanTargetMode::ExternalParagraphs(&existing_names),
            id_scan.safe_next_bookmark_id(),
        )?;
        if edits.is_empty() {
            return Ok(None);
        }
        Ok(Some(apply_byte_edits(doc_bytes, edits)?))
    })
}
