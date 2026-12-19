use super::package::validate_managed_odtpl_bytes;
use super::xml_meta::{read_doc_props_custom, ForeignCustomProp};
use super::{
    MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES, MAX_TEMPLATE_SOURCE_ENTRIES,
    MAX_TEMPLATE_SOURCE_ENTRY_BYTES, MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
};
use crate::common::xml::{attr_val, local_name_str};
use crate::common::zip_guard::{
    read_archive_entries_safely, read_archive_ordered_entries_safely, validate_archive_entry_count,
    validate_zip_entry_path, ZipLimits,
};
use crate::models::{TemplateFieldDef, TemplateLeakDocPropItem};
use quick_xml::events::Event;
use quick_xml::{Reader, Writer};
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

const MAX_DOC_PROP_PREVIEW_CHARS: usize = 80;
const ONEDOC_SYSTEM_CUSTOM_PROPS: [&str; 3] =
    ["onedocTemplateId", "shellHash", "onedocMetaVersion"];

const CORE_PROP_KEYS: [&str; 10] = [
    "creator",
    "lastModifiedBy",
    "title",
    "subject",
    "keywords",
    "description",
    "category",
    "contentStatus",
    "lastPrinted",
    "identifier",
];

const APP_PROP_KEYS: [&str; 3] = ["Company", "Manager", "HyperlinkBase"];

const CT_CORE_PROPS: &str = "application/vnd.openxmlformats-package.core-properties+xml";
const CT_APP_PROPS: &str = "application/vnd.openxmlformats-officedocument.extended-properties+xml";
const REL_CORE_PROPS: &str =
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const REL_APP_PROPS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties";

fn bounded_preview(raw: &str) -> Option<String> {
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= MAX_DOC_PROP_PREVIEW_CHARS {
        Some(trimmed.to_string())
    } else {
        let prefix: String = trimmed.chars().take(MAX_DOC_PROP_PREVIEW_CHARS).collect();
        Some(format!("{prefix}..."))
    }
}

pub(crate) fn bounded_xml_fragment_preview(inner_xml: &str) -> Option<String> {
    let wrapped = format!("<root>{inner_xml}</root>");
    let mut reader = Reader::from_str(&wrapped);
    let mut buf = Vec::new();
    let mut collected = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Text(ref t)) => {
                if let Ok(decoded) = t.unescape() {
                    collected.push_str(&decoded);
                }
            }
            Ok(Event::CData(ref c)) => {
                collected.push_str(&String::from_utf8_lossy(c.as_ref()));
            }
            _ => {}
        }
        buf.clear();
    }
    bounded_preview(&collected)
}

pub(super) fn allowed_field_prop_names(fields: &[TemplateFieldDef]) -> HashSet<&str> {
    let mut allowed = HashSet::new();
    for field in fields {
        if matches!(field.source_kind.as_str(), "docproperty" | "placeholder") {
            let key = field.key.trim();
            if !key.is_empty() {
                allowed.insert(key);
            }
            let label = field.label.trim();
            // A placeholder's editable display name is never a property binding.
            if field.source_kind == "docproperty" && !label.is_empty() {
                allowed.insert(label);
            }
        }
    }
    allowed
}

fn scan_top_level_xml_props(
    part: &str,
    bytes: &[u8],
    keys: &[&str],
    seen: &mut HashSet<(String, String, String)>,
    out: &mut Vec<TemplateLeakDocPropItem>,
) {
    let xml = String::from_utf8_lossy(bytes);
    let mut reader = Reader::from_str(&xml);
    let mut buf = Vec::new();
    let mut depth: usize = 0;
    let mut active_key: Option<String> = None;
    let mut active_text = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                depth = depth.saturating_add(1);
                if depth == 2 {
                    let local = local_name_str(e.name().as_ref());
                    if keys.iter().any(|k| *k == local) {
                        active_key = Some(local);
                        active_text.clear();
                    }
                }
            }
            Ok(Event::Empty(_)) => {}
            Ok(Event::End(_)) => {
                if depth == 2 {
                    if let Some(key) = active_key.take() {
                        if let Some(value) = bounded_preview(&active_text) {
                            let dedup = (part.to_string(), key.clone(), value.clone());
                            if seen.insert(dedup) {
                                out.push(TemplateLeakDocPropItem {
                                    part: part.to_string(),
                                    key,
                                    value,
                                });
                            }
                        }
                        active_text.clear();
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Text(ref t)) if active_key.is_some() => {
                if let Ok(decoded) = t.unescape() {
                    active_text.push_str(&decoded);
                }
            }
            Ok(Event::CData(ref c)) if active_key.is_some() => {
                active_text.push_str(&String::from_utf8_lossy(c.as_ref()));
            }
            _ => {}
        }
        buf.clear();
    }
}

pub fn scan_foreign_custom_doc_props(
    fields: &[TemplateFieldDef],
    foreign_props: &[ForeignCustomProp],
    seen: &mut HashSet<(String, String, String)>,
    out: &mut Vec<TemplateLeakDocPropItem>,
) {
    let allowed = allowed_field_prop_names(fields);
    for prop in foreign_props {
        let referenced = allowed.contains(prop.name.trim());
        let preview = bounded_xml_fragment_preview(&prop.inner_xml);
        let value_opt = match preview {
            Some(v) => Some(v),
            None if !referenced => Some("(未引用自定义属性)".to_string()),
            None => None,
        };
        if let Some(value) = value_opt {
            let dedup = (
                "docProps/custom.xml".to_string(),
                prop.name.clone(),
                value.clone(),
            );
            if seen.insert(dedup) {
                out.push(TemplateLeakDocPropItem {
                    part: "docProps/custom.xml".to_string(),
                    key: prop.name.clone(),
                    value,
                });
            }
        }
    }
}

pub fn scan_doc_props_map(
    entries: &BTreeMap<String, Vec<u8>>,
    fields: &[TemplateFieldDef],
    shell_foreign_props: Option<&[ForeignCustomProp]>,
) -> Vec<TemplateLeakDocPropItem> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for (path, bytes) in entries {
        match path.to_ascii_lowercase().as_str() {
            "docprops/core.xml" => {
                scan_top_level_xml_props(
                    "docProps/core.xml",
                    bytes,
                    &CORE_PROP_KEYS,
                    &mut seen,
                    &mut out,
                );
            }
            "docprops/app.xml" => {
                scan_top_level_xml_props(
                    "docProps/app.xml",
                    bytes,
                    &APP_PROP_KEYS,
                    &mut seen,
                    &mut out,
                );
            }
            "docprops/custom.xml" if shell_foreign_props.is_none() => {
                let state = read_doc_props_custom(&String::from_utf8_lossy(bytes));
                scan_foreign_custom_doc_props(fields, &state.foreign_props, &mut seen, &mut out);
            }
            _ => {}
        }
    }

    if let Some(foreign_props) = shell_foreign_props {
        scan_foreign_custom_doc_props(fields, foreign_props, &mut seen, &mut out);
    }

    out
}

fn source_doc_props_zip_limits() -> ZipLimits {
    ZipLimits {
        max_entries: MAX_TEMPLATE_SOURCE_ENTRIES,
        max_entry_bytes: MAX_TEMPLATE_SOURCE_ENTRY_BYTES,
        max_total_bytes: MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
    }
}

pub fn scan_doc_props_from_zip_bytes(
    bytes: &[u8],
    fields: &[TemplateFieldDef],
    shell_foreign_props: Option<&[ForeignCustomProp]>,
) -> Result<Vec<TemplateLeakDocPropItem>, String> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("无法打开模板 ZIP 包: {e}"))?;
    let entries = read_archive_entries_safely(
        &mut archive,
        "模板包 docProps",
        source_doc_props_zip_limits(),
        |name| name.to_ascii_lowercase().starts_with("docprops/"),
    )?;
    Ok(scan_doc_props_map(&entries, fields, shell_foreign_props))
}

fn write_odtpl_zip_entries(
    entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
) -> Result<Vec<u8>, String> {
    validate_archive_entry_count(entries.len(), ".odtpl 模板", MAX_DOTX_ENTRIES)?;
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let fixed_time = DateTime::from_date_and_time(2020, 1, 1, 0, 0, 0).unwrap_or_default();
        for (name, (bytes, method)) in entries {
            validate_zip_entry_path(name)?;
            let opts = SimpleFileOptions::default()
                .compression_method(*method)
                .last_modified_time(fixed_time);
            zip.start_file(name, opts)
                .map_err(|e| format!("写入 .odtpl 条目 {name} 失败: {e}"))?;
            zip.write_all(bytes)
                .map_err(|e| format!("写入 .odtpl 数据 {name} 失败: {e}"))?;
        }
        zip.finish()
            .map_err(|e| format!("封装 .odtpl 压缩包失败: {e}"))?;
    }
    let out = cursor.into_inner();
    if (out.len() as u64) > MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：生成 .odtpl 压缩包超出 8 MiB 限制".to_string());
    }
    Ok(out)
}

fn is_onedoc_system_prop_name(name: &str) -> bool {
    ONEDOC_SYSTEM_CUSTOM_PROPS.contains(&name)
}

fn filter_xml_elements(
    xml: &[u8],
    mut should_skip_at_depth: impl FnMut(usize, &quick_xml::events::BytesStart<'_>) -> bool,
) -> Result<Vec<u8>, String> {
    let mut reader = Reader::from_reader(xml);
    let mut writer = Writer::new(Vec::new());
    let mut buf = Vec::new();
    let mut depth: usize = 0;
    let mut skip_from_depth: Option<usize> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 docProps XML 失败: {e}")),
            Ok(Event::Start(ref e)) => {
                depth = depth.saturating_add(1);
                if skip_from_depth.is_none() && should_skip_at_depth(depth, e) {
                    skip_from_depth = Some(depth);
                } else if skip_from_depth.is_none() {
                    writer
                        .write_event(Event::Start(e.borrow()))
                        .map_err(|err| format!("序列化 docProps XML 失败: {err}"))?;
                }
            }
            Ok(Event::Empty(ref e)) => {
                let elem_depth = depth.saturating_add(1);
                if skip_from_depth.is_none() && !should_skip_at_depth(elem_depth, e) {
                    writer
                        .write_event(Event::Empty(e.borrow()))
                        .map_err(|err| format!("序列化 docProps XML 失败: {err}"))?;
                }
            }
            Ok(Event::End(ref e)) => {
                if let Some(target_depth) = skip_from_depth {
                    if depth == target_depth {
                        skip_from_depth = None;
                    }
                } else {
                    writer
                        .write_event(Event::End(e.borrow()))
                        .map_err(|err| format!("序列化 docProps XML 失败: {err}"))?;
                }
                depth = depth.saturating_sub(1);
            }
            Ok(ev) => {
                if skip_from_depth.is_none() {
                    writer
                        .write_event(ev)
                        .map_err(|err| format!("序列化 docProps XML 失败: {err}"))?;
                }
            }
        }
        buf.clear();
    }

    Ok(writer.into_inner())
}

fn strip_foreign_props_from_custom_xml(xml: &[u8]) -> Result<Vec<u8>, String> {
    filter_xml_elements(xml, |depth, e| {
        if depth == 2 && local_name_str(e.name().as_ref()) == "property" {
            let name = attr_val(e, "name").unwrap_or_default();
            return !is_onedoc_system_prop_name(&name);
        }
        false
    })
}

fn strip_doc_props_from_content_types(xml: &[u8]) -> Result<Vec<u8>, String> {
    filter_xml_elements(xml, |depth, e| {
        if depth == 2 && local_name_str(e.name().as_ref()) == "Override" {
            let part = attr_val(e, "PartName")
                .unwrap_or_default()
                .to_ascii_lowercase();
            return part == "/docprops/core.xml" || part == "/docprops/app.xml";
        }
        false
    })
}

fn strip_doc_props_from_rels(xml: &[u8]) -> Result<Vec<u8>, String> {
    filter_xml_elements(xml, |depth, e| {
        if depth == 2 && local_name_str(e.name().as_ref()) == "Relationship" {
            let target = attr_val(e, "Target")
                .unwrap_or_default()
                .trim_start_matches('/')
                .to_ascii_lowercase();
            let rel_type = attr_val(e, "Type").unwrap_or_default().to_ascii_lowercase();
            return target == "docprops/core.xml"
                || target == "docprops/app.xml"
                || rel_type.ends_with("/core-properties")
                || rel_type.ends_with("/extended-properties");
        }
        false
    })
}

pub fn strip_odtpl_doc_props_metadata(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("无法打开 .odtpl 压缩包: {e}"))?;
    let raw_entries = read_archive_ordered_entries_safely(
        &mut archive,
        ".odtpl 模板",
        source_doc_props_zip_limits(),
    )?;

    let mut entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    for entry in raw_entries {
        if entry.is_dir {
            continue;
        }
        let lower = entry.name.to_ascii_lowercase();
        if lower == "docprops/core.xml" || lower == "docprops/app.xml" {
            continue;
        }
        let next_bytes = if lower == "docprops/custom.xml" {
            strip_foreign_props_from_custom_xml(&entry.bytes)?
        } else if lower == "[content_types].xml" {
            strip_doc_props_from_content_types(&entry.bytes)?
        } else if lower == "_rels/.rels" {
            strip_doc_props_from_rels(&entry.bytes)?
        } else {
            entry.bytes
        };
        entries.insert(entry.name, (next_bytes, entry.compression));
    }

    let out = write_odtpl_zip_entries(&entries)?;
    validate_managed_odtpl_bytes(&out)?;
    Ok(out)
}

fn append_foreign_custom_props_to_xml(
    base_custom_xml: &[u8],
    raw_custom_xml: &[u8],
) -> Result<Vec<u8>, String> {
    let raw_state = read_doc_props_custom(&String::from_utf8_lossy(raw_custom_xml));
    let raw_foreign: Vec<&ForeignCustomProp> = raw_state
        .foreign_props
        .iter()
        .filter(|p| !is_onedoc_system_prop_name(&p.name))
        .collect();
    if raw_foreign.is_empty() {
        return Ok(base_custom_xml.to_vec());
    }
    let stripped_base = strip_foreign_props_from_custom_xml(base_custom_xml)?;
    let xml_str = String::from_utf8(stripped_base)
        .map_err(|e| format!("docProps/custom.xml UTF-8 编码错误: {e}"))?;
    let base_state = read_doc_props_custom(&xml_str);
    let mut next_pid: i64 = base_state.max_pid.max(1) + 1;
    let mut extra_xml = String::new();
    for prop in raw_foreign {
        let escaped_name = crate::common::xml::escape_xml_attr(&prop.name);
        extra_xml.push_str(&format!(
            r#"<property fmtid="{{D5CDD505-2E9C-101B-9397-08002B2CF9AE}}" pid="{next_pid}" name="{escaped_name}">{}</property>"#,
            prop.inner_xml
        ));
        next_pid += 1;
    }
    if let Some(pos) = xml_str.rfind("</Properties>") {
        let mut merged = String::with_capacity(xml_str.len() + extra_xml.len());
        merged.push_str(&xml_str[..pos]);
        merged.push_str(&extra_xml);
        merged.push_str(&xml_str[pos..]);
        Ok(merged.into_bytes())
    } else if xml_str.contains("<Properties") && xml_str.trim_end().ends_with("/>") {
        let trimmed = xml_str.trim_end();
        let prefix = &trimmed[..trimmed.len() - 2];
        Ok(format!("{prefix}>{extra_xml}</Properties>").into_bytes())
    } else {
        Ok(base_custom_xml.to_vec())
    }
}

fn ensure_content_type_override(xml: &[u8], part_name: &str, content_type: &str) -> Vec<u8> {
    let s = String::from_utf8_lossy(xml);
    if s.to_ascii_lowercase()
        .contains(&part_name.to_ascii_lowercase())
    {
        return xml.to_vec();
    }
    if let Some(pos) = s.rfind("</Types>") {
        let mut out = String::with_capacity(s.len() + 128);
        out.push_str(&s[..pos]);
        out.push_str(&format!(
            r#"<Override PartName="{part_name}" ContentType="{content_type}"/>"#
        ));
        out.push_str(&s[pos..]);
        return out.into_bytes();
    }
    xml.to_vec()
}

fn ensure_root_rel(xml: &[u8], rel_id: &str, rel_type: &str, target: &str) -> Vec<u8> {
    let s = String::from_utf8_lossy(xml);
    if s.to_ascii_lowercase()
        .contains(&target.to_ascii_lowercase())
    {
        return xml.to_vec();
    }
    if let Some(pos) = s.rfind("</Relationships>") {
        let mut out = String::with_capacity(s.len() + 160);
        out.push_str(&s[..pos]);
        out.push_str(&format!(
            r#"<Relationship Id="{rel_id}" Type="{rel_type}" Target="{target}"/>"#
        ));
        out.push_str(&s[pos..]);
        return out.into_bytes();
    }
    xml.to_vec()
}

pub fn preserve_doc_props_into_odtpl(
    odtpl_bytes: &[u8],
    raw_source_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    let mut src_archive = ZipArchive::new(Cursor::new(raw_source_bytes))
        .map_err(|e| format!("无法打开源文档 ZIP 包: {e}"))?;
    let raw_doc_props = read_archive_entries_safely(
        &mut src_archive,
        "源文档 docProps",
        source_doc_props_zip_limits(),
        |name| name.to_ascii_lowercase().starts_with("docprops/"),
    )?;
    let raw_core = raw_doc_props
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("docProps/core.xml"))
        .map(|(_, v)| v.clone());
    let raw_app = raw_doc_props
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("docProps/app.xml"))
        .map(|(_, v)| v.clone());
    let raw_custom = raw_doc_props
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("docProps/custom.xml"))
        .map(|(_, v)| v.clone());

    if raw_core.is_none() && raw_app.is_none() && raw_custom.is_none() {
        return Ok(odtpl_bytes.to_vec());
    }

    let mut dst_archive =
        ZipArchive::new(Cursor::new(odtpl_bytes)).map_err(|e| format!("无法打开 .odtpl: {e}"))?;
    let dst_entries = read_archive_ordered_entries_safely(
        &mut dst_archive,
        ".odtpl 模板",
        source_doc_props_zip_limits(),
    )?;
    let mut entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    for entry in dst_entries {
        if entry.is_dir {
            continue;
        }
        let lower = entry.name.to_ascii_lowercase();
        let next_bytes = if lower == "docprops/custom.xml" {
            if let Some(ref raw_c) = raw_custom {
                append_foreign_custom_props_to_xml(&entry.bytes, raw_c)?
            } else {
                entry.bytes
            }
        } else {
            entry.bytes
        };
        entries.insert(entry.name, (next_bytes, entry.compression));
    }

    if let Some(core_bytes) = raw_core {
        entries.insert(
            "docProps/core.xml".to_string(),
            (core_bytes, CompressionMethod::Deflated),
        );
        if let Some((ct, _)) = entries.get_mut("[Content_Types].xml") {
            *ct = ensure_content_type_override(ct, "/docProps/core.xml", CT_CORE_PROPS);
        }
        if let Some((rels, _)) = entries.get_mut("_rels/.rels") {
            *rels = ensure_root_rel(rels, "rIdCoreProps", REL_CORE_PROPS, "docProps/core.xml");
        }
    }
    if let Some(app_bytes) = raw_app {
        entries.insert(
            "docProps/app.xml".to_string(),
            (app_bytes, CompressionMethod::Deflated),
        );
        if let Some((ct, _)) = entries.get_mut("[Content_Types].xml") {
            *ct = ensure_content_type_override(ct, "/docProps/app.xml", CT_APP_PROPS);
        }
        if let Some((rels, _)) = entries.get_mut("_rels/.rels") {
            *rels = ensure_root_rel(rels, "rIdAppProps", REL_APP_PROPS, "docProps/app.xml");
        }
    }

    write_odtpl_zip_entries(&entries)
}
