use lopdf::{Dictionary, Document, Object, ObjectId};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

pub(crate) mod word;

fn clean_page_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    let mut blank_run = 0usize;

    for line in normalized.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_run += 1;
            if !lines.is_empty() && blank_run <= 1 {
                lines.push(String::new());
            }
        } else {
            blank_run = 0;
            lines.push(trimmed_end.to_string());
        }
    }

    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }

    lines.join("\n")
}

fn extract_single_page_text(doc: &Document, page_num: u32) -> String {
    match doc.extract_text(&[page_num]) {
        Ok(text) => clean_page_text(&text),
        Err(_) => {
            // Fall back to per-chunk extraction so a single unsupported font encoding
            // does not discard readable chunks on the same page.
            let chunks: Vec<String> = doc
                .extract_text_chunks(&[page_num])
                .into_iter()
                .filter_map(|res| res.ok())
                .collect();
            clean_page_text(&chunks.join(""))
        }
    }
}

fn extract_pdf_pages(path: &str) -> Result<Vec<(u32, String)>, String> {
    let p = Path::new(path);
    if !p.exists() || !p.is_file() {
        return Err(format!("PDF 文件不存在: {path}"));
    }

    let mut doc = Document::load(p).map_err(|e| {
        let msg = e.to_string();
        if msg.to_ascii_lowercase().contains("encrypt") {
            "该 PDF 文件已加密或受密码保护，无法直接提取文本".to_string()
        } else {
            format!("读取 PDF 文件失败: {msg}")
        }
    })?;

    if doc.is_encrypted() {
        // Attempt empty-password decryption for owner-restricted PDFs without a user password.
        if doc.decrypt("").is_err() || doc.is_encrypted() {
            return Err("该 PDF 文件已加密或受密码保护，无法直接提取文本".to_string());
        }
    }

    let pages = doc.get_pages();
    if pages.is_empty() {
        return Err("该 PDF 文件不包含任何页面".to_string());
    }

    let mut extracted = Vec::new();
    let mut has_images = false;

    for (&page_num, &page_id) in &pages {
        let text = extract_single_page_text(&doc, page_num);
        if !has_images {
            if let Ok(imgs) = doc.get_page_images(page_id) {
                if !imgs.is_empty() {
                    has_images = true;
                }
            }
        }
        if !text.is_empty() {
            extracted.push((page_num, text));
        }
    }

    if extracted.is_empty() {
        if has_images {
            return Err(
                "该 PDF 为扫描件或纯图片文档（未检测到可提取文本层），请先进行 OCR 文字识别后再导入"
                    .to_string(),
            );
        }
        return Err(
            "未能从该 PDF 中提取到可读文本（可能为扫描件、图片型 PDF 或特殊字体编码）".to_string(),
        );
    }

    Ok(extracted)
}

pub fn extract_pdf_text(path: &str) -> Result<String, String> {
    let pages = extract_pdf_pages(path)?;
    let formatted: Vec<String> = pages
        .into_iter()
        .map(|(page_num, text)| format!("--- 第 {} 页 ---\n{}", page_num, text))
        .collect();
    Ok(formatted.join("\n\n"))
}

fn is_od_bookmark_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() > 2
        && &bytes[..2] == b"od"
        && bytes[2..]
            .iter()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9'))
}

fn decode_pdf_doc_byte(b: u8) -> char {
    match b {
        0x00..=0x7F => b as char,
        0x80 => '\u{2022}',
        0x81 => '\u{2020}',
        0x82 => '\u{2021}',
        0x83 => '\u{2026}',
        0x84 => '\u{2014}',
        0x85 => '\u{2013}',
        0x86 => '\u{0192}',
        0x87 => '\u{2044}',
        0x88 => '\u{2039}',
        0x89 => '\u{203A}',
        0x8A => '\u{2212}',
        0x8B => '\u{2030}',
        0x8C => '\u{201E}',
        0x8D => '\u{201C}',
        0x8E => '\u{201D}',
        0x8F => '\u{2018}',
        0x90 => '\u{2019}',
        0x91 => '\u{201A}',
        0x92 => '\u{2122}',
        0x93 => '\u{FB01}',
        0x94 => '\u{FB02}',
        0x95 => '\u{0141}',
        0x96 => '\u{0152}',
        0x97 => '\u{0160}',
        0x98 => '\u{0178}',
        0x99 => '\u{017D}',
        0x9A => '\u{0131}',
        0x9B => '\u{0142}',
        0x9C => '\u{0153}',
        0x9D => '\u{0161}',
        0x9E => '\u{017E}',
        0x9F => '\u{FFFD}',
        0xA0 => '\u{20AC}',
        0xAD => '\u{00AD}',
        _ => b as char,
    }
}

fn decode_pdf_text_string(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    bytes.iter().map(|&b| decode_pdf_doc_byte(b)).collect()
}

fn decode_pdf_string_or_name(doc: &Document, obj: &Object) -> Option<String> {
    let (_, resolved) = doc.dereference(obj).ok()?;
    match resolved {
        Object::String(bytes, _) | Object::Name(bytes) => Some(decode_pdf_text_string(bytes)),
        _ => None,
    }
}

fn resolve_explicit_dest_page(
    doc: &Document,
    obj: &Object,
    page_map: &HashMap<ObjectId, usize>,
) -> Option<usize> {
    let (_, resolved) = doc.dereference(obj).ok()?;
    match resolved {
        Object::Array(arr) => {
            let page_ref = arr.first()?.as_reference().ok()?;
            page_map.get(&page_ref).copied()
        }
        Object::Dictionary(dict) => {
            let d_obj = dict.get(b"D").ok()?;
            let (_, d_resolved) = doc.dereference(d_obj).ok()?;
            if let Object::Array(arr) = d_resolved {
                let page_ref = arr.first()?.as_reference().ok()?;
                page_map.get(&page_ref).copied()
            } else {
                None
            }
        }
        _ => None,
    }
}

fn walk_dest_name_tree(
    doc: &Document,
    node_obj: &Object,
    page_map: &HashMap<ObjectId, usize>,
    out: &mut HashMap<String, usize>,
    visited: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    let Ok((obj_id_opt, resolved)) = doc.dereference(node_obj) else {
        return;
    };
    if let Some(id) = obj_id_opt {
        if !visited.insert(id) {
            return;
        }
    }
    let Ok(dict) = resolved.as_dict() else {
        return;
    };
    if let Ok(names_obj) = dict.get(b"Names") {
        if let Ok((_, Object::Array(pairs))) = doc.dereference(names_obj) {
            for chunk in pairs.chunks_exact(2) {
                if let Some(key) = decode_pdf_string_or_name(doc, &chunk[0]) {
                    if let Some(page) = resolve_explicit_dest_page(doc, &chunk[1], page_map) {
                        out.entry(key).or_insert(page);
                    }
                }
            }
        }
    }
    if let Ok(kids_obj) = dict.get(b"Kids") {
        if let Ok((_, Object::Array(kids))) = doc.dereference(kids_obj) {
            for kid in kids {
                walk_dest_name_tree(doc, kid, page_map, out, visited, depth + 1);
            }
        }
    }
}

fn collect_named_dests(
    doc: &Document,
    catalog: &Dictionary,
    page_map: &HashMap<ObjectId, usize>,
) -> HashMap<String, usize> {
    let mut out = HashMap::new();
    if let Ok(dests_obj) = catalog.get(b"Dests") {
        if let Ok((_, Object::Dictionary(dests_dict))) = doc.dereference(dests_obj) {
            for (k_bytes, v_obj) in dests_dict.iter() {
                if let Some(page) = resolve_explicit_dest_page(doc, v_obj, page_map) {
                    out.entry(decode_pdf_text_string(k_bytes)).or_insert(page);
                }
            }
        }
    }
    if let Ok(names_obj) = catalog.get(b"Names") {
        if let Ok((_, Object::Dictionary(names_dict))) = doc.dereference(names_obj) {
            if let Ok(dest_tree_obj) = names_dict.get(b"Dests") {
                let mut visited = HashSet::new();
                walk_dest_name_tree(doc, dest_tree_obj, page_map, &mut out, &mut visited, 0);
            }
        }
    }
    out
}

fn resolve_dest_or_named(
    doc: &Document,
    obj: &Object,
    page_map: &HashMap<ObjectId, usize>,
    named_dests: &HashMap<String, usize>,
) -> (Option<usize>, Option<String>) {
    let Ok((_, resolved)) = doc.dereference(obj) else {
        return (None, None);
    };
    match resolved {
        Object::Array(_) | Object::Dictionary(_) => {
            (resolve_explicit_dest_page(doc, resolved, page_map), None)
        }
        Object::String(bytes, _) | Object::Name(bytes) => {
            let name = decode_pdf_text_string(bytes).trim().to_string();
            let page = named_dests.get(&name).copied();
            (page, Some(name))
        }
        _ => (None, None),
    }
}

fn resolve_outline_item_target(
    doc: &Document,
    item: &Dictionary,
    page_map: &HashMap<ObjectId, usize>,
    named_dests: &HashMap<String, usize>,
) -> (Option<usize>, Option<String>) {
    if let Ok(dest_obj) = item.get(b"Dest") {
        let (page, dname) = resolve_dest_or_named(doc, dest_obj, page_map, named_dests);
        if page.is_some() || dname.is_some() {
            return (page, dname);
        }
    }
    if let Ok(action_obj) = item.get(b"A") {
        if let Ok((_, Object::Dictionary(action))) = doc.dereference(action_obj) {
            let is_goto = match action.get(b"S") {
                Ok(s_obj) => doc
                    .dereference(s_obj)
                    .ok()
                    .and_then(|(_, o)| o.as_name().ok())
                    .is_some_and(|n| n == b"GoTo"),
                Err(_) => true,
            };
            if is_goto {
                if let Ok(d_obj) = action.get(b"D") {
                    return resolve_dest_or_named(doc, d_obj, page_map, named_dests);
                }
            }
        }
    }
    (None, None)
}

#[allow(clippy::too_many_arguments)]
fn walk_outline_siblings(
    doc: &Document,
    first_id: Option<ObjectId>,
    page_map: &HashMap<ObjectId, usize>,
    named_dests: &HashMap<String, usize>,
    out: &mut BTreeMap<String, usize>,
    visited: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    let mut cur = first_id;
    while let Some(item_id) = cur {
        if !visited.insert(item_id) {
            break;
        }
        let Ok(item) = doc.get_dictionary(item_id) else {
            break;
        };
        let title = item
            .get(b"Title")
            .ok()
            .and_then(|o| decode_pdf_string_or_name(doc, o))
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        let (page_opt, dest_name) = resolve_outline_item_target(doc, item, page_map, named_dests);
        if is_od_bookmark_name(&title) {
            if let Some(page) = page_opt.or_else(|| named_dests.get(&title).copied()) {
                out.entry(title).or_insert(page);
            }
        } else if let Some(dname) = dest_name {
            if is_od_bookmark_name(&dname) {
                if let Some(page) = page_opt {
                    out.entry(dname).or_insert(page);
                }
            }
        }

        if let Ok(child_first) = item.get(b"First").and_then(Object::as_reference) {
            walk_outline_siblings(
                doc,
                Some(child_first),
                page_map,
                named_dests,
                out,
                visited,
                depth + 1,
            );
        }
        cur = item.get(b"Next").and_then(Object::as_reference).ok();
    }
}

/// Extracts 1-based physical PDF page numbers for OneDoc lowercase `od*` bookmarks
/// alongside the PDF's total page count.
pub fn extract_pdf_bookmark_pages(
    pdf_bytes: &[u8],
) -> Result<(BTreeMap<String, usize>, usize), String> {
    let mut doc = Document::load_mem(pdf_bytes).map_err(|e| {
        let msg = e.to_string();
        if msg.to_ascii_lowercase().contains("encrypt") {
            "该 PDF 文件已加密或受密码保护，无法提取书签页码".to_string()
        } else {
            format!("解析 PDF 字节流失败: {msg}")
        }
    })?;

    if doc.is_encrypted() && (doc.decrypt("").is_err() || doc.is_encrypted()) {
        return Err("该 PDF 文件已加密或受密码保护，无法提取书签页码".to_string());
    }

    let pages = doc.get_pages();
    if pages.is_empty() {
        return Err("该 PDF 文件不包含任何页面".to_string());
    }
    let total_pages = pages.len();
    let page_map: HashMap<ObjectId, usize> = pages
        .into_iter()
        .map(|(page_num, page_id)| (page_id, page_num as usize))
        .collect();

    let catalog = doc
        .catalog()
        .map_err(|e| format!("PDF 缺少 Catalog 根对象: {e}"))?;
    let named_dests = collect_named_dests(&doc, catalog, &page_map);

    let mut out = BTreeMap::new();
    if let Ok(outlines_obj) = catalog.get(b"Outlines") {
        if let Ok((_, Object::Dictionary(outlines_dict))) = doc.dereference(outlines_obj) {
            if let Ok(first_ref) = outlines_dict.get(b"First").and_then(Object::as_reference) {
                let mut visited = HashSet::new();
                walk_outline_siblings(
                    &doc,
                    Some(first_ref),
                    &page_map,
                    &named_dests,
                    &mut out,
                    &mut visited,
                    0,
                );
            }
        }
    }

    for (name, page) in named_dests {
        if is_od_bookmark_name(&name) {
            out.entry(name).or_insert(page);
        }
    }

    Ok((out, total_pages))
}

#[cfg(test)]
#[path = "pdf_reader_tests.rs"]
mod tests;
