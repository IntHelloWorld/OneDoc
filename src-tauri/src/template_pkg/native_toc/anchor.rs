use super::{SanitizedDotxShell, TemplateSlotKind, TemplateSlotMeta, BAD_LAYOUT};
use crate::common::xml::local_name_bytes;
use crate::template_pkg::bookmark_prune::{scan_retained_refs, BookmarkRefScan};
use quick_xml::{events::Event, Reader};
use std::collections::{HashMap, HashSet};

pub(crate) const PREFIX_TOC_ANCHOR: &str =
    r#"<w:sdt><w:sdtPr><w:tag w:val="od:toc"/></w:sdtPr><w:sdtContent/></w:sdt>"#;

fn needs_anchor(slot: Option<&TemplateSlotMeta>) -> bool {
    slot.and_then(|s| s.native_toc.as_ref())
        .is_some_and(|l| l.prefix_max_level.is_some())
}

// Check decoded attribute values too, so aliases, whitespace and entities
// cannot turn an additional marker into an unnoticed second insertion site.
fn count_tags(xml: &str) -> Result<usize, String> {
    if !xml.contains("tag") {
        return Ok(0);
    }
    let mut reader = Reader::from_str(xml);
    let mut count = 0;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) if local_name_bytes(e.name().as_ref()) == b"tag" => {
                for attr in e.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    if local_name_bytes(attr.key.as_ref()) == b"val"
                        && attr
                            .unescape_value()
                            .map_err(|e| e.to_string())?
                            .trim()
                            .eq_ignore_ascii_case("od:toc")
                    {
                        count += 1;
                    }
                }
            }
            Event::Eof => return Ok(count),
            _ => {}
        }
    }
}

pub(in crate::template_pkg) fn validate_anchor(
    shell: &SanitizedDotxShell,
    slot: Option<&TemplateSlotMeta>,
) -> Result<(), String> {
    check_anchor(shell, slot, None)
}

fn check_anchor(
    shell: &SanitizedDotxShell,
    slot: Option<&TemplateSlotMeta>,
    retained_refs: Option<&BookmarkRefScan>,
) -> Result<(), String> {
    let required = needs_anchor(slot);
    let expected = usize::from(required);
    if count_tags(&shell.prefix_xml)? != expected
        || shell.prefix_xml.matches(PREFIX_TOC_ANCHOR).count() != expected
    {
        return Err(BAD_LAYOUT.into());
    }
    for story in [
        &shell.suffix_xml,
        &shell.slot_sect_pr_xml,
        &shell.sect_pr_xml,
    ]
    .into_iter()
    .chain(shell.headers.values())
    .chain(shell.footers.values())
    {
        if count_tags(story)? != 0 || story.contains(PREFIX_TOC_ANCHOR) {
            return Err(BAD_LAYOUT.into());
        }
    }
    if required {
        if !shell
            .doc_root_attrs
            .iter()
            .any(|(k, v)| k == "xmlns:w" && v == super::W_NS)
            || shell
                .body_attrs
                .iter()
                .any(|(k, v)| k == "xmlns:w" && v != super::W_NS)
        {
            return Err(BAD_LAYOUT.into());
        }
        validate_retained(shell, retained_refs)?;
        let wrapped = format!(
            "<w:document><w:body>{}</w:body></w:document>",
            shell.prefix_xml
        );
        let (_, _, children, _) =
            crate::template_pkg::body_regions::parse_raw_body_children(&wrapped)?;
        if children
            .iter()
            .filter(|(_, raw)| raw == PREFIX_TOC_ANCHOR)
            .count()
            != 1
        {
            return Err(BAD_LAYOUT.into());
        }
    }
    Ok(())
}

pub(super) fn validate_loaded(
    shell: &SanitizedDotxShell,
    doc: &str,
    saved: Option<&TemplateSlotMeta>,
    raw_retained: &[&str],
    removed_bookmarks: &HashSet<String>,
) -> Result<(), String> {
    let persisted = needs_anchor(saved);
    if count_tags(doc)? != usize::from(persisted)
        || doc.matches(PREFIX_TOC_ANCHOR).count() != usize::from(persisted)
    {
        return Err(BAD_LAYOUT.into());
    }
    let slot = if persisted {
        if shell.slot_meta.kind != TemplateSlotKind::BodyTag
            || !needs_anchor(Some(shell.managed_slot_meta()))
        {
            return Err(BAD_LAYOUT.into());
        }
        saved
    } else {
        super::validate_styles(Some(&shell.slot_meta), shell.styles_xml.as_deref())?;
        Some(&shell.slot_meta)
    };
    let before = needs_anchor(slot).then(|| scan_retained_refs(raw_retained.iter().copied()));
    if let Some(refs) = &before {
        // Word can bind a surviving reference to a different same-named
        // bookmark when its first definition is removed with the body.
        let removed: HashSet<_> = removed_bookmarks
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect();
        if refs
            .referenced_names_lower
            .iter()
            .any(|name| removed.contains(&name.to_lowercase()))
        {
            return Err(BAD_REFERENCE.into());
        }
    }
    check_anchor(shell, slot, before.as_ref())
}

const BAD_REFERENCE: &str =
    "前置目录之外的书签引用无法验证，请检查保留区域及页眉页脚的目标是否唯一且完整";

// The discarded field is the only exception. No other story may depend on
// a missing bookmark or lose a reference during ordinary shell sanitation.
fn validate_retained(
    shell: &SanitizedDotxShell,
    before: Option<&BookmarkRefScan>,
) -> Result<(), String> {
    let stories = [&shell.prefix_xml, &shell.suffix_xml]
        .into_iter()
        .chain(shell.headers.values())
        .chain(shell.footers.values());
    let scan = scan_retained_refs(stories.clone().map(String::as_str));
    if scan.has_uncertain_fields || before.is_some_and(|refs| refs != &scan) {
        return Err(BAD_REFERENCE.into());
    }
    let mut wanted = scan.referenced_names_lower;
    if wanted.is_empty() {
        return Ok(());
    }
    let mut seen = HashSet::new();
    for story in stories {
        if !story.contains("bookmark") {
            continue;
        }
        let mut started = HashMap::new();
        let mut ended = HashSet::new();
        let wrapped = format!(r#"<root xmlns:w="{}">{story}</root>"#, super::W_NS);
        super::walk(&wrapped, |path, node| {
            let super::Node::Open(e) = node else {
                return Ok(());
            };
            let tag = path.last().ok_or(BAD_REFERENCE)?.as_str();
            if !matches!(tag, "bookmarkStart" | "bookmarkEnd") {
                return Ok(());
            }
            let id = e
                .attr(b"id")?
                .and_then(|v| v.parse::<u32>().ok())
                .ok_or(BAD_REFERENCE)?;
            if tag == "bookmarkStart" {
                let name = e.attr(b"name")?.ok_or(BAD_REFERENCE)?.to_ascii_lowercase();
                if !seen.insert(name.clone()) || started.insert(id, name).is_some() {
                    return Err(BAD_REFERENCE.into());
                }
            } else {
                if !ended.insert(id) {
                    return Err(BAD_REFERENCE.into());
                }
                wanted.remove(started.get(&id).ok_or(BAD_REFERENCE)?);
            }
            Ok(())
        })?;
    }
    if wanted.is_empty() {
        Ok(())
    } else {
        Err(BAD_REFERENCE.into())
    }
}
