use super::html_renderer::render_document_html_with_assets;
use super::PdfExportResult;
#[cfg(target_os = "windows")]
use crate::common::fs_io::hidden_program;
use crate::common::fs_io::{hidden_command, strip_verbatim_prefix, to_abs_no_verbatim};
use crate::docx_compiler::{
    compile_docx_to_file_with_assets, compile_docx_to_file_with_native_shell,
};
use crate::models::{DocDocument, StyleProfile};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, ExitStatus, Stdio};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[cfg(target_os = "windows")]
const WORD_COM_TIMEOUT: Duration = Duration::from_secs(30);
const LIBREOFFICE_TIMEOUT: Duration = Duration::from_secs(45);
const HEADLESS_BROWSER_TIMEOUT: Duration = Duration::from_secs(30);
const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(50);

const FALLBACK_PRINT_MESSAGE: &str = "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PdfEngineKind {
    WordCom,
    LibreOffice,
    HeadlessBrowser,
}

pub(super) const ENGINE_PRIORITY: [PdfEngineKind; 3] = [
    PdfEngineKind::WordCom,
    PdfEngineKind::LibreOffice,
    PdfEngineKind::HeadlessBrowser,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChildWaitOutcome {
    Exited(ExitStatus),
    TimedOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DocxProgIdKind {
    Word,
    Wps,
    Other,
    Unset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct WordRegistryProbe {
    pub(super) has_word_application: bool,
    pub(super) docx_default_progid: Option<String>,
}

impl WordRegistryProbe {
    pub(super) fn from_parts(
        has_word_application: bool,
        docx_default_progid: Option<String>,
    ) -> Self {
        let normalized = docx_default_progid
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            has_word_application,
            docx_default_progid: normalized,
        }
    }

    pub(super) fn docx_progid_kind(&self) -> DocxProgIdKind {
        classify_docx_progid(self.docx_default_progid.as_deref())
    }

    pub(super) fn supports_word_com(&self) -> bool {
        self.has_word_application || self.docx_progid_kind() == DocxProgIdKind::Word
    }
}

pub(super) fn classify_docx_progid(progid: Option<&str>) -> DocxProgIdKind {
    let Some(raw) = progid.map(str::trim).filter(|s| !s.is_empty()) else {
        return DocxProgIdKind::Unset;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("word.document") || lower.starts_with("word.application") {
        DocxProgIdKind::Word
    } else if lower.starts_with("wps.docx") || lower.starts_with("kwps.") {
        DocxProgIdKind::Wps
    } else {
        DocxProgIdKind::Other
    }
}

#[cfg(any(target_os = "windows", test))]
pub(super) fn normalize_registry_exe_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(PathBuf::from(trimmed))
}

#[cfg(target_os = "windows")]
fn read_hkcr_default_value(subkey: &str) -> Option<String> {
    use winreg::enums::HKEY_CLASSES_ROOT;
    use winreg::RegKey;

    let key = RegKey::predef(HKEY_CLASSES_ROOT).open_subkey(subkey).ok()?;
    let val: String = key.get_value("").ok()?;
    let trimmed = val.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(target_os = "windows")]
fn has_hkcr_subkey(subkey: &str) -> bool {
    use winreg::enums::HKEY_CLASSES_ROOT;
    use winreg::RegKey;

    RegKey::predef(HKEY_CLASSES_ROOT)
        .open_subkey(subkey)
        .is_ok()
}

#[cfg(target_os = "windows")]
pub(super) fn probe_word_registry() -> WordRegistryProbe {
    let has_word_application = has_hkcr_subkey("Word.Application");
    let docx_default_progid = read_hkcr_default_value(".docx");
    WordRegistryProbe::from_parts(has_word_application, docx_default_progid)
}

#[cfg(target_os = "windows")]
fn read_windows_app_path_exe(exe_name: &str) -> Option<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let subkey = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}");
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        if let Ok(key) = RegKey::predef(root).open_subkey(&subkey) {
            if let Ok(raw) = key.get_value::<String, _>("") {
                if let Some(path) = normalize_registry_exe_path(&raw).filter(|p| p.is_file()) {
                    return Some(path);
                }
            }
        }
    }
    None
}

#[cfg(any(target_os = "windows", test))]
pub(super) const WORD_COM_PS_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
$ownsWord = $false
$prePids = @{}
Get-Process -Name WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $prePids[$_.Id] = $true }
try {
  $word = New-Object -ComObject Word.Application
  $postPids = @(Get-Process -Name WINWORD -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
  $newPids = @($postPids | Where-Object { -not $prePids.ContainsKey($_) })
  if ($newPids.Count -eq 0) {
    throw "Aborted Word COM export: existing Word instance reused."
  }
  if ($word.Documents.Count -gt 0) {
    throw "Aborted Word COM export: Word instance already has open documents."
  }
  $targetPid = $null
  if ($newPids.Count -eq 1) {
    $targetPid = $newPids[0]
  } else {
    $embedded = @(
      Get-CimInstance Win32_Process -Filter "Name='WINWORD.EXE'" -ErrorAction SilentlyContinue |
        Where-Object { ($newPids -contains [int]$_.ProcessId) -and ($_.CommandLine -match '(?i)[-/]Embedding') } |
        Select-Object -ExpandProperty ProcessId
    )
    if ($embedded.Count -eq 1) {
      $targetPid = [int]$embedded[0]
    } else {
      throw "Aborted Word COM export: ambiguous concurrent WINWORD.EXE processes."
    }
  }
  $ownsWord = $true
  if ($env:ONEDOC_WORD_PID_FILE -and $targetPid) {
    Set-Content -LiteralPath $env:ONEDOC_WORD_PID_FILE -Value ([string]$targetPid) -Encoding Ascii -NoNewline
  }
  $word.AutomationSecurity = 3
  $word.DisplayAlerts = 0
  $word.Visible = $false
  $doc = $word.Documents.Open($env:ONEDOC_DOCX, $false, $true, $false, "", "")
  $doc.ExportAsFixedFormat($env:ONEDOC_PDF, 17)
} finally {
  if ($doc -ne $null) {
    try { $doc.Close($false) } catch {}
  }
  if ($ownsWord -and ($word -ne $null)) {
    try { $word.Quit($false) } catch {}
  }
  if ($doc -ne $null) {
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) } catch {}
  }
  if ($word -ne $null) {
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) } catch {}
  }
}
"#;

pub(super) fn wait_child_with_timeout(
    child: &mut Child,
    timeout: Duration,
    poll_interval: Duration,
) -> io::Result<ChildWaitOutcome> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(ChildWaitOutcome::Exited(status));
        }
        let now = Instant::now();
        if now >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(ChildWaitOutcome::TimedOut);
        }
        let remaining = deadline.saturating_duration_since(now);
        std::thread::sleep(poll_interval.min(remaining));
    }
}

#[cfg(any(target_os = "windows", test))]
pub(super) fn parse_tasklist_pids(output: &str, expected_image: &str) -> HashSet<u32> {
    let mut pids = HashSet::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('"') {
            continue;
        }
        let mut fields = trimmed.split("\",\"");
        let (Some(first), Some(second)) = (fields.next(), fields.next()) else {
            continue;
        };
        let image = first.trim_start_matches('"').trim();
        if !image.eq_ignore_ascii_case(expected_image) {
            continue;
        }
        let pid_str = second.trim_end_matches('"').trim();
        if let Ok(pid) = pid_str.parse::<u32>() {
            if pid > 0 {
                pids.insert(pid);
            }
        }
    }
    pids
}

#[cfg(any(target_os = "windows", test))]
pub(super) fn select_newly_spawned_pids(
    pre_pids: Option<&HashSet<u32>>,
    reported_pid: Option<u32>,
    post_pids: Option<&HashSet<u32>>,
) -> Vec<u32> {
    if let Some(pid) = reported_pid.filter(|&p| p > 0) {
        let is_preexisting = pre_pids.is_some_and(|pre| pre.contains(&pid));
        if !is_preexisting {
            return vec![pid];
        }
    }
    if let (Some(pre), Some(post)) = (pre_pids, post_pids) {
        let mut diff: Vec<u32> = post.difference(pre).copied().collect();
        diff.sort_unstable();
        return diff;
    }
    Vec::new()
}

#[cfg(target_os = "windows")]
fn snapshot_process_pids(image_name: &str) -> Result<HashSet<u32>, String> {
    let filter = format!("IMAGENAME eq {image_name}");
    let output = hidden_program("tasklist")
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("failed to run tasklist for {image_name}: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "tasklist exited with status {:?} for {image_name}",
            output.status.code()
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(parse_tasklist_pids(&text, image_name))
}

#[cfg(target_os = "windows")]
fn read_pid_file(path: &Path) -> Option<u32> {
    let raw = fs::read_to_string(path).ok()?;
    raw.trim().parse::<u32>().ok().filter(|&pid| pid > 0)
}

#[cfg(target_os = "windows")]
fn kill_pids(pids: &[u32]) {
    for &pid in pids {
        let _ = hidden_program("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(target_os = "windows")]
fn cleanup_newly_spawned_word_pids(pid_file: &Path, pre_word_pids: Option<&HashSet<u32>>) {
    let reported_pid = read_pid_file(pid_file);
    let post_word_pids = if reported_pid.is_none() && pre_word_pids.is_some() {
        snapshot_process_pids("WINWORD.EXE").ok()
    } else {
        None
    };
    let to_kill = select_newly_spawned_pids(pre_word_pids, reported_pid, post_word_pids.as_ref());
    kill_pids(&to_kill);
}

fn run_command_with_timeout(cmd: &mut std::process::Command, timeout: Duration) -> bool {
    let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    matches!(
        wait_child_with_timeout(&mut child, timeout, PROCESS_POLL_INTERVAL),
        Ok(ChildWaitOutcome::Exited(status)) if status.success()
    )
}

fn compile_temp_docx(
    doc: &DocDocument,
    style: &StyleProfile,
    tmp_docx: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
    native_shell: Option<(&[u8], Option<&str>)>,
) -> bool {
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if let Some((dotx_bytes, hn_mode)) = native_shell {
        compile_docx_to_file_with_native_shell(
            doc,
            style,
            &tmp_docx.to_string_lossy(),
            dotx_bytes,
            hn_mode,
            base_dir,
            od_assets,
        )
        .is_ok()
    } else {
        compile_docx_to_file_with_assets(
            doc,
            style,
            &tmp_docx.to_string_lossy(),
            base_dir,
            od_assets,
        )
        .is_ok()
    }
}

pub(super) fn path_to_file_url(path: &Path) -> String {
    let clean = strip_verbatim_prefix(path);
    format!(
        "file:///{}",
        clean
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    )
}

pub(super) fn libreoffice_profile_dir() -> PathBuf {
    std::env::temp_dir().join("onedoc_lo_profile")
}

fn is_nonempty_file(path: &Path) -> bool {
    path.is_file() && fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false)
}

fn ensure_parent_dir(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn find_libreoffice() -> Option<PathBuf> {
    let path_names: &[&str] = if cfg!(target_os = "windows") {
        &["soffice.exe", "soffice.com", "soffice"]
    } else {
        &["soffice", "libreoffice"]
    };
    if let Some(p) = find_in_path(path_names) {
        return Some(p);
    }

    let candidates: Vec<PathBuf> = if cfg!(target_os = "windows") {
        vec![
            PathBuf::from(r"C:\Program Files\LibreOffice\program\soffice.exe"),
            PathBuf::from(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
        ]
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from(
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        )]
    } else {
        vec![
            PathBuf::from("/usr/bin/soffice"),
            PathBuf::from("/usr/bin/libreoffice"),
            PathBuf::from("/usr/local/bin/soffice"),
        ]
    };

    candidates.into_iter().find(|p| p.is_file())
}

fn find_headless_browser() -> Option<(&'static str, PathBuf)> {
    let mut candidates: Vec<(&'static str, PathBuf)> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Some(p) = find_in_path(&["msedge.exe", "msedge"]) {
            candidates.push(("edge", p));
        }
        if let Some(p) = read_windows_app_path_exe("msedge.exe") {
            candidates.push(("edge", p));
        }
        candidates.push((
            "edge",
            PathBuf::from(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        ));
        candidates.push((
            "edge",
            PathBuf::from(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        ));
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            candidates.push((
                "edge",
                PathBuf::from(&local).join(r"Microsoft\Edge\Application\msedge.exe"),
            ));
            candidates.push((
                "chrome",
                PathBuf::from(&local).join(r"Google\Chrome\Application\chrome.exe"),
            ));
        }
        if let Some(p) = find_in_path(&["chrome.exe", "chrome"]) {
            candidates.push(("chrome", p));
        }
        if let Some(p) = read_windows_app_path_exe("chrome.exe") {
            candidates.push(("chrome", p));
        }
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        ));
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        ));
    }

    #[cfg(target_os = "macos")]
    {
        candidates.push((
            "edge",
            PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        ));
        candidates.push((
            "chrome",
            PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        ));
        if let Some(p) = find_in_path(&["msedge", "google-chrome", "chromium"]) {
            candidates.push(("chrome", p));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for name in ["msedge", "microsoft-edge"] {
            if let Some(p) = find_in_path(&[name]) {
                candidates.push(("edge", p));
            }
        }
        for name in ["google-chrome", "chromium", "chromium-browser", "chrome"] {
            if let Some(p) = find_in_path(&[name]) {
                candidates.push(("chrome", p));
            }
        }
        candidates.push(("edge", PathBuf::from("/usr/bin/microsoft-edge")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/google-chrome")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/chromium")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/chromium-browser")));
    }

    candidates.into_iter().find(|(_, p)| p.is_file())
}

pub(super) fn load_optional_od_assets(
    od_path: Option<&str>,
) -> Result<Option<HashMap<String, Vec<u8>>>, String> {
    match od_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if Path::new(p).is_file() => {
            Ok(Some(crate::od_format::load_od_assets_map(Path::new(p))?))
        }
        _ => Ok(None),
    }
}

fn try_libreoffice_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
    native_shell: Option<(&[u8], Option<&str>)>,
) -> Option<PdfExportResult> {
    let soffice = find_libreoffice()?;
    let profile_dir = libreoffice_profile_dir();
    if fs::create_dir_all(&profile_dir).is_err() {
        return None;
    }

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_lo_{}", Uuid::new_v4()));
    if fs::create_dir_all(&tmp_dir).is_err() {
        return None;
    }

    let tmp_docx = tmp_dir.join("export_source.docx");
    if !compile_temp_docx(
        doc,
        style,
        &tmp_docx,
        workspace_root,
        od_assets,
        native_shell,
    ) {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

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
    let ok_status = run_command_with_timeout(&mut cmd, LIBREOFFICE_TIMEOUT);

    let generated = tmp_dir.join("export_source.pdf");
    if ok_status && is_nonempty_file(&generated) {
        ensure_parent_dir(abs_pdf_path);
        if fs::copy(&generated, abs_pdf_path).is_ok() {
            let _ = fs::remove_dir_all(&tmp_dir);
            return Some(PdfExportResult {
                ok: true,
                output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
                engine: Some("libreoffice".to_string()),
                fallback_print: None,
                message: "已使用 LibreOffice 导出 PDF".to_string(),
            });
        }
    }

    let _ = fs::remove_dir_all(&tmp_dir);
    None
}

#[cfg(target_os = "windows")]
fn try_word_com_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
    native_shell: Option<(&[u8], Option<&str>)>,
) -> Option<PdfExportResult> {
    if !probe_word_registry().supports_word_com() {
        return None;
    }

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_word_pdf_{}", Uuid::new_v4()));
    if fs::create_dir_all(&tmp_dir).is_err() {
        return None;
    }
    let tmp_docx = tmp_dir.join("source.docx");
    let pid_file = tmp_dir.join("word.pid");
    if !compile_temp_docx(
        doc,
        style,
        &tmp_docx,
        workspace_root,
        od_assets,
        native_shell,
    ) {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }
    ensure_parent_dir(abs_pdf_path);

    let pre_word_pids = snapshot_process_pids("WINWORD.EXE").ok();
    let spawn_res = hidden_program("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            WORD_COM_PS_SCRIPT,
        ])
        .env("ONEDOC_DOCX", &tmp_docx)
        .env("ONEDOC_PDF", abs_pdf_path)
        .env("ONEDOC_WORD_PID_FILE", &pid_file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();

    let ok_status = match spawn_res {
        Ok(mut child) => {
            match wait_child_with_timeout(&mut child, WORD_COM_TIMEOUT, PROCESS_POLL_INTERVAL) {
                Ok(ChildWaitOutcome::Exited(status)) => status.success(),
                Ok(ChildWaitOutcome::TimedOut) => {
                    cleanup_newly_spawned_word_pids(&pid_file, pre_word_pids.as_ref());
                    false
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    cleanup_newly_spawned_word_pids(&pid_file, pre_word_pids.as_ref());
                    false
                }
            }
        }
        Err(_) => false,
    };

    let ok = ok_status && is_nonempty_file(abs_pdf_path);
    let _ = fs::remove_dir_all(&tmp_dir);

    if ok {
        Some(PdfExportResult {
            ok: true,
            output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
            engine: Some("word".to_string()),
            fallback_print: None,
            message: "已使用 Microsoft Word 导出 PDF".to_string(),
        })
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn try_word_com_pdf(
    _doc: &DocDocument,
    _style: &StyleProfile,
    _abs_pdf_path: &Path,
    _workspace_root: Option<&str>,
    _od_assets: Option<&HashMap<String, Vec<u8>>>,
    _native_shell: Option<(&[u8], Option<&str>)>,
) -> Option<PdfExportResult> {
    None
}

fn try_headless_browser_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    html_content: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Option<PdfExportResult> {
    let (engine_name, browser_path) = find_headless_browser()?;
    let tmp_dir = std::env::temp_dir().join(format!("onedoc_browser_pdf_{}", Uuid::new_v4()));
    let user_data_dir = tmp_dir.join("profile");
    if fs::create_dir_all(&user_data_dir).is_err() {
        return None;
    }

    let html = match html_content {
        Some(h) if !h.trim().is_empty() => h.to_string(),
        _ => render_document_html_with_assets(doc, style, workspace_root, od_assets),
    };
    let tmp_html = tmp_dir.join("render.html");
    if fs::write(&tmp_html, html).is_err() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

    ensure_parent_dir(abs_pdf_path);

    let print_arg = format!("--print-to-pdf={}", abs_pdf_path.to_string_lossy());
    let data_dir_arg = format!("--user-data-dir={}", user_data_dir.to_string_lossy());
    let html_url = path_to_file_url(&tmp_html);

    let mut cmd = hidden_command(&browser_path);
    cmd.args([
        "--headless",
        "--disable-gpu",
        "--no-pdf-header-footer",
        &print_arg,
        &data_dir_arg,
        &html_url,
    ]);
    let ok_status = run_command_with_timeout(&mut cmd, HEADLESS_BROWSER_TIMEOUT);

    let ok = ok_status && is_nonempty_file(abs_pdf_path);
    let _ = fs::remove_dir_all(&tmp_dir);

    if ok {
        Some(PdfExportResult {
            ok: true,
            output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
            engine: Some(engine_name.to_string()),
            fallback_print: None,
            message: format!("已使用 {} Headless 导出 PDF", engine_name),
        })
    } else {
        None
    }
}

pub(super) fn run_pdf_engines_in_order<F>(mut run_engine: F) -> Option<PdfExportResult>
where
    F: FnMut(PdfEngineKind) -> Option<PdfExportResult>,
{
    for engine in ENGINE_PRIORITY {
        if let Some(res) = run_engine(engine) {
            return Some(res);
        }
    }
    None
}

pub(super) fn fallback_print_result() -> PdfExportResult {
    PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: FALLBACK_PRINT_MESSAGE.to_string(),
    }
}

pub fn export_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
) -> Result<PdfExportResult, String> {
    let embedded_dotx = od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(Path::new)
        .filter(|p| p.is_file())
        .and_then(|p| crate::od_format::load_od_template_dotx(p).ok().flatten())
        .filter(|bytes| {
            crate::template_pkg::read_dotx_entry_from_bytes(bytes)
                .map(|e| e.id == style.id)
                .unwrap_or(false)
        });
    export_pdf_with_shell(
        doc,
        style,
        output_path,
        workspace_root,
        html_content,
        od_path,
        embedded_dotx.as_deref(),
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn export_pdf_with_shell(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
    native_dotx: Option<&[u8]>,
    heading_numbering_mode: Option<&str>,
) -> Result<PdfExportResult, String> {
    let abs_pdf = match to_abs_no_verbatim(&output_path) {
        Ok(p) => p,
        Err(_) => return Ok(fallback_print_result()),
    };

    let od_assets = load_optional_od_assets(od_path.as_deref())?;
    let native_shell = native_dotx.map(|b| (b, heading_numbering_mode));

    if let Some(res) = run_pdf_engines_in_order(|engine| match engine {
        PdfEngineKind::WordCom => try_word_com_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            od_assets.as_ref(),
            native_shell,
        ),
        PdfEngineKind::LibreOffice => try_libreoffice_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            od_assets.as_ref(),
            native_shell,
        ),
        PdfEngineKind::HeadlessBrowser => try_headless_browser_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            html_content.as_deref(),
            od_assets.as_ref(),
        ),
    }) {
        return Ok(res);
    }

    Ok(fallback_print_result())
}
