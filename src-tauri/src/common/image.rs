use crate::common::zip_guard::{validate_zip_entry_path, MAX_ENTRY_UNCOMPRESSED_BYTES};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::fs;
use std::path::Path;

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

pub fn sniff_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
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
    None
}

pub fn sniff_image_ext_and_mime(
    bytes: &[u8],
    hint: Option<&str>,
) -> Option<(&'static str, &'static str)> {
    if let Some(found) = sniff_image_format(bytes) {
        return Some(found);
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

pub fn parse_image_dimensions(bytes: &[u8]) -> (u32, u32) {
    // PNG IHDR
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return (w, h);
        }
    }

    // GIF logical screen descriptor
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return (w, h);
        }
    }

    // JPEG SOF markers
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut pos = 2usize;
        while pos < bytes.len() {
            if bytes[pos] != 0xFF {
                pos += 1;
                continue;
            }
            while pos < bytes.len() && bytes[pos] == 0xFF {
                pos += 1;
            }
            if pos >= bytes.len() {
                break;
            }
            let marker = bytes[pos];
            pos += 1;
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if pos + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
            if seg_len < 2 || pos + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF)
                && seg_len >= 7
            {
                let h = u16::from_be_bytes([bytes[pos + 3], bytes[pos + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[pos + 5], bytes[pos + 6]]) as u32;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            }
            pos += seg_len;
        }
    }

    // WebP (VP8 / VP8L / VP8X)
    if bytes.len() >= 16 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let mut pos = 12usize;
        while pos + 8 <= bytes.len() {
            let fourcc = &bytes[pos..pos + 4];
            let chunk_size = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]) as usize;
            let data_start = pos + 8;
            let data_end = data_start.saturating_add(chunk_size).min(bytes.len());
            let chunk = &bytes[data_start..data_end];
            if fourcc == b"VP8X" && chunk.len() >= 10 {
                let w =
                    1 + (chunk[4] as u32 | ((chunk[5] as u32) << 8) | ((chunk[6] as u32) << 16));
                let h =
                    1 + (chunk[7] as u32 | ((chunk[8] as u32) << 8) | ((chunk[9] as u32) << 16));
                if w > 0 && h > 0 {
                    return (w, h);
                }
            } else if fourcc == b"VP8 "
                && chunk.len() >= 10
                && chunk[3] == 0x9D
                && chunk[4] == 0x01
                && chunk[5] == 0x2A
            {
                let w = (u16::from_le_bytes([chunk[6], chunk[7]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([chunk[8], chunk[9]]) & 0x3FFF) as u32;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            } else if fourcc == b"VP8L" && chunk.len() >= 5 && chunk[0] == 0x2F {
                let bits = u32::from_le_bytes([chunk[1], chunk[2], chunk[3], chunk[4]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            }
            let padded = chunk_size.saturating_add(chunk_size & 1);
            let next = data_start.saturating_add(padded);
            if next <= pos {
                break;
            }
            pos = next;
        }
    }

    // BMP (BITMAPCOREHEADER 12-byte or BITMAPINFOHEADER+ >= 40-byte DIB header)
    if bytes.len() >= 22 && &bytes[0..2] == b"BM" {
        let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
        if dib_size == 12 {
            let w = u16::from_le_bytes([bytes[18], bytes[19]]) as u32;
            let h = u16::from_le_bytes([bytes[20], bytes[21]]) as u32;
            if w > 0 && h > 0 {
                return (w, h);
            }
        } else if dib_size >= 40 && bytes.len() >= 26 {
            let w_raw = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
            let h_raw = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
            if w_raw > 0 && h_raw != 0 {
                return (w_raw as u32, h_raw.unsigned_abs());
            }
        }
    }

    (640, 400)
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

pub fn asset_bytes_to_data_uri(name: &str, bytes: &[u8]) -> String {
    let (_, mime) = sniff_image_ext_and_mime(bytes, Some(name)).unwrap_or(("png", "image/png"));
    format!("data:{};base64,{}", mime, STANDARD.encode(bytes))
}

pub fn decode_data_uri_image(src: &str) -> Result<(Vec<u8>, &'static str, &'static str), String> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;

    #[test]
    fn test_g9_image_bmp_sniffing_dimensions_and_src_whitelist() {
        // 1. BMP sniffing & dimension variants (BITMAPINFOHEADER / top-down / BITMAPCOREHEADER)
        let mut bmp_info = vec![0u8; 54];
        bmp_info[0..2].copy_from_slice(b"BM");
        bmp_info[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp_info[18..22].copy_from_slice(&400i32.to_le_bytes());
        bmp_info[22..26].copy_from_slice(&300i32.to_le_bytes());
        assert_eq!(sniff_image_format(&bmp_info), Some(("bmp", "image/bmp")));
        assert_eq!(parse_image_dimensions(&bmp_info), (400, 300));

        let mut bmp_topdown = bmp_info.clone();
        bmp_topdown[22..26].copy_from_slice(&(-150i32).to_le_bytes());
        assert_eq!(parse_image_dimensions(&bmp_topdown), (400, 150));

        let mut bmp_core = vec![0u8; 26];
        bmp_core[0..2].copy_from_slice(b"BM");
        bmp_core[14..18].copy_from_slice(&12u32.to_le_bytes());
        bmp_core[18..20].copy_from_slice(&80u16.to_le_bytes());
        bmp_core[20..22].copy_from_slice(&40u16.to_le_bytes());
        assert_eq!(parse_image_dimensions(&bmp_core), (80, 40));

        // 2. Strict single-segment asset vs legacy multi-segment vs traversal
        assert_eq!(
            classify_safe_img_src("assets/0123456789abcdef.bmp").unwrap(),
            ImageSrcKind::Asset("assets/0123456789abcdef.bmp".to_string())
        );
        assert_eq!(
            classify_safe_img_src("assets/sub/nested.png").unwrap(),
            ImageSrcKind::LegacyAsset("assets/sub/nested.png".to_string())
        );
        assert!(classify_safe_img_src("assets/..").is_err());
        assert!(classify_safe_img_src("assets/.").is_err());
        assert!(classify_safe_img_src("assets/../secret.png").is_err());

        // 3. Raster Data URI whitelist (allow bmp, reject tiff/tif/svg/local/UNC/js)
        let bmp_uri = format!("data:image/bmp;base64,{}", STANDARD.encode(&bmp_info));
        assert!(matches!(
            classify_safe_img_src(&bmp_uri).unwrap(),
            ImageSrcKind::RasterDataUri(_)
        ));
        let (decoded, ext, mime) = decode_data_uri_image(&bmp_uri).unwrap();
        assert_eq!(decoded, bmp_info);
        assert_eq!((ext, mime), ("bmp", "image/bmp"));

        for blocked in [
            "data:image/tiff;base64,SUkqAAgAAA==",
            "data:image/tif;base64,SUkqAAgAAA==",
            "data:image/svg+xml;base64,PHN2Zz4=",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            r"\\evil-host\share\leak.png",
            "C:\\Windows\\win.ini",
            "https://example.com/bad url.png",
        ] {
            assert!(
                classify_safe_img_src(blocked).is_err(),
                "expected rejection for {blocked}"
            );
        }

        // 4. Local image ingestion enforces magic bytes and workspace boundary
        let tmp = TempTestDir::new("onedoc_g9_img_local");
        let ws = tmp.path().join("ws");
        fs::create_dir_all(&ws).unwrap();
        let ok_bmp = ws.join("diagram.bmp");
        fs::write(&ok_bmp, &bmp_info).unwrap();
        let uri = read_local_image_data_uri(&ok_bmp, Some(&ws)).expect("valid local BMP failed");
        assert!(uri.starts_with("data:image/bmp;base64,"));

        let outside = tmp.path().join("outside.bmp");
        fs::write(&outside, &bmp_info).unwrap();
        assert!(read_local_image_data_uri(&outside, Some(&ws)).is_err());
        assert!(read_local_image_data_uri(Path::new(r"\\host\share\x.bmp"), Some(&ws)).is_err());
    }
}
