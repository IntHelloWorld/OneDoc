//! In direct mode only the retained section owns fixed stories. The generic
//! sanitizer also keeps disconnected parts for legacy layout workflows.
use super::super::body_sanitize::collect_referenced_rids_ns;
use super::super::field_markers::scan_template_fields;
use super::super::sanitizer::source_docx_zip_limits;
use super::super::{SanitizedDotxShell, SanitizedRel};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::{read_archive_entries_safely, resolve_ooxml_target};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Cursor;
use zip::ZipArchive;

const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const INVALID: &str = "页眉、页脚或其资源的引用缺失、重复或类型不符";
type Slots = BTreeMap<(&'static str, String), String>;
type Source = BTreeMap<String, Vec<u8>>;

fn text<'a>(source: &'a Source, name: &str) -> Result<&'a str, String> {
    std::str::from_utf8(source.get(name).ok_or(INVALID)?).map_err(|e| e.to_string())
}

fn slots(xml: &str) -> Result<Slots, String> {
    let mut result = Slots::new();
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) => {
                let kind = match local_name_bytes(e.name().as_ref()) {
                    b"headerReference" => "header",
                    b"footerReference" => "footer",
                    _ => continue,
                };
                let variant = attr_val(&e, "w:type").ok_or(INVALID)?;
                let id = attr_val(&e, "r:id").ok_or(INVALID)?;
                if !matches!(variant.as_str(), "default" | "first" | "even")
                    || id.trim().is_empty()
                    || result.insert((kind, variant), id).is_some()
                {
                    return Err(INVALID.into());
                }
            }
            Event::Eof => return Ok(result),
            _ => {}
        }
    }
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

#[derive(Default)]
struct Stories {
    doc_ids: HashSet<String>,
    parts: HashSet<String>,
    relationships: HashSet<String>,
    media: HashSet<String>,
}

fn inspect(shell: &SanitizedDotxShell, source: Option<&Source>) -> Result<Stories, String> {
    let mut live = Stories::default();
    let active = slots(&shell.sect_pr_xml)?;
    if slots(&shell.slot_sect_pr_xml)? != active
        || !shell.prefix_xml.is_empty()
        || !shell.suffix_xml.is_empty()
    {
        return Err(INVALID.into());
    }
    if let Some(source) = source {
        if slots(text(source, "word/document.xml")?)? != active {
            return Err(INVALID.into());
        }
    }
    let doc = index(&shell.doc_rels)?;
    for ((expected, _), id) in active {
        let rel = doc.get(id.as_str()).ok_or(INVALID)?;
        if kind(rel)? != expected {
            return Err(INVALID.into());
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
        live.doc_ids.insert(id);
        if !live.parts.insert(path.clone()) {
            continue;
        }
        let ids = collect_referenced_rids_ns(xml, &[]);
        if let Some(source) = source {
            if collect_referenced_rids_ns(text(source, &path)?, &[]) != ids {
                return Err(format!("{path}：{INVALID}"));
            }
        }
        let name = path.strip_prefix("word/").ok_or(INVALID)?;
        let rels_path = format!("word/_rels/{name}.rels");
        let links = shell
            .part_rels
            .get(&rels_path)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let by_id = index(links)?;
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

pub(super) fn prepare(bytes: &[u8], shell: &mut SanitizedDotxShell) -> Result<(), String> {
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
            matches!(p, "word/document.xml" | "word/_rels/document.xml.rels")
                || shell.headers.contains_key(p)
                || shell.footers.contains_key(p)
        })?;
    let live = inspect(shell, Some(&source))?;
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
    validate(shell)
}

pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<(), String> {
    let live = inspect(shell, None)?;
    if live.parts.len() != shell.headers.len() + shell.footers.len()
        || live.relationships.len() != shell.part_rels.len()
        || live.media.len() != shell.media.len()
        || shell.theme_entries.len() > 1
    {
        return Err("写作版式中包含无引用的页眉、页脚、主题或资源".into());
    }
    for rel in &shell.doc_rels {
        match kind(rel)? {
            "header" | "footer" if live.doc_ids.contains(&rel.id) => {}
            "theme" if shell.theme_entries.contains_key(&target(rel)?) => {}
            "styles" | "numbering" | "settings" | "fontTable" => {}
            _ => return Err(INVALID.into()),
        }
    }
    Ok(())
}
