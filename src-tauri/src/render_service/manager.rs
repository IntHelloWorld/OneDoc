use super::cache::{RenderCache, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_MAX_ENTRIES};
use super::engines::build_engines_status;
use super::state::{
    cancelled_result, ActiveJobMeta, CircuitBreakerState, QueueState, QueuedJob,
    RenderServiceConfig, RenderServiceInner, TrackedWorkerProcs,
};
use super::transport::{
    force_kill_os_pids, validate_render_request, EngineProber, LiveEngineProber, PidKiller,
    ProgressSink, SubprocessWorkerSpawner, WorkerSession, WorkerSpawner,
};
use super::{
    CancelRenderResult, RenderDocxPdfRequest, RenderDocxPdfResult, RenderEnginesStatus,
    RenderFieldsMode, RenderMarkupMode, RenderStage, RENDER_PROGRESS_EVENT_NAME,
};
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, Notify};

#[derive(Clone)]
pub struct RenderServiceManager {
    pub(super) inner: Arc<RenderServiceInner>,
}

impl Default for RenderServiceManager {
    fn default() -> Self {
        Self::with_deps_and_killer(
            None,
            Arc::new(SubprocessWorkerSpawner),
            Arc::new(LiveEngineProber),
            None,
            Arc::new(force_kill_os_pids),
            RenderServiceConfig::default(),
        )
    }
}

impl RenderServiceManager {
    #[cfg(test)]
    pub(super) fn with_deps(
        cache_dir: Option<(PathBuf, u64, usize)>,
        spawner: Arc<dyn WorkerSpawner>,
        prober: Arc<dyn EngineProber>,
        progress_sink: Option<ProgressSink>,
        config: RenderServiceConfig,
    ) -> Self {
        Self::with_deps_and_killer(
            cache_dir,
            spawner,
            prober,
            progress_sink,
            Arc::new(force_kill_os_pids),
            config,
        )
    }

    pub(super) fn with_deps_and_killer(
        cache_dir: Option<(PathBuf, u64, usize)>,
        spawner: Arc<dyn WorkerSpawner>,
        prober: Arc<dyn EngineProber>,
        progress_sink: Option<ProgressSink>,
        pid_killer: PidKiller,
        config: RenderServiceConfig,
    ) -> Self {
        let cache = cache_dir.map(|(dir, max_bytes, max_entries)| {
            Arc::new(RenderCache::with_limits(dir, max_bytes, max_entries))
        });
        Self {
            inner: Arc::new(RenderServiceInner {
                queue: Mutex::new(QueueState::default()),
                work_notify: Notify::new(),
                procs: Mutex::new(TrackedWorkerProcs::default()),
                circuit: Mutex::new(CircuitBreakerState::default()),
                cache: Mutex::new(cache),
                templates_dir: Mutex::new(None),
                progress_sink: Mutex::new(progress_sink),
                doc_convert_lock: tokio::sync::Mutex::new(()),
                instance_seq: AtomicU64::new(0),
                worker_req_seq: AtomicU64::new(1),
                spawner,
                prober,
                pid_killer,
                config,
            }),
        }
    }

    #[cfg(test)]
    pub(super) fn tracked_office_pids(&self) -> Vec<u32> {
        self.inner
            .procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .office_pids
            .clone()
    }

    pub fn bind_app_cache_if_unset(&self, app: &AppHandle) -> Result<(), String> {
        let mut guard = self.inner.cache.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let base = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
            *guard = Some(Arc::new(RenderCache::with_limits(
                base.join("render-cache"),
                DEFAULT_CACHE_MAX_BYTES,
                DEFAULT_CACHE_MAX_ENTRIES,
            )));
        }
        Ok(())
    }

    pub fn bind_app_templates_dir_if_unset(&self, app: &AppHandle) -> Result<(), String> {
        let mut guard = self
            .inner
            .templates_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let base = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
            *guard = Some(base.join("templates"));
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn set_templates_dir(&self, dir: PathBuf) {
        *self
            .inner
            .templates_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(dir);
    }

    pub fn bind_app_progress_emitter(&self, app: &AppHandle) {
        let mut guard = self
            .inner
            .progress_sink
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let app_clone = app.clone();
            *guard = Some(Arc::new(move |ev| {
                let _ = app_clone.emit(RENDER_PROGRESS_EVENT_NAME, ev);
            }));
        }
    }

    pub fn get_render_engines(&self) -> RenderEnginesStatus {
        let engines = self.inner.prober.probe();
        let (broken, reason) = self
            .inner
            .circuit_state_for(engines.first().map(|e| e.kind));
        build_engines_status(engines, broken, reason)
    }

    pub fn cancel_render(&self, doc_key: &str, request_id: Option<u64>) -> CancelRenderResult {
        let trimmed = doc_key.trim().to_string();
        let mut removed_job: Option<QueuedJob> = None;
        let mut cancelled_active = false;
        let mut active_cancel_notify: Option<Arc<Notify>> = None;

        {
            let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = q.pending_by_key.get(&trimmed) {
                if request_id.is_none_or(|id| existing.request_id == Some(id)) {
                    removed_job = q.pending_by_key.remove(&trimmed);
                    q.pending_order.retain(|k| k != &trimmed);
                }
            }
            if let Some(ref mut act) = q.active {
                if act.doc_key == trimmed && request_id.is_none_or(|id| act.request_id == Some(id))
                {
                    act.cancelled = true;
                    cancelled_active = true;
                    active_cancel_notify = Some(act.cancel_notify.clone());
                }
            }
        }

        let cancelled_queued = if let Some(job) = removed_job {
            self.inner
                .emit_terminal_cancelled(&job.doc_key, job.request_id, None, 0);
            let _ = job
                .reply_tx
                .send(Ok(cancelled_result(job.request_id, false, None)));
            true
        } else {
            false
        };

        if let Some(notify) = active_cancel_notify {
            // There is one dispatcher. Keep the permit if compilation has
            // finished but the worker future has not yet been polled.
            notify.notify_one();
        }

        CancelRenderResult {
            doc_key: trimmed,
            cancelled_queued,
            cancelled_active,
            request_id,
        }
    }

    pub async fn render_docx_pdf(
        &self,
        request: RenderDocxPdfRequest,
    ) -> Result<RenderDocxPdfResult, String> {
        let spec = validate_render_request(request)?;
        self.enqueue_render_job(
            spec.doc_key,
            spec.request_id,
            spec.source,
            spec.preferred_engine,
            spec.markup,
            spec.fields,
            spec.timeout_ms,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn enqueue_render_job(
        &self,
        doc_key: String,
        request_id: Option<u64>,
        source: super::transport::RenderSourceInput,
        preferred_engine: Option<super::RenderEngineKind>,
        markup: RenderMarkupMode,
        fields: RenderFieldsMode,
        timeout_ms: u64,
    ) -> Result<RenderDocxPdfResult, String> {
        self.ensure_dispatcher_started();

        let (tx, rx) = oneshot::channel();
        let job = QueuedJob {
            doc_key: doc_key.clone(),
            request_id,
            source,
            preferred_engine,
            markup,
            fields,
            timeout_ms,
            reply_tx: tx,
        };

        let superseded_job = {
            let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
            // Check under the queue lock. Retirement drops the session's
            // only strong reference before cancelling under this same lock.
            // No delayed job can displace a newer request after that point.
            if self.inner.is_shutting_down() || job.source.page_retired() {
                return Ok(cancelled_result(request_id, false, None));
            }
            let prev = q.pending_by_key.insert(doc_key.clone(), job);
            if prev.is_none() {
                q.pending_order.push_back(doc_key.clone());
            }
            prev
        };

        if let Some(old) = superseded_job {
            let _ = old.reply_tx.send(Ok(cancelled_result(
                old.request_id,
                true,
                Some("已被更新的渲染请求覆盖".to_string()),
            )));
        }

        self.inner.emit_stage(
            &doc_key,
            request_id,
            RenderStage::Queued,
            None,
            None,
            None,
            None,
        );
        self.inner.work_notify.notify_one();

        rx.await.map_err(|_| "渲染调度队列提前关闭".to_string())?
    }

    pub fn stop_sync(&self) {
        let shutdown_handler = {
            let mut procs = self.inner.procs.lock().unwrap_or_else(|e| e.into_inner());
            if procs.shutting_down {
                return;
            }
            procs.shutting_down = true;
            procs.shutdown_handler.take()
        };

        // Cancellation can force-stop the worker while graceful shutdown is
        // waiting. Keep ownership available to whichever path cleans up first.
        let graceful_ok = shutdown_handler.is_some_and(|cb| cb());
        let (worker_pid, office_pids) = {
            let mut procs = self.inner.procs.lock().unwrap_or_else(|e| e.into_inner());
            (
                procs.worker_pid.take(),
                std::mem::take(&mut procs.office_pids),
            )
        };
        if !graceful_ok {
            if !office_pids.is_empty() {
                (self.inner.pid_killer)(&office_pids);
            }
            if let Some(pid) = worker_pid {
                (self.inner.pid_killer)(&[pid]);
            }
        }

        let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut act) = q.active {
            act.cancelled = true;
            act.cancel_notify.notify_one();
        }
        for (_, job) in q.pending_by_key.drain() {
            let _ = job
                .reply_tx
                .send(Ok(cancelled_result(job.request_id, false, None)));
        }
        q.pending_order.clear();
        self.inner.work_notify.notify_waiters();
    }

    fn ensure_dispatcher_started(&self) {
        let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.dispatcher_started {
            return;
        }
        q.dispatcher_started = true;
        drop(q);

        let mgr = self.clone();
        tokio::spawn(async move {
            mgr.dispatcher_loop().await;
        });
    }

    async fn dispatcher_loop(self) {
        let mut session: Option<Box<dyn WorkerSession>> = None;

        loop {
            let (next_job, warm, retire) = {
                let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
                if self.inner.is_shutting_down() {
                    break;
                }
                let popped = loop {
                    let Some(next_key) = q.pending_order.pop_front() else {
                        break None;
                    };
                    if let Some(job) = q.pending_by_key.remove(&next_key) {
                        break Some(job);
                    }
                };
                if let Some(ref job) = popped {
                    q.active = Some(ActiveJobMeta {
                        doc_key: job.doc_key.clone(),
                        request_id: job.request_id,
                        cancelled: false,
                        cancel_notify: Arc::new(Notify::new()),
                    });
                }
                let retire = q.window.as_ref().is_some_and(|w| w.retire);
                (popped, q.window.is_some(), retire)
            };
            if retire {
                self.inner.close_window_worker(&mut session).await;
            }

            let Some(job) = next_job else {
                if self.inner.is_shutting_down() {
                    break;
                }
                let wait = self.inner.work_notify.notified();
                if warm && !retire {
                    if tokio::time::timeout(std::time::Duration::from_secs(300), wait)
                        .await
                        .is_err()
                    {
                        self.inner.close_window_worker(&mut session).await;
                    }
                } else {
                    wait.await;
                }
                continue;
            };

            let cancel_notify = {
                let q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
                q.active.as_ref().map(|a| a.cancel_notify.clone())
            }
            .unwrap_or_else(|| Arc::new(Notify::new()));

            let res = self
                .inner
                .process_job(&job, cancel_notify, &mut session)
                .await;

            {
                let mut q = self.inner.queue.lock().unwrap_or_else(|e| e.into_inner());
                if !res.as_ref().is_ok_and(|out| out.ok) {
                    if let Some(lease) = q.window.as_mut() {
                        lease.retire = true;
                    }
                }
                q.active = None;
            }
            let _ = job.reply_tx.send(res);
        }

        self.inner.kill_and_clear_session(&mut session);
        self.inner
            .queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .window
            .take();
    }
}
