use super::engines::{find_libreoffice_binary, libreoffice_profile_dir, path_to_file_url};
use super::protocol::{
    inspect_docx_file_header, read_and_validate_pdf, WorkerOp, WorkerPidsEvent, WorkerRequest,
    WorkerResponse,
};
use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode};
use crate::common::fs_io::hidden_command;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn render_with_libreoffice(
    docx_path: &Path,
    pdf_path: &Path,
    timeout_ms: u64,
) -> Result<Option<u32>, String> {
    let soffice = find_libreoffice_binary()
        .ok_or_else(|| "未找到 LibreOffice (soffice) 可执行文件".to_string())?;
    let profile_dir = libreoffice_profile_dir();
    fs::create_dir_all(&profile_dir)
        .map_err(|e| format!("创建 LibreOffice profile 目录失败: {e}"))?;

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_rw_lo_{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建 LibreOffice 临时目录失败: {e}"))?;
    let _tmp_guard = TempDirGuard(tmp_dir.clone());

    let tmp_docx = tmp_dir.join("render_input.docx");
    fs::copy(docx_path, &tmp_docx).map_err(|e| format!("复制临时 .docx 失败: {e}"))?;

    let user_inst = format!("-env:UserInstallation={}", path_to_file_url(&profile_dir));
    let mut cmd = hidden_command(&soffice);
    cmd.args([
        "--headless",
        "--norestore",
        "--nofirststartwizard",
        &user_inst,
        "--convert-to",
        "pdf",
        "--outdir",
    ])
    .arg(&tmp_dir)
    .arg(&tmp_docx);

    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 LibreOffice 失败: {e}"))?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1_000));
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("LibreOffice 渲染超时 ({timeout_ms}ms)"));
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(format!("等待 LibreOffice 进程失败: {e}")),
        }
    };

    if !ok {
        return Err("LibreOffice 转换 PDF 退出失败".to_string());
    }

    let generated = tmp_dir.join("render_input.pdf");
    let (_, pages) = read_and_validate_pdf(&generated)?;
    if let Some(parent) = pdf_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::copy(&generated, pdf_path).map_err(|e| format!("复制 LibreOffice PDF 输出失败: {e}"))?;
    Ok(pages)
}

fn write_json_line<T: serde::Serialize>(out: &mut impl Write, val: &T) {
    if let Ok(line) = serde_json::to_string(val) {
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

struct WorkerRenderOutcome {
    pages: Option<u32>,
    engine_version: Option<String>,
    word_pid: Option<u32>,
}

#[cfg(target_os = "windows")]
struct ComRenderParams<'a> {
    engine: RenderEngineKind,
    req_id: u64,
    uuid_docx_path: &'a Path,
    pdf_path: &'a Path,
    markup: RenderMarkupMode,
    fields: RenderFieldsMode,
}

#[cfg(target_os = "windows")]
struct WorkerComSession {
    host: Option<super::com_win::OfficeComHost>,
}

#[cfg(target_os = "windows")]
impl WorkerComSession {
    fn new() -> Self {
        Self { host: None }
    }

    fn shutdown(&mut self) {
        if let Some(mut h) = self.host.take() {
            h.shutdown();
        }
    }

    fn ensure_host(
        &mut self,
        engine: RenderEngineKind,
        req_id: u64,
        out: &mut impl Write,
    ) -> Result<&super::com_win::OfficeComHost, String> {
        let reuse = self
            .host
            .as_ref()
            .is_some_and(|h| h.engine == engine && h.is_alive_clean());
        if !reuse {
            self.shutdown();
            let host = super::com_win::OfficeComHost::spawn(engine)?;
            let ev = WorkerPidsEvent {
                id: req_id,
                event: "worker_pids".to_string(),
                engine,
                word_pid: host.primary_pid(),
                pids: host.owned_pids.clone(),
            };
            write_json_line(out, &ev);
            self.host = Some(host);
        } else if let Some(ref host) = self.host {
            let ev = WorkerPidsEvent {
                id: req_id,
                event: "worker_pids".to_string(),
                engine,
                word_pid: host.primary_pid(),
                pids: host.owned_pids.clone(),
            };
            write_json_line(out, &ev);
        }
        Ok(self.host.as_ref().expect("host initialized"))
    }

    fn render(
        &mut self,
        params: ComRenderParams<'_>,
        out: &mut impl Write,
    ) -> Result<WorkerRenderOutcome, String> {
        let had_warm = self
            .host
            .as_ref()
            .is_some_and(|h| h.engine == params.engine);
        let first_attempt = {
            let host = self.ensure_host(params.engine, params.req_id, out)?;
            let ver = host.version.clone();
            let pid = host.primary_pid();
            host.render_docx_to_pdf(
                params.uuid_docx_path,
                params.pdf_path,
                params.markup,
                params.fields,
            )
            .map(|()| (ver, pid))
        };

        let (engine_version, word_pid) = match first_attempt {
            Ok(meta) => meta,
            Err(err) if had_warm && super::com_win::is_recoverable_com_disconnect(&err) => {
                // Dead warm COM server: drop cleanly and respawn once.
                self.shutdown();
                let host = self.ensure_host(params.engine, params.req_id, out)?;
                let ver = host.version.clone();
                let pid = host.primary_pid();
                host.render_docx_to_pdf(
                    params.uuid_docx_path,
                    params.pdf_path,
                    params.markup,
                    params.fields,
                )?;
                (ver, pid)
            }
            Err(err) => return Err(err),
        };

        let (_, pages) = read_and_validate_pdf(params.pdf_path)?;
        Ok(WorkerRenderOutcome {
            pages,
            engine_version,
            word_pid,
        })
    }
}

#[cfg(not(target_os = "windows"))]
struct WorkerComSession;

#[cfg(not(target_os = "windows"))]
impl WorkerComSession {
    fn new() -> Self {
        Self
    }
    fn shutdown(&mut self) {}
}

pub fn run_render_worker_from_stdio() -> i32 {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut com_session = WorkerComSession::new();

    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: WorkerRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                write_json_line(
                    &mut out,
                    &WorkerResponse {
                        id: 0,
                        ok: false,
                        pages: None,
                        ms: 0,
                        engine: RenderEngineKind::Word,
                        engine_version: None,
                        word_pid: None,
                        error: Some(format!("无效 worker 请求 JSON: {e}")),
                    },
                );
                continue;
            }
        };

        if req.op == WorkerOp::Shutdown {
            com_session.shutdown();
            write_json_line(
                &mut out,
                &WorkerResponse {
                    id: req.id,
                    ok: true,
                    pages: None,
                    ms: 0,
                    engine: req.engine.unwrap_or(RenderEngineKind::Word),
                    engine_version: None,
                    word_pid: None,
                    error: None,
                },
            );
            break;
        }

        let started = Instant::now();
        let engine = req.engine.unwrap_or(RenderEngineKind::Word);
        let markup = req.markup.unwrap_or_default();
        let fields = req.fields.unwrap_or_default();
        let timeout_ms = req.timeout_ms.unwrap_or(25_000);

        let result: Result<WorkerRenderOutcome, String> = (|| {
            let docx_str = req
                .docx_path
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "缺少 docxPath".to_string())?;
            let pdf_str = req
                .pdf_path
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "缺少 pdfPath".to_string())?;
            let src_docx = Path::new(docx_str);
            let dst_pdf = Path::new(pdf_str);

            inspect_docx_file_header(src_docx)?;
            if let Some(parent) = dst_pdf.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
            }

            if engine == RenderEngineKind::LibreOffice {
                com_session.shutdown();
                let pages = render_with_libreoffice(src_docx, dst_pdf, timeout_ms)?;
                return Ok(WorkerRenderOutcome {
                    pages,
                    engine_version: None,
                    word_pid: None,
                });
            }

            #[cfg(target_os = "windows")]
            {
                // Always copy to a fresh UUID temp path to evade Word Resiliency crash dialogs.
                let tmp_dir =
                    std::env::temp_dir().join(format!("onedoc_rw_doc_{}", Uuid::new_v4()));
                fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时文档目录失败: {e}"))?;
                let _guard = TempDirGuard(tmp_dir.clone());
                let uuid_docx = tmp_dir.join(format!("{}.docx", Uuid::new_v4()));
                fs::copy(src_docx, &uuid_docx)
                    .map_err(|e| format!("复制 UUID 临时 .docx 失败: {e}"))?;

                com_session.render(
                    ComRenderParams {
                        engine,
                        req_id: req.id,
                        uuid_docx_path: &uuid_docx,
                        pdf_path: dst_pdf,
                        markup,
                        fields,
                    },
                    &mut out,
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = (markup, fields);
                Err(format!(
                    "当前操作系统不支持 {} COM 渲染",
                    engine.display_name()
                ))
            }
        })();

        let elapsed = started.elapsed().as_millis() as u64;
        let resp = match result {
            Ok(meta) => WorkerResponse {
                id: req.id,
                ok: true,
                pages: meta.pages,
                ms: elapsed,
                engine,
                engine_version: meta.engine_version,
                word_pid: meta.word_pid,
                error: None,
            },
            Err(err) => WorkerResponse {
                id: req.id,
                ok: false,
                pages: None,
                ms: elapsed,
                engine,
                engine_version: None,
                word_pid: None,
                error: Some(err),
            },
        };
        write_json_line(&mut out, &resp);
    }

    com_session.shutdown();
    0
}
