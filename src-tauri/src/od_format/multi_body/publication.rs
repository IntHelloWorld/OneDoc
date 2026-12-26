//! Commit already checked bytes while the caller holds revision::WRITE_LOCK.
//! Source identity checks catch replacements even when the bytes are identical
//! during staging. The lock serializes OneDoc, not unrelated external writers.
use crate::od_format::revision::fingerprint;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

#[cfg(test)]
mod tests;

const CONFLICT: &str = "[OD_REVISION_CONFLICT] 文档或路径已变更，请重新打开";
const EXISTS: &str = "[ALREADY_EXISTS] 目标已存在，请选择新文件名";

fn checked_path(path: &Path) -> Result<PathBuf, String> {
    if path.file_name().is_none() || path.components().any(|c| c == Component::ParentDir) {
        return Err(CONFLICT.into());
    }
    #[cfg(windows)]
    for component in path.components() {
        if let Component::Normal(name) = component {
            let name = name.to_string_lossy();
            if name.contains(':') || name.ends_with(['.', ' ']) {
                return Err(CONFLICT.into());
            }
        }
    }
    let absolute = std::path::absolute(path).map_err(|e| format!("{CONFLICT}: {e}"))?;
    for parent in absolute.ancestors().skip(1) {
        let meta = fs::symlink_metadata(parent).map_err(|e| format!("{CONFLICT}: {e}"))?;
        if !meta.is_dir() || platform::is_link(&meta) {
            return Err(CONFLICT.into());
        }
    }
    Ok(absolute)
}

fn require_absent(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Err(EXISTS.into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("无法核对目标路径: {e}")),
    }
}

// Stored only with the native checked document. A revision alone cannot
// distinguish a copy, or a byte-identical replacement at the original path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    path: PathBuf,
    id: platform::FileId,
}

impl Binding {
    pub(super) fn capture(path: &Path, file: &File) -> Result<Self, String> {
        let path = checked_path(path)?;
        let id = platform::identity(file)?;
        if id != platform::identity(&open_source(&path, false)?)? {
            return Err(CONFLICT.into());
        }
        Ok(Self { path, id })
    }

    pub(super) fn identity(&self) -> Result<String, String> {
        let bytes = serde_json::to_vec(&self.id).map_err(|e| e.to_string())?;
        Ok(crate::common::crypto::sha256_hex(&bytes))
    }

    pub(super) fn pinned(&self, revision: &str, final_check: bool) -> Result<File, String> {
        let path = checked_path(&self.path)?;
        let mut file = open_source(&path, final_check)?;
        if self.id != platform::identity(&file)? || fingerprint(&mut file)? != revision {
            return Err(CONFLICT.into());
        }
        Ok(file)
    }
}

fn open_source(path: &Path, final_check: bool) -> Result<File, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| format!("{CONFLICT}: {e}"))?;
    if !metadata.is_file() || platform::is_link(&metadata) {
        return Err(CONFLICT.into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    platform::open_source(&mut options, final_check);
    #[cfg(unix)]
    let _ = final_check;
    let file = options.open(path).map_err(|e| format!("{CONFLICT}: {e}"))?;
    #[cfg(windows)]
    {
        let canonical = path
            .canonicalize()
            .map_err(|e| format!("{CONFLICT}: {e}"))?;
        let resolved = crate::common::fs_io::strip_verbatim_prefix(&canonical);
        let supplied = crate::common::fs_io::strip_verbatim_prefix(path);
        if !resolved
            .as_os_str()
            .eq_ignore_ascii_case(supplied.as_os_str())
        {
            return Err(CONFLICT.into());
        }
    }
    Ok(file)
}

fn check_stage(file: &mut File, bytes: &[u8]) -> io::Result<()> {
    file.sync_all()?;
    file.rewind()?;
    let mut buffer = [0; 32 * 1024];
    for chunk in bytes.chunks(buffer.len()) {
        file.read_exact(&mut buffer[..chunk.len()])?;
        if chunk != &buffer[..chunk.len()] {
            return Err(io::Error::other("写入内容与预检结果不一致"));
        }
    }
    if file.metadata()?.len() != bytes.len() as u64 {
        return Err(io::Error::other("写入长度与预检结果不一致"));
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) enum Target<'a> {
    Create(&'a Path),
    ReplaceSource,
}

pub(super) fn publish(
    target: Target<'_>,
    bytes: &[u8],
    source: Option<(&Binding, &str)>,
) -> Result<Binding, String> {
    publish_with(target, bytes, source, |file| file.write_all(bytes))
}

fn publish_with(
    target: Target<'_>,
    bytes: &[u8],
    source: Option<(&Binding, &str)>,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> Result<Binding, String> {
    // Normalization must never turn an exclusive Save As into a replacement.
    // A replacement has no caller-supplied destination at this layer.
    let (target, replace) = match target {
        Target::Create(path) => (checked_path(path)?, false),
        Target::ReplaceSource => (checked_path(&source.ok_or(CONFLICT)?.0.path)?, true),
    };
    if !replace {
        require_absent(&target)?;
    }
    let prior = if let Some((binding, revision)) = source {
        // A no-op still needs a current pin and file ID. Keep the original
        // object so its other checked views do not go stale on equal bytes.
        let unchanged = replace && fingerprint(&mut Cursor::new(bytes))? == revision;
        let file = binding.pinned(revision, unchanged)?;
        if unchanged {
            return Ok(binding.clone());
        }
        Some((binding, revision, file))
    } else {
        None
    };

    let temp = target.with_file_name(format!(".onedoc-{}.tmp", Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true).read(true);
    #[cfg(windows)]
    platform::exclusive_stage(&mut options);
    let mut stage = options
        .open(&temp)
        .map_err(|e| format!("创建暂存文件失败: {e}"))?;
    let commit = || -> Result<Binding, String> {
        write(&mut stage)
            .and_then(|()| check_stage(&mut stage, bytes))
            .map_err(|e| format!("核验暂存文件失败: {e}"))?;
        // The atomic rename or link preserves the staged object's ID.
        // Capture it before committing so no read can fail after publication.
        let published = Binding {
            path: checked_path(&target)?,
            id: platform::identity(&stage)?,
        };
        if !replace {
            require_absent(&target)?;
        }
        let reviewed = if let Some((binding, revision, _held)) = prior {
            Some(binding.pinned(revision, true)?)
        } else {
            None
        };
        // Keep the source handle through Save As. Windows requires the old
        // destination to be closed for a replacement rename.
        if replace {
            drop(reviewed);
        }
        platform::commit(&stage, &temp, &target, replace)?;
        Ok(published)
    };
    match commit() {
        Ok(binding) => Ok(binding),
        Err(err) => match platform::discard(&stage, &temp) {
            Ok(()) => Err(err),
            Err(cleanup) => Err(format!("{err}；清理暂存文件失败: {cleanup}")),
        },
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::mem::{offset_of, size_of};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows::core::HRESULT;
    use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        FileDispositionInfo, FileRenameInfo, GetFileInformationByHandle,
        SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_RENAME_INFO, FILE_SHARE_READ,
    };

    pub(super) fn is_link(meta: &fs::Metadata) -> bool {
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    }

    pub(super) fn open_source(options: &mut OpenOptions, final_check: bool) {
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
        if final_check {
            options.share_mode(FILE_SHARE_READ.0);
        }
    }

    pub(super) fn exclusive_stage(options: &mut OpenOptions) {
        // Retain exclusive ownership for both rename and cleanup. Never
        // reopen a temporary pathname with delete access after a failure.
        options
            .access_mode(FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0 | DELETE.0)
            .share_mode(0);
    }

    pub(super) type FileId = (u32, u32, u32);

    pub(super) fn identity(file: &File) -> Result<FileId, String> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file owns a live handle and info is a writable Win32 record.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|e| format!("{CONFLICT}: {e}"))?;
        if info.nNumberOfLinks != 1 || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(CONFLICT.into());
        }
        Ok((
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ))
    }

    pub(super) fn discard(stage: &File, _: &Path) -> Result<(), String> {
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: the disposition record and exclusive handle outlive the call.
        unsafe {
            SetFileInformationByHandle(
                HANDLE(stage.as_raw_handle()),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        }
        .map_err(|e| e.to_string())
    }

    pub(super) fn commit(
        stage: &File,
        _: &Path,
        target: &Path,
        replace: bool,
    ) -> Result<(), String> {
        let name: Vec<u16> = target.as_os_str().encode_wide().collect();
        if name.len() > 32_767 || name.contains(&0) {
            return Err(CONFLICT.into());
        }
        let name_bytes = std::mem::size_of_val(name.as_slice());
        let size = size_of::<FILE_RENAME_INFO>() + name_bytes;
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        let raw = storage.as_mut_ptr().cast::<u8>();
        // SAFETY: storage is zeroed, pointer-aligned, and large enough for
        // the complete header plus the variable UTF-16 filename and NUL.
        // Copy from a separate allocation at the native FileName offset.
        // Both allocations and the exclusive handle remain live throughout.
        let result = unsafe {
            let header = raw.cast::<FILE_RENAME_INFO>();
            (*header).Anonymous.ReplaceIfExists = replace;
            (*header).FileNameLength = name_bytes as u32;
            std::ptr::copy_nonoverlapping(
                name.as_ptr(),
                raw.add(offset_of!(FILE_RENAME_INFO, FileName)).cast(),
                name.len(),
            );
            SetFileInformationByHandle(
                HANDLE(stage.as_raw_handle()),
                FileRenameInfo,
                raw.cast(),
                size as u32,
            )
        };
        result.map_err(|err| {
            if !replace
                && (fs::symlink_metadata(target).is_ok()
                    || [ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS]
                        .iter()
                        .any(|code| err.code() == HRESULT::from_win32(code.0)))
            {
                EXISTS.into()
            } else {
                format!("原子发布文档失败: {err}")
            }
        })
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    pub(super) fn is_link(meta: &fs::Metadata) -> bool {
        meta.is_symlink()
    }

    pub(super) type FileId = (u64, u64);

    pub(super) fn identity(file: &File) -> Result<FileId, String> {
        let meta = file.metadata().map_err(|e| format!("{CONFLICT}: {e}"))?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(CONFLICT.into());
        }
        Ok((meta.dev(), meta.ino()))
    }

    fn same_stage(stage: &File, path: &Path) -> Result<(), String> {
        let held = stage.metadata().map_err(|e| e.to_string())?;
        let named = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if (held.dev(), held.ino()) != (named.dev(), named.ino()) {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    pub(super) fn discard(stage: &File, temp: &Path) -> Result<(), String> {
        same_stage(stage, temp)?;
        fs::remove_file(temp).map_err(|e| e.to_string())
    }

    pub(super) fn commit(
        stage: &File,
        temp: &Path,
        target: &Path,
        replace: bool,
    ) -> Result<(), String> {
        same_stage(stage, temp)?;
        if replace {
            return fs::rename(temp, target).map_err(|e| format!("原子替换文档失败: {e}"));
        }
        fs::hard_link(temp, target).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                EXISTS.to_owned()
            } else {
                format!("原子创建文档失败: {e}")
            }
        })?;
        // The exclusive link already committed the complete document. A
        // cleanup warning must not tell a caller to retry that publication.
        if let Err(err) = discard(stage, temp) {
            eprintln!("已保存文档，暂存链接清理失败: {err}");
        }
        Ok(())
    }
}
