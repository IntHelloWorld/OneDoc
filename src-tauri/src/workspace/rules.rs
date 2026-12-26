use crate::common::fs_io::strip_verbatim_prefix;
use notify::event::ModifyKind;
use notify::{Event, EventKind};
use std::path::{Component, Path, PathBuf};

pub(super) const MAX_TREE_DEPTH: usize = 6;
pub(super) const MAX_TREE_COMPONENTS: usize = 7;

pub(super) fn detect_kind(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("od") => Some("od"),
        Some("docx") | Some("doc") => Some("docx"),
        Some("pdf") => Some("pdf"),
        Some("md") | Some("markdown") => Some("md"),
        Some("txt") | Some("json") => Some("txt"),
        _ => None,
    }
}

// Keep the reserved Studio and worker paths out of reference files even
// when the workspace is the application data or temporary directory.
fn private_component(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(lower.as_str(), "com.onedoc.desktop" | "onedoc_render_cache")
        || [
            "onedoc_rs_in_",
            "onedoc_rs_out_",
            "onedoc_rw_doc_",
            "onedoc_rw_lo_",
            "onedoc_rw_conv_",
            "onedoc_word_pdf_",
            "onedoc_browser_pdf_",
            "onedoc_lo_",
        ]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

// The desktop identifier can be overridden for an isolated installation.
// Recognize generated artifacts independently of that identifier without
// reserving ordinary project folders called "render-cache" or "studio-sessions".
pub(super) fn private_artifact(path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    let (Some(name), Some(dir)) = (path.file_name(), parent.file_name()) else {
        return false;
    };
    let name = name.to_string_lossy().to_ascii_lowercase();
    let dir = dir.to_string_lossy();
    if dir.eq_ignore_ascii_case("render-cache") {
        return matches!(name.as_str(), "tmp" | "legacy-docx")
            || name
                .strip_suffix(".pdf")
                .or_else(|| name.strip_suffix(".meta.json"))
                .is_some_and(|key| key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    if dir.eq_ignore_ascii_case("template-edits") {
        return name.contains("-edit-") && name.ends_with(".docx");
    }
    name == "normalized-source.docx"
        && parent
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|root| root.eq_ignore_ascii_case("studio-sessions"))
}

pub(super) fn private_path(path: &Path) -> bool {
    path.ancestors().any(|part| {
        private_artifact(part)
            || part
                .file_name()
                .is_some_and(|name| private_component(&name.to_string_lossy()))
    })
}

// A known absolute path or a link through an ordinary-looking tree entry
// must not bypass scan exclusions. Always read the checked destination.
pub(super) fn public_path(path: &Path) -> Result<PathBuf, String> {
    let resolved = path.canonicalize().map_err(|_| "无法访问参考文件")?;
    if private_path(path) || private_path(&resolved) {
        return Err("制模会话和渲染缓存不能用作写作参考资料".into());
    }
    Ok(resolved)
}

pub(crate) fn reference_path(path: &str) -> Result<String, String> {
    let path = Path::new(path);
    let resolved = public_path(path)?;
    if detect_kind(path).is_none() || detect_kind(path) != detect_kind(&resolved) {
        return Err("不支持此参考文件类型".into());
    }
    resolved
        .into_os_string()
        .into_string()
        .map_err(|_| "参考文件路径无效".into())
}

pub(super) fn should_ignore(name: &str) -> bool {
    name.starts_with('.')
        || private_component(name)
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "__pycache__"
                | "package-lock.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
        )
}

#[cfg(target_os = "windows")]
fn strip_prefix_case_insensitive(path: &Path, root: &Path) -> Option<PathBuf> {
    let path_comps: Vec<Component<'_>> = path
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let root_comps: Vec<Component<'_>> = root
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    if path_comps.len() < root_comps.len() {
        return None;
    }
    for (pc, rc) in path_comps.iter().zip(root_comps.iter()) {
        let p_str = pc.as_os_str().to_string_lossy().to_lowercase();
        let r_str = rc.as_os_str().to_string_lossy().to_lowercase();
        if p_str != r_str {
            return None;
        }
    }
    let mut rel = PathBuf::new();
    for pc in &path_comps[root_comps.len()..] {
        rel.push(pc.as_os_str());
    }
    Some(rel)
}

fn relative_to_root(raw_root: &Path, canonical_root: &Path, path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(canonical_root) {
        return Some(rel.to_path_buf());
    }
    if let Ok(rel) = path.strip_prefix(raw_root) {
        return Some(rel.to_path_buf());
    }

    let clean_path = strip_verbatim_prefix(path);
    let clean_canon = strip_verbatim_prefix(canonical_root);
    let clean_raw = strip_verbatim_prefix(raw_root);

    if let Ok(rel) = clean_path.strip_prefix(&clean_canon) {
        return Some(rel.to_path_buf());
    }
    if let Ok(rel) = clean_path.strip_prefix(&clean_raw) {
        return Some(rel.to_path_buf());
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(rel) = strip_prefix_case_insensitive(&clean_path, &clean_canon) {
            return Some(rel);
        }
        if let Some(rel) = strip_prefix_case_insensitive(&clean_path, &clean_raw) {
            return Some(rel);
        }
    }

    None
}

pub(super) fn should_trigger_refresh(
    raw_root: &Path,
    canonical_root: &Path,
    event: &Event,
) -> bool {
    if event.need_rescan() {
        return true;
    }

    match event.kind {
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)) | EventKind::Other => {
            return false
        }
        _ => {}
    }

    let is_structural = matches!(
        event.kind,
        EventKind::Create(_)
            | EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Name(_))
            | EventKind::Any
    );

    if event.paths.is_empty() {
        return is_structural;
    }

    for p in &event.paths {
        let Some(rel) = relative_to_root(raw_root, canonical_root, p) else {
            continue;
        };

        if rel.as_os_str().is_empty() {
            if is_structural {
                return true;
            }
            continue;
        }

        let mut comp_count = 0usize;
        let mut ignored = false;
        for comp in rel.components() {
            if let Component::Normal(os) = comp {
                comp_count += 1;
                if comp_count > MAX_TREE_COMPONENTS {
                    ignored = true;
                    break;
                }
                let name = os.to_string_lossy();
                if should_ignore(&name) {
                    ignored = true;
                    break;
                }
            }
        }
        if ignored {
            continue;
        }

        if private_artifact(p) || (p.is_file() && detect_kind(p).is_none()) {
            continue;
        }

        return true;
    }

    false
}
