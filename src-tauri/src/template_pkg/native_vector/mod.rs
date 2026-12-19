//! Native fixed-story media never enter the editor's raster or data-URI paths.
mod emf;
mod references;
mod wmf;

#[cfg(test)]
mod tests;

use super::SanitizedDotxShell;
use crate::common::image::sniff_image_format;
use crate::ooxml::spec::{PKG_CONTENT_TYPES_NS, REL_IMAGE};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;
use std::collections::{BTreeMap, HashMap, HashSet};

type Format = (&'static str, &'static str);
type Candidates = BTreeMap<String, (Vec<u8>, &'static str, &'static str)>;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_RECORDS: usize = 4096;
const MAX_VERTICES: usize = 16384;
const MAX_COORD: u32 = 16384;
const MAX_WORK: u64 = 64 * 1024 * 1024;
const BAD_XML: &str = "矢量图的包声明无效或有歧义";

pub(super) fn format_of(path: &str) -> Option<Format> {
    let (_, ext) = path.rsplit_once('.')?;
    if ext.eq_ignore_ascii_case("emf") {
        Some(("emf", "image/x-emf"))
    } else if ext.eq_ignore_ascii_case("wmf") {
        Some(("wmf", "image/x-wmf"))
    } else {
        None
    }
}

pub(super) fn dimensions(ext: &str, bytes: &[u8]) -> Option<(u32, u32)> {
    match ext {
        "emf" => emf::dimensions(bytes),
        "wmf" => wmf::dimensions(bytes),
        _ => None,
    }
}

pub(super) fn is_internal_image(kind: &str, mode: &str, target: &str, path: &str) -> bool {
    kind == REL_IMAGE
        && matches!(mode, "" | "Internal")
        && path.strip_prefix("word/") == Some(target)
}

/// Read the two flat OPC tables with real namespaces and unique, unqualified attributes.
/// Never infer a media declaration from a local-name or substring match.
fn read_table(
    xml: &[u8],
    ns: &str,
    root: &str,
    mut row: impl FnMut(&BytesStart<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = NsReader::from_reader(xml);
    let mut depth = 0usize;
    let mut seen_root = false;
    loop {
        let (binding, ev) = reader.read_resolved_event().map_err(|_| BAD_XML)?;
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                if binding != ResolveResult::Bound(Namespace(ns.as_bytes())) {
                    return Err(BAD_XML.into());
                }
                for attr in e.attributes() {
                    let attr = attr.map_err(|_| BAD_XML)?;
                    if attr.key.as_ref().contains(&b':')
                        && !attr.key.as_ref().starts_with(b"xmlns:")
                    {
                        return Err(BAD_XML.into());
                    }
                }
                match depth {
                    0 if !seen_root && e.local_name().as_ref() == root.as_bytes() => {
                        seen_root = true
                    }
                    1 => row(e)?,
                    _ => return Err(BAD_XML.into()),
                }
                if matches!(ev, Event::Start(_)) {
                    depth += 1;
                }
            }
            Event::End(_) if depth > 0 => depth -= 1,
            Event::Decl(_) if !seen_root => {}
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Comment(_) => {}
            Event::Eof if depth == 0 && seen_root => return Ok(()),
            _ => return Err(BAD_XML.into()),
        }
    }
}

fn attribute(e: &BytesStart<'_>, name: &str) -> Result<String, String> {
    let attr = e
        .try_get_attribute(name)
        .map_err(|_| BAD_XML)?
        .ok_or(BAD_XML)?;
    let value = std::str::from_utf8(&attr.value).map_err(|_| BAD_XML)?;
    if value.is_empty() || value.contains('&') {
        return Err(BAD_XML.into());
    }
    Ok(value.to_string())
}

fn declarations(xml: &[u8]) -> Result<HashMap<String, String>, String> {
    let mut types = HashMap::new();
    read_table(xml, PKG_CONTENT_TYPES_NS, "Types", |e| {
        let key = match e.local_name().as_ref() {
            b"Default" => {
                let extension = attribute(e, "Extension")?;
                if !extension.bytes().all(|c| c.is_ascii_alphanumeric()) {
                    return Err(BAD_XML.into());
                }
                extension
            }
            b"Override" => {
                let part = attribute(e, "PartName")?;
                if !part.starts_with('/') {
                    return Err(BAD_XML.into());
                }
                part
            }
            _ => return Err(BAD_XML.into()),
        };
        let mime = attribute(e, "ContentType")?;
        if types.insert(key.to_ascii_lowercase(), mime).is_some() {
            return Err(BAD_XML.into());
        }
        Ok(())
    })?;
    Ok(types)
}

fn sanitize_vector(
    path: &str,
    (ext, mime): Format,
    data: &[u8],
    types: &HashMap<String, String>,
) -> Result<Vec<u8>, String> {
    let stem = path
        .strip_prefix("word/media/")
        .and_then(|s| s.rsplit_once('.'))
        .ok_or(BAD_XML)?
        .0;
    if stem.is_empty()
        || stem.len() > 128
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("矢量图内部路径无效".into());
    }
    let default = types.get(ext);
    let part = types.get(&format!("/{}", path.to_ascii_lowercase()));
    if (default.is_none() && part.is_none())
        || [default, part].into_iter().flatten().any(|s| s != mime)
    {
        return Err("矢量图扩展名与内容类型不匹配".into());
    }
    if data.len() > MAX_BYTES {
        return Err("单个矢量图超过 4 MiB".into());
    }
    match ext {
        "emf" => emf::sanitize(data),
        "wmf" => {
            wmf::validate(data)?;
            Ok(data.to_vec())
        }
        _ => unreachable!("closed native vector formats"),
    }
}

pub(super) fn collect_media(
    entries: &HashMap<String, Vec<u8>>,
    warnings: &mut Vec<String>,
) -> Result<Candidates, String> {
    let mut media = BTreeMap::new();
    let mut paths = HashSet::new();
    let types = match entries.get("[Content_Types].xml") {
        Some(raw) if entries.keys().any(|p| format_of(p).is_some()) => declarations(raw)?,
        _ => HashMap::new(),
    };
    for (path, bytes) in entries {
        if let Some(format) = format_of(path) {
            if !paths.insert(path.to_ascii_lowercase()) {
                return Err("矢量图路径存在大小写冲突".into());
            }
            if !path.starts_with("word/media/") {
                warnings.push(format!("安全清理：已跳过非法矢量图路径 ({path})"));
                continue;
            }
            match sanitize_vector(path, format, bytes, &types) {
                Ok(clean) => {
                    if clean.len() != bytes.len() {
                        warnings.push(format!(
                            "安全清理：已移除重复的 WMF 兼容副本，保留 EMF 主图 ({path})"
                        ));
                    }
                    media.insert(path.clone(), (clean, format.0, format.1));
                }
                Err(reason) => warnings.push(format!("安全清理：已剔除矢量图 ({path})，{reason}")),
            }
        } else if path.starts_with("word/media/") {
            if let Some((ext, mime)) = sniff_image_format(bytes) {
                media.insert(path.clone(), (bytes.clone(), ext, mime));
            } else {
                warnings.push(format!("安全清理：已剔除非安全栅格媒体 ({path})"));
            }
        }
    }
    Ok(media)
}

pub(super) fn validate_retained(
    shell: &SanitizedDotxShell,
    entries: &HashMap<String, Vec<u8>>,
    managed: bool,
) -> Result<(), String> {
    // Managed bytes can also be pinned as-is. A managed package must already
    // contain exactly the approved primary images, never an unexamined copy.
    if managed {
        for (path, data) in entries {
            if format_of(path).is_some() && shell.media.get(path) != Some(data) {
                return Err(format!("安全拦截：模板包含未清理或未引用的矢量图 ({path})"));
            }
        }
    }
    if shell.media.keys().any(|p| format_of(p).is_some()) {
        references::validate(shell, entries)?;
    }
    Ok(())
}
