//! Files owned by this application. All paths are derived by the native
//! caller from the app data directory and validated storage identifiers.
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, ErrorKind, Read};
use std::path::Path;

#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

fn plain(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return false;
    }
    !metadata.file_type().is_symlink()
}

fn check_path(path: &Path, expected: fn(&Metadata) -> bool, allow_missing: bool) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if plain(&meta) && expected(&meta) => Ok(()),
        Ok(_) => Err(io::Error::new(
            ErrorKind::InvalidData,
            "拒绝使用链接、重解析点或类型不符的路径。",
        )),
        Err(e) if allow_missing && e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Hold the directory open until the operation ends. On Windows, omitting
/// FILE_SHARE_DELETE prevents a directory rename during a checked write.
pub fn directory(path: &Path) -> Result<File, String> {
    check_path(path, Metadata::is_dir, true).map_err(|e| format!("无法检查存储目录（{e}）"))?;
    fs::create_dir_all(path).map_err(|e| format!("无法创建目录 {}（{e}）", path.display()))?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    options
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    let file = options
        .open(path)
        .map_err(|e| format!("无法打开目录 {}（{e}）", path.display()))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("无法检查目录（{e}）"))?;
    if !plain(&metadata) || !metadata.is_dir() {
        return Err("存储目录已变化，请重试。".into());
    }
    Ok(file)
}

fn regular(path: &Path, lock: bool) -> io::Result<File> {
    check_path(path, Metadata::is_file, lock)?;
    let mut options = OpenOptions::new();
    options.read(true).write(lock).create(lock).truncate(false);
    #[cfg(windows)]
    options
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(if lock {
            FILE_SHARE_READ | FILE_SHARE_WRITE
        } else {
            FILE_SHARE_READ | FILE_SHARE_DELETE
        });
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !plain(&metadata) || !metadata.is_file() {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "文件类型已变化，请重试。",
        ));
    }
    Ok(file)
}

/// Hold the returned handle throughout name checks, revision checks and
/// publication. The OS releases the cross-process lock even on a crash.
pub fn writer(directory: &Path) -> Result<File, String> {
    let lock = regular(&directory.join(".write.lock"), true)
        .map_err(|e| format!("无法打开写入锁（{e}）"))?;
    lock.try_lock()
        .map_err(|e| format!("无法独占本地文档库，请稍后重试（{e}）"))?;
    Ok(lock)
}

pub fn read(path: &Path, max_bytes: u64) -> io::Result<Vec<u8>> {
    let file = regular(path, false)?;
    let mut bytes = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "本地文件超过大小限制。",
        ));
    }
    Ok(bytes)
}

pub fn revision(bytes: &[u8]) -> String {
    let mut id = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(id, "{byte:02x}").unwrap();
    }
    id
}
