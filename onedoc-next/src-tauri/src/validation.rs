use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

pub const MAX_FILE_BYTES: usize = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_PIXELS: u64 = 16_777_216;

// Serde can decode named structs from positional arrays and unit enums from
// single-entry null maps. The v1 format uses named objects and no nulls.
fn valid_shape(value: &serde_json::Value) -> bool {
    use serde_json::Value;
    match value {
        Value::Object(fields) => fields
            .iter()
            .all(|(key, child)| match (key.as_str(), child) {
                ("blocks", Value::Array(blocks)) => blocks.iter().all(valid_shape),
                ("items", Value::Array(items)) => items.iter().all(Value::is_string),
                ("rows", Value::Array(rows)) => rows.iter().all(|row| {
                    row.as_array()
                        .is_some_and(|cells| cells.iter().all(Value::is_string))
                }),
                _ => valid_shape(child),
            }),
        Value::Array(_) | Value::Null => false,
        Value::Bool(_) | Value::Number(_) | Value::String(_) => true,
    }
}

pub fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err("文件超过 80 MiB".into());
    }
    {
        let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        if !value.is_object() || !valid_shape(&value) {
            return Err("文件须使用命名字段且不允许空值".into());
        }
    }
    // Decode the original bytes so duplicate members remain visible to Serde.
    serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

pub fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || v == b'-' || v == b'_')
    {
        return Err("无效标识符".into());
    }
    Ok(())
}

pub fn check_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') != name
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
    {
        return Err("名称须为 1 至 80 个字符，首尾不能有空格".into());
    }
    check_text(name)
}

pub fn check_text(text: &str) -> Result<(), String> {
    if text.chars().any(|c| {
        (c < ' ' && !matches!(c, '\t' | '\n' | '\r')) || matches!(c, '\u{fffe}' | '\u{ffff}')
    }) {
        return Err("存在无法写入 Word 的字符".into());
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub enum ImageMime {
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/jpeg")]
    Jpeg,
}

fn check_dimensions(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("图片尺寸超出范围".into());
    }
    Ok(())
}

pub struct CheckedImage {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

pub fn check_image(mime: ImageMime, data: &str) -> Result<CheckedImage, String> {
    if data.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("图片不能超过 8 MiB".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "图片编码无效")?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("图片不能超过 8 MiB".into());
    }
    let (width, height) = match mime {
        ImageMime::Png => {
            if !bytes.ends_with(b"IEND\xae\x42\x60\x82") {
                return Err("PNG 图片不完整".into());
            }
            let mut reader = png::Decoder::new(Cursor::new(&bytes))
                .read_info()
                .map_err(|_| "PNG 文件头无效")?;
            let info = reader.info();
            check_dimensions(info.width, info.height)?;
            if info.animation_control.is_some() {
                return Err("不支持动画 PNG".into());
            }
            let size = reader.output_buffer_size().ok_or("PNG 尺寸无效")?;
            reader
                .next_frame(&mut vec![0; size])
                .map_err(|_| "PNG 图片损坏")?;
            reader.finish().map_err(|_| "PNG 图片不完整")?;
            (reader.info().width, reader.info().height)
        }
        ImageMime::Jpeg => {
            if !bytes.ends_with(&[0xff, 0xd9]) {
                return Err("JPEG 图片不完整".into());
            }
            let mut reader = jpeg_decoder::Decoder::new(Cursor::new(&bytes));
            reader.read_info().map_err(|_| "JPEG 文件头无效")?;
            let info = reader.info().ok_or("JPEG 信息缺失")?;
            check_dimensions(info.width.into(), info.height.into())?;
            reader.decode().map_err(|_| "JPEG 图片损坏")?;
            (info.width.into(), info.height.into())
        }
    };
    Ok(CheckedImage {
        bytes,
        width,
        height,
    })
}
