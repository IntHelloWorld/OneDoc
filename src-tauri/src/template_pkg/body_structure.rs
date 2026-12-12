use super::body_regions::{inspect_raw_body_child, parse_raw_body_children, BodyChildInfo};
use super::bookmark_prune::{
    compute_prunable_bookmark_ids_from_pairs, is_ephemeral_bookmark_name,
    scan_bookmark_refs_across_stories, BookmarkRefScan,
};
use super::field_markers::scan_template_fields;
use super::sanitizer::source_docx_zip_limits;
use super::xml_doc_parts::{is_word_footer_part_path, is_word_header_part_path};
use super::xml_sanitize::parse_field_instruction;
use super::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{read_archive_ordered_entries_safely, SafeZipEntry};
use crate::models::{
    BodyChildRange, DocxBodyGroup, DocxBodyStructureReport, DocxCutBoundary, DocxFieldSummary,
    DocxTocNotice,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use zip::ZipArchive;

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

#[derive(Debug, Clone)]
struct ChildMeta {
    local: String,
    anchor_block_id: Option<String>,
    text: String,
    heading_level: Option<u8>,
    is_title: bool,
    contains_toc: bool,
    is_existing_slot: bool,
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (count, ch) in s.chars().enumerate() {
        if count >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn normalize_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_heading_level(style_id: Option<&str>, outline_lvl: Option<u8>) -> Option<u8> {
    if let Some(lvl) = outline_lvl {
        if lvl <= 8 {
            return Some(lvl + 1);
        }
    }
    let raw = style_id?.trim();
    let lower = raw.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("heading") {
        let digits: String = rest
            .trim()
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if let Ok(n) = digits.parse::<u8>() {
            if (1..=9).contains(&n) {
                return Some(n);
            }
        }
    }
    if let Some(rest) = raw.strip_prefix("标题") {
        let digits: String = rest
            .trim()
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if let Ok(n) = digits.parse::<u8>() {
            if (1..=9).contains(&n) {
                return Some(n);
            }
        }
    }
    None
}

fn extract_child_display_meta(
    local: &str,
    info: &BodyChildInfo,
    anchor_block_id: Option<String>,
) -> ChildMeta {
    let mut reader = Reader::from_str(&info.raw_xml);
    let mut buf = Vec::new();
    let mut text = String::new();
    let mut style_id: Option<String> = None;
    let mut outline_lvl: Option<u8> = None;
    let mut in_text = false;
    let mut in_ppr = false;
    let mut depth = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                depth += 1;
                match local_name_bytes(e.name().as_ref()) {
                    b"pPr" if depth == 2 && local == "p" => in_ppr = true,
                    b"pStyle" if in_ppr && depth == 3 => {
                        style_id = attr_val(e, "w:val");
                    }
                    b"outlineLvl" if in_ppr && depth == 3 => {
                        outline_lvl =
                            attr_val(e, "w:val").and_then(|v| v.trim().parse::<u8>().ok());
                    }
                    b"t" => in_text = true,
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => match local_name_bytes(e.name().as_ref()) {
                b"pStyle" if in_ppr && depth == 2 => {
                    style_id = attr_val(e, "w:val");
                }
                b"outlineLvl" if in_ppr && depth == 2 => {
                    outline_lvl = attr_val(e, "w:val").and_then(|v| v.trim().parse::<u8>().ok());
                }
                b"tab" | b"br" => {
                    if !text.ends_with(' ') {
                        text.push(' ');
                    }
                }
                _ => {}
            },
            Ok(Event::End(ref e)) => {
                match local_name_bytes(e.name().as_ref()) {
                    b"pPr" if depth == 2 => in_ppr = false,
                    b"t" => in_text = false,
                    _ => {}
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Text(ref t)) => {
                if in_text {
                    if let Ok(decoded) = t.unescape() {
                        text.push_str(&decoded);
                    }
                }
            }
            Ok(Event::CData(ref c)) => {
                if in_text {
                    text.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            _ => {}
        }
        buf.clear();
    }

    let is_title = style_id
        .as_deref()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("title") || s.trim() == "标题");
    let heading_level = if is_title {
        None
    } else {
        parse_heading_level(style_id.as_deref(), outline_lvl)
    };
    ChildMeta {
        local: local.to_string(),
        anchor_block_id,
        text: normalize_ws(&text),
        heading_level,
        is_title,
        contains_toc: false,
        is_existing_slot: info.is_od_body_sdt || info.is_standalone_body_placeholder,
    }
}

struct BodyFieldFrame {
    begin_child: usize,
    in_instr: bool,
    instr: String,
}

fn handle_toc_field_tag(
    local: &[u8],
    e: &quick_xml::events::BytesStart<'_>,
    child_idx: usize,
    fld_stack: &mut Vec<BodyFieldFrame>,
    toc_spans: &mut Vec<BodyChildRange>,
) {
    match local {
        b"fldSimple" => {
            if let Some(instr) = attr_val(e, "w:instr") {
                if parse_field_instruction(&instr).is_some_and(|(cmd, _)| cmd == "TOC") {
                    toc_spans.push(BodyChildRange {
                        start_child_idx: child_idx,
                        end_child_idx_exclusive: child_idx + 1,
                    });
                }
            }
        }
        b"fldChar" => {
            let ftype = attr_val(e, "w:fldCharType")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            match ftype.as_str() {
                "begin" => fld_stack.push(BodyFieldFrame {
                    begin_child: child_idx,
                    in_instr: true,
                    instr: String::new(),
                }),
                "separate" => {
                    if let Some(top) = fld_stack.last_mut() {
                        top.in_instr = false;
                    }
                }
                "end" => {
                    if let Some(frame) = fld_stack.pop() {
                        if parse_field_instruction(&frame.instr)
                            .is_some_and(|(cmd, _)| cmd == "TOC")
                        {
                            toc_spans.push(BodyChildRange {
                                start_child_idx: frame.begin_child,
                                end_child_idx_exclusive: child_idx + 1,
                            });
                        }
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
}

fn scan_complex_fields_and_tocs(infos: &[BodyChildInfo]) -> (Vec<usize>, Vec<BodyChildRange>) {
    let mut fld_depth_at_cut = vec![0usize; infos.len() + 1];
    let mut toc_spans: Vec<BodyChildRange> = Vec::new();
    let mut fld_stack: Vec<BodyFieldFrame> = Vec::new();

    for (child_idx, info) in infos.iter().enumerate() {
        fld_depth_at_cut[child_idx] = fld_stack.len();
        let mut reader = Reader::from_str(&info.raw_xml);
        let mut buf = Vec::new();
        let mut in_instr_text = false;

        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Eof) | Err(_) => break,
                Ok(Event::Start(ref e)) => {
                    let qn = e.name();
                    let local = local_name_bytes(qn.as_ref());
                    if local == b"instrText" {
                        in_instr_text = true;
                    } else {
                        handle_toc_field_tag(local, e, child_idx, &mut fld_stack, &mut toc_spans);
                    }
                }
                Ok(Event::Empty(ref e)) => {
                    handle_toc_field_tag(
                        local_name_bytes(e.name().as_ref()),
                        e,
                        child_idx,
                        &mut fld_stack,
                        &mut toc_spans,
                    );
                }
                Ok(Event::End(ref e)) => {
                    if local_name_bytes(e.name().as_ref()) == b"instrText" {
                        in_instr_text = false;
                    }
                }
                Ok(Event::Text(ref t)) => {
                    if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                        if let Ok(decoded) = t.unescape() {
                            if let Some(top) = fld_stack.last_mut() {
                                top.instr.push_str(&decoded);
                            }
                        }
                    }
                }
                Ok(Event::CData(ref c)) => {
                    if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                        if let Some(top) = fld_stack.last_mut() {
                            top.instr.push_str(&String::from_utf8_lossy(c.as_ref()));
                        }
                    }
                }
                _ => {}
            }
            buf.clear();
        }
    }

    fld_depth_at_cut[infos.len()] = fld_stack.len();
    while let Some(frame) = fld_stack.pop() {
        if let Some((cmd, _)) = parse_field_instruction(&frame.instr) {
            if cmd == "TOC" {
                toc_spans.push(BodyChildRange {
                    start_child_idx: frame.begin_child,
                    end_child_idx_exclusive: infos.len(),
                });
            }
        }
    }

    toc_spans.sort_by_key(|r| (r.start_child_idx, r.end_child_idx_exclusive));
    let mut merged: Vec<BodyChildRange> = Vec::new();
    for r in toc_spans {
        if let Some(last) = merged.last_mut() {
            if r.start_child_idx < last.end_child_idx_exclusive {
                last.end_child_idx_exclusive =
                    last.end_child_idx_exclusive.max(r.end_child_idx_exclusive);
                continue;
            }
        }
        merged.push(r);
    }
    (fld_depth_at_cut, merged)
}

fn build_cut_boundaries(
    infos: &[BodyChildInfo],
    child_odp_indices: &[Option<usize>],
    fld_depth_at_cut: &[usize],
    scan: &BookmarkRefScan,
    prunable_ids: &HashSet<String>,
) -> Vec<DocxCutBoundary> {
    let n = infos.len();
    let mut starts: Vec<(String, String, usize)> = Vec::new();
    let mut ends_by_id: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, info) in infos.iter().enumerate() {
        for (id, name) in &info.bookmark_starts {
            starts.push((id.clone(), name.clone(), idx));
        }
        for id in &info.bookmark_ends {
            ends_by_id.entry(id.clone()).or_default().push(idx);
        }
    }

    let mut cut_reasons: Vec<Option<String>> = vec![None; n + 1];
    for cut_idx in 0..=n {
        if fld_depth_at_cut[cut_idx] > 0 {
            cut_reasons[cut_idx] =
                Some("此处位于跨段落复杂域 (begin/end) 内部，不能在此切分".to_string());
        }
    }

    for (id, name, s_idx) in starts {
        if prunable_ids.contains(&id) {
            continue;
        }
        let Some(end_indices) = ends_by_id.get(&id) else {
            continue;
        };
        let label = if name.trim().is_empty() {
            id.clone()
        } else {
            name.clone()
        };
        let reason = if is_ephemeral_bookmark_name(&name) {
            if scan.has_uncertain_fields {
                format!(
                    "此处存在跨边界临时书签 ({label})，且文档含未闭合或嵌套复杂域，无法安全裁切"
                )
            } else if scan
                .referenced_names_lower
                .contains(&name.trim().to_ascii_lowercase())
            {
                format!("此处存在被引用的跨边界书签 ({label})，请调整选区范围")
            } else {
                format!("此处存在不可裁切的跨边界书签 ({label})，请调整选区范围")
            }
        } else {
            format!("此处存在跨边界保留书签 ({label})，请调整选区范围")
        };

        for &e_idx in end_indices {
            if e_idx == s_idx {
                continue;
            }
            let lo = s_idx.min(e_idx);
            let hi = s_idx.max(e_idx);
            for slot in cut_reasons.iter_mut().take(hi + 1).skip(lo + 1) {
                if slot.is_none() {
                    *slot = Some(reason.clone());
                }
            }
        }
    }

    cut_reasons
        .into_iter()
        .enumerate()
        .map(|(cut_idx, disabled_reason)| DocxCutBoundary {
            cut_idx,
            allowed: disabled_reason.is_none(),
            anchor_block_id: child_odp_indices
                .get(cut_idx..)
                .and_then(|tail| tail.iter().flatten().copied().next())
                .map(|n| format!("odp{n}")),
            disabled_reason,
        })
        .collect()
}

fn build_groups(
    infos: &[BodyChildInfo],
    metas: &[ChildMeta],
    fld_depth_at_cut: &[usize],
    toc_spans: &[BodyChildRange],
) -> Vec<DocxBodyGroup> {
    if infos.is_empty() {
        return Vec::new();
    }
    let toc_starts: HashSet<usize> = toc_spans.iter().map(|r| r.start_child_idx).collect();
    let toc_ends: HashSet<usize> = toc_spans
        .iter()
        .map(|r| r.end_child_idx_exclusive)
        .collect();

    let mut split_points: Vec<usize> = vec![0];
    for i in 1..infos.len() {
        if fld_depth_at_cut[i] > 0 {
            continue;
        }
        let prev = &infos[i - 1];
        let curr = &infos[i];
        let prev_meta = &metas[i - 1];
        let curr_meta = &metas[i];

        let boundary_break = prev.ends_with_inline_sect_pr.is_some()
            || prev.ends_with_page_break
            || curr.starts_with_page_break
            || prev_meta.is_existing_slot
            || curr_meta.is_existing_slot
            || toc_starts.contains(&i)
            || toc_ends.contains(&i)
            || curr_meta.heading_level.is_some();

        if boundary_break {
            split_points.push(i);
        }
    }
    split_points.push(infos.len());

    let mut groups = Vec::with_capacity(split_points.len() - 1);
    for (g_idx, win) in split_points.windows(2).enumerate() {
        let start = win[0];
        let end = win[1];
        let slice_meta = &metas[start..end];
        let slice_info = &infos[start..end];

        let contains_toc = slice_meta.iter().any(|m| m.contains_toc);
        let is_slot = slice_meta.iter().any(|m| m.is_existing_slot);
        let has_section_break = slice_info
            .iter()
            .any(|c| c.ends_with_inline_sect_pr.is_some());
        let has_page_break = slice_info
            .iter()
            .any(|c| c.ends_with_page_break || c.starts_with_page_break);
        let heading_level = slice_meta.first().and_then(|m| m.heading_level);
        let first_is_title = slice_meta.first().is_some_and(|m| m.is_title);
        let all_tables = slice_meta.iter().all(|m| m.local == "tbl");
        let anchor_block_id = slice_meta.iter().find_map(|m| m.anchor_block_id.clone());

        let kind = if is_slot {
            "body_slot"
        } else if contains_toc {
            "toc"
        } else if first_is_title {
            "cover"
        } else if heading_level.is_some() {
            "heading_section"
        } else if has_section_break || has_page_break {
            "page_section"
        } else if all_tables {
            "table"
        } else {
            "content"
        }
        .to_string();

        let first_non_empty_text = slice_meta
            .iter()
            .find_map(|m| (!m.text.is_empty()).then_some(m.text.as_str()));
        let combined_preview = normalize_ws(
            &slice_meta
                .iter()
                .map(|m| m.text.as_str())
                .filter(|t| !t.is_empty())
                .collect::<Vec<_>>()
                .join(" "),
        );

        let title = if is_slot {
            "[正文插槽标记]".to_string()
        } else if contains_toc {
            first_non_empty_text
                .map(|t| format!("目录：{}", truncate_chars(t, 28)))
                .unwrap_or_else(|| "[目录 (TOC)]".to_string())
        } else if let Some(t) = first_non_empty_text {
            truncate_chars(t, 44)
        } else if all_tables {
            "[表格区块]".to_string()
        } else if slice_info.iter().all(|c| c.is_pure_sect_break_para) {
            "[分节符]".to_string()
        } else {
            format!("[空白段落 ({})]", end - start)
        };

        groups.push(DocxBodyGroup {
            group_id: format!("g{g_idx}"),
            kind,
            title,
            preview_text: truncate_chars(&combined_preview, 120),
            range: BodyChildRange {
                start_child_idx: start,
                end_child_idx_exclusive: end,
            },
            child_count: end - start,
            anchor_block_id,
            heading_level,
            contains_toc,
            has_section_break,
            has_page_break,
        });
    }
    groups
}

fn suggest_recommended_range(
    total: usize,
    groups: &[DocxBodyGroup],
    cut_boundaries: &[DocxCutBoundary],
    existing_slot_child_indices: &[usize],
) -> Option<BodyChildRange> {
    if total == 0 {
        return None;
    }
    let is_legal = |start: usize, end: usize| -> bool {
        start < end
            && end <= total
            && cut_boundaries.get(start).is_some_and(|b| b.allowed)
            && cut_boundaries.get(end).is_some_and(|b| b.allowed)
    };
    if let (Some(&lo), Some(&hi)) = (
        existing_slot_child_indices.first(),
        existing_slot_child_indices.last(),
    ) {
        if is_legal(lo, hi + 1) {
            return Some(BodyChildRange {
                start_child_idx: lo,
                end_child_idx_exclusive: hi + 1,
            });
        }
    }

    let first_heading_idx = groups.iter().position(|g| g.heading_level == Some(1));
    let start_group_idx = if let Some(h_idx) = first_heading_idx {
        if h_idx > 0
            && groups[..h_idx].iter().all(|g| {
                g.kind == "cover" || g.has_section_break || g.has_page_break || g.kind == "toc"
            })
        {
            // Keep leading cover/TOC outside if user has an explicit front cover before Heading 1.
            h_idx
        } else if h_idx > 0 && (groups[0].kind == "cover" || groups[0].has_section_break) {
            1
        } else {
            0
        }
    } else if groups.len() > 1
        && (groups[0].kind == "cover" || groups[0].has_section_break || groups[0].has_page_break)
    {
        1
    } else {
        0
    };

    let cand_start = groups[start_group_idx].range.start_child_idx;
    if is_legal(cand_start, total) {
        return Some(BodyChildRange {
            start_child_idx: cand_start,
            end_child_idx_exclusive: total,
        });
    }
    if is_legal(0, total) {
        return Some(BodyChildRange {
            start_child_idx: 0,
            end_child_idx_exclusive: total,
        });
    }

    for i in 0..total {
        if !cut_boundaries.get(i).is_some_and(|b| b.allowed) {
            continue;
        }
        for j in (i + 1..=total).rev() {
            if cut_boundaries.get(j).is_some_and(|b| b.allowed) {
                return Some(BodyChildRange {
                    start_child_idx: i,
                    end_child_idx_exclusive: j,
                });
            }
        }
    }
    None
}

pub fn inspect_docx_body_structure_bytes(bytes: &[u8]) -> Result<DocxBodyStructureReport, String> {
    inspect_docx_body_structure_with_odp_bytes(bytes).map(|(report, _)| report)
}

pub fn inspect_docx_body_structure_with_odp_bytes(
    bytes: &[u8],
) -> Result<(DocxBodyStructureReport, Vec<Option<usize>>), String> {
    if bytes.starts_with(&OLE2_MAGIC) {
        return Err(
            "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，无法读取正文结构，请先解除密码保护"
                .to_string(),
        );
    }
    if (bytes.len() as u64) > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：源 Word 文档体积超过 32 MiB 上限".to_string());
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("无效的 .dotx / .docx 压缩包: {e}"))?;
    let entries = read_archive_ordered_entries_safely(&mut zip, ".docx", source_docx_zip_limits())?;

    let mut doc_xml_bytes: Option<Vec<u8>> = None;
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    let mut footers: BTreeMap<String, String> = BTreeMap::new();
    let mut warnings = Vec::new();

    for SafeZipEntry {
        name,
        is_dir,
        bytes,
        ..
    } in entries
    {
        if is_dir {
            continue;
        }
        if name == "word/document.xml" {
            doc_xml_bytes = Some(bytes);
        } else if is_word_header_part_path(&name) {
            if let Ok(xml) = std::str::from_utf8(&bytes) {
                headers.insert(name, xml.to_string());
            }
        } else if is_word_footer_part_path(&name) {
            if let Ok(xml) = std::str::from_utf8(&bytes) {
                footers.insert(name, xml.to_string());
            }
        }
    }

    let raw_doc = doc_xml_bytes.ok_or_else(|| "无效模板：缺少 word/document.xml".to_string())?;
    let doc_xml = std::str::from_utf8(&raw_doc)
        .map_err(|_| "无效模板：word/document.xml 不是合法 UTF-8".to_string())?;

    let (_, _, raw_children, _) = parse_raw_body_children(doc_xml)?;
    let mut infos = Vec::with_capacity(raw_children.len());
    let mut metas = Vec::with_capacity(raw_children.len());
    let mut ext_idx = 0usize;
    let mut existing_slot_child_indices = Vec::new();
    let mut child_odp_indices = Vec::with_capacity(raw_children.len());

    for (child_idx, (local, raw_xml)) in raw_children.into_iter().enumerate() {
        let info = inspect_raw_body_child(&local, raw_xml)?;
        if let Some(ref err) = info.nested_slot_error {
            warnings.push(err.clone());
        }
        let (odp_opt, anchor_block_id) = if local == "p" || local == "tbl" {
            let cur = ext_idx;
            ext_idx += 1;
            (Some(cur), Some(format!("odp{cur}")))
        } else {
            (None, None)
        };
        child_odp_indices.push(odp_opt);
        let meta = extract_child_display_meta(&local, &info, anchor_block_id);
        if meta.is_existing_slot {
            existing_slot_child_indices.push(child_idx);
        }
        infos.push(info);
        metas.push(meta);
    }

    let (fld_depth_at_cut, toc_spans) = scan_complex_fields_and_tocs(&infos);
    for span in &toc_spans {
        for m in &mut metas[span.start_child_idx..span.end_child_idx_exclusive] {
            m.contains_toc = true;
        }
    }

    let all_body_xml: String = infos.iter().map(|c| c.raw_xml.as_str()).collect();
    let story_iter = std::iter::once(all_body_xml.as_str())
        .chain(headers.values().map(String::as_str))
        .chain(footers.values().map(String::as_str));
    let scan = scan_bookmark_refs_across_stories(story_iter);
    let prunable_ids = compute_prunable_bookmark_ids_from_pairs(
        infos.iter().flat_map(|c| {
            c.bookmark_starts
                .iter()
                .map(|(id, name)| (id.as_str(), name.as_str()))
        }),
        infos
            .iter()
            .flat_map(|c| c.bookmark_ends.iter().map(String::as_str)),
        &scan,
    );

    let cut_boundaries = build_cut_boundaries(
        &infos,
        &child_odp_indices,
        &fld_depth_at_cut,
        &scan,
        &prunable_ids,
    );
    let groups = build_groups(&infos, &metas, &fld_depth_at_cut, &toc_spans);
    let toc_notices: Vec<DocxTocNotice> = toc_spans
        .into_iter()
        .map(|range| DocxTocNotice {
            code: "StaleToc".to_string(),
            message: "检测到源文档目录 (TOC)，建议将目录范围纳入正文区，由 OneDoc 自动重建 <od-toc/> 目录并更新页码"
                .to_string(),
            anchor_block_id: metas[range.start_child_idx..range.end_child_idx_exclusive]
                .iter()
                .find_map(|m| m.anchor_block_id.clone()),
            range,
        })
        .collect();

    let (fields, field_diags) = scan_template_fields(&all_body_xml, "", &headers, &footers);
    for diag in field_diags {
        if diag.severity == "warning" {
            warnings.push(diag.message);
        }
    }
    let mut placeholder_keys = Vec::new();
    let mut docproperty_keys = Vec::new();
    let mut core_property_keys = Vec::new();
    for f in &fields {
        match f.source_kind.as_str() {
            "placeholder" => placeholder_keys.push(f.key.clone()),
            "docproperty" => docproperty_keys.push(f.key.clone()),
            "core_property" => core_property_keys.push(f.key.clone()),
            _ => {}
        }
    }
    let fields_summary = DocxFieldSummary {
        total_count: fields.len(),
        placeholder_keys,
        docproperty_keys,
        core_property_keys,
        fields,
    };

    let recommended_range = suggest_recommended_range(
        infos.len(),
        &groups,
        &cut_boundaries,
        &existing_slot_child_indices,
    );

    Ok((
        DocxBodyStructureReport {
            total_top_level_children: infos.len(),
            existing_slot_child_indices,
            groups,
            cut_boundaries,
            toc_notices,
            fields_summary,
            recommended_range,
            warnings,
        },
        child_odp_indices,
    ))
}

pub fn inspect_docx_body_structure_file(path: &Path) -> Result<DocxBodyStructureReport, String> {
    let meta = fs::metadata(path).map_err(|e| format!("无法读取 Word 文档信息: {e}"))?;
    if !meta.is_file() {
        return Err("指定的 Word 文档路径不是普通文件".to_string());
    }
    if meta.len() > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：源 Word 文档体积超过 32 MiB 上限".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取 Word 文档失败: {e}"))?;
    inspect_docx_body_structure_bytes(&bytes)
}
