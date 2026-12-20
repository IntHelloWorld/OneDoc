use super::alignment::{
    align_blocks, summarize_block, validate_tracked_run_edits, AlignedBlock, BlockSummary,
};
use super::diff::format_text_body_runs;
use super::read_docx_entries_safely;
use super::redline_pkg::prepare_redline_package_union;
use super::redline_xml::{
    body_el_xml, diff_para_xml, diff_table_xml, extract_body_parts, mark_para_xml_as_track,
    mark_table_xml_as_track, remap_rids_in_xml, BodyEl,
};
use crate::common::crypto::current_iso_utc;
use crate::common::xml::escape_xml_attr;
use crate::common::zip_guard::SafeZipEntry;
use crate::docx_compiler::{
    compile_docx_with_ledger, compile_docx_with_native_shell_and_ledger_with_options,
    sanitize_deliverable_custom_props_bytes, scan_shell_max_ids, BlockEmissionSpan, EmissionLedger,
    FieldOutputMode, NativeShellCompileOptions,
};
use crate::models::{DocDocument, StyleProfile};
use crate::numbering::compute_heading_display;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use zip::{CompressionMethod, ZipArchive};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FixedZoneRedlinePolicy {
    /// Emit updated fixed-zone prefix/suffix/properties from the proposed build with zero Track Changes.
    #[default]
    UseProposed,
    /// Preserve base fixed-zone prefix/suffix/properties verbatim with zero Track Changes.
    UseBase,
}

#[derive(Debug, Clone, Default)]
pub struct RedlineExportOptions<'a> {
    pub field_output_mode: FieldOutputMode,
    pub field_values: BTreeMap<String, String>,
    pub base_field_values: Option<BTreeMap<String, String>>,
    pub fixed_zone_policy: FixedZoneRedlinePolicy,
    pub heading_numbering_mode: Option<&'a str>,
}

fn validate_redline_zones(
    ledger: &EmissionLedger,
    elements_len: usize,
    label: &str,
) -> Result<(), String> {
    let z = &ledger.zones;
    if z.prefix_range.start != 0
        || z.prefix_range.end != z.editable_range.start
        || z.editable_range.end != z.suffix_range.start
        || z.suffix_range.end != elements_len
        || z.editable_range.start > z.editable_range.end
    {
        return Err(format!(
            "{label} BodyZoneRanges 与 <w:body> 子元素范围不一致"
        ));
    }
    for span in &ledger.spans {
        if span.elem_range.start < z.editable_range.start
            || span.elem_range.end > z.editable_range.end
        {
            return Err(format!(
                "{label} EmissionLedger span({}) 越出可编辑区 {:?}",
                span.block_id, z.editable_range
            ));
        }
    }
    Ok(())
}

fn scan_packages_next_track_change_id(
    base_entries: &[SafeZipEntry],
    prop_entries: &[SafeZipEntry],
) -> u64 {
    let xml_strs: Vec<&str> = base_entries
        .iter()
        .chain(prop_entries.iter())
        .filter(|e| !e.is_dir && e.name.to_ascii_lowercase().ends_with(".xml"))
        .filter_map(|e| std::str::from_utf8(&e.bytes).ok())
        .collect();
    scan_shell_max_ids(&xml_strs).safe_next_track_change_id()
}

fn sanitize_redline_custom_props(
    base_entries: &[SafeZipEntry],
    prop_entries: &[SafeZipEntry],
    policy: FixedZoneRedlinePolicy,
) -> Result<Option<Vec<u8>>, String> {
    let entries = match policy {
        FixedZoneRedlinePolicy::UseProposed => prop_entries,
        FixedZoneRedlinePolicy::UseBase => base_entries,
    };
    let raw_opt = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "docProps/custom.xml")
        .map(|e| e.bytes.as_slice());
    match raw_opt {
        Some(bytes) => sanitize_deliverable_custom_props_bytes(bytes),
        None => Ok(None),
    }
}

fn emit_deleted_span(
    span: &BlockEmissionSpan,
    base_elements: &[BodyEl],
    author_str: &str,
    date: &str,
    out: &mut String,
    next_id: &mut u64,
) {
    let end = span.elem_range.end.min(base_elements.len());
    let start = span.elem_range.start.min(end);
    for el in &base_elements[start..end] {
        match el {
            BodyEl::Para { xml, .. } => {
                out.push_str(&mark_para_xml_as_track(
                    xml, true, author_str, date, next_id,
                ));
            }
            BodyEl::Table { xml } => {
                out.push_str(&mark_table_xml_as_track(
                    xml, true, author_str, date, next_id,
                ));
            }
            BodyEl::Other { xml } => out.push_str(xml),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_added_span(
    span: &BlockEmissionSpan,
    summary: &BlockSummary,
    prop_elements: &[BodyEl],
    prop_rid_map: &HashMap<String, String>,
    author_str: &str,
    date: &str,
    out: &mut String,
    next_id: &mut u64,
) {
    if span.kind == "image" {
        let label = if summary.text.is_empty() {
            "新增图片".to_string()
        } else {
            format!("新增图片: {}", summary.text)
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

    let end = span.elem_range.end.min(prop_elements.len());
    let start = span.elem_range.start.min(end);
    for el in &prop_elements[start..end] {
        match el {
            BodyEl::Para { xml, .. } => {
                let remapped = remap_rids_in_xml(xml, prop_rid_map);
                out.push_str(&mark_para_xml_as_track(
                    &remapped, false, author_str, date, next_id,
                ));
            }
            BodyEl::Table { xml } => {
                let remapped = remap_rids_in_xml(xml, prop_rid_map);
                out.push_str(&mark_table_xml_as_track(
                    &remapped, false, author_str, date, next_id,
                ));
            }
            BodyEl::Other { xml } => {
                out.push_str(&remap_rids_in_xml(xml, prop_rid_map));
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_modified_table(
    b_span: &BlockEmissionSpan,
    p_span: &BlockEmissionSpan,
    b_summary: &BlockSummary,
    p_summary: &BlockSummary,
    base_elements: &[BodyEl],
    prop_elements: &[BodyEl],
    prop_rid_map: &HashMap<String, String>,
    author_str: &str,
    date: &str,
    out: &mut String,
    next_id: &mut u64,
) {
    let b_end = b_span.elem_range.end.min(base_elements.len());
    let b_start = b_span.elem_range.start.min(b_end);
    let p_end = p_span.elem_range.end.min(prop_elements.len());
    let p_start = p_span.elem_range.start.min(p_end);
    let b_slice = &base_elements[b_start..b_end];
    let p_slice = &prop_elements[p_start..p_end];

    let b_tbl_pos = b_slice
        .iter()
        .position(|el| matches!(el, BodyEl::Table { .. }));
    let p_tbl_pos = p_slice
        .iter()
        .position(|el| matches!(el, BodyEl::Table { .. }));

    if b_summary.has_caption || p_summary.has_caption {
        let b_cap = if b_summary.has_caption && b_tbl_pos.is_some_and(|idx| idx > 0) {
            match &b_slice[0] {
                BodyEl::Para { xml, .. } => Some(xml.as_str()),
                _ => None,
            }
        } else {
            None
        };
        let p_cap = if p_summary.has_caption && p_tbl_pos.is_some_and(|idx| idx > 0) {
            match &p_slice[0] {
                BodyEl::Para { xml, .. } => Some(remap_rids_in_xml(xml, prop_rid_map)),
                _ => None,
            }
        } else {
            None
        };

        match (b_cap, p_cap.as_deref()) {
            (Some(bc), Some(pc)) => {
                out.push_str(&diff_para_xml(bc, pc, author_str, date, next_id));
            }
            (Some(bc), None) => {
                out.push_str(&mark_para_xml_as_track(bc, true, author_str, date, next_id));
            }
            (None, Some(pc)) => {
                out.push_str(&mark_para_xml_as_track(
                    pc, false, author_str, date, next_id,
                ));
            }
            (None, None) => {}
        }
    }

    if let (Some(bt_idx), Some(pt_idx)) = (b_tbl_pos, p_tbl_pos) {
        if let (BodyEl::Table { xml: bt }, BodyEl::Table { xml: pt }) =
            (&b_slice[bt_idx], &p_slice[pt_idx])
        {
            let remapped_pt = remap_rids_in_xml(pt, prop_rid_map);
            out.push_str(&diff_table_xml(bt, &remapped_pt, author_str, date, next_id));
        }
    }

    // Preserve the trailing spacing paragraph emitted after each table.
    if let Some(spacer_xml) = b_tbl_pos.and_then(|idx| match b_slice.get(idx + 1) {
        Some(BodyEl::Para { xml, .. }) => Some(xml.as_str()),
        _ => None,
    }) {
        out.push_str(spacer_xml);
    } else {
        out.push_str(
            "<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"120\" w:line=\"240\"/></w:pPr></w:p>",
        );
    }
}

pub fn export_docx_redline(
    base_doc: &DocDocument,
    proposed_doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    author: Option<String>,
    od_path: Option<String>,
) -> Result<String, String> {
    let embedded_dotx = od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(Path::new)
        .filter(|p| p.is_file())
        .map(crate::od_format::load_od_template_dotx)
        .transpose()?
        .flatten();
    let embedded_dotx = match embedded_dotx {
        Some(bytes) if crate::template_pkg::read_dotx_entry_from_bytes(&bytes)?.id == style.id => {
            Some(bytes)
        }
        _ => None,
    };
    export_docx_redline_with_shell(
        base_doc,
        proposed_doc,
        style,
        output_path,
        author,
        od_path,
        embedded_dotx.as_deref(),
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn export_docx_redline_with_shell(
    base_doc: &DocDocument,
    proposed_doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    author: Option<String>,
    od_path: Option<String>,
    native_dotx: Option<&[u8]>,
    heading_numbering_mode: Option<&str>,
) -> Result<String, String> {
    export_docx_redline_with_shell_and_options(
        base_doc,
        proposed_doc,
        style,
        output_path,
        author,
        od_path,
        native_dotx,
        RedlineExportOptions {
            heading_numbering_mode,
            ..Default::default()
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub fn export_docx_redline_with_shell_and_options(
    base_doc: &DocDocument,
    proposed_doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    author: Option<String>,
    od_path: Option<String>,
    native_dotx: Option<&[u8]>,
    options: RedlineExportOptions<'_>,
) -> Result<String, String> {
    let assets_map = match od_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if Path::new(p).is_file() => {
            Some(crate::od_format::load_od_assets_map(Path::new(p))?)
        }
        _ => None,
    };
    let prop_fields_ref: Option<&BTreeMap<String, String>> = if !options.field_values.is_empty() {
        Some(&options.field_values)
    } else {
        proposed_doc.fields.as_ref().filter(|m| !m.is_empty())
    };
    let base_fields_ref: Option<&BTreeMap<String, String>> =
        if let Some(ref base_explicit) = options.base_field_values {
            (!base_explicit.is_empty()).then_some(base_explicit)
        } else if !options.field_values.is_empty() {
            Some(&options.field_values)
        } else {
            base_doc
                .fields
                .as_ref()
                .filter(|m| !m.is_empty())
                .or(prop_fields_ref)
        };
    let base_compile_opts = NativeShellCompileOptions {
        heading_numbering_override: options.heading_numbering_mode,
        field_values: base_fields_ref,
        field_output_mode: options.field_output_mode,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let prop_compile_opts = NativeShellCompileOptions {
        heading_numbering_override: options.heading_numbering_mode,
        field_values: prop_fields_ref,
        field_output_mode: options.field_output_mode,
        compression: CompressionMethod::Deflated,
        ..Default::default()
    };
    let (base_bytes, base_ledger) = if let Some(dotx) = native_dotx {
        compile_docx_with_native_shell_and_ledger_with_options(
            base_doc,
            style,
            dotx,
            None,
            assets_map.as_ref(),
            &base_compile_opts,
        )?
    } else {
        compile_docx_with_ledger(base_doc, style, None, assets_map.as_ref())?
    };
    let (prop_bytes, prop_ledger) = if let Some(dotx) = native_dotx {
        compile_docx_with_native_shell_and_ledger_with_options(
            proposed_doc,
            style,
            dotx,
            None,
            assets_map.as_ref(),
            &prop_compile_opts,
        )?
    } else {
        compile_docx_with_ledger(proposed_doc, style, None, assets_map.as_ref())?
    };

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

    let (body_prefix, base_elements, base_trailing_sect_pr, _) = extract_body_parts(&base_xml)?;
    let (_, prop_elements, prop_trailing_sect_pr, prop_doc_tail) = extract_body_parts(&prop_xml)?;
    validate_redline_zones(&base_ledger, base_elements.len(), "基准")?;
    validate_redline_zones(&prop_ledger, prop_elements.len(), "修订版")?;

    let mut next_id = scan_packages_next_track_change_id(&base_entries, &prop_entries);
    let sanitized_custom =
        sanitize_redline_custom_props(&base_entries, &prop_entries, options.fixed_zone_policy)?;
    let union_pkg = prepare_redline_package_union(base_entries, &prop_entries, sanitized_custom)?;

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

    if base_ledger.spans.len() != base_summaries.len()
        || prop_ledger.spans.len() != prop_summaries.len()
    {
        return Err("EmissionLedger 与文档块数量不一致".to_string());
    }

    let aligned = align_blocks(&base_summaries, &prop_summaries);
    validate_tracked_run_edits(&aligned, &base_doc.blocks, &proposed_doc.blocks)?;

    let author_str = author
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("OneDoc AI");
    let date = current_iso_utc();

    let mut body_out = String::new();
    body_out.push_str(&body_prefix);

    // Zone 1: Fixed prefix (emitted once, immutable, zero Track Changes).
    match options.fixed_zone_policy {
        FixedZoneRedlinePolicy::UseProposed => {
            for el in &prop_elements[prop_ledger.zones.prefix_range.clone()] {
                body_out.push_str(&remap_rids_in_xml(body_el_xml(el), &union_pkg.prop_rid_map));
            }
        }
        FixedZoneRedlinePolicy::UseBase => {
            for el in &base_elements[base_ledger.zones.prefix_range.clone()] {
                body_out.push_str(body_el_xml(el));
            }
        }
    }

    // Zone 2: Editable body diff strictly within ledger editable_range.
    for entry in aligned {
        match entry {
            AlignedBlock::Unchanged(bi, _) => {
                let span = &base_ledger.spans[bi];
                let end = span.elem_range.end.min(base_elements.len());
                let start = span.elem_range.start.min(end);
                for el in &base_elements[start..end] {
                    match el {
                        BodyEl::Para { xml, .. }
                        | BodyEl::Table { xml }
                        | BodyEl::Other { xml } => body_out.push_str(xml),
                    }
                }
            }
            AlignedBlock::Deleted(bi) => {
                emit_deleted_span(
                    &base_ledger.spans[bi],
                    &base_elements,
                    author_str,
                    &date,
                    &mut body_out,
                    &mut next_id,
                );
            }
            AlignedBlock::Added(pi) => {
                emit_added_span(
                    &prop_ledger.spans[pi],
                    &prop_summaries[pi],
                    &prop_elements,
                    &union_pkg.prop_rid_map,
                    author_str,
                    &date,
                    &mut body_out,
                    &mut next_id,
                );
            }
            AlignedBlock::Modified(bi, pi) => {
                let b_span = &base_ledger.spans[bi];
                let p_span = &prop_ledger.spans[pi];
                debug_assert_eq!(b_span.block_id, base_summaries[bi].id);
                debug_assert_eq!(p_span.block_id, prop_summaries[pi].id);

                match b_span.kind.as_str() {
                    "list" => {
                        let b_end = b_span.elem_range.end.min(base_elements.len());
                        let b_start = b_span.elem_range.start.min(b_end);
                        let p_end = p_span.elem_range.end.min(prop_elements.len());
                        let p_start = p_span.elem_range.start.min(p_end);
                        let b_slice = &base_elements[b_start..b_end];
                        let p_slice = &prop_elements[p_start..p_end];
                        let shared = b_slice.len().min(p_slice.len());

                        for k in 0..shared {
                            if let (
                                BodyEl::Para { xml: bxml, .. },
                                BodyEl::Para { xml: pxml, .. },
                            ) = (&b_slice[k], &p_slice[k])
                            {
                                let remapped = remap_rids_in_xml(pxml, &union_pkg.prop_rid_map);
                                body_out.push_str(&diff_para_xml(
                                    bxml,
                                    &remapped,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                        for el in &b_slice[shared..] {
                            if let BodyEl::Para { xml, .. } = el {
                                body_out.push_str(&mark_para_xml_as_track(
                                    xml,
                                    true,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                        for el in &p_slice[shared..] {
                            if let BodyEl::Para { xml, .. } = el {
                                let remapped = remap_rids_in_xml(xml, &union_pkg.prop_rid_map);
                                body_out.push_str(&mark_para_xml_as_track(
                                    &remapped,
                                    false,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            }
                        }
                    }
                    "table" => emit_modified_table(
                        b_span,
                        p_span,
                        &base_summaries[bi],
                        &prop_summaries[pi],
                        &base_elements,
                        &prop_elements,
                        &union_pkg.prop_rid_map,
                        author_str,
                        &date,
                        &mut body_out,
                        &mut next_id,
                    ),
                    _ if b_span.elem_range.len() == 1 && p_span.elem_range.len() == 1 => {
                        if let (Some(b_idx), Some(p_idx)) = (b_span.anchor_elem, p_span.anchor_elem)
                        {
                            if let (
                                Some(BodyEl::Para { xml: bxml, .. }),
                                Some(BodyEl::Para { xml: pxml, .. }),
                            ) = (base_elements.get(b_idx), prop_elements.get(p_idx))
                            {
                                let remapped = remap_rids_in_xml(pxml, &union_pkg.prop_rid_map);
                                body_out.push_str(&diff_para_xml(
                                    bxml,
                                    &remapped,
                                    author_str,
                                    &date,
                                    &mut next_id,
                                ));
                            } else {
                                emit_deleted_span(
                                    b_span,
                                    &base_elements,
                                    author_str,
                                    &date,
                                    &mut body_out,
                                    &mut next_id,
                                );
                                emit_added_span(
                                    p_span,
                                    &prop_summaries[pi],
                                    &prop_elements,
                                    &union_pkg.prop_rid_map,
                                    author_str,
                                    &date,
                                    &mut body_out,
                                    &mut next_id,
                                );
                            }
                        }
                    }
                    _ => {
                        emit_deleted_span(
                            b_span,
                            &base_elements,
                            author_str,
                            &date,
                            &mut body_out,
                            &mut next_id,
                        );
                        emit_added_span(
                            p_span,
                            &prop_summaries[pi],
                            &prop_elements,
                            &union_pkg.prop_rid_map,
                            author_str,
                            &date,
                            &mut body_out,
                            &mut next_id,
                        );
                    }
                }
            }
        }
    }

    // Zone 3: Fixed suffix (emitted once, immutable, zero Track Changes).
    // Zone 4: Trailing w:sectPr and closing tags.
    match options.fixed_zone_policy {
        FixedZoneRedlinePolicy::UseProposed => {
            for el in &prop_elements[prop_ledger.zones.suffix_range.clone()] {
                body_out.push_str(&remap_rids_in_xml(body_el_xml(el), &union_pkg.prop_rid_map));
            }
            if !prop_trailing_sect_pr.is_empty() {
                body_out.push_str(&remap_rids_in_xml(
                    &prop_trailing_sect_pr,
                    &union_pkg.prop_rid_map,
                ));
            }
        }
        FixedZoneRedlinePolicy::UseBase => {
            for el in &base_elements[base_ledger.zones.suffix_range.clone()] {
                body_out.push_str(body_el_xml(el));
            }
            if !base_trailing_sect_pr.is_empty() {
                body_out.push_str(&base_trailing_sect_pr);
            }
        }
    }
    body_out.push_str(&prop_doc_tail);

    let final_bytes = union_pkg.write_zip(body_out.as_bytes())?;
    let out_p = Path::new(output_path);
    if let Some(parent) = out_p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    fs::write(out_p, final_bytes).map_err(|e| format!("写入红线修订文档失败: {e}"))?;
    Ok(output_path.to_string())
}
