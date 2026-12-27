use super::*;
use crate::common::crypto::sha256_hex;
use crate::docx_compiler::NativeTocOrigin;
use crate::models::FieldCacheHints;
use crate::models::{
    DocBlock, RenderStudioPagesRequest, SourceFormatReport, SourceFormatRequest,
    SourceFormatTarget, StudioDirectContent, StudioDirectDraft, StudioPageDraft, StudioPageMode,
    StudioPagination,
};
use crate::render_service::{studio_authoring, word_layout::Projection};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::BTreeMap;
use std::sync::OnceLock;

pub(super) struct DirectPrint {
    pending: Option<range::Pending>,
    input: String,
    draft: String,
    hints: Option<FieldCacheHints>,
}

#[path = "studio_range.rs"]
mod range;

#[path = "studio_source_range.rs"]
mod source_range;
pub(super) use source_range::SourcePrint;

const STALE: &str = "[STUDIO_PAGE_STALE] 页面预览已关闭或被更新的请求替代";
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub(super) fn page_key(session_id: &str) -> String {
    format!("studio-pages:{session_id}")
}

enum PageSource {
    Reference,
    Direct(Box<StudioDirectDraft>),
    Explicit(Box<StudioPageDraft>),
}

fn draft_hash(draft: &StudioDirectDraft) -> Result<String, String> {
    let bytes = serde_json::to_vec(draft).map_err(|e| e.to_string())?;
    Ok(sha256_hex(&bytes))
}

impl TemplateStudioSessionManager {
    /// Invalidate a cancelled page request even between native preparation,
    /// TOC measurements and final print. Preserve the revision high-water mark.
    pub(crate) fn cancel_render(
        &self,
        manager: &RenderServiceManager,
        key: &str,
        request_id: Option<u64>,
    ) -> Result<crate::render_service::CancelRenderResult, String> {
        let Some(session) = key.trim().strip_prefix("studio-pages:") else {
            return Ok(manager.cancel_render(key, request_id));
        };
        let mut guard = self.inner.lock().map_err(|_| "Studio 会话锁已损坏")?;
        if let Some(entry) = guard.sessions.get_mut(session) {
            if let Some((revision, generation)) = &mut entry.page_request {
                if request_id.is_none_or(|id| id == *revision) {
                    *generation = Uuid::new_v4();
                    entry.direct_print = None;
                    entry.source_print = None;
                }
            }
        }
        Ok(manager.cancel_render(key, request_id))
    }

    /// Recompile the current direct print without starting Word. A child index
    /// is only meaningful inside that exact document and ledger. Also pin the
    /// draft because changing unused styles can leave identical Word bytes.
    pub(crate) fn inspect_direct_format(
        &self,
        request: &SourceFormatRequest,
        read: impl FnOnce(&[u8], &SourceFormatRequest) -> Result<SourceFormatReport, String>,
    ) -> Result<SourceFormatReport, String> {
        let SourceFormatTarget::Direct {
            index,
            id,
            child_idx,
            base_hash,
            input_sha256,
            draft,
        } = &request.target
        else {
            return Err("请选择模板中的一个段落或图片".into());
        };
        let session_id = validate_session_id(&request.session_id)?;
        if session_id != request.session_id || request.paragraph_index.is_some() {
            return Err(STALE.into());
        }
        let hash = draft_hash(draft)?;
        let (fields, generation, hints) = {
            let guard = self.inner.lock().map_err(|_| "Studio 会话锁已损坏")?;
            let entry = guard.sessions.get(&session_id).ok_or(STALE)?;
            let printed = entry.direct_print.as_ref().ok_or(STALE)?;
            if &printed.input != input_sha256 || printed.draft != hash {
                return Err(STALE.into());
            }
            (
                entry.fields.clone(),
                entry.page_request.ok_or(STALE)?.1,
                printed.hints.clone(),
            )
        };
        fields.check_disk()?;
        let master = studio_authoring::compile(
            &fields,
            *draft.clone(),
            StudioPageMode::Authoring,
            hints.as_ref(),
        )?;
        let block = master.doc.blocks.get(*index).ok_or(STALE)?;
        if block.id() != id
            || &master.base_hash != base_hash
            || &sha256_hex(&master.bytes) != input_sha256
            || !Projection::new_direct(
                &master.bytes,
                &master.doc,
                master.ledger,
                &master.effective_profile,
            )?
            .verifies_child(*index, *child_idx)
        {
            return Err(STALE.into());
        }
        let picture = match block {
            DocBlock::Paragraph { artwork: None, .. } | DocBlock::Heading { level: 1..=4, .. } => {
                false
            }
            DocBlock::Image {
                caption: None,
                src,
                layout,
                ..
            } if request.run_index.is_none()
                && layout
                    .as_ref()
                    .is_none_or(|p| p.legacy_vml.is_none() && p.text.is_none()) =>
            {
                // A previously imported picture may never have passed the
                // direct editor's decode limits. Check before offering Apply.
                crate::template_pkg::raster::validate(src)?;
                true
            }
            DocBlock::Heading { .. }
            | DocBlock::Paragraph { .. }
            | DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::List { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Image { .. }
            | DocBlock::Table { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::SectionBreak { .. }
            | DocBlock::Divider { .. }
            | DocBlock::Toc { .. } => return Err("请选择可独立检查的段落、标题或图片".into()),
        };
        let normalized = SourceFormatRequest {
            session_id,
            target: SourceFormatTarget::Body {
                child_idx: *child_idx,
            },
            paragraph_index: None,
            run_index: request.run_index,
        };
        let mut report = read(&master.bytes, &normalized)?;
        if report.child_idx != Some(*child_idx)
            || (!picture && report.paragraphs.len() != 1)
            || report.paragraphs.iter().any(|p| !p.cell_path.is_empty())
        {
            return Err("无法定位到单独的模板段落".into());
        }
        report.effective_profile = Some(master.effective_profile);
        fields.check_disk()?;
        self.check_page_ticket(&fields, generation)?;
        Ok(report)
    }

    // Probe the permanent heading destinations and private restart anchors
    // on the very same print inputs. References and documents without linked
    // contents need no extra Word job.
    async fn measure_contents(
        &self,
        manager: &RenderServiceManager,
        fields: &StudioFields,
        ticket: (u64, Uuid),
        draft: &StudioDirectDraft,
        view: StudioPageMode,
        environment: &mut Option<String>,
    ) -> Result<(studio_authoring::CompiledMaster, Option<FieldCacheHints>), String> {
        let (revision, generation) = ticket;
        let snapshot = fields.clone();
        let request = draft.clone();
        let mut master = tokio::task::spawn_blocking(move || {
            snapshot.check_disk()?;
            studio_authoring::compile(&snapshot, request, view, None)
        })
        .await
        .map_err(|e| format!("生成模板页面失败: {e}"))??;
        let mut previous: Option<FieldCacheHints> = None;
        for round in 0..3 {
            self.check_page_ticket(fields, generation)?;
            let NativeTocOrigin::Linked(rows) = &master.origin else {
                if previous.is_some() {
                    return Err(STALE.into());
                }
                return Ok((master, None));
            };
            let pdf = manager
                .writing_pages(
                    &page_key(&fields.session_id),
                    Some(revision),
                    master.bytes.clone(),
                    environment,
                    || self.check_page_ticket(fields, generation).is_ok(),
                )
                .await;
            self.check_page_ticket(fields, generation)?;
            let pdf = pdf?;
            let mut labels = BTreeMap::new();
            for row in rows {
                let value = match &previous {
                    Some(h) => *h.heading_pages.get(&row.key).ok_or(STALE)?,
                    None => row.estimate,
                };
                master
                    .settings
                    .printed_labels
                    .insert(row.key.clone(), row.printed_label(value)?);
                if let Some(prefix) = &row.native_prefix {
                    master
                        .settings
                        .native_prefixes
                        .insert(row.key.clone(), prefix.clone());
                }
                labels.insert(row.key.clone(), value);
            }
            let (measured, next) = tokio::task::spawn_blocking(move || {
                let NativeTocOrigin::Linked(rows) = &master.origin else {
                    return Err(STALE.to_string());
                };
                let names = rows
                    .iter()
                    .flat_map(|r| {
                        std::iter::once(r.destination.as_str()).chain(r.physical_origin.as_deref())
                    })
                    .collect();
                let observed = crate::pdf_reader::word::observe(&pdf, &names)?;
                let heading_pages = crate::render_service::toc_converge::checked_linked_pages(
                    &master.doc,
                    &master.origin,
                    observed.destinations,
                    observed.pages,
                )?;
                Ok((
                    master,
                    FieldCacheHints {
                        converged: true,
                        heading_pages,
                        total_pages: Some(observed.pages),
                    },
                ))
            })
            .await
            .map_err(|e| format!("读取目录页码失败: {e}"))??;
            if next.heading_pages == labels && previous.as_ref() == Some(&next) {
                return Ok((measured, previous));
            }
            if round == 2 {
                break;
            }
            self.check_page_ticket(fields, generation)?;
            let snapshot = fields.clone();
            let (recompiled, hints) = tokio::task::spawn_blocking(move || {
                snapshot.check_disk()?;
                let mut master = measured;
                master.recompile(&next)?;
                Ok::<_, String>((master, next))
            })
            .await
            .map_err(|e| format!("更新目录页码失败: {e}"))??;
            master = recompiled;
            previous = Some(hints);
        }
        Err("目录页码未收敛，请检查分节并重新排版".into())
    }

    fn check_page_ticket(&self, fields: &StudioFields, generation: Uuid) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|_| "Studio 会话锁已损坏")?;
        let current = guard.sessions.get(&fields.session_id).is_some_and(|entry| {
            fields.matches(&entry.fields)
                && entry.page_request.is_some_and(|(_, id)| generation == id)
        });
        if !current {
            return Err(STALE.into());
        }
        Ok(())
    }

    /// Each refresh gets a fresh pagination even at the same logical revision.
    /// Pages requested within it come from one print export, avoiding independent
    /// Word calls for a cross-page gesture or a jump to the end of a document.
    pub async fn render_pages(
        &self,
        render_mgr: &RenderServiceManager,
        request: RenderStudioPagesRequest,
    ) -> Result<StudioPagination, String> {
        let session_id = validate_session_id(&request.session_id)?;
        if session_id != request.session_id
            || request.revision > MAX_SAFE_INTEGER
            || request.document_id.trim().is_empty()
        {
            return Err("页面文档、会话或版本无效".into());
        }
        if request.engine != "word" {
            return Err("按页排版需要 Microsoft Word，其他引擎仅供近似对照".into());
        }
        let source = match (request.mode, request.draft, request.direct_draft) {
            (StudioPageMode::Reference, None, None)
                if request.document_id == studio_source_doc_key(&session_id) =>
            {
                PageSource::Reference
            }
            (
                StudioPageMode::Authoring | StudioPageMode::Complete | StudioPageMode::Starting,
                None,
                Some(draft),
            ) if request.document_id == studio_draft_doc_key(&session_id) => {
                PageSource::Direct(draft)
            }
            (
                StudioPageMode::Authoring | StudioPageMode::Complete | StudioPageMode::Starting,
                Some(draft),
                None,
            ) if draft.doc.id == request.document_id
                && !request.document_id.starts_with("studio-src:")
                && !request.document_id.starts_with("studio-draft:") =>
            {
                PageSource::Explicit(draft)
            }
            _ => return Err("页面视图与文档来源不匹配".into()),
        };

        let authoring = request.mode == StudioPageMode::Authoring;
        if let Some(pages) = &request.map_pages {
            if !authoring && matches!(source, PageSource::Direct(_)) {
                return Err("模板预览不允许请求编辑定位".into());
            }
            crate::render_service::word_layout::validate_requested_pages(pages)?;
        }
        let generation = Uuid::new_v4();
        let (fields, base, roles, numbering) = {
            let mut guard = self.inner.lock().map_err(|_| "Studio 会话锁已损坏")?;
            let entry = guard.sessions.get_mut(&session_id).ok_or(STALE)?;
            entry
                .fields
                .check_revision(request.expected_field_revision)?;
            match &source {
                PageSource::Direct(_) => {
                    entry.fields.direct_draft_id()?;
                }
                PageSource::Explicit(draft) => {
                    if entry
                        .fields
                        .library
                        .as_ref()
                        .is_some_and(|source| source.info.ordinary_blocks.is_some())
                    {
                        return Err("可编辑模板页面必须使用已打开的模板内容".into());
                    }
                    entry
                        .fields
                        .check_output_zone(draft.zone_selection.as_ref())?;
                }
                PageSource::Reference if entry.fields.library.is_some() => {
                    return Err("库模板会话没有 Word 原文".into());
                }
                PageSource::Reference => {}
            }
            if entry
                .page_request
                .is_some_and(|(revision, _)| request.revision < revision)
            {
                return Err(STALE.into());
            }
            if let Some((revision, _)) = entry.page_request {
                render_mgr.cancel_render(&page_key(&session_id), Some(revision));
            }
            entry.page_request = Some((request.revision, generation));
            entry.direct_print = None;
            entry.source_print = None;
            (
                entry.fields.clone(),
                entry.base_profile.clone(),
                entry.base_role_map.clone(),
                entry.double_numbering.clone(),
            )
        };

        let snapshot = fields.clone();
        let mut environment = None;
        let (direct, hints) = if let PageSource::Direct(draft) = &source {
            let (master, hints) = self
                .measure_contents(
                    render_mgr,
                    &fields,
                    (request.revision, generation),
                    draft,
                    request.mode,
                    &mut environment,
                )
                .await?;
            (Some(master), hints)
        } else {
            (None, None)
        };
        self.check_page_ticket(&fields, generation)?;
        let map_requested = request.map_pages.is_some();
        let (bytes, projection, direct_content, direct_hash) =
            tokio::task::spawn_blocking(move || {
                snapshot.check_disk()?;
                let direct_hash = if let PageSource::Direct(draft) = &source {
                    authoring.then(|| draft_hash(draft)).transpose()?
                } else {
                    None
                };
                let (bytes, projection, direct_content) = match source {
                    PageSource::Reference => ((*snapshot.bytes).clone(), None, None),
                    PageSource::Direct(_) => {
                        let master = direct.ok_or(STALE)?;
                        let projection = map_requested
                            .then(|| {
                                Projection::new_direct(
                                    &master.bytes,
                                    &master.doc,
                                    master.ledger,
                                    &master.effective_profile,
                                )
                            })
                            .transpose()?;
                        (
                            master.bytes,
                            projection,
                            authoring.then_some(StudioDirectContent {
                                native_fixed: master.shell.slot_meta.kind
                                    == crate::models::TemplateSlotKind::BodyTag,
                                owners: master.owners,
                                table_layouts: master.effective_profile.table_layouts,
                                settings: master.settings,
                                base_hash: master.base_hash,
                                blocks: master.doc.blocks,
                                protection: master.protection,
                                form: master.form,
                                example_ids: master.example_ids,
                            }),
                        )
                    }
                    PageSource::Explicit(draft) => {
                        crate::style_store::validate_style_profile(&draft.effective_profile)?;
                        let mode = parse_validated_numbering_mode(
                            draft.heading_numbering_mode.as_deref(),
                        )?;
                        let compiled = compile_studio_draft_docx_bytes(
                            snapshot.current(draft.zone_selection.as_ref())?,
                            &snapshot.session_id,
                            &base,
                            &roles,
                            numbering.as_ref(),
                            &draft.effective_profile,
                            draft.role_map.as_ref(),
                            mode.as_deref(),
                            &draft.doc,
                        )?;
                        let projection = map_requested
                            .then(|| Projection::new(&compiled.bytes, &draft.doc, compiled.ledger))
                            .transpose()?;
                        (compiled.bytes, projection, None)
                    }
                };
                crate::render_service::check_print_source(&bytes)?;
                Ok::<_, String>((bytes, projection, direct_content, direct_hash))
            })
            .await
            .map_err(|e| format!("生成页面输入失败: {e}"))??;
        self.check_page_ticket(&fields, generation)?;

        let output = Arc::new(OnceLock::new());
        let result = render_mgr
            .enqueue_render_job(
                page_key(&session_id),
                Some(request.revision),
                RenderSourceInput::StudioPages {
                    bytes,
                    map_pages: request.map_pages.clone(),
                    output: output.clone(),
                },
                Some(RenderEngineKind::Word),
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                request
                    .timeout_ms
                    .unwrap_or(STUDIO_RENDER_TIMEOUT_MS)
                    .clamp(50, 120_000),
            )
            .await?;
        self.check_page_ticket(&fields, generation)?;
        if !result.ok
            || result.cached
            || result.engine != Some(RenderEngineKind::Word)
            || result.cancelled == Some(true)
            || result.superseded == Some(true)
            || result.degraded_to_approx == Some(true)
        {
            return Err(result
                .error
                .unwrap_or_else(|| "Microsoft Word 页面排版已取消".into()));
        }
        let snapshot = fields.clone();
        let (pagination, source_print) = tokio::task::spawn_blocking(move || {
            let rendered = output.get().ok_or("未收到 Word 页面")?;
            if environment.is_some_and(|expected| rendered.environment_sha256 != expected) {
                return Err("目录测量与最终页面的 Word 环境不一致，请重新排版".to_string());
            }
            let layout = crate::render_service::word_layout::bind_layout(
                request.map_pages.as_deref(),
                rendered.layout.clone(),
                projection.as_ref(),
            )?;
            let pdf_sha256 = sha256_hex(&rendered.pdf);
            let pdf_base64 = STANDARD.encode(&rendered.pdf);
            snapshot.check_disk()?;
            let pagination = StudioPagination {
                session_id,
                document_id: request.document_id,
                revision: request.revision,
                field_revision: snapshot.revision,
                mode: request.mode,
                engine: RenderEngineKind::Word.id_str().to_owned(),
                engine_version: result.engine_version,
                generation: generation.to_string(),
                input_sha256: rendered.input_sha256.clone(),
                environment_sha256: rendered.environment_sha256.clone(),
                pdf_sha256,
                pdf_base64,
                layout,
                direct_content,
            };
            let source_print = SourcePrint::capture(&pagination).map(Arc::new);
            Ok::<_, String>((pagination, source_print))
        })
        .await
        .map_err(|e| format!("提取页面输出失败: {e}"))??;
        let mut guard = self.inner.lock().map_err(|_| "Studio 会话锁已损坏")?;
        let entry = guard.sessions.get_mut(&fields.session_id).ok_or(STALE)?;
        if !fields.matches(&entry.fields)
            || entry.page_request.is_none_or(|(_, id)| generation != id)
        {
            return Err(STALE.into());
        }
        entry.source_print = source_print;
        entry.direct_print = direct_hash.map(|draft| DirectPrint {
            pending: None,
            input: pagination.input_sha256.clone(),
            draft,
            hints,
        });
        Ok(pagination)
    }
}
