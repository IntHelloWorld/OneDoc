//! File-backed writing sessions have no ID-only fallback. Callers serialize
//! access under the same native lock used for document publication.
use super::{draft_file_for_key, normalize_recovery_path_key, MAX_RECOVERY_FILE_BYTES};
use crate::common::crypto::sha256_hex;
use crate::common::fs_io::{atomic_write, write_exclusive_new_file};
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

const CONFLICT: &str = "[OD_REVISION_CONFLICT] 恢复草稿已变化，请重新打开文档";
const SIZE: &str = "多正文恢复草稿超过 24 MiB，已保留上一次草稿";

pub(crate) struct Slot(PathBuf);

// Use the same equivalence relation for the on-disk name and the replay
// binding. Parent traversals and linked paths are refused by the OD reader.
pub(crate) fn source_key(path: &str) -> String {
    let path = Path::new(path).components().collect::<PathBuf>();
    normalize_recovery_path_key(&path.to_string_lossy())
}

impl Slot {
    pub(crate) fn new(dir: &Path, path: &str) -> Self {
        Self(draft_file_for_key(dir, "multi", &source_key(path)))
    }

    pub(crate) fn read(&self) -> Result<Option<Vec<u8>>, String> {
        let meta = match fs::symlink_metadata(&self.0) {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("读取恢复草稿失败: {e}")),
        };
        if !meta.is_file() {
            return Err("多正文恢复草稿不是普通文件".into());
        }
        if meta.len() > MAX_RECOVERY_FILE_BYTES {
            return Err(SIZE.into());
        }
        let mut bytes = Vec::new();
        File::open(&self.0)
            .and_then(|file| {
                file.take(MAX_RECOVERY_FILE_BYTES + 1)
                    .read_to_end(&mut bytes)
            })
            .map_err(|e| format!("读取恢复草稿失败: {e}"))?;
        if bytes.len() as u64 > MAX_RECOVERY_FILE_BYTES {
            return Err(SIZE.into());
        }
        Ok(Some(bytes))
    }

    pub(crate) fn check(&self, expected: Option<&str>) -> Result<(), String> {
        if self.read()?.as_deref().map(sha256_hex).as_deref() != expected {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    pub(crate) fn publish(&self, bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
        if bytes.len() as u64 > MAX_RECOVERY_FILE_BYTES {
            return Err(SIZE.into());
        }
        self.check(expected)?;
        if expected.is_some() {
            atomic_write(&self.0, bytes)
        } else {
            fs::create_dir_all(self.0.parent().ok_or(CONFLICT)?)
                .map_err(|e| format!("创建恢复目录失败: {e}"))?;
            write_exclusive_new_file(&self.0, bytes)
        }
    }

    /// A successful save or explicit discard may retire only its own draft.
    pub(crate) fn retire(&self, revision: &str) -> Result<(), String> {
        self.check(Some(revision))?;
        fs::remove_file(&self.0).map_err(|e| format!("清理已确认的恢复草稿失败: {e}"))
    }
}
