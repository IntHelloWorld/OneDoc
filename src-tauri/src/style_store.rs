use crate::models::{OdStyleFile, StyleProfile, TextStyleSpec};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;
use uuid::Uuid;

pub const ODS_FORMAT: &str = "onedoc-style";
pub const ODS_SCHEMA_VERSION: u32 = 1;
pub const INVALID_ODS_ERROR: &str = "该文件不是有效的 OneDoc 样式模板 (.ods) 文件";
const MAX_ODS_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB

pub const BUILTIN_STYLE_IDS: &[&str] = &[
    "modern-report",
    "gov-gbt9704",
    "academic-thesis",
    "bid-proposal",
];

// ============================================================================
// Pure Rust SHA-256 (FIPS 180-4) — Zero C/C++ dependencies (ADR-002)
// ============================================================================

const SHA256_H0: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h = SHA256_H0;
    let bit_len = (data.len() as u64).wrapping_mul(8);

    // Pad message: 0x80, then 0x00 until len % 64 == 56, then 64-bit big-endian bit length
    let rem = data.len() % 64;
    let pad_zeros = if rem < 56 { 55 - rem } else { 119 - rem };
    let mut padded = Vec::with_capacity(data.len() + 1 + pad_zeros + 8);
    padded.extend_from_slice(data);
    padded.push(0x80);
    padded.resize(padded.len() + pad_zeros, 0u8);
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (idx, word) in h.iter().enumerate() {
        out[idx * 4..idx * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = sha256_bytes(data);
    let mut s = String::with_capacity(64);
    for byte in digest {
        s.push(HEX[(byte >> 4) as usize] as char);
        s.push(HEX[(byte & 0x0f) as usize] as char);
    }
    s
}

// ============================================================================
// Canonical JSON & Style Fingerprinting
// ============================================================================

fn write_canonical_json(value: &serde_json::Value, out: &mut String) {
    match value {
        serde_json::Value::Object(map) => {
            out.push('{');
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for (idx, k) in keys.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                if let Ok(key_json) = serde_json::to_string(*k) {
                    out.push_str(&key_json);
                }
                out.push(':');
                write_canonical_json(&map[*k], out);
            }
            out.push('}');
        }
        serde_json::Value::Array(arr) => {
            out.push('[');
            for (idx, item) in arr.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_canonical_json(item, out);
            }
            out.push(']');
        }
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string());
            } else if let Some(f) = n.as_f64() {
                // Match JavaScript JSON.stringify: integral floats (e.g. 210.0, -0.0) emit without ".0"
                if f.is_finite() && f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                    out.push_str(&(f as i64).to_string());
                } else if let Ok(serialized) = serde_json::to_string(n) {
                    out.push_str(&serialized);
                }
            } else if let Ok(serialized) = serde_json::to_string(n) {
                out.push_str(&serialized);
            }
        }
        other => {
            if let Ok(serialized) = serde_json::to_string(other) {
                out.push_str(&serialized);
            }
        }
    }
}

pub fn canonical_json_string(value: &serde_json::Value) -> String {
    let mut out = String::new();
    write_canonical_json(value, &mut out);
    out
}

pub fn compute_style_hash(profile: &StyleProfile) -> String {
    let val = serde_json::to_value(profile).unwrap_or(serde_json::Value::Null);
    let canonical = canonical_json_string(&val);
    sha256_hex(canonical.as_bytes())
}

// ============================================================================
// Atomic File Write & ID / Geometry Validation
// ============================================================================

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

pub fn is_builtin_style_id(id: &str) -> bool {
    BUILTIN_STYLE_IDS.contains(&id)
}

fn is_windows_reserved_name(id: &str) -> bool {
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

pub fn validate_style_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("样式模板 ID 不能为空且长度不得超过 128 个字符".to_string());
    }
    if id.contains("..") || id.contains('/') || id.contains('\\') || id.contains('\0') {
        return Err("样式模板 ID 包含非法路径字符".to_string());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("样式模板 ID 仅允许包含字母、数字、连字符 (-) 和下划线 (_)".to_string());
    }
    if is_windows_reserved_name(id) {
        return Err("样式模板 ID 不能使用系统保留文件名".to_string());
    }
    Ok(id)
}

fn sanitize_legacy_style_id(raw: &str) -> Option<String> {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() || trimmed.len() > 128 || is_windows_reserved_name(&trimmed) {
        None
    } else {
        Some(trimmed)
    }
}

fn validate_text_spec(label: &str, spec: &TextStyleSpec) -> Result<(), String> {
    if !spec.size_pt.is_finite() || spec.size_pt <= 0.0 {
        return Err(format!("样式校验失败：{label}字号必须大于 0pt"));
    }
    if !spec.line_spacing_value.is_finite() || spec.line_spacing_value <= 0.0 {
        return Err(format!("样式校验失败：{label}行距必须大于 0"));
    }
    if !spec.space_before_pt.is_finite()
        || spec.space_before_pt < 0.0
        || !spec.space_after_pt.is_finite()
        || spec.space_after_pt < 0.0
    {
        return Err(format!("样式校验失败：{label}段前段后间距不能为负数"));
    }
    if !spec.first_line_indent_chars.is_finite() || spec.first_line_indent_chars < 0.0 {
        return Err(format!("样式校验失败：{label}首行缩进不能为负数"));
    }
    Ok(())
}

pub fn validate_style_profile(profile: &StyleProfile) -> Result<(), String> {
    let p = &profile.page;
    if !p.width_mm.is_finite() || p.width_mm <= 0.0 {
        return Err("样式校验失败：纸张宽度必须大于 0mm".to_string());
    }
    if !p.height_mm.is_finite() || p.height_mm <= 0.0 {
        return Err("样式校验失败：纸张高度必须大于 0mm".to_string());
    }
    if !p.margin_left_mm.is_finite()
        || p.margin_left_mm < 0.0
        || !p.margin_right_mm.is_finite()
        || p.margin_right_mm < 0.0
        || !p.margin_top_mm.is_finite()
        || p.margin_top_mm < 0.0
        || !p.margin_bottom_mm.is_finite()
        || p.margin_bottom_mm < 0.0
    {
        return Err("样式校验失败：页边距不能为负数或非法数值".to_string());
    }
    if p.margin_left_mm + p.margin_right_mm >= p.width_mm {
        return Err(format!(
            "样式校验失败：左右页边距之和 ({}mm) 必须小于纸张宽度 ({}mm)",
            p.margin_left_mm + p.margin_right_mm,
            p.width_mm
        ));
    }
    if p.margin_top_mm + p.margin_bottom_mm >= p.height_mm {
        return Err(format!(
            "样式校验失败：上下页边距之和 ({}mm) 必须小于纸张高度 ({}mm)",
            p.margin_top_mm + p.margin_bottom_mm,
            p.height_mm
        ));
    }

    let t = &profile.typography;
    validate_text_spec("主标题", &t.title)?;
    validate_text_spec("副标题", &t.subtitle)?;
    validate_text_spec("一级标题", &t.h1)?;
    validate_text_spec("二级标题", &t.h2)?;
    validate_text_spec("三级标题", &t.h3)?;
    validate_text_spec("四级标题", &t.h4)?;
    validate_text_spec("正文", &t.body)?;
    validate_text_spec("引用", &t.quote)?;
    validate_text_spec("题注", &t.caption)?;
    validate_text_spec("表头", &t.table_header)?;
    validate_text_spec("表格单元格", &t.table_cell)?;

    if !profile.table.cell_padding_pt.is_finite() || profile.table.cell_padding_pt < 0.0 {
        return Err("样式校验失败：表格单元格内边距不能为负数".to_string());
    }

    Ok(())
}

// ============================================================================
// .ods File Codec (Strict UTF-8 JSON Wrapper)
// ============================================================================

fn looks_like_binary_or_zip(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return true;
    }
    // Reject ZIP magic headers (e.g. LibreOffice Calc .ods files)
    if bytes.len() >= 4
        && (bytes.starts_with(b"PK\x03\x04")
            || bytes.starts_with(b"PK\x05\x06")
            || bytes.starts_with(b"PK\x07\x08"))
    {
        return true;
    }
    // Reject NUL bytes (binary content)
    bytes.contains(&0u8)
}

pub fn parse_ods_file(bytes: &[u8]) -> Result<OdStyleFile, String> {
    if (bytes.len() as u64) > MAX_ODS_FILE_BYTES || looks_like_binary_or_zip(bytes) {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| INVALID_ODS_ERROR.to_string())?;
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if !trimmed.starts_with('{') {
        return Err(INVALID_ODS_ERROR.to_string());
    }

    let mut parsed: OdStyleFile =
        serde_json::from_str(trimmed).map_err(|_| INVALID_ODS_ERROR.to_string())?;
    if parsed.format != ODS_FORMAT || parsed.schema_version < 1 {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    validate_style_id(&parsed.profile.id).map_err(|_| INVALID_ODS_ERROR.to_string())?;
    validate_style_profile(&parsed.profile)?;

    let effective_ver = parsed
        .profile
        .schema_version
        .unwrap_or(parsed.schema_version)
        .max(1);
    parsed.profile.schema_version = Some(effective_ver);
    Ok(parsed)
}

pub fn serialize_ods_file(profile: &StyleProfile) -> Result<Vec<u8>, String> {
    validate_style_id(&profile.id)?;
    validate_style_profile(profile)?;

    let mut normalized = profile.clone();
    let ver = normalized
        .schema_version
        .unwrap_or(ODS_SCHEMA_VERSION)
        .max(1);
    normalized.schema_version = Some(ver);

    let wrapper = OdStyleFile {
        format: ODS_FORMAT.to_string(),
        schema_version: ODS_SCHEMA_VERSION,
        profile: normalized,
    };
    let mut json =
        serde_json::to_string_pretty(&wrapper).map_err(|e| format!("序列化 .ods 失败: {e}"))?;
    json.push('\n');
    Ok(json.into_bytes())
}

// ============================================================================
// Installed Styles Directory Store (App Data Dir)
// ============================================================================

pub fn app_styles_dir(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("styles"))
}

pub fn list_installed_styles(styles_dir: &Path) -> Result<Vec<StyleProfile>, String> {
    if !styles_dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(styles_dir).map_err(|e| format!("读取模板库目录失败: {e}"))?;
    let mut profiles = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_ods = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("ods"))
            .unwrap_or(false);
        if !is_ods {
            continue;
        }
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > MAX_ODS_FILE_BYTES {
                continue;
            }
        }
        if let Ok(bytes) = fs::read(&path) {
            if let Ok(ods) = parse_ods_file(&bytes) {
                profiles.push(ods.profile);
            }
        }
    }
    profiles.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(profiles)
}

pub fn save_installed_style(
    styles_dir: &Path,
    profile: &StyleProfile,
) -> Result<StyleProfile, String> {
    validate_style_id(&profile.id)?;
    let bytes = serialize_ods_file(profile)?;
    let target = styles_dir.join(format!("{}.ods", profile.id));
    atomic_write(&target, &bytes)?;

    let mut saved = profile.clone();
    saved.schema_version = Some(saved.schema_version.unwrap_or(ODS_SCHEMA_VERSION).max(1));
    Ok(saved)
}

pub fn delete_installed_style(styles_dir: &Path, style_id: &str) -> Result<bool, String> {
    validate_style_id(style_id)?;
    let target = styles_dir.join(format!("{}.ods", style_id));
    if !target.exists() {
        return Ok(false);
    }
    fs::remove_file(&target).map_err(|e| format!("删除样式模板文件失败: {e}"))?;
    Ok(true)
}

pub fn export_style_ods(profile: &StyleProfile, target_path: &Path) -> Result<String, String> {
    let bytes = serialize_ods_file(profile)?;
    atomic_write(target_path, &bytes)?;
    Ok(target_path.to_string_lossy().to_string())
}

pub fn import_style_ods(styles_dir: &Path, source_path: &Path) -> Result<StyleProfile, String> {
    let meta = fs::metadata(source_path).map_err(|e| format!("无法读取模板文件: {e}"))?;
    if !meta.is_file() {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    if meta.len() > MAX_ODS_FILE_BYTES {
        return Err(INVALID_ODS_ERROR.to_string());
    }
    let bytes = fs::read(source_path).map_err(|e| format!("读取模板文件失败: {e}"))?;
    let mut profile = parse_ods_file(&bytes)?.profile;

    // Protect built-in preset IDs from being shadowed on import
    if is_builtin_style_id(&profile.id) {
        let suffix = &Uuid::new_v4().to_string()[..6];
        profile.id = format!("custom-{}-{}", profile.id, suffix);
        profile.category = "custom".to_string();
        if !profile.name.ends_with("(导入)") {
            profile.name = format!("{} (导入)", profile.name);
        }
    }

    save_installed_style(styles_dir, &profile)
}

pub fn migrate_legacy_styles(
    styles_dir: &Path,
    legacy_profiles: Vec<StyleProfile>,
    workspace_root: Option<&Path>,
) -> Result<Vec<StyleProfile>, String> {
    let mut candidates = legacy_profiles;

    if let Some(root) = workspace_root {
        let legacy_dir = root.join(".onedoc").join("styles");
        if legacy_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&legacy_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let is_json = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.eq_ignore_ascii_case("json"))
                        .unwrap_or(false);
                    if !is_json || !path.is_file() {
                        continue;
                    }
                    if let Ok(raw) = fs::read_to_string(&path) {
                        if let Ok(profile) = serde_json::from_str::<StyleProfile>(&raw) {
                            candidates.push(profile);
                        }
                    }
                }
            }
        }
    }

    let mut migrated = Vec::new();
    for mut profile in candidates {
        if validate_style_id(&profile.id).is_err() {
            let Some(clean_id) = sanitize_legacy_style_id(&profile.id) else {
                continue;
            };
            profile.id = clean_id;
        }
        if validate_style_profile(&profile).is_err() {
            continue;
        }
        let target = styles_dir.join(format!("{}.ods", profile.id));
        if target.exists() {
            // Do not overwrite already-installed styles
            continue;
        }
        if let Ok(saved) = save_installed_style(styles_dir, &profile) {
            migrated.push(saved);
        }
    }

    Ok(migrated)
}

// ============================================================================
// RFC 6901 JSON Pointer Flat Style Overrides
// ============================================================================

fn decode_json_pointer(pointer: &str) -> Result<Vec<String>, String> {
    if !pointer.starts_with('/') || pointer.len() <= 1 {
        return Err(format!("非法 JSON Pointer 路径: {pointer}"));
    }
    let mut tokens = Vec::new();
    for raw in pointer[1..].split('/') {
        let mut decoded = String::with_capacity(raw.len());
        let mut chars = raw.chars();
        while let Some(ch) = chars.next() {
            if ch == '~' {
                match chars.next() {
                    Some('1') => decoded.push('/'),
                    Some('0') => decoded.push('~'),
                    _ => return Err(format!("非法 JSON Pointer 转义序列: {pointer}")),
                }
            } else {
                decoded.push(ch);
            }
        }
        tokens.push(decoded);
    }
    Ok(tokens)
}

fn is_known_optional_style_pointer(tokens: &[String]) -> bool {
    match tokens.len() {
        1 => tokens[0] == "schemaVersion",
        2 => {
            (tokens[0] == "headerFooter"
                && matches!(
                    tokens[1].as_str(),
                    "differentFirstPage"
                        | "differentOddEven"
                        | "evenHeaderText"
                        | "firstPageHeaderText"
                        | "firstPageFooterText"
                ))
                || (tokens[0] == "numbering"
                    && matches!(
                        tokens[1].as_str(),
                        "schemeId" | "suffix" | "unnumberedTitles" | "exportMode"
                    ))
        }
        3 => {
            tokens[0] == "typography"
                && matches!(
                    tokens[1].as_str(),
                    "title"
                        | "subtitle"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "h4"
                        | "body"
                        | "quote"
                        | "caption"
                        | "tableHeader"
                        | "tableCell"
                )
                && matches!(
                    tokens[2].as_str(),
                    "keepWithNext" | "borderBottom" | "backgroundColor"
                )
        }
        _ => false,
    }
}

pub fn apply_style_overrides(
    base: &StyleProfile,
    overrides: &BTreeMap<String, serde_json::Value>,
) -> Result<(StyleProfile, Vec<String>), String> {
    if overrides.is_empty() {
        validate_style_profile(base)?;
        return Ok((base.clone(), Vec::new()));
    }

    let mut root = serde_json::to_value(base).map_err(|e| format!("序列化基准样式失败: {e}"))?;
    let mut warnings = Vec::new();

    for (pointer, val) in overrides {
        let tokens = match decode_json_pointer(pointer) {
            Ok(t) => t,
            Err(msg) => {
                warnings.push(format!("忽略非法样式覆写路径 ({msg})"));
                continue;
            }
        };

        let (parents, leaf) = tokens.split_at(tokens.len() - 1);
        let leaf_key = &leaf[0];

        let mut cursor: Option<&mut serde_json::Value> = Some(&mut root);
        for seg in parents {
            cursor = cursor
                .and_then(|v| v.as_object_mut())
                .and_then(|map| map.get_mut(seg));
        }

        let Some(map) = cursor.and_then(|v| v.as_object_mut()) else {
            warnings.push(format!("忽略孤儿样式覆写路径（父节点不存在）: {pointer}"));
            continue;
        };

        if map.contains_key(leaf_key) {
            // Whole-value replacement (including arrays)
            map.insert(leaf_key.clone(), val.clone());
        } else if is_known_optional_style_pointer(&tokens) {
            if !val.is_null() {
                map.insert(leaf_key.clone(), val.clone());
            }
        } else {
            warnings.push(format!("忽略孤儿样式覆写路径（字段不存在）: {pointer}"));
        }
    }

    let effective: StyleProfile = serde_json::from_value(root)
        .map_err(|e| format!("合并样式覆写失败，字段值类型不合法: {e}"))?;
    validate_style_profile(&effective)?;
    Ok((effective, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::sample_gbt9704_style;
    use std::io::Cursor;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn test_sha256_fips_180_4_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        // 56-byte boundary message (forces extra padding block)
        let msg56 = [b'a'; 56];
        assert_eq!(
            sha256_hex(&msg56),
            "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"
        );
    }

    #[test]
    fn test_ods_parse_accepts_valid_and_rejects_fake_libreoffice_zip() {
        let mut style = sample_gbt9704_style();
        style.id = "custom-gov-01".to_string();

        let bytes = serialize_ods_file(&style).expect("serialize_ods_file failed");
        let parsed = parse_ods_file(&bytes).expect("parse_ods_file failed");
        assert_eq!(parsed.format, "onedoc-style");
        assert_eq!(parsed.schema_version, 1);
        assert_eq!(parsed.profile.id, "custom-gov-01");
        assert_eq!(parsed.profile.schema_version, Some(1));

        // Reject LibreOffice Calc .ods (which is a ZIP archive!)
        let mut zip_buf = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut zip_buf);
            zw.start_file("mimetype", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(b"application/vnd.oasis.opendocument.spreadsheet")
                .unwrap();
            zw.finish().unwrap();
        }
        let err = parse_ods_file(zip_buf.get_ref()).unwrap_err();
        assert_eq!(err, INVALID_ODS_ERROR);

        // Reject invalid JSON
        assert_eq!(
            parse_ods_file(b"{not valid json").unwrap_err(),
            INVALID_ODS_ERROR
        );
        // Reject wrong format field
        let wrong_fmt = br#"{"format":"other","schemaVersion":1,"profile":{}}"#;
        assert_eq!(parse_ods_file(wrong_fmt).unwrap_err(), INVALID_ODS_ERROR);
        // Reject schemaVersion = 0
        let wrong_ver = serde_json::to_vec(&OdStyleFile {
            format: ODS_FORMAT.to_string(),
            schema_version: 0,
            profile: style.clone(),
        })
        .unwrap();
        assert_eq!(parse_ods_file(&wrong_ver).unwrap_err(), INVALID_ODS_ERROR);
        // Reject binary garbage
        assert_eq!(
            parse_ods_file(&[0x00, 0xFF, 0xFE, 0x10]).unwrap_err(),
            INVALID_ODS_ERROR
        );
    }

    #[test]
    fn test_style_store_atomic_save_overwrite_delete_and_path_traversal_guard() {
        let dir = std::env::temp_dir().join(format!("onedoc_style_store_{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&dir);

        let mut style = sample_gbt9704_style();
        style.id = "custom-alpha".to_string();
        style.name = "自定义模板 Alpha".to_string();

        // Path traversal rejection
        let mut bad = style.clone();
        bad.id = "../escape".to_string();
        assert!(save_installed_style(&dir, &bad).is_err());
        bad.id = "a\\b".to_string();
        assert!(save_installed_style(&dir, &bad).is_err());
        bad.id = "CON".to_string();
        assert!(save_installed_style(&dir, &bad).is_err());
        assert!(delete_installed_style(&dir, "../escape").is_err());

        // Atomic save + list
        let saved = save_installed_style(&dir, &style).expect("save failed");
        assert_eq!(saved.id, "custom-alpha");
        let ods_file = dir.join("custom-alpha.ods");
        assert!(ods_file.is_file());
        let listed = list_installed_styles(&dir).expect("list failed");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "自定义模板 Alpha");

        // Atomic overwrite on Windows
        style.name = "自定义模板 Alpha v2".to_string();
        save_installed_style(&dir, &style).expect("overwrite failed");
        let listed2 = list_installed_styles(&dir).expect("list2 failed");
        assert_eq!(listed2.len(), 1);
        assert_eq!(listed2[0].name, "自定义模板 Alpha v2");

        // Export + Import (including builtin ID protection)
        let export_path = dir.join("exported.ods");
        export_style_ods(&style, &export_path).expect("export failed");
        assert!(export_path.is_file());
        let imported = import_style_ods(&dir, &export_path).expect("import failed");
        assert_eq!(imported.id, "custom-alpha");

        let builtin = sample_gbt9704_style(); // id = "gov-gbt9704"
        let builtin_export = dir.join("builtin_export.ods");
        export_style_ods(&builtin, &builtin_export).expect("export builtin failed");
        let imported_builtin = import_style_ods(&dir, &builtin_export).expect("import builtin");
        assert_ne!(imported_builtin.id, "gov-gbt9704");
        assert!(imported_builtin.id.starts_with("custom-gov-gbt9704-"));

        // Delete actually removes file from disk
        assert!(delete_installed_style(&dir, "custom-alpha").expect("delete failed"));
        assert!(!ods_file.exists());
        assert!(!delete_installed_style(&dir, "custom-alpha").expect("idempotent delete"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_migrate_legacy_styles_preserves_existing_and_imports_workspace_json() {
        let root = std::env::temp_dir().join(format!("onedoc_migrate_styles_{}", Uuid::new_v4()));
        let styles_dir = root.join("app_styles");
        let ws_root = root.join("ws");
        let ws_styles = ws_root.join(".onedoc").join("styles");
        fs::create_dir_all(&ws_styles).unwrap();

        let mut existing = sample_gbt9704_style();
        existing.id = "custom-shared".to_string();
        existing.name = "已安装新版".to_string();
        save_installed_style(&styles_dir, &existing).unwrap();

        let mut old_dup = existing.clone();
        old_dup.name = "旧版不应覆盖".to_string();

        let mut from_ls = sample_gbt9704_style();
        from_ls.id = "custom-localstorage".to_string();
        from_ls.name = "来自本地存储".to_string();

        let mut from_ws = sample_gbt9704_style();
        from_ws.id = "custom-workspace".to_string();
        from_ws.name = "来自工作区JSON".to_string();
        fs::write(
            ws_styles.join("custom-workspace.json"),
            serde_json::to_string_pretty(&from_ws).unwrap(),
        )
        .unwrap();

        let migrated = migrate_legacy_styles(&styles_dir, vec![old_dup, from_ls], Some(&ws_root))
            .expect("migrate failed");
        assert_eq!(migrated.len(), 2);

        let all = list_installed_styles(&styles_dir).unwrap();
        assert_eq!(all.len(), 3);
        let shared = all.iter().find(|s| s.id == "custom-shared").unwrap();
        assert_eq!(shared.name, "已安装新版");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_apply_style_overrides_pointer_optional_orphan_and_geometry_validation() {
        let base = sample_gbt9704_style();
        let mut overrides = BTreeMap::new();
        overrides.insert(
            "/headerFooter/headerText".to_string(),
            serde_json::json!("自定义项目页眉"),
        );
        overrides.insert(
            "/headerFooter/showHeader".to_string(),
            serde_json::json!(true),
        );
        // Optional field omitted from base JSON must succeed (not treated as orphan!)
        overrides.insert(
            "/headerFooter/differentFirstPage".to_string(),
            serde_json::json!(true),
        );
        overrides.insert(
            "/typography/h1/keepWithNext".to_string(),
            serde_json::json!(true),
        );
        overrides.insert(
            "/numbering/schemeId".to_string(),
            serde_json::json!("academic"),
        );
        overrides.insert(
            "/numbering/unnumberedTitles".to_string(),
            serde_json::json!(["摘要", "参考文献"]),
        );
        // Orphan pointer must warn instead of crashing
        overrides.insert(
            "/legacyRemovedSection/foo".to_string(),
            serde_json::json!(123),
        );
        overrides.insert(
            "/page/nonExistentField".to_string(),
            serde_json::json!("bar"),
        );

        let (effective, warnings) =
            apply_style_overrides(&base, &overrides).expect("valid overrides should succeed");
        assert_eq!(effective.header_footer.header_text, "自定义项目页眉");
        assert!(effective.header_footer.show_header);
        assert_eq!(effective.header_footer.different_first_page, Some(true));
        assert_eq!(effective.typography.h1.keep_with_next, Some(true));
        assert_eq!(effective.numbering.scheme_id.as_deref(), Some("academic"));
        assert_eq!(
            effective.numbering.unnumbered_titles.as_deref(),
            Some(&["摘要".to_string(), "参考文献".to_string()][..])
        );
        assert_eq!(warnings.len(), 2);

        // Invalid printable width (marginLeft + marginRight >= widthMm) must fail!
        let mut bad_width = BTreeMap::new();
        bad_width.insert("/page/marginLeftMm".to_string(), serde_json::json!(120.0));
        bad_width.insert("/page/marginRightMm".to_string(), serde_json::json!(100.0));
        assert!(apply_style_overrides(&base, &bad_width).is_err());

        // Invalid printable height
        let mut bad_height = BTreeMap::new();
        bad_height.insert("/page/marginTopMm".to_string(), serde_json::json!(200.0));
        bad_height.insert("/page/marginBottomMm".to_string(), serde_json::json!(100.0));
        assert!(apply_style_overrides(&base, &bad_height).is_err());

        // Invalid font size <= 0
        let mut bad_font = BTreeMap::new();
        bad_font.insert(
            "/typography/body/sizePt".to_string(),
            serde_json::json!(0.0),
        );
        assert!(apply_style_overrides(&base, &bad_font).is_err());

        // Style fingerprint stability
        let h1 = compute_style_hash(&base);
        let h2 = compute_style_hash(&base);
        let h3 = compute_style_hash(&effective);
        assert_eq!(h1.len(), 64);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);

        // RFC 6901 JSON Pointer unescaping (~1 -> /, ~0 -> ~, so ~01 -> ~1 not /)
        let tokens = decode_json_pointer("/a~1b/c~0d/~01").expect("rfc6901 decode failed");
        assert_eq!(tokens, vec!["a/b", "c~d", "~1"]);
        assert!(decode_json_pointer("").is_err());
        assert!(decode_json_pointer("noLeadingSlash").is_err());
        assert!(decode_json_pointer("/bad~2escape").is_err());

        // Canonical JSON emits integral floats identically to JS JSON.stringify (210.0 -> 210)
        let canon = canonical_json_string(&serde_json::json!({
            "z": 210.0,
            "a": 25.4,
            "negZero": -0.0
        }));
        assert_eq!(canon, r#"{"a":25.4,"negZero":0,"z":210}"#);
    }

    #[test]
    fn test_compute_style_hash_cross_language_golden_vectors() {
        // Golden Vector 1: integer floats (210.0, 297.0, 12.0, 0.0), fractional floats (25.4, 1.25),
        // schemaVersion = Some(1), all Option::None fields omitted.
        let gv1_json = r##"{
            "id": "golden-v1",
            "name": "Golden Style V1",
            "description": "Cross-runtime hash test",
            "category": "report",
            "schemaVersion": 1,
            "page": {
                "size": "A4",
                "widthMm": 210.0,
                "heightMm": 297.0,
                "marginTopMm": 25.4,
                "marginBottomMm": 25.4,
                "marginLeftMm": 28.0,
                "marginRightMm": 28.0
            },
            "headerFooter": {
                "showHeader": true,
                "headerText": "OneDoc",
                "headerBorderBottom": true,
                "showFooter": true,
                "footerText": "",
                "showPageNumber": true,
                "pageNumberFormat": "of_total",
                "pageNumberAlign": "right"
            },
            "colors": {
                "primary": "#1D4ED8",
                "accent": "#2563EB",
                "text": "#1E293B",
                "muted": "#64748B",
                "border": "#CBD5E1",
                "tableHeaderBg": "#1E3A8A",
                "tableZebraBg": "#F8FAFC",
                "calloutBg": "#EFF6FF"
            },
            "typography": {
                "title": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":22.0,"bold":true,"italic":false,"color":"#0F172A","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":0.0,"spaceAfterPt":8.0,"firstLineIndentChars":0.0},
                "subtitle": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":false,"italic":false,"color":"#475569","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.4,"spaceBeforePt":0.0,"spaceAfterPt":16.0,"firstLineIndentChars":0.0},
                "h1": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":16.0,"bold":true,"italic":false,"color":"#1E3A8A","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":16.0,"spaceAfterPt":6.0,"firstLineIndentChars":0.0},
                "h2": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":14.0,"bold":true,"italic":false,"color":"#1E293B","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":12.0,"spaceAfterPt":4.0,"firstLineIndentChars":0.0},
                "h3": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":true,"italic":false,"color":"#334155","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":8.0,"spaceAfterPt":3.0,"firstLineIndentChars":0.0},
                "h4": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.5,"bold":true,"italic":false,"color":"#475569","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":6.0,"spaceAfterPt":2.0,"firstLineIndentChars":0.0},
                "body": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":false,"italic":false,"color":"#1E293B","align":"justify","lineSpacingRule":"multiple","lineSpacingValue":1.5,"spaceBeforePt":0.0,"spaceAfterPt":6.0,"firstLineIndentChars":0.0},
                "quote": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.0,"bold":false,"italic":false,"color":"#334155","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.45,"spaceBeforePt":4.0,"spaceAfterPt":8.0,"firstLineIndentChars":0.0},
                "caption": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":9.5,"bold":true,"italic":false,"color":"#475569","align":"center","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":8.0,"spaceAfterPt":4.0,"firstLineIndentChars":0.0},
                "tableHeader": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.0,"bold":true,"italic":false,"color":"#FFFFFF","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.2,"spaceBeforePt":0.0,"spaceAfterPt":0.0,"firstLineIndentChars":0.0},
                "tableCell": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":9.5,"bold":false,"italic":false,"color":"#1E293B","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":0.0,"spaceAfterPt":0.0,"firstLineIndentChars":0.0}
            },
            "numbering": {
                "enabled": false,
                "h1Pattern": "{n1}. ",
                "h2Pattern": "{n1}.{n2} ",
                "h3Pattern": "{n1}.{n2}.{n3} ",
                "h4Pattern": "{n1}.{n2}.{n3}.{n4} "
            },
            "table": {
                "style": "zebra",
                "borderColor": "#CBD5E1",
                "headerBg": "#1E3A8A",
                "headerTextColor": "#FFFFFF",
                "zebraBg": "#F8FAFC",
                "repeatHeader": true,
                "cellPaddingPt": 4.5
            }
        }"##;
        let gv1: StyleProfile = serde_json::from_str(gv1_json).unwrap();
        let gv1_canon = canonical_json_string(&serde_json::to_value(&gv1).unwrap());
        let gv1_hash = compute_style_hash(&gv1);
        assert!(!gv1_canon.contains("210.0"));
        assert!(gv1_canon.contains("\"widthMm\":210"));
        assert!(gv1_canon.contains("\"marginTopMm\":25.4"));
        assert!(!gv1_canon.contains("differentFirstPage"));
        assert!(!gv1_canon.contains("backgroundColor"));

        // Golden Vector 2: schemaVersion = None (omitted), mixed explicit optional fields (true/false/string)
        // + exact line spacing + Chinese numerals pattern
        let mut gv2 = gv1.clone();
        gv2.id = "golden-v2".to_string();
        gv2.name = "公文黄金样张".to_string();
        gv2.schema_version = None;
        gv2.header_footer.different_first_page = Some(true);
        gv2.header_footer.first_page_header_text = Some("首页页眉".to_string());
        gv2.typography.h1.keep_with_next = Some(true);
        gv2.typography.h1.border_bottom = Some(false);
        gv2.typography.quote.background_color = Some("#EFF6FF".to_string());
        gv2.numbering.enabled = true;
        gv2.numbering.h1_pattern = "{zh1}、".to_string();
        let gv2_canon = canonical_json_string(&serde_json::to_value(&gv2).unwrap());
        let gv2_hash = compute_style_hash(&gv2);
        assert!(!gv2_canon.contains("schemaVersion"));
        assert!(gv2_canon.contains("\"differentFirstPage\":true"));
        assert!(gv2_canon.contains("\"borderBottom\":false"));
        assert!(gv2_canon.contains("\"backgroundColor\":\"#EFF6FF\""));

        assert_eq!(
            gv1_hash,
            "9952696f16c8546163aad0d05b271fe0bb85553d08e35b3a332e62c3881a7db8"
        );
        assert_eq!(
            gv2_hash,
            "b8b121cb3d8d5bb8ac921b4177368c68beb65ce915be3a1302d445455871a24f"
        );
        assert_ne!(gv1_hash, gv2_hash);
    }

    #[test]
    fn test_g6_optional_style_pointer_allowlist_covers_all_profile_optional_fields() {
        fn set_text_spec_options(spec: &mut TextStyleSpec, populate: bool) {
            if populate {
                spec.keep_with_next = Some(true);
                spec.border_bottom = Some(true);
                spec.background_color = Some("#EFF6FF".to_string());
            } else {
                spec.keep_with_next = None;
                spec.border_bottom = None;
                spec.background_color = None;
            }
        }

        fn build_profile(populate_optional: bool) -> StyleProfile {
            let mut p = sample_gbt9704_style();
            if populate_optional {
                p.schema_version = Some(1);
                p.header_footer.different_first_page = Some(true);
                p.header_footer.different_odd_even = Some(true);
                p.header_footer.even_header_text = Some("偶数页眉".to_string());
                p.header_footer.first_page_header_text = Some("首页页眉".to_string());
                p.header_footer.first_page_footer_text = Some("首页页脚".to_string());
                p.numbering.scheme_id = Some("gov".to_string());
                p.numbering.suffix = Some("none".to_string());
                p.numbering.unnumbered_titles =
                    Some(vec!["摘要".to_string(), "参考文献".to_string()]);
                p.numbering.export_mode = Some("text".to_string());
            } else {
                p.schema_version = None;
                p.header_footer.different_first_page = None;
                p.header_footer.different_odd_even = None;
                p.header_footer.even_header_text = None;
                p.header_footer.first_page_header_text = None;
                p.header_footer.first_page_footer_text = None;
                p.numbering.scheme_id = None;
                p.numbering.suffix = None;
                p.numbering.unnumbered_titles = None;
                p.numbering.export_mode = None;
            }
            for spec in [
                &mut p.typography.title,
                &mut p.typography.subtitle,
                &mut p.typography.h1,
                &mut p.typography.h2,
                &mut p.typography.h3,
                &mut p.typography.h4,
                &mut p.typography.body,
                &mut p.typography.quote,
                &mut p.typography.caption,
                &mut p.typography.table_header,
                &mut p.typography.table_cell,
            ] {
                set_text_spec_options(spec, populate_optional);
            }
            p
        }

        fn escape_pointer_token(seg: &str) -> String {
            seg.replace('~', "~0").replace('/', "~1")
        }

        fn collect_optional_diff_pointers(
            some_val: &serde_json::Value,
            none_val: &serde_json::Value,
            prefix: &str,
            out: &mut BTreeMap<String, serde_json::Value>,
        ) {
            if let (Some(some_obj), Some(none_obj)) = (some_val.as_object(), none_val.as_object()) {
                for (k, sv) in some_obj {
                    let ptr = format!("{prefix}/{}", escape_pointer_token(k));
                    match none_obj.get(k) {
                        None => {
                            out.insert(ptr, sv.clone());
                        }
                        Some(nv) => {
                            collect_optional_diff_pointers(sv, nv, &ptr, out);
                        }
                    }
                }
            }
        }

        let all_none = build_profile(false);
        let all_some = build_profile(true);

        let none_json = serde_json::to_value(&all_none).unwrap();
        let some_json = serde_json::to_value(&all_some).unwrap();

        let mut diff_pointers = BTreeMap::new();
        collect_optional_diff_pointers(&some_json, &none_json, "", &mut diff_pointers);

        // 1 (schemaVersion) + 5 (headerFooter) + 4 (numbering) + 11 * 3 (typography) = 43 optional pointers
        assert_eq!(
            diff_pointers.len(),
            43,
            "unexpected count of optional StyleProfile pointers: {:?}",
            diff_pointers.keys().collect::<Vec<_>>()
        );

        for ptr in diff_pointers.keys() {
            let tokens = decode_json_pointer(ptr).expect("valid RFC 6901 pointer");
            assert!(
                is_known_optional_style_pointer(&tokens),
                "is_known_optional_style_pointer is missing optional StyleProfile field: {ptr}"
            );
        }

        // Applying all 43 optional overrides onto all_none must succeed with ZERO warnings
        // and produce the exact same canonical hash as all_some!
        let (effective, warnings) = apply_style_overrides(&all_none, &diff_pointers)
            .expect("applying all known optional pointers must succeed");
        assert!(
            warnings.is_empty(),
            "known optional pointers must emit zero warnings, got: {warnings:?}"
        );
        assert_eq!(
            compute_style_hash(&effective),
            compute_style_hash(&all_some)
        );

        // Explicit null on a known optional pointer is accepted cleanly without warning and remains None
        let mut null_override = BTreeMap::new();
        null_override.insert(
            "/headerFooter/differentFirstPage".to_string(),
            serde_json::Value::Null,
        );
        let (after_null, null_warnings) =
            apply_style_overrides(&all_none, &null_override).expect("null optional override");
        assert!(null_warnings.is_empty());
        assert_eq!(after_null.header_footer.different_first_page, None);

        // Unknown pointer must NOT be allowlisted and must emit an orphan warning
        let unknown_tokens = decode_json_pointer("/headerFooter/nonExistentOptional").unwrap();
        assert!(!is_known_optional_style_pointer(&unknown_tokens));
    }
}
