use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use uuid::Uuid;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn hidden_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn hidden_program(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

pub fn to_abs_no_verbatim(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| format!("获取当前目录失败: {e}"))?
            .join(p)
    };
    let s = abs.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        Ok(PathBuf::from(format!(r"\\{rest}")))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        Ok(PathBuf::from(stripped))
    } else {
        Ok(abs)
    }
}

pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let base_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("onedoc");
    let tmp_path = parent.join(format!(".{}.{}.tmp", base_name, Uuid::new_v4()));

    let write_res = (|| -> Result<(), String> {
        let mut f = File::create(&tmp_path).map_err(|e| format!("创建临时文件失败: {e}"))?;
        f.write_all(bytes)
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("落盘刷新临时文件失败: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换目标文件失败: {err}"));
    }

    Ok(())
}

fn is_hard_link_unsupported_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(windows)]
    {
        // ERROR_INVALID_FUNCTION (1), ERROR_NOT_SUPPORTED (50)
        if matches!(err.raw_os_error(), Some(1 | 50)) {
            return true;
        }
    }
    #[cfg(unix)]
    {
        if err.kind() == std::io::ErrorKind::CrossesDevices {
            return true;
        }
        #[cfg(target_os = "linux")]
        if matches!(err.raw_os_error(), Some(18 | 38 | 95)) {
            // EXDEV (18), ENOSYS (38), EOPNOTSUPP (95)
            return true;
        }
        #[cfg(any(
            target_os = "macos",
            target_os = "ios",
            target_os = "freebsd",
            target_os = "netbsd",
            target_os = "openbsd"
        ))]
        if matches!(err.raw_os_error(), Some(18 | 45 | 78)) {
            // EXDEV (18), EOPNOTSUPP/ENOTSUP (45), ENOSYS (78)
            return true;
        }
    }
    false
}

pub fn write_exclusive_new_file(target: &Path, bytes: &[u8]) -> Result<(), String> {
    write_exclusive_new_file_with_ops(
        target,
        bytes,
        |file, data| {
            file.write_all(data)?;
            file.sync_all()
        },
        |src, dst| fs::hard_link(src, dst),
        |file, data| {
            file.write_all(data)?;
            file.sync_all()
        },
    )
}

fn write_exclusive_new_file_with_ops<FStageWrite, FLink, FFallbackWrite>(
    target: &Path,
    bytes: &[u8],
    mut stage_write_and_sync: FStageWrite,
    mut hard_link_fn: FLink,
    mut fallback_write_and_sync: FFallbackWrite,
) -> Result<(), String>
where
    FStageWrite: FnMut(&mut File, &[u8]) -> std::io::Result<()>,
    FLink: FnMut(&Path, &Path) -> std::io::Result<()>,
    FFallbackWrite: FnMut(&mut File, &[u8]) -> std::io::Result<()>,
{
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let base_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("onedoc");
    let tmp_path = parent.join(format!(".{}.{}.tmp", base_name, Uuid::new_v4()));

    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| format!("创建临时文件失败: {e}"))?;
    if let Err(e) = stage_write_and_sync(&mut f, bytes) {
        drop(f);
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入并落盘临时文件失败: {e}"));
    }
    drop(f);

    match hard_link_fn(&tmp_path, target) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp_path);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&tmp_path);
            Err(format!(
                "[ALREADY_EXISTS] 文件已存在，拒绝覆盖: {}",
                target.display()
            ))
        }
        Err(e) if is_hard_link_unsupported_error(&e) => {
            // Fallback ONLY for filesystems that explicitly report hard links unsupported
            // (e.g. FAT32/exFAT). OpenOptions::create_new still enforces OS-level atomic non-overwrite.
            let _ = fs::remove_file(&tmp_path);
            let mut f = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map_err(|open_err| {
                    if open_err.kind() == std::io::ErrorKind::AlreadyExists {
                        format!(
                            "[ALREADY_EXISTS] 文件已存在，拒绝覆盖: {}",
                            target.display()
                        )
                    } else {
                        format!("排他创建目标文件失败: {open_err}")
                    }
                })?;
            if let Err(write_err) = fallback_write_and_sync(&mut f, bytes) {
                // Intentionally do NOT call `fs::remove_file(target)` after dropping `f`:
                // without proving `target` still points to this exact file object,
                // unlinking by path could delete an external replacement file.
                return Err(format!("写入目标文件失败: {write_err}"));
            }
            Ok(())
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            Err(format!("原子发布新文件失败: {e}"))
        }
    }
}

pub fn is_windows_reserved_name(id: &str) -> bool {
    matches!(
        id.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

#[cfg(test)]
#[path = "fs_io_tests.rs"]
mod tests;
