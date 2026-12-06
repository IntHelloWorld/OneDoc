use super::html_renderer::render_document_html_with_assets;
use super::process_utils::{
    compile_temp_docx, ensure_parent_dir, is_nonempty_file, run_command_with_timeout,
};
#[cfg(target_os = "windows")]
use super::word_com::read_windows_app_path_exe;
use super::PdfExportResult;
use crate::common::fs_io::{hidden_command, strip_verbatim_prefix};
use crate::models::{DocDocument, StyleProfile};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

const LIBREOFFICE_TIMEOUT: Duration = Duration::from_secs(45);
const HEADLESS_BROWSER_TIMEOUT: Duration = Duration::from_secs(30);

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

pub(super) fn try_libreoffice_pdf(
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

pub(super) fn try_headless_browser_pdf(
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
