use super::html_renderer::render_document_html_with_assets;
use super::PdfExportResult;
#[cfg(target_os = "windows")]
use crate::common::fs_io::hidden_program;
use crate::common::fs_io::{hidden_command, to_abs_no_verbatim};
use crate::docx_compiler::compile_docx_to_file_with_assets;
use crate::models::{DocDocument, StyleProfile};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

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

    if cfg!(target_os = "windows") {
        if let Some(p) = find_in_path(&["msedge.exe", "msedge"]) {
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
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        ));
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        ));
    } else if cfg!(target_os = "macos") {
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
    } else {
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
) -> Option<PdfExportResult> {
    let soffice = find_libreoffice()?;
    let tmp_dir = std::env::temp_dir().join(format!("onedoc_lo_{}", Uuid::new_v4()));
    let profile_dir = tmp_dir.join("profile");
    if fs::create_dir_all(&profile_dir).is_err() {
        return None;
    }

    let tmp_docx = tmp_dir.join("export_source.docx");
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if compile_docx_to_file_with_assets(
        doc,
        style,
        &tmp_docx.to_string_lossy(),
        base_dir,
        od_assets,
    )
    .is_err()
    {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

    let profile_url = format!(
        "file:///{}",
        profile_dir
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    );
    let user_inst = format!("-env:UserInstallation={profile_url}");

    let status = hidden_command(&soffice)
        .args([
            "--headless",
            "--norestore",
            "--nofirststartwizard",
            &user_inst,
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(&tmp_dir)
        .arg(&tmp_docx)
        .status();

    let generated = tmp_dir.join("export_source.pdf");
    let ok = status.map(|s| s.success()).unwrap_or(false)
        && generated.is_file()
        && fs::metadata(&generated)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    if ok {
        if let Some(parent) = abs_pdf_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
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
) -> Option<PdfExportResult> {
    // Fast check if Word COM ProgID is registered before spawning PowerShell
    let has_word = hidden_program("reg")
        .args(["query", r"HKCR\Word.Application"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !has_word {
        return None;
    }

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_word_pdf_{}", Uuid::new_v4()));
    if fs::create_dir_all(&tmp_dir).is_err() {
        return None;
    }
    let tmp_docx = tmp_dir.join("source.docx");
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if compile_docx_to_file_with_assets(
        doc,
        style,
        &tmp_docx.to_string_lossy(),
        base_dir,
        od_assets,
    )
    .is_err()
    {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }
    if let Some(parent) = abs_pdf_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let ps_script = r#"
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($env:ONEDOC_DOCX, $false, $true)
  $doc.ExportAsFixedFormat($env:ONEDOC_PDF, 17)
} finally {
  if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
  if ($word -ne $null) { try { $word.Quit($false) } catch {} }
}
"#;

    let status = hidden_program("powershell")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-Command",
            ps_script,
        ])
        .env("ONEDOC_DOCX", &tmp_docx)
        .env("ONEDOC_PDF", abs_pdf_path)
        .status();

    let ok = status.map(|s| s.success()).unwrap_or(false)
        && abs_pdf_path.is_file()
        && fs::metadata(abs_pdf_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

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

    if let Some(parent) = abs_pdf_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let print_arg = format!("--print-to-pdf={}", abs_pdf_path.to_string_lossy());
    let data_dir_arg = format!("--user-data-dir={}", user_data_dir.to_string_lossy());
    let html_url = format!(
        "file:///{}",
        tmp_html
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    );

    let status = hidden_command(&browser_path)
        .args([
            "--headless",
            "--disable-gpu",
            "--no-pdf-header-footer",
            &print_arg,
            &data_dir_arg,
            &html_url,
        ])
        .status();

    let ok = status.map(|s| s.success()).unwrap_or(false)
        && abs_pdf_path.is_file()
        && fs::metadata(abs_pdf_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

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

pub fn export_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
) -> Result<PdfExportResult, String> {
    let abs_pdf = match to_abs_no_verbatim(&output_path) {
        Ok(p) => p,
        Err(_) => {
            return Ok(PdfExportResult {
                ok: false,
                output_path: None,
                engine: None,
                fallback_print: Some(true),
                message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
            });
        }
    };

    let od_assets = load_optional_od_assets(od_path.as_deref())?;

    if let Some(res) = try_libreoffice_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    if let Some(res) = try_word_com_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    if let Some(res) = try_headless_browser_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        html_content.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    Ok(PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    })
}
