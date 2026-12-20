//! Bind an editor save to the exact archive opened by that editor. A
//! shell hash, a timestamp and a document id each leave parts unaccounted for.
use super::read_od_file;
use crate::common::crypto::{sha256_bytes, sha256_hex};
use std::fs::{self, File};
use std::io::{Read, Seek};
use std::path::Path;
use std::sync::Mutex;

pub(super) static WRITE_LOCK: Mutex<()> = Mutex::new(());
const CONFLICT: &str =
    "[OD_REVISION_CONFLICT] 原文档已更改或缺少可核对的磁盘版本，请重新打开或另存为新文件";

// Hash fixed-size chunks to avoid allocating an untrusted ZIP's entire
// compressed length. The token covers even the container metadata.
pub(super) fn fingerprint(input: &mut (impl Read + Seek)) -> Result<String, String> {
    let mut chunk = vec![0; 1024 * 1024];
    let mut digests = Vec::new();
    let mut read = || -> std::io::Result<()> {
        input.rewind()?;
        let mut left = input.seek(std::io::SeekFrom::End(0))?;
        input.rewind()?;
        while left > 0 {
            let count = left.min(chunk.len() as u64) as usize;
            input.read_exact(&mut chunk[..count])?;
            digests.extend_from_slice(&sha256_bytes(&chunk[..count]));
            left -= count as u64;
        }
        input.rewind()
    };
    read().map_err(|e| format!("核对文档版本失败: {e}"))?;
    Ok(sha256_hex(&digests))
}

pub(super) struct Review<'a> {
    source: Option<(&'a Path, &'a str)>,
    create: bool,
}

impl<'a> Review<'a> {
    pub(super) fn new(
        target: &'a Path,
        source: Option<&'a Path>,
        doc_id: &str,
        expected: Option<&'a str>,
    ) -> Result<Self, String> {
        let reviewed = match (source, expected) {
            (None, None) => None,
            (_, Some(revision)) => {
                let path = source.unwrap_or(target);
                let current = read_od_file(path)?;
                if current.disk_revision != revision || current.manifest.doc_id != doc_id {
                    return Err(CONFLICT.into());
                }
                Some((path, revision))
            }
            (Some(_), None) => return Err(CONFLICT.into()),
        };
        let create = match fs::symlink_metadata(target) {
            Ok(metadata) => {
                let Some((path, _)) = reviewed else {
                    return Err(CONFLICT.into());
                };
                if !metadata.is_file() || path != target {
                    return Err("[OD_REVISION_CONFLICT] 目标已存在，请选择新文件名".into());
                }
                false
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && source != Some(target) => true,
            Err(e) => return Err(format!("无法核对写入目标: {e}")),
        };
        Ok(Self {
            source: reviewed,
            create,
        })
    }

    pub(super) fn create_new(&self) -> bool {
        self.create
    }

    pub(super) fn recheck(&self) -> Result<(), String> {
        if let Some((path, expected)) = self.source {
            let mut file = File::open(path).map_err(|e| format!("{CONFLICT}: {e}"))?;
            if fingerprint(&mut file)? != expected {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    }
}
