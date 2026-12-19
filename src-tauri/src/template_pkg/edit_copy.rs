use std::fs::{self, OpenOptions};
use std::io::{Cursor, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::common::crypto::sha256_hex;
use crate::common::zip_guard::read_archive_ordered_entries_safely;

use super::sanitizer::dotx_zip_limits;
use super::MAX_DOTX_ARCHIVE_BYTES;

const DOTX_MAIN_CONTENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
const DOCX_MAIN_CONTENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const DOTM_MAIN_CONTENT_TYPE: &str =
    "application/vnd.ms-word.template.macroEnabledTemplate.main+xml";

/// Converts sanitized `.dotx` bytes into an editable `.docx` copy by switching the
/// `[Content_Types].xml` main override while preserving all fixed zones, `od:body` SDT,
/// `customXml`, `docProps/custom.xml`, headers, footers, styles, and media parts.
pub fn build_editable_docx_from_dotx(dotx_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if dotx_bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err("模板体积超过 8 MiB 安全上限".to_string());
    }
    let mut zip =
        ZipArchive::new(Cursor::new(dotx_bytes)).map_err(|e| format!("无效的 .dotx 归档: {e}"))?;
    let entries = read_archive_ordered_entries_safely(&mut zip, ".dotx", dotx_zip_limits())?;

    super::embedded_objects::validate_managed_parts(&entries)?;
    let mut out = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut out);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for entry in entries {
            if entry.is_dir {
                continue;
            }
            let payload = if entry.name.eq_ignore_ascii_case("[Content_Types].xml") {
                let raw = std::str::from_utf8(&entry.bytes)
                    .map_err(|_| "[Content_Types].xml 不是有效 UTF-8".to_string())?;
                raw.replace(DOTX_MAIN_CONTENT_TYPE, DOCX_MAIN_CONTENT_TYPE)
                    .replace(DOTM_MAIN_CONTENT_TYPE, DOCX_MAIN_CONTENT_TYPE)
                    .into_bytes()
            } else {
                entry.bytes
            };
            writer
                .start_file(&entry.name, opts)
                .map_err(|e| format!("写入编辑副本条目 {} 失败: {e}", entry.name))?;
            writer
                .write_all(&payload)
                .map_err(|e| format!("写入编辑副本内容 {} 失败: {e}", entry.name))?;
        }
        writer
            .finish()
            .map_err(|e| format!("封装 .docx 编辑副本失败: {e}"))?;
    }

    let bytes = out.into_inner();
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err("生成的 .docx 编辑副本超过 8 MiB 安全上限".to_string());
    }
    Ok(bytes)
}

fn has_sibling_office_lock(path: &Path) -> Result<bool, String> {
    let Some(parent) = path.parent() else {
        return Ok(false);
    };
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return Ok(false);
    };

    let exact_lock = format!("~${file_name}").to_ascii_lowercase();
    let tail: String = file_name.chars().skip(2).collect();
    let truncated_lock = format!("~${tail}").to_ascii_lowercase();
    let libre_lock = format!(".~lock.{file_name}#").to_ascii_lowercase();

    let entries = fs::read_dir(parent).map_err(|e| format!("扫描编辑副本目录失败: {e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if lower == exact_lock || (tail.len() > 2 && lower == truncated_lock) || lower == libre_lock
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Ensures no Word/WPS sibling `~$` lock file or OS write-sharing lock is active on `path`,
/// then reads the file bytes (`<= MAX_DOTX_ARCHIVE_BYTES`) along with its SHA-256 hex digest and mtime.
pub fn check_office_lock_and_read_copy(path: &Path) -> Result<(Vec<u8>, String, u128), String> {
    if !path.exists() || !path.is_file() {
        return Err("模板编辑副本文件不存在，请先点击「在 Word 中编辑固定区」导出".to_string());
    }
    if has_sibling_office_lock(path)? {
        return Err(
            "检测到 Word/WPS 正在占用该编辑副本，请先在外部编辑器保存并关闭文档后再点击「重新读取」"
                .to_string(),
        );
    }

    match OpenOptions::new().read(true).write(true).open(path) {
        Ok(file) => drop(file),
        Err(err) => {
            if matches!(err.raw_os_error(), Some(32 | 33)) {
                return Err(
                    "文件正被 Word/WPS 独占锁定，请先保存并关闭文档后再点击「重新读取」"
                        .to_string(),
                );
            }
            return Err(format!("检查编辑副本文件锁状态失败: {err}"));
        }
    }

    let meta = fs::metadata(path).map_err(|e| format!("读取编辑副本元数据失败: {e}"))?;
    if meta.len() > MAX_DOTX_ARCHIVE_BYTES {
        return Err("编辑副本文件体积超过 8 MiB 安全上限".to_string());
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    let bytes = fs::read(path).map_err(|e| format!("读取编辑副本文件失败: {e}"))?;
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err("编辑副本文件体积超过 8 MiB 安全上限".to_string());
    }
    let hash = sha256_hex(&bytes);
    Ok((bytes, hash, mtime_ms))
}
