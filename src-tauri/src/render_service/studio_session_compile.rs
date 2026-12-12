use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};

use quick_xml::events::Event;
use quick_xml::Reader;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::{
    validate_archive_entry_count, validate_archive_entry_size, validate_zip_entry_path,
};
use crate::docx_compiler::{
    bake_style_into_shell, compile_docx_with_sanitized_shell_and_options, BookmarkInjectionMode,
    FieldOutputMode, NativeShellCompileOptions, SharedStyleConflictStrategy, TemplateBakeRequest,
};
use crate::models::{
    BodyChildRange, DocBlock, DocDocument, DotxMetadata, DotxRoleMap, DoubleNumberingReport,
    StudioAnchorMapping, StudioPreviewScope, StudioZoneSelection, StyleProfile, TemplateSlotMeta,
    TextRun,
};
use crate::template_pkg::{
    sanitize_source_word_bytes_with_mode, SanitizedDotxShell, SlotExtractionRequest,
    MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES, MAX_TEMPLATE_SOURCE_ENTRIES,
    MAX_TEMPLATE_SOURCE_ENTRY_BYTES, ONEDOC_META_VERSION,
};

const CT_TEMPLATE_MAIN: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
const CT_DOCUMENT_MAIN: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

/// Normalizes a `.dotx` archive in memory so its `[Content_Types].xml` declares a regular
/// Word document main part (`document.main+xml`) instead of `template.main+xml`, without
/// mutating any user file on disk.
pub(crate) fn normalize_dotx_content_types_in_memory(
    raw_bytes: &[u8],
) -> Result<(Vec<u8>, bool), String> {
    if (raw_bytes.len() as u64) > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：源 .dotx / .docx 文件超过 32 MiB 上限".to_string());
    }
    let mut archive = ZipArchive::new(Cursor::new(raw_bytes))
        .map_err(|e| format!("无法打开源 Word ZIP 容器: {e}"))?;
    let entry_count = archive.len();
    validate_archive_entry_count(entry_count, ".dotx/.docx", MAX_TEMPLATE_SOURCE_ENTRIES)?;

    let mut content_types_idx: Option<usize> = None;
    for i in 0..entry_count {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取源 Word ZIP 条目失败: {e}"))?;
        let name = entry.name().to_string();
        validate_zip_entry_path(&name)?;
        if entry.enclosed_name().is_none() {
            return Err(format!("安全拦截：源文件 ZIP 路径逃逸 ({name})"));
        }
        let lower = name.to_ascii_lowercase();
        if lower.contains("vbaproject") || lower.contains("vbadata") {
            return Err(
                "安全拦截：禁止导入含 VBA 宏工程的模板/文档，请先另存为无宏 .docx / .dotx"
                    .to_string(),
            );
        }
        if name == "[Content_Types].xml" && !entry.is_dir() {
            validate_archive_entry_size(
                &name,
                entry.size(),
                ".dotx/.docx",
                "声明解压大小",
                MAX_TEMPLATE_SOURCE_ENTRY_BYTES,
            )?;
            content_types_idx = Some(i);
        }
    }

    let Some(ct_idx) = content_types_idx else {
        return Ok((raw_bytes.to_vec(), false));
    };

    let (ct_bytes, ct_opts) = {
        let entry = archive
            .by_index(ct_idx)
            .map_err(|e| format!("读取 [Content_Types].xml 失败: {e}"))?;
        let method = match entry.compression() {
            CompressionMethod::Stored => CompressionMethod::Stored,
            _ => CompressionMethod::Deflated,
        };
        let opts = entry.options().compression_method(method);
        let mut limited = entry.take(MAX_TEMPLATE_SOURCE_ENTRY_BYTES.saturating_add(1));
        let mut buf = Vec::new();
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 [Content_Types].xml 失败: {e}"))?;
        validate_archive_entry_size(
            "[Content_Types].xml",
            buf.len() as u64,
            ".dotx/.docx",
            "实际解压大小",
            MAX_TEMPLATE_SOURCE_ENTRY_BYTES,
        )?;
        (buf, opts)
    };

    let ct_text = std::str::from_utf8(&ct_bytes)
        .map_err(|_| "源文档 [Content_Types].xml 不是合法 UTF-8".to_string())?;
    if ct_text.contains("macroEnabled") {
        return Err(
            "安全拦截：禁止导入含宏启用的 Word 文档类型，请另存为无宏 .docx / .dotx".to_string(),
        );
    }
    if !ct_text.contains(CT_TEMPLATE_MAIN) {
        return Ok((raw_bytes.to_vec(), false));
    }

    let normalized_ct = ct_text.replace(CT_TEMPLATE_MAIN, CT_DOCUMENT_MAIN);
    let mut out_cursor = Cursor::new(Vec::with_capacity(raw_bytes.len()));
    {
        let mut writer = ZipWriter::new(&mut out_cursor);
        for i in 0..entry_count {
            if i == ct_idx {
                writer
                    .start_file("[Content_Types].xml", ct_opts)
                    .map_err(|e| format!("写入规范化 [Content_Types].xml 失败: {e}"))?;
                writer
                    .write_all(normalized_ct.as_bytes())
                    .map_err(|e| format!("写入规范化 [Content_Types].xml 内容失败: {e}"))?;
                continue;
            }
            let entry = archive
                .by_index(i)
                .map_err(|e| format!("读取源 Word ZIP 条目失败: {e}"))?;
            if entry.is_dir() {
                let name = entry.name().to_string();
                let opts = entry.options();
                writer
                    .add_directory(name, opts)
                    .map_err(|e| format!("复制源 Word ZIP 目录失败: {e}"))?;
            } else {
                writer
                    .raw_copy_file(entry)
                    .map_err(|e| format!("复制源 Word ZIP 条目失败: {e}"))?;
            }
        }
        writer
            .finish()
            .map_err(|e| format!("完成规范化 .docx ZIP 打包失败: {e}"))?;
    }
    Ok((out_cursor.into_inner(), true))
}

pub(crate) fn studio_zone_to_slot_request(
    zone: Option<&StudioZoneSelection>,
) -> SlotExtractionRequest {
    match zone {
        None | Some(StudioZoneSelection::AutoCompat) => SlotExtractionRequest::AutoCompat,
        Some(StudioZoneSelection::AutoStrict) => SlotExtractionRequest::AutoStrict,
        Some(StudioZoneSelection::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        }) => SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: *start_child_idx,
            end_child_idx_exclusive: *end_child_idx_exclusive,
            excluded_ranges: excluded_ranges.clone(),
        },
        Some(StudioZoneSelection::StyleOnly) => SlotExtractionRequest::StyleOnly,
    }
}

pub(crate) fn count_top_level_prefix_items(prefix_xml: &str) -> usize {
    if prefix_xml.trim().is_empty() {
        return 0;
    }
    let wrapped = format!("<root>{prefix_xml}</root>");
    let mut reader = Reader::from_str(&wrapped);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut count = 0usize;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                if depth == 1 {
                    let qn = e.name();
                    let local = local_name_bytes(qn.as_ref());
                    if local == b"p" || local == b"tbl" {
                        count += 1;
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if depth == 1 {
                    let qn = e.name();
                    let local = local_name_bytes(qn.as_ref());
                    if local == b"p" || local == b"tbl" {
                        count += 1;
                    }
                }
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
        buf.clear();
    }
    count
}

pub(crate) fn build_scoped_preview_doc(
    doc: &DocDocument,
    scope: Option<&StudioPreviewScope>,
) -> Result<(DocDocument, bool, Option<String>), String> {
    let Some(s) = scope else {
        return Ok((doc.clone(), false, None));
    };
    if s.start_block_index >= s.end_block_index_exclusive {
        return Err("局部快速预览块范围无效：起始索引必须小于结束索引".to_string());
    }
    if doc.blocks.is_empty() {
        return Ok((doc.clone(), true, Some(s.label.clone())));
    }
    let start = s.start_block_index.min(doc.blocks.len().saturating_sub(1));
    let end = s
        .end_block_index_exclusive
        .clamp(start.saturating_add(1), doc.blocks.len());
    let mut out = doc.clone();
    out.blocks = doc.blocks[start..end].to_vec();
    Ok((out, true, Some(s.label.clone())))
}

pub(crate) fn parse_validated_numbering_mode(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(mode) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if matches!(mode, "native" | "suppress" | "none") {
        Ok(Some(mode.to_string()))
    } else {
        Err("非法标题编号模式，仅支持 native / suppress / none".to_string())
    }
}

pub(crate) fn block_id_of(block: &DocBlock) -> &str {
    match block {
        DocBlock::Title { id, .. }
        | DocBlock::Subtitle { id, .. }
        | DocBlock::Heading { id, .. }
        | DocBlock::Paragraph { id, .. }
        | DocBlock::Quote { id, .. }
        | DocBlock::CodeBlock { id, .. }
        | DocBlock::List { id, .. }
        | DocBlock::Table { id, .. }
        | DocBlock::Divider { id, .. }
        | DocBlock::PageBreak { id }
        | DocBlock::Image { id, .. }
        | DocBlock::Toc { id, .. }
        | DocBlock::SectionBreak { id, .. } => id,
    }
}

pub(crate) fn filter_studio_doc_for_zone(
    fallback_doc: &DocDocument,
    anchor_mappings: &[StudioAnchorMapping],
    child_odp_indices: &[Option<usize>],
    toc_ranges: &[BodyChildRange],
    zone_selection: Option<&StudioZoneSelection>,
) -> DocDocument {
    let Some(StudioZoneSelection::UserTopLevelRange {
        start_child_idx,
        end_child_idx_exclusive,
        excluded_ranges,
    }) = zone_selection
    else {
        return fallback_doc.clone();
    };
    if child_odp_indices.is_empty() {
        return fallback_doc.clone();
    }
    let start = (*start_child_idx).min(child_odp_indices.len());
    let end = (*end_child_idx_exclusive).min(child_odp_indices.len());
    if start >= end {
        return fallback_doc.clone();
    }

    let is_excluded_child = |idx: usize| -> bool {
        excluded_ranges
            .iter()
            .any(|r| idx >= r.start_child_idx && idx < r.end_child_idx_exclusive)
    };
    let selected_odps: HashSet<usize> = (start..end)
        .filter(|&idx| !is_excluded_child(idx))
        .filter_map(|idx| child_odp_indices[idx])
        .collect();

    let mut block_to_odps: HashMap<&str, Vec<usize>> = HashMap::new();
    for m in anchor_mappings {
        block_to_odps
            .entry(m.draft_block_id.as_str())
            .or_default()
            .push(m.source_top_level_index);
    }

    let mut filtered_blocks: Vec<DocBlock> = fallback_doc
        .blocks
        .iter()
        .filter(|b| {
            let bid = block_id_of(b);
            block_to_odps
                .get(bid)
                .is_some_and(|odps| odps.iter().any(|o| selected_odps.contains(o)))
        })
        .cloned()
        .collect();

    let included_toc_odp = toc_ranges
        .iter()
        .filter(|r| {
            r.start_child_idx >= start
                && r.end_child_idx_exclusive <= end
                && !excluded_ranges.iter().any(|ex| {
                    ex.start_child_idx < r.end_child_idx_exclusive
                        && r.start_child_idx < ex.end_child_idx_exclusive
                })
        })
        .map(|r| {
            child_odp_indices[r.start_child_idx..r.end_child_idx_exclusive]
                .iter()
                .flatten()
                .copied()
                .min()
                .or_else(|| {
                    child_odp_indices[r.end_child_idx_exclusive..end]
                        .iter()
                        .flatten()
                        .copied()
                        .min()
                })
                .unwrap_or(usize::MAX)
        })
        .min();

    if let Some(toc_min_odp) = included_toc_odp {
        if !filtered_blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Toc { .. }))
        {
            let insert_pos = filtered_blocks
                .iter()
                .position(|b| {
                    block_to_odps
                        .get(block_id_of(b))
                        .and_then(|v| v.iter().copied().min())
                        .is_some_and(|min_o| min_o >= toc_min_odp)
                })
                .unwrap_or(filtered_blocks.len());
            filtered_blocks.insert(
                insert_pos,
                DocBlock::Toc {
                    id: "toc-slot".to_string(),
                    title: Some("目录".to_string()),
                    max_level: Some(3),
                },
            );
        }
    }

    if filtered_blocks.is_empty() {
        filtered_blocks.push(DocBlock::Paragraph {
            id: "slot-empty".to_string(),
            runs: vec![TextRun::plain("")],
            indent: None,
            align: None,
        });
    }

    let mut out = fallback_doc.clone();
    out.blocks = filtered_blocks;
    out
}

pub(crate) struct CompiledStudioDraftOutput {
    pub(crate) bytes: Vec<u8>,
    pub(crate) warnings: Vec<String>,
    pub(crate) scoped: bool,
    pub(crate) scope_label: Option<String>,
    pub(crate) slot_meta: TemplateSlotMeta,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compile_studio_draft_docx_bytes(
    source_bytes: &[u8],
    session_id: &str,
    base_profile: &StyleProfile,
    base_role_map: &DotxRoleMap,
    double_numbering: Option<&DoubleNumberingReport>,
    effective_profile: &StyleProfile,
    role_map_override: Option<&DotxRoleMap>,
    heading_numbering_mode: Option<&str>,
    doc: &DocDocument,
    zone_selection: Option<&StudioZoneSelection>,
    preview_scope: Option<&StudioPreviewScope>,
    override_shell: Option<SanitizedDotxShell>,
) -> Result<CompiledStudioDraftOutput, String> {
    let slot_req = studio_zone_to_slot_request(zone_selection);
    let mut shell = match override_shell {
        Some(cached) => cached,
        None => sanitize_source_word_bytes_with_mode(source_bytes, slot_req)?,
    };
    let active_role_map = role_map_override.unwrap_or(base_role_map);

    let outcome = bake_style_into_shell(
        &mut shell,
        &TemplateBakeRequest {
            base_profile,
            effective_profile,
            role_map: active_role_map,
            conflict_strategy: SharedStyleConflictStrategy::SplitDerived,
        },
    )?;

    let mut next_dn = double_numbering.cloned();
    if let (Some(mode), Some(ref mut dn)) = (heading_numbering_mode, next_dn.as_mut()) {
        dn.recommended_choice = mode.to_string();
    }

    shell.existing_meta = Some(DotxMetadata {
        template_id: format!("studio-{session_id}"),
        shell_hash: String::new(),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "studio_session".to_string(),
        profile: effective_profile.clone(),
        role_map: outcome.updated_role_map.clone(),
        fonts: shell.fonts.clone(),
        double_numbering: next_dn,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: (!shell.fields.is_empty()).then(|| shell.fields.clone()),
        diagnostics: (!shell.diagnostics.is_empty()).then(|| shell.diagnostics.clone()),
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    });

    let (scoped_doc, scoped, scope_label) = build_scoped_preview_doc(doc, preview_scope)?;
    let doc_fields = scoped_doc.fields.as_ref().filter(|m| !m.is_empty());
    let compile_opts = NativeShellCompileOptions {
        heading_numbering_override: heading_numbering_mode,
        field_values: doc_fields,
        field_output_mode: FieldOutputMode::NativeDocProperty,
        compression: CompressionMethod::Deflated,
        bookmark_mode: BookmarkInjectionMode::Preview,
        field_cache_hints: None,
    };
    let compiled = compile_docx_with_sanitized_shell_and_options(
        &scoped_doc,
        effective_profile,
        &shell,
        None,
        None,
        &compile_opts,
    )?;

    Ok(CompiledStudioDraftOutput {
        bytes: compiled,
        warnings: outcome.warnings,
        scoped,
        scope_label,
        slot_meta: shell.slot_meta,
    })
}
