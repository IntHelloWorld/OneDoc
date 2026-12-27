//! Closed inventory of passive PNG images. Only images referenced by
//! the retained Word run can enter the writing package.
use super::{SafeZipEntry, SanitizedDotxShell, SanitizedRel, REL_NS};
use crate::common::image::sniff_image_format;
use crate::common::zip_guard::resolve_ooxml_target;
use std::collections::HashSet;

const BAD: &str = "固定区图片缺失、引用冲突或无法安全原样保留";

fn image(rel: &SanitizedRel) -> bool {
    rel.rel_type.strip_prefix(REL_NS) == Some("/image")
}

fn target(rel: &SanitizedRel) -> Result<String, String> {
    let file = rel.target.strip_prefix("media/").ok_or(BAD)?;
    let stem = file.strip_suffix(".png").ok_or(BAD)?;
    if stem.is_empty()
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(BAD.into());
    }
    Ok(format!("word/{}", rel.target))
}

pub(super) fn original(
    entries: &[SafeZipEntry],
    rels: &[SanitizedRel],
    shell: &SanitizedDotxShell,
) -> Result<(), String> {
    for link in shell.doc_rels.iter().filter(|r| image(r)) {
        let path = target(link)?;
        let mut sources = rels.iter().filter(|r| {
            r.id == link.id
                || resolve_ooxml_target("word", &r.target).as_deref() == Some(path.as_str())
        });
        let source = sources.next().ok_or(BAD)?;
        if !image(source)
            || source.target != link.target
            || source.id != link.id
            || sources.next().is_some()
        {
            return Err(BAD.into());
        }
        let raw = entries.iter().find(|e| e.name == path).ok_or(BAD)?;
        if shell.media.get(&path) != Some(&raw.bytes)
            || entries.iter().any(|e| {
                e.name == format!("word/media/_rels/{}.rels", &link.target["media/".len()..])
            })
        {
            return Err(BAD.into());
        }
    }
    Ok(())
}

// The range sanitizer sees only the first physical gap. After comparing
// every later child with the source, retire only its proven image links.
// A link also used by fixed XML stays live. The full original inventory
// was checked above and the retained one must still pass validate().
pub(super) fn remove_writing_links(
    shell: &mut SanitizedDotxShell,
    writing: &HashSet<String>,
    fixed: &[String],
) -> Result<(), String> {
    let mut removed = HashSet::new();
    for link in shell.doc_rels.iter().filter(|r| image(r)) {
        if fixed.contains(&link.id) {
            continue;
        }
        if !writing.contains(&link.id) || !removed.insert(link.id.clone()) {
            return Err(BAD.into());
        }
        shell.media.remove(&target(link)?).ok_or(BAD)?;
    }
    if !removed.is_empty() {
        shell
            .doc_rels
            .retain(|r| !image(r) || !removed.contains(&r.id));
        if shell.media.is_empty() && shell.media_exts.remove("png").as_deref() != Some("image/png")
        {
            return Err(BAD.into());
        }
    }
    Ok(())
}

// The direct style-only pass has already dropped document images. Restore
// the range extractor's audited image set and prove its sole owner below.
pub(super) fn transfer(
    shell: &mut SanitizedDotxShell,
    checked: &mut SanitizedDotxShell,
) -> Result<(), String> {
    if !shell.media.is_empty() || !shell.media_exts.is_empty() {
        return Err(BAD.into());
    }
    for link in checked.doc_rels.iter().filter(|r| image(r)) {
        if shell.doc_rels.iter().any(|r| r.id == link.id) {
            return Err(BAD.into());
        }
        shell.doc_rels.push(link.clone());
    }
    shell.media = std::mem::take(&mut checked.media);
    shell.media_exts = std::mem::take(&mut checked.media_exts);
    Ok(())
}

pub(super) fn bindings(shell: &SanitizedDotxShell) -> Result<(), String> {
    for (name, ns) in [
        ("xmlns:v", "urn:schemas-microsoft-com:vml"),
        ("xmlns:o", "urn:schemas-microsoft-com:office:office"),
        ("xmlns:w10", "urn:schemas-microsoft-com:office:word"),
        ("xmlns:r", REL_NS),
    ] {
        let mut bindings = shell
            .doc_root_attrs
            .iter()
            .chain(&shell.body_attrs)
            .filter(|(key, _)| key == name);
        if bindings.next().map(|(_, v)| v.as_str()) != Some(ns) || bindings.next().is_some() {
            return Err(BAD.into());
        }
    }
    if [&shell.prefix_xml, &shell.suffix_xml]
        .iter()
        .any(|xml| xml.contains("w14:anchorId"))
        && !shell
            .doc_root_attrs
            .iter()
            .chain(&shell.body_attrs)
            .any(|(name, ns)| {
                name == "xmlns:w14" && ns == "http://schemas.microsoft.com/office/word/2010/wordml"
            })
    {
        return Err(BAD.into());
    }
    Ok(())
}

pub(super) fn validate(
    shell: &SanitizedDotxShell,
    owners: Vec<String>,
) -> Result<Vec<(String, String)>, String> {
    let mut links = std::collections::HashMap::new();
    let mut seen = std::collections::HashSet::new();
    for link in shell.doc_rels.iter().filter(|r| image(r)) {
        let path = target(link)?;
        if !seen.insert(path.clone()) || links.insert(link.id.as_str(), path).is_some() {
            return Err(BAD.into());
        }
    }
    if owners.len() != links.len()
        || owners.len() != shell.media.len()
        || shell.media_exts.len() != usize::from(!owners.is_empty())
        || (!owners.is_empty()
            && shell.media_exts.get("png").map(String::as_str) != Some("image/png"))
    {
        return Err(BAD.into());
    }
    owners
        .into_iter()
        .map(|id| {
            let path = links.remove(id.as_str()).ok_or(BAD)?;
            let bytes = shell.media.get(&path).ok_or(BAD)?;
            if sniff_image_format(bytes) != Some(("png", "image/png"))
                || bytes.get(8..16) != Some(&b"\0\0\0\rIHDR"[..])
                || !bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
            {
                return Err(BAD.into());
            }
            Ok((id, path))
        })
        .collect()
}
