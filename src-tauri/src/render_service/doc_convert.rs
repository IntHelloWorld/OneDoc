use super::protocol::{
    inspect_word_file_magic, validate_docx_zip_output, WordContainerMagicKind, WorkerOp,
    WorkerPidsEvent, WorkerRequest,
};
use super::state::{RenderServiceInner, TempFileCleanup};
use super::transport::{PidKiller, WorkerSession, MAX_EXTERNAL_DOCX_BYTES};
use super::{RenderEngineKind, RenderServiceManager};
use crate::common::crypto::sha256_hex;
use crate::common::fs_io::atomic_write;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use uuid::Uuid;

pub(super) const LEGACY_DOCX_CACHE_SUBDIR: &str = "legacy-docx";
pub(super) const LEGACY_TMP_SUBDIR: &str = "tmp";
pub(super) const DEFAULT_DOC_CONVERT_TIMEOUT_MS: u64 = 45_000;
pub(super) const NO_CONVERSION_ENGINE_MESSAGE: &str =
    "检测到旧版二进制 Word 文档 (.doc/.dot)，但本机未检测到 Microsoft Word、WPS Office 或 LibreOffice；请在 Word/WPS 中手动将其另存为 .docx 后再导入或打开";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertedDocxResult {
    pub docx_path: PathBuf,
    pub converted_from_legacy: bool,
    pub cached: bool,
    pub engine: Option<RenderEngineKind>,
}

struct IsolatedWorkerGuard {
    session: Option<Box<dyn WorkerSession>>,
    office_pids: Arc<Mutex<Vec<u32>>>,
    pid_killer: PidKiller,
}

impl IsolatedWorkerGuard {
    fn new(session: Box<dyn WorkerSession>, pid_killer: PidKiller) -> Self {
        Self {
            session: Some(session),
            office_pids: Arc::new(Mutex::new(Vec::new())),
            pid_killer,
        }
    }

    fn take_pids(&self) -> Vec<u32> {
        let mut g = self.office_pids.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *g)
    }

    fn force_kill_now(&mut self) {
        let pids = self.take_pids();
        if let Some(mut s) = self.session.take() {
            s.kill_session(&pids);
        } else if !pids.is_empty() {
            (self.pid_killer)(&pids);
        }
    }

    fn graceful_stop_or_kill(&mut self) {
        if let Some(mut s) = self.session.take() {
            let pids = self.take_pids();
            let graceful_ok = s.shutdown_handler().is_some_and(|cb| cb());
            if !graceful_ok {
                s.kill_session(&pids);
            }
        }
    }
}

impl Drop for IsolatedWorkerGuard {
    fn drop(&mut self) {
        self.force_kill_now();
    }
}

fn legacy_word_extension(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("doc") => Some("doc"),
        Some("dot") => Some("dot"),
        _ => None,
    }
}

fn check_legacy_cache_hit(cached_docx_path: &Path) -> Option<PathBuf> {
    if cached_docx_path.is_file() && validate_docx_zip_output(cached_docx_path).is_ok() {
        Some(cached_docx_path.to_path_buf())
    } else {
        None
    }
}

impl RenderServiceManager {
    pub async fn ensure_docx_from_word_file(
        &self,
        source_path: &Path,
    ) -> Result<ConvertedDocxResult, String> {
        self.inner
            .ensure_docx_from_word_file_with_options(
                source_path,
                None,
                DEFAULT_DOC_CONVERT_TIMEOUT_MS,
                || {},
            )
            .await
    }
}

impl RenderServiceInner {
    pub(super) async fn ensure_docx_from_word_file_with_options<F>(
        &self,
        source_path: &Path,
        preferred_engine: Option<RenderEngineKind>,
        timeout_ms: u64,
        on_before_worker_spawn: F,
    ) -> Result<ConvertedDocxResult, String>
    where
        F: FnOnce(),
    {
        let meta = fs::metadata(source_path)
            .map_err(|e| format!("无法访问源文件 {}: {e}", source_path.to_string_lossy()))?;
        if !meta.is_file() {
            return Err(format!(
                "路径不是有效的 Word 文件: {}",
                source_path.to_string_lossy()
            ));
        }
        if meta.len() > MAX_EXTERNAL_DOCX_BYTES {
            return Err(format!(
                "Word 文件超过允许上限 ({} > {} bytes)",
                meta.len(),
                MAX_EXTERNAL_DOCX_BYTES
            ));
        }

        match inspect_word_file_magic(source_path)? {
            WordContainerMagicKind::ZipOoxml => {
                return Ok(ConvertedDocxResult {
                    docx_path: source_path.to_path_buf(),
                    converted_from_legacy: false,
                    cached: false,
                    engine: None,
                });
            }
            WordContainerMagicKind::Ole2Legacy => {}
        }

        let Some(ext_lower) = legacy_word_extension(source_path) else {
            return Err(
                "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，已拒绝打开以避免 Office 阻塞弹窗"
                    .to_string(),
            );
        };

        let raw_bytes = fs::read(source_path).map_err(|e| {
            format!(
                "读取 .doc/.dot 文件失败 {}: {e}",
                source_path.to_string_lossy()
            )
        })?;
        let source_sha = sha256_hex(&raw_bytes);
        let cache = self.require_cache()?;
        let cache_dir = cache.dir().to_path_buf();
        let cached_docx_path = cache_dir
            .join(LEGACY_DOCX_CACHE_SUBDIR)
            .join(format!("{source_sha}.docx"));

        if let Some(hit) = check_legacy_cache_hit(&cached_docx_path) {
            return Ok(ConvertedDocxResult {
                docx_path: hit,
                converted_from_legacy: true,
                cached: true,
                engine: None,
            });
        }

        let _convert_guard = self.doc_convert_lock.lock().await;
        if let Some(hit) = check_legacy_cache_hit(&cached_docx_path) {
            return Ok(ConvertedDocxResult {
                docx_path: hit,
                converted_from_legacy: true,
                cached: true,
                engine: None,
            });
        }

        let engines = self.prober.probe();
        if engines.is_empty() {
            return Err(NO_CONVERSION_ENGINE_MESSAGE.to_string());
        }
        let engine_info = match preferred_engine {
            Some(req_kind) => engines
                .into_iter()
                .find(|e| e.kind == req_kind)
                .ok_or_else(|| {
                    format!(
                        "未检测到已选择的转换引擎（{}），请切换为「跟随系统默认」或其他可用引擎",
                        req_kind.display_name()
                    )
                })?,
            None => engines.into_iter().next().unwrap(),
        };

        if self.is_shutting_down() {
            return Err("渲染服务正在关闭，无法转换旧版 .doc/.dot 文档".to_string());
        }

        let tmp_dir = cache_dir.join(LEGACY_TMP_SUBDIR);
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时转换缓存目录失败: {e}"))?;
        let tmp_uuid = Uuid::new_v4();
        let tmp_src_path = tmp_dir.join(format!("{tmp_uuid}.{ext_lower}"));
        let tmp_dst_path = tmp_dir.join(format!("{tmp_uuid}.docx"));

        // Write raw bytes directly (never fs::copy) to strip Windows Zone.Identifier ADS
        // while keeping the user's original source file completely untouched.
        fs::write(&tmp_src_path, &raw_bytes)
            .map_err(|e| format!("写入干净临时 .doc/.dot 副本失败: {e}"))?;
        let _tmp_src_guard = TempFileCleanup(tmp_src_path.clone());
        let _tmp_dst_guard = TempFileCleanup(tmp_dst_path.clone());

        on_before_worker_spawn();
        let session = self.spawner.spawn()?;
        let mut guard = IsolatedWorkerGuard::new(session, self.pid_killer.clone());

        let worker_req_id = self.worker_req_seq.fetch_add(1, Ordering::Relaxed);
        let req = WorkerRequest {
            window: None,
            map_pages: None,
            id: worker_req_id,
            op: WorkerOp::ConvertDocToDocx,
            engine: Some(engine_info.kind),
            docx_path: None,
            expected_input_sha256: None,
            pdf_path: None,
            input_path: Some(tmp_src_path.to_string_lossy().to_string()),
            output_docx_path: Some(tmp_dst_path.to_string_lossy().to_string()),
            markup: None,
            fields: None,
            timeout_ms: Some(timeout_ms),
        };

        let effective_timeout = timeout_ms.max(50);
        let resp = {
            let pids_ref = guard.office_pids.clone();
            let active_sess = guard
                .session
                .as_mut()
                .expect("isolated session initialized");
            let run_res = {
                let mut on_pids = |ev: WorkerPidsEvent| {
                    if ev.id == worker_req_id && ev.engine == engine_info.kind {
                        *pids_ref.lock().unwrap_or_else(|e| e.into_inner()) = ev.pids;
                    }
                };
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(effective_timeout)) => {
                        Err(format!("转换旧版 .doc/.dot 超时 ({effective_timeout}ms)，已强杀后台转换进程"))
                    }
                    res = active_sess.run_render(req, &mut on_pids) => {
                        match res {
                            Ok(r) => Ok(r),
                            Err(e) => Err(e),
                        }
                    }
                }
            };
            match run_res {
                Ok(resp) => {
                    guard.graceful_stop_or_kill();
                    resp
                }
                Err(err) => {
                    guard.force_kill_now();
                    return Err(err);
                }
            }
        };

        if !resp.ok {
            let err = resp
                .error
                .unwrap_or_else(|| "转换旧版 .doc/.dot 进程返回失败".to_string());
            return Err(err);
        }

        validate_docx_zip_output(&tmp_dst_path)?;
        let converted_bytes =
            fs::read(&tmp_dst_path).map_err(|e| format!("读取转换后的 .docx 文件失败: {e}"))?;
        atomic_write(&cached_docx_path, &converted_bytes)?;

        Ok(ConvertedDocxResult {
            docx_path: cached_docx_path,
            converted_from_legacy: true,
            cached: false,
            engine: Some(resp.engine),
        })
    }
}
