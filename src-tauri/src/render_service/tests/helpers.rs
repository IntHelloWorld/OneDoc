use super::super::protocol::{WorkerOp, WorkerPidsEvent, WorkerRequest, WorkerResponse};
use super::super::transport::{
    BoxFuture, EngineProber, ShutdownHandler, WorkerSession, WorkerSpawner,
};
use super::super::*;
use crate::docx_compiler::compile_docx_bytes;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_modern_report;
use lopdf::dictionary;
use lopdf::{Document as PdfDocument, Object, StringFormat};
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
    Activating {
        begun: Arc<tokio::sync::Notify>,
        release: Arc<tokio::sync::Notify>,
        reconnect: bool,
        pid: Option<u32>,
    },
    Fail(String),
    TransportError,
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
    pub(super) before_reply: Mutex<Option<Box<dyn FnOnce() + Send>>>,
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
            let behavior = if let Behavior::Activating {
                begun,
                release,
                reconnect,
                pid,
            } = behavior
            {
                let event = |id, word_pid: Option<u32>| WorkerPidsEvent {
                    id,
                    event: "worker_pids".to_string(),
                    engine,
                    word_pid,
                    pids: word_pid.into_iter().collect(),
                };
                if reconnect {
                    on_pids(event(req.id, Some(95_001)));
                }
                on_pids(event(req.id, None));
                on_pids(event(req.id + 1, Some(95_002)));
                begun.notify_one();
                release.notified().await;
                if pid.is_some() {
                    on_pids(event(req.id, pid));
                    return std::future::pending().await;
                }
                Behavior::Success {
                    delay_ms: 0,
                    pages: 1,
                    office_pids: vec![],
                }
            } else {
                behavior
            };
            let response = match behavior {
                Behavior::Activating { .. } => unreachable!(),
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
                    let window = req.window.map(|request| request.range(pages).unwrap());
                    let mut window_pdf_sha256 = None;
                    let pages_out = match req.op {
                        WorkerOp::ConvertDocToDocx => {
                            let out_docx = PathBuf::from(req.output_docx_path.as_deref().unwrap());
                            if let Some(parent) = out_docx.parent() {
                                let _ = fs::create_dir_all(parent);
                            }
                            fs::write(&out_docx, minimal_docx_bytes("converted")).unwrap();
                            None
                        }
                        WorkerOp::Render | WorkerOp::StudioPages | WorkerOp::WritingPages => {
                            let pdf_path = PathBuf::from(req.pdf_path.as_deref().unwrap());
                            let pdf = match &window {
                                Some(range) => build_pdf_with_outlines(range.clone().count(), &[]),
                                None => minimal_pdf_bytes("ok"),
                            };
                            window_pdf_sha256 = window
                                .as_ref()
                                .map(|_| crate::common::crypto::sha256_hex(&pdf));
                            fs::write(&pdf_path, pdf).unwrap();
                            Some(pages)
                        }
                        WorkerOp::Shutdown => None,
                    };
                    Ok(WorkerResponse {
                        window_pdf_sha256,
                        layout: window.map(|range| crate::models::StudioWordLayout {
                            page_count: pages,
                            pages: range
                                .filter(|_| req.window.unwrap().map)
                                .map(|page_number| crate::models::StudioWordMapPage {
                                    page_number,
                                    lines: vec![],
                                    cells: vec![],
                                    pictures: vec![],
                                })
                                .collect(),
                        }),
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
                    window_pdf_sha256: None,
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
                Behavior::TransportError => Err("worker stdout EOF".to_string()),
            };
            if let Some(hook) = self.spawner.stats.before_reply.lock().unwrap().take() {
                hook();
            }
            response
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

pub(super) fn build_pdf_with_outlines(total_pages: usize, outlines: &[(&str, usize)]) -> Vec<u8> {
    let mut doc = PdfDocument::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut page_ids = Vec::with_capacity(total_pages.max(1));
    let stream = doc.add_object(lopdf::Stream::new(
        dictionary! {},
        b"0 0 10 10 re f".to_vec(),
    ));
    for _ in 0..total_pages.max(1) {
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Contents" => stream,
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        page_ids.push(page_id);
    }
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Count" => page_ids.len() as i64,
            "Kids" => page_ids.iter().map(|&id| Object::Reference(id)).collect::<Vec<_>>(),
        }),
    );

    let outlines_root_id = doc.new_object_id();
    let mut links = Vec::new();
    let mut item_ids = Vec::with_capacity(outlines.len());
    for _ in outlines {
        item_ids.push(doc.new_object_id());
    }
    for (idx, &(title, page_1based)) in outlines.iter().enumerate() {
        let page_idx = page_1based.saturating_sub(1).min(page_ids.len() - 1);
        links.push(Object::Dictionary(dictionary! {
            "Subtype" => "Link",
            "Rect" => vec![0.into(), (idx as i64 * 12).into(), 80.into(), (idx as i64 * 12 + 10).into()],
            "Dest" => vec![Object::Reference(page_ids[page_idx]), Object::Name(b"Fit".to_vec())],
        }));
        let mut dict = dictionary! {
            "Title" => Object::String(title.as_bytes().to_vec(), StringFormat::Literal),
            "Parent" => outlines_root_id,
            "Dest" => vec![
                Object::Reference(page_ids[page_idx]),
                Object::Name(b"XYZ".to_vec()),
                Object::Integer(0),
                Object::Integer(800),
                Object::Null,
            ],
        };
        if idx + 1 < item_ids.len() {
            dict.set("Next", item_ids[idx + 1]);
        }
        if idx > 0 {
            dict.set("Prev", item_ids[idx - 1]);
        }
        doc.objects.insert(item_ids[idx], Object::Dictionary(dict));
    }

    doc.get_object_mut(page_ids[0])
        .unwrap()
        .as_dict_mut()
        .unwrap()
        .set("Annots", links);
    let mut outlines_dict = dictionary! {
        "Type" => "Outlines",
        "Count" => item_ids.len() as i64,
    };
    if let (Some(&first), Some(&last)) = (item_ids.first(), item_ids.last()) {
        outlines_dict.set("First", first);
        outlines_dict.set("Last", last);
    }
    doc.objects
        .insert(outlines_root_id, Object::Dictionary(outlines_dict));

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
        "Outlines" => outlines_root_id,
    });
    doc.trailer.set("Root", catalog_id);

    let mut out = Vec::new();
    doc.save_to(&mut out).expect("save scripted pdf");
    out
}
