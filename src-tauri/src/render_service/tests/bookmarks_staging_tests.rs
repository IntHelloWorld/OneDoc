use super::super::cache::{build_cache_key_material, hash_cache_key, RenderCache};
use super::super::protocol::{WorkerOp, WorkerPidsEvent, WorkerRequest, WorkerResponse};
use super::super::state::RenderServiceConfig;
use super::super::transport::{BoxFuture, ShutdownHandler, WorkerSession, WorkerSpawner};
use super::super::*;
use super::helpers::*;
use crate::docx_compiler::{block_bookmark_name, is_onedoc_block_bookmark_name};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;
use std::io::{Cursor, Read};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use zip::ZipArchive;

struct RecordedRun {
    input_path: PathBuf,
    input_bytes: Vec<u8>,
}

struct InspectingSpawner {
    cache_dir: PathBuf,
    runs: Arc<Mutex<Vec<RecordedRun>>>,
}

impl WorkerSpawner for InspectingSpawner {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
        Ok(Box::new(InspectingSession {
            cache_dir: self.cache_dir.clone(),
            runs: self.runs.clone(),
        }))
    }
}

struct InspectingSession {
    cache_dir: PathBuf,
    runs: Arc<Mutex<Vec<RecordedRun>>>,
}

impl WorkerSession for InspectingSession {
    fn worker_pid(&self) -> Option<u32> {
        Some(92_001)
    }

    fn shutdown_handler(&self) -> Option<ShutdownHandler> {
        None
    }

    fn kill_session(&mut self, _tracked_office_pids: &[u32]) {}

    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
        Box::pin(async move {
            on_pids(WorkerPidsEvent {
                id: req.id,
                event: "worker_pids".to_string(),
                engine: RenderEngineKind::Word,
                word_pid: Some(92_002),
                pids: vec![92_002],
            });
            let docx_str = req
                .docx_path
                .as_deref()
                .expect("worker request must carry docx_path");
            let pdf_str = req
                .pdf_path
                .as_deref()
                .expect("worker request must carry pdf_path");
            let input_path = PathBuf::from(docx_str);
            let bytes = fs::read(&input_path).expect("worker must read existing staged input docx");
            assert!(
                input_path.starts_with(self.cache_dir.join("tmp")),
                "worker input docx must be staged inside <cache_dir>/tmp: {:?}",
                input_path
            );
            if matches!(req.op, WorkerOp::Render) {
                fs::write(pdf_str, minimal_pdf_bytes("ok")).unwrap();
            }
            self.runs.lock().unwrap().push(RecordedRun {
                input_path,
                input_bytes: bytes,
            });
            Ok(WorkerResponse {
                window_pdf_sha256: None,
                layout: None,
                environment_sha256: None,
                id: req.id,
                ok: true,
                pages: Some(1),
                ms: 1,
                engine: RenderEngineKind::Word,
                engine_version: Some("16.0".to_string()),
                word_pid: Some(92_002),
                error: None,
            })
        })
    }
}

fn read_doc_xml(docx_bytes: &[u8]) -> String {
    let mut arc = ZipArchive::new(Cursor::new(docx_bytes)).unwrap();
    let mut f = arc.by_name("word/document.xml").unwrap();
    let mut s = String::new();
    f.read_to_string(&mut s).unwrap();
    s
}

#[tokio::test]
async fn test_external_docx_stays_untouched_while_tmp_staged_and_cleaned() {
    let tmp = TempTestDir::new("onedoc_rs_ext_stage");
    let cache_dir = tmp.path().join("cache");
    let ext_path = tmp.path().join("readonly-source.docx");
    let orig_bytes = minimal_docx_bytes("External source paragraph");
    fs::write(&ext_path, &orig_bytes).unwrap();

    let runs = Arc::new(Mutex::new(Vec::new()));
    let spawner = Arc::new(InspectingSpawner {
        cache_dir: cache_dir.clone(),
        runs: runs.clone(),
    });
    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 4 * 1024 * 1024, 32)),
        spawner,
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let res = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "docx:ext-ro".to_string(),
            request_id: Some(1),
            docx_path: Some(ext_path.to_string_lossy().to_string()),
            doc: None,
            style: None,
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res.ok && !res.cached);

    // 1. Original file on disk must remain byte-identical
    assert_eq!(fs::read(&ext_path).unwrap(), orig_bytes);

    // 2. Staged worker copy contained odp0 bookmark, never equalled source path, and was cleaned up
    let recorded = runs.lock().unwrap();
    assert_eq!(recorded.len(), 1);
    assert_ne!(recorded[0].input_path, ext_path);
    assert!(
        !recorded[0].input_path.exists(),
        "TempFileCleanup must remove staged docx after render"
    );
    let staged_xml = read_doc_xml(&recorded[0].input_bytes);
    assert!(staged_xml.contains("w:name=\"odp0\""));
}

pub(super) fn inspecting_renderer(
    cache_dir: PathBuf,
) -> (RenderServiceManager, impl Fn() -> Vec<String>) {
    let runs = Arc::new(Mutex::new(Vec::new()));
    let spawner = Arc::new(InspectingSpawner {
        cache_dir: cache_dir.clone(),
        runs: runs.clone(),
    });
    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir, 4 * 1024 * 1024, 32)),
        spawner,
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    (mgr, move || {
        runs.lock()
            .unwrap()
            .iter()
            .map(|r| read_doc_xml(&r.input_bytes))
            .collect()
    })
}

#[tokio::test]
async fn test_od_render_injects_preview_bookmarks_into_worker_input() {
    let tmp = TempTestDir::new("onedoc_rs_od_bm");
    let cache_dir = tmp.path().join("cache");
    let (mgr, worker_inputs) = inspecting_renderer(cache_dir);

    let doc = sample_doc("doc-od-bm", "Preview bookmark test");
    let style = preset_modern_report();
    let res = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:doc-od-bm".to_string(),
            request_id: Some(2),
            docx_path: None,
            doc: Some(doc),
            style: Some(style),
            workspace_root: None,
            od_path: None,
            native_template_id: None,
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: None,
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res.ok);

    let recorded = worker_inputs();
    assert_eq!(recorded.len(), 1);
    let staged_xml = &recorded[0];
    let expected_bm = block_bookmark_name("p1");
    assert!(is_onedoc_block_bookmark_name(&expected_bm));
    assert!(staged_xml.contains(&format!("w:name=\"{expected_bm}\"")));
}

#[test]
fn test_cache_key_bm1_suffix_and_stale_tmp_sweep() {
    let k_mat = build_cache_key_material(
        "deadbeef",
        RenderEngineKind::Word,
        "16.0",
        "fp1",
        RenderMarkupMode::Final,
        RenderFieldsMode::None,
    );
    assert!(k_mat.ends_with(":bm1"), "unexpected material: {k_mat}");
    assert_ne!(
        hash_cache_key(&k_mat),
        hash_cache_key("deadbeef:word:16.0:fp1:final:none")
    );

    let tmp = TempTestDir::new("onedoc_rs_tmp_sweep");
    let cache_dir = tmp.path().join("cache");
    let tmp_sub = cache_dir.join("tmp");
    fs::create_dir_all(&tmp_sub).unwrap();

    let stale_file = tmp_sub.join("stale-staged.docx");
    fs::write(&stale_file, b"stale").unwrap();
    let old_time = SystemTime::now() - Duration::from_secs(600);
    let f = fs::OpenOptions::new()
        .write(true)
        .open(&stale_file)
        .unwrap();
    f.set_modified(old_time).unwrap();
    drop(f);

    let fresh_file = tmp_sub.join("fresh-staged.docx");
    fs::write(&fresh_file, b"fresh").unwrap();

    let cache = RenderCache::with_limits(cache_dir, 4 * 1024 * 1024, 32);
    let pdf_bytes = minimal_pdf_bytes("cache-sweep");
    cache
        .put(
            "k1",
            &pdf_bytes,
            Some(1),
            RenderEngineKind::Word,
            Some("16.0"),
        )
        .unwrap();

    assert!(
        !stale_file.exists(),
        "stale tmp/ file (>300s) must be swept"
    );
    assert!(fresh_file.exists(), "fresh tmp/ file must be kept");

    // Verify LibreOffice PDF filter exports bookmarks & named destinations
    assert!(super::super::worker::LO_PDF_EXPORT_FILTER
        .contains("\"ExportBookmarks\":{\"type\":\"boolean\",\"value\":\"true\"}"));
    assert!(super::super::worker::LO_PDF_EXPORT_FILTER
        .contains("\"ExportBookmarksToPDFDestination\":{\"type\":\"boolean\",\"value\":\"true\"}"));
}
