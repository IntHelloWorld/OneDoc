use super::payload_limits::{validate_custom_xml_extension_size, validate_template_payload};
use super::{ONEDOC_META_VERSION, ONEDOC_TEMPLATE_NS, ONEDOC_TEMPLATE_NS_V1};
use crate::common::crypto::sha256_hex;
use crate::common::xml::{attr_val, escape_xml_attr, escape_xml_text, local_name_str};
use crate::common::zip_guard::{resolve_ooxml_target, SafeZipEntry};
use crate::models::{
    DotxMetadata, DotxRoleMap, DoubleNumberingReport, StyleProfile, TemplateFieldDef,
    TemplateFieldDiagnostic, TemplateSkeleton, TemplateSlotMeta, TemplateSnippet,
};
use quick_xml::events::Event;
use quick_xml::{Reader, Writer};
use std::collections::HashMap;
use std::io::Cursor;

const CUSTOM_PROPS_NS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
const VT_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
const CUSTOM_XML_DS_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/customXml";
const ONEDOC_FMTID: &str = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForeignCustomProp {
    pub fmtid: String,
    pub pid: i64,
    pub name: String,
    pub inner_xml: String,
}

#[derive(Debug, Clone, Default)]
pub struct DocPropsCustomState {
    pub template_id: Option<String>,
    pub shell_hash: Option<String>,
    pub meta_version: Option<u32>,
    pub foreign_props: Vec<ForeignCustomProp>,
    pub max_pid: i64,
}

fn is_onedoc_prop_name(name: &str) -> bool {
    matches!(name, "onedocTemplateId" | "shellHash" | "onedocMetaVersion")
}

fn collect_text_inside(raw_xml: &str) -> String {
    let mut r = Reader::from_str(raw_xml);
    let mut buf = Vec::new();
    let mut out = String::new();
    loop {
        match r.read_event_into(&mut buf) {
            Ok(Event::Text(ref t)) => {
                if let Ok(decoded) = t.unescape() {
                    out.push_str(&decoded);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

pub fn read_doc_props_custom(xml: &str) -> DocPropsCustomState {
    let mut state = DocPropsCustomState::default();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();

    let mut cur_name: Option<String> = None;
    let mut cur_fmtid = String::new();
    let mut cur_pid = 0i64;
    let mut prop_depth = 0usize;
    let mut inner_writer = Writer::new(Cursor::new(Vec::new()));

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if cur_name.is_none() && local == "property" {
                    let name = attr_val(e, "name").unwrap_or_default();
                    let fmtid = attr_val(e, "fmtid").unwrap_or_else(|| ONEDOC_FMTID.to_string());
                    let pid = attr_val(e, "pid")
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                    state.max_pid = state.max_pid.max(pid);
                    cur_name = Some(name);
                    cur_fmtid = fmtid;
                    cur_pid = pid;
                    prop_depth = 1;
                    inner_writer = Writer::new(Cursor::new(Vec::new()));
                } else if cur_name.is_some() {
                    prop_depth += 1;
                    let _ = inner_writer.write_event(Event::Start(e.to_owned()));
                }
            }
            Ok(Event::Empty(ref e)) => {
                if cur_name.is_some() {
                    let _ = inner_writer.write_event(Event::Empty(e.to_owned()));
                }
            }
            Ok(Event::End(ref e)) => {
                if let Some(name) = cur_name.as_ref() {
                    prop_depth = prop_depth.saturating_sub(1);
                    if prop_depth == 0 {
                        let inner_raw =
                            String::from_utf8_lossy(inner_writer.get_ref().get_ref()).to_string();
                        let val_text = collect_text_inside(&inner_raw).trim().to_string();
                        match name.as_str() {
                            "onedocTemplateId" if !val_text.is_empty() => {
                                state.template_id = Some(val_text);
                            }
                            "shellHash" if !val_text.is_empty() => {
                                state.shell_hash = Some(val_text);
                            }
                            "onedocMetaVersion" => {
                                if let Ok(v) = val_text.parse::<u32>() {
                                    state.meta_version = Some(v);
                                }
                            }
                            _ if !is_onedoc_prop_name(name) && !name.is_empty() => {
                                state.foreign_props.push(ForeignCustomProp {
                                    fmtid: cur_fmtid.clone(),
                                    pid: cur_pid,
                                    name: name.clone(),
                                    inner_xml: inner_raw,
                                });
                            }
                            _ => {}
                        }
                        cur_name = None;
                    } else {
                        let _ = inner_writer.write_event(Event::End(e.to_owned()));
                    }
                }
            }
            Ok(Event::Text(ref t)) if cur_name.is_some() => {
                let _ = inner_writer.write_event(Event::Text(t.to_owned()));
            }
            _ => {}
        }
        buf.clear();
    }

    state
}

pub fn build_doc_props_custom_xml(
    foreign: &[ForeignCustomProp],
    template_id: &str,
    shell_hash: &str,
    meta_version: u32,
) -> Result<Vec<u8>, String> {
    let mut max_pid = 1i64;
    for p in foreign {
        max_pid = max_pid.max(p.pid);
    }

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    xml.push_str(&format!(
        "<Properties xmlns=\"{CUSTOM_PROPS_NS}\" xmlns:vt=\"{VT_NS}\">"
    ));

    for prop in foreign {
        let pid = if prop.pid >= 2 {
            prop.pid
        } else {
            max_pid += 1;
            max_pid
        };
        xml.push_str(&format!(
            "<property fmtid=\"{}\" pid=\"{pid}\" name=\"{}\">{}</property>",
            escape_xml_attr(&prop.fmtid),
            escape_xml_attr(&prop.name),
            prop.inner_xml
        ));
    }

    let pid_tid = max_pid + 1;
    let pid_hash = max_pid + 2;
    let pid_ver = max_pid + 3;
    xml.push_str(&format!(
        "<property fmtid=\"{ONEDOC_FMTID}\" pid=\"{pid_tid}\" name=\"onedocTemplateId\"><vt:lpwstr>{}</vt:lpwstr></property>",
        escape_xml_text(template_id)
    ));
    xml.push_str(&format!(
        "<property fmtid=\"{ONEDOC_FMTID}\" pid=\"{pid_hash}\" name=\"shellHash\"><vt:lpwstr>{}</vt:lpwstr></property>",
        escape_xml_text(shell_hash)
    ));
    xml.push_str(&format!(
        "<property fmtid=\"{ONEDOC_FMTID}\" pid=\"{pid_ver}\" name=\"onedocMetaVersion\"><vt:i4>{meta_version}</vt:i4></property>"
    ));
    xml.push_str("</Properties>");
    Ok(xml.into_bytes())
}

pub fn derive_custom_xml_item_id(template_id: &str) -> String {
    let hex =
        sha256_hex(format!("onedoc:customxml:v2:{template_id}").as_bytes()).to_ascii_uppercase();
    format!(
        "{{{}-{}-{}-{}-{}}}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

fn normalize_custom_xml_item_id(raw: &str) -> Option<String> {
    let inner = raw
        .trim()
        .trim_start_matches('{')
        .trim_end_matches('}')
        .trim();
    if inner.is_empty()
        || inner
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '&' | '\0'))
    {
        return None;
    }
    Some(format!("{{{inner}}}"))
}

fn parse_item_props_id(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_str(e.name().as_ref()) == "datastoreItem" {
                    if let Some(raw) = attr_val(e, "ds:itemID") {
                        return normalize_custom_xml_item_id(&raw);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn find_item_props_path_from_rels(rels_xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(rels_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_str(e.name().as_ref()) == "Relationship" {
                    let rel_type = attr_val(e, "Type").unwrap_or_default();
                    let target = attr_val(e, "Target").unwrap_or_default();
                    if rel_type.to_ascii_lowercase().ends_with("/customxmlprops")
                        && !target.trim().is_empty()
                    {
                        return resolve_ooxml_target("customXml", &target);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

const ONEDOC_TEMPLATE_NS_PREFIX: &str = "urn:onedoc:template:";

fn parse_onedoc_custom_xml_strict(xml: &str) -> Result<Option<DotxMetadata>, String> {
    let looks_like_onedoc =
        xml.contains("onedocTemplate") || xml.contains(ONEDOC_TEMPLATE_NS_PREFIX);
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut root_matched = false;
    let mut meta_version = ONEDOC_META_VERSION;
    let mut source_kind = "external_dotx".to_string();

    let mut cur_tag: Option<String> = None;
    let mut text_buf = String::new();
    let mut template_id = String::new();
    let mut shell_hash = String::new();
    let mut profile_json = String::new();
    let mut fonts = Vec::new();
    let mut role_map = DotxRoleMap::default();
    let mut double_num_json = String::new();
    let mut slot_meta_json = String::new();
    let mut fields_json = String::new();
    let mut diagnostics_json = String::new();
    let mut skeleton_json = String::new();
    let mut snippets_json = String::new();
    let mut custom_xml_item_id_raw = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if !root_matched {
                    if local != "onedocTemplate" {
                        return Ok(None);
                    }
                    let mut has_supported_ns = false;
                    let mut unsupported_ns: Option<String> = None;
                    for attr in e.attributes().flatten() {
                        let k = String::from_utf8_lossy(attr.key.as_ref());
                        let v = String::from_utf8_lossy(&attr.value);
                        if k == "xmlns" || k.starts_with("xmlns:") {
                            if v == ONEDOC_TEMPLATE_NS || v == ONEDOC_TEMPLATE_NS_V1 {
                                has_supported_ns = true;
                            } else if v.starts_with(ONEDOC_TEMPLATE_NS_PREFIX) {
                                unsupported_ns = Some(v.into_owned());
                            }
                        }
                    }
                    if let Some(bad_ns) = unsupported_ns {
                        return Err(format!(
                            "不支持的模板元数据命名空间版本 ({bad_ns})，请升级 OneDoc 后重试"
                        ));
                    }
                    if !has_supported_ns {
                        return Ok(None);
                    }
                    root_matched = true;
                    if let Some(raw_mv) = attr_val(e, "metaVersion") {
                        let parsed = raw_mv.trim().parse::<u32>().map_err(|_| {
                            format!("模板 customXml metaVersion 无效: {}", raw_mv.trim())
                        })?;
                        if parsed == 0 || parsed > ONEDOC_META_VERSION {
                            return Err(format!(
                                "不支持的模板元数据版本 metaVersion={parsed}，请升级 OneDoc 后重试"
                            ));
                        }
                        meta_version = parsed;
                    }
                    if let Some(sk) = attr_val(e, "sourceKind") {
                        if !sk.trim().is_empty() {
                            source_kind = sk;
                        }
                    }
                } else {
                    cur_tag = Some(local);
                    text_buf.clear();
                }
            }
            Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if !root_matched {
                    if local == "onedocTemplate" && looks_like_onedoc {
                        return Err("模板 customXml 元数据为空，缺少必填字段".to_string());
                    }
                    return Ok(None);
                }
                if local == "font" {
                    if let Some(name) = attr_val(e, "name") {
                        fonts.push(name);
                    }
                } else if local == "role" {
                    if let (Some(role), Some(sid)) = (attr_val(e, "name"), attr_val(e, "styleId")) {
                        match role.as_str() {
                            "title" => role_map.title = Some(sid),
                            "subtitle" => role_map.subtitle = Some(sid),
                            "h1" => role_map.h1 = Some(sid),
                            "h2" => role_map.h2 = Some(sid),
                            "h3" => role_map.h3 = Some(sid),
                            "h4" => role_map.h4 = Some(sid),
                            "body" => role_map.body = Some(sid),
                            "quote" => role_map.quote = Some(sid),
                            "caption" => role_map.caption = Some(sid),
                            "table" => role_map.table = Some(sid),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::Text(ref t)) if cur_tag.is_some() => {
                let decoded = t
                    .unescape()
                    .map_err(|e| format!("模板 customXml XML 文本转义损坏: {e}"))?;
                text_buf.push_str(&decoded);
            }
            Ok(Event::CData(ref c)) if cur_tag.is_some() => {
                text_buf.push_str(&String::from_utf8_lossy(c.as_ref()));
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if cur_tag.as_deref() == Some(local.as_str()) {
                    match cur_tag.take().as_deref() {
                        Some("templateId") => template_id = text_buf.trim().to_string(),
                        Some("shellHash") => shell_hash = text_buf.trim().to_string(),
                        Some("profileJson") => profile_json = text_buf.trim().to_string(),
                        Some("doubleNumberingJson") => {
                            double_num_json = text_buf.trim().to_string();
                        }
                        Some("slotMetaJson") => slot_meta_json = text_buf.trim().to_string(),
                        Some("fieldsJson") => fields_json = text_buf.trim().to_string(),
                        Some("diagnosticsJson") => diagnostics_json = text_buf.trim().to_string(),
                        Some("skeletonJson") => skeleton_json = text_buf.trim().to_string(),
                        Some("snippetsJson") => snippets_json = text_buf.trim().to_string(),
                        Some("customXmlItemId") => {
                            custom_xml_item_id_raw = text_buf.trim().to_string();
                        }
                        Some("font") if !text_buf.trim().is_empty() => {
                            fonts.push(text_buf.trim().to_string());
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                if root_matched || looks_like_onedoc {
                    return Err(format!("模板扩展数据 customXml XML 损坏: {e}"));
                }
                return Ok(None);
            }
            _ => {}
        }
        buf.clear();
    }

    if !root_matched {
        if looks_like_onedoc {
            return Err("模板扩展数据 customXml XML 缺少有效根节点".to_string());
        }
        return Ok(None);
    }
    if template_id.is_empty() || profile_json.is_empty() {
        return Err("模板 customXml 元数据缺少必填字段 templateId 或 profileJson".to_string());
    }
    let profile: StyleProfile = serde_json::from_str(&profile_json)
        .map_err(|e| format!("模板 profileJson 解析失败: {e}"))?;
    let double_numbering: Option<DoubleNumberingReport> = if double_num_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&double_num_json)
                .map_err(|e| format!("模板 doubleNumberingJson 解析失败: {e}"))?,
        )
    };
    let slot_meta: Option<TemplateSlotMeta> = if slot_meta_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&slot_meta_json)
                .map_err(|e| format!("模板 slotMetaJson 解析失败: {e}"))?,
        )
    };
    let fields: Option<Vec<TemplateFieldDef>> = if fields_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&fields_json)
                .map_err(|e| format!("模板 fieldsJson 解析失败: {e}"))?,
        )
    };
    let diagnostics: Option<Vec<TemplateFieldDiagnostic>> = if diagnostics_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&diagnostics_json)
                .map_err(|e| format!("模板 diagnosticsJson 解析失败: {e}"))?,
        )
    };
    let skeleton: Option<TemplateSkeleton> = if skeleton_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&skeleton_json)
                .map_err(|e| format!("模板 skeletonJson 解析失败: {e}"))?,
        )
    };
    let snippets: Option<Vec<TemplateSnippet>> = if snippets_json.is_empty() {
        None
    } else {
        Some(
            serde_json::from_str(&snippets_json)
                .map_err(|e| format!("模板 snippetsJson 解析失败: {e}"))?,
        )
    };
    validate_template_payload(skeleton.as_ref(), snippets.as_deref())?;
    let custom_xml_item_id = if custom_xml_item_id_raw.is_empty() {
        None
    } else {
        normalize_custom_xml_item_id(&custom_xml_item_id_raw)
    };

    Ok(Some(DotxMetadata {
        template_id,
        shell_hash,
        meta_version,
        source_kind,
        profile,
        role_map,
        fonts,
        double_numbering,
        slot_meta,
        fields,
        diagnostics,
        custom_xml_item_id,
        skeleton,
        snippets,
    }))
}

/// Strictly discovers OneDoc's `urn:onedoc:template:v2` or legacy `urn:onedoc:template:v1` payload
/// across ALL `customXml/item*.xml` entries directly by root namespace, failing fast on corrupt
/// OneDoc XML/JSON, duplicate OneDoc `customXml` items, or unsupported future schema versions.
pub fn scan_custom_xml_strict(
    entries: &[SafeZipEntry],
) -> Result<(Option<DotxMetadata>, Option<String>), String> {
    let by_lower: HashMap<String, &[u8]> = entries
        .iter()
        .filter(|e| !e.is_dir)
        .map(|e| (e.name.to_ascii_lowercase(), e.bytes.as_slice()))
        .collect();

    let mut matched: Option<(DotxMetadata, Option<String>)> = None;

    for entry in entries {
        if entry.is_dir {
            continue;
        }
        let lower = entry.name.to_ascii_lowercase();
        if lower.starts_with("customxml/item")
            && !lower.contains("itemprops")
            && lower.ends_with(".xml")
        {
            let looks_like_onedoc = entry
                .bytes
                .windows(b"onedocTemplate".len())
                .any(|w| w == b"onedocTemplate")
                || entry
                    .bytes
                    .windows(ONEDOC_TEMPLATE_NS_PREFIX.len())
                    .any(|w| w == ONEDOC_TEMPLATE_NS_PREFIX.as_bytes());
            if looks_like_onedoc {
                validate_custom_xml_extension_size(&entry.bytes)?;
            }
            let xml = match std::str::from_utf8(&entry.bytes) {
                Ok(s) => s,
                Err(_) => {
                    if looks_like_onedoc {
                        return Err(format!("模板元数据文件 {} UTF-8 编码损坏", entry.name));
                    }
                    continue;
                }
            };
            if let Some(meta) = parse_onedoc_custom_xml_strict(xml)? {
                validate_custom_xml_extension_size(&entry.bytes)?;
                if matched.is_some() {
                    return Err(
                        "模板包内存在多个 OneDoc customXml 元数据条目，已拒绝加载以避免覆盖"
                            .to_string(),
                    );
                }
                let file_name = entry.name.rsplit('/').next().unwrap_or(&entry.name);
                let rels_key = format!("customxml/_rels/{}.rels", file_name.to_ascii_lowercase());
                let props_target = by_lower
                    .get(&rels_key)
                    .and_then(|b| std::str::from_utf8(b).ok())
                    .and_then(find_item_props_path_from_rels)
                    .map(|p| p.to_ascii_lowercase())
                    .or_else(|| {
                        lower
                            .strip_prefix("customxml/item")
                            .map(|suffix| format!("customxml/itemprops{suffix}"))
                    });
                let props_id = props_target
                    .and_then(|pk| by_lower.get(&pk))
                    .and_then(|b| std::str::from_utf8(b).ok())
                    .and_then(parse_item_props_id)
                    .or_else(|| meta.custom_xml_item_id.clone());
                matched = Some((meta, props_id));
            }
        }
    }
    Ok(matched.map_or((None, None), |(m, id)| (Some(m), id)))
}

pub fn scan_custom_xml_with_item_id(
    entries: &[SafeZipEntry],
) -> (Option<DotxMetadata>, Option<String>) {
    scan_custom_xml_strict(entries).unwrap_or((None, None))
}

pub fn scan_custom_xml_for_onedoc(entries: &[SafeZipEntry]) -> Option<DotxMetadata> {
    scan_custom_xml_with_item_id(entries).0
}

fn push_role_tag(out: &mut String, role: &str, sid: Option<&str>) {
    if let Some(val) = sid.filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "<role name=\"{}\" styleId=\"{}\"/>",
            escape_xml_attr(role),
            escape_xml_attr(val)
        ));
    }
}

pub struct BuiltCustomXmlParts {
    pub item_xml: Vec<u8>,
    pub item_props_xml: Vec<u8>,
    pub item_rels_xml: Vec<u8>,
}

/// Builds `customXml/item1.xml`, `customXml/itemProps1.xml`, and `customXml/_rels/item1.xml.rels`,
/// inheriting `meta.custom_xml_item_id` or `inherited_item_id` on refresh, or deterministically
/// deriving `{GUID}` from `sha256_hex("onedoc:customxml:v2:" + template_id)` on creation.
pub fn build_custom_xml_parts_with_inherited_id(
    meta: &DotxMetadata,
    inherited_item_id: Option<&str>,
) -> Result<BuiltCustomXmlParts, String> {
    if meta.meta_version == 0 || meta.meta_version > ONEDOC_META_VERSION {
        return Err(format!(
            "不支持的模板元数据版本 metaVersion={}",
            meta.meta_version
        ));
    }
    validate_template_payload(meta.skeleton.as_ref(), meta.snippets.as_deref())?;
    let profile_json = serde_json::to_string(&meta.profile)
        .map_err(|e| format!("序列化模板 Profile 元数据失败: {e}"))?;
    let mut item_xml = String::new();
    item_xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    item_xml.push_str(&format!(
        "<onedocTemplate xmlns=\"{ONEDOC_TEMPLATE_NS}\" metaVersion=\"{}\" sourceKind=\"{}\">",
        meta.meta_version,
        escape_xml_attr(&meta.source_kind)
    ));
    item_xml.push_str(&format!(
        "<templateId>{}</templateId>",
        escape_xml_text(&meta.template_id)
    ));
    item_xml.push_str(&format!(
        "<shellHash>{}</shellHash>",
        escape_xml_text(&meta.shell_hash)
    ));
    item_xml.push_str("<fonts>");
    for font in &meta.fonts {
        item_xml.push_str(&format!("<font name=\"{}\"/>", escape_xml_attr(font)));
    }
    item_xml.push_str("</fonts>");
    item_xml.push_str("<roleMap>");
    let rm = &meta.role_map;
    push_role_tag(&mut item_xml, "title", rm.title.as_deref());
    push_role_tag(&mut item_xml, "subtitle", rm.subtitle.as_deref());
    push_role_tag(&mut item_xml, "h1", rm.h1.as_deref());
    push_role_tag(&mut item_xml, "h2", rm.h2.as_deref());
    push_role_tag(&mut item_xml, "h3", rm.h3.as_deref());
    push_role_tag(&mut item_xml, "h4", rm.h4.as_deref());
    push_role_tag(&mut item_xml, "body", rm.body.as_deref());
    push_role_tag(&mut item_xml, "quote", rm.quote.as_deref());
    push_role_tag(&mut item_xml, "caption", rm.caption.as_deref());
    push_role_tag(&mut item_xml, "table", rm.table.as_deref());
    item_xml.push_str("</roleMap>");
    item_xml.push_str(&format!(
        "<profileJson>{}</profileJson>",
        escape_xml_text(&profile_json)
    ));
    if let Some(ref dn) = meta.double_numbering {
        let dn_json =
            serde_json::to_string(dn).map_err(|e| format!("序列化编号检测元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<doubleNumberingJson>{}</doubleNumberingJson>",
            escape_xml_text(&dn_json)
        ));
    }
    if let Some(ref sm) = meta.slot_meta {
        let sm_json =
            serde_json::to_string(sm).map_err(|e| format!("序列化插槽元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<slotMetaJson>{}</slotMetaJson>",
            escape_xml_text(&sm_json)
        ));
    }
    if let Some(ref fields) = meta.fields {
        let fields_json =
            serde_json::to_string(fields).map_err(|e| format!("序列化字段定义失败: {e}"))?;
        item_xml.push_str(&format!(
            "<fieldsJson>{}</fieldsJson>",
            escape_xml_text(&fields_json)
        ));
    }
    if let Some(ref diags) = meta.diagnostics {
        let diags_json =
            serde_json::to_string(diags).map_err(|e| format!("序列化诊断清单失败: {e}"))?;
        item_xml.push_str(&format!(
            "<diagnosticsJson>{}</diagnosticsJson>",
            escape_xml_text(&diags_json)
        ));
    }
    if let Some(ref skeleton) = meta.skeleton {
        let skeleton_json =
            serde_json::to_string(skeleton).map_err(|e| format!("序列化模板初始内容失败: {e}"))?;
        item_xml.push_str(&format!(
            "<skeletonJson>{}</skeletonJson>",
            escape_xml_text(&skeleton_json)
        ));
    }
    if let Some(ref snippets) = meta.snippets {
        let snippets_json =
            serde_json::to_string(snippets).map_err(|e| format!("序列化模板常用内容失败: {e}"))?;
        item_xml.push_str(&format!(
            "<snippetsJson>{}</snippetsJson>",
            escape_xml_text(&snippets_json)
        ));
    }

    let explicit_item_id = meta
        .custom_xml_item_id
        .as_deref()
        .or(inherited_item_id)
        .and_then(normalize_custom_xml_item_id);
    if let Some(ref eid) = explicit_item_id {
        item_xml.push_str(&format!(
            "<customXmlItemId>{}</customXmlItemId>",
            escape_xml_text(eid)
        ));
    }
    item_xml.push_str("</onedocTemplate>");
    let item_xml_bytes = item_xml.into_bytes();
    validate_custom_xml_extension_size(&item_xml_bytes)?;

    let guid = explicit_item_id.unwrap_or_else(|| derive_custom_xml_item_id(&meta.template_id));
    let props_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>\
         <ds:datastoreItem ds:itemID=\"{}\" xmlns:ds=\"{CUSTOM_XML_DS_NS}\">\
         <ds:schemaRefs><ds:schemaRef ds:uri=\"{ONEDOC_TEMPLATE_NS}\"/></ds:schemaRefs>\
         </ds:datastoreItem>",
        escape_xml_attr(&guid)
    );
    let item_rels_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps\" Target=\"itemProps1.xml\"/>\
        </Relationships>"
        .to_string();

    Ok(BuiltCustomXmlParts {
        item_xml: item_xml_bytes,
        item_props_xml: props_xml.into_bytes(),
        item_rels_xml: item_rels_xml.into_bytes(),
    })
}

pub fn build_custom_xml_parts(meta: &DotxMetadata) -> Result<BuiltCustomXmlParts, String> {
    build_custom_xml_parts_with_inherited_id(meta, None)
}
