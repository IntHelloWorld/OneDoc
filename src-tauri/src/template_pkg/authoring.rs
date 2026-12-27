//! An authoring master is a different package from the legacy writing snapshot.
//! Rebuild the latter through the v2 sanitizer and compare the entire part
//! inventory before trusting any master. Never feed v3 metadata to a v2 writer.
use super::package::{assemble_dotx_zip_entries, serialize_dotx_zip_entries};
use super::sanitizer::dotx_zip_limits;
use super::xml_meta::{build_custom_xml_parts, build_doc_props_custom_xml};
use super::{
    compute_template_revision, validate_custom_xml_extension_size, validate_managed_odtpl_bytes,
    validate_template_id, SanitizedDotxShell, MAX_DOTX_ARCHIVE_BYTES, ONEDOC_META_VERSION,
    ONEDOC_TEMPLATE_NS,
};
use crate::common::crypto::sha256_hex;
use crate::common::image::{asset_bytes_to_data_uri, decode_data_uri_image, sniff_image_format};
use crate::common::xml::escape_xml_text;
use crate::common::zip_guard::read_archive_ordered_entries_safely;
use crate::models::{
    validate_paragraph_artwork, DocBlock, DotxMetadata, DotxTemplateEntry, StudioFieldForm,
    TemplateSlotKind, TextRun,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive};

pub(crate) mod examples;
pub(crate) mod multi_body;
pub(super) mod native_slot;
pub(crate) use native_slot::{native_slot, regions, CheckedNativeSpans};
#[path = "authoring_stories.rs"]
mod stories;
#[path = "writing.rs"]
pub(crate) mod writing;

pub(crate) struct DirectSource {
    shell: SanitizedDotxShell,
    sections: super::direct_sections::DirectSections,
}

impl DirectSource {
    pub(crate) fn open(bytes: &[u8]) -> Result<Self, String> {
        stories::prepare(bytes)
    }

    pub(crate) fn shell(&self) -> &SanitizedDotxShell {
        &self.shell
    }

    /// The current detached shell stores one section. Never drop an inline
    /// carrier, even if a body converter groups it into another object.
    pub(crate) fn into_single_section(self) -> Result<SanitizedDotxShell, String> {
        if let Some((child, _)) = self.sections.inline.first() {
            return Err(format!("暂不能无损保存正文第 {child} 项的原稿分节版式"));
        }
        Ok(self.shell)
    }
}

pub(crate) const MASTER: &str = "direct_master";
pub(crate) const WRITING: &str = "direct_writing";
const NS: &str = "urn:onedoc:template:v3";
const HEADER: &str = r#"<?xml version="1.0" encoding="UTF-8"?><onedocTemplate xmlns="urn:onedoc:template:v3" metaVersion="3" purpose="authoring"><masterJson>"#;
const FOOTER: &str = "</masterJson></onedocTemplate>";
const ITEM: &str = "customXml/item1.xml";
const PROPS: &str = "customXml/itemProps1.xml";
const RELS: &str = "customXml/_rels/item1.xml.rels";
const CUSTOM: &str = "docProps/custom.xml";
const TYPES: &str = "[Content_Types].xml";
const MEDIA: &str = "customXml/media/";
type Parts = BTreeMap<String, (Vec<u8>, CompressionMethod)>;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Master {
    metadata: DotxMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    native_slot_version: Option<u8>,
    ordinary_blocks: Vec<DocBlock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    example_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protection: Option<writing::Protection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    form: Option<StudioFieldForm>,
}

pub(crate) struct OpenMaster {
    pub entry: DotxTemplateEntry,
    pub blocks: Vec<DocBlock>,
    pub example_ids: Vec<String>,
    pub shell: SanitizedDotxShell,
    pub writing_bytes: Vec<u8>,
    pub protection: Option<writing::Protection>,
    pub form: Option<StudioFieldForm>,
}

fn strip_author_reports(meta: &mut DotxMetadata) -> Result<(), String> {
    // Numbering decisions and explicit zero indents are live layout.
    // Inspection reports and example headings are author data.
    meta.diagnostics = None;
    if let Some(report) = &mut meta.double_numbering {
        if !matches!(
            report.recommended_choice.as_str(),
            "none" | "native" | "suppress"
        ) {
            return Err("模板标题编号策略无效".into());
        }
        report.summary.clear();
        report.severity = None;
        report.sample_actual_combined_preview = None;
        report.sample_expected_heading = None;
        for hit in &mut report.affected_roles {
            hit.sample_format = None;
            hit.expected_heading = None;
            hit.actual_combined_preview = None;
            hit.severity = None;
        }
    }
    Ok(())
}

pub(crate) fn writing_blocks(mut blocks: Vec<DocBlock>) -> Vec<DocBlock> {
    if blocks.is_empty() {
        blocks.push(DocBlock::Paragraph {
            id: String::new(),
            runs: vec![TextRun::plain("")],
            indent: None,
            align: None,
            layout_ref: None,
            artwork: None,
        });
    }
    for block in &mut blocks {
        *block.id_mut() = format!("b-{}", Uuid::new_v4().simple());
    }
    blocks
}

fn validate_content(master: &Master) -> Result<(), String> {
    let meta = &master.metadata;
    let blocks = &master.ordinary_blocks;
    validate_template_id(&meta.template_id)?;
    if meta.template_id != meta.profile.id
        || meta.meta_version != 3
        || meta.source_kind != MASTER
        || meta.fields.is_some()
        || meta.skeleton.is_some()
        || meta.snippets.is_some()
        || meta.custom_xml_item_id.is_some()
    {
        return Err("直接制模元数据不完整或包含尚未支持的权限".into());
    }
    match (
        meta.slot_meta.as_ref().map(|slot| slot.kind),
        master.native_slot_version,
    ) {
        (Some(TemplateSlotKind::StyleOnly), None) => {}
        (Some(TemplateSlotKind::BodyTag), Some(native_slot::VERSION))
            if meta.role_map == crate::models::DotxRoleMap::default()
                && master.protection.is_none()
                && master.form.is_none()
                && master.example_ids.is_empty()
                && !blocks.is_empty()
                && !blocks
                    .iter()
                    .any(|b| matches!(b, DocBlock::SectionBreak { .. })) => {}
        _ => return Err("原生固定区与模板版本、正文或权限不匹配".into()),
    }
    validate_blocks(blocks)?;
    meta.profile.validate_layout_references(blocks)
}

fn validate_blocks(blocks: &[DocBlock]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for block in blocks {
        if block.has_field_refs() {
            return Err("母版原文不能包含写作文档专用的填写标记".into());
        }
        let id = block.id();
        if id.is_empty()
            || id.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') != id
            || id.len() > 128
            || !ids.insert(id)
        {
            return Err("模板内容标识无效或重复".into());
        }
        // ODXML normalizes heading and contents levels on write. Reject
        // unrepresentable source data before the first serialization.
        if let DocBlock::Heading { level, .. }
        | DocBlock::Toc {
            max_level: Some(level),
            ..
        } = block
        {
            if !(1..=4).contains(level) {
                return Err("模板标题和目录层级必须在 1 到 4 之间".into());
            }
        }
        block.validate_picture_layout()?;
        block.validate_table_grid()?;
    }
    validate_paragraph_artwork(blocks)
}

fn xml_part(parts: &mut Parts, name: &str, bytes: Vec<u8>) {
    parts.insert(name.to_string(), (bytes, CompressionMethod::Deflated));
}

fn xml<'a>(parts: &'a Parts, name: &str) -> Result<&'a str, String> {
    std::str::from_utf8(
        &parts
            .get(name)
            .ok_or_else(|| format!("直接制模缺少 {name}"))?
            .0,
    )
    .map_err(|_| format!("直接制模部件不是 UTF-8：{name}"))
}

fn write_parts(
    shell: &SanitizedDotxShell,
    writing: &DotxMetadata,
    blocks: Vec<DocBlock>,
    protection: Option<writing::Protection>,
    form: Option<StudioFieldForm>,
    example_ids: Vec<String>,
) -> Result<Parts, String> {
    stories::validate(shell)?;
    if !shell.fields.is_empty()
        || writing.slot_meta.as_ref() != Some(&shell.slot_meta)
        || writing.source_kind != WRITING
        || writing.meta_version != ONEDOC_META_VERSION
        || writing.shell_hash != super::compute_shell_hash(shell)
    {
        return Err("直接制模的版式、填写项或母版绑定不匹配".into());
    }
    let mut master = Master {
        metadata: writing.clone(),
        native_slot_version: (shell.slot_meta.kind == TemplateSlotKind::BodyTag)
            .then_some(native_slot::VERSION),
        ordinary_blocks: blocks,
        example_ids,
        protection,
        form,
    };
    master.metadata.meta_version = 3;
    master.metadata.source_kind = MASTER.into();
    validate_content(&master)?;
    let meta = &master.metadata;
    if let Some(protection) = &master.protection {
        protection.validate(&master.ordinary_blocks)?;
    }
    if let Some(form) = &master.form {
        if master.protection.is_none()
            && master
                .ordinary_blocks
                .iter()
                .any(|b| matches!(b, DocBlock::SectionBreak { .. }))
        {
            return Err("填写项需要一个连续的正文区，请先处理分节符".into());
        }
        if let Some(protection) = &master.protection {
            let end = master.ordinary_blocks.len() - protection.suffix_ids.len();
            form.validate_with_body(
                &master.ordinary_blocks,
                &protection.editable_field_keys,
                protection.prefix_ids.len()..end,
            )?;
        } else {
            form.validate(&master.ordinary_blocks, &[])?;
        }
    }
    examples::validate(
        &master.ordinary_blocks,
        &master.example_ids,
        master.protection.as_ref(),
        master.form.as_ref(),
    )?;
    let mut parts = assemble_dotx_zip_entries(shell, writing)?;
    pack_media(&mut parts, master.ordinary_blocks.iter_mut())?;
    let props = xml(&parts, PROPS)?.replace(ONEDOC_TEMPLATE_NS, NS);
    xml_part(&mut parts, PROPS, props.into_bytes());
    xml_part(
        &mut parts,
        CUSTOM,
        build_doc_props_custom_xml(&[], &meta.template_id, &meta.shell_hash, 3)?,
    );
    let json = serde_json::to_string(&master).map_err(|e| format!("序列化可编辑模板失败：{e}"))?;
    let item = format!("{HEADER}{}{FOOTER}", escape_xml_text(&json)).into_bytes();
    validate_custom_xml_extension_size(&item)?;
    xml_part(&mut parts, ITEM, item);
    Ok(parts)
}

fn pack_media<'a>(
    parts: &mut Parts,
    blocks: impl Iterator<Item = &'a mut DocBlock>,
) -> Result<(), String> {
    let mut types = String::new();
    let mut rels = String::new();
    for block in blocks {
        if let DocBlock::Image { id, src, .. } = block {
            if !src.starts_with("data:image/") {
                return Err(format!("模板图片 {id} 缺少有效内嵌资源"));
            }
            let (bytes, ext, mime) = decode_data_uri_image(src)?;
            if sniff_image_format(&bytes) != Some((ext, mime))
                || !src.starts_with(&format!("data:{mime};base64,"))
            {
                return Err(format!("模板图片 {id} 类型与内容不符"));
            }
            let hash = sha256_hex(&bytes);
            *src = format!("media/{hash}.{ext}");
            let part = format!("customXml/{src}");
            if parts.contains_key(&part) {
                continue;
            }
            types.push_str(&format!(
                r#"<Override PartName="/{part}" ContentType="{mime}"/>"#
            ));
            rels.push_str(&format!(r#"<Relationship Id="image{hash}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{src}"/>"#));
            parts.insert(part, (bytes, CompressionMethod::Stored));
        }
    }
    let content_types = xml(parts, TYPES)?.replace("</Types>", &format!("{types}</Types>"));
    let relationships =
        xml(parts, RELS)?.replace("</Relationships>", &format!("{rels}</Relationships>"));
    xml_part(parts, TYPES, content_types.into_bytes());
    xml_part(parts, RELS, relationships.into_bytes());
    Ok(())
}

#[cfg(test)]
pub(crate) fn encode(
    writing_bytes: &[u8],
    blocks: Vec<DocBlock>,
    protection: Option<writing::Protection>,
    form: Option<StudioFieldForm>,
) -> Result<Vec<u8>, String> {
    encode_master(writing_bytes, blocks, protection, form, vec![])
}

pub(crate) fn encode_master(
    writing_bytes: &[u8],
    blocks: Vec<DocBlock>,
    protection: Option<writing::Protection>,
    form: Option<StudioFieldForm>,
    example_ids: Vec<String>,
) -> Result<Vec<u8>, String> {
    let mut shell = super::sanitize_dotx_bytes(writing_bytes)?;
    if shell.slot_meta.kind == TemplateSlotKind::BodyTag {
        check_writing(writing_bytes, &shell)?;
    }
    let mut meta = shell.existing_meta.take().ok_or("缺少写作版式")?;
    strip_author_reports(&mut meta)?;
    shell.existing_item_id = None;
    let parts = write_parts(&shell, &meta, blocks, protection, form, example_ids)?;
    serialize_dotx_zip_entries(&parts, true)
}

fn read_parts(bytes: &[u8]) -> Result<Parts, String> {
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err("直接制模文件超过 8 MiB 限制".into());
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("模板包损坏：{e}"))?;
    let mut parts = Parts::new();
    for entry in read_archive_ordered_entries_safely(&mut zip, ".odtpl", dotx_zip_limits())? {
        if entry.is_dir
            || parts
                .insert(entry.name, (entry.bytes, entry.compression))
                .is_some()
        {
            return Err("直接制模文件包含目录或重复条目".into());
        }
    }
    Ok(parts)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum MasterKind {
    Direct,
    MultiBody,
}

/// Detection only decides which decoder to use. The legacy decoder still
/// rejects unsupported managed namespaces anywhere in the package.
pub(crate) fn master_kind(bytes: &[u8]) -> Result<Option<MasterKind>, String> {
    use crate::common::zip_guard::read_archive_entries_safely;
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("模板包损坏：{e}"))?;
    let parts = read_archive_entries_safely(&mut zip, ".odtpl", dotx_zip_limits(), |p| p == ITEM)?;
    Ok(parts.get(ITEM).and_then(|item| {
        if item.starts_with(HEADER.as_bytes()) {
            Some(MasterKind::Direct)
        } else if multi_body::has_master_header(item) {
            Some(MasterKind::MultiBody)
        } else {
            None
        }
    }))
}

pub(crate) fn is_master(bytes: &[u8]) -> Result<bool, String> {
    Ok(master_kind(bytes)?.is_some())
}

/// Legacy library lookup never grants access to a v4 master from bytes
/// alone. Desktop consumers must also check the private authoring pin.
pub(crate) fn library_entry(bytes: &[u8]) -> Result<DotxTemplateEntry, String> {
    if is_master(bytes)? {
        Ok(open(bytes)?.entry)
    } else {
        super::read_dotx_entry_from_bytes(bytes)
    }
}

pub(super) fn verify_removal(
    dir: &std::path::Path,
    id: &str,
    revision: &str,
    bytes: &[u8],
) -> Result<(), String> {
    if master_kind(bytes)? == Some(MasterKind::MultiBody) {
        multi_body::library::open(dir, id, revision)?;
    } else if library_entry(bytes)?.id != id {
        return Err(super::TEMPLATE_CAS_CONFLICT_MSG.into());
    }
    Ok(())
}

fn verify_parts(parts: &Parts, checked: &Parts) -> Result<(), String> {
    if parts.len() != checked.len() {
        return Err("模板部件清单与有效内容不一致".into());
    }
    for (path, (data, _)) in checked {
        if parts.get(path).is_none_or(|(actual, _)| actual != data) {
            return Err(format!("模板部件 {path} 与有效内容不一致"));
        }
    }
    Ok(())
}

// Only freshly projected writing snapshots have this purpose. Legacy
// templates still use their existing import and external-edit policy.
pub(super) fn check_writing(bytes: &[u8], shell: &SanitizedDotxShell) -> Result<(), String> {
    let Some(meta) = shell
        .existing_meta
        .as_ref()
        .filter(|m| m.source_kind == WRITING)
    else {
        return Ok(());
    };
    if meta.meta_version != ONEDOC_META_VERSION
        || (shell.slot_meta.kind == TemplateSlotKind::BodyTag
            && meta.role_map != crate::models::DotxRoleMap::default())
        || meta.profile.id != meta.template_id
        || meta.shell_hash != super::compute_shell_hash(shell)
        || !shell.fields.is_empty()
        || meta.fields.is_some()
        || meta.skeleton.is_some()
        || meta.snippets.is_some()
        || meta.slot_meta.as_ref() != Some(&shell.slot_meta)
        || !matches!(
            shell.slot_meta.kind,
            TemplateSlotKind::StyleOnly | TemplateSlotKind::BodyTag
        )
    {
        return Err("内嵌写作版式与可编辑模板的投影不一致".into());
    }
    stories::validate(shell)?;
    let mut checked = assemble_dotx_zip_entries(shell, meta)?;
    // A newly derived item ID is stored in itemProps only. Numbering edits
    // may also serialize that same ID inside the metadata.
    if shell.existing_item_id.as_deref()
        != Some(super::derive_custom_xml_item_id(&meta.template_id).as_str())
    {
        return Err("写作版式标识与模板不一致".into());
    }
    xml_part(&mut checked, ITEM, build_custom_xml_parts(meta)?.item_xml);
    verify_parts(&read_parts(bytes)?, &checked)
}

pub(crate) fn open(bytes: &[u8]) -> Result<OpenMaster, String> {
    let parts = read_parts(bytes)?;
    let item = xml(&parts, ITEM)?;
    validate_custom_xml_extension_size(item.as_bytes())?;
    let raw = item
        .strip_prefix(HEADER)
        .and_then(|s| s.strip_suffix(FOOTER))
        .ok_or("需要完整的 v3 可编辑模板和 authoring 用途")?;
    let text = quick_xml::escape::unescape(raw).map_err(|e| format!("模板 XML 无效：{e}"))?;
    let master: Master = serde_json::from_str(&text).map_err(|e| format!("模板内容无效：{e}"))?;
    validate_content(&master)?;
    let Master {
        mut metadata,
        native_slot_version: _,
        mut ordinary_blocks,
        example_ids,
        protection,
        form,
    } = master;
    unpack_media(
        &parts,
        ordinary_blocks.iter_mut(),
        super::MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
    )?;

    // The provisional v2 package is read only by the sanitizer. Rebuilding it
    // from the resulting allowlist strips all private parts and stale metadata.
    metadata.meta_version = ONEDOC_META_VERSION;
    metadata.source_kind = WRITING.into();
    let shell = recover_shell(&parts, &metadata)?;
    let checked = write_parts(
        &shell,
        &metadata,
        ordinary_blocks.clone(),
        protection.clone(),
        form.clone(),
        example_ids.clone(),
    )?;
    verify_parts(&parts, &checked)?;
    // Verify older masters byte for byte before discarding historical
    // source diagnostics from both library entries and writing snapshots.
    strip_author_reports(&mut metadata)?;

    let writing_bytes = super::write_sanitized_dotx_bytes(&shell, &metadata)?;
    let (shell, mut entry) = validate_managed_odtpl_bytes(&writing_bytes)?;
    if entry.shell_refreshed == Some(true) || entry.source_kind != WRITING {
        return Err("写作版式未通过旧版读取校验".into());
    }
    entry.source_kind = MASTER.into();
    entry.example_count = (!example_ids.is_empty()).then_some(example_ids.len());
    entry.template_revision = Some(compute_template_revision(bytes));
    Ok(OpenMaster {
        entry,
        blocks: ordinary_blocks,
        example_ids,
        shell,
        writing_bytes,
        protection,
        form,
    })
}

fn unpack_media<'a>(
    parts: &Parts,
    blocks: impl Iterator<Item = &'a mut DocBlock>,
    limit: u64,
) -> Result<(), String> {
    let mut expanded_size = 0u64;
    for block in blocks {
        if let DocBlock::Image { id, src, .. } = block {
            let (image, _) = parts
                .get(&format!("customXml/{src}"))
                .ok_or_else(|| format!("模板图片 {id} 缺少内部资源"))?;
            expanded_size = expanded_size.saturating_add(image.len() as u64);
            if expanded_size > limit || sniff_image_format(image).is_none() {
                return Err(format!("模板图片 {id} 格式无效或展开超过总大小限制"));
            }
            *src = asset_bytes_to_data_uri(src, image);
        }
    }
    Ok(())
}

fn recover_shell(parts: &Parts, metadata: &DotxMetadata) -> Result<SanitizedDotxShell, String> {
    let legacy = build_custom_xml_parts(metadata)?;
    let mut provisional = parts.clone();
    provisional.retain(|name, _| !name.starts_with(MEDIA));
    xml_part(&mut provisional, ITEM, legacy.item_xml);
    xml_part(&mut provisional, PROPS, legacy.item_props_xml);
    xml_part(&mut provisional, RELS, legacy.item_rels_xml);
    xml_part(
        &mut provisional,
        CUSTOM,
        build_doc_props_custom_xml(
            &[],
            &metadata.template_id,
            &metadata.shell_hash,
            ONEDOC_META_VERSION,
        )?,
    );
    let mut shell = super::sanitize_dotx_bytes(&serialize_dotx_zip_entries(&provisional, true)?)?;
    shell.existing_item_id = None;
    Ok(shell)
}
