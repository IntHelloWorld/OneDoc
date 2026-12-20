#[cfg(target_os = "windows")]
use super::process_utils::{
    compile_temp_docx, ensure_parent_dir, is_nonempty_file, wait_child_with_timeout,
    ChildWaitOutcome, PROCESS_POLL_INTERVAL,
};
use super::PdfExportResult;
#[cfg(target_os = "windows")]
use crate::common::fs_io::hidden_program;
use crate::models::{DocDocument, StyleProfile};
use std::collections::{HashMap, HashSet};
#[cfg(target_os = "windows")]
use std::fs;
#[cfg(target_os = "windows")]
use std::path::Path;
#[cfg(any(target_os = "windows", test))]
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::process::Stdio;
#[cfg(target_os = "windows")]
use std::time::Duration;
#[cfg(target_os = "windows")]
use uuid::Uuid;

#[cfg(target_os = "windows")]
const WORD_COM_TIMEOUT: Duration = Duration::from_secs(30);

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
pub(super) fn read_windows_app_path_exe(exe_name: &str) -> Option<PathBuf> {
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
  $noSave = 0 # wdDoNotSaveChanges
  try {
    if ($null -ne $doc) {
      $doc.Close([ref]$noSave)
    }
  } finally {
    try {
      if ($ownsWord -and ($null -ne $word)) {
        if ($word.UserControl -or $word.Visible -or $word.Documents.Count -ne 0 -or
            $word.ProtectedViewWindows.Count -ne 0) {
          throw "Refusing to quit Word while it is in use."
        }
        $word.Quit([ref]$noSave)
      }
    } finally {
      if ($null -ne $doc) {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc)
      }
      if ($null -ne $word) {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($word)
      }
    }
  }
}
"#;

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

#[cfg(target_os = "windows")]
pub(super) fn try_word_com_pdf(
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
pub(super) fn try_word_com_pdf(
    _doc: &DocDocument,
    _style: &StyleProfile,
    _abs_pdf_path: &Path,
    _workspace_root: Option<&str>,
    _od_assets: Option<&HashMap<String, Vec<u8>>>,
    _native_shell: Option<(&[u8], Option<&str>)>,
) -> Option<PdfExportResult> {
    None
}
