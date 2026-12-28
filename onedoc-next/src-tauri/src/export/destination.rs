use super::{forbidden, reserved, MAX_PACKAGE};
use crate::{docx, storage};
use std::fs::{File, OpenOptions};
use std::io::{Cursor, ErrorKind, Read, Write};
use std::os::windows::{
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawHandle,
};
use std::path::Path;
use windows_sys::Win32::{
    Storage::FileSystem::{
        GetDriveTypeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
};
use zip::{CompressionMethod, ZipArchive};

const INVALID: &str = "请选择本地磁盘上的 .docx 文件，不支持链接或特殊路径。";
const LOCKED: &str = "无法访问原文件，请关闭正在使用它的程序，或换一个文件名。";
const UNSUPPORTED: &str = "只能替换由 OneDoc Next 导出且未被修改的文档。请换一个文件名。";
const CHANGED: &str = "目标文件已变化，导出已停止。请检查后重试。";
const FAILED: &str = "无法保存 Word 文档，请检查文件占用、写入权限和可用空间。";
// The v1 text limit precedes XML escaping and the repetition of direct font
// and paragraph properties on up to 100,000 list items and cells.
const MAX_EXPANDED: u64 = 2 * 1024 * 1024 * 1024;

fn part_name(name: &str, index: usize, count: usize) -> bool {
    match index {
        0 => name == "[Content_Types].xml",
        1 => name == "_rels/.rels",
        2 => name == "word/styles.xml",
        3 => name == "word/settings.xml",
        n if n == count - 2 => name == "word/document.xml",
        n if n == count - 1 => name == "word/_rels/document.xml.rels",
        n => {
            let image = n - 3;
            name == format!("word/media/image{image}.png")
                || name == format!("word/media/image{image}.jpg")
        }
    }
}

// Only inspect directory metadata and local headers, never unpack an
// untrusted destination. The marker detects accidental edits, not ownership.
fn supported_package(bytes: &[u8]) -> bool {
    if !docx::unchanged_export(bytes) {
        return false;
    }
    let Ok(mut archive) = ZipArchive::new(Cursor::new(bytes)) else {
        return false;
    };
    let count = archive.len();
    if !(6..=10_006).contains(&count) || archive.offset() != 0 || archive.zip64_comment().is_some()
    {
        return false;
    }
    // Compare the original record count to the unique name count. Duplicate
    // names in a central directory must not disappear into the index.
    let Some(end) = bytes.len().checked_sub(22 + archive.comment().len()) else {
        return false;
    };
    if usize::from(u16::from_le_bytes([bytes[end + 10], bytes[end + 11]])) != count {
        return false;
    }
    let mut offset = 0u64;
    let mut budget = MAX_EXPANDED;
    for i in 0..count {
        let Ok(part) = archive.by_index_raw(i) else {
            return false;
        };
        let Some(remaining) = budget.checked_sub(part.size()) else {
            return false;
        };
        budget = remaining;
        let Some(next) = part.data_start().checked_add(part.compressed_size()) else {
            return false;
        };
        if !part_name(part.name(), i, count)
            || !part.is_file()
            || part.encrypted()
            || part.compression() != CompressionMethod::Deflated
            || part.size() == 0
            || ((4..count - 2).contains(&i) && part.size() > 8 * 1024 * 1024)
            || part.header_start() != offset
            || next > bytes.len() as u64
            || bytes.get(offset as usize + 30..part.data_start() as usize) != Some(part.name_raw())
        {
            return false;
        }
        offset = next;
    }
    offset == archive.central_directory_start()
}

fn local_path(path: &Path) -> Result<(), String> {
    let text = path.to_str().ok_or(INVALID)?;
    let raw = text.as_bytes();
    if raw.len() < 4
        || !raw[0].is_ascii_alphabetic()
        || raw[1] != b':'
        || !matches!(raw[2], b'\\' | b'/')
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("docx"))
    {
        return Err(INVALID.into());
    }
    for component in text[3..].split(['\\', '/']) {
        if component.is_empty()
            || component.ends_with([' ', '.'])
            || component.contains(forbidden)
            || reserved(component)
        {
            return Err(INVALID.into());
        }
    }
    let root = [u16::from(raw[0]), b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a live NUL-terminated drive root such as C:\.
    match unsafe { GetDriveTypeW(root.as_ptr()) } {
        DRIVE_FIXED | DRIVE_RAMDISK | DRIVE_REMOVABLE => Ok(()),
        _ => Err(INVALID.into()),
    }
}

// Do not create missing directories. Open each ancestor in order, without
// dereferencing reparse points or sharing DELETE, until publication ends.
fn pin(directory: &Path) -> Result<Vec<File>, String> {
    let mut held = Vec::new();
    for dir in directory.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(dir)
            .map_err(|_| INVALID)?;
        let info = file.metadata().map_err(|_| INVALID)?;
        if !info.is_dir() || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(INVALID.into());
        }
        held.push(file);
    }
    Ok(held)
}

#[derive(PartialEq)]
struct Identity {
    volume: u32,
    index: (u32, u32),
    written: (u32, u32),
}

fn identity(file: &File) -> Result<Identity, String> {
    let metadata = file.metadata().map_err(|_| LOCKED)?;
    if !metadata.is_file()
        || metadata.permissions().readonly()
        || metadata.file_attributes()
            & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)
            != 0
    {
        return Err(INVALID.into());
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the live handle and info is writable for this call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(LOCKED.into());
    }
    if info.nNumberOfLinks != 1 {
        return Err(INVALID.into());
    }
    Ok(Identity {
        volume: info.dwVolumeSerialNumber,
        index: (info.nFileIndexHigh, info.nFileIndexLow),
        written: (
            info.ftLastWriteTime.dwHighDateTime,
            info.ftLastWriteTime.dwLowDateTime,
        ),
    })
}

fn existing(path: &Path) -> Result<Option<File>, String> {
    match OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(FILE_SHARE_READ)
        .open(path)
    {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err(LOCKED.into()),
    }
}

fn read(file: &File) -> Result<Vec<u8>, String> {
    let size = file.metadata().map_err(|_| LOCKED)?.len();
    if size > MAX_PACKAGE as u64 {
        return Err(UNSUPPORTED.into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| LOCKED)?;
    if bytes.len() as u64 != size {
        return Err(CHANGED.into());
    }
    Ok(bytes)
}

struct Original {
    identity: Identity,
    revision: String,
}

pub(super) struct Target<'a> {
    path: &'a Path,
    _directories: Vec<File>,
    original: Option<Original>,
}

impl<'a> Target<'a> {
    pub fn inspect(path: &'a Path) -> Result<Self, String> {
        local_path(path)?;
        let directories = pin(path.parent().ok_or(INVALID)?)?;
        let original = if let Some(file) = existing(path)? {
            let identity = identity(&file)?;
            let bytes = read(&file)?;
            if !supported_package(&bytes) {
                return Err(UNSUPPORTED.into());
            }
            Some(Original {
                identity,
                revision: storage::revision(&bytes),
            })
        } else {
            None
        };
        Ok(Self {
            path,
            _directories: directories,
            original,
        })
    }

    pub fn exists(&self) -> bool {
        self.original.is_some()
    }

    pub fn publish(self, bytes: &[u8]) -> Result<(), String> {
        let (handle, stage) = tempfile::Builder::new()
            .prefix(".onedoc-next-")
            .suffix(".tmp")
            .make_in(self.path.parent().ok_or(INVALID)?, |name| {
                OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .share_mode(0)
                    .open(name)
            })
            .map_err(|_| FAILED)?
            .into_parts();
        // Deny both writes and renames of the staged file. Declare its handle
        // last so errors always close it before the temporary path is cleaned.
        let mut staged = handle;
        staged
            .write_all(bytes)
            .and_then(|()| staged.sync_all())
            .map_err(|_| FAILED)?;
        if let Some(original) = self.original {
            // Lock only while publishing. User confirmation never prevents a
            // different app from editing, moving or deleting the prior output.
            let file = existing(self.path)?.ok_or(CHANGED)?;
            file.try_lock().map_err(|_| LOCKED)?;
            if identity(&file)? != original.identity
                || storage::revision(&read(&file)?) != original.revision
            {
                return Err(CHANGED.into());
            }
            // MoveFileEx cannot atomically supersede an open target on
            // Windows. Deny writes and renames until the final recheck ends.
            drop(staged);
            drop(file);
            stage.persist(self.path).map_err(|_| FAILED)?;
        } else {
            drop(staged);
            stage.persist_noclobber(self.path).map_err(|_| FAILED)?;
        }
        Ok(())
    }
}
