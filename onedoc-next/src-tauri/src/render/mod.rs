use crate::document::Document;
use crate::template::Groups;
use crate::{docx, validation};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;

static WORD_SESSION: Mutex<()> = Mutex::new(());
const UNAVAILABLE: &str = "[WORD_UNAVAILABLE] 无法启动 Microsoft Word，请确认已安装并可正常打开。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    docx: String,
    pdf: String,
    missing_fonts: Vec<String>,
}

#[derive(Serialize)]
pub struct Copied {
    blocks: usize,
}

fn family(name: &str) -> String {
    // Localized and English names for the same font. Similar typefaces are
    // deliberately distinct, so a substitution is still reported.
    match name {
        "宋体" => "simsun".into(),
        "新宋体" => "nsimsun".into(),
        "黑体" => "simhei".into(),
        "微软雅黑" => "microsoft yahei".into(),
        "楷体" => "kaiti".into(),
        "仿宋" => "fangsong".into(),
        _ => name.to_lowercase(),
    }
}

fn missing_fonts(groups: &Groups, available: &[String]) -> Vec<String> {
    let families = available.iter().map(|n| family(n)).collect::<BTreeSet<_>>();
    let requested = [
        &groups.title,
        &groups.heading1.font,
        &groups.heading2.font,
        &groups.heading3.font,
        &groups.body.font,
        &groups.table.header,
        &groups.table.cell,
        &groups.figure_caption,
        &groups.table_caption,
    ];
    requested
        .into_iter()
        .flat_map(|f| [&f.cjk, &f.latin])
        .filter(|name| !families.contains(&family(name)))
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn worker_error(exit: Option<i32>) -> String {
    match exit {
        Some(10) => UNAVAILABLE,
        Some(11) => "[WORD_UNAVAILABLE] 无法确认独立的 Word 实例，请稍后重试。",
        Some(12) => "Word 无法只读打开生成的文档。",
        Some(13) => "Word 输出预览失败，请检查打印机和当前排版。",
        Some(14) => "无法确认 Word 已安全退出，请检查是否有窗口正在使用此实例。",
        Some(15) => "Word 排版超时，请检查 Word 是否响应后重试。",
        Some(16) => "无法读取 Word 可用字体，请重试。",
        Some(17) => "Word 无法完整复制选区，请重试或改用 DOCX 导出。",
        Some(18) => "无法确认剪贴板保留了 Word 格式，请重试或改用 DOCX 导出。",
        Some(19) => "剪贴板内容已变化，已取消复制。请确认后重试。",
        _ => "Word 进程异常退出。",
    }
    .into()
}

#[cfg(windows)]
fn clipboard_sequence() -> Result<u32, String> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetClipboardSequenceNumber() -> u32;
    }
    // SAFETY: this user32 function has no arguments or pointer preconditions.
    match unsafe { GetClipboardSequenceNumber() } {
        0 => Err(worker_error(Some(17))),
        sequence => Ok(sequence),
    }
}

#[cfg(not(windows))]
fn clipboard_sequence() -> Result<u32, String> {
    Err(worker_error(Some(10)))
}

#[cfg(windows)]
fn run_word(root: &Path, copy_sequence: Option<u32>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let system = std::env::var_os("SystemRoot").ok_or(UNAVAILABLE)?;
    let executable = Path::new(&system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    if !executable.is_absolute() || !executable.is_file() {
        return Err(UNAVAILABLE.into());
    }
    // Windows PowerShell expects a UTF-16LE command. Keep the script static
    // and all paths out of its source, including when a user name has spaces.
    let script: Vec<u8> = include_str!("word.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut command = Command::new(executable);
    match copy_sequence {
        Some(sequence) => command.env("ONEDOC_NEXT_COPY_SEQUENCE", sequence.to_string()),
        None => command.env_remove("ONEDOC_NEXT_COPY_SEQUENCE"),
    };
    let mut child = command
        .creation_flags(0x08000000)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-EncodedCommand",
        ])
        .arg(STANDARD.encode(script))
        .env("ONEDOC_NEXT_RENDER_DIR", root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{UNAVAILABLE}（{e}）"))?;

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(worker_error(status.code())),
            Ok(None) if started.elapsed() < Duration::from_secs(75) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            outcome => {
                // This handle belongs only to the worker. Its earlier watchdog
                // owns the verified Word handle and never looks up a PID to kill.
                child
                    .kill()
                    .map_err(|e| format!("无法终止 Word 工作进程（{e}）"))?;
                child
                    .wait()
                    .map_err(|e| format!("Word 工作进程未退出（{e}）"))?;
                return Err(match outcome {
                    Err(e) => format!("无法读取 Word 工作进程状态（{e}）"),
                    Ok(_) => worker_error(Some(15)),
                });
            }
        }
    }
}

#[cfg(not(windows))]
fn run_word(_root: &Path, _copy_sequence: Option<u32>) -> Result<(), String> {
    Err(worker_error(Some(10)))
}

fn read_output(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("无法读取预览文件（{e}）"))?;
    if bytes.len() as u64 > limit {
        return Err("预览文件超过大小限制。".into());
    }
    Ok(bytes)
}

fn with_word_file<T>(
    cache: &Path,
    bytes: &[u8],
    worker: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    fs::create_dir_all(cache).map_err(|e| format!("无法准备缓存目录（{e}）"))?;
    let job = tempfile::Builder::new()
        .prefix("word-")
        .tempdir_in(cache)
        .map_err(|e| format!("无法创建 Word 临时目录（{e}）"))?;
    let result = (|| {
        let root = job.path();
        File::create_new(root.join("document.docx"))
            .and_then(|mut f| f.write_all(bytes))
            .map_err(|e| format!("无法写入 Word 临时副本（{e}）"))?;
        worker(root)
    })();
    match (result, job.close()) {
        (outcome, Ok(())) => outcome,
        (Ok(_), Err(e)) => Err(format!("无法清理 Word 临时副本（{e}）")),
        (Err(reason), Err(e)) => Err(format!("{reason} 无法清理 Word 临时副本（{e}）")),
    }
}

fn render_in(
    cache: &Path,
    document_json: &str,
    worker: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Preview, String> {
    let document: Document =
        validation::decode(document_json.as_bytes()).map_err(|e| format!("无法解析文档（{e}）"))?;
    let bytes = docx::compile(&document)?;
    with_word_file(cache, &bytes, |root| {
        worker(root)?;
        let pdf = read_output(&root.join("preview.pdf"), 128 * 1024 * 1024)?;
        if !pdf.starts_with(b"%PDF-") || !pdf.trim_ascii_end().ends_with(b"%%EOF") {
            return Err("Word 生成的 PDF 文件不完整。".into());
        }
        let fonts = read_output(&root.join("fonts.json"), 2 * 1024 * 1024)?;
        let fonts: Vec<String> =
            serde_json::from_slice(&fonts).map_err(|_| "无法解析 Word 字体列表。")?;
        if fonts.is_empty() {
            return Err(worker_error(Some(16)));
        }
        Ok(Preview {
            docx: STANDARD.encode(&bytes),
            pdf: STANDARD.encode(&pdf),
            missing_fonts: missing_fonts(&document.template.groups, &fonts),
        })
    })
}

fn copy_in(
    cache: &Path,
    document_json: &str,
    preview_docx: &str,
    first: usize,
    last: usize,
    worker: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Copied, String> {
    let document: Document =
        validation::decode(document_json.as_bytes()).map_err(|e| format!("无法解析文档（{e}）"))?;
    let bytes = docx::compile_for_copy(&document, preview_docx, first, last)?;
    with_word_file(cache, &bytes, worker)?;
    Ok(Copied {
        blocks: last - first + 1,
    })
}

#[tauri::command]
pub async fn render_word(app: tauri::AppHandle, document_json: String) -> Result<Preview, String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _session = WORD_SESSION
            .lock()
            .map_err(|_| "Word 预览服务异常，请重启应用。")?;
        render_in(&cache, &document_json, |root| run_word(root, None))
    })
    .await
    .map_err(|e| format!("Word 预览任务失败（{e}）"))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CopyRequest {
    document_json: String,
    preview_docx: String,
    first: usize,
    last: usize,
}

fn copy_request(body: &InvokeBody) -> Result<CopyRequest, &'static str> {
    const INVALID: &str = "复制参数无效。";
    match body {
        InvokeBody::Json(value) if value.is_object() => {
            CopyRequest::deserialize(value).map_err(|_| INVALID)
        }
        _ => Err(INVALID),
    }
}

#[tauri::command]
pub async fn copy_word(app: tauri::AppHandle, request: Request<'_>) -> Result<Copied, String> {
    let CopyRequest {
        document_json,
        preview_docx,
        first,
        last,
    } = copy_request(request.body())?;
    // Capture before waiting for an outstanding preview or compiling the DOCX.
    // Word rechecks just before Range.Copy to protect intervening user copies.
    let sequence = clipboard_sequence()?;
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _session = WORD_SESSION
            .lock()
            .map_err(|_| "Word 复制服务异常，请重启应用。")?;
        copy_in(&cache, &document_json, &preview_docx, first, last, |root| {
            run_word(root, Some(sequence))
        })
    })
    .await
    .map_err(|e| format!("Word 复制任务失败（{e}）"))?
}

#[cfg(test)]
mod tests;
