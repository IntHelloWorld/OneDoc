use super::rules::{
    detect_kind, private_artifact, private_path, public_path, should_ignore, MAX_TREE_DEPTH,
};
use crate::common::fs_io::write_exclusive_new_file;
use crate::models::{FileTreeNode, WorkspaceFileContent};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::fs;
use std::path::Path;

fn format_scan_io_error(is_root: bool, prefix: &str, err: &std::io::Error) -> String {
    let code = match err.kind() {
        std::io::ErrorKind::NotFound => {
            if is_root {
                "WORKSPACE_NOT_FOUND"
            } else {
                "NOT_FOUND"
            }
        }
        std::io::ErrorKind::PermissionDenied => "PERMISSION_DENIED",
        _ => "IO_ERROR",
    };
    format!("[{code}] {prefix}: {err}")
}

fn build_tree(root: &Path, dir: &Path, depth: usize) -> Result<Vec<FileTreeNode>, String> {
    build_tree_with_metadata(root, dir, depth, &|p: &Path| fs::metadata(p))
}

pub(super) fn build_tree_with_metadata<F>(
    root: &Path,
    dir: &Path,
    depth: usize,
    read_meta: &F,
) -> Result<Vec<FileTreeNode>, String>
where
    F: Fn(&Path) -> std::io::Result<fs::Metadata>,
{
    if depth > MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }
    let is_root = dir == root;
    // Classify children of directory aliases by their actual parent, including
    // Windows junctions that do not present as symbolic links.
    let real_dir = if is_root {
        public_path(dir)?
    } else {
        match dir.canonicalize() {
            Ok(target) if private_path(&target) => return Ok(Vec::new()),
            Ok(target) => target,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format_scan_io_error(false, "读取目录位置失败", &e)),
        }
    };
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if !is_root && e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Vec::new());
        }
        Err(e) => return Err(format_scan_io_error(is_root, "读取目录失败", &e)),
    };
    let mut dirs = Vec::new();
    let mut files = Vec::new();

    for entry_res in entries {
        let entry = match entry_res {
            Ok(entry) => entry,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format_scan_io_error(false, "遍历目录项失败", &e)),
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if should_ignore(&name)
            || private_artifact(&path)
            || private_artifact(&real_dir.join(&name))
        {
            continue;
        }
        let rel_raw = path.strip_prefix(root).unwrap_or(&path).to_string_lossy();
        #[cfg(target_os = "windows")]
        let rel = rel_raw.replace('\\', "/");
        #[cfg(not(target_os = "windows"))]
        let rel = rel_raw.into_owned();
        let full = path.to_string_lossy().to_string();

        let meta = match read_meta(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format_scan_io_error(false, "读取目录项元数据失败", &e)),
        };

        let link = match entry.file_type() {
            Ok(kind) => kind.is_symlink(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format_scan_io_error(false, "读取目录项类型失败", &e)),
        };
        if link && !meta.is_dir() {
            let target = match path.canonicalize() {
                Ok(target) => target,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(format_scan_io_error(false, "读取链接目标失败", &e)),
            };
            if private_path(&target) || detect_kind(&path) != detect_kind(&target) {
                continue;
            }
        }
        if meta.is_dir() {
            let children = build_tree_with_metadata(root, &path, depth + 1, read_meta)?;
            dirs.push(FileTreeNode {
                name,
                path: full,
                relative_path: rel,
                is_dir: true,
                kind: "dir".to_string(),
                size: None,
                children: Some(children),
            });
        } else if let Some(kind) = detect_kind(&path) {
            files.push(FileTreeNode {
                name,
                path: full,
                relative_path: rel,
                is_dir: false,
                kind: kind.to_string(),
                size: Some(meta.len()),
                children: None,
            });
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.extend(files);
    Ok(dirs)
}

pub fn scan_workspace(root_path: &str) -> Result<Vec<FileTreeNode>, String> {
    let root = Path::new(root_path);
    let meta =
        fs::metadata(root).map_err(|e| format_scan_io_error(true, "工作区目录不可访问", &e))?;
    if !meta.is_dir() {
        return Err("[NOT_A_DIRECTORY] 工作区路径不是有效目录".to_string());
    }
    build_tree(root, root, 0)
}

pub fn read_workspace_file(path: &str) -> Result<WorkspaceFileContent, String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err("文件不存在或已被移除".to_string());
    }
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名")
        .to_string();
    let kind = detect_kind(p).unwrap_or("txt").to_string();

    if kind == "docx" || kind == "od" {
        return Ok(WorkspaceFileContent {
            path: path.to_string(),
            name,
            kind,
            content: String::new(),
        });
    }

    if kind == "pdf" {
        let content = crate::pdf_reader::extract_pdf_text(path)?;
        return Ok(WorkspaceFileContent {
            path: path.to_string(),
            name,
            kind,
            content,
        });
    }

    let content = fs::read_to_string(p).map_err(|e| format!("读取文件失败: {e}"))?;

    Ok(WorkspaceFileContent {
        path: path.to_string(),
        name,
        kind,
        content,
    })
}

pub fn read_text_file(path: &str) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("读取文件失败: {e}"))
}

pub fn write_text_file(path: &str, content: &str) -> Result<(), String> {
    write_text_file_with_options(path, content, false)
}

pub fn write_text_file_with_options(
    path: &str,
    content: &str,
    create_new: bool,
) -> Result<(), String> {
    let p = Path::new(path);
    if create_new {
        return write_exclusive_new_file(p, content.as_bytes());
    }
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
    }
    fs::write(p, content).map_err(|e| format!("写入文件失败: {e}"))
}

pub fn read_file_base64(path: &str) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取二进制文件失败: {e}"))?;
    Ok(STANDARD.encode(bytes))
}
