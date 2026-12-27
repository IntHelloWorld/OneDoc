use super::cas_lock::{
    compute_template_revision, verify_disk_template_cas, with_template_write_lock,
    TEMPLATE_CAS_CONFLICT_MSG,
};
use super::sanitizer::{sanitize_dotx_bytes, SanitizedDotxShell, SanitizedRel};
use super::shell_hash::compute_shell_hash;
use super::xml_doc_parts::format_open_tag;
use super::xml_meta::{
    build_custom_xml_parts_with_inherited_id, build_doc_props_custom_xml,
    retain_scanned_field_custom_props, DocPropsCustomState,
};
use super::{MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES, ONEDOC_META_VERSION};
use crate::common::fs_io::{atomic_write, is_windows_reserved_name};
use crate::common::xml::escape_xml_attr;
use crate::common::zip_guard::{validate_archive_entry_count, validate_zip_entry_path};
use crate::models::{
    DotxMetadata, DotxRoleMap, DotxTemplateEntry, DoubleNumberingReport, StyleProfile,
    TemplateSlotKind, TemplateSlotMeta,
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

pub(super) const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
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

pub(super) fn ensure_rel_entry(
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

pub(super) fn serialize_dotx_zip_entries(
    entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
    enforce_limits: bool,
) -> Result<Vec<u8>, String> {
    if enforce_limits {
        validate_archive_entry_count(entries.len(), ".dotx", MAX_DOTX_ENTRIES)?;
    }
    let mut total_bytes = 0u64;
    for (name, (bytes, _)) in entries {
        validate_zip_entry_path(name)?;
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        if enforce_limits && total_bytes > MAX_DOTX_ARCHIVE_BYTES {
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
    let out = cursor.into_inner();
    if enforce_limits && (out.len() as u64) > MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：生成 .dotx 压缩包超出 8 MiB 限制".to_string());
    }
    Ok(out)
}

fn write_dotx_zip(
    entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
) -> Result<Vec<u8>, String> {
    serialize_dotx_zip_entries(entries, true)
}

pub(super) fn canonicalize_shell_doc_rels<'a>(
    base_rels: &[SanitizedRel],
    has_styles: bool,
    has_numbering: bool,
    has_settings: bool,
    has_font_table: bool,
    theme_paths: impl Iterator<Item = &'a str>,
) -> Vec<SanitizedRel> {
    let mut doc_rels = base_rels.to_vec();
    let mut used_rids: HashSet<String> = doc_rels.iter().map(|r| r.id.clone()).collect();
    if has_styles {
        ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_STYLES, "styles.xml");
    }
    if has_numbering {
        ensure_rel_entry(
            &mut doc_rels,
            &mut used_rids,
            REL_NUMBERING,
            "numbering.xml",
        );
    }
    if has_settings {
        ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_SETTINGS, "settings.xml");
    }
    if has_font_table {
        ensure_rel_entry(
            &mut doc_rels,
            &mut used_rids,
            REL_FONT_TABLE,
            "fontTable.xml",
        );
    }
    for path in theme_paths {
        if let Some(target) = path.strip_prefix("word/") {
            ensure_rel_entry(&mut doc_rels, &mut used_rids, REL_THEME, target);
        }
    }
    doc_rels
}

pub fn canonicalize_dotx_shell_doc_rels(shell: &mut SanitizedDotxShell) {
    shell.doc_rels = canonicalize_shell_doc_rels(
        &shell.doc_rels,
        shell.styles_xml.is_some(),
        shell.numbering_xml.is_some(),
        shell.settings_xml.is_some(),
        shell.font_table_xml.is_some(),
        shell.theme_entries.keys().map(String::as_str),
    );
}

pub(super) fn shell_document_xml(shell: &SanitizedDotxShell) -> String {
    let mut doc_attrs = shell.doc_root_attrs.clone();
    if !doc_attrs.iter().any(|(k, _)| k == "xmlns:w") {
        doc_attrs.insert(0, ("xmlns:w".to_string(), W_NS.to_string()));
    }
    if !doc_attrs.iter().any(|(k, _)| k == "xmlns:r") {
        doc_attrs.push(("xmlns:r".to_string(), R_NS.to_string()));
    }
    let body_open = format_open_tag("w:body", &shell.body_attrs);
    let doc_open = format_open_tag("w:document", &doc_attrs);
    let background = shell
        .background
        .map(super::SolidBackground::xml)
        .unwrap_or_default();
    let has_fixed_zones = shell.slot_meta.kind != TemplateSlotKind::StyleOnly
        || !shell.prefix_xml.is_empty()
        || !shell.suffix_xml.is_empty();
    let body_inner = if has_fixed_zones {
        let sdt_para = if shell.slot_had_inline_sect_pr && !shell.suffix_xml.is_empty() {
            format!(
                "<w:p><w:pPr>{}</w:pPr><w:r><w:t>{{{{body}}}}</w:t></w:r></w:p>",
                shell.slot_sect_pr_xml
            )
        } else {
            "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>".to_string()
        };
        format!(
            "{}<w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent>{sdt_para}</w:sdtContent></w:sdt>{}{}",
            shell.prefix_xml, shell.suffix_xml, shell.sect_pr_xml
        )
    } else {
        format!("<w:p/>{}", shell.sect_pr_xml)
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{doc_open}{background}{body_open}{body_inner}</w:body></w:document>"
    )
}

pub(super) fn assemble_dotx_zip_entries(
    shell: &SanitizedDotxShell,
    meta: &DotxMetadata,
) -> Result<BTreeMap<String, (Vec<u8>, CompressionMethod)>, String> {
    validate_template_id(&meta.template_id)?;
    super::native_toc::validate_styles(meta.slot_meta.as_ref(), shell.styles_xml.as_deref())?;
    super::native_toc::validate_anchor(shell, meta.slot_meta.as_ref())?;
    let custom_parts =
        build_custom_xml_parts_with_inherited_id(meta, shell.existing_item_id.as_deref())?;
    let item_xml = custom_parts.item_xml;
    let item_props_xml = custom_parts.item_props_xml;
    let item_rels_xml = custom_parts.item_rels_xml;
    let scrubbed_foreign = retain_scanned_field_custom_props(
        &shell.doc_props_custom.foreign_props,
        meta.fields.as_deref().unwrap_or(&shell.fields),
    );
    let custom_props_xml = build_doc_props_custom_xml(
        &scrubbed_foreign,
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

    let doc_xml = shell_document_xml(shell);
    entries.insert(
        "word/document.xml".to_string(),
        (doc_xml.into_bytes(), CompressionMethod::Deflated),
    );

    let doc_rels = canonicalize_shell_doc_rels(
        &shell.doc_rels,
        shell.styles_xml.is_some(),
        shell.numbering_xml.is_some(),
        shell.settings_xml.is_some(),
        shell.font_table_xml.is_some(),
        shell.theme_entries.keys().map(String::as_str),
    );
    if let Some(ref xml) = shell.styles_xml {
        entries.insert(
            "word/styles.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/styles.xml".to_string(), CT_STYLES.to_string()));
    }
    if let Some(ref xml) = shell.numbering_xml {
        entries.insert(
            "word/numbering.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/numbering.xml".to_string(), CT_NUMBERING.to_string()));
    }
    if let Some(ref xml) = shell.settings_xml {
        entries.insert(
            "word/settings.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/settings.xml".to_string(), CT_SETTINGS.to_string()));
    }
    if let Some(ref xml) = shell.font_table_xml {
        entries.insert(
            "word/fontTable.xml".to_string(),
            (xml.as_bytes().to_vec(), CompressionMethod::Deflated),
        );
        overrides.push(("/word/fontTable.xml".to_string(), CT_FONT_TABLE.to_string()));
    }
    for (path, bytes) in &shell.theme_entries {
        entries.insert(path.clone(), (bytes.clone(), CompressionMethod::Deflated));
        overrides.push((format!("/{path}"), CT_THEME.to_string()));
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

    let mut used_rids: HashSet<String> = doc_rels.iter().map(|r| r.id.clone()).collect();
    let mut doc_rels = doc_rels;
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

    Ok(entries)
}

pub fn write_sanitized_dotx_bytes(
    shell: &SanitizedDotxShell,
    meta: &DotxMetadata,
) -> Result<Vec<u8>, String> {
    let entries = assemble_dotx_zip_entries(shell, meta)?;
    write_dotx_zip(&entries)
}

pub fn build_builtin_dotx_from_parts_with_payload(
    seed: BuiltinShellSeed,
    source_kind: &str,
    double_numbering: Option<DoubleNumberingReport>,
    skeleton: Option<crate::models::TemplateSkeleton>,
    snippets: Option<Vec<crate::models::TemplateSnippet>>,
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

    let slot_meta = TemplateSlotMeta {
        kind: TemplateSlotKind::StyleOnly,
        source_selection: None,
        native_toc: None,
        prefix_flow: None,
        suffix_flow: None,
        has_prefix: false,
        has_suffix: false,
        slot_section_index: 0,
    };
    let mut shell = SanitizedDotxShell {
        doc_root_attrs: vec![
            ("xmlns:w".to_string(), W_NS.to_string()),
            ("xmlns:r".to_string(), R_NS.to_string()),
        ],
        body_attrs: Vec::new(),
        background: None,
        prefix_xml: String::new(),
        suffix_xml: String::new(),
        slot_sect_pr_xml: seed.sect_pr_xml.clone(),
        sect_pr_xml: seed.sect_pr_xml,
        slot_had_inline_sect_pr: false,
        slot_meta: slot_meta.clone(),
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
        existing_item_id: None,
        fields: Vec::new(),
        diagnostics: Vec::new(),
        warnings: Vec::new(),
    };
    shell.doc_rels = canonicalize_shell_doc_rels(
        &shell.doc_rels,
        shell.styles_xml.is_some(),
        shell.numbering_xml.is_some(),
        shell.settings_xml.is_some(),
        shell.font_table_xml.is_some(),
        shell.theme_entries.keys().map(String::as_str),
    );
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
            ..Default::default()
        },
        fonts: shell.fonts.clone(),
        double_numbering,
        slot_meta: Some(slot_meta),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton,
        snippets,
    };
    write_sanitized_dotx_bytes(&shell, &meta)
}

pub fn build_builtin_dotx_from_parts(
    seed: BuiltinShellSeed,
    source_kind: &str,
    double_numbering: Option<DoubleNumberingReport>,
) -> Result<Vec<u8>, String> {
    build_builtin_dotx_from_parts_with_payload(seed, source_kind, double_numbering, None, None)
}

impl SanitizedDotxShell {
    // The physical slot in a saved package is a body tag. The original
    // selection belongs to metadata, and only survives while the shell matches.
    pub(crate) fn managed_slot_meta(&self) -> &TemplateSlotMeta {
        if let Some(meta) = &self.existing_meta {
            if let Some(slot) = &meta.slot_meta {
                if self.slot_meta.kind == TemplateSlotKind::BodyTag
                    && slot.kind == TemplateSlotKind::UserSelectedRange
                    && meta.shell_hash == compute_shell_hash(self)
                {
                    return slot;
                }
            }
        }
        &self.slot_meta
    }
}

fn dotx_entry_from_shell(
    shell: &SanitizedDotxShell,
    missing_meta_err: &str,
    template_revision: String,
) -> Result<DotxTemplateEntry, String> {
    let live_hash = compute_shell_hash(shell);
    let Some(meta) = shell.existing_meta.clone() else {
        return Err(missing_meta_err.to_string());
    };
    validate_template_id(&meta.template_id)?;
    let drifted = !meta.shell_hash.is_empty() && meta.shell_hash != live_hash;
    let live_fields = if shell.fields.is_empty() {
        None
    } else {
        Some(shell.fields.clone())
    };
    let live_diags = if shell.diagnostics.is_empty() {
        None
    } else {
        Some(shell.diagnostics.clone())
    };
    Ok(DotxTemplateEntry {
        example_count: None,
        writing_policy: None,
        id: meta.template_id,
        name: meta.profile.name.clone(),
        description: meta.profile.description.clone(),
        category: meta.profile.category.clone(),
        shell_hash: live_hash,
        template_revision: Some(template_revision),
        source_kind: if drifted && meta.source_kind == "ods_migrated" {
            "external_dotx".to_string()
        } else {
            meta.source_kind
        },
        profile: meta.profile,
        role_map: meta.role_map,
        fonts: if meta.fonts.is_empty() {
            shell.fonts.clone()
        } else {
            meta.fonts
        },
        warnings: shell.warnings.clone(),
        double_numbering: meta.double_numbering,
        shell_refreshed: if drifted { Some(true) } else { None },
        slot_meta: if !drifted {
            meta.slot_meta.or_else(|| Some(shell.slot_meta.clone()))
        } else {
            Some(shell.slot_meta.clone())
        },
        fields: if !drifted {
            meta.fields.or(live_fields)
        } else {
            live_fields
        },
        diagnostics: if !drifted {
            meta.diagnostics.or(live_diags)
        } else {
            live_diags
        },
        skeleton: meta.skeleton,
        snippets: meta.snippets,
    })
}

pub fn validate_template_dotx_bytes(bytes: &[u8]) -> Result<(), String> {
    if (bytes.len() as u64) > MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：模板包体积超过 8 MiB 上限".to_string());
    }
    let shell = sanitize_dotx_bytes(bytes)?;
    super::authoring::check_writing(bytes, &shell)?;
    let Some(ref meta) = shell.existing_meta else {
        return Err("无效的 .odtpl / .dotx 模板：缺少 OneDoc 受管 customXml 元数据".to_string());
    };
    validate_template_id(&meta.template_id)?;
    Ok(())
}

pub fn validate_managed_odtpl_bytes(
    bytes: &[u8],
) -> Result<(SanitizedDotxShell, DotxTemplateEntry), String> {
    if (bytes.len() as u64) > MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：导入 .odtpl 模板文件超过 8 MiB 上限".to_string());
    }
    let shell = sanitize_dotx_bytes(bytes)?;
    super::authoring::check_writing(bytes, &shell)?;
    let entry = dotx_entry_from_shell(
        &shell,
        "该文件缺少 OneDoc 受管模板元数据；若这是普通 Word 文档或母版，请使用「从 Word 制作模板」导入",
        compute_template_revision(bytes),
    )?;
    Ok((shell, entry))
}

pub fn read_dotx_entry_from_bytes(bytes: &[u8]) -> Result<DotxTemplateEntry, String> {
    let shell = sanitize_dotx_bytes(bytes)?;
    super::authoring::check_writing(bytes, &shell)?;
    dotx_entry_from_shell(
        &shell,
        "模板包缺少 urn:onedoc:template 元数据，需要重新导入分析",
        compute_template_revision(bytes),
    )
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
    if let Some(old) = load_dotx_bytes(templates_dir, template_id)? {
        if super::authoring::is_master(&old)? {
            return Err("不能用旧版母版替换可编辑模板".into());
        }
    }
    atomic_write(&target, bytes)
}

pub fn delete_dotx_template(
    templates_dir: &Path,
    template_id: &str,
    expected_revision: &str,
) -> Result<bool, String> {
    with_template_write_lock(template_id, || {
        if expected_revision.trim().is_empty() {
            return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        let bytes = verify_disk_template_cas(templates_dir, template_id, Some(expected_revision))?
            .ok_or(TEMPLATE_CAS_CONFLICT_MSG)?;
        super::authoring::verify_removal(templates_dir, template_id, expected_revision, &bytes)?;
        let target = templates_dir.join(format!("{template_id}.dotx"));
        fs::remove_file(&target).map_err(|e| format!("删除 .dotx 模板文件失败: {e}"))?;
        Ok(true)
    })
}

/// Shared L1 helper resolving the active sanitized `.dotx` NativeShell archive bytes
/// using embedded `.od` priority first and optional library fallback.
pub fn resolve_native_shell_bytes<F>(
    templates_dir: Option<&Path>,
    style_id: &str,
    native_template_id: Option<&str>,
    load_od_dotx: F,
) -> Result<Option<Vec<u8>>, String>
where
    F: FnOnce() -> Option<Vec<u8>>,
{
    super::snapshot_pin::resolve_native_shell_bytes_pinned(
        templates_dir,
        style_id,
        native_template_id,
        None,
        || Ok(load_od_dotx()),
    )
}
