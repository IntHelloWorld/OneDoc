use super::engines::{probe_live_engines, system_font_fingerprint};
use super::protocol::{
    inspect_docx_file_header, inspect_docx_magic_bytes, parse_worker_outbound_line,
    WorkerOutboundFrame, WorkerPidsEvent, WorkerRequest, WorkerResponse,
};
use super::{
    DetectedRenderEngine, RenderDocxPdfRequest, RenderEngineKind, RenderFieldsMode,
    RenderMarkupMode, RenderProgressEvent,
};
use crate::common::crypto::sha256_hex;
use crate::common::fs_io::CREATE_NO_WINDOW;
use crate::docx_compiler::{
    compile_docx_bytes_with_options, compile_docx_with_sanitized_shell_and_ledger_with_options,
    inject_external_docx_paragraph_bookmarks, BookmarkInjectionMode, BuiltinCompileOptions,
    FieldOutputMode, NativeShellCompileOptions, NativeTocOrigin,
};
use crate::models::{DocDocument, FieldCacheHints, StyleProfile};
use crate::od_format;
use crate::template_pkg;
use std::fs;
use std::future::Future;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

pub(super) type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
pub(super) type ShutdownHandler = Arc<dyn Fn() -> bool + Send + Sync>;
pub(super) type PidKiller = Arc<dyn Fn(&[u32]) + Send + Sync>;

pub(super) const DEFAULT_RENDER_TIMEOUT_MS: u64 = 25_000;
const MIN_RENDER_TIMEOUT_MS: u64 = 50;
const MAX_RENDER_TIMEOUT_MS: u64 = 120_000;
pub(super) const MAX_EXTERNAL_DOCX_BYTES: u64 = 128 * 1024 * 1024;
pub(super) const GRACEFUL_STOP_WAIT_MS: u64 = 4_200;

pub(super) trait WorkerSession: Send {
    fn worker_pid(&self) -> Option<u32>;
    fn shutdown_handler(&self) -> Option<ShutdownHandler>;
    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>>;
    fn kill_session(&mut self, tracked_office_pids: &[u32]);
}

pub(super) trait WorkerSpawner: Send + Sync {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String>;
}

pub(super) trait EngineProber: Send + Sync {
    fn probe(&self) -> Vec<DetectedRenderEngine>;
    fn font_fingerprint(&self) -> String;
}

pub(super) type ProgressSink = Arc<dyn Fn(RenderProgressEvent) + Send + Sync>;

pub(super) struct LiveEngineProber;

impl EngineProber for LiveEngineProber {
    fn probe(&self) -> Vec<DetectedRenderEngine> {
        probe_live_engines()
    }
    fn font_fingerprint(&self) -> String {
        system_font_fingerprint().to_string()
    }
}

pub(super) struct SubprocessWorkerSpawner;

struct SubprocessWorkerSession {
    child: Arc<Mutex<Option<Child>>>,
    pid: Option<u32>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    rx: mpsc::UnboundedReceiver<Result<WorkerOutboundFrame, String>>,
}

impl WorkerSpawner for SubprocessWorkerSpawner {
    fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
        let exe = std::env::current_exe()
            .map_err(|e| format!("无法解析主程序路径以启动 --render-worker: {e}"))?;
        let mut cmd = Command::new(&exe);
        cmd.arg("--render-worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 --render-worker 失败: {e}"))?;
        let pid = Some(child.id());
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 --render-worker stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 --render-worker stdout".to_string())?;

        let (tx, rx) = mpsc::unbounded_channel();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                match line_res {
                    Ok(line) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if tx.send(parse_worker_outbound_line(trimmed)).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(format!("读取 --render-worker stdout 失败: {err}")));
                        break;
                    }
                }
            }
        });

        Ok(Box::new(SubprocessWorkerSession {
            child: Arc::new(Mutex::new(Some(child))),
            pid,
            stdin: Arc::new(Mutex::new(Some(stdin))),
            rx,
        }))
    }
}

fn graceful_stop_child(
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    child: &Arc<Mutex<Option<Child>>>,
    wait_timeout: Duration,
) -> bool {
    if let Some(mut pipe) = stdin.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = pipe.write_all(b"{\"id\":0,\"op\":\"shutdown\"}\n");
        let _ = pipe.flush();
        drop(pipe);
    }

    let deadline = Instant::now() + wait_timeout;
    loop {
        {
            let mut guard = child.lock().unwrap_or_else(|e| e.into_inner());
            let Some(ref mut proc) = *guard else {
                return true;
            };
            match proc.try_wait() {
                Ok(Some(_)) => {
                    *guard = None;
                    return true;
                }
                Ok(None) => {}
                Err(_) => return false,
            }
        }
        if Instant::now() >= deadline {
            if let Some(mut proc) = child.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = proc.kill();
                let _ = proc.wait();
            }
            return false;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

impl WorkerSession for SubprocessWorkerSession {
    fn worker_pid(&self) -> Option<u32> {
        self.pid
    }

    fn shutdown_handler(&self) -> Option<ShutdownHandler> {
        let stdin = self.stdin.clone();
        let child = self.child.clone();
        Some(Arc::new(move || {
            graceful_stop_child(&stdin, &child, Duration::from_millis(GRACEFUL_STOP_WAIT_MS))
        }))
    }

    fn run_render<'a>(
        &'a mut self,
        req: WorkerRequest,
        on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
    ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
        Box::pin(async move {
            let mut line =
                serde_json::to_string(&req).map_err(|e| format!("序列化 worker 请求失败: {e}"))?;
            line.push('\n');
            {
                let mut guard = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
                let pipe = guard
                    .as_mut()
                    .ok_or_else(|| "--render-worker stdin 已关闭".to_string())?;
                pipe.write_all(line.as_bytes())
                    .map_err(|e| format!("写入 --render-worker stdin 失败: {e}"))?;
                pipe.flush()
                    .map_err(|e| format!("刷新 --render-worker stdin 失败: {e}"))?;
            }

            while let Some(frame_res) = self.rx.recv().await {
                match frame_res? {
                    WorkerOutboundFrame::Pids(ev) => {
                        if ev.id == req.id {
                            on_pids(ev);
                        }
                    }
                    WorkerOutboundFrame::Response(resp) => {
                        if resp.id == req.id || resp.id == 0 {
                            return Ok(resp);
                        }
                    }
                }
            }
            Err("--render-worker stdout EOF（子进程已退出）".to_string())
        })
    }

    fn kill_session(&mut self, tracked_office_pids: &[u32]) {
        drop(self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
        let had_live_child =
            if let Some(mut proc) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = proc.kill();
                let _ = proc.wait();
                true
            } else {
                false
            };
        force_kill_os_pids(tracked_office_pids);
        if had_live_child {
            if let Some(pid) = self.pid {
                force_kill_os_pids(&[pid]);
            }
        }
    }
}

pub(super) fn force_kill_os_pids(pids: &[u32]) {
    #[cfg(target_os = "windows")]
    super::com_win::force_terminate_pids(pids);
    #[cfg(not(target_os = "windows"))]
    let _ = pids;
}

pub(super) struct OdCompileSource {
    pub(super) doc: DocDocument,
    pub(super) style: StyleProfile,
    pub(super) workspace_root: Option<String>,
    pub(super) od_path: Option<String>,
    pub(super) native_template_id: Option<String>,
    pub(super) native_shell_hash: Option<String>,
    pub(super) native_template_revision: Option<String>,
    pub(super) heading_numbering_mode: Option<String>,
    pub(super) field_cache_hints: Option<FieldCacheHints>,
    pub(super) toc_probe: Option<Arc<OnceLock<NativeTocOrigin>>>,
}

pub(super) struct StudioPageOutput {
    pub(super) layout: Option<crate::models::StudioWordLayout>,
    pub(super) pdf: Vec<u8>,
    pub(super) input_sha256: String,
    pub(super) environment_sha256: String,
}

pub(super) enum RenderSourceInput {
    StudioPages {
        page_ticket: std::sync::Weak<uuid::Uuid>,
        map_pages: Option<Vec<u32>>,
        window: Option<super::studio_window::WindowJob>,
        bytes: Vec<u8>,
        output: Arc<OnceLock<StudioPageOutput>>,
    },
    ExternalDocx {
        path: String,
    },
    OdCompiled(Box<OdCompileSource>),
    PrebuiltDocxBytes {
        page_ticket: Option<std::sync::Weak<uuid::Uuid>>,
        bytes: Vec<u8>,
        writing_pages: Option<Arc<OnceLock<StudioPageOutput>>>,
    },
}

impl RenderSourceInput {
    pub(super) fn page_retired(&self) -> bool {
        match self {
            Self::StudioPages { page_ticket, .. }
            | Self::PrebuiltDocxBytes {
                page_ticket: Some(page_ticket),
                ..
            } => page_ticket.strong_count() == 0,
            _ => false,
        }
    }

    /// Fresh Word measurements belong to one job only. A cache key cannot bind
    /// the active printer, the current time or an in-flight observation.
    pub(super) fn fresh_output(&self) -> Option<&OnceLock<StudioPageOutput>> {
        match self {
            Self::StudioPages { output, .. }
            | Self::PrebuiltDocxBytes {
                writing_pages: Some(output),
                ..
            } => Some(output),
            Self::ExternalDocx { .. }
            | Self::OdCompiled(_)
            | Self::PrebuiltDocxBytes {
                writing_pages: None,
                ..
            } => None,
        }
    }
}

pub(super) struct ValidatedRenderSpec {
    pub(super) doc_key: String,
    pub(super) request_id: Option<u64>,
    pub(super) source: RenderSourceInput,
    pub(super) preferred_engine: Option<RenderEngineKind>,
    pub(super) markup: RenderMarkupMode,
    pub(super) fields: RenderFieldsMode,
    pub(super) timeout_ms: u64,
}

pub(super) struct PreparedDocx {
    pub(super) bytes: Vec<u8>,
    pub(super) sha256: String,
}

pub(super) fn validate_render_request(
    req: RenderDocxPdfRequest,
) -> Result<ValidatedRenderSpec, String> {
    let doc_key = req.doc_key.trim().to_string();
    if doc_key.is_empty() {
        return Err("render_docx_pdf 缺少非空 docKey".to_string());
    }
    let has_path = req
        .docx_path
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_ast = req.doc.is_some() || req.style.is_some();
    if has_path == has_ast {
        return Err("render_docx_pdf 必须二选一提供 docxPath 或 (doc + style)".to_string());
    }

    let markup = req.markup.unwrap_or_default();
    let timeout_ms = req
        .timeout_ms
        .unwrap_or(DEFAULT_RENDER_TIMEOUT_MS)
        .clamp(MIN_RENDER_TIMEOUT_MS, MAX_RENDER_TIMEOUT_MS);

    let (source, fields) = if has_path {
        let p = req.docx_path.unwrap().trim().to_string();
        // SECURITY INVARIANT: external read-only .docx NEVER refreshes Word fields.
        (
            RenderSourceInput::ExternalDocx { path: p },
            RenderFieldsMode::None,
        )
    } else {
        let doc = req.doc.ok_or_else(|| "缺少 doc AST".to_string())?;
        let style = req.style.ok_or_else(|| "缺少 style 配置".to_string())?;
        (
            RenderSourceInput::OdCompiled(Box::new(OdCompileSource {
                doc,
                style,
                workspace_root: req.workspace_root,
                od_path: req.od_path,
                native_template_id: req.native_template_id,
                native_shell_hash: req.native_shell_hash,
                native_template_revision: req.native_template_revision,
                heading_numbering_mode: req.heading_numbering_mode,
                field_cache_hints: None,
                toc_probe: None,
            })),
            req.fields.unwrap_or(RenderFieldsMode::None),
        )
    };

    Ok(ValidatedRenderSpec {
        doc_key,
        request_id: req.request_id,
        source,
        preferred_engine: req.engine,
        markup,
        fields,
        timeout_ms,
    })
}

pub(super) async fn prepare_docx_bytes_offloaded(
    source: &RenderSourceInput,
    resolved_external_path: Option<PathBuf>,
    templates_dir: Option<PathBuf>,
) -> Result<PreparedDocx, String> {
    match source {
        RenderSourceInput::ExternalDocx { path } => {
            let p = resolved_external_path.unwrap_or_else(|| PathBuf::from(path));
            tokio::task::spawn_blocking(move || {
                let meta = fs::metadata(&p)
                    .map_err(|e| format!("无法访问源 .docx 文件 {}: {e}", p.to_string_lossy()))?;
                if !meta.is_file() {
                    return Err(format!(
                        "路径不是有效的 .docx 文件: {}",
                        p.to_string_lossy()
                    ));
                }
                if meta.len() > MAX_EXTERNAL_DOCX_BYTES {
                    return Err(format!(
                        ".docx 文件超过允许上限 ({} > {} bytes)",
                        meta.len(),
                        MAX_EXTERNAL_DOCX_BYTES
                    ));
                }
                inspect_docx_file_header(&p)?;
                let raw_bytes = fs::read(&p).map_err(|e| format!("读取 .docx 失败: {e}"))?;
                inspect_docx_magic_bytes(&raw_bytes)?;
                let staged_bytes = inject_external_docx_paragraph_bookmarks(&raw_bytes)?;
                let sha256 = sha256_hex(&staged_bytes);
                Ok(PreparedDocx {
                    bytes: staged_bytes,
                    sha256,
                })
            })
            .await
            .map_err(|e| format!("预处理外部 .docx 任务失败: {e}"))?
        }
        RenderSourceInput::OdCompiled(inner) => {
            let mut doc_c = inner.doc.clone();
            let style_c = inner.style.clone();
            let ws_c = inner.workspace_root.clone();
            let od_c = inner.od_path.clone();
            let native_id_c = inner.native_template_id.clone();
            let native_hash_c = inner.native_shell_hash.clone();
            let revision_c = inner.native_template_revision.clone();
            let heading_mode_c = inner.heading_numbering_mode.clone();
            let hints_c = inner.field_cache_hints.clone();
            let toc_probe = inner.toc_probe.clone();
            tokio::task::spawn_blocking(move || {
                let od_file = od_c
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from);
                let assets_map = match od_file.as_deref() {
                    Some(p) if p.is_file() => Some(od_format::load_od_assets_map(p)?),
                    _ => None,
                };
                let native_dotx = od_format::resolve_native_shell_for_export(
                    templates_dir.as_deref(),
                    &mut [&mut doc_c],
                    &style_c,
                    native_id_c.as_deref(),
                    native_hash_c.as_deref(),
                    revision_c.as_deref(),
                    heading_mode_c.as_deref(),
                    od_file.as_deref(),
                )?;
                let base_dir = ws_c
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(Path::new);
                let bytes = if let Some(dotx_bytes) = native_dotx {
                    let doc_fields = doc_c.fields.as_ref().filter(|m| !m.is_empty());
                    let compile_opts = NativeShellCompileOptions {
                        heading_numbering_override: heading_mode_c.as_deref(),
                        field_values: doc_fields,
                        field_output_mode: FieldOutputMode::NativeDocProperty,
                        compression: zip::CompressionMethod::Deflated,
                        bookmark_mode: BookmarkInjectionMode::Preview,
                        field_cache_hints: hints_c.as_ref(),
                    };
                    let shell = template_pkg::sanitize_dotx_bytes(&dotx_bytes)?;
                    let (compiled, _) = compile_docx_with_sanitized_shell_and_ledger_with_options(
                        &doc_c,
                        &style_c,
                        &shell,
                        base_dir,
                        assets_map.as_ref(),
                        &compile_opts,
                        toc_probe.as_deref(),
                    )?;
                    compiled
                } else {
                    let compile_opts = BuiltinCompileOptions {
                        compression: zip::CompressionMethod::Deflated,
                        bookmark_mode: BookmarkInjectionMode::Preview,
                        field_cache_hints: hints_c.as_ref(),
                    };
                    compile_docx_bytes_with_options(
                        &doc_c,
                        &style_c,
                        base_dir,
                        assets_map.as_ref(),
                        &compile_opts,
                    )?
                };
                let sha256 = sha256_hex(&bytes);
                Ok(PreparedDocx { bytes, sha256 })
            })
            .await
            .map_err(|e| format!("编译 .od 预览 .docx 任务失败: {e}"))?
        }
        RenderSourceInput::PrebuiltDocxBytes { bytes, .. }
        | RenderSourceInput::StudioPages { bytes, .. } => {
            let owned_bytes = bytes.clone();
            tokio::task::spawn_blocking(move || {
                let sha256 = sha256_hex(&owned_bytes);
                Ok(PreparedDocx {
                    bytes: owned_bytes,
                    sha256,
                })
            })
            .await
            .map_err(|e| format!("预处理预构建 .docx 字节失败: {e}"))?
        }
    }
}
