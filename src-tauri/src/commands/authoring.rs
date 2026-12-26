//! Publishing and document creation for editable masters.
use crate::common::fs_io::{atomic_write, write_exclusive_new_file};
use crate::models::{
    DocDocument, DotxTemplateEntry, OdSaveResult, StudioTemplateSaveRequest,
    StudioTemplateSaveResult, StyleProfile,
};
use crate::od_format::{self, OdTemplateDotxWrite, OdWriteOptions};
use crate::render_service::studio_authoring::{
    initialize_writing, prepare, validate_master, PreparedMaster,
};
use crate::render_service::{multi_body, StudioFields};
use crate::style_store;
use crate::template_pkg::{
    self,
    authoring::{self, MasterKind},
    TEMPLATE_CAS_CONFLICT_MSG,
};
use std::collections::BTreeMap;
use std::path::Path;
use uuid::Uuid;

fn validate_source(fields: &StudioFields, req: &StudioTemplateSaveRequest) -> Result<(), String> {
    let has_range = req
        .direct_changes
        .iter()
        .flat_map(|c| &c.operations)
        .any(|op| matches!(op, crate::models::StudioDirectOperation::ApplyRange { .. }));
    if (has_range || fields.library.as_ref().is_some_and(|lib| lib.multi_body))
        && (req.template_id.is_some() || req.expected_revision.is_some())
    {
        return Err("[OD_PROTECTED] 调整中间固定范围或编辑多正文模板后请另存为新模板".into());
    }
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
    let id = req
        .template_id
        .unwrap_or_else(|| format!("tpl-{}", Uuid::new_v4().simple()));
    let mut profile = req.effective_profile;
    profile.id = id.clone();
    profile.name = req.name.trim().into();
    profile.category = req.category;
    profile.description = req.description.unwrap_or_default();
    let PreparedMaster {
        bytes,
        master,
        owners,
        outcome,
        ..
    } = prepare(fields, profile, mode, req.direct_changes)?;
    let entry = master.entry;

    let publish = || {
        template_pkg::with_template_write_lock(&id, || {
            if owners.is_some() {
                validate_multi_body_entry(&entry)?;
                return authoring::multi_body::library::install(dir, &id, &bytes);
            }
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
            if source.multi_body {
                let _pinned = checked_multi_body(
                    dir,
                    &source.info.template_id,
                    &source.info.template_revision,
                )?;
                return publish();
            }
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

fn validate_multi_body_entry(entry: &DotxTemplateEntry) -> Result<(), String> {
    if style_store::BUILTIN_STYLE_IDS
        .iter()
        .any(|id| id.eq_ignore_ascii_case(&entry.id))
        || entry.profile.id != entry.id
        || entry.name.trim().is_empty()
    {
        return Err("[OD_PROTECTED] 多正文模板需要独立的模板标识和名称".into());
    }
    Ok(())
}

/// Call inside the template write lock, retaining the returned master until
/// publication so that the same live and archived revisions stay pinned.
pub(super) fn checked_multi_body(
    dir: &Path,
    id: &str,
    revision: &str,
) -> Result<multi_body::CheckedMaster, String> {
    let source = authoring::multi_body::library::open(dir, id, revision)?;
    validate_multi_body_entry(&source.entry)?;
    multi_body::check_master(source)
}

pub(super) fn import(
    dir: &Path,
    bytes: &[u8],
    name_override: Option<&str>,
) -> Result<DotxTemplateEntry, String> {
    if authoring::master_kind(bytes)? == Some(MasterKind::MultiBody) {
        let master =
            multi_body::open_master(bytes, &template_pkg::compute_template_revision(bytes))?;
        let entry = master.entry();
        validate_multi_body_entry(entry)?;
        if name_override.is_some_and(|name| name != entry.name) {
            return Err("多正文模板仅允许按原名和原始标识导入".into());
        }
        template_pkg::with_template_write_lock(&entry.id, || {
            authoring::multi_body::library::install(dir, &entry.id, bytes)
        })?;
        return Ok(entry.clone());
    }
    let master = authoring::open(bytes)?;
    validate_master(&master)?;
    let entry = master.entry;
    if style_store::is_builtin_style_id(&entry.id)
        || name_override.is_some_and(|name| !name.trim().is_empty() && name.trim() != entry.name)
    {
        return Err("请按原名导入可编辑模板，然后在模板工作室另存为新模板".into());
    }
    style_store::validate_style_profile(&entry.profile)?;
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
        if authoring::master_kind(&bytes)? == Some(MasterKind::MultiBody) {
            let master = checked_multi_body(dir, id, revision)?;
            let entry = master.entry();
            if entry.shell_hash != hash
                || style_store::compute_style_hash(&entry.profile)
                    != style_store::compute_style_hash(requested_profile)
            {
                return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
            }
            let path = target.to_str().ok_or("无效的文档路径")?;
            if !target.is_absolute()
                || !target
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("od"))
            {
                return Err("多正文文档必须另存为独立的 .od 文件".into());
            }
            let recovery = dir.parent().ok_or("模板库路径无效")?.join("recovery");
            crate::recovery::multi_body::Slot::new(&recovery, path).check(None)?;
            let instance = master.initialize_writing(&doc.title, &doc.updated_at)?;
            let saved = od_format::seed_multi_body(
                target,
                &instance.initial,
                &instance.snapshot,
                &instance.revision,
            )?;
            let payload = saved.editor_payload(path, saved.doc(), saved.assets())?;
            return Ok(OdSaveResult {
                disk_revision: payload.disk_revision,
                writing_template: payload.native_template,
                path: payload.path,
                manifest: payload.manifest,
                doc_xml: payload.doc_xml,
                document: payload.document,
                assets_written: payload.assets.len(),
                assets_removed: 0,
                assets: payload.assets,
                warnings: payload.warnings,
            });
        }
        let master = authoring::open(&bytes)?;
        let entry = &master.entry;
        if entry.id != id
            || entry.template_revision.as_deref() != Some(revision)
            || entry.shell_hash != hash
            || style_store::compute_style_hash(&entry.profile)
                != style_store::compute_style_hash(requested_profile)
        {
            return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        style_store::validate_style_profile(&entry.profile)?;
        let policy = initialize_writing(&mut doc, &master)?;
        let opts = OdWriteOptions {
            create_new: true,
            ..Default::default()
        };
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
