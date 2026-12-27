use super::{
    studio_draft_doc_key, validate_session_id, StudioSessionEntry, TemplateStudioSessionManager,
};
use crate::models::{
    OpenStudioLibrarySessionRequest, StudioLibrarySessionInfo, StudioZoneSelection,
};
use crate::template_pkg::{self, SanitizedDotxShell, SlotExtractionRequest};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

const STALE_FIELDS: &str =
    "[STUDIO_FIELD_REVISION_CONFLICT] 填写项版本已改变，请重新读取草稿后再提交";

pub(crate) struct LibrarySource {
    templates_dir: PathBuf,
    pub(crate) info: StudioLibrarySessionInfo,
    pub(crate) multi_body: bool,
    shell: SanitizedDotxShell,
}

enum SessionSlot<'a> {
    Word(SlotExtractionRequest),
    Library(&'a SanitizedDotxShell),
}

struct FieldProjection {
    zone: Option<StudioZoneSelection>,
    shell: SanitizedDotxShell,
    has_ops: bool,
}

/// Cloning a render ticket pins both the session identity and its field revision.
/// Only the short map lookup runs under the global mutex. Projection and save
/// serialize within one session, never across unrelated documents or PDF jobs.
#[derive(Clone)]
pub(crate) struct StudioFields {
    pub(crate) session_id: String,
    pub(crate) revision: u64,
    pub(crate) bytes: Arc<Vec<u8>>,
    pub(crate) library: Option<Arc<LibrarySource>>,
    pub(crate) source_ranges: Arc<Mutex<std::collections::BTreeMap<String, ConfirmedSourceRange>>>,
    pub(super) retained_ranges: Arc<Mutex<std::collections::BTreeMap<String, RetainedRange>>>,
    pub(crate) receipts: Arc<crate::render_service::studio_authoring::ownership::Receipts>,
    // Pinned once per unassigned source, independently of a caller-supplied session ID.
    fresh_authoring_seed: Option<Uuid>,
    pub(crate) source_first: bool,
    direct_style_error: Option<String>,
    transaction: Arc<Mutex<()>>,
    projection: Option<Arc<FieldProjection>>,
}

pub(crate) struct ConfirmedSourceRange {
    pub(crate) review_id: String,
    pub(crate) spans: Vec<std::ops::Range<usize>>,
    pub(crate) style: String,
    pub(crate) mode: Option<String>,
}

pub(super) struct RetainedRange {
    pub revision: u64,
    pub input: String,
    pub environment: String,
    pub region: crate::models::StudioSourceRegion,
}

impl StudioFields {
    pub(super) fn new(
        session_id: &str,
        bytes: Vec<u8>,
        library: Option<LibrarySource>,
        zone: Option<&StudioZoneSelection>,
    ) -> Self {
        Self {
            session_id: session_id.to_owned(),
            revision: 0,
            bytes: Arc::new(bytes),
            fresh_authoring_seed: (library.is_none() && zone.is_none()).then(Uuid::new_v4),
            direct_style_error: None,
            source_first: false,
            library: library.map(Arc::new),
            source_ranges: Arc::default(),
            retained_ranges: Arc::default(),
            receipts: Arc::default(),
            transaction: Arc::new(Mutex::new(())),
            projection: None,
        }
    }

    /// Keep the reference available even when the defaults cannot safely
    /// initialize a writable master. Never publish an invalid numeric value.
    pub(super) fn source_body(
        &mut self,
        base: &crate::models::StyleProfile,
    ) -> Option<crate::models::TextStyleSpec> {
        let result = crate::docx_inspector::direct_body_style(&self.bytes).and_then(|body| {
            let mut profile = base.clone();
            profile.typography.body = body;
            crate::style_store::validate_style_profile(&profile)?;
            Ok(profile.typography.body)
        });
        match result {
            Ok(body) => Some(body),
            Err(error) => {
                self.direct_style_error = Some(format!("无法保留原稿的正文默认样式：{error}"));
                None
            }
        }
    }

    /// Structural review does not need an editable body style.
    pub(crate) fn unassigned_source(&self) -> bool {
        self.library.is_none() && self.fresh_authoring_seed.is_some() && self.revision == 0
    }

    /// Both direct save and print require an unassigned Word source or a
    /// verified editable master, with no pending legacy field projection.
    pub(crate) fn direct_draft_id(&self) -> Result<String, String> {
        if let Some(error) = &self.direct_style_error {
            return Err(error.clone());
        }
        if self.revision != 0 {
            return Err("直接制模不能混用旧版填写项修改".into());
        }
        match (&self.library, self.fresh_authoring_seed) {
            (None, Some(seed)) => Ok(format!("tpl-{}", seed.simple())),
            (Some(source), None) if source.info.ordinary_blocks.is_some() => {
                Ok(source.info.template_id.clone())
            }
            _ => Err("直接制模需要未划区的 Word 原文或可编辑模板".into()),
        }
    }

    pub(super) fn check_disk(&self) -> Result<(), String> {
        if let Some(library) = &self.library {
            if library.multi_body {
                return template_pkg::with_template_write_lock(&library.info.template_id, || {
                    template_pkg::authoring::multi_body::library::open(
                        &library.templates_dir,
                        &library.info.template_id,
                        &library.info.template_revision,
                    )
                    .map(|_| ())
                });
            }
            template_pkg::verify_disk_template_cas(
                &library.templates_dir,
                &library.info.template_id,
                Some(&library.info.template_revision),
            )?;
        }
        Ok(())
    }

    pub(super) fn matches(&self, current: &Self) -> bool {
        Arc::ptr_eq(&self.transaction, &current.transaction) && self.revision == current.revision
    }

    pub(super) fn check_revision(&self, expected: u64) -> Result<(), String> {
        if expected != self.revision {
            return Err(STALE_FIELDS.to_string());
        }
        Ok(())
    }

    fn resolve_slot(&self, zone: Option<&StudioZoneSelection>) -> Result<SessionSlot<'_>, String> {
        if self.source_first {
            return Err("原稿划区不能混用整篇制模".into());
        }
        match (&self.library, zone) {
            (Some(_), Some(_)) => Err("库模板会话不允许指定 Word 正文范围".into()),
            (Some(source), None) => Ok(SessionSlot::Library(&source.shell)),
            (None, _) => SlotExtractionRequest::require_zone(zone).map(SessionSlot::Word),
        }
    }

    pub(crate) fn original(
        &self,
        zone: Option<&StudioZoneSelection>,
    ) -> Result<SanitizedDotxShell, String> {
        match self.resolve_slot(zone)? {
            SessionSlot::Word(mode) => {
                template_pkg::sanitize_source_word_bytes_with_mode(&self.bytes, mode)
            }
            SessionSlot::Library(shell) => Ok(shell.clone()),
        }
    }

    /// An alternate range may be inspected to plan remapping before confirmation.
    /// Consumers that produce output must never silently discard the current edits.
    pub(crate) fn inspect(
        &self,
        zone: Option<&StudioZoneSelection>,
    ) -> Result<(SanitizedDotxShell, bool), String> {
        match self.projection.as_deref() {
            Some(p) if p.zone.as_ref() == zone => Ok((p.shell.clone(), p.has_ops)),
            _ => Ok((self.original(zone)?, false)),
        }
    }

    pub(super) fn check_output_zone(
        &self,
        zone: Option<&StudioZoneSelection>,
    ) -> Result<(), String> {
        self.resolve_slot(zone)?;
        if self
            .projection
            .as_ref()
            .is_some_and(|p| p.zone.as_ref() != zone)
        {
            return Err(
                "[STUDIO_FIELD_ZONE_CONFLICT] 正文范围已改变，请确认填写项位置后再继续".into(),
            );
        }
        Ok(())
    }

    pub(crate) fn current(
        &self,
        zone: Option<&StudioZoneSelection>,
    ) -> Result<SanitizedDotxShell, String> {
        self.check_output_zone(zone)?;
        self.inspect(zone).map(|(shell, _)| shell)
    }
}

impl TemplateStudioSessionManager {
    pub(crate) fn open_library_session(
        &self,
        templates_dir: PathBuf,
        request: OpenStudioLibrarySessionRequest,
    ) -> Result<StudioLibrarySessionInfo, String> {
        let id = template_pkg::validate_template_id(&request.template_id)?;
        if crate::style_store::is_builtin_style_id(id) {
            return Err("[BUILTIN_READONLY] 请先另存为自定义母版".into());
        }
        if request.expected_revision.trim().is_empty()
            || request.expected_shell_hash.trim().is_empty()
        {
            return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        let bytes = template_pkg::with_template_write_lock(id, || {
            template_pkg::verify_disk_template_cas(
                &templates_dir,
                id,
                Some(&request.expected_revision),
            )?
            .ok_or_else(|| template_pkg::TEMPLATE_CAS_CONFLICT_MSG.to_string())
        })?;
        use template_pkg::authoring::{master_kind, MasterKind};
        let kind = master_kind(&bytes)?;
        let multi_body = kind == Some(MasterKind::MultiBody);
        let (mut shell, entry, ordinary_blocks, example_ids) =
            if multi_body || kind == Some(MasterKind::Direct) {
                let master = if multi_body {
                    template_pkg::with_template_write_lock(id, || {
                        let pinned = template_pkg::authoring::multi_body::library::open(
                            &templates_dir,
                            id,
                            &request.expected_revision,
                        )?;
                        crate::render_service::studio_authoring::checked_partition(pinned)
                    })?
                } else {
                    template_pkg::authoring::open(&bytes)?
                };
                crate::style_store::validate_style_profile(&master.entry.profile)?;
                (
                    master.shell,
                    master.entry,
                    Some(master.blocks),
                    master.example_ids,
                )
            } else {
                let (shell, entry) = template_pkg::validate_managed_odtpl_bytes(&bytes)?;
                (shell, entry, None, vec![])
            };
        if entry.id != id
            || !entry
                .shell_hash
                .eq_ignore_ascii_case(&request.expected_shell_hash)
        {
            return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        if let Some(fields) = entry.fields {
            shell.fields = fields;
        }
        if let Some(slot) = entry.slot_meta {
            shell.slot_meta = slot;
        }
        let session_id = format!("lib-{}", Uuid::new_v4().simple());
        let info = StudioLibrarySessionInfo {
            ordinary_blocks,
            example_ids,
            draft_doc_key: studio_draft_doc_key(&session_id),
            session_id: session_id.clone(),
            template_id: entry.id,
            template_revision: entry.template_revision.ok_or("模板未提供版本")?,
            shell_hash: entry.shell_hash,
            field_revision: 0,
        };
        let source = LibrarySource {
            multi_body,
            templates_dir,
            info: info.clone(),
            shell,
        };
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.sessions.insert(
            session_id.clone(),
            StudioSessionEntry {
                session_dir: None,
                fields: StudioFields::new(&session_id, bytes, Some(source), None),
                base_profile: entry.profile,
                base_role_map: entry.role_map,
                double_numbering: entry.double_numbering,
                page_request: None,
                direct_print: None,
                source_print: None,
                highest_revision: 0,
                completed_revision: 0,
                last_engine: None,
            },
        );
        Ok(info)
    }

    pub(crate) fn with_fields<T>(
        &self,
        raw_session_id: &str,
        expected: u64,
        f: impl FnOnce(&StudioFields) -> Result<T, String>,
    ) -> Result<T, String> {
        let session_id = validate_session_id(raw_session_id)?;
        let fields = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .sessions
                .get(&session_id)
                .ok_or_else(|| format!("Studio 会话不存在或已关闭: {session_id}"))?;
            entry.fields.check_revision(expected)?;
            entry.fields.clone()
        };
        let _transaction = fields
            .transaction
            .lock()
            .map_err(|_| "填写项草稿事务锁已损坏")?;
        if !self.is_current(&fields) {
            return Err(STALE_FIELDS.into());
        }
        fields.check_disk()?;
        f(&fields)
    }

    fn is_current(&self, snapshot: &StudioFields) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .sessions
            .get(&snapshot.session_id)
            .is_some_and(|entry| snapshot.matches(&entry.fields))
    }

    /// Publish once, only after validation of every occurrence and the projected view.
    pub(crate) fn publish_fields(
        &self,
        snapshot: &StudioFields,
        zone: Option<StudioZoneSelection>,
        shell: Option<SanitizedDotxShell>,
        has_ops: bool,
    ) -> Result<u64, String> {
        if snapshot
            .library
            .as_ref()
            .is_some_and(|lib| lib.info.ordinary_blocks.is_some())
        {
            return Err("请在可编辑模板中更改内容，不允许使用旧版填写项改写".into());
        }
        let publish = || {
            snapshot.check_disk()?;
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .sessions
                .get_mut(&snapshot.session_id)
                .filter(|e| snapshot.matches(&e.fields))
                .ok_or(STALE_FIELDS)?;
            let revision = snapshot.revision.checked_add(1).ok_or("填写项版本溢出")?;
            entry.fields.projection = shell.map(|shell| {
                Arc::new(FieldProjection {
                    zone,
                    shell,
                    has_ops,
                })
            });
            entry.fields.revision = revision;
            Ok(revision)
        };
        match &snapshot.library {
            Some(source) => {
                template_pkg::with_template_write_lock(&source.info.template_id, publish)
            }
            None => publish(),
        }
    }
}
