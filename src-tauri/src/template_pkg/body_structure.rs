mod toc_changes;
use super::body_regions::{BodyChildInfo, FldMarker};
use super::body_structure_diag::{
    build_cut_boundaries, build_toc_notices, enrich_groups_with_sections,
    scan_complex_fields_and_tocs,
};
use super::bookmark_prune::{compute_prunable_bookmark_ids_from_pairs, scan_source_bookmarks};
use super::field_markers::scan_source_fields;
use super::source_document::{read_source_document, SourceDocument};
use super::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::models::{
    BodyChildRange, DocxBodyChild, DocxBodyChildKind, DocxBodyGroup, DocxBodyStructureReport,
    DocxFieldSummary,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
#[derive(Debug, Clone)]
pub(super) struct SourcePosition {
    pub child_idx: usize,
    pub anchor_block_id: Option<String>,
    odp_idx: Option<usize>,
}

pub(super) fn source_positions(infos: &[BodyChildInfo]) -> Vec<SourcePosition> {
    let existing: HashSet<_> = infos
        .iter()
        .flat_map(|info| {
            info.bookmark_starts
                .iter()
                .map(|(_, name)| name.to_ascii_lowercase())
        })
        .collect();
    let mut next_odp = 0;
    let mut field_depth = 0usize;
    infos
        .iter()
        .enumerate()
        .map(|(child_idx, info)| {
            // ExternalParagraphs advances even when field interiors or name
            // collisions suppress injection. Keep that index for draft filtering.
            let odp_idx = matches!(info.local_root.as_str(), "p" | "tbl").then(|| {
                let idx = next_odp;
                next_odp += 1;
                idx
            });
            let anchor_block_id = odp_idx
                .filter(|_| field_depth == 0)
                .map(|idx| format!("odp{idx}"))
                .filter(|name| !existing.contains(name));
            for marker in &info.fld_markers {
                match marker {
                    FldMarker::Begin => field_depth += 1,
                    FldMarker::End => field_depth = field_depth.saturating_sub(1),
                }
            }
            SourcePosition {
                child_idx,
                anchor_block_id,
                odp_idx,
            }
        })
        .collect()
}

#[derive(Debug, Clone)]
struct ChildMeta {
    paragraph_style: Option<String>,
    direct_outline: Option<u8>,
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
) -> Result<ChildMeta, String> {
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
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("正文结构解析失败: {e}")),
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
                    b"p" if depth > 1 => text.push(' '),
                    _ => {}
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Text(ref t)) => {
                if in_text {
                    text.push_str(&t.unescape().map_err(|e| format!("正文文本解析失败: {e}"))?);
                }
            }
            Ok(Event::CData(ref c)) => {
                if in_text {
                    text.push_str(
                        std::str::from_utf8(c.as_ref()).map_err(|_| "正文文本不是合法 UTF-8")?,
                    );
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
    Ok(ChildMeta {
        paragraph_style: style_id,
        direct_outline: outline_lvl,
        local: local.to_string(),
        anchor_block_id,
        text: normalize_ws(&text),
        heading_level,
        is_title,
        contains_toc: false,
        is_existing_slot: info.is_od_body_sdt || info.is_standalone_body_placeholder,
    })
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
            section_index: None,
            section_break_after: None,
            page_number_format: None,
            page_number_restart: None,
            header_footer_changed: None,
            section_change_summary: None,
        });
    }
    groups
}

pub fn inspect_docx_body_structure_bytes(bytes: &[u8]) -> Result<DocxBodyStructureReport, String> {
    inspect_docx_body_structure_with_odp_bytes(bytes).map(|(report, _)| report)
}

pub fn inspect_docx_body_structure_with_odp_bytes(
    bytes: &[u8],
) -> Result<(DocxBodyStructureReport, Vec<Option<usize>>), String> {
    inspect_body(bytes, true)
}

/// The legacy zoning importer may discard unreferenced ephemeral bookmarks.
/// Selecting a span for native retention never authorizes that cleanup.
pub(crate) fn inspect_native_boundaries(bytes: &[u8]) -> Result<DocxBodyStructureReport, String> {
    inspect_body(bytes, false).map(|(report, _)| report)
}

/// Native spans have to keep every bookmark and field intact, including
/// temporary Word bookmarks and markers with escaped XML attributes.
fn native_depths(infos: &[BodyChildInfo]) -> Result<Vec<usize>, String> {
    use super::bookmark_prune::bookmark_attr;
    let mut depths = vec![0];
    let mut separated = Vec::new();
    let mut bookmarks = HashMap::new();
    let mut seen = HashSet::new();
    for info in infos {
        // Cut boundaries join the indexed endpoints by decoded string. Every
        // marker must be indexed, even inside unexpected section markup.
        let mut starts = info.bookmark_starts.iter().map(|(id, _)| id);
        let mut ends = info.bookmark_ends.iter();
        let mut reader = Reader::from_str(&info.raw_xml);
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(e) | Event::Empty(e) => match local_name_bytes(e.name().as_ref()) {
                    b"fldChar" => match bookmark_attr(&e, b"fldCharType")?.as_deref() {
                        Some("begin") => separated.push(false),
                        Some("separate") if separated.last() == Some(&false) => {
                            *separated.last_mut().expect("checked field") = true;
                        }
                        Some("end") if !separated.is_empty() => {
                            separated.pop();
                        }
                        _ => return Err("无法确认原稿域的边界".into()),
                    },
                    b"bookmarkStart" | b"bookmarkEnd" => {
                        let spelling = bookmark_attr(&e, b"id")?.ok_or("原稿书签缺少标识")?;
                        let id = spelling.parse::<i64>().map_err(|_| "原稿书签标识无效")?;
                        let start = local_name_bytes(e.name().as_ref()) == b"bookmarkStart";
                        let indexed = if start { starts.next() } else { ends.next() };
                        if indexed != Some(&spelling) {
                            return Err("原稿书签边界与正文结构不一致".into());
                        }
                        if start {
                            if !seen.insert(id) {
                                return Err("原稿书签标识重复".into());
                            }
                            bookmarks.insert(id, spelling);
                        } else if bookmarks.remove(&id).ok_or("原稿书签缺少起点")? != spelling
                        {
                            return Err("原稿书签起止标识拼写不一致".into());
                        }
                    }
                    _ => {}
                },
                Event::Eof => break,
                _ => {}
            }
        }
        depths.push(separated.len());
    }
    if !separated.is_empty() || !bookmarks.is_empty() {
        return Err("原稿中的域或书签没有结束".into());
    }
    Ok(depths)
}

fn inspect_body(
    bytes: &[u8],
    prune_ephemeral: bool,
) -> Result<(DocxBodyStructureReport, Vec<Option<usize>>), String> {
    let SourceDocument {
        infos,
        prefix_toc,
        styles_xml,
        headers,
        footers,
        positions,
        sec_plan,
        header_footer_scopes,
        mut warnings,
        ..
    } = read_source_document(bytes)?;
    let mut metas = Vec::with_capacity(infos.len());
    let mut existing_slot_child_indices = Vec::new();
    let mut child_odp_indices = Vec::with_capacity(infos.len());

    for (info, position) in infos.iter().zip(positions) {
        if let Some(ref err) = info.nested_slot_error {
            warnings.push(err.clone());
        }
        child_odp_indices.push(position.odp_idx);
        let meta = extract_child_display_meta(&info.local_root, info, position.anchor_block_id)?;
        if meta.is_existing_slot {
            existing_slot_child_indices.push(position.child_idx);
        }
        metas.push(meta);
    }

    let mut field_scan = scan_complex_fields_and_tocs(&infos);
    if !prune_ephemeral {
        field_scan.fld_depth_at_cut = native_depths(&infos)?;
    }
    for span in &field_scan.toc_spans {
        for m in &mut metas[span.start_child_idx..span.end_child_idx_exclusive] {
            m.contains_toc = true;
        }
    }

    let (scan, bookmark_links) = scan_source_bookmarks(&infos, headers.iter().chain(&footers));
    let prunable_ids = if prune_ephemeral {
        compute_prunable_bookmark_ids_from_pairs(
            infos.iter().flat_map(|c| {
                c.bookmark_starts
                    .iter()
                    .map(|(id, name)| (id.as_str(), name.as_str()))
            }),
            infos
                .iter()
                .flat_map(|c| c.bookmark_ends.iter().map(String::as_str)),
            &scan,
        )
    } else {
        HashSet::new()
    };

    let anchor_for_child: Vec<Option<String>> =
        metas.iter().map(|m| m.anchor_block_id.clone()).collect();
    let cut_boundaries = build_cut_boundaries(
        &infos,
        &anchor_for_child,
        &field_scan,
        &scan,
        &prunable_ids,
        &sec_plan,
    );
    let mut groups = build_groups(
        &infos,
        &metas,
        &field_scan.fld_depth_at_cut,
        &field_scan.toc_spans,
    );
    enrich_groups_with_sections(&mut groups, &sec_plan);

    let mut toc_notices = build_toc_notices(field_scan.toc_spans, &anchor_for_child);
    if let (Some(prefix), Some(styles)) = (prefix_toc.as_ref(), styles_xml.as_deref()) {
        toc_changes::describe(&mut toc_notices, prefix, &infos, &metas, styles)?;
    }
    let contains_toc = !toc_notices.is_empty();

    let source_fields = scan_source_fields(
        infos.iter().map(|info| info.raw_xml.as_str()),
        &headers,
        &footers,
    );
    let children = metas
        .into_iter()
        .zip(source_fields.child_keys)
        .enumerate()
        .map(|(child_idx, (meta, field_keys))| DocxBodyChild {
            child_idx,
            kind: match meta.local.as_str() {
                "p" => DocxBodyChildKind::Paragraph,
                "tbl" => DocxBodyChildKind::Table,
                _ => DocxBodyChildKind::Other,
            },
            preview_text: truncate_chars(&meta.text, 80),
            anchor_block_id: meta.anchor_block_id,
            section_index: sec_plan.child_section_index[child_idx],
            contains_toc: meta.contains_toc,
            has_section_break: infos[child_idx].ends_with_inline_sect_pr.is_some(),
            field_keys,
        })
        .collect();
    let fields = source_fields.fields;
    for diag in source_fields.diagnostics {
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

    Ok((
        DocxBodyStructureReport {
            total_top_level_children: infos.len(),
            children,
            bookmark_links,
            header_footer_parts: source_fields.header_footer_parts,
            header_footer_scopes,
            existing_slot_child_indices,
            groups,
            cut_boundaries,
            toc_notices,
            fields_summary,
            contains_toc: Some(contains_toc),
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
