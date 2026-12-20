use std::collections::BTreeMap;
use std::io::{Read, Seek};
use zip::{CompressionMethod, ZipArchive};

pub const MAX_ENTRY_UNCOMPRESSED_BYTES: u64 = 20 * 1024 * 1024; // 20 MiB per entry
pub const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB total
pub const MAX_ZIP_ENTRIES: usize = 1024;

#[derive(Debug, Clone, Copy)]
pub struct ZipLimits {
    pub max_entries: usize,
    pub max_entry_bytes: u64,
    pub max_total_bytes: u64,
}

impl ZipLimits {
    pub const fn default_archive() -> Self {
        Self {
            max_entries: MAX_ZIP_ENTRIES,
            max_entry_bytes: MAX_ENTRY_UNCOMPRESSED_BYTES,
            max_total_bytes: MAX_TOTAL_UNCOMPRESSED_BYTES,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SafeZipEntry {
    pub name: String,
    pub is_dir: bool,
    pub compression: CompressionMethod,
    pub bytes: Vec<u8>,
}

pub fn validate_zip_entry_path(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("安全拦截：.od 压缩包包含空路径条目".to_string());
    }
    if name.starts_with('/') || name.starts_with('\\') || name.contains('\\') || name.contains('\0')
    {
        return Err(format!("安全拦截：检测到非法路径穿越条目 ({name})"));
    }
    if name.contains(':') {
        return Err(format!("安全拦截：检测到绝对/驱动器路径条目 ({name})"));
    }
    let clean = name.trim_end_matches('/');
    for seg in clean.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("安全拦截：检测到非法路径段条目 ({name})"));
        }
    }
    Ok(())
}

pub fn validate_archive_entry_count(
    count: usize,
    archive_label: &str,
    max_entries: usize,
) -> Result<(), String> {
    if count > max_entries {
        return Err(format!(
            "安全拦截：{archive_label} 压缩包条目数 ({count}) 超过上限 ({max_entries})"
        ));
    }
    Ok(())
}

pub fn validate_archive_entry_size(
    name: &str,
    size: u64,
    archive_label: &str,
    kind_label: &str,
    max_entry_bytes: u64,
) -> Result<(), String> {
    if size > max_entry_bytes {
        let mb = max_entry_bytes / (1024 * 1024);
        return Err(format!(
            "安全拦截：{archive_label} 条目 {name} {kind_label}超过 {mb}MB 上限"
        ));
    }
    Ok(())
}

pub fn accumulate_archive_uncompressed_bytes(
    total: &mut u64,
    delta: u64,
    archive_label: &str,
    max_total_bytes: u64,
) -> Result<(), String> {
    *total = total.saturating_add(delta);
    if *total > max_total_bytes {
        let mb = max_total_bytes / (1024 * 1024);
        return Err(format!(
            "安全拦截：{archive_label} 压缩包总解压大小超过 {mb}MB 上限"
        ));
    }
    Ok(())
}

pub fn read_archive_entries_safely<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    archive_label: &str,
    limits: ZipLimits,
    filter: impl Fn(&str) -> bool,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let count = archive.len();
    validate_archive_entry_count(count, archive_label, limits.max_entries)?;

    let mut entries = BTreeMap::new();
    let mut total_uncompressed: u64 = 0;

    for i in 0..count {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 {archive_label} 压缩包条目失败: {e}"))?;
        let name = entry.name().to_string();
        validate_zip_entry_path(&name)?;
        if entry.enclosed_name().is_none() {
            return Err(format!("安全拦截：压缩包路径逃逸检测拦截 ({name})"));
        }
        if entry.is_dir() {
            continue;
        }

        validate_archive_entry_size(
            &name,
            entry.size(),
            archive_label,
            "声明解压大小",
            limits.max_entry_bytes,
        )?;

        if !filter(&name) {
            continue;
        }

        let mut limited = entry.take(limits.max_entry_bytes.saturating_add(1));
        let mut buf = Vec::new();
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 {archive_label} 条目 {name} 失败: {e}"))?;

        validate_archive_entry_size(
            &name,
            buf.len() as u64,
            archive_label,
            "实际解压大小",
            limits.max_entry_bytes,
        )?;
        accumulate_archive_uncompressed_bytes(
            &mut total_uncompressed,
            buf.len() as u64,
            archive_label,
            limits.max_total_bytes,
        )?;

        if entries.insert(name, buf).is_some() && archive_label == ".od" {
            return Err("无效的 .od 文件：重复条目".into());
        }
    }

    Ok(entries)
}

pub fn read_archive_ordered_entries_safely<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    archive_label: &str,
    limits: ZipLimits,
) -> Result<Vec<SafeZipEntry>, String> {
    let count = archive.len();
    validate_archive_entry_count(count, archive_label, limits.max_entries)?;

    let mut entries = Vec::with_capacity(count);
    let mut total_uncompressed: u64 = 0;

    for i in 0..count {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 {archive_label} 压缩包条目失败: {e}"))?;
        let name = entry.name().to_string();
        validate_zip_entry_path(&name)?;
        if entry.enclosed_name().is_none() {
            return Err(format!("安全拦截：压缩包路径逃逸检测拦截 ({name})"));
        }
        let compression = match entry.compression() {
            CompressionMethod::Stored => CompressionMethod::Stored,
            _ => CompressionMethod::Deflated,
        };
        if entry.is_dir() {
            entries.push(SafeZipEntry {
                name,
                is_dir: true,
                compression,
                bytes: Vec::new(),
            });
            continue;
        }

        validate_archive_entry_size(
            &name,
            entry.size(),
            archive_label,
            "声明解压大小",
            limits.max_entry_bytes,
        )?;

        let mut limited = entry.take(limits.max_entry_bytes.saturating_add(1));
        let mut buf = Vec::new();
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 {archive_label} 条目 {name} 失败: {e}"))?;

        validate_archive_entry_size(
            &name,
            buf.len() as u64,
            archive_label,
            "实际解压大小",
            limits.max_entry_bytes,
        )?;
        accumulate_archive_uncompressed_bytes(
            &mut total_uncompressed,
            buf.len() as u64,
            archive_label,
            limits.max_total_bytes,
        )?;

        entries.push(SafeZipEntry {
            name,
            is_dir: false,
            compression,
            bytes: buf,
        });
    }

    Ok(entries)
}

pub fn resolve_ooxml_target(base_dir: &str, target: &str) -> Option<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("file:")
        || lower.starts_with("ftp:")
        || lower.starts_with("mailto:")
        || lower.starts_with("data:")
    {
        return None;
    }

    let normalized = trimmed.replace('\\', "/");
    let mut stack: Vec<&str> = Vec::new();
    if !normalized.starts_with('/') {
        for seg in base_dir.split('/') {
            if !seg.is_empty() && seg != "." {
                stack.push(seg);
            }
        }
    }
    for seg in normalized.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            other => {
                if other.contains(':') {
                    return None;
                }
                stack.push(other);
            }
        }
    }
    if stack.is_empty() {
        None
    } else {
        Some(stack.join("/"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_zip(items: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, data) in items {
                zw.start_file(*name, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn test_g9_zip_guard_path_ooxml_target_and_limits() {
        assert!(validate_zip_entry_path("word/document.xml").is_ok());
        assert!(validate_zip_entry_path("[Content_Types].xml").is_ok());
        assert!(validate_zip_entry_path("_rels/.rels").is_ok());
        assert!(validate_zip_entry_path("word/").is_ok());

        for bad in [
            "",
            "/etc/passwd",
            "\\evil.xml",
            "word\\document.xml",
            "C:/evil.xml",
            "word/a\0b.xml",
            "../evil.xml",
            "assets/..",
            "assets/.",
            "word//document.xml",
        ] {
            assert!(
                validate_zip_entry_path(bad).is_err(),
                "expected Zip-Slip rejection for {bad:?}"
            );
        }

        assert_eq!(
            resolve_ooxml_target("word", "media/image1.png").as_deref(),
            Some("word/media/image1.png")
        );
        assert_eq!(
            resolve_ooxml_target("word", "../docProps/core.xml").as_deref(),
            Some("docProps/core.xml")
        );
        assert!(resolve_ooxml_target("word", "../../outside.xml").is_none());
        assert!(resolve_ooxml_target("word", "https://example.com/a.png").is_none());
        assert!(resolve_ooxml_target("word", "C:/evil.xml").is_none());

        let small_limits = ZipLimits {
            max_entries: 2,
            max_entry_bytes: 1024 * 1024,
            max_total_bytes: 1024 * 1024,
        };

        // Entry count overflow
        let z_many = build_zip(&[("a.txt", b"1"), ("b.txt", b"2"), ("c.txt", b"3")]);
        let mut ar_many = ZipArchive::new(Cursor::new(z_many)).unwrap();
        let err_count =
            read_archive_entries_safely(&mut ar_many, ".test", small_limits, |_| true).unwrap_err();
        assert!(err_count.contains("超过上限"));

        // Single-entry overflow
        let big = vec![b'X'; (1024 * 1024) + 1];
        let z_big = build_zip(&[("big.bin", &big)]);
        let mut ar_big = ZipArchive::new(Cursor::new(z_big)).unwrap();
        let err_big =
            read_archive_ordered_entries_safely(&mut ar_big, ".test", small_limits).unwrap_err();
        assert!(err_big.contains("1MB"));

        // Total overflow across two valid entries
        let half_plus = vec![b'Y'; 700 * 1024];
        let z_total = build_zip(&[("a.bin", &half_plus), ("b.bin", &half_plus)]);
        let mut ar_total = ZipArchive::new(Cursor::new(z_total)).unwrap();
        let err_total =
            read_archive_ordered_entries_safely(&mut ar_total, ".test", small_limits).unwrap_err();
        assert!(err_total.contains("总解压大小"));
    }
}
