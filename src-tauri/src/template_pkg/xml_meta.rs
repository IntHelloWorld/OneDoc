use super::sanitizer::SanitizedDotxShell;
use super::{ONEDOC_META_VERSION, ONEDOC_TEMPLATE_NS};
use crate::common::crypto::sha256_hex;
use crate::common::xml::{attr_val, escape_xml_attr, escape_xml_text, local_name_str};
use crate::common::zip_guard::SafeZipEntry;
use crate::models::{DotxMetadata, DotxRoleMap, DoubleNumberingReport, StyleProfile};
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;
use uuid::Uuid;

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

fn parse_onedoc_custom_xml(xml: &str) -> Option<DotxMetadata> {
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

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if !root_matched {
                    if local != "onedocTemplate" {
                        return None;
                    }
                    let ns_matches = e.attributes().flatten().any(|attr| {
                        let k = String::from_utf8_lossy(attr.key.as_ref());
                        let v = String::from_utf8_lossy(&attr.value);
                        (k == "xmlns" || k.starts_with("xmlns:")) && v == ONEDOC_TEMPLATE_NS
                    });
                    if !ns_matches {
                        return None;
                    }
                    root_matched = true;
                    if let Some(mv) = attr_val(e, "metaVersion").and_then(|v| v.parse::<u32>().ok())
                    {
                        meta_version = mv;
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
                if !root_matched {
                    return None;
                }
                let local = local_name_str(e.name().as_ref());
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
                if let Ok(decoded) = t.unescape() {
                    text_buf.push_str(&decoded);
                }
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
                            double_num_json = text_buf.trim().to_string()
                        }
                        Some("font") if !text_buf.trim().is_empty() => {
                            fonts.push(text_buf.trim().to_string());
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if !root_matched || template_id.is_empty() || profile_json.is_empty() {
        return None;
    }
    let profile: StyleProfile = serde_json::from_str(&profile_json).ok()?;
    let double_numbering: Option<DoubleNumberingReport> = if double_num_json.is_empty() {
        None
    } else {
        serde_json::from_str(&double_num_json).ok()
    };

    Some(DotxMetadata {
        template_id,
        shell_hash,
        meta_version,
        source_kind,
        profile,
        role_map,
        fonts,
        double_numbering,
    })
}

/// Discovers OneDoc's `urn:onedoc:template:v1` payload across ALL `customXml/item*.xml`
/// entries directly by root namespace (never via `itemProps*.xml` `<ds:schemaRef>`, which
/// WPS strips).
pub fn scan_custom_xml_for_onedoc(entries: &[SafeZipEntry]) -> Option<DotxMetadata> {
    for entry in entries {
        if entry.is_dir {
            continue;
        }
        let lower = entry.name.to_ascii_lowercase();
        if lower.starts_with("customxml/item")
            && !lower.contains("itemprops")
            && lower.ends_with(".xml")
        {
            if let Ok(xml) = std::str::from_utf8(&entry.bytes) {
                if let Some(meta) = parse_onedoc_custom_xml(xml) {
                    return Some(meta);
                }
            }
        }
    }
    None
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

/// Builds `customXml/item1.xml`, `customXml/itemProps1.xml`, and `customXml/_rels/item1.xml.rels`.
pub fn build_custom_xml_parts(meta: &DotxMetadata) -> Result<BuiltCustomXmlParts, String> {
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
    item_xml.push_str("</onedocTemplate>");

    let guid = Uuid::new_v4().as_hyphenated().to_string().to_uppercase();
    let props_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>\
         <ds:datastoreItem ds:itemID=\"{{{guid}}}\" xmlns:ds=\"{CUSTOM_XML_DS_NS}\">\
         <ds:schemaRefs><ds:schemaRef ds:uri=\"{ONEDOC_TEMPLATE_NS}\"/></ds:schemaRefs>\
         </ds:datastoreItem>"
    );
    let item_rels_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps\" Target=\"itemProps1.xml\"/>\
        </Relationships>"
        .to_string();

    Ok(BuiltCustomXmlParts {
        item_xml: item_xml.into_bytes(),
        item_props_xml: props_xml.into_bytes(),
        item_rels_xml: item_rels_xml.into_bytes(),
    })
}

fn is_volatile_hash_attr(key: &str) -> bool {
    let local = key.rsplit(':').next().unwrap_or(key);
    local.starts_with("rsid")
        || key.eq_ignore_ascii_case("w14:paraId")
        || key.eq_ignore_ascii_case("w14:textId")
        || matches!(
            key,
            "xmlns:w14"
                | "xmlns:w15"
                | "xmlns:w16"
                | "xmlns:w16se"
                | "xmlns:w16cid"
                | "xmlns:w16cex"
        )
}

/// Strips volatile metadata (`w:rsids`, `w14:docId`, `w15:docId`, `w:rsid*`, `w14:paraId`,
/// `_GoBack` bookmarks) so harmless Word/WPS re-saves do not trigger false shell drift.
fn canonicalize_xml_for_shell_hash(xml: &str) -> Vec<u8> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut skip_depth = 0usize;
    let mut goback_ids: HashSet<String> = HashSet::new();

    // Pre-scan `_GoBack` bookmark IDs
    let mut pre = Reader::from_str(xml);
    let mut pbuf = Vec::new();
    loop {
        match pre.read_event_into(&mut pbuf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_str(e.name().as_ref()) == "bookmarkStart"
                    && attr_val(e, "w:name").as_deref() == Some("_GoBack")
                {
                    if let Some(id) = attr_val(e, "w:id") {
                        goback_ids.insert(id);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        pbuf.clear();
    }

    fn clean_start<'a>(e: &BytesStart<'a>) -> BytesStart<'static> {
        let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
        let mut attrs: Vec<(String, String)> = e
            .attributes()
            .flatten()
            .filter_map(|a| {
                let k = String::from_utf8_lossy(a.key.as_ref()).to_string();
                if is_volatile_hash_attr(&k) {
                    None
                } else {
                    Some((k, String::from_utf8_lossy(&a.value).to_string()))
                }
            })
            .collect();
        attrs.sort_by(|a, b| a.0.cmp(&b.0));
        let mut out = BytesStart::new(name);
        for (k, v) in attrs {
            out.push_attribute((k.as_str(), v.as_str()));
        }
        out
    }

    fn should_drop_volatile_node(e: &BytesStart<'_>, goback_ids: &HashSet<String>) -> bool {
        let local = local_name_str(e.name().as_ref());
        if matches!(local.as_str(), "rsids" | "rsidRoot" | "rsid" | "docId") {
            return true;
        }
        if matches!(local.as_str(), "bookmarkStart" | "bookmarkEnd") {
            if let Some(id) = attr_val(e, "w:id") {
                return goback_ids.contains(&id);
            }
        }
        false
    }

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                if skip_depth > 0 {
                    skip_depth += 1;
                } else if should_drop_volatile_node(e, &goback_ids) {
                    skip_depth = 1;
                } else {
                    let _ = writer.write_event(Event::Start(clean_start(e)));
                }
            }
            Ok(Event::Empty(ref e)) => {
                if skip_depth == 0 && !should_drop_volatile_node(e, &goback_ids) {
                    let _ = writer.write_event(Event::Empty(clean_start(e)));
                }
            }
            Ok(Event::End(ref e)) => {
                if skip_depth > 0 {
                    skip_depth -= 1;
                } else {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    let _ = writer.write_event(Event::End(BytesEnd::new(tag)));
                }
            }
            Ok(Event::Text(ref t)) => {
                if skip_depth == 0 {
                    if let Ok(decoded) = t.unescape() {
                        let trimmed = decoded.trim();
                        if !trimmed.is_empty() {
                            let _ = writer.write_event(Event::Text(BytesText::new(trimmed)));
                        }
                    }
                }
            }
            Ok(Event::CData(ref c)) if skip_depth == 0 => {
                let _ = writer.write_event(Event::CData(c.to_owned()));
            }
            _ => {}
        }
        buf.clear();
    }

    writer.into_inner().into_inner()
}

pub fn compute_shell_hash(shell: &SanitizedDotxShell) -> String {
    let mut parts: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    if let Some(ref s) = shell.styles_xml {
        parts.insert(
            "word/styles.xml".to_string(),
            canonicalize_xml_for_shell_hash(s),
        );
    }
    if let Some(ref n) = shell.numbering_xml {
        parts.insert(
            "word/numbering.xml".to_string(),
            canonicalize_xml_for_shell_hash(n),
        );
    }
    if let Some(ref st) = shell.settings_xml {
        parts.insert(
            "word/settings.xml".to_string(),
            canonicalize_xml_for_shell_hash(st),
        );
    }
    if let Some(ref ft) = shell.font_table_xml {
        parts.insert(
            "word/fontTable.xml".to_string(),
            canonicalize_xml_for_shell_hash(ft),
        );
    }
    for (path, bytes) in &shell.theme_entries {
        if let Ok(xml) = std::str::from_utf8(bytes) {
            parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
        } else {
            parts.insert(path.clone(), bytes.clone());
        }
    }
    for (path, xml) in &shell.headers {
        parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
    }
    for (path, xml) in &shell.footers {
        parts.insert(path.clone(), canonicalize_xml_for_shell_hash(xml));
    }
    for (path, bytes) in &shell.media {
        parts.insert(path.clone(), bytes.clone());
    }
    parts.insert(
        "__sectPr__".to_string(),
        canonicalize_xml_for_shell_hash(&shell.sect_pr_xml),
    );
    let mut root_meta = shell.doc_root_attrs.clone();
    root_meta.sort();
    parts.insert(
        "__docAttrs__".to_string(),
        root_meta
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("\n")
            .into_bytes(),
    );

    let mut payload = Vec::new();
    for (k, v) in parts {
        payload.extend_from_slice(&(k.len() as u64).to_le_bytes());
        payload.extend_from_slice(k.as_bytes());
        payload.extend_from_slice(&(v.len() as u64).to_le_bytes());
        payload.extend_from_slice(&v);
    }
    sha256_hex(&payload)
}
