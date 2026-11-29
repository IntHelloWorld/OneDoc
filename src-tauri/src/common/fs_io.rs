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
}
