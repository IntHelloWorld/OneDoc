//! Strict owner envelopes. Parse the structural evidence before the ordinary
//! block decoder can allocate, normalize or reconcile a missing identity.
use super::{od_xml_to_document, xml_writer};
use crate::common::zip_guard::MAX_ENTRY_UNCOMPRESSED_BYTES;
use crate::models::{DocDocument, MultiBodyPolicy, MultiBodyScope};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::HashSet;

pub(super) mod package;
mod publication;

const INVALID: &str = "[OD_PROTECTED] 多正文源码结构无效";

fn first_id(element: &BytesStart<'_>) -> Result<String, String> {
    let mut attrs = element.attributes();
    let id = attrs
        .next()
        .transpose()
        .map_err(|e| format!("{INVALID}：{e}"))?
        .filter(|attr| attr.key.as_ref() == b"id")
        .ok_or_else(|| format!("{INVALID}：缺少首个 id 属性"))?;
    String::from_utf8(id.value.into_owned()).map_err(|_| INVALID.into())
}

// The legacy decoder repairs loose ampersands. Verify raw text and attributes
// before forwarding anything to it, including values on nested inline elements.
fn check_attributes(tag: &BytesStart<'_>, depth: usize) -> Result<(), String> {
    let name = tag.name();
    for (index, attr) in tag.attributes().enumerate() {
        let attr = attr.map_err(|e| e.to_string())?;
        let key = attr.key.as_ref();
        if (name.as_ref() == b"od-owner" && index != 0)
            || (depth > 2 && key == b"id" && name.as_ref() != b"od-ref")
            || attr.value.contains(&b'<')
        {
            return Err("区域、嵌套标识或属性无效".into());
        }
        attr.unescape_value().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn block_tag(name: &[u8]) -> bool {
    matches!(
        name,
        b"od-title"
            | b"od-subtitle"
            | b"h1"
            | b"h2"
            | b"h3"
            | b"h4"
            | b"p"
            | b"ul"
            | b"ol"
            | b"blockquote"
            | b"pre"
            | b"table"
            | b"figure"
            | b"od-toc"
            | b"od-section-break"
            | b"hr"
            | b"od-page-break"
    )
}

fn check_envelope(xml: &str) -> Result<(), String> {
    if xml.len() as u64 > MAX_ENTRY_UNCOMPRESSED_BYTES {
        return Err(format!("{INVALID}：doc.xml 超过 20 MiB"));
    }
    if !xml
        .starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<od-multibody version=\"1\">\n")
        || !xml.ends_with("</od-multibody>\n")
        || xml
            .chars()
            .any(|c| matches!(c, '\0'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}'))
    {
        return Err(format!("{INVALID}：声明、版本、字符或换行无效"));
    }
    Ok(())
}

// Keep the original bytes of each complete block and the optional field
// section. The shared reader sees top-level blocks at their usual depth.
// A closing tag inside a comment, text or CDATA cannot end an owner.
fn checked_children(policy: &MultiBodyPolicy, xml: &str) -> Result<String, String> {
    check_envelope(xml)?;
    let mut reader = Reader::from_str(xml);
    let mut flat = String::from("<od-doc version=\"1\">");
    let mut depth = 0usize;
    let mut root_seen = false;
    let mut fields_seen = false;
    let mut owners = 0usize;
    let mut child_start = 0usize;
    let mut ids = HashSet::new();
    let mut owner_start = 0usize;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader
            .read_event()
            .map_err(|e| format!("{INVALID}（字节 {start}）：{e}"))?;
        match event {
            Event::Decl(_) if start == 0 => {}
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                // The deepest canonical block is a styled reference inside a table origin.
                if depth >= 16 {
                    return Err(format!("{INVALID}：字节 {start} 的元素嵌套过深"));
                }
                check_attributes(tag, depth)
                    .map_err(|e| format!("{INVALID}（字节 {start}）：{e}"))?;
                let empty = matches!(event, Event::Empty(_));
                let name = tag.name();
                match (depth, name.as_ref()) {
                    (0, b"od-multibody") if !root_seen && !empty => {
                        root_seen = true;
                    }
                    (1, b"od-fields") if !fields_seen && owners == 0 && !empty => {
                        fields_seen = true;
                        child_start = start;
                    }
                    (1, b"od-owner") if !empty => {
                        let id = first_id(tag)?;
                        if policy.owners.get(owners).map(|o| o.id()) != Some(id.as_str()) {
                            return Err(format!(
                                "{INVALID}：第 {} 个区域顺序或标识不符",
                                owners + 1
                            ));
                        }
                        owner_start = ids.len();
                        owners += 1;
                    }
                    (0 | 1, _) | (_, b"od-owner" | b"od-multibody" | b"od-fields" | b"od-doc") => {
                        return Err(format!("{INVALID}：字节 {start} 存在越界或嵌套区域"));
                    }
                    (2, name) if owners > 0 => {
                        if !block_tag(name) {
                            return Err(format!("{INVALID}：字节 {start} 的块类型未知"));
                        }
                        let id = first_id(tag)?;
                        let owner = &policy.owners[owners - 1];
                        if let crate::models::MultiBodyOwner::Fixed { block_ids, .. } = owner {
                            if block_ids.get(ids.len() - owner_start) != Some(&id) {
                                return Err(format!(
                                    "{INVALID}：固定区 {owners} 的块标识或次序已改变"
                                ));
                            }
                        }
                        if policy.block_owner_id(&id)? != owner.id() || !ids.insert(id) {
                            return Err(format!("{INVALID}：区域 {owners} 的块标识重复或归属错误"));
                        }
                        child_start = start;
                        if empty {
                            flat.push_str(&xml[start..reader.buffer_position() as usize]);
                        }
                    }
                    _ => {}
                }
                if !empty {
                    depth += 1;
                }
            }
            Event::End(tag) => {
                depth = depth.checked_sub(1).ok_or(INVALID)?;
                if depth == 1 && tag.name().as_ref() == b"od-owner" && ids.len() == owner_start {
                    return Err(format!("{INVALID}：区域 {owners} 为空"));
                }
                if (depth == 1 && tag.name().as_ref() == b"od-fields") || (depth == 2 && owners > 0)
                {
                    flat.push_str(&xml[child_start..reader.buffer_position() as usize]);
                }
            }
            Event::Eof => break,
            Event::Text(text) if depth <= 2 && text.iter().any(|b| !b.is_ascii_whitespace()) => {
                return Err(format!("{INVALID}：字节 {start} 存在游离文本"));
            }
            Event::Text(text) => {
                text.unescape()
                    .map_err(|e| format!("{INVALID}（字节 {start}）：{e}"))?;
            }
            Event::CData(_) if depth > 2 => {}
            _ => return Err(format!("{INVALID}：不支持字节 {start} 处的标记")),
        }
    }
    if depth != 0 || !root_seen || owners != policy.owners.len() {
        return Err(format!("{INVALID}：正文区域缺失或未闭合"));
    }
    flat.push_str("</od-doc>");
    Ok(flat)
}

fn decode(policy: &MultiBodyPolicy, base: &DocDocument, xml: &str) -> Result<DocDocument, String> {
    let parsed = od_xml_to_document(&checked_children(policy, xml)?)?;
    if let Some(warning) = parsed.warnings.first() {
        return Err(format!("{INVALID}：{warning}"));
    }
    let doc = DocDocument {
        id: base.id.clone(),
        title: base.title.clone(),
        style_profile_id: base.style_profile_id.clone(),
        updated_at: base.updated_at.clone(),
        fields: (!parsed.fields.is_empty()).then_some(parsed.fields),
        blocks: parsed.blocks,
    };
    policy.validate_document(&doc)?;
    Ok(doc)
}

/// Decode canonical document bytes with identity and metadata supplied by the
/// container. Opening a body alone never grants edit or publication rights.
pub fn multi_body_from_xml(
    policy: &MultiBodyPolicy,
    base: &DocDocument,
    xml: &str,
) -> Result<DocDocument, String> {
    let doc = decode(policy, base, xml)?;
    let expected = xml_writer::write_document(&doc.blocks, doc.fields.as_ref(), Some(policy))?;
    if expected != xml {
        let offset = xml
            .bytes()
            .zip(expected.bytes())
            .take_while(|(a, b)| a == b)
            .count();
        return Err(format!("{INVALID}：doc.xml 字节 {offset} 处为非规范编码"));
    }
    Ok(doc)
}

/// Refuse even a syntactically valid serialization that loses typed data.
pub fn multi_body_to_xml(policy: &MultiBodyPolicy, doc: &DocDocument) -> Result<String, String> {
    policy.validate_document(doc)?;
    let xml = xml_writer::write_document(&doc.blocks, doc.fields.as_ref(), Some(policy))?;
    let decoded = decode(policy, doc, &xml)?;
    if doc.fields != decoded.fields {
        return Err(format!("{INVALID}：写入将改变填写值"));
    }
    if let Some(index) = doc
        .blocks
        .iter()
        .zip(&decoded.blocks)
        .position(|(a, b)| a != b)
    {
        return Err(format!("{INVALID}：第 {} 个块无法无损保存", index + 1));
    }
    if doc.blocks.len() != decoded.blocks.len() {
        return Err(format!("{INVALID}：写入将改变正文块数量"));
    }
    Ok(xml)
}

/// Source edits preserve every block identity, position and kind. Structural
/// changes require a separate operation with a trusted allocation scope.
pub enum MultiBodySource<'a> {
    Owner(&'a str),
    Field(&'a str),
}

pub fn validate_multi_body_source(
    policy: &MultiBodyPolicy,
    base: &DocDocument,
    next: &DocDocument,
    target: MultiBodySource<'_>,
) -> Result<(), String> {
    if base.blocks.len() != next.blocks.len()
        || base.blocks.iter().zip(&next.blocks).any(|(a, b)| {
            a.id() != b.id() || std::mem::discriminant(a) != std::mem::discriminant(b)
        })
    {
        return Err(format!("{INVALID}：源码编辑不能增删、移动或转换正文块"));
    }
    let mut scope = MultiBodyScope::default();
    match target {
        MultiBodySource::Owner(id) => scope.owner_ids.push(id.into()),
        MultiBodySource::Field(key) => scope.field_keys.push(key.into()),
    }
    policy.validate_change(base, next, &scope)
}
