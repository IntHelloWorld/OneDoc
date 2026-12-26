use super::cache::RenderCache;
use super::protocol::WorkerResponse;
use super::transport::{
    EngineProber, PidKiller, ProgressSink, RenderSourceInput, ShutdownHandler, WorkerSession,
    WorkerSpawner,
};
use super::{
    RenderDocxPdfResult, RenderEngineKind, RenderFieldsMode, RenderMarkupMode, RenderProgressEvent,
    RenderStage,
};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, Notify};

pub(super) const DEFAULT_MAX_CONSECUTIVE_FAILURES: u32 = 3;
const PROGRESS_DEBOUNCE_WINDOW: Duration = Duration::from_millis(40);

pub(super) struct QueuedJob {
    pub(super) doc_key: String,
    pub(super) request_id: Option<u64>,
    pub(super) source: RenderSourceInput,
    pub(super) preferred_engine: Option<RenderEngineKind>,
    pub(super) markup: RenderMarkupMode,
    pub(super) fields: RenderFieldsMode,
    pub(super) timeout_ms: u64,
    pub(super) reply_tx: oneshot::Sender<Result<RenderDocxPdfResult, String>>,
}

pub(super) struct ActiveJobMeta {
    pub(super) doc_key: String,
    pub(super) request_id: Option<u64>,
    pub(super) cancelled: bool,
    pub(super) cancel_notify: Arc<Notify>,
}

#[derive(Default)]
pub(super) struct QueueState {
    pub(super) window: Option<super::studio_window::ActiveWindow>,
    pub(super) pending_order: VecDeque<String>,
    pub(super) pending_by_key: HashMap<String, QueuedJob>,
    pub(super) active: Option<ActiveJobMeta>,
    pub(super) dispatcher_started: bool,
    pub(super) last_progress_emit: HashMap<(String, RenderStage), Instant>,
}

#[derive(Default)]
pub(super) struct TrackedWorkerProcs {
    pub(super) worker_pid: Option<u32>,
    pub(super) office_pids: Vec<u32>,
    pub(super) shutdown_handler: Option<ShutdownHandler>,
    pub(super) shutting_down: bool,
}

#[derive(Default, Clone)]
pub(super) struct EngineCircuitState {
    pub(super) consecutive_failures: u32,
    pub(super) broken: bool,
    pub(super) reason: Option<String>,
}

#[derive(Default)]
pub(super) struct CircuitBreakerState {
    pub(super) by_engine: HashMap<RenderEngineKind, EngineCircuitState>,
}

pub(super) struct TempFileCleanup(pub(super) PathBuf);
impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) struct RenderServiceConfig {
    pub(super) max_consecutive_failures: u32,
}

impl Default for RenderServiceConfig {
    fn default() -> Self {
        Self {
            max_consecutive_failures: DEFAULT_MAX_CONSECUTIVE_FAILURES,
        }
    }
}

pub(super) enum WorkerExecOutcome {
    Done(WorkerResponse),
    Cancelled,
    TimedOut,
    TransportError(String),
}

pub(super) struct RenderServiceInner {
    pub(super) queue: Mutex<QueueState>,
    pub(super) work_notify: Notify,
    pub(super) procs: Mutex<TrackedWorkerProcs>,
    pub(super) circuit: Mutex<CircuitBreakerState>,
    pub(super) cache: Mutex<Option<Arc<RenderCache>>>,
    pub(super) templates_dir: Mutex<Option<PathBuf>>,
    pub(super) progress_sink: Mutex<Option<ProgressSink>>,
    pub(super) doc_convert_lock: tokio::sync::Mutex<()>,
    pub(super) instance_seq: AtomicU64,
    pub(super) worker_req_seq: AtomicU64,
    pub(super) spawner: Arc<dyn WorkerSpawner>,
    pub(super) prober: Arc<dyn EngineProber>,
    pub(super) pid_killer: PidKiller,
    pub(super) config: RenderServiceConfig,
}

impl RenderServiceInner {
    pub(super) fn current_instance_id(&self) -> u64 {
        self.instance_seq.load(Ordering::Acquire).max(1)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn emit_stage(
        &self,
        doc_key: &str,
        request_id: Option<u64>,
        stage: RenderStage,
        engine: Option<RenderEngineKind>,
        cached: Option<bool>,
        duration_ms: Option<u64>,
        message: Option<String>,
    ) {
        let is_terminal = matches!(
            stage,
            RenderStage::Completed | RenderStage::Cancelled | RenderStage::Failed
        );
        if !is_terminal {
            let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
            let key = (doc_key.to_string(), stage);
            let now = Instant::now();
            if q.last_progress_emit
                .get(&key)
                .is_some_and(|&last| now.duration_since(last) < PROGRESS_DEBOUNCE_WINDOW)
            {
                return;
            }
            q.last_progress_emit.insert(key, now);
        }
        let sink = self
            .progress_sink
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(cb) = sink {
            cb(RenderProgressEvent {
                doc_key: doc_key.to_string(),
                request_id,
                instance_id: self.current_instance_id(),
                stage,
                engine,
                cached,
                duration_ms,
                message,
            });
        }
    }

    pub(super) fn emit_step(
        &self,
        job: &QueuedJob,
        stage: RenderStage,
        engine: Option<RenderEngineKind>,
    ) {
        self.emit_stage(
            &job.doc_key,
            job.request_id,
            stage,
            engine,
            None,
            None,
            None,
        );
    }

    pub(super) fn emit_terminal_cancelled(
        &self,
        doc_key: &str,
        request_id: Option<u64>,
        engine: Option<RenderEngineKind>,
        elapsed_ms: u64,
    ) {
        self.emit_stage(
            doc_key,
            request_id,
            RenderStage::Cancelled,
            engine,
            None,
            Some(elapsed_ms),
            Some("渲染已取消".to_string()),
        );
    }

    pub(super) fn emit_terminal_failed(
        &self,
        doc_key: &str,
        request_id: Option<u64>,
        engine: Option<RenderEngineKind>,
        elapsed_ms: u64,
        msg: String,
    ) {
        self.emit_stage(
            doc_key,
            request_id,
            RenderStage::Failed,
            engine,
            None,
            Some(elapsed_ms),
            Some(msg),
        );
    }

    pub(super) fn is_active_cancelled(&self, doc_key: &str, request_id: Option<u64>) -> bool {
        let q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        q.active
            .as_ref()
            .is_some_and(|a| a.doc_key == doc_key && a.request_id == request_id && a.cancelled)
    }

    pub(super) fn set_worker_session_procs(
        &self,
        pid: Option<u32>,
        shutdown_handler: Option<ShutdownHandler>,
    ) -> bool {
        let mut procs = self.procs.lock().unwrap_or_else(|e| e.into_inner());
        if procs.shutting_down {
            return false;
        }
        procs.worker_pid = pid;
        procs.shutdown_handler = shutdown_handler;
        procs.office_pids.clear();
        true
    }

    pub(super) fn is_shutting_down(&self) -> bool {
        self.procs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .shutting_down
    }

    pub(super) fn kill_and_clear_session(&self, session: &mut Option<Box<dyn WorkerSession>>) {
        let office_pids = {
            let mut procs = self.procs.lock().unwrap_or_else(|e| e.into_inner());
            procs.worker_pid = None;
            procs.shutdown_handler = None;
            std::mem::take(&mut procs.office_pids)
        };
        if let Some(mut s) = session.take() {
            s.kill_session(&office_pids);
        } else if !office_pids.is_empty() {
            (self.pid_killer)(&office_pids);
        }
    }

    pub(super) fn check_circuit_broken(&self, engine: RenderEngineKind) -> Option<String> {
        let c = self.circuit.lock().unwrap_or_else(|e| e.into_inner());
        c.by_engine.get(&engine).and_then(|entry| {
            entry.broken.then(|| {
                entry.reason.clone().unwrap_or_else(|| {
                    format!(
                        "{} 真值渲染连续失败已触发熔断，建议在外部应用中打开一次文档或使用近似预览",
                        engine.display_name()
                    )
                })
            })
        })
    }

    pub(super) fn record_failure(&self, engine: RenderEngineKind, err: &str) -> bool {
        let mut c = self.circuit.lock().unwrap_or_else(|e| e.into_inner());
        let entry = c.by_engine.entry(engine).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        if entry.consecutive_failures >= self.config.max_consecutive_failures {
            entry.broken = true;
            entry.reason = Some(format!(
                "连续 {} 次 {} 真值渲染失败（{err}），建议在外部应用中打开一次文档或降级为近似预览",
                entry.consecutive_failures,
                engine.display_name()
            ));
        }
        entry.broken
    }

    pub(super) fn reset_failures(&self, engine: RenderEngineKind) {
        let mut c = self.circuit.lock().unwrap_or_else(|e| e.into_inner());
        c.by_engine.remove(&engine);
    }

    pub(super) fn circuit_state_for(
        &self,
        engine: Option<RenderEngineKind>,
    ) -> (bool, Option<String>) {
        let Some(kind) = engine else {
            return (false, None);
        };
        let c = self.circuit.lock().unwrap_or_else(|e| e.into_inner());
        match c.by_engine.get(&kind) {
            Some(entry) => (entry.broken, entry.reason.clone()),
            None => (false, None),
        }
    }

    pub(super) fn require_cache(&self) -> Result<Arc<RenderCache>, String> {
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref c) = *guard {
            return Ok(c.clone());
        }
        let arc = Arc::new(RenderCache::new(
            std::env::temp_dir().join("onedoc_render_cache"),
        ));
        *guard = Some(arc.clone());
        Ok(arc)
    }
}

pub(super) fn cancelled_result(
    request_id: Option<u64>,
    superseded: bool,
    error: Option<String>,
) -> RenderDocxPdfResult {
    RenderDocxPdfResult {
        ok: false,
        pdf_path: None,
        cached: false,
        engine: None,
        engine_version: None,
        pages: None,
        duration_ms: 0,
        cancelled: Some(true),
        superseded: superseded.then_some(true),
        degraded_to_approx: None,
        needs_user_open_in_word: None,
        request_id,
        error,
    }
}

pub(super) fn degraded_result(
    engine: Option<RenderEngineKind>,
    engine_version: Option<String>,
    duration_ms: u64,
    circuit_now: bool,
    request_id: Option<u64>,
    error: String,
) -> RenderDocxPdfResult {
    RenderDocxPdfResult {
        ok: false,
        pdf_path: None,
        cached: false,
        engine,
        engine_version,
        pages: None,
        duration_ms,
        cancelled: None,
        superseded: None,
        degraded_to_approx: Some(true),
        needs_user_open_in_word: circuit_now.then_some(true),
        request_id,
        error: Some(error),
    }
}
