use super::xml_doc_parts::{extract_document_shell_parts, sanitize_font_table_xml};
use super::xml_meta::{read_doc_props_custom, scan_custom_xml_for_onedoc, DocPropsCustomState};
use super::xml_sanitize::sanitize_ooxml_xml;
use super::{MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES};
use crate::common::image::sniff_image_format;
use crate::common::xml::attr_val;
use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, resolve_ooxml_target, SafeZipEntry, ZipLimits,
};
use crate::models::DotxMetadata;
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
    pub body_attrs: Vec<(String, String)>,
    pub sect_pr_xml: String,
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
    pub warnings: Vec<String>,
}

fn dotx_zip_limits() -> ZipLimits {
    ZipLimits {
        max_entries: MAX_DOTX_ENTRIES,
        max_entry_bytes: MAX_DOTX_ARCHIVE_BYTES,
        max_total_bytes: MAX_DOTX_ARCHIVE_BYTES,
    }
}

fn is_unsafe_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    lower.ends_with("/vbaproject")
        || lower.ends_with("/control")
        || lower.ends_with("/oleobject")
        || lower.ends_with("/package")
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

fn is_dangerous_entry_name(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("vbaproject") || lower.contains("vbadata") {
        Some("VBA 宏工程")
    } else if lower.contains("activex") {
        Some("ActiveX 控件")
    } else if lower.starts_with("word/embeddings/") {
        Some("OLE 内嵌对象")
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
    referenced_media: HashSet<String>,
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

                if rel_type.to_ascii_lowercase().ends_with("/image") {
                    if valid_media.contains(&resolved) {
                        out.referenced_media.insert(resolved);
                        out.safe_rels.push(SanitizedRel {
                            id,
                            rel_type,
                            target,
                        });
                    } else {
                        warnings.push(format!(
                            "安全清理：已跳过未通过栅格校验的媒体文件 ({resolved})"
                        ));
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
    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
        if ext.eq_ignore_ascii_case("docm") || ext.eq_ignore_ascii_case("dotm") {
            return Err(format!(
                "安全拦截：禁止导入含宏模板或文档 (.{ext})，请另存为无宏 .dotx / .docx 后导入"
            ));
        }
        if !ext.eq_ignore_ascii_case("dotx") && !ext.eq_ignore_ascii_case("docx") {
            return Err(format!(
                "不支持的模板格式 (.{ext})，仅支持标准 .dotx 或 .docx"
            ));
        }
    }
    let meta = fs::metadata(path).map_err(|e| format!("无法读取模板文件信息: {e}"))?;
    if !meta.is_file() {
        return Err("模板路径不是有效文件".to_string());
    }
    if meta.len() > MAX_DOTX_ARCHIVE_BYTES * 2 {
        return Err("安全拦截：模板压缩包体积过大（最大支持 8 MiB 解压 shell）".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取模板文件失败: {e}"))?;
    sanitize_dotx_bytes(&bytes)
}

pub fn sanitize_dotx_bytes(bytes: &[u8]) -> Result<SanitizedDotxShell, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("无效的 .dotx / .docx 压缩包: {e}"))?;
    let entries = read_archive_ordered_entries_safely(&mut zip, ".dotx", dotx_zip_limits())?;

    let existing_meta = scan_custom_xml_for_onedoc(&entries);

    let mut warnings = Vec::new();
    let mut seen_danger_labels = HashSet::new();
    let mut entry_map: HashMap<String, Vec<u8>> = HashMap::new();
    let mut available_entries: HashSet<String> = HashSet::new();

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
            if seen_danger_labels.insert(label) {
                warnings.push(format!("安全清理：已剥离 {label}"));
            }
            continue;
        }
        available_entries.insert(name.clone());
        entry_map.insert(name, bytes);
    }

    // Reject spoofed macro packages via [Content_Types].xml if no styles/doc, or strip macro markers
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
    let doc_shell = extract_document_shell_parts(doc_xml)?;
    let mut doc_root_attrs = doc_shell.doc_root_attrs;
    let body_attrs = doc_shell.body_attrs;
    let raw_sect_pr = doc_shell.sect_pr_xml;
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

    // Validate all word/media/* entries against common::image raster magic-bytes policy
    let mut candidate_media: BTreeMap<String, (Vec<u8>, &'static str, &'static str)> =
        BTreeMap::new();
    let mut valid_media_paths: HashSet<String> = HashSet::new();
    for (path, data) in &entry_map {
        if path.starts_with("word/media/") {
            if let Some((ext, mime)) = sniff_image_format(data) {
                valid_media_paths.insert(path.clone());
                candidate_media.insert(path.clone(), (data.clone(), ext, mime));
            } else {
                warnings.push(format!("安全清理：已剔除非安全栅格媒体 ({path})"));
            }
        }
    }

    // Sanitize word/_rels/document.xml.rels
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

    let sect_pr_xml = sanitize_ooxml_xml(
        &raw_sect_pr,
        &doc_rels_parsed.unsafe_rids,
        false,
        &mut warnings,
    )?;

    let mut used_media_paths: HashSet<String> = doc_rels_parsed.referenced_media.clone();

    let styles_xml = match entry_map.get("word/styles.xml") {
        Some(raw) => {
            let xml = std::str::from_utf8(raw)
                .map_err(|_| "word/styles.xml 不是合法 UTF-8".to_string())?;
            Some(sanitize_ooxml_xml(
                xml,
                &HashSet::new(),
                false,
                &mut warnings,
            )?)
        }
        None => None,
    };

    let numbering_xml = match entry_map.get("word/numbering.xml") {
        Some(raw) => {
            let xml = std::str::from_utf8(raw)
                .map_err(|_| "word/numbering.xml 不是合法 UTF-8".to_string())?;
            Some(sanitize_ooxml_xml(
                xml,
                &HashSet::new(),
                false,
                &mut warnings,
            )?)
        }
        None => None,
    };

    let settings_xml = match entry_map.get("word/settings.xml") {
        Some(raw) => {
            let xml = std::str::from_utf8(raw)
                .map_err(|_| "word/settings.xml 不是合法 UTF-8".to_string())?;
            Some(sanitize_ooxml_xml(
                xml,
                &HashSet::new(),
                true,
                &mut warnings,
            )?)
        }
        None => None,
    };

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

    // Theme files (`word/theme/theme*.xml` + safe `.rels`)
    let mut theme_entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (path, data) in &entry_map {
        if path.starts_with("word/theme/") && path.ends_with(".xml") {
            let xml = std::str::from_utf8(data).map_err(|_| format!("{path} 不是合法 UTF-8"))?;
            let clean = sanitize_ooxml_xml(xml, &HashSet::new(), false, &mut warnings)?;
            theme_entries.insert(path.clone(), clean.into_bytes());
        }
    }

    // Headers & Footers referenced cleanly or matching standard word/header*.xml / word/footer*.xml
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    let mut footers: BTreeMap<String, String> = BTreeMap::new();
    let mut part_rels: BTreeMap<String, Vec<SanitizedRel>> = BTreeMap::new();

    for (path, data) in &entry_map {
        let is_hdr = path.starts_with("word/header") && path.ends_with(".xml");
        let is_ftr = path.starts_with("word/footer") && path.ends_with(".xml");
        if !is_hdr && !is_ftr {
            continue;
        }
        let xml = std::str::from_utf8(data).map_err(|_| format!("{path} 不是合法 UTF-8"))?;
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
        used_media_paths.extend(parsed_part_rels.referenced_media.iter().cloned());
        if !parsed_part_rels.safe_rels.is_empty() {
            part_rels.insert(rels_zip_path, parsed_part_rels.safe_rels);
        }

        let clean_hf =
            sanitize_ooxml_xml(xml, &parsed_part_rels.unsafe_rids, false, &mut warnings)?;
        if is_hdr {
            headers.insert(path.clone(), clean_hf);
        } else {
            footers.insert(path.clone(), clean_hf);
        }
    }

    // Retain only sanitized raster media actually referenced by surviving shell rels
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

    // Filter `doc_rels` to remove `image` targets that weren't kept (already checked via valid_media_paths,
    // and remove customXml rels since package builder emits canonical item1.xml rel cleanly).
    let doc_rels: Vec<SanitizedRel> = doc_rels_parsed
        .safe_rels
        .into_iter()
        .filter(|r| !r.rel_type.to_ascii_lowercase().ends_with("/customxml"))
        .collect();

    Ok(SanitizedDotxShell {
        doc_root_attrs,
        body_attrs,
        sect_pr_xml,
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
        warnings,
    })
}
