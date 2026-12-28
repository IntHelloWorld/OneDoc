//! Files owned by this application. All paths are derived by the native
//! caller from the app data directory and validated storage identifiers.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;
use tempfile::NamedTempFile;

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
    let size = file.metadata()?.len();
    if size > max_bytes {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "本地文件超过大小限制。",
        ));
    }
    let mut bytes = Vec::with_capacity(size as usize);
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

pub fn generated_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|suffix| {
        suffix.len() == 32
            && suffix
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    })
}

#[derive(Serialize)]
pub struct Library<E> {
    pub entries: Vec<E>,
    pub issues: Vec<String>,
}

/// A library indexes validated v1 snapshots. Templates retain their complete
/// settings in the index. A document contributes only its name, ID and digest.
pub trait Item: Sized {
    const DIRECTORY: &'static str;
    const EXTENSION: &'static str;
    const KIND: &'static str;
    const MAX_BYTES: u64;
    type Snapshot: Serialize;

    fn decode(bytes: &[u8]) -> Result<Self::Snapshot, String>;
    fn entry(snapshot: Self::Snapshot, revision: String) -> Self;
    fn id(&self) -> &str;
    fn name(&self) -> &str;
    fn revision(&self) -> &str;

    fn filename(&self) -> String {
        format!("{}.{}", self.id(), Self::EXTENSION)
    }
}

fn read_entry<E: Item>(path: &Path) -> io::Result<E> {
    let bytes = read(path, E::MAX_BYTES)?;
    let snapshot = E::decode(&bytes).map_err(|e| io::Error::new(ErrorKind::InvalidData, e))?;
    let entry = E::entry(snapshot, revision(&bytes));
    if path.file_name() != Some(entry.filename().as_ref()) {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            format!("{}标识与文件名不一致。", E::KIND),
        ));
    }
    Ok(entry)
}

fn scan<E: Item>(directory: &Path, check_names: bool) -> Result<Library<E>, String> {
    let kind = E::KIND;
    let mut entries = Vec::new();
    let mut issues = Vec::new();
    for item in fs::read_dir(directory).map_err(|e| format!("无法打开{kind}库（{e}）"))? {
        let file = item.map_err(|e| format!("无法扫描{kind}库（{e}）"))?;
        let path = file.path();
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(E::EXTENSION))
        {
            continue;
        }
        match read_entry::<E>(&path) {
            Ok(entry) => entries.push(entry),
            // A damaged file has no usable name. A temporarily locked valid
            // file might, so require a complete name check before saving.
            Err(reason) if check_names && reason.kind() != ErrorKind::InvalidData => {
                return Err(format!("无法核对{kind}名称，请稍后重试（{reason}）"));
            }
            Err(reason) => {
                // A parser may quote an arbitrarily long malformed field in a
                // diagnostic. Keep document contents out of the library index.
                let detail = reason.to_string();
                let message = if detail.len() > 512 {
                    "文件内容无效，请检查文件格式。"
                } else {
                    &detail
                };
                issues.push(format!("{}：{message}", file.file_name().to_string_lossy()));
            }
        }
    }
    entries.sort_by_cached_key(|entry| (entry.name().to_lowercase(), entry.id().to_owned()));
    for pair in entries.windows(2) {
        if pair[0].name().to_lowercase() == pair[1].name().to_lowercase() {
            issues.push(format!(
                "存在同名{kind}「{}」，请重新命名。",
                pair[1].name()
            ));
        }
    }
    issues.sort();
    Ok(Library { entries, issues })
}

pub fn list<E: Item>(root: &Path) -> Result<Library<E>, String> {
    let _app = directory(root)?;
    let dir = root.join(E::DIRECTORY);
    let _library = directory(&dir)?;
    scan(&dir, false)
}

// A short-lived Windows reader with no FILE_SHARE_DELETE can reject an
// otherwise valid rename. Retain the original stage and the library lock.
// Each attempt is independently conditional on the same destination bytes.
fn replace(
    mut stage: NamedTempFile,
    path: &Path,
    expected: &str,
    max_bytes: u64,
    kind: &str,
    mut pause: impl FnMut(std::time::Duration),
) -> Result<(), String> {
    let mut backoff = [15, 35, 90].into_iter();
    loop {
        let original = read(path, max_bytes).map_err(|e| format!("无法复核原{kind}（{e}）"))?;
        if revision(&original) != expected {
            return Err(format!("{kind}已被修改，请重新打开或另存一份。"));
        }
        match stage.persist(path) {
            Ok(_) => return Ok(()),
            Err(error) => {
                if cfg!(windows) && matches!(error.error.raw_os_error(), Some(5 | 32 | 33)) {
                    if let Some(delay) = backoff.next() {
                        stage = error.file;
                        pause(std::time::Duration::from_millis(delay));
                        continue;
                    }
                }
                return Err(format!("无法更新{kind}（{error}）"));
            }
        }
    }
}

pub fn save<E: Item>(root: &Path, json: &str, expected: Option<&str>) -> Result<E, String> {
    let kind = E::KIND;
    let snapshot = E::decode(json.as_bytes())?;
    let bytes = serde_json::to_vec(&snapshot).map_err(|e| format!("无法编码{kind}（{e}）"))?;
    if bytes.len() as u64 > E::MAX_BYTES {
        return Err(format!("{kind}超过大小限制。"));
    }
    let entry = E::entry(snapshot, revision(&bytes));
    let _app = directory(root)?;
    let dir = root.join(E::DIRECTORY);
    let _library = directory(&dir)?;
    let _writer = writer(&dir)?;
    let library = scan::<E>(&dir, true)?;
    let key = entry.name().to_lowercase();
    if library
        .entries
        .iter()
        .any(|stored| stored.id() != entry.id() && stored.name().to_lowercase() == key)
    {
        return Err(format!("已有同名{kind}，请更换名称。"));
    }
    let path = dir.join(entry.filename());
    let mut stage =
        NamedTempFile::new_in(&dir).map_err(|e| format!("无法创建{kind}临时文件（{e}）"))?;
    stage
        .write_all(&bytes)
        .and_then(|()| stage.as_file().sync_all())
        .map_err(|e| format!("无法写入{kind}（{e}）"))?;
    if let Some(expected) = expected {
        // Match only a validated directory entry with this exact filename.
        if !library
            .entries
            .iter()
            .any(|stored| stored.id() == entry.id() && stored.revision() == expected)
        {
            return Err(format!(
                "{kind}已被修改、移除或无法识别，请重新打开或另存一份。"
            ));
        }
        replace(
            stage,
            &path,
            expected,
            E::MAX_BYTES,
            kind,
            std::thread::sleep,
        )?;
    } else {
        stage
            .persist_noclobber(&path)
            .map_err(|e| format!("无法创建{kind}，已有文件不会被替换（{e}）"))?;
    }
    Ok(entry)
}

#[cfg(all(test, windows))]
mod tests;
