use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

use super::studio_session_compile::{
    compile_studio_draft_docx_bytes, count_top_level_prefix_items, filter_studio_doc_for_zone,
    normalize_dotx_content_types_in_memory, parse_validated_numbering_mode,
    studio_zone_to_slot_request,
};
use super::transport::RenderSourceInput;
use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode, RenderServiceManager};
use crate::common::fs_io::atomic_write;
use crate::docx_inspector::{
    analyze_docx_styles, apply_role_mapping_to_profile, inspect_docx_conversion_losses,
    inspect_sanitized_dotx_shell,
};
use crate::models::{
    BodyChildRange, DocDocument, DotxRoleMap, DoubleNumberingReport, OpenStudioDraftSessionRequest,
    RenderStudioDraftPdfRequest, RenderStudioDraftPdfResult, StudioAnchorMapping,
    StudioDraftSessionInfo, StudioZoneSelection, StyleProfile,
};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{
    compute_shell_hash, inspect_docx_body_structure_with_odp_bytes,
    sanitize_source_word_bytes_with_mode, SanitizedDotxShell, SlotExtractionRequest,
    MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES,
};

const STUDIO_SESSIONS_DIR_NAME: &str = "studio-sessions";
const STUDIO_RENDER_TIMEOUT_MS: u64 = 45_000;

#[derive(Clone)]
struct SessionFixedZoneOverride {
    slot_req: SlotExtractionRequest,
    shell: SanitizedDotxShell,
}

struct StudioSessionEntry {
    session_dir: PathBuf,
    source_bytes: Vec<u8>,
    base_profile: StyleProfile,
    base_role_map: DotxRoleMap,
    double_numbering: Option<DoubleNumberingReport>,
    default_doc: DocDocument,
    anchor_mappings: Vec<StudioAnchorMapping>,
    child_odp_indices: Vec<Option<usize>>,
    toc_ranges: Vec<BodyChildRange>,
    fixed_zone_override: Option<SessionFixedZoneOverride>,
    highest_revision: u64,
    completed_revision: u64,
    last_engine: Option<RenderEngineKind>,
}

#[derive(Default)]
struct StudioSessionsInner {
    sessions: HashMap<String, StudioSessionEntry>,
    orphan_cleaned_roots: Vec<PathBuf>,
}

/// Manages temporary Template Studio draft-truth comparison sessions cleanly under
/// `<app_data_dir>/studio-sessions/<session_id>/` without modifying `templates_dir`
/// or user source Word files.
#[derive(Clone, Default)]
pub struct TemplateStudioSessionManager {
    inner: Arc<Mutex<StudioSessionsInner>>,
}

pub(crate) fn studio_source_doc_key(session_id: &str) -> String {
    format!("studio-src:{session_id}")
}

pub(crate) fn studio_draft_doc_key(session_id: &str) -> String {
    format!("studio-draft:{session_id}")
}

fn validate_session_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return Err("Studio 会话 ID 不能为空且长度不得超过 96".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return Err("Studio 会话 ID 包含非法路径字符".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Studio 会话 ID 仅允许字母、数字、连字符与下划线".to_string());
    }
    Ok(trimmed.to_string())
}

fn parse_engine_kind(raw: Option<&str>) -> Result<Option<RenderEngineKind>, String> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match val.to_ascii_lowercase().as_str() {
        "word" => Ok(Some(RenderEngineKind::Word)),
        "wps" => Ok(Some(RenderEngineKind::Wps)),
        "libreoffice" => Ok(Some(RenderEngineKind::LibreOffice)),
        other => Err(format!("不支持的渲染引擎标识: {other}")),
    }
}

fn parse_source_extension(path: &Path) -> Result<&'static str, String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "docx" => Ok("docx"),
        "dotx" => Ok("dotx"),
        "doc" => Ok("doc"),
        "dot" => Ok("dot"),
        "docm" | "dotm" => Err(format!(
            "安全拦截：禁止在 Template Studio 中对比含宏文档 (.{ext})，请另存为无宏 .docx / .dotx 后导入"
        )),
        _ => Err("不支持的对比源文件格式，仅支持 .docx、.dotx、.doc 或 .dot".to_string()),
    }
}

fn stale_revision_result(
    session_id: &str,
    revision: u64,
    doc_key: String,
    scoped: bool,
    scope_label: Option<String>,
) -> RenderStudioDraftPdfResult {
    RenderStudioDraftPdfResult {
        session_id: session_id.to_string(),
        revision,
        doc_key,
        ok: false,
        cached: false,
        duration_ms: 0,
        scoped,
        pdf_path: None,
        engine: None,
        engine_version: None,
        is_truth_grade: None,
        pages: None,
        cancelled: Some(true),
        superseded: Some(true),
        degraded_to_approx: None,
        needs_user_open_in_word: None,
        scope_label,
        warnings: Vec::new(),
        slot_meta: None,
        error: Some("草稿预览请求已被更新的修订覆盖 (stale revision)".to_string()),
    }
}

impl TemplateStudioSessionManager {
    pub fn sessions_root(app_data_dir: &Path) -> PathBuf {
        app_data_dir.join(STUDIO_SESSIONS_DIR_NAME)
    }

    pub fn cleanup_orphaned_dirs(&self, app_data_dir: &Path) {
        let root = Self::sessions_root(app_data_dir);
        if !root.is_dir() {
            return;
        }
        let active_dirs: Vec<PathBuf> = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .sessions
                .values()
                .map(|s| s.session_dir.clone())
                .collect()
        };
        if let Ok(entries) = fs::read_dir(&root) {
            for item in entries.flatten() {
                let p = item.path();
                if p.is_dir() && !active_dirs.iter().any(|active| active == &p) {
                    let _ = fs::remove_dir_all(&p);
                }
            }
        }
    }

    fn ensure_startup_orphan_cleanup(&self, app_data_dir: &Path) {
        let root = Self::sessions_root(app_data_dir);
        let should_scan = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.orphan_cleaned_roots.contains(&root) {
                false
            } else {
                guard.orphan_cleaned_roots.push(root);
                true
            }
        };
        if should_scan {
            self.cleanup_orphaned_dirs(app_data_dir);
        }
    }

    pub async fn open_session(
        &self,
        app_data_dir: &Path,
        render_mgr: &RenderServiceManager,
        request: OpenStudioDraftSessionRequest,
    ) -> Result<StudioDraftSessionInfo, String> {
        self.ensure_startup_orphan_cleanup(app_data_dir);

        let src_trimmed = request.source_file_path.trim().to_string();
        if src_trimmed.is_empty() {
            return Err("请选择有效的 Word 源文档 (.docx / .dotx / .doc / .dot)".to_string());
        }
        let source_path = PathBuf::from(&src_trimmed);
        let source_kind = parse_source_extension(&source_path)?.to_string();

        let meta =
            fs::metadata(&source_path).map_err(|e| format!("无法访问源文件 {src_trimmed}: {e}"))?;
        if !meta.is_file() {
            return Err(format!("指定路径不是有效文件: {src_trimmed}"));
        }
        if meta.len() > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
            return Err("安全拦截：源 Word 文件超过 32 MiB 上限".to_string());
        }

        let session_id = match request.session_id.as_deref() {
            Some(raw) => validate_session_id(raw)?,
            None => format!("ss-{}", &Uuid::new_v4().simple().to_string()[..12]),
        };

        let converted = if matches!(source_kind.as_str(), "doc" | "dot") {
            render_mgr.ensure_docx_from_word_file(&source_path).await?
        } else {
            super::ConvertedDocxResult {
                docx_path: source_path.clone(),
                converted_from_legacy: false,
                cached: false,
                engine: None,
            }
        };

        let raw_ooxml_bytes = fs::read(&converted.docx_path).map_err(|e| {
            format!(
                "读取源文档失败 {}: {e}",
                converted.docx_path.to_string_lossy()
            )
        })?;
        if (raw_ooxml_bytes.len() as u64) > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
            return Err("安全拦截：转换后的源 Word 文档超过 32 MiB 上限".to_string());
        }

        let (normalized_bytes, dotx_normalized_in_memory) =
            normalize_dotx_content_types_in_memory(&raw_ooxml_bytes)?;

        let session_dir = Self::sessions_root(app_data_dir).join(&session_id);
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("无法创建 Studio 临时会话目录: {e}"))?;

        let source_render_path = if dotx_normalized_in_memory {
            let norm_path = session_dir.join("normalized-source.docx");
            atomic_write(&norm_path, &normalized_bytes)?;
            norm_path
        } else {
            converted.docx_path.clone()
        };

        let slot_req = studio_zone_to_slot_request(request.zone_selection.as_ref());
        let shell = sanitize_source_word_bytes_with_mode(&normalized_bytes, slot_req)?;
        let fallback_profile = request.base_profile.unwrap_or_else(preset_gov_gbt9704);
        let analysis_path_str = source_render_path.to_string_lossy().to_string();
        let mut analysis = analyze_docx_styles(&analysis_path_str, fallback_profile)?;

        let role_overrides_hash: Option<HashMap<String, String>> = request
            .role_overrides
            .as_ref()
            .filter(|m| !m.is_empty())
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect());
        if let Some(ref overrides) = role_overrides_hash {
            analysis.profile = apply_role_mapping_to_profile(&analysis, overrides);
        }

        let inspected =
            inspect_sanitized_dotx_shell(&shell, &analysis.profile, &analysis.profile.name)?;
        let effective_profile = inspected.profile.clone();
        let role_map = inspected.role_map.clone();
        let double_numbering = match analysis.double_numbering.clone() {
            Some(dn) if dn.has_native_heading_numbering => Some(dn),
            other => {
                if inspected.double_numbering.has_native_heading_numbering {
                    Some(inspected.double_numbering.clone())
                } else {
                    other.or_else(|| Some(inspected.double_numbering.clone()))
                }
            }
        };
        let exemplar_style_pool = analysis.style_pool.clone();

        let prefix_end = if shell.slot_meta.has_prefix {
            Some(count_top_level_prefix_items(&shell.prefix_xml))
        } else {
            None
        };

        let (body_structure, child_odp_indices) =
            inspect_docx_body_structure_with_odp_bytes(&normalized_bytes)?;
        let toc_ranges: Vec<BodyChildRange> =
            body_structure.toc_notices.iter().map(|n| n.range).collect();

        let loss_report = inspect_docx_conversion_losses(
            &analysis_path_str,
            &effective_profile.id,
            role_overrides_hash.as_ref(),
            prefix_end,
        )?;

        let mut warnings = analysis.warnings;
        warnings.extend(shell.warnings);
        warnings.extend(inspected.warnings);

        let source_doc_key = studio_source_doc_key(&session_id);
        let draft_doc_key = studio_draft_doc_key(&session_id);

        let replaced_entry = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.sessions.insert(
                session_id.clone(),
                StudioSessionEntry {
                    session_dir: session_dir.clone(),
                    source_bytes: normalized_bytes,
                    base_profile: effective_profile.clone(),
                    base_role_map: role_map.clone(),
                    double_numbering: double_numbering.clone(),
                    default_doc: loss_report.doc.clone(),
                    anchor_mappings: loss_report.anchor_mappings.clone(),
                    child_odp_indices,
                    toc_ranges,
                    fixed_zone_override: None,
                    highest_revision: 0,
                    completed_revision: 0,
                    last_engine: None,
                },
            )
        };
        if let Some(old) = replaced_entry {
            if old.session_dir != session_dir {
                let _ = fs::remove_dir_all(old.session_dir);
            }
        }

        Ok(StudioDraftSessionInfo {
            session_id,
            source_file_path: src_trimmed,
            source_render_path: analysis_path_str,
            source_doc_key,
            draft_doc_key,
            source_kind,
            dotx_normalized_in_memory,
            converted_from_legacy: converted.converted_from_legacy,
            profile: effective_profile,
            role_map,
            slot_meta: shell.slot_meta,
            imported_doc: loss_report.doc,
            conversion_diagnostics: loss_report.diagnostics,
            anchor_mappings: loss_report.anchor_mappings,
            warnings,
            double_numbering,
            exemplar_style_pool,
        })
    }

    pub(crate) fn get_shell_for_zone(
        &self,
        raw_session_id: &str,
        zone_selection: Option<&StudioZoneSelection>,
    ) -> Result<(SanitizedDotxShell, String), String> {
        let session_id = validate_session_id(raw_session_id)?;
        let slot_req = studio_zone_to_slot_request(zone_selection);
        let (cached_shell, source_bytes) = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .sessions
                .get(&session_id)
                .ok_or_else(|| format!("Studio 会话不存在或已关闭: {session_id}"))?;
            let matched = entry
                .fixed_zone_override
                .as_ref()
                .filter(|ov| ov.slot_req == slot_req)
                .map(|ov| ov.shell.clone());
            (matched, entry.source_bytes.clone())
        };
        let shell = match cached_shell {
            Some(sh) => sh,
            None => sanitize_source_word_bytes_with_mode(&source_bytes, slot_req)?,
        };
        let hash = compute_shell_hash(&shell);
        Ok((shell, hash))
    }

    pub(crate) fn get_source_bytes(&self, raw_session_id: &str) -> Result<Vec<u8>, String> {
        let session_id = validate_session_id(raw_session_id)?;
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .sessions
            .get(&session_id)
            .ok_or_else(|| format!("Studio 会话不存在或已关闭: {session_id}"))?;
        Ok(entry.source_bytes.clone())
    }

    pub(crate) fn get_rewritten_shell_for_zone(
        &self,
        raw_session_id: &str,
        zone_selection: Option<&StudioZoneSelection>,
    ) -> Result<Option<SanitizedDotxShell>, String> {
        let session_id = validate_session_id(raw_session_id)?;
        let slot_req = studio_zone_to_slot_request(zone_selection);
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.sessions.get(&session_id) else {
            return Ok(None);
        };
        Ok(entry
            .fixed_zone_override
            .as_ref()
            .filter(|ov| ov.slot_req == slot_req)
            .map(|ov| ov.shell.clone()))
    }

    pub(crate) fn set_rewritten_shell_for_zone(
        &self,
        raw_session_id: &str,
        zone_selection: Option<&StudioZoneSelection>,
        new_shell: SanitizedDotxShell,
    ) -> Result<(), String> {
        let session_id = validate_session_id(raw_session_id)?;
        let slot_req = studio_zone_to_slot_request(zone_selection);
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .sessions
            .get_mut(&session_id)
            .ok_or_else(|| format!("Studio 会话不存在或已关闭: {session_id}"))?;
        entry.fixed_zone_override = Some(SessionFixedZoneOverride {
            slot_req,
            shell: new_shell,
        });
        Ok(())
    }

    pub async fn render_draft_pdf(
        &self,
        render_mgr: &RenderServiceManager,
        request: RenderStudioDraftPdfRequest,
    ) -> Result<RenderStudioDraftPdfResult, String> {
        let session_id = validate_session_id(&request.session_id)?;
        let draft_doc_key = studio_draft_doc_key(&session_id);
        let preferred_engine = parse_engine_kind(request.engine.as_deref())?;
        let heading_mode =
            parse_validated_numbering_mode(request.heading_numbering_mode.as_deref())?;

        let slot_req_for_override = studio_zone_to_slot_request(request.zone_selection.as_ref());
        let (
            source_bytes,
            base_profile,
            base_role_map,
            double_numbering,
            fallback_doc,
            anchor_mappings,
            child_odp_indices,
            toc_ranges,
            override_shell,
            should_cancel_engine_switch,
        ) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .sessions
                .get_mut(&session_id)
                .ok_or_else(|| format!("Studio 会话不存在或已关闭: {session_id}"))?;

            if request.revision <= entry.highest_revision {
                let scope_label = request.preview_scope.as_ref().map(|s| s.label.clone());
                return Ok(stale_revision_result(
                    &session_id,
                    request.revision,
                    draft_doc_key,
                    request.preview_scope.is_some(),
                    scope_label,
                ));
            }
            let prev_revision = entry.highest_revision;
            entry.highest_revision = request.revision;
            let engine_switched = prev_revision > 0 && entry.last_engine != preferred_engine;
            entry.last_engine = preferred_engine;
            let matched_override = entry
                .fixed_zone_override
                .as_ref()
                .filter(|ov| ov.slot_req == slot_req_for_override)
                .map(|ov| ov.shell.clone());

            (
                entry.source_bytes.clone(),
                entry.base_profile.clone(),
                entry.base_role_map.clone(),
                entry.double_numbering.clone(),
                entry.default_doc.clone(),
                entry.anchor_mappings.clone(),
                entry.child_odp_indices.clone(),
                entry.toc_ranges.clone(),
                matched_override,
                engine_switched,
            )
        };

        // Coalesce-Only invariant: NEVER cancel active COM render on ordinary draft edits.
        // Only cancel queued/active job when explicitly switching rendering engine.
        if should_cancel_engine_switch {
            render_mgr.cancel_render(&draft_doc_key, None);
        }

        let target_doc = match request.doc {
            Some(explicit) => explicit,
            None => filter_studio_doc_for_zone(
                &fallback_doc,
                &anchor_mappings,
                &child_odp_indices,
                &toc_ranges,
                request.zone_selection.as_ref(),
            ),
        };
        let compiled_out = {
            let sid = session_id.clone();
            let eff_profile = request.effective_profile.clone();
            let role_ov = request.role_map.clone();
            let zone = request.zone_selection.clone();
            let scope = request.preview_scope.clone();
            tokio::task::spawn_blocking(move || {
                compile_studio_draft_docx_bytes(
                    &source_bytes,
                    &sid,
                    &base_profile,
                    &base_role_map,
                    double_numbering.as_ref(),
                    &eff_profile,
                    role_ov.as_ref(),
                    heading_mode.as_deref(),
                    &target_doc,
                    zone.as_ref(),
                    scope.as_ref(),
                    override_shell,
                )
            })
            .await
            .map_err(|e| format!("编译 Studio 草稿 .docx 任务失败: {e}"))??
        };
        let compiled_bytes = compiled_out.bytes;
        let compile_warnings = compiled_out.warnings;
        let scoped = compiled_out.scoped;
        let scope_label = compiled_out.scope_label;
        let slot_meta = compiled_out.slot_meta;

        let stale_before_enqueue = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .sessions
                .get(&session_id)
                .is_none_or(|e| request.revision < e.highest_revision)
        };
        if stale_before_enqueue {
            return Ok(stale_revision_result(
                &session_id,
                request.revision,
                draft_doc_key,
                scoped,
                scope_label,
            ));
        }

        let timeout_ms = request
            .timeout_ms
            .unwrap_or(STUDIO_RENDER_TIMEOUT_MS)
            .clamp(3_000, 180_000);
        let raw_res = render_mgr
            .enqueue_render_job(
                draft_doc_key.clone(),
                Some(request.revision),
                RenderSourceInput::PrebuiltDocxBytes {
                    bytes: compiled_bytes,
                },
                preferred_engine,
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                timeout_ms,
            )
            .await?;

        let superseded_after = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            match guard.sessions.get_mut(&session_id) {
                None => true,
                Some(entry) => {
                    if request.revision < entry.completed_revision {
                        true
                    } else {
                        if raw_res.ok && request.revision > entry.completed_revision {
                            entry.completed_revision = request.revision;
                        }
                        false
                    }
                }
            }
        };
        if superseded_after && raw_res.ok {
            return Ok(stale_revision_result(
                &session_id,
                request.revision,
                draft_doc_key,
                scoped,
                scope_label,
            ));
        }

        Ok(RenderStudioDraftPdfResult {
            session_id,
            revision: request.revision,
            doc_key: draft_doc_key,
            ok: raw_res.ok,
            cached: raw_res.cached,
            duration_ms: raw_res.duration_ms,
            scoped,
            pdf_path: raw_res.pdf_path,
            engine: raw_res.engine.map(|e| e.id_str().to_string()),
            engine_version: raw_res.engine_version,
            is_truth_grade: raw_res.engine.map(|e| e.is_truth_grade()),
            pages: raw_res.pages,
            cancelled: raw_res.cancelled,
            superseded: raw_res.superseded,
            degraded_to_approx: raw_res.degraded_to_approx,
            needs_user_open_in_word: raw_res.needs_user_open_in_word,
            scope_label,
            warnings: compile_warnings,
            slot_meta: Some(slot_meta),
            error: raw_res.error,
        })
    }

    pub fn close_session(
        &self,
        render_mgr: &RenderServiceManager,
        session_id: &str,
    ) -> Result<bool, String> {
        let valid_id = validate_session_id(session_id)?;
        let src_key = studio_source_doc_key(&valid_id);
        let draft_key = studio_draft_doc_key(&valid_id);
        render_mgr.cancel_render(&src_key, None);
        render_mgr.cancel_render(&draft_key, None);

        let removed = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.sessions.remove(&valid_id)
        };
        if let Some(entry) = removed {
            let _ = fs::remove_dir_all(entry.session_dir);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn stop_sync(&self) {
        let drained: Vec<StudioSessionEntry> = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.sessions.drain().map(|(_, v)| v).collect()
        };
        for entry in drained {
            let _ = fs::remove_dir_all(entry.session_dir);
        }
    }

    #[cfg(test)]
    pub(super) fn session_dir_of(&self, session_id: &str) -> Option<PathBuf> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .sessions
            .get(session_id)
            .map(|e| e.session_dir.clone())
    }
}
