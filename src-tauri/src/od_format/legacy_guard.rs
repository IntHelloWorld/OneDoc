//! Ordinary documents permit unknown metadata, recoverable XML and an ID-less
//! save. Refuse ownership or unapproved repeat rows before those behaviors
//! can erase the distinction, including on reads of just one archive part.
use crate::models::{DocBlock, OdManifest};
use quick_xml::{events::Event, Reader};
use serde::de::IgnoredAny;
use std::collections::BTreeMap;

#[cfg(test)]
mod tests;

const RESERVED: &str = "[OD_PROTECTED] 多正文文档不能按旧格式读取、恢复或保存";

pub(super) fn manifest(bytes: &[u8]) -> Result<OdManifest, String> {
    // Check presence even for null values or JSON-escaped keys. Deserialize
    // the typed record from the original bytes so duplicate fields still fail.
    let error = |e| format!("解析 manifest.json 失败: {e}");
    let keys: BTreeMap<String, IgnoredAny> = serde_json::from_slice(bytes).map_err(error)?;
    if ["writingRevision", "documentHash", "assetHashes"]
        .iter()
        .any(|key| keys.contains_key(*key))
    {
        return Err(RESERVED.into());
    }
    let manifest = serde_json::from_slice(bytes).map_err(error)?;
    if keys.contains_key("nativeSlotRevision") != super::protection::requires_native_slot(&manifest)
    {
        return Err(super::protection::LOCKED.into());
    }
    if keys.contains_key("repeatRowsHash") != super::protection::requires_row_hash(&manifest) {
        return Err("[OD_PROTECTED] 增行校验信息与文档能力不匹配".into());
    }
    Ok(manifest)
}

fn writing_id(id: &str) -> bool {
    let hex = |s: &str| {
        s.len() == 32
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    };
    id.trim()
        .strip_prefix("b_")
        .and_then(|s| s.split_once('_'))
        .is_some_and(|(owner, nonce)| hex(owner) && hex(nonce))
}

pub(super) fn reject_multi_body_ids(blocks: &[DocBlock]) -> Result<(), String> {
    if blocks.iter().any(|block| writing_id(block.id())) {
        return Err(RESERVED.into());
    }
    Ok(())
}

fn reserved(name: &[u8]) -> bool {
    matches!(name, b"od-owner" | b"od-multibody")
}

/// Scan markup, never literal examples inside code, comments or prose.
/// The legacy parser remains responsible for syntax errors and source repair.
pub(crate) fn check_legacy_xml(xml: &str, allow_repeat_rows: bool) -> Result<(), String> {
    let xml = xml.trim_start_matches('\u{feff}');
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_unmatched_ends = true;
    loop {
        let offset = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                if reserved(e.local_name().as_ref()) {
                    return Err(RESERVED.into());
                }
                // Inspect duplicate IDs too, before legacy normalization.
                for attribute in e.attributes().with_checks(false) {
                    let Ok(attr) = attribute else {
                        // An ordinary malformed attribute is a source repair.
                        continue;
                    };
                    if !allow_repeat_rows && attr.key.as_ref() == b"data-repeat-rows" {
                        return Err(super::protection::LOCKED.into());
                    }
                    if attr.key.local_name().as_ref() == b"id"
                        && attr.unescape_value().is_ok_and(|id| writing_id(&id))
                    {
                        return Err(RESERVED.into());
                    }
                }
            }
            Ok(Event::End(e)) if reserved(e.local_name().as_ref()) => return Err(RESERVED.into()),
            Ok(Event::Eof) => return Ok(()),
            Err(_) => {
                // Even a truncated opening tag must not enter source repair.
                let unparsed = xml.get(offset..).ok_or(RESERVED)?;
                if unparsed.contains("<od-multibody") || unparsed.contains("<od-owner") {
                    return Err(RESERVED.into());
                }
                if !allow_repeat_rows && unparsed.contains("data-repeat-rows=") {
                    return Err(super::protection::LOCKED.into());
                }
                return Ok(());
            }
            Ok(_) => {}
        }
    }
}
