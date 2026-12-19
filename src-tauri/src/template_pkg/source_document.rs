use super::body_regions::{inspect_raw_body_child, parse_raw_body_children, BodyChildInfo};
use super::body_structure::{source_positions, SourcePosition};
use super::body_structure_diag::{compute_section_semantics, SectionSemanticsPlan};
use super::embedded_objects::OLE2_MAGIC;
use super::hf_sections::{parse_doc_rels_xml, source_hf_scopes};
use super::sanitizer::source_docx_zip_limits;
use super::xml_doc_parts::{
    collect_hf_rel_targets, is_word_footer_part_path, is_word_header_part_path,
};
use super::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES;
use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, resolve_ooxml_target, SafeZipEntry,
};
use crate::models::HfSectionScope;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;
use zip::ZipArchive;

/// Immutable source facts shared by the tree and the format inspector. These
/// coordinates precede field rewrites, section pruning and PDF staging.
pub(super) struct SourceDocument {
    pub infos: Vec<BodyChildInfo>,
    pub styles_xml: Option<String>,
    pub prefix_toc: Option<super::native_toc::PrefixToc>,
    pub body_namespaces: Vec<(String, String)>,
    pub headers: BTreeMap<String, String>,
    pub footers: BTreeMap<String, String>,
    pub positions: Vec<SourcePosition>,
    pub sec_plan: SectionSemanticsPlan,
    pub header_footer_scopes: Vec<HfSectionScope>,
    pub warnings: Vec<String>,
}

// The structural readers consume fragments. Validate the complete XML part
// first so an incomplete stream cannot be interpreted as a shorter document.
fn read_xml<'a>(name: &str, bytes: &'a [u8], root: &str) -> Result<&'a str, String> {
    let xml = std::str::from_utf8(bytes).map_err(|_| format!("{name} 不是合法 UTF-8"))?;
    let mut reader = Reader::from_str(xml);
    let mut depth = 0usize;
    let mut rooted = false;
    let mut has_body = false;
    loop {
        let event = reader
            .read_event()
            .map_err(|e| format!("解析 {name} 失败: {e}"))?;
        match &event {
            Event::Eof => break,
            Event::DocType(_) => return Err(format!("{name} 包含不允许的 DTD")),
            Event::Start(e) | Event::Empty(e) => {
                let tag = e.name();
                let local = local_name_bytes(tag.as_ref());
                if depth == 0 {
                    if rooted || local != root.as_bytes() {
                        return Err(format!("{name} 的根元素必须为 {root}"));
                    }
                    rooted = true;
                }
                if root == "document" && depth == 1 && local == b"body" {
                    if has_body {
                        return Err("word/document.xml 含多个正文节点".to_string());
                    }
                    has_body = true;
                }
                for attr in e.attributes() {
                    attr.map_err(|e| format!("{name} XML 属性无效: {e}"))?
                        .unescape_value()
                        .map_err(|e| format!("{name} XML 属性转义无效: {e}"))?;
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
            }
            Event::End(_) => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| format!("{name} 结束标签非法"))?
            }
            Event::Text(t) => {
                let text = t
                    .unescape()
                    .map_err(|e| format!("{name} 文本转义无效: {e}"))?;
                if depth == 0 && !text.trim().is_empty() {
                    return Err(format!("{name} 的根元素外含有文本"));
                }
            }
            _ => {}
        }
    }
    if !rooted || depth != 0 || (root == "document" && !has_body) {
        return Err(format!("{name} 结构不完整"));
    }
    Ok(xml)
}

pub(super) fn read_source_document(bytes: &[u8]) -> Result<SourceDocument, String> {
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
    let rels_xml = entries
        .iter()
        .find(|entry| entry.name == "word/_rels/document.xml.rels" && !entry.is_dir)
        .map(|entry| read_xml(&entry.name, &entry.bytes, "Relationships"))
        .transpose()?;
    let (header_targets, footer_targets) = rels_xml.map(collect_hf_rel_targets).unwrap_or_default();
    let rels = rels_xml.map(parse_doc_rels_xml).unwrap_or_default();
    let settings_target = rels
        .iter()
        .filter(|rel| rel.rel_type.ends_with("/settings"))
        .find_map(|rel| resolve_ooxml_target("word", &rel.target));
    let settings_path = settings_target.as_deref().unwrap_or("word/settings.xml");
    let mut settings_xml = None;
    let mut styles_xml = None;
    let mut seen = HashSet::new();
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
        if !seen.insert(name.clone()) {
            return Err(format!("源 Word 文档包含重复部件 {name}"));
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
        } else if name == "word/styles.xml" {
            styles_xml = Some(read_xml(&name, &bytes, "styles")?.to_owned());
        } else if name == settings_path {
            settings_xml = Some(read_xml(&name, &bytes, "settings")?.to_owned());
        } else if is_word_header_part_path(&name) || header_targets.contains(&name) {
            let xml = read_xml(&name, &bytes, "hdr")?;
            headers.insert(name, xml.to_owned());
        } else if is_word_footer_part_path(&name) || footer_targets.contains(&name) {
            let xml = read_xml(&name, &bytes, "ftr")?;
            footers.insert(name, xml.to_owned());
        }
    }

    let raw_doc = doc_xml_bytes.ok_or_else(|| "无效模板：缺少 word/document.xml".to_string())?;
    let doc_xml = read_xml("word/document.xml", &raw_doc, "document")?;

    let (mut body_namespaces, attrs, raw_children, trailing_sect_pr) =
        parse_raw_body_children(doc_xml)?;
    let infos = raw_children
        .into_iter()
        .map(|(local, raw_xml)| inspect_raw_body_child(&local, raw_xml))
        .collect::<Result<Vec<_>, _>>()?;
    body_namespaces.extend(attrs);
    let sec_plan = compute_section_semantics(&infos, trailing_sect_pr.as_deref());
    let positions = source_positions(&infos);
    let header_footer_scopes = source_hf_scopes(
        &headers,
        &footers,
        &rels,
        settings_xml.as_deref(),
        &sec_plan,
        &positions,
        &mut warnings,
    )?;
    let prefix_toc = super::native_toc::inspect_prefix(&infos, doc_xml, styles_xml.as_deref())?;
    Ok(SourceDocument {
        infos,
        styles_xml,
        prefix_toc,
        body_namespaces,
        headers,
        footers,
        positions,
        sec_plan,
        header_footer_scopes,
        warnings,
    })
}
