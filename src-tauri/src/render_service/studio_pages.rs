use super::*;
use crate::common::crypto::sha256_hex;
use crate::models::{
    DocDocument, RenderStudioPagesRequest, StudioDirectContent, StudioDirectDraft, StudioPageDraft,
    StudioPageMode, StudioPagination,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::sync::OnceLock;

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

impl TemplateStudioSessionManager {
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
            (StudioPageMode::Authoring, None, Some(draft))
                if request.document_id == studio_draft_doc_key(&session_id) =>
            {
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

        if let Some(pages) = &request.map_pages {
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
            entry.page_request = Some((request.revision, generation));
            (
                entry.fields.clone(),
                entry.base_profile.clone(),
                entry.base_role_map.clone(),
                entry.double_numbering.clone(),
            )
        };

        let snapshot = fields.clone();
        let map_requested = request.map_pages.is_some();
        let (bytes, projection, direct_content) = tokio::task::spawn_blocking(move || {
            snapshot.check_disk()?;
            let project = |bytes: &[u8], doc: &DocDocument, ledger| {
                map_requested
                    .then(|| {
                        crate::render_service::word_layout::Projection::new(bytes, doc, ledger)
                    })
                    .transpose()
            };
            let (bytes, projection, direct_content) = match source {
                PageSource::Reference => ((*snapshot.bytes).clone(), None, None),
                PageSource::Direct(draft) => {
                    let master =
                        crate::render_service::studio_authoring::compile(&snapshot, *draft)?;
                    let projection = project(&master.bytes, &master.doc, master.ledger)?;
                    (
                        master.bytes,
                        projection,
                        Some(StudioDirectContent {
                            base_hash: master.base_hash,
                            blocks: master.doc.blocks,
                            protection: master.protection,
                            form: master.form,
                        }),
                    )
                }
                PageSource::Explicit(draft) => {
                    crate::style_store::validate_style_profile(&draft.effective_profile)?;
                    let mode =
                        parse_validated_numbering_mode(draft.heading_numbering_mode.as_deref())?;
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
                    let projection = project(&compiled.bytes, &draft.doc, compiled.ledger)?;
                    (compiled.bytes, projection, None)
                }
            };
            crate::render_service::check_print_source(&bytes)?;
            Ok::<_, String>((bytes, projection, direct_content))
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
        if !result.ok || result.cached || result.engine != Some(RenderEngineKind::Word) {
            return Err(result
                .error
                .unwrap_or_else(|| "Microsoft Word 页面排版已取消".into()));
        }
        let snapshot = fields.clone();
        let pagination = tokio::task::spawn_blocking(move || {
            let rendered = output.get().ok_or("未收到 Word 页面")?;
            let layout = crate::render_service::word_layout::bind_layout(
                request.map_pages.as_deref(),
                rendered.layout.clone(),
                projection.as_ref(),
            )?;
            let pdf_sha256 = sha256_hex(&rendered.pdf);
            let pdf_base64 = STANDARD.encode(&rendered.pdf);
            snapshot.check_disk()?;
            Ok::<_, String>(StudioPagination {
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
            })
        })
        .await
        .map_err(|e| format!("提取页面输出失败: {e}"))??;
        self.check_page_ticket(&fields, generation)?;
        Ok(pagination)
    }
}
