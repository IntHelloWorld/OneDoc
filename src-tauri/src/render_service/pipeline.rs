use super::cache::{build_cache_key_material, hash_cache_key, RenderCache};
use super::protocol::{read_and_validate_pdf, WorkerOp, WorkerPidsEvent, WorkerRequest};
use super::state::{
    cancelled_result, degraded_result, QueuedJob, RenderServiceInner, TempFileCleanup,
    WorkerExecOutcome,
};
use super::transport::{
    prepare_docx_bytes_offloaded, PreparedDocx, RenderSourceInput, WorkerSession,
    GRACEFUL_STOP_WAIT_MS,
};
use super::{DetectedRenderEngine, RenderDocxPdfResult, RenderEngineKind, RenderStage};
use std::fs;
use std::future::poll_fn;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::Poll;
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use uuid::Uuid;

impl RenderServiceInner {
    pub(super) async fn process_job(
        &self,
        job: &QueuedJob,
        cancel_notify: Arc<Notify>,
        session: &mut Option<Box<dyn WorkerSession>>,
    ) -> Result<RenderDocxPdfResult, String> {
        let started = Instant::now();
        let engines = self.prober.probe();
        let active_engine = match job.preferred_engine {
            Some(req_kind) => engines.iter().find(|e| e.kind == req_kind).cloned(),
            None => engines.first().cloned(),
        };

        if self.is_active_cancelled(&job.doc_key, job.request_id) {
            self.emit_terminal_cancelled(
                &job.doc_key,
                job.request_id,
                active_engine.as_ref().map(|e| e.kind),
                0,
            );
            return Ok(cancelled_result(job.request_id, false, None));
        }

        self.emit_step(
            job,
            RenderStage::Compiling,
            active_engine.as_ref().map(|e| e.kind),
        );

        let resolved_external_path: Option<PathBuf> = match &job.source {
            RenderSourceInput::ExternalDocx { path } => {
                let p = PathBuf::from(path);
                let res = tokio::select! {
                    _ = cancel_notify.notified() => {
                        self.emit_terminal_cancelled(
                            &job.doc_key,
                            job.request_id,
                            active_engine.as_ref().map(|e| e.kind),
                            started.elapsed().as_millis() as u64,
                        );
                        return Ok(cancelled_result(job.request_id, false, None));
                    }
                    r = self.ensure_docx_from_word_file_with_options(
                        &p,
                        job.preferred_engine,
                        job.timeout_ms,
                        || self.kill_and_clear_session(session),
                    ) => r,
                };
                match res {
                    Ok(converted) => Some(converted.docx_path),
                    Err(err) => {
                        self.emit_terminal_failed(
                            &job.doc_key,
                            job.request_id,
                            active_engine.as_ref().map(|e| e.kind),
                            started.elapsed().as_millis() as u64,
                            err.clone(),
                        );
                        return Err(err);
                    }
                }
            }
            RenderSourceInput::OdCompiled(_)
            | RenderSourceInput::PrebuiltDocxBytes { .. }
            | RenderSourceInput::StudioPages { .. } => None,
        };

        let templates_dir = self
            .templates_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let prepared =
            match prepare_docx_bytes_offloaded(&job.source, resolved_external_path, templates_dir)
                .await
            {
                Ok(p) => p,
                Err(err) => {
                    self.emit_terminal_failed(
                        &job.doc_key,
                        job.request_id,
                        active_engine.as_ref().map(|e| e.kind),
                        started.elapsed().as_millis() as u64,
                        err.clone(),
                    );
                    return Err(err);
                }
            };

        if self.is_active_cancelled(&job.doc_key, job.request_id) {
            self.emit_terminal_cancelled(
                &job.doc_key,
                job.request_id,
                active_engine.as_ref().map(|e| e.kind),
                started.elapsed().as_millis() as u64,
            );
            return Ok(cancelled_result(job.request_id, false, None));
        }

        let Some(engine_info) = active_engine else {
            let elapsed = started.elapsed().as_millis() as u64;
            if let Some(req_kind) = job.preferred_engine {
                let msg = format!(
                    "未检测到已选择的渲染引擎（{}），请切换为「跟随系统默认」或其他可用引擎",
                    req_kind.display_name()
                );
                self.emit_terminal_failed(
                    &job.doc_key,
                    job.request_id,
                    Some(req_kind),
                    elapsed,
                    msg.clone(),
                );
                return Ok(degraded_result(
                    Some(req_kind),
                    None,
                    elapsed,
                    false,
                    job.request_id,
                    msg,
                ));
            }
            let msg =
                "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已切换近似预览".to_string();
            self.emit_terminal_failed(&job.doc_key, job.request_id, None, elapsed, msg.clone());
            return Ok(degraded_result(
                None,
                None,
                elapsed,
                false,
                job.request_id,
                msg,
            ));
        };

        let engine_ver_key = engine_info.version.as_deref().unwrap_or("0");
        let font_fp = self.prober.font_fingerprint();
        let key_material = build_cache_key_material(
            &prepared.sha256,
            engine_info.kind,
            engine_ver_key,
            &font_fp,
            job.markup,
            job.fields,
        );
        let key_hash = hash_cache_key(&key_material);
        let cache = match self.require_cache() {
            Ok(c) => c,
            Err(err) => {
                self.emit_terminal_failed(
                    &job.doc_key,
                    job.request_id,
                    Some(engine_info.kind),
                    started.elapsed().as_millis() as u64,
                    err.clone(),
                );
                return Err(err);
            }
        };

        self.emit_step(job, RenderStage::CheckingCache, Some(engine_info.kind));

        let hit = if job.source.fresh_output().is_some() {
            None
        } else {
            cache.lookup(&key_hash)
        };
        if let Some(hit) = hit {
            if let Some(cancelled) = self.claim_publication(job, engine_info.kind, started) {
                return Ok(cancelled);
            }
            let elapsed = started.elapsed().as_millis() as u64;
            self.emit_stage(
                &job.doc_key,
                job.request_id,
                RenderStage::Completed,
                Some(engine_info.kind),
                Some(true),
                Some(elapsed),
                None,
            );
            return Ok(RenderDocxPdfResult {
                ok: true,
                pdf_path: Some(hit.pdf_path.to_string_lossy().to_string()),
                cached: true,
                engine: Some(engine_info.kind),
                engine_version: hit.engine_version.or(engine_info.version),
                pages: hit.pages,
                duration_ms: elapsed,
                cancelled: None,
                superseded: None,
                degraded_to_approx: None,
                needs_user_open_in_word: None,
                request_id: job.request_id,
                error: None,
            });
        }

        if let Some(reason) = self.check_circuit_broken(engine_info.kind) {
            let elapsed = started.elapsed().as_millis() as u64;
            self.emit_terminal_failed(
                &job.doc_key,
                job.request_id,
                Some(engine_info.kind),
                elapsed,
                reason.clone(),
            );
            return Ok(degraded_result(
                Some(engine_info.kind),
                engine_info.version,
                elapsed,
                true,
                job.request_id,
                reason,
            ));
        }

        self.run_worker_render(
            job,
            &prepared,
            &engine_info,
            &key_hash,
            &cache,
            cancel_notify,
            session,
            started,
        )
        .await
    }

    // The single dispatcher owns the active slot until this point. Serialize
    // the decision to publish with cancel_render, without locking over disk IO.
    fn claim_publication(
        &self,
        job: &QueuedJob,
        engine: RenderEngineKind,
        started: Instant,
    ) -> Option<RenderDocxPdfResult> {
        let active = self
            .queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .take()
            .expect("dispatcher owns active render");
        debug_assert_eq!(active.doc_key, job.doc_key);
        debug_assert_eq!(active.request_id, job.request_id);
        (active.cancelled || self.is_shutting_down()).then(|| {
            self.emit_terminal_cancelled(
                &job.doc_key,
                job.request_id,
                Some(engine),
                started.elapsed().as_millis() as u64,
            );
            cancelled_result(job.request_id, false, None)
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_worker_render(
        &self,
        job: &QueuedJob,
        prepared: &PreparedDocx,
        engine_info: &DetectedRenderEngine,
        key_hash: &str,
        cache: &Arc<RenderCache>,
        cancel_notify: Arc<Notify>,
        session: &mut Option<Box<dyn WorkerSession>>,
        started: Instant,
    ) -> Result<RenderDocxPdfResult, String> {
        let tmp_dir = cache.dir().join("tmp");
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时渲染输入目录失败: {e}"))?;
        let staging_pdf =
            std::env::temp_dir().join(format!("onedoc_rs_out_{}.pdf", Uuid::new_v4()));
        let _temp_out_guard = TempFileCleanup(staging_pdf.clone());

        if session.is_none() {
            if let Err(err) = self.spawn_worker_into(session) {
                return Ok(self.fail_and_maybe_trip(
                    job,
                    engine_info.kind,
                    engine_info.version.clone(),
                    started,
                    err,
                ));
            }
        }

        self.emit_step(job, RenderStage::Rendering, Some(engine_info.kind));

        let worker_req_id = self.worker_req_seq.fetch_add(1, Ordering::Relaxed);
        let (input, _prior) = self.stage_input(job, prepared, &tmp_dir)?;
        let window = job.source.window_job().map(|job| job.request);
        let op = match &job.source {
            RenderSourceInput::StudioPages { .. } => WorkerOp::StudioPages,
            RenderSourceInput::PrebuiltDocxBytes {
                writing_pages: Some(_),
                ..
            } => WorkerOp::WritingPages,
            _ => WorkerOp::Render,
        };
        let req = WorkerRequest {
            window,
            map_pages: match &job.source {
                RenderSourceInput::StudioPages { map_pages, .. } => map_pages.clone(),
                _ => None,
            },
            id: worker_req_id,
            op,
            expected_input_sha256: (op == WorkerOp::WritingPages || window.is_some())
                .then(|| prepared.sha256.clone()),
            engine: Some(engine_info.kind),
            docx_path: Some(input.0.to_string_lossy().to_string()),
            pdf_path: Some(staging_pdf.to_string_lossy().to_string()),
            input_path: None,
            output_docx_path: None,
            markup: Some(job.markup),
            fields: Some(job.fields),
            timeout_ms: Some(job.timeout_ms),
        };

        let owned = AtomicBool::new(false);
        let mut on_pids = |ev: WorkerPidsEvent| {
            if ev.id == worker_req_id && ev.engine == engine_info.kind {
                owned.store(!ev.pids.is_empty(), Ordering::Relaxed);
                self.procs
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .office_pids = ev.pids;
            }
        };

        let outcome = {
            let active_sess = session.as_mut().expect("session spawned");
            let mut request = active_sess.run_render(req, &mut on_pids);
            let deadline = tokio::time::Instant::now() + Duration::from_millis(job.timeout_ms);
            let mut dispatched = false;
            let outcome = tokio::select! {
                biased;
                _ = cancel_notify.notified() => WorkerExecOutcome::Cancelled,
                _ = tokio::time::sleep_until(deadline) => WorkerExecOutcome::TimedOut,
                res = poll_fn(|cx| {
                    dispatched = true;
                    request.as_mut().poll(cx)
                }) => match res {
                    Ok(resp) => WorkerExecOutcome::Done(resp),
                    Err(e) => WorkerExecOutcome::TransportError(e),
                }
            };
            if matches!(outcome, WorkerExecOutcome::Cancelled)
                && dispatched
                && engine_info.kind != RenderEngineKind::LibreOffice
            {
                // COM starts out of process. Killing the worker before it
                // reports ownership can strand Word. Drain this same request,
                // including buffered reconnect events, never its output.
                let grace =
                    tokio::time::Instant::now() + Duration::from_millis(GRACEFUL_STOP_WAIT_MS);
                let drain = poll_fn(|cx| {
                    if request.as_mut().poll(cx).is_ready() || owned.load(Ordering::Relaxed) {
                        Poll::Ready(())
                    } else {
                        Poll::Pending
                    }
                });
                let _ = tokio::time::timeout_at(deadline.min(grace), drain).await;
            }
            outcome
        };

        match outcome {
            WorkerExecOutcome::Cancelled => {
                self.kill_and_clear_session(session);
                self.emit_terminal_cancelled(
                    &job.doc_key,
                    job.request_id,
                    Some(engine_info.kind),
                    started.elapsed().as_millis() as u64,
                );
                Ok(cancelled_result(job.request_id, false, None))
            }
            WorkerExecOutcome::TimedOut | WorkerExecOutcome::TransportError(_) => {
                self.kill_and_clear_session(session);
                let msg = match outcome {
                    WorkerExecOutcome::TimedOut => {
                        format!("真值渲染超时 ({}ms)，已强杀后台渲染进程", job.timeout_ms)
                    }
                    WorkerExecOutcome::TransportError(err) => err,
                    _ => unreachable!(),
                };
                let res = self.fail_and_maybe_trip(
                    job,
                    engine_info.kind,
                    engine_info.version.clone(),
                    started,
                    msg,
                );
                if res.cancelled.is_none()
                    && res.needs_user_open_in_word.is_none()
                    && !self.is_shutting_down()
                {
                    let _ = self.spawn_worker_into(session);
                }
                Ok(res)
            }
            WorkerExecOutcome::Done(resp) if !resp.ok => {
                // Keep warm office_pids tracked across warm-host renders until kill/shutdown.
                let err = resp
                    .error
                    .unwrap_or_else(|| "真值渲染进程返回失败".to_string());
                let ver = resp.engine_version.or_else(|| engine_info.version.clone());
                Ok(self.fail_and_maybe_trip(job, resp.engine, ver, started, err))
            }
            WorkerExecOutcome::Done(resp) => {
                if resp.word_pid.is_none() {
                    self.procs
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .office_pids
                        .clear();
                }
                if let Some(output) = job.source.fresh_output() {
                    if resp.id != worker_req_id || resp.engine != engine_info.kind {
                        return Err("渲染进程未返回指定引擎的页面".into());
                    }
                    let environment_sha256 = resp.environment_sha256.ok_or("缺少页面渲染环境")?;
                    let pdf = tokio::task::spawn_blocking(move || {
                        let pdf = super::protocol::read_studio_pdf(&staging_pdf)?;
                        if window.is_some()
                            && resp.window_pdf_sha256.as_ref()
                                != Some(&crate::common::crypto::sha256_hex(&pdf))
                        {
                            return Err("Word 页面输出与当前映射不一致".to_owned());
                        }
                        Ok::<_, String>(pdf)
                    })
                    .await;
                    if let Some(cancelled) = self.claim_publication(job, resp.engine, started) {
                        return Ok(cancelled);
                    }
                    let pdf = pdf.map_err(|e| format!("读取页面任务失败: {e}"))??;
                    output
                        .set(super::transport::StudioPageOutput {
                            layout: resp.layout,
                            pdf,
                            input_sha256: prepared.sha256.clone(),
                            environment_sha256,
                        })
                        .map_err(|_| "重复的页面渲染结果")?;
                    self.reset_failures(resp.engine);
                    let duration_ms = started.elapsed().as_millis() as u64;
                    self.emit_stage(
                        &job.doc_key,
                        job.request_id,
                        RenderStage::Completed,
                        Some(resp.engine),
                        Some(false),
                        Some(duration_ms),
                        None,
                    );
                    return Ok(RenderDocxPdfResult {
                        ok: true,
                        pdf_path: None,
                        cached: false,
                        engine: Some(resp.engine),
                        engine_version: resp.engine_version,
                        pages: None,
                        duration_ms,
                        cancelled: None,
                        superseded: None,
                        degraded_to_approx: None,
                        needs_user_open_in_word: None,
                        request_id: job.request_id,
                        error: None,
                    });
                }
                let (pdf_bytes, parsed_pages) = match read_and_validate_pdf(&staging_pdf) {
                    Ok(v) => v,
                    Err(err) => {
                        let ver = resp.engine_version.or_else(|| engine_info.version.clone());
                        return Ok(self.fail_and_maybe_trip(job, resp.engine, ver, started, err));
                    }
                };
                let pages = resp.pages.or(parsed_pages);
                let version = resp.engine_version.or_else(|| engine_info.version.clone());
                if let Some(cancelled) = self.claim_publication(job, resp.engine, started) {
                    return Ok(cancelled);
                }
                let cached_path =
                    match cache.put(key_hash, &pdf_bytes, pages, resp.engine, version.as_deref()) {
                        Ok(p) => p,
                        Err(err) => {
                            self.emit_terminal_failed(
                                &job.doc_key,
                                job.request_id,
                                Some(resp.engine),
                                started.elapsed().as_millis() as u64,
                                err.clone(),
                            );
                            return Err(err);
                        }
                    };
                self.reset_failures(resp.engine);
                let elapsed = started.elapsed().as_millis() as u64;
                self.emit_stage(
                    &job.doc_key,
                    job.request_id,
                    RenderStage::Completed,
                    Some(resp.engine),
                    Some(false),
                    Some(elapsed),
                    None,
                );
                Ok(RenderDocxPdfResult {
                    ok: true,
                    pdf_path: Some(cached_path.to_string_lossy().to_string()),
                    cached: false,
                    engine: Some(resp.engine),
                    engine_version: version,
                    pages,
                    duration_ms: elapsed,
                    cancelled: None,
                    superseded: None,
                    degraded_to_approx: None,
                    needs_user_open_in_word: None,
                    request_id: job.request_id,
                    error: None,
                })
            }
        }
    }

    fn spawn_worker_into(
        &self,
        session: &mut Option<Box<dyn WorkerSession>>,
    ) -> Result<(), String> {
        let mut new_sess = self.spawner.spawn()?;
        if !self.set_worker_session_procs(new_sess.worker_pid(), new_sess.shutdown_handler()) {
            // Shutdown won the race with spawn. No render request was sent.
            new_sess.kill_session(&[]);
            return Err("渲染服务正在关闭".into());
        }
        self.instance_seq.fetch_add(1, Ordering::AcqRel);
        *session = Some(new_sess);
        Ok(())
    }

    fn fail_and_maybe_trip(
        &self,
        job: &QueuedJob,
        engine: RenderEngineKind,
        engine_version: Option<String>,
        started: Instant,
        msg: String,
    ) -> RenderDocxPdfResult {
        if let Some(cancelled) = self.claim_publication(job, engine, started) {
            return cancelled;
        }
        let circuit_now = self.record_failure(engine, &msg);
        let elapsed = started.elapsed().as_millis() as u64;
        self.emit_terminal_failed(
            &job.doc_key,
            job.request_id,
            Some(engine),
            elapsed,
            msg.clone(),
        );
        degraded_result(
            Some(engine),
            engine_version,
            elapsed,
            circuit_now,
            job.request_id,
            msg,
        )
    }
}
