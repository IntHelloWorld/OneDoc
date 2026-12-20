use super::{DetectedRenderEngine, RenderEngineKind, RenderEnginesStatus};
use crate::common::crypto::sha256_hex;
use crate::common::fs_io::strip_verbatim_prefix;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DocxHostPreference {
    Word,
    Wps,
    LibreOffice,
    Other,
    Unset,
}

#[derive(Debug, Clone)]
pub(super) struct EngineProbeInputs {
    pub(super) docx_progid: Option<String>,
    pub(super) word_installed: bool,
    pub(super) word_version: Option<String>,
    pub(super) wps_installed: bool,
    pub(super) wps_version: Option<String>,
    pub(super) libreoffice_path: Option<PathBuf>,
    pub(super) libreoffice_version: Option<String>,
}

pub(super) fn resolve_effective_docx_progid(
    user_choice_latest: Option<&str>,
    user_choice: Option<&str>,
    hkcr_default: Option<&str>,
) -> Option<String> {
    [user_choice_latest, user_choice, hkcr_default]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub(super) fn classify_docx_progid(progid: Option<&str>) -> DocxHostPreference {
    let Some(raw) = progid.map(str::trim).filter(|s| !s.is_empty()) else {
        return DocxHostPreference::Unset;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("word.document")
        || lower.starts_with("word.application")
        || lower.contains("winword.exe")
    {
        DocxHostPreference::Word
    } else if lower.starts_with("wps.docx")
        || lower.starts_with("wps.document")
        || lower.starts_with("kwps.")
        || lower.starts_with("kingsoft.wps")
        || lower.contains("wps.exe")
    {
        DocxHostPreference::Wps
    } else if lower.starts_with("libreoffice.")
        || lower.starts_with("soffice.")
        || lower.contains("soffice.exe")
        || lower.contains("swriter.exe")
    {
        DocxHostPreference::LibreOffice
    } else {
        DocxHostPreference::Other
    }
}

pub(super) fn build_detected_engines_list(inputs: &EngineProbeInputs) -> Vec<DetectedRenderEngine> {
    let pref = classify_docx_progid(inputs.docx_progid.as_deref());
    let mut engines = Vec::new();

    let word_entry = inputs.word_installed.then(|| DetectedRenderEngine {
        kind: RenderEngineKind::Word,
        display_name: RenderEngineKind::Word.display_name().to_string(),
        version: inputs.word_version.clone(),
        is_truth_grade: true,
        is_default_docx_host: pref == DocxHostPreference::Word,
    });

    let wps_entry = inputs.wps_installed.then(|| DetectedRenderEngine {
        kind: RenderEngineKind::Wps,
        display_name: RenderEngineKind::Wps.display_name().to_string(),
        version: inputs.wps_version.clone(),
        is_truth_grade: true,
        is_default_docx_host: pref == DocxHostPreference::Wps,
    });

    let lo_entry = inputs
        .libreoffice_path
        .is_some()
        .then(|| DetectedRenderEngine {
            kind: RenderEngineKind::LibreOffice,
            display_name: RenderEngineKind::LibreOffice.display_name().to_string(),
            version: inputs.libreoffice_version.clone(),
            is_truth_grade: false,
            is_default_docx_host: pref == DocxHostPreference::LibreOffice,
        });

    match pref {
        DocxHostPreference::Wps => {
            if let Some(wps) = wps_entry {
                engines.push(wps);
            }
            if let Some(word) = word_entry {
                engines.push(word);
            }
            if let Some(lo) = lo_entry {
                engines.push(lo);
            }
        }
        DocxHostPreference::LibreOffice => {
            if let Some(lo) = lo_entry {
                engines.push(lo);
            }
            if let Some(word) = word_entry {
                engines.push(word);
            }
            if let Some(wps) = wps_entry {
                engines.push(wps);
            }
        }
        DocxHostPreference::Word | DocxHostPreference::Other | DocxHostPreference::Unset => {
            if let Some(word) = word_entry {
                engines.push(word);
            }
            if let Some(wps) = wps_entry {
                engines.push(wps);
            }
            if let Some(lo) = lo_entry {
                engines.push(lo);
            }
        }
    }

    engines
}

pub(super) fn build_engines_status(
    engines: Vec<DetectedRenderEngine>,
    circuit_broken: bool,
    circuit_reason: Option<String>,
) -> RenderEnginesStatus {
    let active_engine = if circuit_broken {
        None
    } else {
        engines.first().cloned()
    };
    let truth_preview_supported = !circuit_broken && engines.iter().any(|e| e.is_truth_grade);
    let available = active_engine.is_some();

    let fallback_hint = if circuit_broken {
        circuit_reason.clone().or_else(|| {
            Some(
                "真值预览渲染连续失败已熔断，建议在 Word/WPS 中打开一次文档或切换近似预览"
                    .to_string(),
            )
        })
    } else if !available {
        Some("未检测到 Microsoft Word、WPS Office 或 LibreOffice，已使用近似预览".to_string())
    } else if !truth_preview_supported {
        Some("未检测到 Word 或 WPS，当前仅可用 LibreOffice 备选渲染".to_string())
    } else {
        None
    };

    RenderEnginesStatus {
        available,
        active_engine,
        engines,
        truth_preview_supported,
        circuit_broken,
        circuit_reason,
        fallback_hint,
    }
}

#[cfg(target_os = "windows")]
fn read_hkcu_string_value(subkey: &str, value_name: &str) -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(subkey).ok()?;
    let val: String = key.get_value(value_name).ok()?;
    let trimmed = val.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[cfg(target_os = "windows")]
fn read_default_docx_progid() -> Option<String> {
    let latest = read_hkcu_string_value(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.docx\UserChoiceLatest\ProgId",
        "ProgId",
    );
    let user_choice = read_hkcu_string_value(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.docx\UserChoice",
        "ProgId",
    );
    let hkcr = read_hkcr_default_value(".docx");
    resolve_effective_docx_progid(latest.as_deref(), user_choice.as_deref(), hkcr.as_deref())
}

#[cfg(target_os = "windows")]
fn read_hkcr_default_value(subkey: &str) -> Option<String> {
    use winreg::enums::HKEY_CLASSES_ROOT;
    use winreg::RegKey;

    let key = RegKey::predef(HKEY_CLASSES_ROOT).open_subkey(subkey).ok()?;
    let val: String = key.get_value("").ok()?;
    let trimmed = val.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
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
fn read_word_version_signature() -> Option<String> {
    if let Some(cur_ver) = read_hkcr_default_value(r"Word.Application\CurVer") {
        let ver = cur_ver
            .rsplit('.')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(cur_ver.as_str());
        return Some(ver.to_string());
    }
    read_app_path_meta_version("winword.exe")
}

#[cfg(target_os = "windows")]
fn read_wps_version_signature() -> Option<String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        if let Ok(key) = RegKey::predef(root).open_subkey(r"Software\Kingsoft\Office\6.0\Common") {
            if let Ok(ver) = key.get_value::<String, _>("ProductVersion") {
                let trimmed = ver.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    if let Some(cur_ver) = read_hkcr_default_value(r"KWps.Application\CurVer") {
        return Some(cur_ver);
    }
    read_app_path_meta_version("wps.exe")
}

pub(super) fn extract_exe_path_from_command_line(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end_quote) = rest.find('"') {
            let inner = rest[..end_quote].trim();
            return (!inner.is_empty()).then(|| PathBuf::from(inner));
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(rel_idx) = lower[search_from..].find(".exe") {
        let exe_end = search_from + rel_idx + 4;
        let next_byte = trimmed.as_bytes().get(exe_end).copied();
        if next_byte.is_none() || next_byte.is_some_and(|b| b.is_ascii_whitespace()) {
            let candidate = trimmed[..exe_end].trim();
            if !candidate.is_empty() {
                return Some(PathBuf::from(candidate));
            }
        }
        search_from = exe_end;
    }
    let first_tok = trimmed.split_whitespace().next()?;
    (!first_tok.is_empty()).then(|| PathBuf::from(first_tok))
}

#[cfg(target_os = "windows")]
fn read_app_path_exe(exe_name: &str) -> Option<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let subkey = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}");
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        if let Ok(key) = RegKey::predef(root).open_subkey(&subkey) {
            if let Ok(raw) = key.get_value::<String, _>("") {
                let p = PathBuf::from(raw.trim().trim_matches('"').trim());
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn read_shell_open_exe(prog_id: &str) -> Option<PathBuf> {
    for sub in [r"shell\Open\command", r"shell\open\command"] {
        if let Some(raw_cmd) = read_hkcr_default_value(&format!(r"{prog_id}\{sub}")) {
            if let Some(p) = extract_exe_path_from_command_line(&raw_cmd).filter(|p| p.is_file()) {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn read_com_local_server_exe(prog_id: &str) -> Option<PathBuf> {
    let clsid = read_hkcr_default_value(&format!(r"{prog_id}\CLSID"))?;
    let raw_cmd = read_hkcr_default_value(&format!(r"CLSID\{clsid}\LocalServer32"))?;
    extract_exe_path_from_command_line(&raw_cmd).filter(|p| p.is_file())
}

pub fn resolve_engine_executable(engine: RenderEngineKind) -> Option<PathBuf> {
    match engine {
        RenderEngineKind::LibreOffice => find_libreoffice_binary(),
        RenderEngineKind::Word => {
            #[cfg(target_os = "windows")]
            {
                read_app_path_exe("winword.exe")
                    .or_else(|| read_shell_open_exe("Word.Document.12"))
                    .or_else(|| read_com_local_server_exe("Word.Application"))
            }
            #[cfg(target_os = "macos")]
            {
                let p = PathBuf::from("/Applications/Microsoft Word.app");
                p.exists().then_some(p)
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                None
            }
        }
        RenderEngineKind::Wps => {
            #[cfg(target_os = "windows")]
            {
                read_app_path_exe("wps.exe")
                    .or_else(|| read_shell_open_exe("WPS.Docx.6"))
                    .or_else(|| read_com_local_server_exe("KWps.Application"))
            }
            #[cfg(target_os = "macos")]
            {
                let p = PathBuf::from("/Applications/wpsoffice.app");
                p.exists().then_some(p)
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                find_in_path(&["wps"])
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn read_app_path_meta_version(exe_name: &str) -> Option<String> {
    use std::time::UNIX_EPOCH;

    let p = read_app_path_exe(exe_name)?;
    let meta = std::fs::metadata(&p).ok()?;
    let secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(format!("bin-{}-{secs}", meta.len()))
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

pub(super) fn find_libreoffice_binary() -> Option<PathBuf> {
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

pub(super) fn libreoffice_profile_dir() -> PathBuf {
    std::env::temp_dir().join("onedoc_lo_profile")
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

fn probe_libreoffice_meta(path: &Path) -> Option<String> {
    use std::time::UNIX_EPOCH;
    let meta = std::fs::metadata(path).ok()?;
    let secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(format!("lo-{}-{secs}", meta.len()))
}

pub(super) fn probe_live_inputs() -> EngineProbeInputs {
    let libreoffice_path = find_libreoffice_binary();
    let libreoffice_version = libreoffice_path.as_deref().and_then(probe_libreoffice_meta);

    #[cfg(target_os = "windows")]
    {
        EngineProbeInputs {
            docx_progid: read_default_docx_progid(),
            word_installed: has_hkcr_subkey("Word.Application"),
            word_version: read_word_version_signature(),
            wps_installed: has_hkcr_subkey("KWps.Application"),
            wps_version: read_wps_version_signature(),
            libreoffice_path,
            libreoffice_version,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        EngineProbeInputs {
            docx_progid: None,
            word_installed: false,
            word_version: None,
            wps_installed: false,
            wps_version: None,
            libreoffice_path,
            libreoffice_version,
        }
    }
}

pub(super) fn probe_live_engines() -> Vec<DetectedRenderEngine> {
    build_detected_engines_list(&probe_live_inputs())
}

static FONT_FINGERPRINT: OnceLock<String> = OnceLock::new();

pub(super) fn system_font_fingerprint() -> &'static str {
    FONT_FINGERPRINT.get_or_init(compute_system_font_fingerprint)
}

fn collect_dir_font_names(dir: &Path, items: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_file() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            items.push(format!("{name}:{size}"));
        }
    }
}

pub(super) fn compute_system_font_fingerprint() -> String {
    let mut entries: Vec<String> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;

        for (tag, root) in [("hklm", HKEY_LOCAL_MACHINE), ("hkcu", HKEY_CURRENT_USER)] {
            if let Ok(key) = RegKey::predef(root)
                .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")
            {
                for (name, val) in key.enum_values().flatten() {
                    entries.push(format!("{tag}:{name}={val:?}"));
                }
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            collect_dir_font_names(
                &PathBuf::from(local).join(r"Microsoft\Windows\Fonts"),
                &mut entries,
            );
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        for dir in [
            "/Library/Fonts",
            "/System/Library/Fonts",
            "/usr/share/fonts",
            "/usr/local/share/fonts",
        ] {
            collect_dir_font_names(Path::new(dir), &mut entries);
        }
    }

    entries.sort();
    entries.dedup();
    let joined = entries.join("\n");
    sha256_hex(joined.as_bytes())[..24].to_string()
}
