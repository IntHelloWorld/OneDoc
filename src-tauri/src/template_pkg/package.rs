use super::sanitizer::{sanitize_dotx_bytes, SanitizedDotxShell, SanitizedRel};
use super::xml_doc_parts::format_open_tag;
use super::xml_meta::{
    build_custom_xml_parts, build_doc_props_custom_xml, compute_shell_hash, DocPropsCustomState,
};
use super::{MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES, ONEDOC_META_VERSION};
use crate::common::fs_io::{atomic_write, is_windows_reserved_name};
use crate::common::xml::escape_xml_attr;
use crate::common::zip_guard::{validate_archive_entry_count, validate_zip_entry_path};
use crate::models::{
    DotxMetadata, DotxRoleMap, DotxTemplateEntry, DoubleNumberingReport, StyleProfile,
};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

const CT_TEMPLATE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
const CT_RELATIONSHIPS: &str = "application/vnd.openxmlformats-package.relationships+xml";
const CT_CUSTOM_PROPS: &str = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const CT_CUSTOM_XML_PROPS: &str =
    "application/vnd.openxmlformats-officedocument.customXmlProperties+xml";
const CT_STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_NUMBERING: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const CT_FONT_TABLE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml";
const CT_THEME: &str = "application/vnd.openxmlformats-officedocument.theme+xml";
const CT_HEADER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const CT_FOOTER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";

const REL_OFFICE_DOCUMENT: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const REL_CUSTOM_PROPS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const REL_CUSTOM_XML: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml";
const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const REL_FONT_TABLE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable";
const REL_THEME: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";

const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_CT_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const PKG_RELS_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

#[derive(Debug, Clone)]
pub struct BuiltinShellSeed {
    pub profile: StyleProfile,
    pub styles_xml: Vec<u8>,
    pub numbering_xml: Vec<u8>,
    pub settings_xml: Vec<u8>,
    pub theme_xml: Vec<u8>,
    pub font_table_xml: Vec<u8>,
    pub headers: BTreeMap<String, Vec<u8>>,
    pub footers: BTreeMap<String, Vec<u8>>,
    pub doc_rels: Vec<(String, String, String)>,
    pub sect_pr_xml: String,
    pub fonts: Vec<String>,
}

pub fn validate_template_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("模板 ID 不能为空且长度不得超过 128 个字符".to_string());
    }
    if id.contains("..") || id.contains('/') || id.contains('\\') || id.contains('\0') {
        return Err("模板 ID 包含非法路径字符".to_string());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("模板 ID 仅允许包含字母、数字、连字符 (-) 和下划线 (_)".to_string());
    }
    if is_windows_reserved_name(id) {
        return Err("模板 ID 不能使用系统保留文件名".to_string());
    }
    Ok(id)
}

fn build_rels_xml(rels: &[SanitizedRel]) -> Vec<u8> {
    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    xml.push_str(&format!("<Relationships xmlns=\"{PKG_RELS_NS}\">"));
    for rel in rels {
        let is_ext = rel.target.starts_with("http://") || rel.target.starts_with("https://");
        xml.push_str(&format!(
            "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"{}/>",
            escape_xml_attr(&rel.id),
            escape_xml_attr(&rel.rel_type),
            escape_xml_attr(&rel.target),
            if is_ext {
                " TargetMode=\"External\""
            } else {
                ""
            }
        ));
    }
    xml.push_str("</Relationships>");
    xml.into_bytes()
}

fn alloc_unique_rid(used: &mut HashSet<String>) -> String {
    let mut n = 1usize;
    loop {
        let cand = format!("rId{n}");
        if used.insert(cand.clone()) {
            return cand;
        }
        n += 1;
    }
}

fn ensure_rel_entry(
    rels: &mut Vec<SanitizedRel>,
    used_rids: &mut HashSet<String>,
    rel_type: &str,
    target: &str,
) {
    let suffix = rel_type.rsplit('/').next().unwrap_or(rel_type);
    if rels.iter().any(|r| {
        r.rel_type.rsplit('/').next().unwrap_or(&r.rel_type) == suffix && r.target == target
    }) {
        return;
    }
    let id = alloc_unique_rid(used_rids);
    rels.push(SanitizedRel {
        id,
        rel_type: rel_type.to_string(),
        target: target.to_string(),
    });
}

fn write_dotx_zip(
    entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
) -> Result<Vec<u8>, String> {
    validate_archive_entry_count(entries.len(), ".dotx", MAX_DOTX_ENTRIES)?;
    let mut total_bytes = 0u64;
    for (name, (bytes, _)) in entries {
        validate_zip_entry_path(name)?;
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        if total_bytes > MAX_DOTX_ARCHIVE_BYTES {
            return Err("安全拦截：生成 .dotx 压缩包超出 8 MiB 限制".to_string());
        }
    }

    let fixed_time =
        DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap_or_else(|_| DateTime::default());
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        for (name, (bytes, method)) in entries {
            let opts = SimpleFileOptions::default()
                .compression_method(*method)
                .last_modified_time(fixed_time);
            zip.start_file(name, opts)
                .map_err(|e| format!("写入 .dotx 条目 {name} 失败: {e}"))?;
            zip.write_all(bytes)
                .map_err(|e| format!("写入 .dotx 数据 {name} 失败: {e}"))?;
        }
        zip.finish()
            .map_err(|e| format!("封装 .dotx 压缩包失败: {e}"))?;
    }
    Ok(cursor.into_inner())
}

pub fn write_sanitized_dotx_bytes(
    shell: &SanitizedDotxShell,
    meta: &DotxMetadata,
) -> Result<Vec<u8>, String> {
    validate_template_id(&meta.template_id)?;
    let custom_parts = build_custom_xml_parts(meta)?;
    let item_xml = custom_parts.item_xml;
    let item_props_xml = custom_parts.item_props_xml;
    let item_rels_xml = custom_parts.item_rels_xml;
    let custom_props_xml = build_doc_props_custom_xml(
        &shell.doc_props_custom.foreign_props,
        &meta.template_id,
        &meta.shell_hash,
        meta.meta_version.max(ONEDOC_META_VERSION),
    )?;

    let mut entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    let mut overrides: Vec<(String, String)> = vec![
        ("/word/document.xml".to_string(), CT_TEMPLATE.to_string()),
        (
            "/customXml/itemProps1.xml".to_string(),
            CT_CUSTOM_XML_PROPS.to_string(),
        ),
        (
            "/docProps/custom.xml".to_string(),
            CT_CUSTOM_PROPS.to_string(),
        ),
    ];

    // Document root + minimal blank paragraph + sanitized sectPr
    let mut doc_attrs = shell.doc_root_attrs.clone();
    if !doc_attrs.iter().any(|(k, _)| k == "xmlns:w") {
        doc_attrs.insert(0, ("xmlns:w".to_string(), W_NS.to_string()));
    }
    if !doc_attrs.iter().any(|(k, _)| k == "xmlns:r") {
        doc_attrs.push(("xmlns:r".to_string(), R_NS.to_string()));
    }
    let body_open = format_open_tag("w:body", &shell.body_attrs);
    let doc_open = format_open_tag("w:document", &doc_attrs);
    let doc_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{doc_open}{body_open}<w:p/>{}</w:body></w:document>",
        shell.sect_pr_xml
    );
    entries.insert(
        "word/document.xml".to_string(),
        (doc_xml.into_bytes(), CompressionMethod::Deflated),
    );

    let mut doc_rels = shell.doc_rels.clone();
    let mut used_rids: HashSet<String> = doc_rels.iter().map(|r| r.id.clone()).collect();

    if let Some(ref xml) = shell.styles_xml {
        entries.insert(
            "word/styles.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/styles.xml".to_string(), CT_STYLES.to_string()));
        ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_STYLES, "styles.xml");
    }
    if let Some(ref xml) = shell.numbering_xml {
        entries.insert(
            "word/numbering.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/numbering.xml".to_string(), CT_NUMBERING.to_string()));
        ensure_rel_entry(
            &mut doc_rels,
            &mut used_rids,
            REL_NUMBERING,
            "numbering.xml",
        );
    }
    if let Some(ref xml) = shell.settings_xml {
        entries.insert(
            "word/settings.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/settings.xml".to_string(), CT_SETTINGS.to_string()));
        ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_SETTINGS, "settings.xml");
    }
    if let Some(ref xml) = shell.font_table_xml {
        entries.insert(
            "word/fontTable.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/fontTable.xml".to_string(), CT_FONT_TABLE.to_string()));
        ensure_rel_entry(
            &mut doc_rels,
            &mut used_rids,
            REL_FONT_TABLE,
            "fontTable.xml",
        );
    }
    for (path, bytes) in &shell.theme_entries {
        entries.insert(path.clone(), (bytes.clone(), CompressionMethod::Deflated));
        overrides.push((format!("/{path}"), CT_THEME.to_string()));
        if let Some(target) = path.strip_prefix("word/") {
            ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_THEME, target);
        }
    }
    for (path, xml) in &shell.headers {
        entries.insert(
            path.clone(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push((format!("/{path}"), CT_HEADER.to_string()));
    }
    for (path, xml) in &shell.footers {
        entries.insert(
            path.clone(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push((format!("/{path}"), CT_FOOTER.to_string()));
    }
    for (path, rels) in &shell.part_rels {
        entries.insert(
            path.clone(),
            (build_rels_xml(rels), CompressionMethod::Deflated),
        );
    }
    for (path, bytes) in &shell.media {
        entries.insert(path.clone(), (bytes.clone(), CompressionMethod::Stored));
    }

    ensure_rel_entry(
        &mut doc_rels,
        &mut used_rids,
        REL_CUSTOM_XML,
        "../customXml/item1.xml",
    );

    entries.insert(
        "word/_rels/document.xml.rels".to_string(),
        (build_rels_xml(&doc_rels), CompressionMethod::Deflated),
    );
    entries.insert(
        "customXml/item1.xml".to_string(),
        (item_xml, CompressionMethod::Deflated),
    );
    entries.insert(
        "customXml/itemProps1.xml".to_string(),
        (item_props_xml, CompressionMethod::Deflated),
    );
    entries.insert(
        "customXml/_rels/item1.xml.rels".to_string(),
        (item_rels_xml, CompressionMethod::Deflated),
    );
    entries.insert(
        "docProps/custom.xml".to_string(),
        (custom_props_xml, CompressionMethod::Deflated),
    );
    entries.insert(
        "_rels/.rels".to_string(),
        (
            build_rels_xml(&[
                SanitizedRel {
                    id: "rId1".to_string(),
                    rel_type: REL_OFFICE_DOCUMENT.to_string(),
                    target: "word/document.xml".to_string(),
                },
                SanitizedRel {
                    id: "rId2".to_string(),
                    rel_type: REL_CUSTOM_PROPS.to_string(),
                    target: "docProps/custom.xml".to_string(),
                },
            ]),
            CompressionMethod::Deflated,
        ),
    );

    let mut ct = String::new();
    ct.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    ct.push_str(&format!("<Types xmlns=\"{PKG_CT_NS}\">"));
    ct.push_str(&format!(
        "<Default Extension=\"rels\" ContentType=\"{CT_RELATIONSHIPS}\"/>"
    ));
    ct.push_str("<Default Extension=\"xml\" ContentType=\"application/xml\"/>");
    for (ext, mime) in &shell.media_exts {
        ct.push_str(&format!(
            "<Default Extension=\"{}\" ContentType=\"{}\"/>",
            escape_xml_attr(ext),
            escape_xml_attr(mime)
        ));
    }
    for (part, ctype) in overrides {
        ct.push_str(&format!(
            "<Override PartName=\"{}\" ContentType=\"{}\"/>",
            escape_xml_attr(&part),
            escape_xml_attr(&ctype)
        ));
    }
    ct.push_str("</Types>");
    entries.insert(
        "[Content_Types].xml".to_string(),
        (ct.into_bytes(), CompressionMethod::Deflated),
    );

    write_dotx_zip(&entries)
}

pub fn build_builtin_dotx_from_parts(
    seed: BuiltinShellSeed,
    source_kind: &str,
    double_numbering: Option<DoubleNumberingReport>,
) -> Result<Vec<u8>, String> {
    let doc_rels: Vec<SanitizedRel> = seed
        .doc_rels
        .into_iter()
        .map(|(id, rel_type, target)| SanitizedRel {
            id,
            rel_type,
            target,
        })
        .collect();
    let mut headers = BTreeMap::new();
    for (k, v) in seed.headers {
        headers.insert(
            k,
            String::from_utf8(v).map_err(|e| format!("header UTF-8 错误: {e}"))?,
        );
    }
    let mut footers = BTreeMap::new();
    for (k, v) in seed.footers {
        footers.insert(
            k,
            String::from_utf8(v).map_err(|e| format!("footer UTF-8 错误: {e}"))?,
        );
    }
    let mut theme_entries = BTreeMap::new();
    theme_entries.insert("word/theme/theme1.xml".to_string(), seed.theme_xml);

    let shell = SanitizedDotxShell {
        doc_root_attrs: vec![
            ("xmlns:w".to_string(), W_NS.to_string()),
            ("xmlns:r".to_string(), R_NS.to_string()),
        ],
        body_attrs: Vec::new(),
        sect_pr_xml: seed.sect_pr_xml,
        styles_xml: Some(
            String::from_utf8(seed.styles_xml).map_err(|e| format!("styles UTF-8 错误: {e}"))?,
        ),
        numbering_xml: Some(
            String::from_utf8(seed.numbering_xml)
                .map_err(|e| format!("numbering UTF-8 错误: {e}"))?,
        ),
        settings_xml: Some(
            String::from_utf8(seed.settings_xml)
                .map_err(|e| format!("settings UTF-8 错误: {e}"))?,
        ),
        font_table_xml: Some(
            String::from_utf8(seed.font_table_xml)
                .map_err(|e| format!("fontTable UTF-8 错误: {e}"))?,
        ),
        theme_entries,
        headers,
        footers,
        part_rels: BTreeMap::new(),
        doc_rels,
        media: BTreeMap::new(),
        media_exts: BTreeMap::new(),
        fonts: seed.fonts,
        doc_props_custom: DocPropsCustomState::default(),
        existing_meta: None,
        warnings: Vec::new(),
    };
    let shell_hash = compute_shell_hash(&shell);
    let meta = DotxMetadata {
        template_id: seed.profile.id.clone(),
        shell_hash,
        meta_version: ONEDOC_META_VERSION,
        source_kind: source_kind.to_string(),
        profile: seed.profile,
        role_map: DotxRoleMap {
            title: Some("OneDocTitle".to_string()),
            subtitle: Some("OneDocSubtitle".to_string()),
            h1: Some("Heading1".to_string()),
            h2: Some("Heading2".to_string()),
            h3: Some("Heading3".to_string()),
            h4: Some("Heading4".to_string()),
            body: Some("Normal".to_string()),
            quote: Some("OneDocQuote".to_string()),
            caption: Some("OneDocCaption".to_string()),
            table: None,
        },
        fonts: shell.fonts.clone(),
        double_numbering,
    };
    write_sanitized_dotx_bytes(&shell, &meta)
}

pub fn validate_template_dotx_bytes(bytes: &[u8]) -> Result<(), String> {
    let shell = sanitize_dotx_bytes(bytes)?;
    if shell.existing_meta.is_none() && shell.styles_xml.is_none() {
        return Err("无效的 .dotx 模板：缺少核心样式表或 OneDoc 元数据".to_string());
    }
    Ok(())
}

pub fn read_dotx_entry_from_bytes(bytes: &[u8]) -> Result<DotxTemplateEntry, String> {
    let shell = sanitize_dotx_bytes(bytes)?;
    let live_hash = compute_shell_hash(&shell);
    let Some(meta) = shell.existing_meta else {
        return Err("模板包缺少 urn:onedoc:template:v1 元数据，需要重新导入分析".to_string());
    };
    let drifted = !meta.shell_hash.is_empty() && meta.shell_hash != live_hash;
    Ok(DotxTemplateEntry {
        id: meta.template_id,
        name: meta.profile.name.clone(),
        description: meta.profile.description.clone(),
        category: meta.profile.category.clone(),
        shell_hash: live_hash,
        source_kind: if drifted && meta.source_kind == "ods_migrated" {
            "external_dotx".to_string()
        } else {
            meta.source_kind
        },
        profile: meta.profile,
        role_map: meta.role_map,
        fonts: if meta.fonts.is_empty() {
            shell.fonts
        } else {
            meta.fonts
        },
        warnings: shell.warnings,
        double_numbering: meta.double_numbering,
        shell_refreshed: if drifted { Some(true) } else { None },
    })
}

pub fn load_dotx_bytes(templates_dir: &Path, template_id: &str) -> Result<Option<Vec<u8>>, String> {
    validate_template_id(template_id)?;
    let path = templates_dir.join(format!("{template_id}.dotx"));
    if !path.is_file() {
        return Ok(None);
    }
    let meta = fs::metadata(&path).map_err(|e| format!("读取 .dotx 元信息失败: {e}"))?;
    if meta.len() > MAX_DOTX_ARCHIVE_BYTES * 2 {
        return Err("安全拦截：本机 .dotx 模板体积超出 8 MiB 安全上限".to_string());
    }
    let bytes = fs::read(&path).map_err(|e| format!("读取 .dotx 模板失败: {e}"))?;
    Ok(Some(bytes))
}

pub fn save_dotx_template(
    templates_dir: &Path,
    template_id: &str,
    bytes: &[u8],
) -> Result<(), String> {
    validate_template_id(template_id)?;
    validate_template_dotx_bytes(bytes)?;
    let target = templates_dir.join(format!("{template_id}.dotx"));
    atomic_write(&target, bytes)
}

pub fn delete_dotx_template(templates_dir: &Path, template_id: &str) -> Result<bool, String> {
    validate_template_id(template_id)?;
    let target = templates_dir.join(format!("{template_id}.dotx"));
    if !target.exists() {
        return Ok(false);
    }
    fs::remove_file(&target).map_err(|e| format!("删除 .dotx 模板文件失败: {e}"))?;
    Ok(true)
}

/// Shared L1 helper resolving the active sanitized `.dotx` NativeShell archive bytes
/// using explicit `native_template_id` override or fallback `.od` / library resolution.
pub fn resolve_native_shell_bytes<F>(
    templates_dir: Option<&Path>,
    style_id: &str,
    native_template_id: Option<&str>,
    load_od_dotx: F,
) -> Result<Option<Vec<u8>>, String>
where
    F: FnOnce() -> Option<Vec<u8>>,
{
    if let Some(raw) = native_template_id {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        if let Some(dir) = templates_dir {
            if let Ok(Some(bytes)) = load_dotx_bytes(dir, trimmed) {
                return Ok(Some(bytes));
            }
        }
        if let Some(bytes) = load_od_dotx() {
            if let Ok(entry) = read_dotx_entry_from_bytes(&bytes) {
                if entry.id == trimmed {
                    return Ok(Some(bytes));
                }
            }
        }
        return Ok(None);
    }

    if let Some(bytes) = load_od_dotx() {
        if let Ok(entry) = read_dotx_entry_from_bytes(&bytes) {
            if entry.id == style_id {
                return Ok(Some(bytes));
            }
        }
    }
    if let Some(dir) = templates_dir {
        if let Ok(Some(bytes)) = load_dotx_bytes(dir, style_id) {
            if let Ok(entry) = read_dotx_entry_from_bytes(&bytes) {
                if entry.source_kind == "external_dotx" {
                    return Ok(Some(bytes));
                }
            }
        }
    }
    Ok(None)
}
