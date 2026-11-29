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
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;

    #[test]
    fn test_g9_atomic_write_creates_overwrites_and_leaves_no_tmp() {
        let tmp = TempTestDir::new("onedoc_g9_fs_io");
        let target = tmp.path().join("nested").join("draft.json");

        atomic_write(&target, b"{\"v\":1}").expect("initial atomic_write failed");
        assert_eq!(fs::read(&target).unwrap(), b"{\"v\":1}");

        atomic_write(&target, b"{\"v\":2,\"ok\":true}").expect("overwrite atomic_write failed");
        assert_eq!(fs::read(&target).unwrap(), b"{\"v\":2,\"ok\":true}");

        let leftover_tmp = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(leftover_tmp, 0);
    }

    #[test]
    fn test_g9_windows_reserved_names_and_verbatim_paths() {
        for reserved in [
            "CON", "con", "Prn", "AUX", "NUL", "COM1", "COM9", "LPT1", "LPT9",
        ] {
            assert!(
                is_windows_reserved_name(reserved),
                "{reserved} must be flagged as Windows reserved"
            );
        }
        for safe in ["CON1", "COM0", "LPT0", "modern-report", "draft_01"] {
            assert!(
                !is_windows_reserved_name(safe),
                "{safe} must not be flagged as reserved"
            );
        }

        let abs = to_abs_no_verbatim("relative_check.txt").expect("to_abs_no_verbatim failed");
        assert!(abs.is_absolute());
        assert!(!abs.to_string_lossy().starts_with(r"\\?\"));

        #[cfg(target_os = "windows")]
        {
            assert_eq!(
                strip_verbatim_prefix(Path::new(r"\\?\C:\Users\Demo\doc.od")),
                PathBuf::from(r"C:\Users\Demo\doc.od")
            );
            assert_eq!(
                strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\doc.od")),
                PathBuf::from(r"\\server\share\doc.od")
            );
            assert_eq!(
                to_abs_no_verbatim(r"\\?\UNC\server\share\doc.od").unwrap(),
                PathBuf::from(r"\\server\share\doc.od")
            );
        }
    }

    #[test]
    fn test_write_exclusive_new_file_preserves_external_replacement_and_gates_fallback() {
        let count_tmp_files = |dir: &Path| -> usize {
            fs::read_dir(dir)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
                .count()
        };

        // (a1) Staging write/sync failure: private UUID temp file is cleaned up,
        // and any external file created at `target` in the meantime stays completely intact.
        {
            let tmp_dir = TempTestDir::new("onedoc_excl_stage_fail");
            let dir = tmp_dir.path();
            let target = dir.join("stage_target.od");
            let mut hard_link_called = false;
            let mut fallback_called = false;

            let err = write_exclusive_new_file_with_ops(
                &target,
                b"new-staged-payload",
                |f, data| {
                    f.write_all(&data[..4])?;
                    // External actor creates `target` concurrently before staging fails
                    fs::write(&target, b"EXTERNAL_STAGE_REPLACEMENT")?;
                    Err(std::io::Error::other("injected stage sync failure"))
                },
                |_tmp, _dst| {
                    hard_link_called = true;
                    Ok(())
                },
                |_f, _data| {
                    fallback_called = true;
                    Ok(())
                },
            )
            .expect_err("staging write/sync failure must return Err");

            assert!(err.contains("injected stage sync failure"), "got: {err}");
            assert!(!hard_link_called);
            assert!(!fallback_called);
            assert_eq!(
                count_tmp_files(dir),
                0,
                "private staging .tmp must be removed"
            );
            assert_eq!(
                fs::read(&target).unwrap(),
                b"EXTERNAL_STAGE_REPLACEMENT",
                "external file at target must NEVER be deleted on staging failure"
            );
        }

        // (a2) Fallback (Unsupported hard_link) write/sync failure when external actor replaces `target`:
        // failure cleanup MUST NOT unconditionally unlink `target` by path!
        {
            let tmp_dir = TempTestDir::new("onedoc_excl_fallback_replace");
            let dir = tmp_dir.path();
            let target = dir.join("fallback_target.md");
            let moved_aside = dir.join("moved_aside_original.md");
            let mut fallback_called = false;

            let err = write_exclusive_new_file_with_ops(
                &target,
                b"new-fallback-payload",
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
                |_tmp, _dst| {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::Unsupported,
                        "simulated FAT32 hard_link unsupported",
                    ))
                },
                |f, data| {
                    fallback_called = true;
                    f.write_all(&data[..4])?;
                    // External actor replaces `target` path with a brand new file while our handle is open
                    fs::rename(&target, &moved_aside)?;
                    fs::write(&target, b"EXTERNAL_FALLBACK_REPLACEMENT")?;
                    Err(std::io::Error::other("injected fallback sync failure"))
                },
            )
            .expect_err("fallback write/sync failure must return Err");

            assert!(err.contains("injected fallback sync failure"), "got: {err}");
            assert!(fallback_called);
            assert_eq!(count_tmp_files(dir), 0, "staging .tmp must be removed");
            assert!(
                target.exists(),
                "external replacement file at target MUST NOT be deleted after fallback failure"
            );
            assert_eq!(
                fs::read(&target).unwrap(),
                b"EXTERNAL_FALLBACK_REPLACEMENT",
                "external replacement bytes must remain completely intact"
            );
        }

        // (b) Non-Unsupported hard_link errors (PermissionDenied, generic IO) MUST fail directly
        // without entering destructive direct-write fallback.
        {
            let tmp_dir = TempTestDir::new("onedoc_excl_no_blind_fallback");
            let dir = tmp_dir.path();
            let target_perm = dir.join("perm_denied.od");
            let mut fallback_called = false;

            let perm_err = write_exclusive_new_file_with_ops(
                &target_perm,
                b"payload-perm",
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
                |_tmp, _dst| {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "injected link permission denied",
                    ))
                },
                |_f, _data| {
                    fallback_called = true;
                    Ok(())
                },
            )
            .expect_err("PermissionDenied from hard_link must fail directly");

            assert!(
                !perm_err.starts_with("[ALREADY_EXISTS]"),
                "unexpected ALREADY_EXISTS: {perm_err}"
            );
            assert!(
                perm_err.contains("injected link permission denied"),
                "got: {perm_err}"
            );
            assert!(
                !fallback_called,
                "PermissionDenied must NEVER fall back to direct create_new write"
            );
            assert!(
                !target_perm.exists(),
                "target must NOT be created when hard_link fails with PermissionDenied"
            );
            assert_eq!(count_tmp_files(dir), 0);

            let target_other = dir.join("other_err.od");
            let other_err = write_exclusive_new_file_with_ops(
                &target_other,
                b"payload-other",
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
                |_tmp, _dst| Err(std::io::Error::other("injected transient link error")),
                |_f, _data| {
                    fallback_called = true;
                    Ok(())
                },
            )
            .expect_err("generic IO error from hard_link must fail directly");

            assert!(
                other_err.contains("injected transient link error"),
                "got: {other_err}"
            );
            assert!(
                !fallback_called,
                "generic IO error must NEVER fall back to direct create_new write"
            );
            assert!(!target_other.exists());
            assert_eq!(count_tmp_files(dir), 0);
        }

        // (c) Explicit Unsupported hard_link errors DO fall back safely, remain exclusive,
        // and clean up staging .tmp files.
        {
            let tmp_dir = TempTestDir::new("onedoc_excl_unsupported_fallback");
            let dir = tmp_dir.path();
            let target = dir.join("unsupported_ok.md");

            let mut unsupported_errors: Vec<std::io::Error> = vec![std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "unsupported kind",
            )];
            #[cfg(windows)]
            {
                unsupported_errors.push(std::io::Error::from_raw_os_error(1)); // ERROR_INVALID_FUNCTION
                unsupported_errors.push(std::io::Error::from_raw_os_error(50)); // ERROR_NOT_SUPPORTED
            }
            for err in &unsupported_errors {
                assert!(
                    is_hard_link_unsupported_error(err),
                    "expected unsupported classification for {err:?}"
                );
            }
            assert!(!is_hard_link_unsupported_error(&std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "denied"
            )));
            #[cfg(windows)]
            assert!(!is_hard_link_unsupported_error(
                &std::io::Error::from_raw_os_error(5)
            ));

            // 1. Fresh fallback succeeds
            write_exclusive_new_file_with_ops(
                &target,
                b"fallback-success-bytes",
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
                |_tmp, _dst| {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::Unsupported,
                        "no hard links",
                    ))
                },
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
            )
            .expect("explicit Unsupported hard_link should succeed via create_new fallback");
            assert_eq!(fs::read(&target).unwrap(), b"fallback-success-bytes");
            assert_eq!(count_tmp_files(dir), 0);

            // 2. Fallback on already-existing target still returns [ALREADY_EXISTS] without overwriting
            let exists_err = write_exclusive_new_file_with_ops(
                &target,
                b"must-not-overwrite",
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
                |_tmp, _dst| {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::Unsupported,
                        "no hard links",
                    ))
                },
                |f, data| {
                    f.write_all(data)?;
                    f.sync_all()
                },
            )
            .expect_err("fallback create_new must reject existing file");
            assert!(
                exists_err.starts_with("[ALREADY_EXISTS]"),
                "expected [ALREADY_EXISTS], got: {exists_err}"
            );
            assert_eq!(fs::read(&target).unwrap(), b"fallback-success-bytes");
            assert_eq!(count_tmp_files(dir), 0);
        }
    }
}
