//! The read-only Word preflight follows scripts/word-comparison/inputs.mjs.
//! Inspect all stories and relationships without rewriting the pinned input.
use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::{read_archive_ordered_entries_safely, ZipLimits};
use crate::template_pkg::{
    MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES, MAX_TEMPLATE_SOURCE_ENTRIES,
    MAX_TEMPLATE_SOURCE_ENTRY_BYTES, MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashSet;
use std::io::Cursor;
use zip::ZipArchive;

pub(crate) fn check_print_source(bytes: &[u8]) -> Result<(), String> {
    check_source(bytes, false)
}

pub(super) fn check_range_source(bytes: &[u8]) -> Result<(), String> {
    check_source(bytes, true)
}

fn check_source(bytes: &[u8], selecting: bool) -> Result<(), String> {
    if bytes.len() as u64 > MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("Word 预览文档超过 32 MiB".into());
    }
    let mut zip =
        ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("无效的 Word 文件: {e}"))?;
    let entries = read_archive_ordered_entries_safely(
        &mut zip,
        "docx",
        ZipLimits {
            max_entries: MAX_TEMPLATE_SOURCE_ENTRIES,
            max_entry_bytes: MAX_TEMPLATE_SOURCE_ENTRY_BYTES,
            max_total_bytes: MAX_TEMPLATE_SOURCE_TOTAL_BYTES,
        },
    )?;
    let mut seen = HashSet::new();
    for entry in entries {
        let name = entry.name.to_ascii_lowercase();
        if !seen.insert(name.clone()) || name.contains("vbaproject") || name.contains("activex/") {
            return Err("Word 文档含重复部件、宏或活动控件".into());
        }
        if selecting && name.starts_with("word/embeddings/") {
            return Err("原稿含嵌入对象，不能安全划区".into());
        }
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let xml = std::str::from_utf8(&entry.bytes).map_err(|_| "无效的 Word XML 编码")?;
            if name == "[content_types].xml" {
                let types = xml.to_ascii_lowercase();
                if !types.contains("wordprocessingml.document.main+xml")
                    || ["macroenabled", "vbaproject", "activex"]
                        .iter()
                        .any(|t| types.contains(t))
                {
                    return Err("请使用无宏 DOCX 文件".into());
                }
            }
            inspect_xml(xml, selecting).map_err(|e| format!("{}: {e}", entry.name))?;
        }
    }
    if !seen.contains("[content_types].xml") || !seen.contains("word/document.xml") {
        return Err("Word 文档缺少必要部件".into());
    }
    Ok(())
}

fn attr(e: &BytesStart<'_>, key: &[u8]) -> Result<Option<String>, String> {
    let mut found = None;
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        if local_name_bytes(a.key.as_ref()) == key {
            if found.is_some() {
                return Err("重复的 Word 属性".into());
            }
            found = Some(
                a.unescape_value()
                    .map_err(|err| err.to_string())?
                    .into_owned(),
            );
        }
    }
    Ok(found)
}

// Word sometimes records a local template no longer installed. Never probe
// network, mapped or arbitrary drive paths to decide whether one is missing.
fn inert_template(target: &str) -> bool {
    if target.eq_ignore_ascii_case("Normal") {
        return true;
    }
    let Some(local) = target.strip_prefix("file:///") else {
        return false;
    };
    let Ok(drive) = std::env::var("SystemDrive") else {
        return false;
    };
    if !cfg!(windows)
        || drive.len() != 2
        || !local
            .get(..2)
            .is_some_and(|s| s.eq_ignore_ascii_case(&drive))
        || !local[2..].starts_with(['/', '\\'])
    {
        return false;
    }
    let mut path = Vec::new();
    let mut iter = local.bytes();
    while let Some(b) = iter.next() {
        if b == b'%' {
            let mut hex = || iter.next().and_then(|c| (c as char).to_digit(16));
            let (Some(a), Some(b)) = (hex(), hex()) else {
                return false;
            };
            path.push((a * 16 + b) as u8);
        } else {
            path.push(b);
        }
    }
    let Ok(path) = String::from_utf8(path) else {
        return false;
    };
    !path[2..].contains([':', '\0', '#', '?', '%'])
        && matches!(std::fs::metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

fn check_relationship(e: &BytesStart<'_>) -> Result<(), String> {
    let kind = attr(e, b"Type")?.ok_or("缺少关系类型")?;
    let kind = kind.rsplit('/').next().unwrap().to_ascii_lowercase();
    let target = attr(e, b"Target")?.ok_or("缺少关系目标")?;
    if matches!(
        kind.as_str(),
        "vbaproject" | "control" | "activexcontrolbinary" | "afchunk"
    ) {
        return Err("不允许活动文档关系".into());
    }
    match attr(e, b"TargetMode")?.as_deref() {
        Some("External")
            if kind == "hyperlink" || (kind == "attachedtemplate" && inert_template(&target)) =>
        {
            Ok(())
        }
        None | Some("Internal")
            if !target.trim().is_empty()
                && !target.contains([':', '\\'])
                && !target.trim().starts_with("//") =>
        {
            Ok(())
        }
        _ => Err("不允许外部数据关系".into()),
    }
}

fn inspect_xml(xml: &str, selecting: bool) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut in_instruction = false;
    let mut instructions = String::new();
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::DocType(_) => return Err("不允许 XML DTD".into()),
            Event::Start(e) => match local_name_bytes(e.name().as_ref()) {
                b"Relationship" => {
                    check_relationship(&e)?;
                    if selecting
                        && attr(&e, b"Type")?
                            .is_some_and(|t| t.ends_with("/oleObject") || t.ends_with("/package"))
                    {
                        return Err("原稿含嵌入对象，不能安全划区".into());
                    }
                }
                b"object" | b"OLEObject" if selecting => {
                    return Err("原稿含嵌入对象，不能安全划区".into())
                }
                b"OLEObject" if attr(&e, b"Type")?.as_deref() != Some("Embed") => {
                    return Err("不允许链接对象".into())
                }
                b"mailMerge" | b"altChunk" | b"control" => return Err("不允许活动文档内容".into()),
                b"linkStyles" | b"updateFields"
                    if !matches!(attr(&e, b"val")?.as_deref(), Some("0" | "off" | "false")) =>
                {
                    return Err("不允许自动刷新".into())
                }
                b"fldChar" => instructions.push(' '),
                b"fldSimple" => {
                    instructions.push(' ');
                    instructions.push_str(&attr(&e, b"instr")?.ok_or("缺少域指令")?);
                    instructions.push(' ');
                }
                b"instrText" => in_instruction = true,
                _ => {}
            },
            Event::End(e) if local_name_bytes(e.name().as_ref()) == b"instrText" => {
                in_instruction = false
            }
            Event::Text(t) if in_instruction => {
                instructions.push_str(&t.unescape().map_err(|e| e.to_string())?)
            }
            Event::CData(c) if in_instruction => {
                instructions.push_str(std::str::from_utf8(&c).map_err(|_| "无效的域编码")?)
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if instructions
        .to_ascii_uppercase()
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|token| {
            matches!(
                token,
                "DDEAUTO"
                    | "DDE"
                    | "LINK"
                    | "INCLUDEPICTURE"
                    | "INCLUDETEXT"
                    | "DATABASE"
                    | "IMPORT"
                    | "RD"
                    | "MACROBUTTON"
            )
        })
    {
        return Err("不允许外部或活动域".into());
    }
    Ok(())
}

#[cfg(test)]
#[path = "studio_page_input_tests.rs"]
mod tests;
