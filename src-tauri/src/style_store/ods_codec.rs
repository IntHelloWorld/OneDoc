use super::validation::{validate_style_id, validate_style_profile};
use super::{INVALID_ODS_ERROR, MAX_ODS_FILE_BYTES, ODS_FORMAT, ODS_SCHEMA_VERSION};
use crate::models::{OdStyleFile, StyleProfile};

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
