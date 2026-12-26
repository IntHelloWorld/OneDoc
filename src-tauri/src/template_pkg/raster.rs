//! Decode before admitting replacement bytes into the draft. A MIME hint,
//! recognizable header or the compiler's fallback dimensions are insufficient.
use crate::common::image::{decode_data_uri_image, sniff_image_format};
use crate::template_pkg::MAX_DOTX_ARCHIVE_BYTES;
use std::io::Cursor;

const INVALID: &str = "请使用完整的静态 PNG 或 JPEG 图片，且不得超过模板大小限制";
const MAX_PIXELS: u32 = 16_777_216;

pub(crate) fn validate(src: &str) -> Result<(), String> {
    if !(src.starts_with("data:image/png;base64,") || src.starts_with("data:image/jpeg;base64,"))
        || src.bytes().any(|c| c.is_ascii_whitespace())
    {
        return Err(INVALID.into());
    }
    let (bytes, ext, mime) = decode_data_uri_image(src)?;
    if !src.starts_with(&format!("data:{mime};base64,"))
        || sniff_image_format(&bytes) != Some((ext, mime))
    {
        return Err(INVALID.into());
    }
    validate_bytes(&bytes)
}

pub(super) fn validate_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES {
        return Err(INVALID.into());
    }
    match sniff_image_format(bytes) {
        Some(("png", _)) => decode_png(bytes),
        Some(("jpg", _)) => decode_jpeg(bytes),
        _ => Err(INVALID),
    }
    .map_err(str::to_owned)
}

fn dimensions(width: u32, height: u32) -> Result<usize, &'static str> {
    match width.checked_mul(height) {
        Some(pixels @ 1..=MAX_PIXELS) => Ok(pixels as usize),
        _ => Err("图片尺寸无效或超过 16,777,216 像素"),
    }
}

fn decode_png(bytes: &[u8]) -> Result<(), &'static str> {
    let mut cursor = Cursor::new(bytes);
    let mut options = png::DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    options.set_ignore_text_chunk(true);
    options.set_ignore_iccp_chunk(true);
    let mut decoder = png::Decoder::new_with_options(&mut cursor, options);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let info = decoder.read_header_info().map_err(|_| INVALID)?;
    dimensions(info.width, info.height)?;
    let mut reader = decoder.read_info().map_err(|_| INVALID)?;
    if reader.info().animation_control.is_some() || reader.info().frame_control.is_some() {
        return Err(INVALID);
    }
    // Decode all scanlines, including Adam7 passes, without retaining an
    // extra copy of the frame. Consume trailing chunks and validate IEND.
    while reader.next_interlaced_row().map_err(|_| INVALID)?.is_some() {}
    reader.finish().map_err(|_| INVALID)?;
    if cursor.position() != bytes.len() as u64 {
        return Err(INVALID);
    }
    Ok(())
}

fn decode_jpeg(mut bytes: &[u8]) -> Result<(), &'static str> {
    if !bytes.ends_with(&[0xff, 0xd9]) {
        return Err(INVALID);
    }
    let mut decoder = jpeg_decoder::Decoder::new(&mut bytes);
    decoder.set_max_decoding_buffer_size(MAX_PIXELS as usize * 4);
    decoder.read_info().map_err(|_| INVALID)?;
    let info = decoder.info().ok_or(INVALID)?;
    let pixels = dimensions(info.width.into(), info.height.into())?;
    let decoded = decoder.decode().map_err(|_| INVALID)?;
    if decoded.len() != pixels * info.pixel_format.pixel_bytes() || !bytes.is_empty() {
        return Err(INVALID);
    }
    Ok(())
}
