use crate::docx_compiler::compile_docx_bytes_with_assets_with_compression;
use crate::models::{
    DocBlock, DocDocument, OdManifest, OdPackagePayload, OdSaveResult, StyleProfile, TextRun,
};
use crate::style_store::{
    apply_style_overrides, atomic_write, compute_style_hash, sha256_hex, validate_style_profile,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

pub const OD_FORMAT: &str = "onedoc-document";
pub const OD_SCHEMA_VERSION: u32 = 1;

const MAX_ENTRY_UNCOMPRESSED_BYTES: u64 = 20 * 1024 * 1024; // 20 MiB per entry
const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB total
const MAX_ZIP_ENTRIES: usize = 1024;

// ============================================================================
// Timestamps & XML Escaping Helpers
// ============================================================================

fn current_iso_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(1_795_708_800);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, min, sec
    )
}

fn is_valid_xml_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x09 | 0x0A | 0x0D | 0x20..=0xD7FF | 0xE000..=0xFFFD | 0x10000..=0x10FFFF
    )
}

fn escape_xml_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_xml_text_with_br(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\n' => out.push_str("<br/>"),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

fn escape_xml_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_cdata_content(s: &str) -> String {
    let filtered: String = s.chars().filter(|&c| is_valid_xml_char(c)).collect();
    filtered.replace("]]>", "]]]]><![CDATA[>")
}

fn format_clean_f64(v: f64) -> String {
    if (v.fract()).abs() < 1e-6 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{:.3}", v);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// Sanitize bare `&` outside CDATA blocks so forgiving XML inputs like `R&D` parse cleanly.
fn sanitize_loose_ampersands(xml: &str) -> String {
    let bytes = xml.as_bytes();
    let mut out = String::with_capacity(xml.len());
    let mut i = 0usize;

    while i < bytes.len() {
        if xml[i..].starts_with("<![CDATA[") {
            if let Some(end_rel) = xml[i + 9..].find("]]>") {
                let end = i + 9 + end_rel + 3;
                out.push_str(&xml[i..end]);
                i = end;
                continue;
            } else {
                out.push_str(&xml[i..]);
                break;
            }
        }
        if bytes[i] == b'&' {
            let rest = &xml[i + 1..];
            if rest.starts_with("nbsp;") {
                out.push_str("&#160;");
                i += 6;
                continue;
            }
            let valid_entity = if let Some(semi) = rest.find(';') {
                let ent = &rest[..semi];
                if semi > 0 && semi <= 12 {
                    if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
                        !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
                    } else if let Some(dec) = ent.strip_prefix('#') {
                        !dec.is_empty() && dec.bytes().all(|b| b.is_ascii_digit())
                    } else {
                        matches!(ent, "amp" | "lt" | "gt" | "quot" | "apos")
                    }
                } else {
                    false
                }
            } else {
                false
            };
            if valid_entity {
                out.push('&');
            } else {
                out.push_str("&amp;");
            }
            i += 1;
        } else {
            let ch = xml[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

// ============================================================================
// ZIP Security Validation (Zip-Slip & Zip-Bomb)
// ============================================================================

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

fn validate_archive_entry_count(count: usize) -> Result<(), String> {
    if count > MAX_ZIP_ENTRIES {
        return Err(format!(
            "安全拦截：.od 压缩包条目数 ({count}) 超过上限 ({MAX_ZIP_ENTRIES})"
        ));
    }
    Ok(())
}

fn validate_archive_entry_size(name: &str, size: u64, label: &str) -> Result<(), String> {
    if size > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err(format!("安全拦截：.od 条目 {name} {label}超过 20MB 上限"));
    }
    Ok(())
}

fn accumulate_archive_uncompressed_bytes(total: &mut u64, delta: u64) -> Result<(), String> {
    *total = total.saturating_add(delta);
    if *total > MAX_TOTAL_UNCOMPRESSED_BYTES {
        return Err("安全拦截：.od 压缩包总解压大小超过 64MB 上限".to_string());
    }
    Ok(())
}

fn validate_zip_entries_for_write(
    zip_entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
) -> Result<(), String> {
    validate_archive_entry_count(zip_entries.len())?;
    let mut total_uncompressed: u64 = 0;
    for (name, (bytes, _)) in zip_entries {
        validate_zip_entry_path(name)?;
        let size = bytes.len() as u64;
        validate_archive_entry_size(name, size, "未压缩大小")?;
        accumulate_archive_uncompressed_bytes(&mut total_uncompressed, size)?;
    }
    Ok(())
}

fn read_archive_entries_safely<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    filter: impl Fn(&str) -> bool,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let count = archive.len();
    validate_archive_entry_count(count)?;

    let mut entries = BTreeMap::new();
    let mut total_uncompressed: u64 = 0;

    for i in 0..count {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 .od 压缩包条目失败: {e}"))?;
        let name = entry.name().to_string();
        validate_zip_entry_path(&name)?;
        if entry.enclosed_name().is_none() {
            return Err(format!("安全拦截：压缩包路径逃逸检测拦截 ({name})"));
        }
        if entry.is_dir() {
            continue;
        }

        // Pre-check declared header size
        validate_archive_entry_size(&name, entry.size(), "声明解压大小")?;

        if !filter(&name) {
            continue;
        }

        // Streaming bounded read to defeat forged-header zip bombs
        let mut limited = entry.take(MAX_ENTRY_UNCOMPRESSED_BYTES + 1);
        let mut buf = Vec::new();
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 .od 条目 {name} 失败: {e}"))?;

        validate_archive_entry_size(&name, buf.len() as u64, "实际解压大小")?;
        accumulate_archive_uncompressed_bytes(&mut total_uncompressed, buf.len() as u64)?;

        entries.insert(name, buf);
    }

    Ok(entries)
}

// ============================================================================
// Image Sniffing & Asset Helpers
// ============================================================================

fn sniff_image_ext_and_mime(
    bytes: &[u8],
    hint: Option<&str>,
) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some(("bmp", "image/bmp"));
    }
    if let Some(h) = hint {
        let low = h.to_ascii_lowercase();
        let ext = low.rsplit('.').next().unwrap_or(&low);
        return match ext {
            "png" | "image/png" => Some(("png", "image/png")),
            "jpg" | "jpeg" | "image/jpeg" | "image/jpg" => Some(("jpg", "image/jpeg")),
            "gif" | "image/gif" => Some(("gif", "image/gif")),
            "webp" | "image/webp" => Some(("webp", "image/webp")),
            "bmp" | "image/bmp" => Some(("bmp", "image/bmp")),
            _ => None,
        };
    }
    None
}

/// Validates that an `<od-doc>` image asset path is a strict single-segment path
/// matching `^assets/[A-Za-z0-9._-]+$` (excluding `assets/.` and `assets/..`).
pub fn is_strict_single_segment_asset_path(path: &str) -> bool {
    let Some(file_name) = path.strip_prefix("assets/") else {
        return false;
    };
    if file_name.is_empty() || file_name == "." || file_name == ".." {
        return false;
    }
    file_name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Validates `<span color="...">` values aligned with TS `isSafeColorValue`:
/// `#RGB`, `#RRGGBB`, or 3-20 ASCII letter color names.
pub fn is_safe_color_value(raw: &str) -> bool {
    let c = raw.trim();
    if let Some(hex) = c.strip_prefix('#') {
        (hex.len() == 3 || hex.len() == 6) && hex.bytes().all(|b| b.is_ascii_hexdigit())
    } else {
        (3..=20).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphabetic())
    }
}

/// Unified image `src` security policy shared by doc.xml parser, `.od` writer, DOCX compiler,
/// and PDF HTML exporter.
///
/// Permits:
/// - `""` (empty placeholder)
/// - `assets/<filename>` single-segment (`^assets/[A-Za-z0-9._-]+$`, strict write-safe)
/// - Legacy multi-segment `assets/<sub/path>` passing `validate_zip_entry_path` (read-compatible
///   with warning; migrated or cleared on strict write)
/// - Raster `data:image/(png|jpeg|jpg|gif|webp|bmp);base64,...`
/// - `http://` or `https://` (kept as reference, never fetched)
///
/// Rejects local paths, Windows UNC `\\host\share`, `file://`, relative disk paths,
/// `javascript:`, `vbscript:`, `data:image/svg+xml`, `data:image/tiff`, etc.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImageSrcKind {
    Empty,
    Asset(String),
    LegacyAsset(String),
    RasterDataUri(String),
    HttpUrl(String),
}

pub fn classify_safe_img_src(raw: &str) -> Result<ImageSrcKind, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(ImageSrcKind::Empty);
    }
    let lower = trimmed.to_ascii_lowercase();

    if lower.starts_with("http://") || lower.starts_with("https://") {
        if trimmed
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '"'))
        {
            return Err(format!("安全拦截：图片 URL 包含非法字符 ({trimmed})"));
        }
        return Ok(ImageSrcKind::HttpUrl(trimmed.to_string()));
    }

    if lower.starts_with("data:image/") {
        let marker = ";base64,";
        let Some(idx) = lower.find(marker) else {
            return Err("安全拦截：仅允许 base64 编码的栅格 data URI 图片".to_string());
        };
        let subtype = lower["data:image/".len()..idx]
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let payload = &trimmed[idx + marker.len()..];
        let valid_b64 = !payload.trim().is_empty()
            && payload.bytes().all(|b| {
                b.is_ascii_alphanumeric()
                    || matches!(b, b'+' | b'/' | b'=' | b' ' | b'\t' | b'\r' | b'\n')
            });
        if !valid_b64 {
            return Err("安全拦截：data URI 图片包含非法 Base64 载荷".to_string());
        }
        if matches!(subtype, "png" | "jpeg" | "jpg" | "gif" | "webp" | "bmp") {
            return Ok(ImageSrcKind::RasterDataUri(trimmed.to_string()));
        }
        if matches!(subtype, "tiff" | "tif") {
            return Err(format!(
                "检测到不再支持的存量图片格式 data:image/{subtype}，仅支持 PNG/JPEG/GIF/WebP/BMP"
            ));
        }
        return Err(format!("安全拦截：禁止非栅格 data URI 图片 ({subtype})"));
    }

    if trimmed.starts_with("assets/") {
        validate_zip_entry_path(trimmed)?;
        if is_strict_single_segment_asset_path(trimmed) {
            return Ok(ImageSrcKind::Asset(trimmed.to_string()));
        }
        return Ok(ImageSrcKind::LegacyAsset(trimmed.to_string()));
    }

    Err(format!(
        "安全拦截：doc.xml 禁止引用本地/UNC/危险协议图片路径 ({trimmed})"
    ))
}

fn sanitize_img_src(raw: &str, warnings: &mut Vec<String>) -> String {
    match classify_safe_img_src(raw) {
        Ok(ImageSrcKind::Empty) => String::new(),
        Ok(ImageSrcKind::Asset(s))
        | Ok(ImageSrcKind::RasterDataUri(s))
        | Ok(ImageSrcKind::HttpUrl(s)) => s,
        Ok(ImageSrcKind::LegacyAsset(s)) => {
            warnings.push(format!(
                "检测到存量多段资产路径 ({s})，仅读侧兼容；规范写侧要求单段 assets/<filename>"
            ));
            s
        }
        Err(reason) => {
            warnings.push(reason);
            String::new()
        }
    }
}

/// Explicit user-initiated local image ingestion helper (for file-picker / workspace-confined insert).
/// Rejects UNC paths, validates workspace confinement when `workspace_root` is provided,
/// enforces 20MB cap, and strictly verifies raster magic bytes before returning a data URI.
pub fn read_local_image_data_uri(
    image_path: &Path,
    workspace_root: Option<&Path>,
) -> Result<String, String> {
    let raw_str = image_path.to_string_lossy();
    if raw_str.starts_with("\\\\") || raw_str.starts_with("//") {
        return Err("安全拦截：禁止读取网络 UNC 路径图片".to_string());
    }
    let resolved = if image_path.is_absolute() {
        image_path.to_path_buf()
    } else if let Some(root) = workspace_root {
        root.join(image_path)
    } else {
        return Err("安全拦截：相对路径图片必须提供工作区根目录".to_string());
    };
    let canonical = fs::canonicalize(&resolved).map_err(|e| format!("无法访问图片文件: {e}"))?;
    if let Some(root) = workspace_root {
        let canon_root =
            fs::canonicalize(root).map_err(|e| format!("无法访问工作区根目录: {e}"))?;
        if !canonical.starts_with(&canon_root) {
            return Err("安全拦截：禁止读取工作区之外的图片路径".to_string());
        }
    }
    let meta = fs::metadata(&canonical).map_err(|e| format!("读取图片元信息失败: {e}"))?;
    if !meta.is_file() {
        return Err("目标路径不是有效文件".to_string());
    }
    if meta.len() > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err("单张图片大小超过 20MB 限制".to_string());
    }
    let bytes = fs::read(&canonical).map_err(|e| format!("读取图片文件失败: {e}"))?;
    let (_, mime) = sniff_image_ext_and_mime(&bytes, None)
        .ok_or_else(|| "仅支持 PNG / JPEG / GIF / WebP / BMP 栅格图片".to_string())?;
    Ok(format!("data:{};base64,{}", mime, STANDARD.encode(&bytes)))
}

pub(crate) fn asset_bytes_to_data_uri(name: &str, bytes: &[u8]) -> String {
    let (_, mime) = sniff_image_ext_and_mime(bytes, Some(name)).unwrap_or(("png", "image/png"));
    format!("data:{};base64,{}", mime, STANDARD.encode(bytes))
}

fn decode_data_uri_image(src: &str) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    let lower = src.to_ascii_lowercase();
    let marker = ";base64,";
    let idx = lower
        .find(marker)
        .ok_or_else(|| "仅支持 base64 编码的 data URI 图片".to_string())?;
    let subtype = lower["data:image/".len()..idx]
        .split(';')
        .next()
        .unwrap_or("")
        .trim();
    let payload: String = src[idx + marker.len()..]
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let bytes = STANDARD
        .decode(payload)
        .map_err(|e| format!("图片 Base64 解码失败: {e}"))?;
    if (bytes.len() as u64) > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err("单张图片大小超过 20MB 限制".to_string());
    }
    let (ext, mime) = sniff_image_ext_and_mime(&bytes, Some(subtype))
        .ok_or_else(|| format!("不支持的 data URI 图片格式: {subtype}"))?;
    Ok((bytes, ext, mime))
}

fn decode_fallback_asset_bytes(asset_key: &str, raw: &str) -> Result<Vec<u8>, String> {
    if !asset_key.starts_with("assets/") {
        return Err(format!("非法缓存资源键: {asset_key}"));
    }
    validate_zip_entry_path(asset_key)?;

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("缓存资源 {asset_key} 内容为空"));
    }

    let bytes = if trimmed.to_ascii_lowercase().starts_with("data:") {
        match classify_safe_img_src(trimmed)? {
            ImageSrcKind::RasterDataUri(uri) => decode_data_uri_image(&uri)?.0,
            _ => {
                return Err(format!("缓存资源 {asset_key} 不是合法的栅格 data URI 图片"));
            }
        }
    } else {
        let payload: String = trimmed
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        let decoded = STANDARD
            .decode(payload)
            .map_err(|e| format!("缓存资源 {asset_key} Base64 解码失败: {e}"))?;
        if (decoded.len() as u64) > MAX_ENTRY_UNCOMPRESSED_BYTES {
            return Err(format!("缓存资源 {asset_key} 大小超过 20MB 限制"));
        }
        decoded
    };

    if bytes.is_empty() {
        return Err(format!("缓存资源 {asset_key} 解码结果为空"));
    }
    if sniff_image_ext_and_mime(&bytes, None).is_none() {
        return Err(format!(
            "缓存资源 {asset_key} 不是有效的 PNG / JPEG / GIF / WebP / BMP 图片数据"
        ));
    }

    Ok(bytes)
}

// ============================================================================
// Restricted XHTML (`doc.xml`) Serializer
// ============================================================================

fn serialize_runs_xml(runs: &[TextRun]) -> String {
    let mut out = String::new();
    for run in runs {
        if run.text.is_empty()
            && run.bold != Some(true)
            && run.italic != Some(true)
            && run.underline != Some(true)
            && run.code != Some(true)
            && run.color.is_none()
        {
            continue;
        }
        let mut s = escape_xml_text_with_br(&run.text);
        if let Some(color) = run
            .color
            .as_deref()
            .map(str::trim)
            .filter(|c| is_safe_color_value(c))
        {
            s = format!("<span color=\"{}\">{}</span>", escape_xml_attr(color), s);
        }
        if run.code == Some(true) {
            s = format!("<code>{}</code>", s);
        }
        if run.underline == Some(true) {
            s = format!("<u>{}</u>", s);
        }
        if run.italic == Some(true) {
            s = format!("<i>{}</i>", s);
        }
        if run.bold == Some(true) {
            s = format!("<b>{}</b>", s);
        }
        out.push_str(&s);
    }
    out
}

pub fn blocks_to_od_xml(blocks: &[DocBlock]) -> String {
    let mut out = String::with_capacity(blocks.len() * 128 + 64);
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<od-doc version=\"1\">\n");

    for block in blocks {
        match block {
            DocBlock::Title { text, .. } => {
                out.push_str(&format!(
                    "  <od-title>{}</od-title>\n",
                    escape_xml_text(text)
                ));
            }
            DocBlock::Subtitle { text, .. } => {
                out.push_str(&format!(
                    "  <od-subtitle>{}</od-subtitle>\n",
                    escape_xml_text(text)
                ));
            }
            DocBlock::Heading {
                level,
                text,
                num_prefix,
                numbered,
                ..
            } => {
                let lvl = (*level).clamp(1, 4);
                let num_attr = match *numbered {
                    Some(true) => " numbered=\"true\"",
                    Some(false) => " numbered=\"false\"",
                    None => "",
                };
                out.push_str(&format!("  <h{}{}>", lvl, num_attr));
                if let Some(prefix) = num_prefix.as_deref().filter(|p| !p.trim().is_empty()) {
                    out.push_str(&format!("<num>{}</num>", escape_xml_text(prefix)));
                }
                out.push_str(&escape_xml_text(text));
                out.push_str(&format!("</h{}>\n", lvl));
            }
            DocBlock::Paragraph {
                runs,
                indent,
                align,
                ..
            } => {
                out.push_str("  <p");
                if let Some(a) = align.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" align=\"{}\"", escape_xml_attr(a)));
                }
                if let Some(ind) = indent {
                    out.push_str(&format!(
                        " indent=\"{}\"",
                        if *ind { "true" } else { "false" }
                    ));
                }
                out.push('>');
                out.push_str(&serialize_runs_xml(runs));
                out.push_str("</p>\n");
            }
            DocBlock::List { ordered, items, .. } => {
                let tag = if *ordered { "ol" } else { "ul" };
                out.push_str(&format!("  <{}>\n", tag));
                for item in items {
                    out.push_str("    <li>");
                    out.push_str(&serialize_runs_xml(item));
                    out.push_str("</li>\n");
                }
                out.push_str(&format!("  </{}>\n", tag));
            }
            DocBlock::Quote {
                title,
                text,
                variant,
                ..
            } => {
                out.push_str("  <blockquote");
                if let Some(v) = variant.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-variant=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(t) = title.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-title=\"{}\"", escape_xml_attr(t)));
                }
                out.push('>');
                out.push_str(&escape_xml_text_with_br(text));
                out.push_str("</blockquote>\n");
            }
            DocBlock::CodeBlock { language, code, .. } => {
                out.push_str("  <pre");
                if let Some(lang) = language.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-lang=\"{}\"", escape_xml_attr(lang)));
                }
                out.push_str("><code><![CDATA[");
                out.push_str(&escape_cdata_content(code));
                out.push_str("]]></code></pre>\n");
            }
            DocBlock::Table {
                caption,
                headers,
                rows,
                col_widths,
                col_aligns,
                header_runs,
                row_runs,
                ..
            } => {
                out.push_str("  <table");
                if let Some(widths) = col_widths.as_ref().filter(|w| !w.is_empty()) {
                    let s: Vec<String> = widths.iter().map(|w| format_clean_f64(*w)).collect();
                    out.push_str(&format!(
                        " data-col-widths=\"{}\"",
                        escape_xml_attr(&s.join(","))
                    ));
                }
                if let Some(aligns) = col_aligns.as_ref().filter(|a| !a.is_empty()) {
                    out.push_str(&format!(
                        " data-col-aligns=\"{}\"",
                        escape_xml_attr(&aligns.join(","))
                    ));
                }
                out.push_str(">\n");
                if let Some(cap) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(
                        "    <caption>{}</caption>\n",
                        escape_xml_text(cap)
                    ));
                }

                let header_cols = headers
                    .len()
                    .max(header_runs.as_ref().map(|h| h.len()).unwrap_or(0));
                if header_cols > 0 {
                    out.push_str("    <thead>\n      <tr>");
                    for c in 0..header_cols {
                        let cell_xml = header_runs
                            .as_ref()
                            .and_then(|hr| hr.get(c))
                            .filter(|r| !r.is_empty())
                            .map(|r| serialize_runs_xml(r))
                            .unwrap_or_else(|| {
                                escape_xml_text_with_br(
                                    headers.get(c).map(String::as_str).unwrap_or(""),
                                )
                            });
                        out.push_str(&format!("<th>{}</th>", cell_xml));
                    }
                    out.push_str("</tr>\n    </thead>\n");
                }

                let row_count = rows
                    .len()
                    .max(row_runs.as_ref().map(|rr| rr.len()).unwrap_or(0));
                out.push_str("    <tbody>\n");
                for r in 0..row_count {
                    let cols = rows
                        .get(r)
                        .map(|row| row.len())
                        .unwrap_or(0)
                        .max(
                            row_runs
                                .as_ref()
                                .and_then(|rr| rr.get(r))
                                .map(|row| row.len())
                                .unwrap_or(0),
                        )
                        .max(header_cols);
                    out.push_str("      <tr>");
                    for c in 0..cols {
                        let cell_xml = row_runs
                            .as_ref()
                            .and_then(|rr| rr.get(r))
                            .and_then(|row| row.get(c))
                            .filter(|runs| !runs.is_empty())
                            .map(|runs| serialize_runs_xml(runs))
                            .unwrap_or_else(|| {
                                escape_xml_text_with_br(
                                    rows.get(r)
                                        .and_then(|row| row.get(c))
                                        .map(String::as_str)
                                        .unwrap_or(""),
                                )
                            });
                        out.push_str(&format!("<td>{}</td>", cell_xml));
                    }
                    out.push_str("</tr>\n");
                }
                out.push_str("    </tbody>\n  </table>\n");
            }
            DocBlock::Image {
                src,
                alt,
                caption,
                width_mm,
                align,
                ..
            } => {
                out.push_str("  <figure");
                if let Some(a) = align.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-align=\"{}\"", escape_xml_attr(a)));
                }
                if let Some(w) = width_mm.filter(|w| w.is_finite() && *w > 0.0) {
                    out.push_str(&format!(" data-width-mm=\"{}\"", format_clean_f64(w)));
                }
                let safe_src = match classify_safe_img_src(src) {
                    Ok(ImageSrcKind::Asset(s))
                    | Ok(ImageSrcKind::RasterDataUri(s))
                    | Ok(ImageSrcKind::HttpUrl(s)) => s,
                    Ok(ImageSrcKind::Empty) | Ok(ImageSrcKind::LegacyAsset(_)) | Err(_) => {
                        String::new()
                    }
                };
                out.push_str("><img src=\"");
                out.push_str(&escape_xml_attr(&safe_src));
                out.push('"');
                if let Some(alt_s) = alt.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" alt=\"{}\"", escape_xml_attr(alt_s)));
                }
                out.push_str(" />");
                if let Some(cap) = caption.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(
                        "<figcaption>{}</figcaption>",
                        escape_xml_text(cap)
                    ));
                }
                out.push_str("</figure>\n");
            }
            DocBlock::Toc {
                title, max_level, ..
            } => {
                out.push_str("  <od-toc");
                if let Some(t) = title.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" title=\"{}\"", escape_xml_attr(t)));
                }
                if let Some(ml) = max_level {
                    out.push_str(&format!(" max-level=\"{}\"", (*ml).clamp(1, 4)));
                }
                out.push_str(" />\n");
            }
            DocBlock::SectionBreak {
                break_type,
                orientation,
                page_number_style,
                page_number_start,
                different_first_page,
                header_text,
                footer_text,
                label,
                ..
            } => {
                out.push_str("  <od-section-break");
                if let Some(v) = break_type.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" break-type=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = orientation.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" orientation=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = page_number_style
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                {
                    out.push_str(&format!(" page-number-style=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = page_number_start {
                    out.push_str(&format!(" page-number-start=\"{}\"", v));
                }
                if let Some(v) = different_first_page {
                    out.push_str(&format!(
                        " different-first-page=\"{}\"",
                        if *v { "true" } else { "false" }
                    ));
                }
                if let Some(v) = header_text.as_deref() {
                    out.push_str(&format!(" header-text=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = footer_text.as_deref() {
                    out.push_str(&format!(" footer-text=\"{}\"", escape_xml_attr(v)));
                }
                if let Some(v) = label.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" label=\"{}\"", escape_xml_attr(v)));
                }
                out.push_str(" />\n");
            }
            DocBlock::Divider { style, .. } => {
                out.push_str("  <hr");
                if let Some(st) = style.as_deref().filter(|s| !s.trim().is_empty()) {
                    out.push_str(&format!(" data-style=\"{}\"", escape_xml_attr(st)));
                }
                out.push_str(" />\n");
            }
            DocBlock::PageBreak { .. } => {
                out.push_str("  <od-page-break />\n");
            }
        }
    }

    out.push_str("</od-doc>\n");
    out
}

// ============================================================================
// Restricted XHTML (`doc.xml`) Parser
// ============================================================================

#[derive(Default)]
struct InlineRunBuilder {
    bold: usize,
    italic: usize,
    underline: usize,
    code: usize,
    colors: Vec<Option<String>>,
    runs: Vec<TextRun>,
}

impl InlineRunBuilder {
    fn reset(&mut self) {
        self.bold = 0;
        self.italic = 0;
        self.underline = 0;
        self.code = 0;
        self.colors.clear();
        self.runs.clear();
    }

    fn current_color(&self) -> Option<String> {
        self.colors.iter().rev().find_map(|c| c.clone())
    }

    fn push_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let bold = if self.bold > 0 { Some(true) } else { None };
        let italic = if self.italic > 0 { Some(true) } else { None };
        let underline = if self.underline > 0 { Some(true) } else { None };
        let code = if self.code > 0 { Some(true) } else { None };
        let color = self.current_color();

        if let Some(last) = self.runs.last_mut() {
            if last.bold == bold
                && last.italic == italic
                && last.underline == underline
                && last.code == code
                && last.color == color
            {
                last.text.push_str(text);
                return;
            }
        }
        self.runs.push(TextRun {
            text: text.to_string(),
            bold,
            italic,
            underline,
            code,
            color,
        });
    }

    fn enter_inline(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        warnings: &mut Vec<String>,
    ) {
        match tag {
            "b" | "strong" => self.bold += 1,
            "i" | "em" => self.italic += 1,
            "u" => self.underline += 1,
            "code" => self.code += 1,
            "span" => {
                let col = match attrs.get("color") {
                    Some(raw) => {
                        let trimmed = raw.trim();
                        if is_safe_color_value(trimmed) {
                            Some(trimmed.to_string())
                        } else {
                            warnings.push(format!(
                                "已剥离不合法颜色值 color=\"{trimmed}\" (元素 <span>)"
                            ));
                            None
                        }
                    }
                    None => None,
                };
                self.colors.push(col);
            }
            "br" => self.push_text("\n"),
            "font" | "center" | "big" | "small" | "strike" | "s" | "mark" => {
                warnings.push(format!("已剥离禁用样式标签 <{tag}>"));
            }
            _ => {}
        }
    }

    fn leave_inline(&mut self, tag: &str) {
        match tag {
            "b" | "strong" => self.bold = self.bold.saturating_sub(1),
            "i" | "em" => self.italic = self.italic.saturating_sub(1),
            "u" => self.underline = self.underline.saturating_sub(1),
            "code" => self.code = self.code.saturating_sub(1),
            "span" => {
                self.colors.pop();
            }
            _ => {}
        }
    }

    fn take_runs(&mut self) -> Vec<TextRun> {
        let out = std::mem::take(&mut self.runs);
        self.reset();
        out
    }
}

fn has_rich_runs(runs: &[TextRun]) -> bool {
    runs.len() > 1
        || runs.iter().any(|r| {
            r.bold == Some(true)
                || r.italic == Some(true)
                || r.underline == Some(true)
                || r.code == Some(true)
                || r.color.is_some()
        })
}

fn runs_plain_text(runs: &[TextRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}

fn read_attrs(
    e: &BytesStart<'_>,
    tag: &str,
    warnings: &mut Vec<String>,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for attr in e.attributes().flatten() {
        let key = String::from_utf8_lossy(attr.key.as_ref()).to_string();
        let val = attr
            .unescape_value()
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).to_string());
        let is_forbidden = match key.as_str() {
            "style" | "class" | "font" | "face" | "size" | "bgcolor" | "background" | "border"
            | "cellpadding" | "cellspacing" | "valign" | "width" | "height" => true,
            "color" => tag != "span",
            "align" => tag != "p",
            _ => false,
        };
        if is_forbidden {
            warnings.push(format!("已剥离禁用样式属性 {key} (元素 <{tag}>)"));
            continue;
        }
        map.insert(key, val);
    }
    map
}

fn prescan_declared_block_ids(cleaned_xml: &str) -> HashSet<String> {
    let mut reserved = HashSet::new();
    let mut reader = Reader::from_str(cleaned_xml);
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut depth: usize = 0;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                if depth == 1 {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"id" {
                            let val = attr
                                .unescape_value()
                                .map(|c| c.into_owned())
                                .unwrap_or_else(|_| {
                                    String::from_utf8_lossy(&attr.value).to_string()
                                });
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                reserved.insert(trimmed.to_string());
                            }
                        }
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if depth == 1 {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"id" {
                            let val = attr
                                .unescape_value()
                                .map(|c| c.into_owned())
                                .unwrap_or_else(|_| {
                                    String::from_utf8_lossy(&attr.value).to_string()
                                });
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                reserved.insert(trimmed.to_string());
                            }
                        }
                    }
                }
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    reserved
}

/// Two-pass block ID allocator aligned 100% with TS `odXmlCodec.ts`:
/// Pass 1 reserves all declared top-level block IDs so an earlier id-less block
/// never steals an ID belonging to a later block; counters are independent per prefix.
fn alloc_block_id(
    raw_id: Option<&str>,
    prefix: &'static str,
    reserved_ids: &HashSet<String>,
    assigned_ids: &mut HashSet<String>,
    prefix_counters: &mut HashMap<&'static str, usize>,
    warnings: &mut Vec<String>,
) -> String {
    if let Some(id) = raw_id.map(str::trim).filter(|s| !s.is_empty()) {
        if assigned_ids.insert(id.to_string()) {
            return id.to_string();
        }
        warnings.push(format!("检测到重复块 ID \"{id}\"，已自动重新分配"));
    }
    let counter = prefix_counters.entry(prefix).or_insert(0);
    loop {
        *counter += 1;
        let cand = format!("{prefix}{}", *counter);
        if !reserved_ids.contains(&cand) && assigned_ids.insert(cand.clone()) {
            return cand;
        }
    }
}

enum ActiveBlock {
    Title {
        id: String,
        text: String,
    },
    Subtitle {
        id: String,
        text: String,
    },
    Heading {
        id: String,
        level: u8,
        numbered: Option<bool>,
        in_num: bool,
        num_prefix: Option<String>,
        text: String,
    },
    Paragraph {
        id: String,
        indent: Option<bool>,
        align: Option<String>,
        inline: InlineRunBuilder,
    },
    List {
        id: String,
        ordered: bool,
        in_li: bool,
        inline: InlineRunBuilder,
        items: Vec<Vec<TextRun>>,
    },
    Quote {
        id: String,
        title: Option<String>,
        variant: Option<String>,
        text: String,
        seen_para: bool,
    },
    CodeBlock {
        id: String,
        language: Option<String>,
        in_code: bool,
        code: String,
    },
    Table {
        id: String,
        caption: Option<String>,
        in_caption: bool,
        caption_buf: String,
        col_widths: Option<Vec<f64>>,
        col_aligns: Option<Vec<String>>,
        in_thead: bool,
        in_tbody: bool,
        in_tr: bool,
        row_has_th: bool,
        cur_cell_kind: Option<bool>, // Some(true) = th, Some(false) = td
        inline: InlineRunBuilder,
        cur_row_cells: Vec<Vec<TextRun>>,
        header_cells: Vec<Vec<TextRun>>,
        body_rows: Vec<Vec<Vec<TextRun>>>,
    },
    Figure {
        id: String,
        align: Option<String>,
        width_mm: Option<f64>,
        src: String,
        alt: Option<String>,
        in_figcaption: bool,
        caption_buf: String,
    },
}

pub fn od_xml_to_blocks(xml: &str) -> Result<(Vec<DocBlock>, Vec<String>), String> {
    let cleaned = sanitize_loose_ampersands(xml.trim_start_matches('\u{feff}'));
    let reserved_ids = prescan_declared_block_ids(&cleaned);
    let mut reader = Reader::from_str(&cleaned);
    reader.config_mut().trim_text(false);

    let mut buf = Vec::new();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut assigned_ids: HashSet<String> = HashSet::new();
    let mut prefix_counters: HashMap<&'static str, usize> = HashMap::new();

    let mut seen_root = false;
    let mut closed_root = false;
    let mut active: Option<ActiveBlock> = None;

    let finalize_block = |blk: ActiveBlock, blocks: &mut Vec<DocBlock>| match blk {
        ActiveBlock::Title { id, text } => blocks.push(DocBlock::Title { id, text }),
        ActiveBlock::Subtitle { id, text } => blocks.push(DocBlock::Subtitle { id, text }),
        ActiveBlock::Heading {
            id,
            level,
            numbered,
            num_prefix,
            text,
            ..
        } => blocks.push(DocBlock::Heading {
            id,
            level,
            text,
            num_prefix: num_prefix.filter(|s| !s.trim().is_empty()),
            numbered,
        }),
        ActiveBlock::Paragraph {
            id,
            indent,
            align,
            mut inline,
        } => blocks.push(DocBlock::Paragraph {
            id,
            runs: inline.take_runs(),
            indent,
            align,
        }),
        ActiveBlock::List {
            id, ordered, items, ..
        } => blocks.push(DocBlock::List { id, ordered, items }),
        ActiveBlock::Quote {
            id,
            title,
            variant,
            text,
            ..
        } => blocks.push(DocBlock::Quote {
            id,
            title,
            text,
            variant,
        }),
        ActiveBlock::CodeBlock {
            id, language, code, ..
        } => blocks.push(DocBlock::CodeBlock { id, language, code }),
        ActiveBlock::Table {
            id,
            caption,
            col_widths,
            col_aligns,
            header_cells,
            body_rows,
            ..
        } => {
            let headers: Vec<String> = header_cells.iter().map(|r| runs_plain_text(r)).collect();
            let header_has_rich = header_cells.iter().any(|r| has_rich_runs(r));
            let header_runs = if header_has_rich {
                Some(header_cells)
            } else {
                None
            };

            let rows: Vec<Vec<String>> = body_rows
                .iter()
                .map(|row| row.iter().map(|c| runs_plain_text(c)).collect())
                .collect();
            let body_has_rich = body_rows
                .iter()
                .any(|row| row.iter().any(|c| has_rich_runs(c)));
            let row_runs = if body_has_rich { Some(body_rows) } else { None };

            blocks.push(DocBlock::Table {
                id,
                caption: caption.filter(|s| !s.trim().is_empty()),
                headers,
                rows,
                col_widths,
                col_aligns,
                header_runs,
                row_runs,
            });
        }
        ActiveBlock::Figure {
            id,
            align,
            width_mm,
            src,
            alt,
            caption_buf,
            ..
        } => blocks.push(DocBlock::Image {
            id,
            src,
            alt: alt.filter(|s| !s.trim().is_empty()),
            caption: if caption_buf.trim().is_empty() {
                None
            } else {
                Some(caption_buf)
            },
            width_mm,
            align,
        }),
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let attrs = read_attrs(e, &tag, &mut warnings);

                if !seen_root {
                    if tag == "od-doc" {
                        seen_root = true;
                        buf.clear();
                        continue;
                    } else {
                        return Err(format!("doc.xml 根元素必须为 <od-doc>，实际为 <{tag}>"));
                    }
                }

                if let Some(ref mut blk) = active {
                    match blk {
                        ActiveBlock::Heading { in_num, .. } => {
                            if tag == "num" {
                                *in_num = true;
                            }
                        }
                        ActiveBlock::Paragraph { inline, .. } => {
                            inline.enter_inline(&tag, &attrs, &mut warnings);
                        }
                        ActiveBlock::List { in_li, inline, .. } => {
                            if tag == "li" {
                                *in_li = true;
                                inline.reset();
                            } else if *in_li {
                                inline.enter_inline(&tag, &attrs, &mut warnings);
                            }
                        }
                        ActiveBlock::Quote {
                            text, seen_para, ..
                        } => {
                            if tag == "p" {
                                if *seen_para {
                                    text.push('\n');
                                }
                                *seen_para = true;
                            } else if tag == "br" {
                                text.push('\n');
                            }
                        }
                        ActiveBlock::CodeBlock { in_code, .. } => {
                            if tag == "code" {
                                *in_code = true;
                            }
                        }
                        ActiveBlock::Table {
                            in_caption,
                            caption_buf,
                            in_thead,
                            in_tbody,
                            in_tr,
                            row_has_th,
                            cur_cell_kind,
                            inline,
                            cur_row_cells,
                            ..
                        } => match tag.as_str() {
                            "caption" => {
                                *in_caption = true;
                                caption_buf.clear();
                            }
                            "thead" => *in_thead = true,
                            "tbody" => *in_tbody = true,
                            "tr" => {
                                *in_tr = true;
                                *row_has_th = false;
                                cur_row_cells.clear();
                            }
                            "th" if *in_tr => {
                                *row_has_th = true;
                                *cur_cell_kind = Some(true);
                                inline.reset();
                            }
                            "td" if *in_tr => {
                                *cur_cell_kind = Some(false);
                                inline.reset();
                            }
                            _ if cur_cell_kind.is_some() => {
                                inline.enter_inline(&tag, &attrs, &mut warnings);
                            }
                            _ => {}
                        },
                        ActiveBlock::Figure {
                            src,
                            alt,
                            in_figcaption,
                            caption_buf,
                            ..
                        } => match tag.as_str() {
                            "img" => {
                                if let Some(s) = attrs.get("src") {
                                    *src = sanitize_img_src(s, &mut warnings);
                                }
                                if let Some(a) = attrs.get("alt") {
                                    *alt = Some(a.clone());
                                }
                            }
                            "figcaption" => {
                                *in_figcaption = true;
                                caption_buf.clear();
                            }
                            _ => {}
                        },
                        _ => {}
                    }
                } else {
                    match tag.as_str() {
                        "od-title" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "ttl",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            active = Some(ActiveBlock::Title {
                                id,
                                text: String::new(),
                            });
                        }
                        "od-subtitle" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "sub",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            active = Some(ActiveBlock::Subtitle {
                                id,
                                text: String::new(),
                            });
                        }
                        "h1" | "h2" | "h3" | "h4" => {
                            let level = tag.as_bytes()[1] - b'0';
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "s",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            let numbered = attrs.get("numbered").and_then(|v| match v.as_str() {
                                "false" => Some(false),
                                "true" => Some(true),
                                _ => None,
                            });
                            active = Some(ActiveBlock::Heading {
                                id,
                                level,
                                numbered,
                                in_num: false,
                                num_prefix: None,
                                text: String::new(),
                            });
                        }
                        "p" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "p",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            let align =
                                attrs.get("align").cloned().filter(|s| !s.trim().is_empty());
                            let indent = attrs.get("indent").and_then(|v| match v.as_str() {
                                "true" => Some(true),
                                "false" => Some(false),
                                _ => None,
                            });
                            active = Some(ActiveBlock::Paragraph {
                                id,
                                indent,
                                align,
                                inline: InlineRunBuilder::default(),
                            });
                        }
                        "ul" | "ol" => {
                            let ordered = tag == "ol";
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "l",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            active = Some(ActiveBlock::List {
                                id,
                                ordered,
                                in_li: false,
                                inline: InlineRunBuilder::default(),
                                items: Vec::new(),
                            });
                        }
                        "blockquote" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "q",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            active = Some(ActiveBlock::Quote {
                                id,
                                title: attrs
                                    .get("data-title")
                                    .cloned()
                                    .filter(|s| !s.trim().is_empty()),
                                variant: attrs
                                    .get("data-variant")
                                    .cloned()
                                    .filter(|s| !s.trim().is_empty()),
                                text: String::new(),
                                seen_para: false,
                            });
                        }
                        "pre" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "c",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            active = Some(ActiveBlock::CodeBlock {
                                id,
                                language: attrs
                                    .get("data-lang")
                                    .cloned()
                                    .filter(|s| !s.trim().is_empty()),
                                in_code: false,
                                code: String::new(),
                            });
                        }
                        "table" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "t",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            let col_widths = attrs.get("data-col-widths").and_then(|s| {
                                let nums: Vec<f64> = s
                                    .split(',')
                                    .filter_map(|part| part.trim().parse::<f64>().ok())
                                    .filter(|v| v.is_finite() && *v > 0.0)
                                    .collect();
                                if nums.is_empty() {
                                    None
                                } else {
                                    Some(nums)
                                }
                            });
                            let col_aligns = attrs.get("data-col-aligns").and_then(|s| {
                                let items: Vec<String> = s
                                    .split(',')
                                    .map(|part| part.trim().to_string())
                                    .filter(|part| !part.is_empty())
                                    .collect();
                                if items.is_empty() {
                                    None
                                } else {
                                    Some(items)
                                }
                            });
                            active = Some(ActiveBlock::Table {
                                id,
                                caption: None,
                                in_caption: false,
                                caption_buf: String::new(),
                                col_widths,
                                col_aligns,
                                in_thead: false,
                                in_tbody: false,
                                in_tr: false,
                                row_has_th: false,
                                cur_cell_kind: None,
                                inline: InlineRunBuilder::default(),
                                cur_row_cells: Vec::new(),
                                header_cells: Vec::new(),
                                body_rows: Vec::new(),
                            });
                        }
                        "figure" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "img",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            let align = attrs
                                .get("data-align")
                                .cloned()
                                .filter(|s| !s.trim().is_empty());
                            let width_mm = attrs
                                .get("data-width-mm")
                                .and_then(|s| s.trim().parse::<f64>().ok())
                                .filter(|w| w.is_finite() && *w > 0.0);
                            active = Some(ActiveBlock::Figure {
                                id,
                                align,
                                width_mm,
                                src: String::new(),
                                alt: None,
                                in_figcaption: false,
                                caption_buf: String::new(),
                            });
                        }
                        "od-toc" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "toc",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::Toc {
                                id,
                                title: attrs.get("title").cloned().filter(|s| !s.trim().is_empty()),
                                max_level: attrs
                                    .get("max-level")
                                    .and_then(|v| v.parse::<u8>().ok())
                                    .map(|v| v.clamp(1, 4)),
                            });
                        }
                        "od-section-break" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "sb",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(parse_section_break(id, &attrs));
                        }
                        "hr" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "hr",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::Divider {
                                id,
                                style: attrs
                                    .get("data-style")
                                    .cloned()
                                    .filter(|s| !s.trim().is_empty()),
                            });
                        }
                        "od-page-break" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "pb",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::PageBreak { id });
                        }
                        other => {
                            warnings.push(format!("忽略未识别的块级元素 <{other}>"));
                        }
                    }
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let attrs = read_attrs(e, &tag, &mut warnings);

                if !seen_root {
                    if tag == "od-doc" {
                        seen_root = true;
                        closed_root = true;
                        buf.clear();
                        continue;
                    } else {
                        return Err(format!("doc.xml 根元素必须为 <od-doc>，实际为 <{tag}/>"));
                    }
                }

                if let Some(ref mut blk) = active {
                    match blk {
                        ActiveBlock::Paragraph { inline, .. } => {
                            if tag == "br" {
                                inline.push_text("\n");
                            }
                        }
                        ActiveBlock::List {
                            in_li,
                            inline,
                            items,
                            ..
                        } => {
                            if tag == "li" {
                                items.push(Vec::new());
                            } else if *in_li && tag == "br" {
                                inline.push_text("\n");
                            }
                        }
                        ActiveBlock::Quote { text, .. } => {
                            if tag == "br" {
                                text.push('\n');
                            }
                        }
                        ActiveBlock::Table {
                            in_tr,
                            row_has_th,
                            cur_cell_kind,
                            inline,
                            cur_row_cells,
                            ..
                        } => {
                            if *in_tr && (tag == "th" || tag == "td") {
                                if tag == "th" {
                                    *row_has_th = true;
                                }
                                cur_row_cells.push(Vec::new());
                            } else if cur_cell_kind.is_some() && tag == "br" {
                                inline.push_text("\n");
                            }
                        }
                        ActiveBlock::Figure { src, alt, .. } => {
                            if tag == "img" {
                                if let Some(s) = attrs.get("src") {
                                    *src = sanitize_img_src(s, &mut warnings);
                                }
                                if let Some(a) = attrs.get("alt") {
                                    *alt = Some(a.clone());
                                }
                            }
                        }
                        _ => {}
                    }
                } else {
                    match tag.as_str() {
                        "od-toc" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "toc",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::Toc {
                                id,
                                title: attrs.get("title").cloned().filter(|s| !s.trim().is_empty()),
                                max_level: attrs
                                    .get("max-level")
                                    .and_then(|v| v.parse::<u8>().ok())
                                    .map(|v| v.clamp(1, 4)),
                            });
                        }
                        "od-section-break" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "sb",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(parse_section_break(id, &attrs));
                        }
                        "hr" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "hr",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::Divider {
                                id,
                                style: attrs
                                    .get("data-style")
                                    .cloned()
                                    .filter(|s| !s.trim().is_empty()),
                            });
                        }
                        "od-page-break" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "pb",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::PageBreak { id });
                        }
                        "p" => {
                            let id = alloc_block_id(
                                attrs.get("id").map(String::as_str),
                                "p",
                                &reserved_ids,
                                &mut assigned_ids,
                                &mut prefix_counters,
                                &mut warnings,
                            );
                            blocks.push(DocBlock::Paragraph {
                                id,
                                runs: Vec::new(),
                                indent: attrs.get("indent").and_then(|v| match v.as_str() {
                                    "true" => Some(true),
                                    "false" => Some(false),
                                    _ => None,
                                }),
                                align: attrs.get("align").cloned().filter(|s| !s.trim().is_empty()),
                            });
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Text(ref e)) => {
                let txt = e
                    .unescape()
                    .map_err(|err| format!("解析 doc.xml 文本实体失败: {err}"))?;
                if let Some(ref mut blk) = active {
                    match blk {
                        ActiveBlock::Title { text, .. } | ActiveBlock::Subtitle { text, .. } => {
                            text.push_str(&txt);
                        }
                        ActiveBlock::Heading {
                            in_num,
                            num_prefix,
                            text,
                            ..
                        } => {
                            if *in_num {
                                num_prefix.get_or_insert_with(String::new).push_str(&txt);
                            } else {
                                text.push_str(&txt);
                            }
                        }
                        ActiveBlock::Paragraph { inline, .. } => {
                            inline.push_text(&txt);
                        }
                        ActiveBlock::List { in_li, inline, .. } => {
                            if *in_li {
                                inline.push_text(&txt);
                            }
                        }
                        ActiveBlock::Quote { text, .. } => {
                            text.push_str(&txt);
                        }
                        ActiveBlock::CodeBlock { in_code, code, .. } => {
                            if *in_code {
                                code.push_str(&txt);
                            }
                        }
                        ActiveBlock::Table {
                            in_caption,
                            caption_buf,
                            cur_cell_kind,
                            inline,
                            ..
                        } => {
                            if *in_caption {
                                caption_buf.push_str(&txt);
                            } else if cur_cell_kind.is_some() {
                                inline.push_text(&txt);
                            }
                        }
                        ActiveBlock::Figure {
                            in_figcaption,
                            caption_buf,
                            ..
                        } => {
                            if *in_figcaption {
                                caption_buf.push_str(&txt);
                            }
                        }
                    }
                }
            }
            Ok(Event::CData(ref e)) => {
                let txt = String::from_utf8_lossy(e.as_ref()).to_string();
                if let Some(ref mut blk) = active {
                    match blk {
                        ActiveBlock::CodeBlock { code, .. } => code.push_str(&txt),
                        ActiveBlock::Paragraph { inline, .. } => inline.push_text(&txt),
                        ActiveBlock::Quote { text, .. } => text.push_str(&txt),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let mut should_close_active = false;

                if let Some(ref mut blk) = active {
                    match blk {
                        ActiveBlock::Title { .. } => {
                            if tag == "od-title" {
                                should_close_active = true;
                            }
                        }
                        ActiveBlock::Subtitle { .. } => {
                            if tag == "od-subtitle" {
                                should_close_active = true;
                            }
                        }
                        ActiveBlock::Heading { level, in_num, .. } => {
                            if tag == "num" {
                                *in_num = false;
                            } else if tag == format!("h{}", level) {
                                should_close_active = true;
                            }
                        }
                        ActiveBlock::Paragraph { inline, .. } => {
                            if tag == "p" {
                                should_close_active = true;
                            } else {
                                inline.leave_inline(&tag);
                            }
                        }
                        ActiveBlock::List {
                            ordered,
                            in_li,
                            inline,
                            items,
                            ..
                        } => {
                            if tag == "li" {
                                *in_li = false;
                                items.push(inline.take_runs());
                            } else if (*ordered && tag == "ol") || (!*ordered && tag == "ul") {
                                should_close_active = true;
                            } else if *in_li {
                                inline.leave_inline(&tag);
                            }
                        }
                        ActiveBlock::Quote { .. } => {
                            if tag == "blockquote" {
                                should_close_active = true;
                            }
                        }
                        ActiveBlock::CodeBlock { in_code, .. } => {
                            if tag == "code" {
                                *in_code = false;
                            } else if tag == "pre" {
                                should_close_active = true;
                            }
                        }
                        ActiveBlock::Table {
                            caption,
                            in_caption,
                            caption_buf,
                            in_thead,
                            in_tbody,
                            in_tr,
                            row_has_th,
                            cur_cell_kind,
                            inline,
                            cur_row_cells,
                            header_cells,
                            body_rows,
                            ..
                        } => match tag.as_str() {
                            "caption" => {
                                *in_caption = false;
                                *caption = Some(std::mem::take(caption_buf));
                            }
                            "th" | "td" => {
                                *cur_cell_kind = None;
                                cur_row_cells.push(inline.take_runs());
                            }
                            "tr" => {
                                *in_tr = false;
                                let row = std::mem::take(cur_row_cells);
                                if *in_thead || (*row_has_th && header_cells.is_empty()) {
                                    *header_cells = row;
                                } else {
                                    body_rows.push(row);
                                }
                                *row_has_th = false;
                            }
                            "thead" => *in_thead = false,
                            "tbody" => *in_tbody = false,
                            "table" => should_close_active = true,
                            _ if cur_cell_kind.is_some() => inline.leave_inline(&tag),
                            _ => {}
                        },
                        ActiveBlock::Figure { in_figcaption, .. } => {
                            if tag == "figcaption" {
                                *in_figcaption = false;
                            } else if tag == "figure" {
                                should_close_active = true;
                            }
                        }
                    }
                }

                if should_close_active {
                    if let Some(blk) = active.take() {
                        finalize_block(blk, &mut blocks);
                    }
                } else if active.is_none() && tag == "od-doc" {
                    closed_root = true;
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(format!(
                    "解析 doc.xml 语法错误（字节位置 {}）: {e}",
                    reader.error_position()
                ));
            }
            _ => {}
        }
        buf.clear();
    }

    if !seen_root {
        return Err("doc.xml 缺少根元素 <od-doc>".to_string());
    }
    if active.is_some() || !closed_root {
        return Err("解析 doc.xml 语法错误：存在未闭合的 XML 标签".to_string());
    }

    Ok((blocks, warnings))
}

fn parse_section_break(id: String, attrs: &HashMap<String, String>) -> DocBlock {
    DocBlock::SectionBreak {
        id,
        break_type: attrs
            .get("break-type")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        orientation: attrs
            .get("orientation")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        page_number_style: attrs
            .get("page-number-style")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        page_number_start: attrs
            .get("page-number-start")
            .and_then(|v| v.parse::<u32>().ok()),
        different_first_page: attrs
            .get("different-first-page")
            .and_then(|v| match v.as_str() {
                "true" => Some(true),
                "false" => Some(false),
                _ => None,
            }),
        header_text: attrs.get("header-text").cloned(),
        footer_text: attrs.get("footer-text").cloned(),
        label: attrs.get("label").cloned().filter(|s| !s.trim().is_empty()),
    }
}

// ============================================================================
// .od Container Read / Write / Migrate / Search / Preview Compile
// ============================================================================

pub fn read_od_file(path: &Path) -> Result<OdPackagePayload, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = read_archive_entries_safely(&mut archive, |_| true)?;

    let manifest_bytes = entries
        .get("manifest.json")
        .ok_or_else(|| "无效的 .od 文件：缺少 manifest.json".to_string())?;
    let manifest: OdManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|e| format!("解析 manifest.json 失败: {e}"))?;
    if manifest.format != OD_FORMAT || manifest.schema_version < 1 {
        return Err("无效的 .od 文件：manifest 格式或版本不匹配".to_string());
    }

    let style_bytes = entries
        .get("style.json")
        .ok_or_else(|| "无效的 .od 文件：缺少 style.json".to_string())?;
    let template_snapshot: StyleProfile =
        serde_json::from_slice(style_bytes).map_err(|e| format!("解析 style.json 失败: {e}"))?;

    let doc_overrides: BTreeMap<String, serde_json::Value> = match entries.get("overrides.json") {
        Some(bytes) => {
            serde_json::from_slice(bytes).map_err(|e| format!("解析 overrides.json 失败: {e}"))?
        }
        None => BTreeMap::new(),
    };

    let doc_xml_bytes = entries
        .get("doc.xml")
        .ok_or_else(|| "无效的 .od 文件：缺少 doc.xml".to_string())?;
    let doc_xml = std::str::from_utf8(doc_xml_bytes)
        .map_err(|_| "无效的 .od 文件：doc.xml 不是合法 UTF-8".to_string())?
        .to_string();

    let (blocks, mut warnings, parse_error) = match od_xml_to_blocks(&doc_xml) {
        Ok((b, w)) => (b, w, None),
        Err(err) => (
            Vec::new(),
            vec![format!("doc.xml 解析失败（已回退为源码模式修复）: {err}")],
            Some(err),
        ),
    };

    if !doc_overrides.is_empty() {
        match apply_style_overrides(&template_snapshot, &doc_overrides) {
            Ok((_, override_warnings)) => warnings.extend(override_warnings),
            Err(err) => warnings.push(format!("样式覆写校验告警：{err}")),
        }
    }

    let mut assets = BTreeMap::new();
    for (name, bytes) in &entries {
        if name.starts_with("assets/") {
            assets.insert(name.clone(), asset_bytes_to_data_uri(name, bytes));
        }
    }

    let document = DocDocument {
        id: manifest.doc_id.clone(),
        title: manifest.title.clone(),
        style_profile_id: manifest.template_id.clone(),
        blocks,
        updated_at: manifest.updated_at.clone(),
    };

    Ok(OdPackagePayload {
        path: path.to_string_lossy().to_string(),
        manifest,
        document,
        doc_xml,
        template_snapshot,
        doc_overrides,
        assets,
        warnings,
        error: parse_error,
    })
}

fn load_existing_od_assets(path: &Path) -> HashMap<String, Vec<u8>> {
    let Ok(file) = File::open(path) else {
        return HashMap::new();
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return HashMap::new();
    };
    let Ok(entries) = read_archive_entries_safely(&mut archive, |name| name.starts_with("assets/"))
    else {
        return HashMap::new();
    };
    entries.into_iter().collect()
}

#[derive(Default)]
pub struct OdWriteOptions<'a> {
    pub existing_or_workspace_root: Option<&'a Path>,
    pub source_od_path: Option<&'a Path>,
    pub fallback_assets: Option<&'a BTreeMap<String, String>>,
    pub create_new: bool,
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

pub(crate) fn write_exclusive_new_file(target: &Path, bytes: &[u8]) -> Result<(), String> {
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

pub fn write_od_file(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    existing_or_workspace_root: Option<&Path>,
) -> Result<OdSaveResult, String> {
    write_od_file_with_options(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        &OdWriteOptions {
            existing_or_workspace_root,
            source_od_path: None,
            fallback_assets: None,
            create_new: false,
        },
    )
}

pub fn write_od_file_with_source(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    existing_or_workspace_root: Option<&Path>,
    source_od_path: Option<&Path>,
    fallback_assets: Option<&BTreeMap<String, String>>,
) -> Result<OdSaveResult, String> {
    write_od_file_with_options(
        path,
        doc,
        template_snapshot,
        doc_overrides,
        &OdWriteOptions {
            existing_or_workspace_root,
            source_od_path,
            fallback_assets,
            create_new: false,
        },
    )
}

pub fn write_od_file_with_options(
    path: &Path,
    doc: &DocDocument,
    template_snapshot: &StyleProfile,
    doc_overrides: &BTreeMap<String, serde_json::Value>,
    options: &OdWriteOptions<'_>,
) -> Result<OdSaveResult, String> {
    let existing_or_workspace_root = options.existing_or_workspace_root;
    let source_od_path = options.source_od_path;
    let fallback_assets = options.fallback_assets;

    if options.create_new && fs::symlink_metadata(path).is_ok() {
        return Err(format!(
            "[ALREADY_EXISTS] 文件已存在，拒绝覆盖: {}",
            path.display()
        ));
    }

    // Style validation MUST NOT block saving user prose (autosave must never drop content);
    // validation errors are collected into warnings and enforced in the Style Studio UI.
    let mut warnings = Vec::new();
    if let Err(err) = validate_style_profile(template_snapshot) {
        warnings.push(format!("模板样式校验告警（正文已照常保存）: {err}"));
    }
    match apply_style_overrides(template_snapshot, doc_overrides) {
        Ok((_, override_warnings)) => warnings.extend(override_warnings),
        Err(err) => warnings.push(format!("文档样式覆写校验告警（正文已照常保存）: {err}")),
    }

    // Preserve existing assets from target .od and/or Save-As source .od for dedup & GC
    let mut existing_assets = if !options.create_new && path.is_file() {
        load_existing_od_assets(path)
    } else {
        HashMap::new()
    };
    if let Some(hint) = existing_or_workspace_root {
        if hint.is_file() {
            for (k, v) in load_existing_od_assets(hint) {
                existing_assets.entry(k).or_insert(v);
            }
        }
    }
    if let Some(src_od) = source_od_path {
        if src_od.is_file() && src_od != path {
            for (k, v) in load_existing_od_assets(src_od) {
                existing_assets.entry(k).or_insert(v);
            }
        }
    }

    let mut saved_doc = doc.clone();
    if saved_doc.updated_at.trim().is_empty() {
        saved_doc.updated_at = current_iso_utc();
    }
    saved_doc.style_profile_id = template_snapshot.id.clone();

    let mut final_assets: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut missing_assets: Vec<String> = Vec::new();
    let mut total_asset_bytes: u64 = 0;

    for block in &mut saved_doc.blocks {
        if let DocBlock::Image { src, .. } = block {
            match classify_safe_img_src(src) {
                Ok(ImageSrcKind::Empty) => {
                    *src = String::new();
                }
                Ok(ImageSrcKind::Asset(asset_ref)) => {
                    if final_assets.contains_key(&asset_ref) {
                        *src = asset_ref;
                    } else if let Some(bytes) = existing_assets.get(&asset_ref) {
                        total_asset_bytes = total_asset_bytes.saturating_add(bytes.len() as u64);
                        if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                            return Err("安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string());
                        }
                        final_assets.insert(asset_ref.clone(), bytes.clone());
                        *src = asset_ref;
                    } else if let Some(cached_raw) =
                        fallback_assets.and_then(|map| map.get(&asset_ref))
                    {
                        match decode_fallback_asset_bytes(&asset_ref, cached_raw) {
                            Ok(bytes) => {
                                total_asset_bytes =
                                    total_asset_bytes.saturating_add(bytes.len() as u64);
                                if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                    return Err(
                                        "安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string()
                                    );
                                }
                                final_assets.insert(asset_ref.clone(), bytes);
                                *src = asset_ref;
                            }
                            Err(err) => {
                                missing_assets.push(format!("{asset_ref}（{err}）"));
                            }
                        }
                    } else {
                        missing_assets.push(asset_ref);
                    }
                }
                Ok(ImageSrcKind::LegacyAsset(asset_ref)) => {
                    let loaded_bytes = if let Some(bytes) = existing_assets.get(&asset_ref) {
                        Ok(bytes.clone())
                    } else if let Some(cached_raw) =
                        fallback_assets.and_then(|map| map.get(&asset_ref))
                    {
                        decode_fallback_asset_bytes(&asset_ref, cached_raw)
                    } else {
                        Err(String::new())
                    };
                    match loaded_bytes {
                        Ok(bytes) => {
                            if let Some((ext, _)) =
                                sniff_image_ext_and_mime(&bytes, Some(&asset_ref))
                            {
                                let hash16 = &sha256_hex(&bytes)[..16];
                                let canonical_key = format!("assets/{hash16}.{ext}");
                                if !final_assets.contains_key(&canonical_key) {
                                    total_asset_bytes =
                                        total_asset_bytes.saturating_add(bytes.len() as u64);
                                    if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                        return Err("安全拦截：内嵌图片资源总大小超过 64MB 上限"
                                            .to_string());
                                    }
                                    final_assets.insert(canonical_key.clone(), bytes);
                                }
                                warnings.push(format!(
                                    "已将存量多段资产路径 {asset_ref} 迁移为规范单段路径 {canonical_key}"
                                ));
                                *src = canonical_key;
                            } else {
                                missing_assets.push(format!(
                                    "{asset_ref}（不是有效的 PNG / JPEG / GIF / WebP / BMP 图片数据）"
                                ));
                            }
                        }
                        Err(err) if err.is_empty() => {
                            missing_assets.push(asset_ref);
                        }
                        Err(err) => {
                            missing_assets.push(format!("{asset_ref}（{err}）"));
                        }
                    }
                }
                Ok(ImageSrcKind::RasterDataUri(uri)) => match decode_data_uri_image(&uri) {
                    Ok((bytes, ext, _)) => {
                        let hash16 = &sha256_hex(&bytes)[..16];
                        let asset_key = format!("assets/{hash16}.{ext}");
                        if !final_assets.contains_key(&asset_key) {
                            total_asset_bytes =
                                total_asset_bytes.saturating_add(bytes.len() as u64);
                            if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                return Err(
                                    "安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string()
                                );
                            }
                            final_assets.insert(asset_key.clone(), bytes);
                        }
                        *src = asset_key;
                    }
                    Err(err) => {
                        warnings.push(format!("图片 data URI 收编失败（已清除不合法内容）: {err}"));
                        *src = String::new();
                    }
                },
                Ok(ImageSrcKind::HttpUrl(url)) => {
                    // Keep external http(s) URL verbatim; never fetch over the network
                    *src = url;
                }
                Err(reason) => {
                    // Security: NEVER fs::read or fs::metadata local/UNC/file:// paths from doc.xml!
                    warnings.push(reason);
                    *src = String::new();
                }
            }
        }
    }

    if !missing_assets.is_empty() {
        return Err(format!(
            "无法保存 .od 文档：缺少被引用的内嵌图片资源，已拒绝写入不完整文档（{}）",
            missing_assets.join("、")
        ));
    }

    let assets_removed = existing_assets
        .keys()
        .filter(|k| !final_assets.contains_key(*k))
        .count();
    let assets_written = final_assets.len();

    let mut snapshot_norm = template_snapshot.clone();
    snapshot_norm.schema_version = Some(snapshot_norm.schema_version.unwrap_or(1).max(1));

    let manifest = OdManifest {
        format: OD_FORMAT.to_string(),
        schema_version: OD_SCHEMA_VERSION,
        doc_id: saved_doc.id.clone(),
        title: saved_doc.title.clone(),
        template_id: snapshot_norm.id.clone(),
        template_name: snapshot_norm.name.clone(),
        template_hash: compute_style_hash(&snapshot_norm),
        updated_at: saved_doc.updated_at.clone(),
    };

    let doc_xml = blocks_to_od_xml(&saved_doc.blocks);
    let mut manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败: {e}"))?;
    manifest_json.push('\n');
    let mut style_json = serde_json::to_string_pretty(&snapshot_norm)
        .map_err(|e| format!("序列化 style.json 失败: {e}"))?;
    style_json.push('\n');
    let mut overrides_json = serde_json::to_string_pretty(doc_overrides)
        .map_err(|e| format!("序列化 overrides.json 失败: {e}"))?;
    overrides_json.push('\n');

    // Deterministic entry map (sorted lexicographically by path!)
    let mut zip_entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    for (name, bytes) in &final_assets {
        zip_entries.insert(name.clone(), (bytes.clone(), CompressionMethod::Deflated));
    }
    zip_entries.insert(
        "doc.xml".to_string(),
        (doc_xml.as_bytes().to_vec(), CompressionMethod::Stored),
    );
    zip_entries.insert(
        "manifest.json".to_string(),
        (manifest_json.into_bytes(), CompressionMethod::Stored),
    );
    zip_entries.insert(
        "overrides.json".to_string(),
        (overrides_json.into_bytes(), CompressionMethod::Stored),
    );
    zip_entries.insert(
        "style.json".to_string(),
        (style_json.into_bytes(), CompressionMethod::Stored),
    );

    // Enforce the exact same archive entry count, per-entry 20 MiB, and total 64 MiB limits as read_od_file
    // BEFORE building the archive or modifying any target file on disk.
    validate_zip_entries_for_write(&zip_entries)?;

    let fixed_time =
        DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap_or_else(|_| DateTime::default());
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        for (entry_name, (bytes, method)) in &zip_entries {
            let opts = SimpleFileOptions::default()
                .compression_method(*method)
                .last_modified_time(fixed_time);
            zip.start_file(entry_name, opts)
                .map_err(|e| format!("写入 .od 条目 {entry_name} 失败: {e}"))?;
            zip.write_all(bytes)
                .map_err(|e| format!("写入 .od 数据 {entry_name} 失败: {e}"))?;
        }
        zip.finish()
            .map_err(|e| format!("封装 .od 压缩包失败: {e}"))?;
    }

    if options.create_new {
        write_exclusive_new_file(path, cursor.get_ref())?;
    } else {
        atomic_write(path, cursor.get_ref())?;
    }

    let assets_data_uris = final_assets
        .iter()
        .map(|(k, v)| (k.clone(), asset_bytes_to_data_uri(k, v)))
        .collect();

    Ok(OdSaveResult {
        path: path.to_string_lossy().to_string(),
        manifest,
        doc_xml,
        document: saved_doc,
        assets: assets_data_uris,
        assets_written,
        assets_removed,
        warnings,
    })
}

pub fn extract_od_plain_lines(path: &Path) -> Result<Vec<String>, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = read_archive_entries_safely(&mut archive, |name| {
        name == "doc.xml" || name == "manifest.json"
    })?;

    let doc_xml_bytes = entries
        .get("doc.xml")
        .ok_or_else(|| "无效的 .od 文件：缺少 doc.xml".to_string())?;
    let doc_xml = std::str::from_utf8(doc_xml_bytes)
        .map_err(|_| "无效的 .od 文件：doc.xml 不是合法 UTF-8".to_string())?;
    let (blocks, _) = od_xml_to_blocks(doc_xml)?;

    let mut lines = Vec::new();
    for block in blocks {
        match block {
            DocBlock::Title { text, .. } | DocBlock::Subtitle { text, .. } => {
                if !text.trim().is_empty() {
                    lines.push(text);
                }
            }
            DocBlock::Heading {
                text, num_prefix, ..
            } => {
                let full = match num_prefix.as_deref() {
                    Some(p) if !p.is_empty() => format!("{p}{text}"),
                    _ => text,
                };
                if !full.trim().is_empty() {
                    lines.push(full);
                }
            }
            DocBlock::Paragraph { runs, .. } => {
                let joined = runs_plain_text(&runs);
                for l in joined.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::List { items, .. } => {
                for item in items {
                    let joined = runs_plain_text(&item);
                    if !joined.trim().is_empty() {
                        lines.push(joined);
                    }
                }
            }
            DocBlock::Quote { title, text, .. } => {
                if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                    lines.push(t);
                }
                for l in text.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::CodeBlock { code, .. } => {
                for l in code.lines() {
                    if !l.trim().is_empty() {
                        lines.push(l.to_string());
                    }
                }
            }
            DocBlock::Table {
                caption,
                headers,
                rows,
                ..
            } => {
                if let Some(cap) = caption.filter(|s| !s.trim().is_empty()) {
                    lines.push(cap);
                }
                if !headers.is_empty() {
                    lines.push(headers.join(" | "));
                }
                for r in rows {
                    if !r.is_empty() {
                        lines.push(r.join(" | "));
                    }
                }
            }
            DocBlock::Image { alt, caption, .. } => {
                if let Some(cap) = caption.filter(|s| !s.trim().is_empty()) {
                    lines.push(cap);
                } else if let Some(a) = alt.filter(|s| !s.trim().is_empty()) {
                    lines.push(a);
                }
            }
            DocBlock::Toc { title, .. } => {
                if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                    lines.push(t);
                }
            }
            DocBlock::SectionBreak { label, .. } => {
                if let Some(l) = label.filter(|s| !s.trim().is_empty()) {
                    lines.push(l);
                }
            }
            DocBlock::Divider { .. } | DocBlock::PageBreak { .. } => {}
        }
    }

    Ok(lines)
}

pub fn extract_od_text(path: &Path) -> Result<String, String> {
    let lines = extract_od_plain_lines(path)?;
    Ok(lines.join("\n"))
}

pub fn load_od_assets_map(od_path: &Path) -> Result<HashMap<String, Vec<u8>>, String> {
    let file = File::open(od_path).map_err(|e| format!("无法打开 .od 文件读取资源: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = read_archive_entries_safely(&mut archive, |name| name.starts_with("assets/"))?;
    Ok(entries.into_iter().collect())
}

pub fn compile_od_preview_base64(
    doc: &DocDocument,
    style: &StyleProfile,
    od_path: Option<&Path>,
    workspace_root: Option<&Path>,
) -> Result<String, String> {
    let assets_map = match od_path {
        Some(p) if p.is_file() => Some(load_od_assets_map(p)?),
        _ => None,
    };
    let docx_bytes = compile_docx_bytes_with_assets_with_compression(
        doc,
        style,
        workspace_root,
        assets_map.as_ref(),
        CompressionMethod::Stored,
    )?;
    Ok(STANDARD.encode(docx_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::sample_gbt9704_style;
    use crate::test_support::TempTestDir;

    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const TINY_GIF_B64: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

    #[test]
    fn test_od_xhtml_roundtrip_all_blocks_and_num_tag() {
        let blocks = vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "智能文档平台 & 架构方案".to_string(),
            },
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "2026 年度技术交付规范".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总体要求".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-abs".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                numbered: Some(false),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![
                    TextRun::plain("支持 "),
                    TextRun {
                        text: "粗斜下划线".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
                        code: None,
                        color: Some("#CC0000".to_string()),
                    },
                    TextRun::plain(" 与 "),
                    TextRun {
                        text: "inline_code()".to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        code: Some(true),
                        color: None,
                    },
                    TextRun::plain("。\n第二行内容"),
                ],
                indent: Some(true),
                align: Some("justify".to_string()),
            },
            DocBlock::List {
                id: "ol1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("第一项")],
                    vec![
                        TextRun::plain("包含 "),
                        TextRun {
                            text: "重点".to_string(),
                            bold: Some(true),
                            italic: None,
                            underline: None,
                            code: None,
                            color: None,
                        },
                    ],
                ],
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("重要提示".to_string()),
                text: "第一行提示\n第二行提示".to_string(),
                variant: Some("warning".to_string()),
            },
            DocBlock::CodeBlock {
                id: "c1".to_string(),
                language: Some("rust".to_string()),
                code: "let x = a < b && c > d; // ]]> edge".to_string(),
            },
            DocBlock::Table {
                id: "tbl1".to_string(),
                caption: Some("表1 能力矩阵".to_string()),
                headers: vec!["模块".to_string(), "说明".to_string()],
                rows: vec![vec!["引擎".to_string(), "核心调度".to_string()]],
                col_widths: Some(vec![1.0, 2.5]),
                col_aligns: Some(vec!["center".to_string(), "left".to_string()]),
                header_runs: Some(vec![
                    vec![TextRun {
                        text: "模块".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: Some("#1D4ED8".to_string()),
                    }],
                    vec![TextRun::plain("说明")],
                ]),
                row_runs: Some(vec![vec![
                    vec![TextRun::plain("引擎")],
                    vec![
                        TextRun {
                            text: "核心".to_string(),
                            bold: Some(true),
                            italic: None,
                            underline: None,
                            code: None,
                            color: None,
                        },
                        TextRun::plain("调度"),
                    ],
                ]]),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: "assets/0123456789abcdef.png".to_string(),
                alt: Some("系统图".to_string()),
                caption: Some("图1 系统架构".to_string()),
                width_mm: Some(120.5),
                align: Some("center".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(3),
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(true),
                header_text: Some("附录页眉".to_string()),
                footer_text: Some("附录页脚".to_string()),
                label: Some("宽表节".to_string()),
            },
            DocBlock::Divider {
                id: "hr1".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
            },
        ];

        let xml = blocks_to_od_xml(&blocks);
        assert!(!xml.contains("id=\""));
        assert!(xml.contains("<h1><num>一、</num>总体要求</h1>"));
        assert!(xml.contains("<h1 numbered=\"false\">摘要</h1>"));
        assert!(xml.contains("]]]]><![CDATA[>"));

        let (parsed, warnings) = od_xml_to_blocks(&xml).expect("parse failed");
        assert!(warnings.is_empty(), "unexpected warnings: {:?}", warnings);
        assert_eq!(parsed.len(), blocks.len());

        // Re-serialize must be 100% deterministic / identical!
        let xml2 = blocks_to_od_xml(&parsed);
        assert_eq!(xml, xml2);

        // Verify Heading <num> & numbered fields specifically
        match &parsed[2] {
            DocBlock::Heading {
                level,
                text,
                num_prefix,
                numbered,
                ..
            } => {
                assert_eq!(*level, 1);
                assert_eq!(text, "总体要求");
                assert_eq!(num_prefix.as_deref(), Some("一、"));
                assert_eq!(*numbered, None);
            }
            other => panic!("expected Heading, got {:?}", other),
        }
        match &parsed[3] {
            DocBlock::Heading {
                text,
                num_prefix,
                numbered,
                ..
            } => {
                assert_eq!(text, "摘要");
                assert_eq!(*num_prefix, None);
                assert_eq!(*numbered, Some(false));
            }
            other => panic!("expected unnumbered Heading, got {:?}", other),
        }
        // Verify CDATA edge case round-tripped verbatim
        match &parsed[7] {
            DocBlock::CodeBlock { code, .. } => {
                assert_eq!(code, "let x = a < b && c > d; // ]]> edge");
            }
            other => panic!("expected CodeBlock, got {:?}", other),
        }
    }

    #[test]
    fn test_od_xml_forgiving_ampersand_and_strips_forbidden_style_attrs() {
        let xml = r#"<od-doc version="1">
  <p id="p1" style="font-size:20px" class="fancy">R&D 部门 &amp; 质量部</p>
  <h1 id="p1"><num>1. </num>重复ID测试</h1>
</od-doc>"#;
        let (blocks, warnings) = od_xml_to_blocks(xml).expect("parse failed");
        assert_eq!(blocks.len(), 2);
        assert!(warnings.iter().any(|w| w.contains("style")));
        assert!(warnings.iter().any(|w| w.contains("重复块 ID")));
        match &blocks[0] {
            DocBlock::Paragraph { runs, .. } => {
                assert_eq!(runs_plain_text(runs), "R&D 部门 & 质量部");
            }
            _ => panic!("expected paragraph"),
        }
        match &blocks[1] {
            DocBlock::Heading {
                id,
                num_prefix,
                text,
                ..
            } => {
                assert_ne!(id, "p1");
                assert_eq!(num_prefix.as_deref(), Some("1. "));
                assert_eq!(text, "重复ID测试");
            }
            _ => panic!("expected heading"),
        }
    }

    #[test]
    fn test_od_zip_assets_dedup_gc_deterministic_and_in_memory_docx_preview() {
        let tmp_dir = TempTestDir::new("onedoc_od_pkg");
        let dir = tmp_dir.path().to_path_buf();
        let od_path = dir.join("sample.od");
        let style = sample_gbt9704_style();

        let png_uri = format!("data:image/png;base64,{TINY_PNG_B64}");
        let gif_uri = format!("data:image/gif;base64,{TINY_GIF_B64}");

        let doc = DocDocument {
            id: "doc-od-1".to_string(),
            title: "内嵌资源测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "插图章节".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                // Two identical PNGs -> must deduplicate to 1 asset!
                DocBlock::Image {
                    id: "i1".to_string(),
                    src: png_uri.clone(),
                    alt: Some("图A".to_string()),
                    caption: Some("图1 架构图".to_string()),
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "i2".to_string(),
                    src: png_uri,
                    alt: Some("图A副本".to_string()),
                    caption: None,
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
                // Second distinct image (GIF)
                DocBlock::Image {
                    id: "i3".to_string(),
                    src: gif_uri,
                    alt: Some("图B".to_string()),
                    caption: None,
                    width_mm: Some(60.0),
                    align: Some("left".to_string()),
                },
            ],
        };

        let mut overrides = BTreeMap::new();
        overrides.insert(
            "/headerFooter/headerText".to_string(),
            serde_json::json!("单文档定制页眉"),
        );

        let save1 = write_od_file(&od_path, &doc, &style, &overrides, Some(&dir))
            .expect("write_od_file 1 failed");
        assert_eq!(save1.assets_written, 2); // 3 image blocks -> 2 deduped assets
        assert_eq!(save1.assets_removed, 0);

        // Verify pure-source ZIP: NO word/* entries, sorted entry names, Stored text entries
        {
            let f = File::open(&od_path).unwrap();
            let mut zip = ZipArchive::new(f).unwrap();
            let mut names = Vec::new();
            for i in 0..zip.len() {
                let entry = zip.by_index(i).unwrap();
                let name = entry.name().to_string();
                assert!(!name.starts_with("word/"), "must not persist word/* in .od");
                if matches!(
                    name.as_str(),
                    "doc.xml" | "manifest.json" | "style.json" | "overrides.json"
                ) {
                    assert_eq!(entry.compression(), CompressionMethod::Stored);
                }
                names.push(name);
            }
            let mut sorted = names.clone();
            sorted.sort();
            assert_eq!(
                names, sorted,
                "ZIP entries must be deterministically sorted"
            );
        }

        // Read back & compile in-memory DOCX preview with embedded assets/... images!
        let loaded = read_od_file(&od_path).expect("read_od_file failed");
        assert_eq!(loaded.assets.len(), 2);
        assert_eq!(loaded.document.blocks.len(), 4);
        assert_eq!(
            loaded.doc_overrides.get("/headerFooter/headerText"),
            Some(&serde_json::json!("单文档定制页眉"))
        );

        let b64_docx = compile_od_preview_base64(
            &loaded.document,
            &loaded.template_snapshot,
            Some(&od_path),
            Some(&dir),
        )
        .expect("compile_od_preview_base64 failed");
        let docx_bytes = STANDARD.decode(&b64_docx).unwrap();
        let mut docx_zip = ZipArchive::new(Cursor::new(docx_bytes)).unwrap();
        for i in 0..docx_zip.len() {
            let entry = docx_zip.by_index(i).unwrap();
            assert_eq!(
                entry.compression(),
                CompressionMethod::Stored,
                "preview DOCX ZIP entry {} must use Stored compression",
                entry.name()
            );
        }
        assert!(docx_zip.by_name("word/media/image1.png").is_ok());
        assert!(docx_zip.by_name("word/media/image2.png").is_ok());
        assert!(docx_zip.by_name("word/media/image3.gif").is_ok());
        let mut docx_doc_xml = String::new();
        docx_zip
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut docx_doc_xml)
            .unwrap();
        assert!(docx_doc_xml.contains("一、插图章节"));

        // GC test: remove i3 (the GIF), re-save -> GIF asset must be garbage-collected!
        let mut doc2 = loaded.document.clone();
        doc2.blocks.pop();
        let save2 = write_od_file(&od_path, &doc2, &style, &overrides, Some(&dir))
            .expect("write_od_file 2 failed");
        assert_eq!(save2.assets_written, 1);
        assert_eq!(save2.assets_removed, 1);

        let loaded2 = read_od_file(&od_path).expect("read_od_file 2 failed");
        assert_eq!(loaded2.assets.len(), 1);

        // Plain lines extraction
        let lines = extract_od_plain_lines(&od_path).expect("extract_od_plain_lines failed");
        assert!(lines.iter().any(|l| l.contains("一、插图章节")));
        assert!(lines.iter().any(|l| l.contains("图1 架构图")));
    }

    #[test]
    fn test_od_zip_slip_and_zip_bomb_protection() {
        let tmp_dir = TempTestDir::new("onedoc_od_sec");
        let dir = tmp_dir.path().to_path_buf();

        // 1. Zip-slip with ../evil.txt
        let slip_path = dir.join("slip.od");
        {
            let f = File::create(&slip_path).unwrap();
            let mut zw = ZipWriter::new(f);
            zw.start_file("../evil.txt", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(b"pwned").unwrap();
            zw.finish().unwrap();
        }
        let err = read_od_file(&slip_path).unwrap_err();
        assert!(err.contains("安全拦截"));

        // 2. Zip-slip with backslash or absolute path
        assert!(validate_zip_entry_path("assets\\..\\foo.png").is_err());
        assert!(validate_zip_entry_path("/etc/passwd").is_err());
        assert!(validate_zip_entry_path("C:/Windows/win.ini").is_err());

        // 3. Zip-bomb: single entry > 20MB (highly compressible zeros)
        let bomb_path = dir.join("bomb.od");
        {
            let f = File::create(&bomb_path).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zw.start_file("doc.xml", opts).unwrap();
            let chunk = vec![b'A'; 1024 * 1024];
            for _ in 0..21 {
                zw.write_all(&chunk).unwrap();
            }
            zw.finish().unwrap();
        }
        let bomb_err = read_od_file(&bomb_path).unwrap_err();
        assert!(bomb_err.contains("20MB"));

        // 4. Zip-bomb: 4 entries x 17MB = 68MB > 64MB total limit
        let total_bomb_path = dir.join("total_bomb.od");
        {
            let f = File::create(&total_bomb_path).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let chunk = vec![b'B'; 1024 * 1024];
            for idx in 0..4 {
                zw.start_file(format!("assets/blob{idx}.bin"), opts)
                    .unwrap();
                for _ in 0..17 {
                    zw.write_all(&chunk).unwrap();
                }
            }
            zw.finish().unwrap();
        }
        let total_err = read_od_file(&total_bomb_path).unwrap_err();
        assert!(total_err.contains("64MB"));

        // Dangerous img src (javascript:, data:image/svg+xml, assets/../) must be stripped with warning
        let (xss_blocks, xss_warnings) = od_xml_to_blocks(
            "<od-doc version=\"1\"><figure id=\"f1\"><img src=\"javascript:alert(1)\" /></figure><figure id=\"f2\"><img src=\"data:image/svg+xml;base64,PHN2Zz4=\" /></figure><figure id=\"f3\"><img src=\"assets/../secret.png\" /></figure></od-doc>",
        )
        .expect("xss xml should sanitize cleanly");
        assert_eq!(xss_blocks.len(), 3);
        assert_eq!(xss_warnings.len(), 3);
        for b in &xss_blocks {
            assert!(matches!(b, DocBlock::Image { src, .. } if src.is_empty()));
        }
    }

    #[test]
    fn test_od_save_as_asset_inheritance_and_unclosed_xml_rejection() {
        let tmp_dir = TempTestDir::new("onedoc_od_saveas");
        let dir = tmp_dir.path().to_path_buf();
        let style = sample_gbt9704_style();

        let doc = DocDocument {
            id: "doc-saveas-1".to_string(),
            title: "另存为测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "概述".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                    alt: Some("logo".to_string()),
                    caption: None,
                    width_mm: Some(40.0),
                    align: None,
                },
            ],
        };

        let target_od = dir.join("source.od");
        write_od_file(&target_od, &doc, &style, &BTreeMap::new(), Some(&dir))
            .expect("write_od_file failed");
        let loaded = read_od_file(&target_od).expect("read source .od failed");
        assert_eq!(loaded.assets.len(), 1);
        assert!(loaded.document.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Image { src, .. } if src.starts_with("assets/") && src.ends_with(".png")
        )));

        // Save As to a new path must carry over assets from source_od_path
        let copy_od = dir.join("copy.od");
        let save_as = write_od_file_with_source(
            &copy_od,
            &loaded.document,
            &loaded.template_snapshot,
            &BTreeMap::new(),
            Some(&dir),
            Some(&target_od),
            None,
        )
        .expect("save as failed");
        assert_eq!(save_as.assets_written, 1);
        assert!(save_as.warnings.is_empty());

        // Unclosed XML must be rejected; &nbsp; and <th> without <thead> must parse cleanly
        assert!(od_xml_to_blocks("<od-doc version=\"1\"><p id=\"p1\">unclosed").is_err());
        let (tbl_blocks, _) = od_xml_to_blocks(
            "<od-doc version=\"1\"><p id=\"p1\">A&nbsp;B</p><table id=\"t1\"><tr><th>列1</th></tr><tr><td>值1</td></tr></table></od-doc>",
        )
        .expect("nbsp and thead-less table should parse");
        assert_eq!(tbl_blocks.len(), 2);
        match &tbl_blocks[1] {
            DocBlock::Table { headers, rows, .. } => {
                assert_eq!(headers, &vec!["列1".to_string()]);
                assert_eq!(rows, &vec![vec!["值1".to_string()]]);
            }
            _ => panic!("expected table"),
        }
    }

    #[test]
    fn test_blocks_to_od_xml_omits_ids_and_empty_num_while_reading_legacy() {
        let blocks = vec![
            DocBlock::Title {
                id: "ttl9".to_string(),
                text: "标题".to_string(),
            },
            DocBlock::Heading {
                id: "h9".to_string(),
                level: 2,
                text: "自动编号章节".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h10".to_string(),
                level: 2,
                text: "空前缀章节".to_string(),
                num_prefix: Some("".to_string()),
                numbered: Some(false),
            },
            DocBlock::Paragraph {
                id: "p9".to_string(),
                runs: vec![TextRun::plain("正文内容")],
                indent: None,
                align: None,
            },
        ];
        let xml = blocks_to_od_xml(&blocks);
        assert!(!xml.contains("id="));
        assert!(!xml.contains("<num>"));
        assert!(xml.contains("<h2>自动编号章节</h2>"));
        assert!(xml.contains("<h2 numbered=\"false\">空前缀章节</h2>"));
        assert!(xml.contains("<p>正文内容</p>"));

        // Parser MUST continue reading legacy .od XML containing explicit id="..." and <num>
        let legacy_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <od-title id="legacy-t">旧标题</od-title>
  <h3 id="h6"><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>
  <p id="p2" align="justify">旧正文</p>
</od-doc>"#;
        let (parsed, warnings) = od_xml_to_blocks(legacy_xml).expect("legacy parse failed");
        assert!(warnings.is_empty());
        assert!(
            matches!(&parsed[0], DocBlock::Title { id, text } if id == "legacy-t" && text == "旧标题")
        );
        assert!(matches!(
            &parsed[1],
            DocBlock::Heading { id, level: 3, num_prefix, text, .. }
                if id == "h6" && num_prefix.as_deref() == Some("（一）") && text == "漏洞挖掘面临的突出矛盾"
        ));
        assert!(matches!(
            &parsed[2],
            DocBlock::Paragraph { id, align, .. } if id == "p2" && align.as_deref() == Some("justify")
        ));

        // Re-serializing legacy blocks strips id attributes cleanly
        let reserialized = blocks_to_od_xml(&parsed);
        assert!(!reserialized.contains("id=\""));
        assert!(reserialized.contains("<h3><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>"));
    }

    #[test]
    fn test_non_blocking_save_invalid_style_and_read_broken_xml_and_local_img_security() {
        let tmp_dir = TempTestDir::new("onedoc_od_resilience");
        let dir = tmp_dir.path().to_path_buf();

        // 1. Invalid style/overrides MUST NOT block saving user prose; warnings recorded instead
        let mut bad_style = sample_gbt9704_style();
        bad_style.page.margin_left_mm = 150.0;
        bad_style.page.margin_right_mm = 100.0; // 250 >= 210mm invalid printable area!
        let mut bad_overrides = BTreeMap::new();
        bad_overrides.insert(
            "/typography/body/sizePt".to_string(),
            serde_json::json!(-5.0),
        );

        // Also include dangerous/local/UNC img src -> must NEVER fs::read, strip to "" + warn
        let secret_png = dir.join("secret.png");
        fs::write(&secret_png, STANDARD.decode(TINY_PNG_B64).unwrap()).unwrap();
        let doc = DocDocument {
            id: "doc-resil".to_string(),
            title: "容错保存测试".to_string(),
            style_profile_id: bad_style.id.clone(),
            updated_at: "2026-11-28T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("重要正文绝不能因为样式报错而丢失。")],
                    indent: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: secret_png.to_string_lossy().to_string(),
                    alt: Some("绝对路径".to_string()),
                    caption: None,
                    width_mm: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img2".to_string(),
                    src: r"\\evil-smb\share\ntlm.png".to_string(),
                    alt: Some("UNC路径".to_string()),
                    caption: None,
                    width_mm: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img3".to_string(),
                    src: "https://example.com/public.png".to_string(),
                    alt: Some("外链".to_string()),
                    caption: None,
                    width_mm: None,
                    align: None,
                },
            ],
        };

        let od_path = dir.join("resil.od");
        let saved = write_od_file(&od_path, &doc, &bad_style, &bad_overrides, Some(&dir))
            .expect("invalid style must NOT block saving .od");
        assert!(od_path.is_file());
        assert_eq!(
            saved.assets_written, 0,
            "local/UNC images must NEVER be ingested silently"
        );
        assert!(saved
            .warnings
            .iter()
            .any(|w| w.contains("模板样式校验告警")));
        assert!(saved
            .warnings
            .iter()
            .any(|w| w.contains("文档样式覆写校验告警")));
        assert!(saved.warnings.iter().any(|w| w.contains("安全拦截")));
        match &saved.document.blocks[1] {
            DocBlock::Image { src, .. } => assert!(src.is_empty()),
            _ => panic!("expected image"),
        }
        match &saved.document.blocks[2] {
            DocBlock::Image { src, .. } => assert!(src.is_empty()),
            _ => panic!("expected image"),
        }
        match &saved.document.blocks[3] {
            DocBlock::Image { src, .. } => assert_eq!(src, "https://example.com/public.png"),
            _ => panic!("expected image"),
        }

        // 2. Broken doc.xml inside .od MUST return Ok(payload) with raw docXml + error for source repair
        let broken_od = dir.join("broken_xml.od");
        {
            let f = File::create(&broken_od).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let manifest = OdManifest {
                format: OD_FORMAT.to_string(),
                schema_version: 1,
                doc_id: "broken-1".to_string(),
                title: "损坏文档".to_string(),
                template_id: "gov-gbt9704".to_string(),
                template_name: "公文".to_string(),
                template_hash: "0".repeat(64),
                updated_at: "2026-11-28T00:00:00Z".to_string(),
            };
            zw.start_file("manifest.json", opts).unwrap();
            zw.write_all(serde_json::to_string(&manifest).unwrap().as_bytes())
                .unwrap();
            zw.start_file("style.json", opts).unwrap();
            zw.write_all(
                serde_json::to_string(&sample_gbt9704_style())
                    .unwrap()
                    .as_bytes(),
            )
            .unwrap();
            zw.start_file("doc.xml", opts).unwrap();
            zw.write_all(b"<od-doc version=\"1\"><p id=\"p1\">unclosed tag")
                .unwrap();
            zw.finish().unwrap();
        }
        let recovered =
            read_od_file(&broken_od).expect("broken doc.xml should open in source recovery mode");
        assert!(recovered.error.is_some());
        assert!(recovered.document.blocks.is_empty());
        assert_eq!(
            recovered.doc_xml,
            "<od-doc version=\"1\"><p id=\"p1\">unclosed tag"
        );

        // 3. Explicit user-initiated local image ingestion helper
        let ok_uri = read_local_image_data_uri(&secret_png, Some(&dir))
            .expect("valid PNG inside workspace should succeed");
        assert!(ok_uri.starts_with("data:image/png;base64,"));
        // Reject UNC
        assert!(read_local_image_data_uri(Path::new(r"\\host\share\x.png"), Some(&dir)).is_err());
        // Reject non-image text renamed to .png
        let fake_png = dir.join("fake.png");
        fs::write(&fake_png, b"not actually a png").unwrap();
        assert!(read_local_image_data_uri(&fake_png, Some(&dir)).is_err());
        // Reject workspace escape
        let sub_ws = dir.join("subws");
        fs::create_dir_all(&sub_ws).unwrap();
        assert!(read_local_image_data_uri(&secret_png, Some(&sub_ws)).is_err());
    }

    #[test]
    fn test_od_recovery_save_after_external_delete_with_fallback_assets_preserves_bytes() {
        let tmp_dir = TempTestDir::new("onedoc_od_recover_ok");
        let dir = tmp_dir.path();
        let od_path = dir.join("recover_me.od");
        let style = sample_gbt9704_style();

        let original_png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
        let original_gif_bytes = STANDARD.decode(TINY_GIF_B64).unwrap();

        let doc = DocDocument {
            id: "doc-recover-1".to_string(),
            title: "外删恢复保存测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("初始正文")],
                    indent: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img-png".to_string(),
                    src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                    alt: Some("png".to_string()),
                    caption: None,
                    width_mm: Some(50.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "img-gif".to_string(),
                    src: format!("data:image/gif;base64,{TINY_GIF_B64}"),
                    alt: Some("gif".to_string()),
                    caption: None,
                    width_mm: Some(40.0),
                    align: Some("left".to_string()),
                },
            ],
        };

        write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
            .expect("initial write_od_file failed");
        let original_raw_assets = load_od_assets_map(&od_path).expect("load original assets");
        assert_eq!(original_raw_assets.len(), 2);

        let loaded = read_od_file(&od_path).expect("read_od_file before delete failed");
        assert_eq!(loaded.assets.len(), 2);

        // Simulate external deletion on disk
        fs::remove_file(&od_path).expect("delete .od on disk");
        assert!(!od_path.exists());

        // Edit prose in memory while image blocks still reference assets/...
        let mut edited_doc = loaded.document.clone();
        if let DocBlock::Paragraph { runs, .. } = &mut edited_doc.blocks[0] {
            *runs = vec![TextRun::plain("外删后继续编辑的正文")];
        }

        // Recover save using cached data-URI fallback assets (odAssets from frontend)
        let recovered_save = write_od_file_with_source(
            &od_path,
            &edited_doc,
            &loaded.template_snapshot,
            &loaded.doc_overrides,
            Some(dir),
            Some(&od_path),
            Some(&loaded.assets),
        )
        .expect("recovery save with cached data URI assets should succeed");
        assert_eq!(recovered_save.assets_written, 2);
        assert!(recovered_save.warnings.is_empty());
        assert!(od_path.is_file());

        // Re-open and compare every embedded asset byte-for-byte
        let reopened = read_od_file(&od_path).expect("reopen recovered .od failed");
        assert_eq!(reopened.assets.len(), 2);
        assert_eq!(reopened.assets, loaded.assets);

        let recovered_raw_assets = load_od_assets_map(&od_path).expect("load recovered raw assets");
        assert_eq!(recovered_raw_assets, original_raw_assets);
        assert!(recovered_raw_assets
            .values()
            .any(|bytes| bytes == &original_png_bytes));
        assert!(recovered_raw_assets
            .values()
            .any(|bytes| bytes == &original_gif_bytes));

        // Also verify raw base64 (non-data-URI) fallback assets work identically
        fs::remove_file(&od_path).expect("delete .od for raw base64 test");
        assert!(!od_path.exists());
        let raw_b64_fallback: BTreeMap<String, String> = original_raw_assets
            .iter()
            .map(|(k, v)| (k.clone(), STANDARD.encode(v)))
            .collect();
        let raw_b64_save = write_od_file_with_source(
            &od_path,
            &edited_doc,
            &loaded.template_snapshot,
            &loaded.doc_overrides,
            Some(dir),
            Some(&od_path),
            Some(&raw_b64_fallback),
        )
        .expect("recovery save with raw base64 fallback assets should succeed");
        assert_eq!(raw_b64_save.assets_written, 2);
        let raw_b64_assets = load_od_assets_map(&od_path).expect("load raw b64 recovered assets");
        assert_eq!(raw_b64_assets, original_raw_assets);
    }

    #[test]
    fn test_od_recovery_save_rejects_missing_or_invalid_fallback_assets_without_writing() {
        let tmp_dir = TempTestDir::new("onedoc_od_recover_err");
        let dir = tmp_dir.path();
        let od_path = dir.join("missing_assets.od");
        let style = sample_gbt9704_style();

        let doc = DocDocument {
            id: "doc-recover-err".to_string(),
            title: "缺失资源拒写测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("logo".to_string()),
                caption: None,
                width_mm: Some(50.0),
                align: None,
            }],
        };

        write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
            .expect("initial write_od_file failed");
        let loaded = read_od_file(&od_path).expect("read_od_file failed");
        let asset_key = loaded
            .assets
            .keys()
            .next()
            .expect("must contain asset key")
            .clone();

        // Externally delete the file
        fs::remove_file(&od_path).expect("delete .od on disk");
        assert!(!od_path.exists());

        // 1. Without fallback assets -> MUST fail and MUST NOT write a broken ZIP
        let err_none = write_od_file_with_source(
            &od_path,
            &loaded.document,
            &loaded.template_snapshot,
            &loaded.doc_overrides,
            Some(dir),
            Some(&od_path),
            None,
        )
        .expect_err("saving without cached assets after disk deletion must fail");
        assert!(err_none.contains(&asset_key));
        assert!(
            !od_path.exists(),
            "failed save must not write a broken .od ZIP to disk"
        );

        // 2. With corrupt / non-raster fallback asset -> MUST fail and MUST NOT write a broken ZIP
        let mut corrupt_fallback = BTreeMap::new();
        corrupt_fallback.insert(
            asset_key.clone(),
            "data:image/png;base64,bm90LWEtcmVhbC1wbmc=".to_string(),
        );
        let err_corrupt = write_od_file_with_source(
            &od_path,
            &loaded.document,
            &loaded.template_snapshot,
            &loaded.doc_overrides,
            Some(dir),
            Some(&od_path),
            Some(&corrupt_fallback),
        )
        .expect_err("saving with corrupt fallback asset must fail");
        assert!(err_corrupt.contains(&asset_key));
        assert!(
            !od_path.exists(),
            "corrupt fallback asset must not write a broken .od ZIP to disk"
        );
    }

    #[test]
    fn test_od_write_enforces_read_side_total_single_and_entry_count_limits_without_modifying_disk()
    {
        let tmp_dir = TempTestDir::new("onedoc_od_write_limits");
        let dir = tmp_dir.path();
        let style = sample_gbt9704_style();

        // 1. Near-64MiB valid .od package: adding prose pushes total (assets + doc.xml + json) > 64 MiB
        //    MUST fail write AND leave original disk bytes untouched!
        let od_total_path = dir.join("near_64m.od");
        let asset_size = (16 * 1024 * 1024) - (64 * 1024); // 4 * (16 MiB - 64 KiB) = 64 MiB - 256 KiB
        let mut fallback_near_limit: BTreeMap<String, String> = BTreeMap::new();
        let mut near_blocks = vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("初始短正文")],
            indent: None,
            align: None,
        }];
        for idx in 0..4u8 {
            let mut png_bytes = vec![0u8; asset_size];
            png_bytes[0..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
            png_bytes[8] = idx;
            let key = format!("assets/near_{idx}.png");
            fallback_near_limit.insert(key.clone(), STANDARD.encode(&png_bytes));
            near_blocks.push(DocBlock::Image {
                id: format!("img-{idx}"),
                src: key,
                alt: None,
                caption: None,
                width_mm: Some(50.0),
                align: None,
            });
        }
        let near_doc = DocDocument {
            id: "doc-near-64m".to_string(),
            title: "接近 64MB 上限测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: near_blocks,
        };
        write_od_file_with_source(
            &od_total_path,
            &near_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
            None,
            Some(&fallback_near_limit),
        )
        .expect("package slightly below 64 MiB total must write cleanly");
        let _reopened_ok = read_od_file(&od_total_path)
            .expect("package slightly below 64 MiB must reopen cleanly");
        let original_total_bytes = fs::read(&od_total_path).unwrap();

        // Add 300 KiB of prose: assets alone stay < 64 MiB, but total zip_entries > 64 MiB
        let mut overflow_doc = near_doc.clone();
        if let DocBlock::Paragraph { runs, .. } = &mut overflow_doc.blocks[0] {
            *runs = vec![TextRun::plain("A".repeat(300 * 1024))];
        }
        let err_total = write_od_file_with_source(
            &od_total_path,
            &overflow_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
            Some(&od_total_path),
            None,
        )
        .expect_err("write exceeding 64 MiB total uncompressed size must fail");
        assert!(
            err_total.contains("64MB"),
            "expected 64MB limit error, got: {err_total}"
        );
        assert_eq!(
            fs::read(&od_total_path).unwrap(),
            original_total_bytes,
            "failed total-size write must leave existing .od bytes untouched"
        );

        // Also test external-delete + fallback_assets + prose overflow does NOT create an unreadable file
        fs::remove_file(&od_total_path).unwrap();
        let err_recover_overflow = write_od_file_with_source(
            &od_total_path,
            &overflow_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
            Some(&od_total_path),
            Some(&fallback_near_limit),
        )
        .expect_err("recovery write exceeding 64 MiB total must fail");
        assert!(err_recover_overflow.contains("64MB"));
        assert!(
            !od_total_path.exists(),
            "failed recovery write must not create unreadable .od on disk"
        );

        // 2. Single entry > 20 MiB (doc.xml > 20 MiB) -> MUST fail & leave existing file untouched
        let od_single_path = dir.join("single_20m.od");
        let small_doc = DocDocument {
            id: "doc-single-limit".to_string(),
            title: "单条目限制".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("原始内容")],
                indent: None,
                align: None,
            }],
        };
        write_od_file(
            &od_single_path,
            &small_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
        )
        .expect("initial write for single-entry test");
        let original_single_bytes = fs::read(&od_single_path).unwrap();

        let mut huge_xml_doc = small_doc.clone();
        huge_xml_doc.blocks = vec![DocBlock::Paragraph {
            id: "p-huge".to_string(),
            runs: vec![TextRun::plain("X".repeat((20 * 1024 * 1024) + 1024))],
            indent: None,
            align: None,
        }];
        let err_single = write_od_file(
            &od_single_path,
            &huge_xml_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
        )
        .expect_err("single doc.xml entry > 20 MiB must be rejected");
        assert!(
            err_single.contains("20MB"),
            "expected 20MB limit error, got: {err_single}"
        );
        assert_eq!(
            fs::read(&od_single_path).unwrap(),
            original_single_bytes,
            "failed 20MB write must leave existing .od bytes untouched"
        );

        // 3. Entry count > 1024 (1021 assets + 4 core entries = 1025) -> MUST fail & leave existing file untouched
        let od_count_path = dir.join("entries_1024.od");
        write_od_file(
            &od_count_path,
            &small_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
        )
        .expect("initial write for entry-count test");
        let original_count_bytes = fs::read(&od_count_path).unwrap();

        let mut many_fallback: BTreeMap<String, String> = BTreeMap::new();
        let mut many_blocks = Vec::with_capacity(1021);
        for idx in 0..1021usize {
            let key = format!("assets/item_{idx:04}.png");
            many_fallback.insert(key.clone(), TINY_PNG_B64.to_string());
            many_blocks.push(DocBlock::Image {
                id: format!("img-{idx}"),
                src: key,
                alt: None,
                caption: None,
                width_mm: Some(20.0),
                align: None,
            });
        }
        let many_entries_doc = DocDocument {
            id: "doc-count-limit".to_string(),
            title: "条目数量限制".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: many_blocks,
        };
        let err_count = write_od_file_with_source(
            &od_count_path,
            &many_entries_doc,
            &style,
            &BTreeMap::new(),
            Some(dir),
            Some(&od_count_path),
            Some(&many_fallback),
        )
        .expect_err("archive exceeding 1024 entries must be rejected");
        assert!(
            err_count.contains("1024"),
            "expected 1024 entry limit error, got: {err_count}"
        );
        assert_eq!(
            fs::read(&od_count_path).unwrap(),
            original_count_bytes,
            "failed entry-count write must leave existing .od bytes untouched"
        );
    }

    #[test]
    fn test_write_od_file_create_new_is_exclusive_and_never_overwrites() {
        let tmp_dir = TempTestDir::new("onedoc_od_create_new");
        let dir = tmp_dir.path();
        let style = sample_gbt9704_style();
        let doc_a = DocDocument {
            id: "doc-orig".to_string(),
            title: "原始文档".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("原始内容不可被新建覆盖")],
                indent: None,
                align: None,
            }],
        };
        let doc_b = DocDocument {
            id: "doc-new".to_string(),
            title: "同名新建".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:01:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("绝不能覆盖已有文件")],
                indent: None,
                align: None,
            }],
        };

        let od_path = dir.join("exclusive.od");
        let create_opts = OdWriteOptions {
            existing_or_workspace_root: Some(dir),
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        };

        // 1. Fresh exclusive creation succeeds
        let saved =
            write_od_file_with_options(&od_path, &doc_a, &style, &BTreeMap::new(), &create_opts)
                .expect("fresh create_new .od should succeed");
        assert_eq!(saved.manifest.doc_id, "doc-orig");
        let original_bytes = fs::read(&od_path).unwrap();

        // 2. Second exclusive creation on same path MUST fail with [ALREADY_EXISTS]
        //    and leave existing .od bytes untouched
        let err =
            write_od_file_with_options(&od_path, &doc_b, &style, &BTreeMap::new(), &create_opts)
                .expect_err("create_new must reject existing .od file");
        assert!(
            err.starts_with("[ALREADY_EXISTS]"),
            "expected [ALREADY_EXISTS], got: {err}"
        );
        assert_eq!(
            fs::read(&od_path).unwrap(),
            original_bytes,
            "rejected create_new must leave existing .od bytes untouched"
        );
        let reloaded = read_od_file(&od_path).expect("original .od must remain valid");
        assert_eq!(reloaded.manifest.doc_id, "doc-orig");

        // 3. Concurrent exclusive creations: exactly 1 succeeds, others get [ALREADY_EXISTS]
        let race_path = dir.join("race.od");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for idx in 0..4 {
            let p = race_path.clone();
            let d = dir.to_path_buf();
            let s = style.clone();
            let b = std::sync::Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let doc = DocDocument {
                    id: format!("race-{idx}"),
                    title: format!("Race {idx}"),
                    style_profile_id: s.id.clone(),
                    updated_at: "2026-11-29T00:02:00Z".to_string(),
                    blocks: vec![DocBlock::Paragraph {
                        id: "p1".to_string(),
                        runs: vec![TextRun::plain(format!("winner-{idx}"))],
                        indent: None,
                        align: None,
                    }],
                };
                let opts = OdWriteOptions {
                    existing_or_workspace_root: Some(d.as_path()),
                    source_od_path: None,
                    fallback_assets: None,
                    create_new: true,
                };
                b.wait();
                write_od_file_with_options(&p, &doc, &s, &BTreeMap::new(), &opts)
            }));
        }
        let results: Vec<Result<OdSaveResult, String>> =
            handles.into_iter().map(|h| h.join().unwrap()).collect();
        let ok_count = results.iter().filter(|r| r.is_ok()).count();
        let exists_count = results
            .iter()
            .filter(|r| matches!(r, Err(e) if e.starts_with("[ALREADY_EXISTS]")))
            .count();
        assert_eq!(
            ok_count, 1,
            "exactly one thread may win exclusive .od creation"
        );
        assert_eq!(exists_count, 3, "losing threads must get [ALREADY_EXISTS]");
        assert!(
            read_od_file(&race_path).is_ok(),
            "winning .od must be valid"
        );
        let leftover_tmp = fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(leftover_tmp, 0, "no temporary staging files may remain");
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

    #[test]
    fn test_b1_b6_b9_read_wide_write_strict_and_legacy_asset_migration() {
        let tmp_dir = TempTestDir::new("onedoc_b6_legacy_asset");
        let dir = tmp_dir.path();
        let legacy_od = dir.join("legacy_multiseg.od");
        let png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
        let style = sample_gbt9704_style();

        // Build a legacy .od package containing a safe multi-segment asset path `assets/sub/photo.png`
        {
            let f = File::create(&legacy_od).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let manifest = OdManifest {
                format: OD_FORMAT.to_string(),
                schema_version: 1,
                doc_id: "legacy-img-doc".to_string(),
                title: "存量多段资产测试".to_string(),
                template_id: style.id.clone(),
                template_name: style.name.clone(),
                template_hash: compute_style_hash(&style),
                updated_at: "2026-11-29T00:00:00Z".to_string(),
            };
            zw.start_file("assets/sub/photo.png", opts).unwrap();
            zw.write_all(&png_bytes).unwrap();
            zw.start_file("doc.xml", opts).unwrap();
            zw.write_all(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <h1 numbered="true">摘要</h1>
  <figure><img src="assets/sub/photo.png" alt="存量图" /></figure>
  <od-section-break break-type="nextPage" header-text="" footer-text="" />
</od-doc>
"#
                .as_bytes(),
            )
            .unwrap();
            zw.start_file("manifest.json", opts).unwrap();
            zw.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes())
                .unwrap();
            zw.start_file("style.json", opts).unwrap();
            zw.write_all(serde_json::to_string_pretty(&style).unwrap().as_bytes())
                .unwrap();
            zw.finish().unwrap();
        }

        // Read side: preserves legacy multi-segment asset src & emits explicit warning (no silent loss!)
        let loaded = read_od_file(&legacy_od).expect("legacy multi-segment .od must open cleanly");
        assert!(loaded.error.is_none());
        assert!(loaded.assets.contains_key("assets/sub/photo.png"));
        assert!(
            loaded
                .warnings
                .iter()
                .any(|w| w.contains("assets/sub/photo.png")),
            "expected legacy multi-segment warning, got: {:?}",
            loaded.warnings
        );
        assert!(matches!(
            &loaded.document.blocks[0],
            DocBlock::Heading {
                numbered: Some(true),
                ..
            }
        ));
        assert!(matches!(
            &loaded.document.blocks[1],
            DocBlock::Image { src, .. } if src == "assets/sub/photo.png"
        ));
        assert!(matches!(
            &loaded.document.blocks[2],
            DocBlock::SectionBreak { header_text: Some(h), footer_text: Some(f), .. }
                if h.is_empty() && f.is_empty()
        ));

        // Write side: migrating save rewrites legacy multi-segment asset to strict single-segment key
        let saved = write_od_file(
            &legacy_od,
            &loaded.document,
            &loaded.template_snapshot,
            &loaded.doc_overrides,
            Some(dir),
        )
        .expect("saving legacy .od should migrate multi-segment asset cleanly");
        assert_eq!(saved.assets_written, 1);
        assert!(
            saved
                .warnings
                .iter()
                .any(|w| w.contains("迁移为规范单段路径")),
            "expected migration warning, got: {:?}",
            saved.warnings
        );
        let migrated_src = match &saved.document.blocks[1] {
            DocBlock::Image { src, .. } => src.clone(),
            other => panic!("expected Image, got {other:?}"),
        };
        assert!(
            is_strict_single_segment_asset_path(&migrated_src),
            "migrated src must be strict single-segment, got: {migrated_src}"
        );
        assert!(saved.doc_xml.contains("<h1 numbered=\"true\">摘要</h1>"));
        assert!(saved.doc_xml.contains("header-text=\"\" footer-text=\"\""));

        // Reopen after migration -> 0 warnings and intact image
        let reopened = read_od_file(&legacy_od).expect("reopen migrated .od failed");
        assert!(
            reopened.warnings.is_empty(),
            "warnings: {:?}",
            reopened.warnings
        );
        assert_eq!(reopened.assets.len(), 1);
        assert!(reopened.assets.contains_key(&migrated_src));
    }
}
