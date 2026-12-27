use super::assets::{
    collect_and_rewrite_doc_assets, load_od_assets_map, read_archive_entries_safely,
    validate_zip_entries_for_write,
};
use super::protection::{self, Checked, LOCKED};
use super::xml_parser::od_xml_to_document;
use super::xml_writer::try_document_to_od_xml;
use super::{OD_FORMAT, OD_SCHEMA_VERSION};
use crate::common::crypto::current_iso_utc;
use crate::common::fs_io::write_exclusive_new_file;
use crate::common::image::asset_bytes_to_data_uri;
use crate::common::text::runs_plain_text;
use crate::models::{
    DocBlock, DocDocument, OdManifest, OdPackagePayload, OdSaveResult, StyleProfile,
};
use crate::style_store::{
    apply_style_overrides, atomic_write, compute_style_hash, resolve_layout_overrides,
    validate_style_profile,
};
use crate::template_pkg::{read_dotx_entry_from_bytes, validate_template_dotx_bytes};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

pub fn read_od_file(path: &Path) -> Result<OdPackagePayload, String> {
    Ok(read_checked(path)?.payload)
}

pub(crate) fn read_checked(path: &Path) -> Result<Checked, String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let disk_revision = super::revision::fingerprint(&mut file)?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = super::assets::read_all(&mut archive)?;
    decode(entries, path, disk_revision)
}

pub(super) fn decode(
    mut entries: BTreeMap<String, Vec<u8>>,
    path: &Path,
    disk_revision: String,
) -> Result<Checked, String> {
    let manifest_bytes = entries
        .get("manifest.json")
        .ok_or_else(|| "无效的 .od 文件：缺少 manifest.json".to_string())?;
    let manifest = super::legacy_guard::manifest(manifest_bytes)?;
    let protected = protection::is_protected(&manifest)?;
    let native_slot = protection::requires_native_slot(&manifest);
    let embedded = entries.remove("template.dotx");
    let (native_template, compiler_shell, bindings) = if protected && !native_slot {
        let writing =
            crate::template_pkg::authoring::writing::open(embedded.as_deref().ok_or(LOCKED)?)?;
        (
            Some(writing.entry),
            Some(writing.shell_bytes),
            Some(writing.bindings),
        )
    } else {
        (
            embedded
                .as_deref()
                .map(read_dotx_entry_from_bytes)
                .transpose()?,
            None,
            None,
        )
    };
    if native_slot
        != native_template
            .as_ref()
            .is_some_and(protection::native_slot)
    {
        return Err(LOCKED.into());
    }
    if native_template.as_ref().is_some_and(|entry| {
        entry.source_kind == crate::template_pkg::authoring::WRITING
            && entry.id != manifest.template_id
    }) {
        return Err("内嵌写作版式与文档标识不符".into());
    }

    let style_bytes = entries
        .get("style.json")
        .ok_or_else(|| "无效的 .od 文件：缺少 style.json".to_string())?;
    let template_snapshot: StyleProfile =
        serde_json::from_slice(style_bytes).map_err(|e| format!("解析 style.json 失败: {e}"))?;

    let doc_overrides: BTreeMap<String, serde_json::Value> = match entries.get("overrides.json") {
        Some(bytes) => {
            serde_json::from_slice(bytes).map_err(|e| format!("解析 overrides.json 失败: {e}"))?
        }
        None => BTreeMap::new(),
    };

    let doc_xml_bytes = entries
        .get("doc.xml")
        .ok_or_else(|| "无效的 .od 文件：缺少 doc.xml".to_string())?;
    let doc_xml = std::str::from_utf8(doc_xml_bytes)
        .map_err(|_| "无效的 .od 文件：doc.xml 不是合法 UTF-8".to_string())?
        .to_string();

    super::legacy_guard::check_legacy_xml(
        &doc_xml,
        super::protection::requires_row_hash(&manifest),
    )?;
    let (blocks, fields, mut warnings, parse_error) = match od_xml_to_document(&doc_xml) {
        Ok(parsed) => (
            parsed.blocks,
            (!parsed.fields.is_empty()).then_some(parsed.fields),
            parsed.warnings,
            None,
        ),
        Err(err) => (
            Vec::new(),
            None,
            vec![format!("doc.xml 解析失败（已回退为源码模式修复）: {err}")],
            Some(err),
        ),
    };

    if !protected && blocks.iter().any(DocBlock::has_field_refs) {
        return Err(LOCKED.into());
    }
    if let Err(err) = resolve_layout_overrides(&template_snapshot, &doc_overrides)
        .and_then(|profile| profile.validate_layout_references(&blocks))
    {
        warnings.push(format!("版式引用无效：{err}"));
    }
    if !doc_overrides.is_empty() {
        match apply_style_overrides(&template_snapshot, &doc_overrides) {
            Ok((_, override_warnings)) => warnings.extend(override_warnings),
            Err(err) => warnings.push(format!("样式覆写校验告警：{err}")),
        }
    }

    let mut assets = BTreeMap::new();
    for (name, bytes) in &entries {
        if name.starts_with("assets/") {
            assets.insert(name.clone(), asset_bytes_to_data_uri(name, bytes));
        }
    }

    let document = DocDocument {
        id: manifest.doc_id.clone(),
        title: manifest.title.clone(),
        style_profile_id: manifest.template_id.clone(),
        blocks,
        fields,
        updated_at: manifest.updated_at.clone(),
    };

    let mut payload = OdPackagePayload {
        disk_revision,
        path: path.to_string_lossy().to_string(),
        manifest,
        document,
        doc_xml,
        template_snapshot,
        doc_overrides,
        assets,
        warnings,
        error: parse_error,
        native_template,
    };
    if protected {
        protection::check_read(&mut payload, &entries, bindings.as_ref())?;
    }
    super::legacy_guard::reject_multi_body_ids(&payload.document.blocks)?;
    Ok(Checked {
        payload,
        embedded,
        compiler_shell,
    })
}

/// Controls how optional `template.dotx` is handled when saving an `.od` container.
#[derive(Clone, Copy)]
pub enum OdTemplateDotxWrite<'a> {
    InheritExisting,
    Clear,
    Embed(&'a [u8]),
    Protect(&'a [u8], &'a crate::models::WritingPolicy),
}

pub fn load_od_template_dotx(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let mut entries = read_archive_entries_safely(&mut archive, |name| name == "template.dotx")?;
    Ok(entries.remove("template.dotx"))
}

#[derive(Default)]
pub struct OdWriteOptions<'a> {
    pub existing_or_workspace_root: Option<&'a Path>,
    pub source_od_path: Option<&'a Path>,
    pub fallback_assets: Option<&'a BTreeMap<String, String>>,
    pub create_new: bool,
}

pub fn write_od_file(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    existing_or_workspace_root: Option<&Path>,
) -> Result<OdSaveResult, String> {
    write_od_file_with_options(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        &OdWriteOptions {
            existing_or_workspace_root,
            source_od_path: None,
            fallback_assets: None,
            create_new: false,
        },
    )
}

pub fn write_od_file_with_source(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    existing_or_workspace_root: Option<&Path>,
    source_od_path: Option<&Path>,
    fallback_assets: Option<&BTreeMap<String, String>>,
) -> Result<OdSaveResult, String> {
    write_od_file_with_options(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        &OdWriteOptions {
            existing_or_workspace_root,
            source_od_path,
            fallback_assets,
            create_new: false,
        },
    )
}

pub fn write_od_file_with_options(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    options: &OdWriteOptions<'_>,
) -> Result<OdSaveResult, String> {
    write_od_file_with_template(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        options,
        OdTemplateDotxWrite::InheritExisting,
    )
}

pub fn write_od_file_with_template(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    options: &OdWriteOptions<'_>,
    template_dotx: OdTemplateDotxWrite<'_>,
) -> Result<OdSaveResult, String> {
    let _lock = super::revision::WRITE_LOCK
        .lock()
        .map_err(|_| "文档写入锁不可用")?;
    let review = super::revision::Review::legacy(path, options)?;
    publish(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        options,
        template_dotx,
        review,
    )
}

/// Every editor write, including a Studio upgrade, must come from the
/// acknowledged revision. Separate destinations require exclusive creation.
pub(crate) fn write_reviewed_od(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    options: &OdWriteOptions<'_>,
    template_dotx: OdTemplateDotxWrite<'_>,
    expected_disk_revision: Option<&str>,
) -> Result<OdSaveResult, String> {
    let _lock = super::revision::WRITE_LOCK
        .lock()
        .map_err(|_| "文档写入锁不可用")?;
    let review = super::revision::Review::new(
        path,
        options.source_od_path,
        &doc.id,
        expected_disk_revision,
    )?;
    publish(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        options,
        template_dotx,
        review,
    )
}

fn publish(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    options: &OdWriteOptions<'_>,
    template_dotx: OdTemplateDotxWrite<'_>,
    review: super::revision::Review,
) -> Result<OdSaveResult, String> {
    super::legacy_guard::reject_multi_body_ids(&doc.blocks)?;
    let options = &OdWriteOptions {
        create_new: review.create_new(),
        ..*options
    };
    let existing_or_workspace_root = options.existing_or_workspace_root;
    let source_od_path = options.source_od_path;
    let fallback_assets = options.fallback_assets;

    if options.create_new && fs::symlink_metadata(path).is_ok() {
        return Err(format!(
            "[ALREADY_EXISTS] 文件已存在，拒绝覆盖: {}",
            path.display()
        ));
    }

    let guarded = review.protected.as_ref();
    if let Some(source) = guarded {
        if !matches!(template_dotx, OdTemplateDotxWrite::InheritExisting)
            || !doc_overrides.is_empty()
        {
            return Err(LOCKED.into());
        }
        source.validate_edit(doc, template_snapshot)?;
    }
    if let OdTemplateDotxWrite::Protect(_, policy) = template_dotx {
        if !options.create_new
            || source_od_path.is_some()
            || !doc_overrides.is_empty()
            || doc.style_profile_id != template_snapshot.id
        {
            return Err(LOCKED.into());
        }
        policy.validate_document(doc)?;
    }
    // Only the typed policy uses a v3 envelope. A native slot keeps its
    // original v2 shell and declares its own capability below.
    let typed = guarded.is_some_and(|c| c.compiler_shell.is_some())
        || matches!(template_dotx, OdTemplateDotxWrite::Protect(..));
    if !typed && doc.blocks.iter().any(DocBlock::has_field_refs) {
        return Err(LOCKED.into());
    }
    resolve_layout_overrides(template_snapshot, doc_overrides)?
        .validate_layout_references(&doc.blocks)?;
    // Ordinary style validation must not block saving user prose.
    // Collect warnings for the Style Studio UI.
    let mut warnings = Vec::new();
    if let Err(err) = validate_style_profile(template_snapshot) {
        warnings.push(format!("模板样式校验告警（正文已照常保存）: {err}"));
    }
    match apply_style_overrides(template_snapshot, doc_overrides) {
        Ok((_, override_warnings)) => warnings.extend(override_warnings),
        Err(err) => warnings.push(format!("文档样式覆写校验告警（正文已照常保存）: {err}")),
    }

    // Preserve existing assets from target .od and/or Save-As source .od for dedup & GC
    let mut existing_assets = if !options.create_new && path.is_file() {
        load_od_assets_map(path)?
    } else {
        HashMap::new()
    };
    if let Some(hint) = existing_or_workspace_root {
        if hint.is_file() {
            for (k, v) in load_od_assets_map(hint)? {
                existing_assets.entry(k).or_insert(v);
            }
        }
    }
    if let Some(src_od) = source_od_path {
        if src_od.is_file() && src_od != path {
            for (k, v) in load_od_assets_map(src_od)? {
                existing_assets.entry(k).or_insert(v);
            }
        }
    }

    let mut saved_doc = doc.clone();
    if saved_doc.updated_at.trim().is_empty() {
        saved_doc.updated_at = current_iso_utc();
    }
    saved_doc.style_profile_id = template_snapshot.id.clone();
    saved_doc.fields = saved_doc.fields.take().and_then(|raw_fields| {
        let mut normalized = BTreeMap::new();
        for (k, v) in raw_fields {
            let trimmed = k.trim();
            if !trimmed.is_empty() {
                normalized.insert(trimmed.to_string(), v);
            }
        }
        (!normalized.is_empty()).then_some(normalized)
    });

    let final_assets = collect_and_rewrite_doc_assets(
        &mut saved_doc,
        &existing_assets,
        fallback_assets,
        &mut warnings,
    )?;

    let assets_removed = existing_assets
        .keys()
        .filter(|k| !final_assets.contains_key(*k))
        .count();
    let assets_written = final_assets.len();

    let mut snapshot_norm = template_snapshot.clone();
    snapshot_norm.schema_version = Some(snapshot_norm.schema_version.unwrap_or(1).max(1));

    let mut manifest = OdManifest {
        required_capabilities: None,
        format: OD_FORMAT.to_string(),
        schema_version: OD_SCHEMA_VERSION,
        doc_id: saved_doc.id.clone(),
        title: saved_doc.title.clone(),
        template_id: snapshot_norm.id.clone(),
        template_name: snapshot_norm.name.clone(),
        template_hash: compute_style_hash(&snapshot_norm),
        updated_at: saved_doc.updated_at.clone(),
    };

    if typed {
        manifest.format = protection::FORMAT.into();
        let policy = match template_dotx {
            OdTemplateDotxWrite::Protect(_, policy) => policy,
            OdTemplateDotxWrite::InheritExisting => guarded
                .and_then(|c| c.payload.native_template.as_ref())
                .and_then(|t| t.writing_policy.as_ref())
                .ok_or(LOCKED)?,
            OdTemplateDotxWrite::Clear | OdTemplateDotxWrite::Embed(_) => return Err(LOCKED.into()),
        };
        manifest.required_capabilities = Some(protection::capabilities(policy));
    }
    let doc_xml = try_document_to_od_xml(&saved_doc.blocks, saved_doc.fields.as_ref())?;
    let mut style_json = serde_json::to_string_pretty(&snapshot_norm)
        .map_err(|e| format!("序列化 style.json 失败: {e}"))?;
    style_json.push('\n');
    let mut overrides_json = serde_json::to_string_pretty(doc_overrides)
        .map_err(|e| format!("序列化 overrides.json 失败: {e}"))?;
    overrides_json.push('\n');

    // Deterministic entry map (sorted lexicographically by path!)
    let mut zip_entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    for (name, bytes) in &final_assets {
        zip_entries.insert(name.clone(), (bytes.clone(), CompressionMethod::Deflated));
    }
    zip_entries.insert(
        "doc.xml".to_string(),
        (doc_xml.as_bytes().to_vec(), CompressionMethod::Stored),
    );
    zip_entries.insert(
        "overrides.json".to_string(),
        (overrides_json.into_bytes(), CompressionMethod::Stored),
    );
    zip_entries.insert(
        "style.json".to_string(),
        (style_json.into_bytes(), CompressionMethod::Stored),
    );

    let embedded_dotx_bytes: Option<Vec<u8>> = match template_dotx {
        OdTemplateDotxWrite::Clear => None,
        OdTemplateDotxWrite::Embed(raw) => {
            validate_template_dotx_bytes(raw)?;
            Some(raw.to_vec())
        }
        OdTemplateDotxWrite::Protect(shell, policy) => {
            Some(protection::seal(shell, policy, &saved_doc, &final_assets)?)
        }
        OdTemplateDotxWrite::InheritExisting if guarded.is_some() => {
            Some(guarded.and_then(|c| c.embedded.clone()).ok_or(LOCKED)?)
        }
        OdTemplateDotxWrite::InheritExisting => {
            let candidates = [
                if !options.create_new && path.is_file() {
                    Some(path)
                } else {
                    None
                },
                existing_or_workspace_root.filter(|p| p.is_file()),
                source_od_path.filter(|p| p.is_file() && *p != path),
            ];
            let mut found = None;
            for cand in candidates.into_iter().flatten() {
                if let Some(bytes) = load_od_template_dotx(cand)? {
                    if read_dotx_entry_from_bytes(&bytes)?.id == snapshot_norm.id {
                        found = Some(bytes);
                        break;
                    }
                }
            }
            found
        }
    };
    let mut writing_template = None;
    if let Some(dotx_bytes) = embedded_dotx_bytes {
        if !typed {
            let entry = read_dotx_entry_from_bytes(&dotx_bytes)?;
            if entry.source_kind == crate::template_pkg::authoring::WRITING {
                if entry.id != snapshot_norm.id {
                    return Err("内嵌写作版式与文档标识不符".into());
                }
                writing_template = Some(entry);
            }
        }
        zip_entries.insert(
            "template.dotx".to_string(),
            (dotx_bytes, CompressionMethod::Stored),
        );
    }

    let mut slot_revision = None;
    if let Some(entry) = writing_template
        .as_ref()
        .filter(|e| protection::native_slot(e))
    {
        manifest.format = protection::FORMAT.into();
        manifest.required_capabilities = Some(vec![protection::NATIVE_SLOT.into()]);
        slot_revision = Some(entry.template_revision.as_deref().ok_or(LOCKED)?);
    }
    let mut manifest_json = protection::manifest_json(&manifest, &saved_doc.blocks, slot_revision)?;
    manifest_json.push('\n');
    zip_entries.insert(
        "manifest.json".to_string(),
        (manifest_json.into_bytes(), CompressionMethod::Stored),
    );

    // Enforce the exact same archive entry count, per-entry 20 MiB, and total 64 MiB limits as read_od_file
    // BEFORE building the archive or modifying any target file on disk.
    validate_zip_entries_for_write(&zip_entries)?;

    let fixed_time =
        DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap_or_else(|_| DateTime::default());
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        for (entry_name, (bytes, method)) in &zip_entries {
            let opts = SimpleFileOptions::default()
                .compression_method(*method)
                .last_modified_time(fixed_time);
            zip.start_file(entry_name, opts)
                .map_err(|e| format!("写入 .od 条目 {entry_name} 失败: {e}"))?;
            zip.write_all(bytes)
                .map_err(|e| format!("写入 .od 数据 {entry_name} 失败: {e}"))?;
        }
        zip.finish()
            .map_err(|e| format!("封装 .od 压缩包失败: {e}"))?;
    }

    if typed || slot_revision.is_some() {
        if !warnings.is_empty() {
            return Err(LOCKED.into());
        }
        let mut archive =
            ZipArchive::new(Cursor::new(cursor.get_ref())).map_err(|e| e.to_string())?;
        let prospective = decode(super::assets::read_all(&mut archive)?, path, String::new())?;
        prospective.validate_edit(&saved_doc, &snapshot_norm)?;
        writing_template = prospective.payload.native_template;
    }
    review.recheck(&doc.id)?;
    if options.create_new {
        write_exclusive_new_file(path, cursor.get_ref())?;
    } else {
        atomic_write(path, cursor.get_ref())?;
    }

    let assets_data_uris = final_assets
        .iter()
        .map(|(k, v)| (k.clone(), asset_bytes_to_data_uri(k, v)))
        .collect();

    Ok(OdSaveResult {
        disk_revision: super::revision::fingerprint(&mut cursor)?,
        writing_template,
        path: path.to_string_lossy().to_string(),
        manifest,
        doc_xml,
        document: saved_doc,
        assets: assets_data_uris,
        assets_written,
        assets_removed,
        warnings,
    })
}

pub fn extract_od_plain_lines(path: &Path) -> Result<Vec<String>, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = read_archive_entries_safely(&mut archive, |name| {
        name == "doc.xml" || name == "manifest.json"
    })?;

    let doc_xml_bytes = entries
        .get("doc.xml")
        .ok_or_else(|| "无效的 .od 文件：缺少 doc.xml".to_string())?;
    let doc_xml = std::str::from_utf8(doc_xml_bytes)
        .map_err(|_| "无效的 .od 文件：doc.xml 不是合法 UTF-8".to_string())?;
    let mut blocks = od_xml_to_document(doc_xml)?.blocks;
    if blocks.iter().any(DocBlock::has_field_refs) {
        let checked = decode(super::assets::read_all(&mut archive)?, path, String::new())?;
        let mut doc = checked.payload.document;
        let form = checked
            .payload
            .native_template
            .as_ref()
            .and_then(|t| t.writing_policy.as_ref())
            .and_then(|p| p.form.as_ref())
            .ok_or(LOCKED)?;
        form.project(&mut doc)?;
        blocks = doc.blocks;
    }
    Ok(plain_lines(blocks))
}

pub(super) fn plain_lines(blocks: Vec<DocBlock>) -> Vec<String> {
    let mut lines = Vec::new();
    for block in blocks {
        match block {
            DocBlock::Title { text, .. } | DocBlock::Subtitle { text, .. } => {
                if !text.trim().is_empty() {
                    lines.push(text);
                }
            }
            DocBlock::Heading {
                text, num_prefix, ..
            } => {
                let full = match num_prefix.as_deref() {
                    Some(p) if !p.is_empty() => format!("{p}{text}"),
                    _ => text,
                };
                if !full.trim().is_empty() {
                    lines.push(full);
                }
            }
            DocBlock::Paragraph { runs, .. } => {
                let joined = runs_plain_text(&runs);
                for l in joined.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::List { items, .. } => {
                for item in items {
                    let joined = runs_plain_text(&item);
                    if !joined.trim().is_empty() {
                        lines.push(joined);
                    }
                }
            }
            DocBlock::Quote { title, text, .. } => {
                if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                    lines.push(t);
                }
                for l in text.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::CodeBlock { code, .. } => {
                for l in code.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::Table {
                caption,
                headers,
                rows,
                ..
            } => {
                if let Some(cap) = caption.filter(|s| !s.trim().is_empty()) {
                    lines.push(cap);
                }
                if !headers.is_empty() {
                    lines.push(headers.join(" | "));
                }
                for r in rows {
                    if !r.is_empty() {
                        lines.push(r.join(" | "));
                    }
                }
            }
            DocBlock::Image {
                layout,
                alt,
                caption,
                ..
            } => {
                if let Some(text) = layout.and_then(|l| l.text).filter(|s| !s.trim().is_empty()) {
                    lines.push(text);
                }
                if let Some(cap) = caption.filter(|s| !s.trim().is_empty()) {
                    lines.push(cap);
                } else if let Some(a) = alt.filter(|s| !s.trim().is_empty()) {
                    lines.push(a);
                }
            }
            DocBlock::Toc { title, .. } => {
                if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                    lines.push(t);
                }
            }
            DocBlock::SectionBreak { label, .. } => {
                if let Some(l) = label.filter(|s| !s.trim().is_empty()) {
                    lines.push(l);
                }
            }
            DocBlock::Divider { .. } | DocBlock::PageBreak { .. } => {}
        }
    }

    lines
}

pub fn extract_od_text(path: &Path) -> Result<String, String> {
    let lines = extract_od_plain_lines(path)?;
    Ok(lines.join("\n"))
}
