use super::engines::{find_libreoffice_binary, libreoffice_profile_dir, path_to_file_url};
use super::protocol::{
    copy_bytes_stripping_ads, inspect_docx_file_header, inspect_word_file_magic,
    read_and_validate_pdf, validate_docx_zip_output, WordContainerMagicKind, WorkerOp,
    WorkerPidsEvent, WorkerRequest, WorkerResponse,
};
use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode};
use crate::common::fs_io::{atomic_write, hidden_command};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[cfg(all(test, target_os = "windows"))]
mod tests;

#[cfg(target_os = "windows")]
pub(super) fn locked_writing_input(path: &Path) -> Result<fs::File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };

    let file = fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
        .map_err(|e| format!("无法锁定 Word 排版输入: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("无法检查 Word 排版输入: {e}"))?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || meta.len() > crate::template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES
    {
        return Err("Word 排版输入无效或已替换".into());
    }
    Ok(file)
}

/// The request digest covers the in-memory projection before queuing. Re-read
/// the actual UUID file under a read-only sharing lock held through COM retries.
#[cfg(target_os = "windows")]
fn stage_writing_input(
    source: &Path,
    copy: &Path,
    expected: Option<&str>,
) -> Result<fs::File, String> {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;

    let expected = expected.ok_or("缺少 Word 排版输入摘要")?;
    let mut source = locked_writing_input(source)?;
    let mut target = fs::File::options()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(copy)
        .map_err(|e| format!("无法创建 Word 排版副本: {e}"))?;
    io::copy(&mut source, &mut target).map_err(|e| format!("复制 Word 排版输入失败: {e}"))?;
    drop(target);

    let mut pinned = locked_writing_input(copy)?;
    let mut bytes = Vec::new();
    pinned
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取 Word 排版副本失败: {e}"))?;
    if crate::common::crypto::sha256_hex(&bytes) != expected {
        return Err("[OD_REVISION_CONFLICT] Word 排版副本与写作内容不一致".into());
    }
    Ok(pinned)
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run_libreoffice_convert(
    src_path: &Path,
    input_file_name: &str,
    target_ext: &str,
    out_file_name: &str,
    timeout_ms: u64,
) -> Result<(TempDirGuard, PathBuf), String> {
    let soffice = find_libreoffice_binary()
        .ok_or_else(|| "未找到 LibreOffice (soffice) 可执行文件".to_string())?;
    let profile_dir = libreoffice_profile_dir();
    fs::create_dir_all(&profile_dir)
        .map_err(|e| format!("创建 LibreOffice profile 目录失败: {e}"))?;

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_rw_lo_{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建 LibreOffice 临时目录失败: {e}"))?;
    let tmp_guard = TempDirGuard(tmp_dir.clone());

    let tmp_input = tmp_dir.join(input_file_name);
    copy_bytes_stripping_ads(src_path, &tmp_input)?;

    let user_inst = format!("-env:UserInstallation={}", path_to_file_url(&profile_dir));
    let mut cmd = hidden_command(&soffice);
    cmd.args([
        "--headless",
        "--norestore",
        "--nofirststartwizard",
        &user_inst,
        "--convert-to",
        target_ext,
        "--outdir",
    ])
    .arg(&tmp_dir)
    .arg(&tmp_input);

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
                    return Err(format!("LibreOffice 转换超时 ({timeout_ms}ms)"));
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(format!("等待 LibreOffice 进程失败: {e}")),
        }
    };

    if !ok {
        return Err(format!("LibreOffice 转换 {target_ext} 退出失败"));
    }

    let generated = tmp_dir.join(out_file_name);
    Ok((tmp_guard, generated))
}

pub(super) const LO_PDF_EXPORT_FILTER: &str = r#"pdf:writer_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"true"},"ExportBookmarksToPDFDestination":{"type":"boolean","value":"true"}}"#;

fn render_with_libreoffice(
    docx_path: &Path,
    pdf_path: &Path,
    timeout_ms: u64,
) -> Result<Option<u32>, String> {
    let (_tmp_guard, generated) = run_libreoffice_convert(
        docx_path,
        "render_input.docx",
        LO_PDF_EXPORT_FILTER,
        "render_input.pdf",
        timeout_ms,
    )?;
    let (bytes, pages) = read_and_validate_pdf(&generated)?;
    atomic_write(pdf_path, &bytes)?;
    Ok(pages)
}

fn convert_doc_with_libreoffice(
    src_doc: &Path,
    dst_docx: &Path,
    timeout_ms: u64,
) -> Result<(), String> {
    let ext = legacy_word_extension(src_doc);
    let input_name = format!("legacy_input.{ext}");
    let (_tmp_guard, generated) = run_libreoffice_convert(
        src_doc,
        &input_name,
        "docx",
        "legacy_input.docx",
        timeout_ms,
    )?;
    validate_docx_zip_output(&generated)?;
    let bytes =
        fs::read(&generated).map_err(|e| format!("读取 LibreOffice .docx 输出失败: {e}"))?;
    atomic_write(dst_docx, &bytes)?;
    validate_docx_zip_output(dst_docx)?;
    Ok(())
}

fn legacy_word_extension(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("dot") => "dot",
        _ => "doc",
    }
}

fn write_json_line<T: serde::Serialize>(out: &mut impl Write, val: &T) {
    if let Ok(line) = serde_json::to_string(val) {
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

struct WorkerRenderOutcome {
    environment_sha256: Option<String>,
    layout: Option<crate::models::StudioWordLayout>,
    pages: Option<u32>,
    engine_version: Option<String>,
    word_pid: Option<u32>,
}

#[cfg(target_os = "windows")]
struct ComRenderParams<'a> {
    window: Option<(crate::models::StudioPageWindowRequest, &'a str)>,
    op: WorkerOp,
    map_pages: Option<&'a [u32]>,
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
            self.release_host(engine, req_id, out);
            self.host = Some(super::com_win::OfficeComHost::spawn(engine)?);
        }
        let host = self.host.as_ref().expect("host initialized");
        let ev = WorkerPidsEvent {
            id: req_id,
            event: "worker_pids".to_string(),
            engine,
            word_pid: host.primary_pid(),
            pids: host.owned_pids.clone(),
        };
        write_json_line(out, &ev);
        Ok(host)
    }

    fn with_warm_com_retry<F>(
        &mut self,
        engine: RenderEngineKind,
        req_id: u64,
        out: &mut impl Write,
        mut op: F,
    ) -> Result<(Option<String>, Option<u32>), String>
    where
        F: FnMut(&super::com_win::OfficeComHost) -> Result<(), String>,
    {
        let had_warm = self.host.as_ref().is_some_and(|h| h.engine == engine);
        let first_attempt = {
            let host = self.ensure_host(engine, req_id, out)?;
            let ver = host.version.clone();
            let pid = host.primary_pid();
            op(host).map(|()| (ver, pid))
        };

        match first_attempt {
            Ok(meta) => Ok(meta),
            Err(err) if had_warm && super::com_win::is_recoverable_com_disconnect(&err) => {
                // Dead warm COM server: drop cleanly and respawn once.
                self.shutdown();
                let host = self.ensure_host(engine, req_id, out)?;
                let ver = host.version.clone();
                let pid = host.primary_pid();
                op(host)?;
                Ok((ver, pid))
            }
            Err(err) => Err(err),
        }
    }

    fn render(
        &mut self,
        params: ComRenderParams<'_>,
        out: &mut impl Write,
    ) -> Result<WorkerRenderOutcome, String> {
        let mut environment_sha256 = None;
        let mut layout = None;
        let (engine_version, word_pid) =
            self.with_warm_com_retry(params.engine, params.req_id, out, |host| {
                if matches!(params.op, WorkerOp::StudioPages | WorkerOp::WritingPages) {
                    let (environment, geometry) = host.render_print_pages(
                        params.uuid_docx_path,
                        params.pdf_path,
                        params.map_pages,
                        params.op,
                        params.window,
                    )?;
                    environment_sha256 = Some(environment);
                    layout = geometry;
                    return Ok(());
                }
                host.render_docx_to_pdf(
                    params.uuid_docx_path,
                    params.pdf_path,
                    params.markup,
                    params.fields,
                    WorkerOp::Render,
                    None,
                )
                .map(|_| ())
            })?;

        let pages = if matches!(params.op, WorkerOp::StudioPages | WorkerOp::WritingPages) {
            None
        } else {
            read_and_validate_pdf(params.pdf_path)?.1
        };
        Ok(WorkerRenderOutcome {
            environment_sha256,
            layout,
            pages,
            engine_version,
            word_pid,
        })
    }

    fn convert_doc_to_docx(
        &mut self,
        engine: RenderEngineKind,
        req_id: u64,
        clean_src_path: &Path,
        dst_docx_path: &Path,
        out: &mut impl Write,
    ) -> Result<WorkerRenderOutcome, String> {
        let (engine_version, word_pid) = self.with_warm_com_retry(engine, req_id, out, |host| {
            host.convert_doc_to_docx(clean_src_path, dst_docx_path)
        })?;
        validate_docx_zip_output(dst_docx_path)?;
        Ok(WorkerRenderOutcome {
            environment_sha256: None,
            layout: None,
            pages: None,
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

impl WorkerComSession {
    // A retry can replace a host under the same request ID. Report the
    // release even if the next engine fails before opening a document.
    fn release_host(&mut self, engine: RenderEngineKind, id: u64, out: &mut impl Write) {
        self.shutdown();
        let ev = WorkerPidsEvent {
            id,
            event: "worker_pids".to_string(),
            engine,
            word_pid: None,
            pids: Vec::new(),
        };
        write_json_line(out, &ev);
    }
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
                        window_pdf_sha256: None,
                        environment_sha256: None,
                        layout: None,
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
                    window_pdf_sha256: None,
                    environment_sha256: None,
                    layout: None,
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
        #[cfg(target_os = "windows")]
        if let Some(host) = &com_session.host {
            host.retain_window_for(&req);
        }
        let engine = req.engine.unwrap_or(RenderEngineKind::Word);
        let markup = req.markup.unwrap_or_default();
        let fields = req.fields.unwrap_or_default();
        let timeout_ms = req.timeout_ms.unwrap_or(25_000);

        let result: Result<WorkerRenderOutcome, String> = match req.op {
            WorkerOp::Shutdown => unreachable!("shutdown handled above"),
            WorkerOp::Render | WorkerOp::StudioPages | WorkerOp::WritingPages => (|| {
                if matches!(req.op, WorkerOp::StudioPages | WorkerOp::WritingPages)
                    && (engine != RenderEngineKind::Word
                        || fields != RenderFieldsMode::None
                        || markup != RenderMarkupMode::Final)
                {
                    return Err("页面排版仅接受 Word 最终稿".into());
                }
                if let Some(pages) = &req.map_pages {
                    if req.op != WorkerOp::StudioPages || req.window.is_some() {
                        return Err("页面映射必须使用 Word 页面输出".into());
                    }
                    super::word_layout::validate_requested_pages(pages)?;
                }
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
                    com_session.release_host(engine, req.id, &mut out);
                    let pages = render_with_libreoffice(src_docx, dst_pdf, timeout_ms)?;
                    return Ok(WorkerRenderOutcome {
                        environment_sha256: None,
                        layout: None,
                        pages,
                        engine_version: None,
                        word_pid: None,
                    });
                }

                #[cfg(target_os = "windows")]
                {
                    if let Some(window) = req.window {
                        if req.op != WorkerOp::StudioPages {
                            return Err("局部页面必须使用 Word 制模输出".into());
                        }
                        window.validate()?;
                        let digest = req
                            .expected_input_sha256
                            .as_deref()
                            .ok_or("缺少页面输入摘要")?;
                        return com_session.render(
                            ComRenderParams {
                                window: Some((window, digest)),
                                op: req.op,
                                map_pages: None,
                                engine,
                                req_id: req.id,
                                uuid_docx_path: src_docx,
                                pdf_path: dst_pdf,
                                markup,
                                fields,
                            },
                            &mut out,
                        );
                    }
                    // Always copy to a fresh UUID temp path to evade Word Resiliency crash dialogs.
                    let tmp_dir =
                        std::env::temp_dir().join(format!("onedoc_rw_doc_{}", Uuid::new_v4()));
                    fs::create_dir(&tmp_dir).map_err(|e| format!("创建临时文档目录失败: {e}"))?;
                    let _guard = TempDirGuard(tmp_dir.clone());
                    let uuid_docx = tmp_dir.join(format!("{}.docx", Uuid::new_v4()));
                    let _pinned = if req.op == WorkerOp::WritingPages {
                        Some(stage_writing_input(
                            src_docx,
                            &uuid_docx,
                            req.expected_input_sha256.as_deref(),
                        )?)
                    } else {
                        fs::copy(src_docx, &uuid_docx)
                            .map_err(|e| format!("复制 UUID 临时 .docx 失败: {e}"))?;
                        None
                    };

                    com_session.render(
                        ComRenderParams {
                            window: None,
                            op: req.op,
                            map_pages: req.map_pages.as_deref(),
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
            })(),
            WorkerOp::ConvertDocToDocx => (|| {
                let input_str = req
                    .input_path
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| "缺少 inputPath".to_string())?;
                let out_str = req
                    .output_docx_path
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| "缺少 outputDocxPath".to_string())?;
                let src_doc = Path::new(input_str);
                let dst_docx = Path::new(out_str);

                match inspect_word_file_magic(src_doc)? {
                    WordContainerMagicKind::Ole2Legacy => {}
                    WordContainerMagicKind::ZipOoxml => {
                        return Err("输入文件已是 OOXML ZIP 容器，无需走 OLE2 转换通道".to_string());
                    }
                }

                if let Some(parent) = dst_docx.parent() {
                    if !parent.as_os_str().is_empty() {
                        fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
                    }
                }

                // Rewrite raw bytes into a fresh UUID temp file (NEVER fs::copy) to strip Windows ADS.
                let tmp_dir =
                    std::env::temp_dir().join(format!("onedoc_rw_conv_{}", Uuid::new_v4()));
                fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时转换目录失败: {e}"))?;
                let _guard = TempDirGuard(tmp_dir.clone());
                let ext = legacy_word_extension(src_doc);
                let clean_src = tmp_dir.join(format!("{}.{}", Uuid::new_v4(), ext));
                copy_bytes_stripping_ads(src_doc, &clean_src)?;

                let outcome = if engine == RenderEngineKind::LibreOffice {
                    com_session.release_host(engine, req.id, &mut out);
                    convert_doc_with_libreoffice(&clean_src, dst_docx, timeout_ms)?;
                    WorkerRenderOutcome {
                        environment_sha256: None,
                        layout: None,
                        pages: None,
                        engine_version: None,
                        word_pid: None,
                    }
                } else {
                    #[cfg(target_os = "windows")]
                    {
                        com_session
                            .convert_doc_to_docx(engine, req.id, &clean_src, dst_docx, &mut out)?
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        return Err(format!(
                            "当前操作系统不支持 {} COM 转换",
                            engine.display_name()
                        ));
                    }
                };
                validate_docx_zip_output(dst_docx)?;
                Ok(outcome)
            })(),
        };

        let elapsed = started.elapsed().as_millis() as u64;
        #[cfg(target_os = "windows")]
        if result.is_err() {
            if let Some(host) = &com_session.host {
                host.clear_window();
            }
        }
        let resp = match result {
            Ok(meta) => WorkerResponse {
                #[cfg(target_os = "windows")]
                window_pdf_sha256: req
                    .window
                    .and_then(|_| com_session.host.as_ref()?.window_pdf_sha256()),
                #[cfg(not(target_os = "windows"))]
                window_pdf_sha256: None,
                environment_sha256: meta.environment_sha256,
                layout: meta.layout,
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
                window_pdf_sha256: None,
                environment_sha256: None,
                layout: None,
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
