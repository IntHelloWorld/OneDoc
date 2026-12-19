//! Source stories can be rebuilt after stripping objects. Managed packages may
//! be pinned or copied verbatim, so inspect every raw part before filtering.
use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::SafeZipEntry;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

pub(super) const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

pub(super) fn is_embedding_path(name: &str) -> bool {
    name.split('/')
        .any(|part| part.eq_ignore_ascii_case("embeddings"))
}

// Match standalone elements even with a rebound prefix or the alternate
// capitalization used by Office VML. Keep ordinary m:oMath and images.
pub(super) fn is_object_tag(local: &[u8]) -> bool {
    [
        "object",
        "oleObject",
        "objectEmbed",
        "objectLink",
        "control",
        "ocx",
    ]
    .iter()
    .any(|tag| local.eq_ignore_ascii_case(tag.as_bytes()))
}

pub(super) fn is_object_relation(kind: &str) -> bool {
    let kind = kind.trim();
    let kind = kind.rsplit_once('/').map_or(kind, |(_, part)| part);
    kind.eq_ignore_ascii_case("oleObject")
        || kind.eq_ignore_ascii_case("package")
        || kind.eq_ignore_ascii_case("control")
}

fn declares_object(e: &BytesStart<'_>) -> Result<bool, String> {
    let name = e.name();
    let local = local_name_bytes(name.as_ref());
    if is_object_tag(local) {
        return Ok(true);
    }
    let rel = local.eq_ignore_ascii_case(b"Relationship");
    if !rel && !local.eq_ignore_ascii_case(b"Default") && !local.eq_ignore_ascii_case(b"Override") {
        return Ok(false);
    }
    for attr in e.attributes() {
        let attr = attr.map_err(|err| format!("模板包声明属性无效: {err}"))?;
        let key = local_name_bytes(attr.key.as_ref());
        let value = attr
            .unescape_value()
            .map_err(|err| format!("模板包声明转义无效: {err}"))?;
        if rel && key.eq_ignore_ascii_case(b"Type") && is_object_relation(&value) {
            return Ok(true);
        }
        if !rel && key.eq_ignore_ascii_case(b"ContentType") {
            let mime = value
                .split_once(';')
                .map_or(value.as_ref(), |(mime, _)| mime);
            let mime = mime.trim().to_ascii_lowercase();
            if mime.ends_with(".oleobject") || mime == "application/x-ole-storage" {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn has_object_markup(entry: &SafeZipEntry) -> Result<bool, String> {
    let xml = std::str::from_utf8(&entry.bytes)
        .map_err(|_| format!("模板部件 {} 不是合法 UTF-8", entry.name))?;
    let mut reader = Reader::from_str(xml);
    loop {
        match reader
            .read_event()
            .map_err(|err| format!("模板部件 {} 解析失败: {err}", entry.name))?
        {
            Event::Start(ref e) | Event::Empty(ref e) if declares_object(e)? => return Ok(true),
            Event::DocType(_) => return Err(format!("模板部件 {} 含不支持的 DTD", entry.name)),
            Event::Eof => return Ok(false),
            _ => {}
        }
    }
}

pub(super) fn validate_managed_parts(entries: &[SafeZipEntry]) -> Result<(), String> {
    for entry in entries.iter().filter(|e| !e.is_dir) {
        let path = entry.name.to_ascii_lowercase();
        let xml = path.ends_with(".xml")
            || path.ends_with(".rels")
            || path.ends_with(".vml")
            || entry.bytes.trim_ascii_start().starts_with(b"<");
        if is_embedding_path(&path)
            || path.ends_with(".bin")
            || entry.bytes.starts_with(&OLE2_MAGIC)
            || entry.bytes.starts_with(b"PK\x03\x04")
            || (xml && has_object_markup(entry)?)
        {
            return Err(format!(
                "安全拦截：受管模板包含嵌入对象、二进制附件或对象链接 ({})，请从原始 Word 文档重新制作模板",
                entry.name
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "embedded_objects_tests.rs"]
mod tests;
