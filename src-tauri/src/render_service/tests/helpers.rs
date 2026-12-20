use super::super::protocol::{WorkerOp, WorkerPidsEvent, WorkerRequest, WorkerResponse};
use super::super::transport::{
    BoxFuture, EngineProber, ShutdownHandler, WorkerSession, WorkerSpawner,
};
use super::super::*;
use crate::docx_compiler::compile_docx_bytes;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_modern_report;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub(super) fn minimal_pdf_bytes(marker: &str) -> Vec<u8> {
    format!("%PDF-1.4\n% {marker}\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n").into_bytes()
}

pub(super) fn minimal_docx_bytes(marker: &str) -> Vec<u8> {
    let style = preset_modern_report();
    let doc = sample_doc("doc-mock-conv", marker);
    compile_docx_bytes(&doc, &style).expect("compile minimal mock docx")
}

pub(super) fn sample_doc(id: &str, text: &str) -> DocDocument {
    DocDocument {
        id: id.to_string(),
        title: "渲染测试文档".to_string(),
        style_profile_id: "modern-report".to_string(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun {
                field_ref: None,
                math: None,
                text: text.to_string(),
                bold: None,
                italic: None,
                underline: None,
                superscript: None,
                typography: None,
                code: None,
                color: None,
            }],
            align: None,
            indent: None,
        }],
    }
}

#[derive(Clone)]
pub(super) enum Behavior {
    Success {
        delay_ms: u64,
        pages: u32,
        office_pids: Vec<u32>,
    },
    Hang {
        delay_ms: u64,
        office_pids: Vec<u32>,
    },
    Fail(String),
}

pub(super) struct FakeProber {
    pub(super) engines: Vec<DetectedRenderEngine>,
}

impl EngineProber for FakeProber {
    fn probe(&self) -> Vec<DetectedRenderEngine> {
        self.engines.clone()
    }
    fn font_fingerprint(&self) -> String {
        "fp-test-v1".to_string()
    }
}

pub(super) fn word_prober() -> Arc<dyn EngineProber> {
    Arc::new(FakeProber {
        engines: vec![DetectedRenderEngine {
            kind: RenderEngineKind::Word,
            display_name: "Microsoft Word".to_string(),
            version: Some("16.0".to_string()),
            is_truth_grade: true,
            is_default_docx_host: true,
        }],
    })
}

#[derive(Default)]
pub(super) struct FakeStats {
    pub(super) spawn_count: AtomicUsize,
    pub(super) executed_requests: Mutex<Vec<WorkerRequest>>,
    pub(super) killed_office_pids: Mutex<Vec<Vec<u32>>>,
    pub(super) kill_count: AtomicUsize,
    pub(super) graceful_shutdown_calls: AtomicUsize,
    pub(super) graceful_shutdown_succeeds: AtomicBool,
}

pub(super) struct ScriptedSpawner {
    behaviors: Mutex<Vec<Behavior>>,
    stats: Arc<FakeStats>,
}

impl ScriptedSpawner {
    pub(super) fn new(behaviors: Vec<Behavior>) -> (Arc<Self>, Arc<FakeStats>) {
        let stats = Arc::new(FakeStats::default());
        (
            Arc::new(Self {
                behaviors: Mutex::new(behaviors),
                stats: stats.clone(),
            }),
            stats,
        )
    }
}

struct ScriptedSession {
    worker_pid: u32,
    spawner: Arc<ScriptedSpawner>,
}

// Route spawn through Arc<ScriptedSpawner> so sessions pop from shared queue.
pub(super) struct SharedScriptedSpawner(pub(super) Arc<ScriptedSpawner>);

impl WorkerSpawner for SharedScriptedSpawner {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
        let idx = self.0.stats.spawn_count.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(Box::new(ScriptedSession {
            worker_pid: 50_000 + idx as u32,
            spawner: self.0.clone(),
        }))
    }
}

impl WorkerSession for ScriptedSession {
    fn worker_pid(&self) -> Option<u32> {
        Some(self.worker_pid)
    }

    fn shutdown_handler(&self) -> Option<ShutdownHandler> {
        let stats = self.spawner.stats.clone();
        Some(Arc::new(move || {
            stats.graceful_shutdown_calls.fetch_add(1, Ordering::SeqCst);
            stats.graceful_shutdown_succeeds.load(Ordering::SeqCst)
        }))
    }

    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
        Box::pin(async move {
            self.spawner
                .stats
                .executed_requests
                .lock()
                .unwrap()
                .push(req.clone());

            let behavior = {
                let mut list = self.spawner.behaviors.lock().unwrap();
                if list.is_empty() {
                    Behavior::Success {
                        delay_ms: 5,
                        pages: 1,
                        office_pids: vec![91_001],
                    }
                } else {
                    list.remove(0)
                }
            };

            let engine = req.engine.unwrap_or(RenderEngineKind::Word);
            match behavior {
                Behavior::Success {
                    delay_ms,
                    pages,
                    office_pids,
                } => {
                    on_pids(WorkerPidsEvent {
                        id: req.id,
                        event: "worker_pids".to_string(),
                        engine,
                        word_pid: office_pids.first().copied(),
                        pids: office_pids.clone(),
                    });
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let pages_out = match req.op {
                        WorkerOp::ConvertDocToDocx => {
                            let out_docx = PathBuf::from(req.output_docx_path.as_deref().unwrap());
                            if let Some(parent) = out_docx.parent() {
                                let _ = fs::create_dir_all(parent);
                            }
                            fs::write(&out_docx, minimal_docx_bytes("converted")).unwrap();
                            None
                        }
                        WorkerOp::Render | WorkerOp::StudioPages => {
                            let pdf_path = PathBuf::from(req.pdf_path.as_deref().unwrap());
                            fs::write(&pdf_path, minimal_pdf_bytes("ok")).unwrap();
                            Some(pages)
                        }
                        WorkerOp::Shutdown => None,
                    };
                    Ok(WorkerResponse {
                        layout: None,
                        environment_sha256: Some("a".repeat(64)),
                        id: req.id,
                        ok: true,
                        pages: pages_out,
                        ms: delay_ms,
                        engine,
                        engine_version: Some("16.0".to_string()),
                        word_pid: office_pids.first().copied(),
                        error: None,
                    })
                }
                Behavior::Hang {
                    delay_ms,
                    office_pids,
                } => {
                    on_pids(WorkerPidsEvent {
                        id: req.id,
                        event: "worker_pids".to_string(),
                        engine,
                        word_pid: office_pids.first().copied(),
                        pids: office_pids,
                    });
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    Err("unexpected wake from simulated hang".to_string())
                }
                Behavior::Fail(msg) => Ok(WorkerResponse {
                    layout: None,
                    environment_sha256: None,
                    id: req.id,
                    ok: false,
                    pages: None,
                    ms: 1,
                    engine,
                    engine_version: Some("16.0".to_string()),
                    word_pid: None,
                    error: Some(msg),
                }),
            }
        })
    }

    fn kill_session(&mut self, tracked_office_pids: &[u32]) {
        self.spawner.stats.kill_count.fetch_add(1, Ordering::SeqCst);
        self.spawner
            .stats
            .killed_office_pids
            .lock()
            .unwrap()
            .push(tracked_office_pids.to_vec());
    }
}
