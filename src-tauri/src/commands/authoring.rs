//! Studio owns the pinned source and the draft. Only this layer may combine
//! inspection, compilation, template packaging and document creation.
use super::template_studio::helpers::bake_sanitized_shell_to_dotx;
use crate::common::fs_io::{atomic_write, write_exclusive_new_file};
use crate::docx_compiler::SharedStyleConflictStrategy;
use crate::models::{
    DocBlock, DocDocument, DotxTemplateEntry, OdSaveResult, StudioTemplateSaveRequest,
    StudioTemplateSaveResult, StyleProfile,
};
use crate::od_format::{self, OdTemplateDotxWrite, OdWriteOptions};
use crate::render_service::StudioFields;
use crate::style_store;
use crate::template_pkg::{self, authoring, SlotExtractionRequest, TEMPLATE_CAS_CONFLICT_MSG};
use std::collections::BTreeMap;
use std::path::Path;
use uuid::Uuid;

fn validate_projection(blocks: &[DocBlock]) -> Result<Vec<DocBlock>, String> {
    let xml = od_format::try_document_to_od_xml(blocks, None)?;
    let mut parsed = od_format::od_xml_to_document(&xml)?;
    if parsed.blocks.len() != blocks.len()
        || !parsed.warnings.is_empty()
        || od_format::try_document_to_od_xml(&parsed.blocks, None)? != xml
    {
        return Err("普通内容不能无损写入文档，请检查图片、表格和段落格式".into());
    }
    // A blank line or a plain heading can have more than one equivalent
    // run representation. Bind fixed objects to the exact disk representation.
    for (block, original) in parsed.blocks.iter_mut().zip(blocks) {
        *block.id_mut() = original.id().into();
    }
    Ok(parsed.blocks)
}

fn validate_source(fields: &StudioFields, req: &StudioTemplateSaveRequest) -> Result<(), String> {
    if req.name.trim().is_empty()
        || !req.apply_to_library
        || req.upgrade_current_document
        || req.active_od_path.is_some()
        || req.expected_disk_revision.is_some()
        || req.next_doc_overrides.is_some()
        || req.zone_selection.is_some()
        || req.skeleton.is_some()
        || req.snippets.is_some()
        || req.clear_skeleton.is_some()
        || req.clear_snippets.is_some()
        || req.source_file_path.is_some()
        || req.source_native_template_id.is_some()
        || req.source_native_shell_hash.is_some()
        || req.base_profile.is_some()
        || req.role_map.is_some()
        || req.shared_style_conflict_strategy.is_some()
        || fields.revision != 0
    {
        return Err(
            "直接制模需要模板名称和未划区的独立草稿，不能混用旧版母版设置或升级文档".into(),
        );
    }
    match &fields.library {
        Some(source) => {
            if source.info.ordinary_blocks.is_none()
                || req
                    .template_id
                    .as_ref()
                    .is_some_and(|id| id != &source.info.template_id)
                || req
                    .expected_revision
                    .as_ref()
                    .is_some_and(|rev| rev != &source.info.template_revision)
            {
                return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
            }
        }
        None if req.template_id.is_some() => return Err("请先打开要更新的可编辑模板".into()),
        None => {}
    }
    Ok(())
}

pub(super) fn save(
    dir: &Path,
    fields: &StudioFields,
    req: StudioTemplateSaveRequest,
) -> Result<StudioTemplateSaveResult, String> {
    validate_source(fields, &req)?;
    let mode = req.heading_numbering_mode.as_deref();
    if mode.is_some_and(|mode| !matches!(mode, "suppress" | "native" | "none")) {
        return Err("标题编号策略无效".into());
    }
    let id = req
        .template_id
        .unwrap_or_else(|| format!("tpl-{}", Uuid::new_v4().simple()));
    let mut profile = req.effective_profile;
    profile.id = id.clone();
    profile.name = req.name.trim().into();
    profile.category = req.category;
    profile.description = req.description.unwrap_or_default();
    style_store::validate_style_profile(&profile)?;
    let (shell, blocks, protection): (_, Vec<DocBlock>, _) = match &fields.library {
        Some(_) => {
            let master = authoring::open(&fields.bytes)?;
            (master.shell, master.blocks, master.protection)
        }
        None => {
            crate::render_service::check_print_source(&fields.bytes)?;
            let mut shell = template_pkg::sanitize_source_word_bytes_with_mode(
                &fields.bytes,
                SlotExtractionRequest::StyleOnly,
            )?;
            authoring::prepare_source_stories(&fields.bytes, &mut shell)?;
            shell.existing_meta = None;
            shell.existing_item_id = None;
            let blocks =
                crate::docx_inspector::convert_ordinary_content(&fields.bytes, &mut profile)?;
            (shell, blocks, None)
        }
    };
    style_store::validate_style_profile(&profile)?;
    profile.validate_layout_references(&blocks)?;
    validate_projection(&blocks)?;
    let (writing, _, outcome) = bake_sanitized_shell_to_dotx(
        shell,
        &id,
        &profile,
        Some(&profile),
        None,
        mode,
        None,
        true,
        None,
        true,
        true,
        Some(authoring::WRITING),
        SharedStyleConflictStrategy::Reject,
    )?;
    // A plain heading omits redundant run segmentation on the wire.
    // Compare the canonical content and every stable identity after reopen.
    let canonical = serde_json::to_vec(&blocks).map_err(|e| e.to_string())?;
    let bytes = authoring::encode(&writing, blocks, protection)?;
    let prospective = authoring::open(&bytes)?;
    let entry = prospective.entry;
    if entry.id != id
        || serde_json::to_vec(&prospective.blocks).map_err(|e| e.to_string())? != canonical
        || style_store::compute_style_hash(&profile)
            != style_store::compute_style_hash(&entry.profile)
    {
        return Err("可编辑模板重开校验失败".into());
    }

    let publish = || {
        template_pkg::with_template_write_lock(&id, || {
            let path = dir.join(format!("{id}.dotx"));
            if let Some(expected) = &req.expected_revision {
                let previous = template_pkg::verify_disk_template_cas(dir, &id, Some(expected))?
                    .ok_or(TEMPLATE_CAS_CONFLICT_MSG)?;
                if previous != *fields.bytes {
                    return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
                }
                // Authoring snapshots are private and never discoverable by
                // either hash-based or revision-based writing resolvers.
                let pin = dir
                    .join("_authoring")
                    .join(&id)
                    .join(format!("{expected}.odtpl"));
                atomic_write(&pin, &previous)?;
                template_pkg::verify_disk_template_cas(dir, &id, Some(expected))?;
                atomic_write(&path, &bytes)
            } else {
                write_exclusive_new_file(&path, &bytes)
            }
        })
    };
    if let Some(source) = fields
        .library
        .as_ref()
        .filter(|_| req.expected_revision.is_none())
    {
        if source.info.template_id.eq_ignore_ascii_case(&id) {
            return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        template_pkg::with_template_write_lock(&source.info.template_id, || {
            template_pkg::verify_disk_template_cas(
                dir,
                &source.info.template_id,
                Some(&source.info.template_revision),
            )?;
            publish()
        })?;
    } else {
        publish()?;
    }

    Ok(StudioTemplateSaveResult {
        disk_revision: None,
        entry,
        applied_to_library: true,
        upgraded_current_document: false,
        header_footer_locked: outcome.header_footer_locked,
        split_roles: outcome.split_roles,
        warnings: outcome.warnings,
    })
}

pub(super) fn import(
    dir: &Path,
    bytes: &[u8],
    name_override: Option<&str>,
) -> Result<DotxTemplateEntry, String> {
    let master = authoring::open(bytes)?;
    let entry = master.entry;
    if style_store::is_builtin_style_id(&entry.id)
        || name_override.is_some_and(|name| !name.trim().is_empty() && name.trim() != entry.name)
    {
        return Err("请按原名导入可编辑模板，然后在模板工作室另存为新模板".into());
    }
    style_store::validate_style_profile(&entry.profile)?;
    validate_projection(&master.blocks)?;
    template_pkg::with_template_write_lock(&entry.id, || {
        if let Some(previous) = template_pkg::load_dotx_bytes(dir, &entry.id)? {
            if previous != bytes {
                return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
            }
            return Ok(());
        }
        write_exclusive_new_file(&dir.join(format!("{}.dotx", entry.id)), bytes)
    })?;
    Ok(entry)
}

pub(super) fn create(
    dir: &Path,
    target: &Path,
    mut doc: DocDocument,
    requested_profile: &StyleProfile,
    id: &str,
    hash: &str,
    revision: &str,
) -> Result<OdSaveResult, String> {
    if style_store::is_builtin_style_id(id)
        || requested_profile.id != id
        || doc.style_profile_id != id
        || doc.id.trim().is_empty()
        || !doc.blocks.is_empty()
        || doc.fields.is_some()
        || revision.trim().is_empty()
    {
        return Err("从可编辑模板新建时不得传入其他内容或模板".into());
    }
    template_pkg::with_template_write_lock(id, || {
        let bytes = template_pkg::verify_disk_template_cas(dir, id, Some(revision))?
            .ok_or(TEMPLATE_CAS_CONFLICT_MSG)?;
        let master = authoring::open(&bytes)?;
        let entry = master.entry;
        if entry.id != id
            || entry.template_revision.as_deref() != Some(revision)
            || entry.shell_hash != hash
            || style_store::compute_style_hash(&entry.profile)
                != style_store::compute_style_hash(requested_profile)
        {
            return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        style_store::validate_style_profile(&entry.profile)?;
        doc.blocks = authoring::writing_blocks(master.blocks);
        let canonical = validate_projection(&doc.blocks)?;
        if master.protection.is_some() {
            doc.blocks = canonical;
        }
        let opts = OdWriteOptions {
            create_new: true,
            ..Default::default()
        };
        let policy = master
            .protection
            .map(|protection| protection.bind(&doc))
            .transpose()?;
        od_format::write_od_file_with_template(
            target,
            &doc,
            &entry.profile,
            &BTreeMap::new(),
            &opts,
            match &policy {
                Some(policy) => OdTemplateDotxWrite::Protect(&master.writing_bytes, policy),
                None => OdTemplateDotxWrite::Embed(&master.writing_bytes),
            },
        )
    })
}
