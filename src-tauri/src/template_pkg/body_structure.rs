use super::body_regions::{
    inspect_raw_body_child, parse_raw_body_children, BodyChildInfo, FldMarker,
};
use super::body_structure_diag::{
    build_cut_boundaries, build_toc_notices, compute_section_semantics,
    enrich_groups_with_sections, scan_complex_fields_and_tocs,
};
use super::bookmark_prune::{compute_prunable_bookmark_ids_from_pairs, scan_source_bookmarks};
use super::field_markers::scan_source_fields;
use super::sanitizer::source_docx_zip_limits;
use super::xml_doc_parts::{
    collect_hf_rel_targets, is_word_footer_part_path, is_word_header_part_path,
};
use super::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{read_archive_ordered_entries_safely, SafeZipEntry};
use crate::models::{
    BodyChildRange, DocxBodyChild, DocxBodyChildKind, DocxBodyGroup, DocxBodyStructureReport,
    DocxFieldSummary,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use zip::ZipArchive;

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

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

    super::xml_meta::scan_custom_xml_strict(&entries)?;
    let (header_targets, footer_targets) = match entries
        .iter()
        .find(|entry| entry.name == "word/_rels/document.xml.rels" && !entry.is_dir)
    {
        Some(rels) => collect_hf_rel_targets(
            std::str::from_utf8(&rels.bytes)
                .map_err(|_| "word/_rels/document.xml.rels 不是合法 UTF-8")?,
        ),
        None => (HashSet::new(), HashSet::new()),
    };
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
        if let Some(label) = super::sanitizer::is_dangerous_entry_name(&name) {
            let warning = format!("源文件含有 {label}，生成模板时将剥离");
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
            continue;
        }
        if name == "[Content_Types].xml" {
            let types =
                std::str::from_utf8(&bytes).map_err(|_| "[Content_Types].xml 不是合法 UTF-8")?;
            if types.contains("macroEnabled") || types.contains("vbaProject") {
                warnings.push("源文件声明宏内容，生成模板时将剥离".to_string());
            }
        } else if name == "word/document.xml" {
            doc_xml_bytes = Some(bytes);
        } else if is_word_header_part_path(&name) || header_targets.contains(&name) {
            let xml = String::from_utf8(bytes).map_err(|_| format!("{name} 不是合法 UTF-8"))?;
            headers.insert(name, xml);
        } else if is_word_footer_part_path(&name) || footer_targets.contains(&name) {
            let xml = String::from_utf8(bytes).map_err(|_| format!("{name} 不是合法 UTF-8"))?;
            footers.insert(name, xml);
        }
    }

    let raw_doc = doc_xml_bytes.ok_or_else(|| "无效模板：缺少 word/document.xml".to_string())?;
    let doc_xml = std::str::from_utf8(&raw_doc)
        .map_err(|_| "无效模板：word/document.xml 不是合法 UTF-8".to_string())?;

    let (_, _, raw_children, trailing_sect_pr) = parse_raw_body_children(doc_xml)?;
    let infos = raw_children
        .into_iter()
        .map(|(local, raw_xml)| inspect_raw_body_child(&local, raw_xml))
        .collect::<Result<Vec<_>, _>>()?;
    let mut metas = Vec::with_capacity(infos.len());
    let mut existing_slot_child_indices = Vec::new();
    let mut child_odp_indices = Vec::with_capacity(infos.len());

    for (info, position) in infos.iter().zip(source_positions(&infos)) {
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

    let field_scan = scan_complex_fields_and_tocs(&infos);
    for span in &field_scan.toc_spans {
        for m in &mut metas[span.start_child_idx..span.end_child_idx_exclusive] {
            m.contains_toc = true;
        }
    }

    let (scan, bookmark_links) = scan_source_bookmarks(&infos, headers.iter().chain(&footers));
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

    let sec_plan = compute_section_semantics(&infos, trailing_sect_pr.as_deref());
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

    let toc_notices = build_toc_notices(field_scan.toc_spans, &anchor_for_child);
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
