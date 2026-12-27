//! Direct source preflight keeps every section's stories. Only a shell
//! representable by the writing format may cross into an editable master.
use super::super::body_sanitize::{collect_referenced_rids_ns, REL_NS, VML_OFFICE_NS};
use super::super::direct_sections::{slots, DirectSections, INVALID};
use super::super::field_markers::scan_template_fields;
use super::super::package::W_NS;
use super::super::sanitizer::{source_docx_zip_limits, source_shell};
use super::super::{SanitizedDotxShell, SanitizedRel, SlotExtractionRequest};
use crate::common::xml::local_name_bytes;
use crate::common::zip_guard::{read_archive_entries_safely, resolve_ooxml_target};
use quick_xml::events::Event;
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::{NsReader, Reader};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Cursor;
use zip::ZipArchive;

const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
type Source = BTreeMap<String, Vec<u8>>;

fn text<'a>(source: &'a Source, name: &str) -> Result<&'a str, String> {
    std::str::from_utf8(source.get(name).ok_or(INVALID)?).map_err(|e| e.to_string())
}

fn kind(rel: &SanitizedRel) -> Result<&str, String> {
    rel.rel_type
        .strip_prefix(R_NS)
        .ok_or_else(|| INVALID.into())
}

fn target(rel: &SanitizedRel) -> Result<String, String> {
    resolve_ooxml_target("word", &rel.target).ok_or_else(|| INVALID.into())
}

fn index(rels: &[SanitizedRel]) -> Result<HashMap<&str, &SanitizedRel>, String> {
    let mut indexed = HashMap::new();
    for rel in rels {
        if indexed.insert(rel.id.as_str(), rel).is_some() {
            return Err(INVALID.into());
        }
    }
    Ok(indexed)
}

/// Verify the original story, before sanitization could unwrap a foreign
/// container or hide a second root behind the expected first element.
fn check_source_story(
    xml: &str,
    root: &[u8],
    links: &HashMap<&str, &SanitizedRel>,
) -> Result<(), String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut seen = false;
    let mut depth = 0usize;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) => {
                let (ns, name) = reader.resolve_element(e.name());
                if depth == 0 {
                    if seen
                        || name.as_ref() != root
                        || ns != ResolveResult::Bound(Namespace(W_NS.as_bytes()))
                    {
                        return Err(INVALID.into());
                    }
                    seen = true;
                } else if matches!(name.as_ref(), b"hdr" | b"ftr") {
                    return Err(INVALID.into());
                }
                let hyperlink = matches!(
                    name.as_ref(),
                    b"hyperlink" | b"hlinkClick" | b"hlinkHover" | b"hlinkMouseOver"
                );
                for attr in e.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    if attr.key.as_namespace_binding().is_some() {
                        continue;
                    }
                    let (space, key) = reader.resolve_attribute(attr.key);
                    let rel = space == ResolveResult::Bound(Namespace(REL_NS.as_bytes()));
                    let expected = match key.as_ref() {
                        b"id" if rel && hyperlink => "hyperlink",
                        b"id" if hyperlink => return Err(INVALID.into()),
                        b"id" | b"embed" | b"link" if rel => "image",
                        b"embed" | b"link" if matches!(name.as_ref(), b"blip" | b"svgBlip") => {
                            return Err(INVALID.into())
                        }
                        b"relid"
                            if space
                                == ResolveResult::Bound(Namespace(VML_OFFICE_NS.as_bytes())) =>
                        {
                            "image"
                        }
                        _ => continue,
                    };
                    let id = std::str::from_utf8(&attr.value).map_err(|_| INVALID)?;
                    if kind(links.get(id).ok_or(INVALID)?)? != expected {
                        return Err(INVALID.into());
                    }
                }
                depth += 1;
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or(INVALID)?,
            Event::Text(text) if depth == 0 && !text.iter().all(u8::is_ascii_whitespace) => {
                return Err(INVALID.into())
            }
            Event::CData(_) if depth == 0 => return Err(INVALID.into()),
            Event::DocType(_) => return Err(INVALID.into()),
            Event::Decl(_) if seen => return Err(INVALID.into()),
            Event::Eof if seen && depth == 0 => return Ok(()),
            Event::Eof => return Err(INVALID.into()),
            _ => {}
        }
    }
}

#[derive(Default)]
struct Stories {
    doc_ids: HashSet<String>,
    parts: HashSet<String>,
    relationships: HashSet<String>,
    media: HashSet<String>,
}

fn inspect(
    shell: &SanitizedDotxShell,
    source: Option<&Source>,
    sections: &DirectSections,
) -> Result<Stories, String> {
    let mut live = Stories::default();
    let active = slots(&shell.sect_pr_xml)?;
    let mut retained = Vec::new();
    if shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag {
        if let Some((id, path)) = super::native_slot::validate(shell)? {
            live.doc_ids.insert(id);
            live.media.insert(path);
        }
        for fragment in [&shell.prefix_xml, &shell.suffix_xml] {
            for section in super::native_slot::section_xml(fragment)? {
                retained.push(slots(section)?);
            }
        }
    } else if slots(&shell.slot_sect_pr_xml)? != active
        || !shell.prefix_xml.is_empty()
        || !shell.suffix_xml.is_empty()
    {
        return Err(INVALID.into());
    }
    let doc = index(&shell.doc_rels)?;
    let assignments = sections
        .inline
        .iter()
        .flat_map(|(_, slots)| slots)
        .chain(retained.iter().flatten())
        .chain(&active);
    for (&(expected, _), id) in assignments {
        let rel = doc.get(id.as_str()).ok_or(INVALID)?;
        if kind(rel)? != expected {
            return Err(INVALID.into());
        }
        if !live.doc_ids.insert(id.clone()) {
            continue;
        }
        let path = target(rel)?;
        let (stories, root) = if expected == "header" {
            (&shell.headers, b"hdr")
        } else {
            (&shell.footers, b"ftr")
        };
        let xml = stories.get(&path).ok_or(INVALID)?;
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(e) | Event::Empty(e)
                    if local_name_bytes(e.name().as_ref()) == root =>
                {
                    break
                }
                Event::Start(_) | Event::Empty(_) | Event::Eof => return Err(INVALID.into()),
                _ => {}
            }
        }
        if !live.parts.insert(path.clone()) {
            continue;
        }
        let ids = collect_referenced_rids_ns(xml, &[]);
        let name = path.strip_prefix("word/").ok_or(INVALID)?;
        let rels_path = format!("word/_rels/{name}.rels");
        let links = shell
            .part_rels
            .get(&rels_path)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let by_id = index(links)?;
        if let Some(source) = source {
            let raw = text(source, &path)?;
            check_source_story(raw, root, &by_id)?;
            if collect_referenced_rids_ns(raw, &[]) != ids {
                return Err(format!("{path}：{INVALID}"));
            }
        }
        if ids.len() != by_id.len() {
            return Err(format!("{path}：{INVALID}"));
        }
        for id in ids {
            let link = by_id.get(id.as_str()).ok_or(INVALID)?;
            match kind(link)? {
                "image" => {
                    let path = target(link)?;
                    if !shell.media.contains_key(&path) {
                        return Err(INVALID.into());
                    }
                    live.media.insert(path);
                }
                "hyperlink"
                    if link.target.starts_with("https://")
                        || link.target.starts_with("http://") => {}
                _ => return Err(format!("{path}：{INVALID}")),
            }
        }
        if !links.is_empty() {
            live.relationships.insert(rels_path);
        }
    }
    Ok(live)
}

pub(super) fn prepare(bytes: &[u8]) -> Result<super::DirectSource, String> {
    let mut sections = DirectSections::default();
    let mut shell = source_shell(bytes, SlotExtractionRequest::StyleOnly, Some(&mut sections))?;
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    for name in archive.file_names() {
        // Inert browser preferences carry no template content. Relationships
        // are checked separately by the package-wide Word preflight.
        if matches!(
            name,
            "word/webSettings.xml" | "word/_rels/settings.xml.rels"
        ) {
            continue;
        }
        if let Some(reason) = super::super::sanitizer::is_dangerous_entry_name(name) {
            return Err(format!("无法直接保留源文件部件 {name}（{reason}）"));
        }
    }
    let source =
        read_archive_entries_safely(&mut archive, ".docx", source_docx_zip_limits(), |p| {
            p == "word/_rels/document.xml.rels"
                || shell.headers.contains_key(p)
                || shell.footers.contains_key(p)
        })?;
    let live = inspect(&shell, Some(&source), &sections)?;
    let mut themes = HashSet::new();
    if source.contains_key("word/_rels/document.xml.rels") {
        let rels = super::super::hf_sections::parse_doc_rels_xml(text(
            &source,
            "word/_rels/document.xml.rels",
        )?);
        index(&rels)?;
        for rel in &rels {
            if rel.rel_type == format!("{R_NS}theme") {
                let path = target(rel)?;
                if !shell.theme_entries.contains_key(&path) || !themes.is_empty() {
                    return Err("主题关系缺失或重复".into());
                }
                themes.insert(path);
            }
        }
    }
    shell.theme_entries.retain(|path, _| themes.contains(path));
    shell
        .doc_rels
        .retain(|r| match r.rel_type.strip_prefix(R_NS) {
            Some("header" | "footer") => live.doc_ids.contains(&r.id),
            Some("styles" | "numbering" | "settings" | "fontTable") => true,
            Some("theme") => {
                resolve_ooxml_target("word", &r.target).is_some_and(|p| themes.contains(&p))
            }
            _ => false,
        });
    shell.headers.retain(|path, _| live.parts.contains(path));
    shell.footers.retain(|path, _| live.parts.contains(path));
    shell
        .part_rels
        .retain(|path, _| live.relationships.contains(path));
    shell.media.retain(|path, _| live.media.contains(path));
    shell.media_exts.retain(|ext, _| {
        shell.media.keys().any(|name| {
            name.rsplit_once('.')
                .is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext))
        })
    });
    (shell.fields, shell.diagnostics) =
        scan_template_fields("", "", &shell.headers, &shell.footers);
    check_inventory(&shell, &live)?;
    shell.existing_meta = None;
    shell.existing_item_id = None;
    Ok(super::DirectSource { shell, sections })
}

pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<(), String> {
    let live = inspect(shell, None, &DirectSections::default())?;
    check_inventory(shell, &live)
}

fn check_inventory(shell: &SanitizedDotxShell, live: &Stories) -> Result<(), String> {
    if live.parts.len() != shell.headers.len() + shell.footers.len()
        || live.relationships.len() != shell.part_rels.len()
        || live.media.len() != shell.media.len()
        || shell.theme_entries.len() > 1
    {
        return Err("写作版式中包含无引用的页眉、页脚、主题或资源".into());
    }
    for rel in &shell.doc_rels {
        match kind(rel)? {
            "header" | "footer" | "image" if live.doc_ids.contains(&rel.id) => {}
            "theme" if shell.theme_entries.contains_key(&target(rel)?) => {}
            "styles" | "numbering" | "settings" | "fontTable" => {}
            _ => return Err(INVALID.into()),
        }
    }
    Ok(())
}
