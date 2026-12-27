//! Native slots carry only self-contained layout parts. Check original bytes
//! before the shared sanitizer can prune links, and check every reopened shell.
use super::{SafeZipEntry, SanitizedDotxShell, REL_NS, W_NS};
use crate::ooxml::spec::{
    A_NS, CT_FONT_TABLE, CT_FOOTER, CT_HEADER, CT_NUMBERING, CT_SETTINGS, CT_STYLES, CT_THEME,
    PKG_CONTENT_TYPES_NS, PKG_RELS_NS,
};
use crate::template_pkg::{
    body_sanitize::VML_OFFICE_NS, is_word_footer_part_path, is_word_header_part_path,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;
use std::collections::HashMap;

const STRICT_REL_NS: &str = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const BAD_TYPES: &str = "原生固定区的版式部件类型声明无效或重复";

fn layout(path: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match path {
        p if is_word_footer_part_path(p) => (CT_FOOTER, W_NS, "ftr"),
        p if is_word_header_part_path(p) => (CT_HEADER, W_NS, "hdr"),
        "word/styles.xml" => (CT_STYLES, W_NS, "styles"),
        "word/numbering.xml" => (CT_NUMBERING, W_NS, "numbering"),
        "word/settings.xml" => (CT_SETTINGS, W_NS, "settings"),
        "word/fontTable.xml" => (CT_FONT_TABLE, W_NS, "fonts"),
        p if p.starts_with("word/theme/") && p.ends_with(".xml") => (CT_THEME, A_NS, "theme"),
        _ => return None,
    })
}

fn check_part(path: &str, xml: &[u8]) -> Result<(), String> {
    let (_, namespace, root) = layout(path).ok_or(BAD_TYPES)?;
    let invalid = || format!("原生固定区的版式部件 {path} 无效");
    let mut reader = NsReader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut seen = false;
    let mut depth = 0usize;
    loop {
        match reader.read_event().map_err(|_| invalid())? {
            Event::Start(e) => {
                let (binding, name) = reader.resolve_element(e.name());
                if depth == 0 {
                    if seen
                        || name.as_ref() != root.as_bytes()
                        || binding != ResolveResult::Bound(Namespace(namespace.as_bytes()))
                    {
                        return Err(invalid());
                    }
                    seen = true;
                }
                if matches!(
                    path,
                    "word/settings.xml" | "word/styles.xml" | "word/numbering.xml"
                ) && matches!(name.as_ref(), b"AlternateContent" | b"Choice" | b"Fallback")
                {
                    return Err(format!("原生固定区不能保留 {path} 中的备用设置分支"));
                }
                if matches!(name.as_ref(), b"vanish" | b"webHidden" | b"specVanish") {
                    return Err(format!("原生固定区暂不支持 {path} 中的隐藏文字属性"));
                }
                if matches!(
                    name.as_ref(),
                    b"embedRegular" | b"embedBold" | b"embedItalic" | b"embedBoldItalic"
                ) {
                    return Err(format!("原生固定区暂不支持 {path} 中的嵌入字体"));
                }
                for attr in e.attributes() {
                    let attr = attr.map_err(|_| invalid())?;
                    // The style resolver reads Word values by local name.
                    // Do not let a foreign attribute shadow a checked value.
                    if path == "word/styles.xml"
                        && binding == ResolveResult::Bound(Namespace(W_NS.as_bytes()))
                        && crate::common::xml::local_name_bytes(attr.key.as_ref()) == b"val"
                        && attr.key.as_ref() != b"w:val"
                    {
                        return Err(invalid());
                    }
                    if attr.key.as_namespace_binding().is_some() {
                        // NsReader resolves the literal URI bytes. Never let
                        // escaped aliases conceal a relationship namespace.
                        if attr.value.contains(&b'&') {
                            return Err(invalid());
                        }
                        continue;
                    }
                    let (space, key) = reader.resolve_attribute(attr.key);
                    let linked = match space {
                        ResolveResult::Bound(Namespace(uri)) => {
                            [REL_NS, STRICT_REL_NS, PKG_RELS_NS]
                                .iter()
                                .any(|n| uri == n.as_bytes())
                                || (uri == VML_OFFICE_NS.as_bytes() && key.as_ref() == b"relid")
                        }
                        ResolveResult::Unknown(_) => return Err(invalid()),
                        ResolveResult::Unbound => false,
                    };
                    if linked || attr.key.as_ref().starts_with(b"r:") {
                        return Err(format!("原生固定区暂不支持 {path} 中的间接关系"));
                    }
                }
                depth += 1;
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or_else(invalid)?,
            Event::Text(t) if depth > 0 || t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Decl(_) if !seen => {}
            Event::Comment(_) => {}
            Event::Eof if seen && depth == 0 => return Ok(()),
            _ => return Err(invalid()),
        }
    }
}

// Neither an Override nor a Relationship is authoritative outside its
// own flat OPC table. Local names alone would also accept foreign markup.
fn read_table(
    xml: &[u8],
    namespace: &str,
    root: &[u8],
    mut row: impl FnMut(&BytesStart<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let mut reader = NsReader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut seen = false;
    let mut depth = 0usize;
    loop {
        let (binding, event) = reader.read_resolved_event().map_err(|_| BAD_TYPES)?;
        match event {
            Event::Start(e) => {
                if binding != ResolveResult::Bound(Namespace(namespace.as_bytes())) {
                    return Err(BAD_TYPES.into());
                }
                match depth {
                    0 if !seen && e.local_name().as_ref() == root => seen = true,
                    1 => row(&e)?,
                    _ => return Err(BAD_TYPES.into()),
                }
                depth += 1;
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or(BAD_TYPES)?,
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            Event::Decl(_) if !seen => {}
            Event::Comment(_) => {}
            Event::Eof if seen && depth == 0 => return Ok(()),
            _ => return Err(BAD_TYPES.into()),
        }
    }
}

pub(super) fn check_document_rels(xml: &str) -> Result<(), String> {
    read_table(xml.as_bytes(), PKG_RELS_NS, b"Relationships", |e| {
        if e.local_name().as_ref() != b"Relationship" {
            return Err(BAD_TYPES.into());
        }
        Ok(())
    })
    .map_err(|_| "原稿文档的关系声明无效".into())
}

// An application/xml default cannot replace a typed Override.
fn overrides(xml: &[u8]) -> Result<HashMap<String, String>, String> {
    let mut types = HashMap::new();
    read_table(xml, PKG_CONTENT_TYPES_NS, b"Types", |e| {
        match e.local_name().as_ref() {
            b"Default" => {
                if e.try_get_attribute("Extension")
                    .map_err(|_| BAD_TYPES)?
                    .is_some_and(|a| a.value.eq_ignore_ascii_case(b"png"))
                {
                    let content = e
                        .try_get_attribute("ContentType")
                        .map_err(|_| BAD_TYPES)?
                        .ok_or(BAD_TYPES)?;
                    if content.value.as_ref() != b"image/png"
                        || types
                            .insert("png".to_string(), "image/png".to_string())
                            .is_some()
                    {
                        return Err(BAD_TYPES.into());
                    }
                }
                return Ok(());
            }
            b"Override" => {}
            _ => return Err(BAD_TYPES.into()),
        }
        let mut path = None;
        let mut mime = None;
        for attr in e.attributes() {
            let attr = attr.map_err(|_| BAD_TYPES)?;
            if attr.key.as_namespace_binding().is_some() {
                continue;
            }
            let value = attr.unescape_value().map_err(|_| BAD_TYPES)?.into_owned();
            match attr.key.as_ref() {
                b"PartName" if value.starts_with('/') => path = Some(value.to_ascii_lowercase()),
                b"ContentType" if !value.is_empty() => mime = Some(value),
                _ => return Err(BAD_TYPES.into()),
            }
        }
        if types
            .insert(path.ok_or(BAD_TYPES)?, mime.ok_or(BAD_TYPES)?)
            .is_some()
        {
            return Err(BAD_TYPES.into());
        }
        Ok(())
    })?;
    Ok(types)
}

pub(super) fn check_source(entries: &[SafeZipEntry]) -> Result<(), String> {
    let types = entries
        .iter()
        .find(|e| e.name == "[Content_Types].xml")
        .map(|e| overrides(&e.bytes))
        .transpose()?
        .unwrap_or_default();
    for entry in entries {
        let path = entry.name.as_str();
        if path.starts_with("word/media/") && path.ends_with(".png") {
            let declared = types
                .get(&format!("/{path}").to_ascii_lowercase())
                .or_else(|| types.get("png"));
            if declared.map(String::as_str) != Some("image/png") {
                return Err(BAD_TYPES.into());
            }
        }
        if let Some((ct, _, _)) = layout(path) {
            if types
                .get(&format!("/{path}").to_ascii_lowercase())
                .map(String::as_str)
                != Some(ct)
            {
                return Err(format!("{path} 缺少匹配的版式部件类型声明"));
            }
            check_part(path, &entry.bytes)?;
        } else if let Some((dir, file)) = path
            .strip_suffix(".rels")
            .and_then(|p| p.rsplit_once("/_rels/"))
        {
            if layout(&format!("{dir}/{file}")).is_some() {
                return Err(format!("原生固定区暂不支持版式关系部件 {path}"));
            }
        }
    }
    Ok(())
}

pub(super) fn check_shell(shell: &SanitizedDotxShell) -> Result<(), String> {
    for (path, xml) in [
        ("word/styles.xml", &shell.styles_xml),
        ("word/numbering.xml", &shell.numbering_xml),
        ("word/settings.xml", &shell.settings_xml),
        ("word/fontTable.xml", &shell.font_table_xml),
    ] {
        if let Some(xml) = xml {
            check_part(path, xml.as_bytes())?;
        }
    }
    for (path, xml) in shell.headers.iter().chain(&shell.footers) {
        check_part(path, xml.as_bytes())?;
    }
    for (path, xml) in &shell.theme_entries {
        check_part(path, xml)?;
    }
    Ok(())
}
