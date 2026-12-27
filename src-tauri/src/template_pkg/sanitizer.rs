use super::body_regions::{extract_with_styles, SlotExtractionRequest};
use super::body_sanitize::{
    collect_bookmark_names, collect_referenced_rids_ns, sanitize_story_xml, StorySanitizeContext,
};
use super::bookmark_prune::compute_prunable_bookmark_ids_for_xml;
use super::field_markers::scan_template_fields;
use super::native_vector;
use super::rels_prune::{
    collect_doc_hf_ref_rids, filter_doc_rels_and_collect_pruned_hf, filter_part_rels,
    DocRelPrunePlan,
};
use super::xml_doc_parts::{
    collect_hf_rel_targets, is_word_footer_part_path, is_word_header_part_path,
    is_word_hf_part_path, sanitize_font_table_xml,
};
use super::xml_meta::{read_doc_props_custom, scan_custom_xml_strict, DocPropsCustomState};
use super::xml_sanitize::sanitize_ooxml_xml;
use super::{
    MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES, MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES,
    MAX_TEMPLATE_SOURCE_ENTRIES, MAX_TEMPLATE_SOURCE_ENTRY_BYTES, MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, resolve_ooxml_target, SafeZipEntry, ZipLimits,
};
use crate::models::{DotxMetadata, TemplateFieldDef, TemplateFieldDiagnostic, TemplateSlotMeta};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use zip::ZipArchive;

#[derive(Debug, Clone)]
pub struct SanitizedRel {
    pub id: String,
    pub rel_type: String,
    pub target: String,
}

#[derive(Debug, Clone)]
pub struct SanitizedDotxShell {
    pub doc_root_attrs: Vec<(String, String)>,
    pub background: Option<super::SolidBackground>,
    pub body_attrs: Vec<(String, String)>,
    pub prefix_xml: String,
    pub suffix_xml: String,
    pub slot_sect_pr_xml: String,
    pub sect_pr_xml: String,
    pub slot_had_inline_sect_pr: bool,
    pub slot_meta: TemplateSlotMeta,
    pub styles_xml: Option<String>,
    pub numbering_xml: Option<String>,
    pub settings_xml: Option<String>,
    pub font_table_xml: Option<String>,
    pub theme_entries: BTreeMap<String, Vec<u8>>,
    pub headers: BTreeMap<String, String>,
    pub footers: BTreeMap<String, String>,
    pub part_rels: BTreeMap<String, Vec<SanitizedRel>>,
    pub doc_rels: Vec<SanitizedRel>,
    pub media: BTreeMap<String, Vec<u8>>,
    pub media_exts: BTreeMap<String, String>,
    pub fonts: Vec<String>,
    pub doc_props_custom: DocPropsCustomState,
    pub existing_meta: Option<DotxMetadata>,
    pub existing_item_id: Option<String>,
    pub fields: Vec<TemplateFieldDef>,
    pub diagnostics: Vec<TemplateFieldDiagnostic>,
    pub warnings: Vec<String>,
}

pub(crate) fn dotx_zip_limits() -> ZipLimits {
    ZipLimits {
        max_entries: MAX_DOTX_ENTRIES,
        max_entry_bytes: MAX_DOTX_ARCHIVE_BYTES,
        max_total_bytes: MAX_DOTX_ARCHIVE_BYTES,
    }
}

pub(crate) fn source_docx_zip_limits() -> ZipLimits {
    ZipLimits {
        max_entries: MAX_TEMPLATE_SOURCE_ENTRIES,
        max_entry_bytes: MAX_TEMPLATE_SOURCE_ENTRY_BYTES,
        max_total_bytes: MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
    }
}

fn is_diagram_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    lower.contains("/diagrams/")
        || lower.ends_with("/diagramdata")
        || lower.ends_with("/diagramlayout")
        || lower.ends_with("/diagramcolors")
        || lower.ends_with("/diagramquickstyle")
        || lower.ends_with("/diagramdrawing")
}

fn is_unsafe_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    is_diagram_rel_type(rel_type)
        || lower.ends_with("/vbaproject")
        || super::embedded_objects::is_object_relation(rel_type)
        || lower.ends_with("/attachedtemplate")
        || lower.ends_with("/subdocument")
        || lower.ends_with("/afchunk")
        || lower.ends_with("/comments")
        || lower.ends_with("/commentsextended")
        || lower.ends_with("/people")
        || lower.ends_with("/glossarydocument")
        || lower.ends_with("/websettings")
        || lower.ends_with("/font")
        || lower.ends_with("/customxml")
        || lower.contains("externallink")
}

fn is_whitelisted_doc_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    lower.ends_with("/styles")
        || lower.ends_with("/numbering")
        || lower.ends_with("/settings")
        || lower.ends_with("/theme")
        || lower.ends_with("/fonttable")
        || lower.ends_with("/header")
        || lower.ends_with("/footer")
        || lower.ends_with("/image")
        || lower.ends_with("/hyperlink")
}

pub(super) fn is_dangerous_entry_name(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("vbaproject") || lower.contains("vbadata") {
        Some("VBA 宏工程")
    } else if lower.contains("activex") {
        Some("ActiveX 控件")
    } else if super::embedded_objects::is_embedding_path(name) {
        Some("OLE 内嵌对象")
    } else if lower.starts_with("word/diagrams/") {
        Some("SmartArt 图示部件")
    } else if lower.starts_with("word/glossary/") {
        Some("术语库部件")
    } else if lower.starts_with("word/comments") || lower.starts_with("word/people") {
        Some("未清理批注/人员元数据")
    } else if lower.starts_with("word/websettings") {
        Some("WebSettings 扩展")
    } else if lower.starts_with("word/fonts/") || lower.ends_with(".odttf") {
        Some("内嵌 .odttf 字体包")
    } else if lower == "word/_rels/settings.xml.rels" {
        Some("settings 外部模板关系")
    } else {
        None
    }
}

fn is_unsafe_external_target(target: &str) -> bool {
    let t = target.trim();
    let lower = t.to_ascii_lowercase();
    !(lower.starts_with("https://") || lower.starts_with("http://"))
        || lower.starts_with("file:")
        || t.starts_with("\\\\")
        || t.starts_with("//")
}

#[derive(Default)]
struct ParsedRelsOutcome {
    safe_rels: Vec<SanitizedRel>,
    unsafe_rids: HashSet<String>,
    smartart_rids: HashSet<String>,
    rel_media_paths: HashMap<String, String>,
}

fn sanitize_rels_xml(
    rels_xml: &str,
    base_dir: &str,
    allow_doc_types_only: bool,
    valid_media: &HashSet<String>,
    available_entries: &HashSet<String>,
    warnings: &mut Vec<String>,
) -> Result<ParsedRelsOutcome, String> {
    let mut out = ParsedRelsOutcome::default();
    let mut reader = Reader::from_str(rels_xml);
    let mut buf = Vec::new();

    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("关系文件 (.rels) 解析失败: {e}"))?
        {
            Event::Eof => break,
            Event::Start(ref e) | Event::Empty(ref e) => {
                if local_name_bytes(e.name().as_ref()) != b"Relationship" {
                    buf.clear();
                    continue;
                }
                let id = attr_val(e, "Id").unwrap_or_default();
                let rel_type = attr_val(e, "Type").unwrap_or_default();
                let target = attr_val(e, "Target").unwrap_or_default();
                let target_mode = attr_val(e, "TargetMode").unwrap_or_default();
                if id.is_empty() || rel_type.is_empty() || target.is_empty() {
                    buf.clear();
                    continue;
                }

                if is_diagram_rel_type(&rel_type) {
                    warnings.push(format!("安全清理：已移除 SmartArt/图示关系 ({rel_type})"));
                    out.smartart_rids.insert(id.clone());
                    out.unsafe_rids.insert(id);
                    buf.clear();
                    continue;
                }

                if is_unsafe_rel_type(&rel_type)
                    || (allow_doc_types_only && !is_whitelisted_doc_rel_type(&rel_type))
                {
                    if !rel_type.to_ascii_lowercase().ends_with("/customxml") {
                        warnings.push(format!("安全清理：已移除非白名单关系 ({rel_type})"));
                    }
                    out.unsafe_rids.insert(id);
                    buf.clear();
                    continue;
                }

                if target_mode.eq_ignore_ascii_case("external") {
                    if rel_type.to_ascii_lowercase().ends_with("/hyperlink")
                        && !is_unsafe_external_target(&target)
                    {
                        out.safe_rels.push(SanitizedRel {
                            id,
                            rel_type,
                            target,
                        });
                    } else {
                        warnings.push(format!("安全清理：已剥离外部链接 ({target})"));
                        out.unsafe_rids.insert(id);
                    }
                    buf.clear();
                    continue;
                }

                let Some(resolved) = resolve_ooxml_target(base_dir, &target) else {
                    warnings.push(format!("安全清理：已阻断非法关系路径 ({target})"));
                    out.unsafe_rids.insert(id);
                    buf.clear();
                    continue;
                };

                if native_vector::format_of(&resolved).is_some()
                    && !native_vector::is_internal_image(
                        &rel_type,
                        &target_mode,
                        &target,
                        &resolved,
                    )
                {
                    warnings.push(format!("安全清理：已移除不规范的矢量图关系 ({target})"));
                    out.unsafe_rids.insert(id);
                } else if rel_type.to_ascii_lowercase().ends_with("/image") {
                    if valid_media.contains(&resolved) {
                        out.rel_media_paths.insert(id.clone(), resolved);
                        out.safe_rels.push(SanitizedRel {
                            id,
                            rel_type,
                            target,
                        });
                    } else {
                        warnings.push(format!("安全清理：已跳过未通过校验的媒体文件 ({resolved})"));
                        out.unsafe_rids.insert(id);
                    }
                } else if available_entries.contains(&resolved) {
                    out.safe_rels.push(SanitizedRel {
                        id,
                        rel_type,
                        target,
                    });
                } else {
                    out.unsafe_rids.insert(id);
                }
            }
            _ => {}
        }
        buf.clear();
    }

    Ok(out)
}

pub fn sanitize_dotx_file(path: &Path) -> Result<SanitizedDotxShell, String> {
    let ext_lower = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    if let Some(ref ext) = ext_lower {
        if ext == "docm" || ext == "dotm" {
            return Err(format!(
                "安全拦截：禁止导入含宏模板或文档 (.{ext})，请另存为无宏 .dotx / .docx 后导入"
            ));
        }
        if ext != "odtpl" && ext != "dotx" && ext != "docx" {
            return Err(format!(
                "不支持的模板格式 (.{ext})，仅支持 .odtpl、.dotx 或 .docx"
            ));
        }
    }
    let meta = fs::metadata(path).map_err(|e| format!("无法读取模板文件信息: {e}"))?;
    if !meta.is_file() {
        return Err("模板路径不是有效文件".to_string());
    }
    match ext_lower.as_deref() {
        Some("odtpl") => {
            if meta.len() > MAX_DOTX_ARCHIVE_BYTES {
                return Err("安全拦截：.odtpl 模板包体积超过 8 MiB 上限".to_string());
            }
            let bytes = fs::read(path).map_err(|e| format!("读取 .odtpl 模板失败: {e}"))?;
            let shell = sanitize_dotx_bytes(&bytes)?;
            if shell.existing_meta.is_none() {
                return Err(
                    "该 .odtpl 文件缺少 OneDoc 受管元数据；若这是普通 Word 文档或母版，请通过「从 Word 制作模板」导入"
                        .to_string(),
                );
            }
            Ok(shell)
        }
        Some("dotx") | Some("docx") => {
            if meta.len() > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
                return Err("安全拦截：源 Word 模板文件超过 32 MiB 上限".to_string());
            }
            let bytes = fs::read(path).map_err(|e| format!("读取 Word 模板文件失败: {e}"))?;
            sanitize_source_word_bytes(&bytes)
        }
        _ => {
            if meta.len() > MAX_DOTX_ARCHIVE_BYTES {
                return Err("安全拦截：模板压缩包体积过大（最大支持 8 MiB 解压 shell）".to_string());
            }
            let bytes = fs::read(path).map_err(|e| format!("读取模板文件失败: {e}"))?;
            sanitize_dotx_bytes(&bytes)
        }
    }
}

pub fn sanitize_source_word_bytes(bytes: &[u8]) -> Result<SanitizedDotxShell, String> {
    sanitize_source_word_bytes_with_mode(bytes, SlotExtractionRequest::AutoCompat)
}

pub fn sanitize_source_word_bytes_with_mode(
    bytes: &[u8],
    mode: SlotExtractionRequest,
) -> Result<SanitizedDotxShell, String> {
    source_shell(bytes, mode, None)
}

pub(super) fn source_shell(
    bytes: &[u8],
    mode: SlotExtractionRequest,
    direct: Option<&mut super::direct_sections::DirectSections>,
) -> Result<SanitizedDotxShell, String> {
    if (bytes.len() as u64) > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：源 Word 文档体积超过 32 MiB 上限".to_string());
    }
    extract(bytes, mode, source_docx_zip_limits(), direct)
}

pub fn sanitize_dotx_bytes(bytes: &[u8]) -> Result<SanitizedDotxShell, String> {
    extract_and_sanitize_dotx_bytes(bytes, SlotExtractionRequest::AutoCompat)
}

pub fn extract_and_sanitize_dotx_bytes(
    bytes: &[u8],
    mode: SlotExtractionRequest,
) -> Result<SanitizedDotxShell, String> {
    let mut shell = extract(bytes, mode, dotx_zip_limits(), None)?;
    // A managed template can supply display labels. A Word source only
    // contributes its stories, even if it contains OneDoc metadata.
    let metadata = shell.existing_meta.as_ref();
    if let Some(saved) = metadata.and_then(|m| m.fields.as_deref()) {
        super::field_markers::preserve_placeholder_labels(&mut shell.fields, saved);
    }
    Ok(shell)
}

fn extract(
    bytes: &[u8],
    mode: SlotExtractionRequest,
    limits: ZipLimits,
    direct: Option<&mut super::direct_sections::DirectSections>,
) -> Result<SanitizedDotxShell, String> {
    let archive_label = if limits.max_entries > MAX_DOTX_ENTRIES {
        ".docx"
    } else {
        ".dotx"
    };
    let mut zip = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("无效的 .dotx / .docx 压缩包: {e}"))?;
    let entries = read_archive_ordered_entries_safely(&mut zip, archive_label, limits)?;

    let (existing_meta, scanned_item_id) = scan_custom_xml_strict(&entries)?;
    let existing_item_id = scanned_item_id.or_else(|| {
        existing_meta
            .as_ref()
            .and_then(|m| m.custom_xml_item_id.clone())
    });

    let mut warnings = Vec::new();
    let mut diagnostics = Vec::new();
    let mut seen_danger_labels = HashSet::new();
    let mut entry_map: HashMap<String, Vec<u8>> = HashMap::new();
    let mut available_entries: HashSet<String> = HashSet::new();
    let managed = existing_meta.is_some() && limits.max_entries == MAX_DOTX_ENTRIES;
    if managed {
        super::embedded_objects::validate_managed_parts(&entries)?;
    }
    let validate_all_vectors = managed
        && matches!(
            mode,
            SlotExtractionRequest::AutoCompat | SlotExtractionRequest::AutoStrict
        );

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
        if let Some(label) = is_dangerous_entry_name(&name) {
            if managed && native_vector::format_of(&name).is_some() {
                return Err(format!("安全拦截：模板矢量图位置无效 ({name})"));
            }
            if seen_danger_labels.insert(label) {
                warnings.push(format!("安全清理：已剥离 {label}"));
            }
            continue;
        }
        if !available_entries.insert(name.clone()) {
            return Err(format!("模板压缩包包含重复路径 ({name})"));
        }
        entry_map.insert(name, bytes);
    }

    if let Some(ct_bytes) = entry_map.get("[Content_Types].xml") {
        let ct_str = String::from_utf8_lossy(ct_bytes);
        if (ct_str.contains("macroEnabled") || ct_str.contains("vbaProject"))
            && seen_danger_labels.insert("宏内容类型声明")
        {
            warnings.push(
                "安全清理：已清除 [Content_Types].xml 中的宏类型声明并重建纯正 .dotx 清单"
                    .to_string(),
            );
        }
    }

    let doc_bytes = entry_map
        .get("word/document.xml")
        .ok_or_else(|| "无效模板：缺少 word/document.xml".to_string())?;
    let doc_xml = std::str::from_utf8(doc_bytes)
        .map_err(|_| "无效模板：word/document.xml 不是合法 UTF-8".to_string())?;
    let (orig_hdr_rids, orig_ftr_rids) = collect_doc_hf_ref_rids(doc_xml);

    let (rel_hdr_paths, rel_ftr_paths) = match entry_map.get("word/_rels/document.xml.rels") {
        Some(raw) => std::str::from_utf8(raw)
            .map(collect_hf_rel_targets)
            .unwrap_or_default(),
        None => (HashSet::new(), HashSet::new()),
    };

    let hf_stories: Vec<&str> = entry_map
        .iter()
        .filter(|(p, _)| {
            is_word_hf_part_path(p) || rel_hdr_paths.contains(*p) || rel_ftr_paths.contains(*p)
        })
        .filter_map(|(_, d)| std::str::from_utf8(d).ok())
        .collect();
    let styles = entry_map
        .get("word/styles.xml")
        .map(|s| std::str::from_utf8(s))
        .transpose()
        .map_err(|_| "word/styles.xml 不是合法 UTF-8".to_string())?;
    // Native fixed ranges validate the complete bookmark inventory on
    // acquisition and reopen. Removing temporary names here would invalidate
    // otherwise intact Word fragments before their references can be checked.
    let native_edges = (direct.is_some()
        && matches!(mode, SlotExtractionRequest::UserTopLevelRange { .. }))
        || (managed
            && existing_meta.as_ref().is_some_and(|m| {
                matches!(
                    m.source_kind.as_str(),
                    super::authoring::MASTER | super::authoring::WRITING
                ) && m
                    .slot_meta
                    .as_ref()
                    .is_some_and(|s| s.kind == crate::models::TemplateSlotKind::BodyTag)
            }));
    let mut regions = extract_with_styles(doc_xml, mode, &hf_stories, styles)?;
    if native_edges {
        regions.prunable_doc_bookmarks.clear();
    }
    let mut doc_root_attrs = regions.doc_root_attrs;
    let body_attrs = regions.body_attrs;
    if !doc_root_attrs.iter().any(|(k, _)| k == "xmlns:w") {
        doc_root_attrs.insert(
            0,
            (
                "xmlns:w".to_string(),
                "http://schemas.openxmlformats.org/wordprocessingml/2006/main".to_string(),
            ),
        );
    }
    if !doc_root_attrs.iter().any(|(k, _)| k == "xmlns:r") {
        doc_root_attrs.push((
            "xmlns:r".to_string(),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships".to_string(),
        ));
    }
    let mut doc_and_body_xmlns = doc_root_attrs.clone();
    doc_and_body_xmlns.extend(body_attrs.clone());

    let candidate_media = native_vector::collect_media(&entry_map, &mut warnings)?;
    let valid_media_paths = candidate_media.keys().cloned().collect();

    let doc_rels_parsed = match entry_map.get("word/_rels/document.xml.rels") {
        Some(raw) => {
            let xml = std::str::from_utf8(raw)
                .map_err(|_| "word/_rels/document.xml.rels 不是合法 UTF-8".to_string())?;
            sanitize_rels_xml(
                xml,
                "word",
                true,
                &valid_media_paths,
                &available_entries,
                &mut warnings,
            )?
        }
        None => ParsedRelsOutcome::default(),
    };

    let mut surviving_bookmarks = regions.surviving_bookmarks.clone();
    for xml in hf_stories {
        surviving_bookmarks.extend(collect_bookmark_names(xml));
    }
    for removed in &regions.removed_body_bookmarks {
        surviving_bookmarks.remove(removed);
    }

    let make_doc_ctx = |part_name: &'static str, clean_body: bool| StorySanitizeContext {
        part_name,
        is_fragment: true,
        root_xmlns: &doc_and_body_xmlns,
        unsafe_rids: &doc_rels_parsed.unsafe_rids,
        smartart_rids: &doc_rels_parsed.smartart_rids,
        surviving_bookmarks: &surviving_bookmarks,
        removed_body_bookmarks: &regions.removed_body_bookmarks,
        prunable_bookmark_ids: &regions.prunable_doc_bookmarks,
        strip_dangling_footnotes: clean_body,
        strip_stale_fields: clean_body,
        strip_wps_custom_data: false,
        strip_hidden_vanish: clean_body,
    };
    let sect_ctx = make_doc_ctx("word/document.xml", false);
    let sect_pr_xml = sanitize_story_xml(
        &regions.trailing_sect_pr_xml,
        &sect_ctx,
        &mut warnings,
        &mut diagnostics,
    )?;
    let slot_sect_pr_xml = if regions.slot_sect_pr_xml == regions.trailing_sect_pr_xml {
        sect_pr_xml.clone()
    } else {
        sanitize_story_xml(
            &regions.slot_sect_pr_xml,
            &sect_ctx,
            &mut warnings,
            &mut diagnostics,
        )?
    };
    let prefix_xml = if regions.prefix_xml.is_empty() {
        String::new()
    } else {
        sanitize_story_xml(
            &regions.prefix_xml,
            &make_doc_ctx("prefix", true),
            &mut warnings,
            &mut diagnostics,
        )?
    };
    let suffix_xml = if regions.suffix_xml.is_empty() {
        String::new()
    } else {
        sanitize_story_xml(
            &regions.suffix_xml,
            &make_doc_ctx("suffix", true),
            &mut warnings,
            &mut diagnostics,
        )?
    };

    let styles_xml = styles
        .map(|xml| sanitize_ooxml_xml(xml, &HashSet::new(), false, &mut warnings))
        .transpose()?;

    let mut layout = |part: &str, settings| {
        entry_map
            .get(part)
            .map(|raw| {
                let xml = std::str::from_utf8(raw).map_err(|_| format!("{part} 不是合法 UTF-8"))?;
                sanitize_ooxml_xml(xml, &HashSet::new(), settings, &mut warnings)
            })
            .transpose()
    };
    let numbering_xml = layout("word/numbering.xml", false)?;
    let settings_xml = layout("word/settings.xml", true)?;

    let mut extracted_fonts = Vec::new();
    let font_table_xml = match entry_map.get("word/fontTable.xml") {
        Some(raw) => {
            let xml = std::str::from_utf8(raw)
                .map_err(|_| "word/fontTable.xml 不是合法 UTF-8".to_string())?;
            let (clean, fonts) = sanitize_font_table_xml(xml)?;
            extracted_fonts = fonts;
            Some(clean)
        }
        None => None,
    };

    let mut theme_entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (path, data) in &entry_map {
        if path.starts_with("word/theme/") && path.ends_with(".xml") {
            let xml = std::str::from_utf8(data).map_err(|_| format!("{path} 不是合法 UTF-8"))?;
            let clean = sanitize_ooxml_xml(xml, &HashSet::new(), false, &mut warnings)?;
            theme_entries.insert(path.clone(), clean.into_bytes());
        }
    }

    let mut used_media_paths: HashSet<String> = HashSet::new();
    let mut doc_referenced_rids = HashSet::new();
    for xml in [&prefix_xml, &suffix_xml, &sect_pr_xml, &slot_sect_pr_xml] {
        doc_referenced_rids.extend(collect_referenced_rids_ns(xml, &doc_and_body_xmlns));
    }
    if let Some(sections) = direct {
        sections.collect(doc_xml, &sect_ctx, &sect_pr_xml, &mut doc_referenced_rids)?;
    }
    let doc_rel_outcome = filter_doc_rels_and_collect_pruned_hf(
        doc_rels_parsed.safe_rels,
        &DocRelPrunePlan {
            referenced_rids: &doc_referenced_rids,
            orig_hdr_rids: &orig_hdr_rids,
            orig_ftr_rids: &orig_ftr_rids,
        },
        &doc_rels_parsed.rel_media_paths,
        &mut used_media_paths,
    );
    let raw_doc_rels = doc_rel_outcome.surviving_rels;
    let pruned_hdr_paths = doc_rel_outcome.pruned_hdr_paths;
    let pruned_ftr_paths = doc_rel_outcome.pruned_ftr_paths;
    let doc_rels = super::package::canonicalize_shell_doc_rels(
        &raw_doc_rels,
        styles_xml.is_some(),
        numbering_xml.is_some(),
        settings_xml.is_some(),
        font_table_xml.is_some(),
        theme_entries.keys().map(String::as_str),
    );

    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    let mut footers: BTreeMap<String, String> = BTreeMap::new();
    let mut part_rels: BTreeMap<String, Vec<SanitizedRel>> = BTreeMap::new();
    // Compare the same set of stories before and after field sanitation.
    let mut raw_retained = vec![regions.prefix_xml.as_str(), regions.suffix_xml.as_str()];

    for (path, data) in &entry_map {
        let is_hdr = is_word_header_part_path(path) || rel_hdr_paths.contains(path);
        let is_ftr = !is_hdr && (is_word_footer_part_path(path) || rel_ftr_paths.contains(path));
        if (!is_hdr && !is_ftr)
            || (is_hdr && pruned_hdr_paths.contains(path))
            || (is_ftr && pruned_ftr_paths.contains(path))
        {
            continue;
        }
        let xml = std::str::from_utf8(data).map_err(|_| format!("{path} 不是合法 UTF-8"))?;
        raw_retained.push(xml);
        let file_name = path.strip_prefix("word/").unwrap_or(path);
        let rels_zip_path = format!("word/_rels/{file_name}.rels");
        let parsed_part_rels = match entry_map.get(&rels_zip_path) {
            Some(raw_rels) => {
                let rels_xml = std::str::from_utf8(raw_rels)
                    .map_err(|_| format!("{rels_zip_path} 不是合法 UTF-8"))?;
                sanitize_rels_xml(
                    rels_xml,
                    "word",
                    false,
                    &valid_media_paths,
                    &available_entries,
                    &mut warnings,
                )?
            }
            None => ParsedRelsOutcome::default(),
        };

        let hf_prunable = compute_prunable_bookmark_ids_for_xml(xml, &regions.bookmark_ref_scan);
        let hf_ctx = StorySanitizeContext {
            part_name: path,
            is_fragment: false,
            root_xmlns: &[],
            unsafe_rids: &parsed_part_rels.unsafe_rids,
            smartart_rids: &parsed_part_rels.smartart_rids,
            surviving_bookmarks: &surviving_bookmarks,
            removed_body_bookmarks: &regions.removed_body_bookmarks,
            prunable_bookmark_ids: &hf_prunable,
            strip_dangling_footnotes: true,
            strip_stale_fields: true,
            strip_wps_custom_data: false,
            strip_hidden_vanish: true,
        };
        let clean_hf = sanitize_story_xml(xml, &hf_ctx, &mut warnings, &mut diagnostics)?;
        let part_referenced_rids = collect_referenced_rids_ns(&clean_hf, &[]);
        let kept_part_rels = filter_part_rels(
            parsed_part_rels.safe_rels,
            &part_referenced_rids,
            &parsed_part_rels.rel_media_paths,
            &mut used_media_paths,
            true,
        );
        if !kept_part_rels.is_empty() {
            part_rels.insert(rels_zip_path, kept_part_rels);
        }
        if is_hdr {
            headers.insert(path.clone(), clean_hf);
        } else {
            footers.insert(path.clone(), clean_hf);
        }
    }

    let mut media: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut media_exts: BTreeMap<String, String> = BTreeMap::new();
    for path in used_media_paths {
        if let Some((bytes, ext, mime)) = candidate_media.get(&path) {
            media.insert(path, bytes.clone());
            media_exts
                .entry((*ext).to_string())
                .or_insert_with(|| (*mime).to_string());
        }
    }

    let doc_props_custom = match entry_map.get("docProps/custom.xml") {
        Some(raw) => match std::str::from_utf8(raw) {
            Ok(xml) => read_doc_props_custom(xml),
            Err(_) => DocPropsCustomState::default(),
        },
        None => DocPropsCustomState::default(),
    };
    if (doc_props_custom.template_id.is_some() || doc_props_custom.meta_version.is_some())
        && existing_meta.is_none()
    {
        return Err(
            "检测到模板 customXml 扩展元数据已缺失或被外部编辑器剥离，已拒绝覆盖原模板".to_string(),
        );
    }

    let (fields, field_diags) = scan_template_fields(&prefix_xml, &suffix_xml, &headers, &footers);
    diagnostics.extend(field_diags);

    let mut shell = SanitizedDotxShell {
        doc_root_attrs,
        background: super::background::read_background(doc_xml)?,
        body_attrs,
        prefix_xml,
        suffix_xml,
        slot_sect_pr_xml,
        sect_pr_xml,
        slot_had_inline_sect_pr: regions.slot_had_inline_sect_pr,
        slot_meta: regions.slot_meta,
        styles_xml,
        numbering_xml,
        settings_xml,
        font_table_xml,
        theme_entries,
        headers,
        footers,
        part_rels,
        doc_rels,
        media,
        media_exts,
        fonts: extracted_fonts,
        doc_props_custom,
        existing_meta,
        existing_item_id,
        fields,
        diagnostics,
        warnings,
    };
    native_vector::validate_retained(&shell, &entry_map, validate_all_vectors)?;
    super::native_toc::resolve(
        &mut shell,
        doc_xml,
        &raw_retained,
        &regions.removed_body_bookmarks,
    )?;
    Ok(shell)
}
