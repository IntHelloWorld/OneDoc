//! Private authoring history is indexed by the full revision. Never publish
//! authoring bytes into either legacy writing snapshot cache.
use super::{compute_template_revision, open_master, OpenMaster, MAX_DOTX_ARCHIVE_BYTES};
use crate::common::fs_io::write_exclusive_new_file;
use crate::template_pkg::{validate_template_id, TEMPLATE_CAS_CONFLICT_MSG as CONFLICT};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

const INVALID: &str = "[OD_PROTECTED] 多正文模板或历史版本不可用，请重新导入原始模板";

fn check_directory(path: &Path, create: bool) -> Result<(), String> {
    if create {
        fs::create_dir_all(path).map_err(|e| format!("{INVALID}: {e}"))?;
    }
    let info = fs::symlink_metadata(path).map_err(|e| format!("{INVALID}: {e}"))?;
    if !info.is_dir() || info.is_symlink() {
        return Err(INVALID.into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

fn pin_path(dir: &Path, id: &str, revision: &str, create: bool) -> Result<PathBuf, String> {
    validate_template_id(id)?;
    if revision.len() != 64
        || !revision
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(CONFLICT.into());
    }
    let history = dir.join("_authoring");
    let versions = history.join(id);
    for path in [dir, &history, &versions] {
        check_directory(path, create)?;
    }
    Ok(versions.join(format!("{revision}.odtpl")))
}

fn read(path: &Path) -> Result<Option<(File, Vec<u8>)>, String> {
    match fs::symlink_metadata(path) {
        Ok(info) if !info.is_file() || info.len() > MAX_DOTX_ARCHIVE_BYTES => {
            return Err(INVALID.into())
        }
        Ok(_) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{INVALID}: {e}")),
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};
        options
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let file = options.open(path).map_err(|e| format!("{INVALID}: {e}"))?;
    let mut bytes = Vec::new();
    (&file)
        .take(MAX_DOTX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("{INVALID}: {e}"))?;
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err(INVALID.into());
    }
    Ok(Some((file, bytes)))
}

/// The caller validates the complete master and holds the per-template lock.
/// Pin before publishing. An interrupted import can leave only an unlisted,
/// immutable revision, reusable by an exact retry.
pub(crate) fn install(dir: &Path, id: &str, bytes: &[u8]) -> Result<(), String> {
    validate_template_id(id)?;
    check_directory(dir, true)?;
    let target = dir.join(format!("{id}.dotx"));
    let live = read(&target)?;
    if live.as_ref().is_some_and(|(_, previous)| previous != bytes) {
        return Err(CONFLICT.into());
    }
    let pin = pin_path(dir, id, &compute_template_revision(bytes), true)?;
    let (_history, pinned) = match read(&pin)? {
        Some(existing) => existing,
        None => {
            write_exclusive_new_file(&pin, bytes)?;
            read(&pin)?.ok_or(INVALID)?
        }
    };
    if pinned != bytes {
        return Err(CONFLICT.into());
    }
    if live.is_none() {
        write_exclusive_new_file(&target, bytes)?;
    }
    Ok(())
}

/// Under the template lock, check the exact current revision and its independent
/// immutable copy. Keep the two read handles alive for the whole operation.
pub(crate) fn open(dir: &Path, id: &str, revision: &str) -> Result<OpenMaster, String> {
    let pin = pin_path(dir, id, revision, false)?;
    let (live, bytes) = read(&dir.join(format!("{id}.dotx")))?.ok_or(CONFLICT)?;
    let (history, expected) = read(&pin)?.ok_or(INVALID)?;
    if bytes != expected {
        return Err(CONFLICT.into());
    }
    let mut master = open_master(&bytes, revision)?;
    if master.entry.id != id {
        return Err(CONFLICT.into());
    }
    master._library = Some([live, history]);
    Ok(master)
}
