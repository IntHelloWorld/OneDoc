//! A direct master can own one native insertion point. The original range
//! is session evidence only. The saved document has a physical body tag.
use super::{stories as direct_stories, DirectSource, SanitizedDotxShell};
use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, resolve_ooxml_target, SafeZipEntry,
};
use crate::models::{DocxBodyStructureReport, TemplateSlotKind};
use crate::template_pkg::{
    body_regions::parse_raw_body_children,
    body_sanitize::REL_NS,
    embedded_objects::validate_managed_parts,
    hf_sections::parse_doc_rels_xml,
    inspect_native_boundaries,
    package::W_NS,
    sanitizer::{source_docx_zip_limits, source_shell},
    SanitizedRel, SlotExtractionRequest,
};
use quick_xml::{events::Event, Reader};
use std::{collections::HashSet, fmt, io::Cursor, ops::Range};
use zip::ZipArchive;

mod bookmarks;
mod equations;
mod links;
mod markup;
mod numbering;
mod pictures;
pub(crate) mod regions;
mod stories;
mod styles;
#[cfg(test)]
mod tests;
mod vml;

pub(in crate::template_pkg) fn metadata(m: &crate::models::DotxMetadata) -> bool {
    matches!(
        m.source_kind.as_str(),
        super::MASTER | super::WRITING | super::multi_body::MASTER | super::multi_body::WRITING
    ) && m
        .slot_meta
        .as_ref()
        .is_some_and(|s| s.kind == TemplateSlotKind::BodyTag)
}

/// The legacy sanitizer removes change records. Native authoring can keep a
/// formatting-only revision after checking the complete, relationship-free
/// header against the same closed grammar used on every reopen.
pub(in crate::template_pkg) fn revised_header(xml: &str) -> Result<String, String> {
    stories::header(xml)
}

pub(super) const VERSION: u8 = 1;
const INVALID: &str = "原生固定区需要一个连续正文区、至少一侧固定内容和一致的分节边界";
const DOC: &str = "word/document.xml";

// Callers also validate the full fragment grammar. The active section is
// the next physical section end, never a copy of the preceding one.
pub(super) fn section_xml(fragment: &str) -> Result<Vec<&str>, String> {
    let mut reader = Reader::from_str(fragment);
    let mut sections = Vec::new();
    loop {
        let start = reader.buffer_position() as usize;
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) if e.name().as_ref() == b"w:sectPr" => {
                reader.read_to_end(e.name()).map_err(|e| e.to_string())?;
            }
            Event::Empty(e) if e.name().as_ref() == b"w:sectPr" => (),
            Event::Eof => return Ok(sections),
            _ => continue,
        }
        sections.push(fragment[start..reader.buffer_position() as usize].trim_start());
    }
}

// The writer emits these parts at fixed locations. Check the original
// declarations separately because sanitation synthesizes missing links.
fn check_layout_links(shell: &SanitizedDotxShell, rels: &[SanitizedRel]) -> Result<(), String> {
    if shell.theme_entries.len() > 1 {
        return Err("原生固定区暂不支持多个主题".into());
    }
    let theme = shell
        .theme_entries
        .keys()
        .next()
        .and_then(|p| p.strip_prefix("word/"));
    for (kind, target) in [
        ("styles", shell.styles_xml.is_some().then_some("styles.xml")),
        (
            "settings",
            shell.settings_xml.is_some().then_some("settings.xml"),
        ),
        (
            "fontTable",
            shell.font_table_xml.is_some().then_some("fontTable.xml"),
        ),
        (
            "numbering",
            shell.numbering_xml.is_some().then_some("numbering.xml"),
        ),
        ("theme", theme),
    ] {
        let rel_type = format!("{REL_NS}/{kind}");
        let mut links = rels.iter().filter(|r| r.rel_type == rel_type);
        let conflicting = target.is_some_and(|name| {
            let path = format!("word/{name}");
            rels.iter().any(|r| {
                r.rel_type != rel_type
                    && resolve_ooxml_target("word", &r.target).as_deref() == Some(path.as_str())
            })
        });
        if conflicting
            || links.next().map(|r| r.target.as_str()) != target
            || links.next().is_some()
        {
            return Err(format!("原生固定区需要唯一且与原稿一致的 {kind} 关系"));
        }
    }
    Ok(())
}

/// Called for both the original conversion and each reconstituted shell.
/// Return every checked fixed image and its part for the shared inventory.
pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<Vec<(String, String)>, String> {
    let prefix = !shell.prefix_xml.is_empty();
    let suffix = !shell.suffix_xml.is_empty();
    if !(prefix || suffix)
        || shell.slot_meta.kind != TemplateSlotKind::BodyTag
        || shell.slot_had_inline_sect_pr
        || !shell.fields.is_empty()
        || !shell.diagnostics.is_empty()
    {
        return Err(INVALID.into());
    }
    stories::validate(shell)?;
    check_layout_links(shell, &shell.doc_rels)?;
    links::check_shell(shell)?;
    styles::validate(shell)?;
    numbering::validate(shell)?;
    for (key, value) in shell.doc_root_attrs.iter().chain(&shell.body_attrs) {
        let allowed = match key.as_str() {
            "xmlns:w" => value == W_NS,
            "xmlns:r" => value == REL_NS,
            "xmlns:w14" => value == "http://schemas.microsoft.com/office/word/2010/wordml",
            "xmlns" | "mc:Ignorable" => true,
            other => other.starts_with("xmlns:"),
        };
        if !allowed {
            return Err("原生固定区的文档或正文属性无法保留".into());
        }
    }
    markup::check(&shell.sect_pr_xml, true)?;
    let picture = markup::edges(shell)?;
    bookmarks::validate(
        &equations::project(&shell.prefix_xml)?,
        &equations::project(&shell.suffix_xml)?,
    )?;
    // Recompute the actual join and mirror from the canonical physical tag.
    // A stored flag cannot turn a page break into a synthetic section.
    let document = crate::template_pkg::package::shell_document_xml(shell);
    let regions = crate::template_pkg::body_regions::extract_body_regions(
        &document,
        SlotExtractionRequest::AutoStrict,
    )?;
    if regions.slot_meta != shell.slot_meta
        || regions.slot_sect_pr_xml != shell.slot_sect_pr_xml
        || regions.prefix_xml != shell.prefix_xml
        || regions.suffix_xml != shell.suffix_xml
        || regions.trailing_sect_pr_xml != shell.sect_pr_xml
    {
        return Err(INVALID.into());
    }
    pictures::validate(shell, picture)
}

// Inspect the raw input independently of any bookmark or field pruning.
// Only the ordinary converter may consume drawings in the selected span.
fn check_source(
    xml: &str,
    has_solid_background: bool,
    selected: &[Range<usize>],
) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0;
    let mut body_seen = false;
    let mut background_seen = false;
    let mut index = 0;
    let mut brace = false;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) => {
                match depth {
                    0 if e.name().as_ref() != b"w:document" => return Err(INVALID.into()),
                    1 => match e.name().as_ref() {
                        b"w:body" if !body_seen => body_seen = true,
                        // The shared reader maps unsupported backgrounds to
                        // None. Native retention must distinguish that from
                        // a document with no background declaration.
                        b"w:background"
                            if !body_seen && !background_seen && has_solid_background =>
                        {
                            background_seen = true;
                        }
                        b"w:background" => return Err("原生固定区无法完整保留原稿页面背景".into()),
                        _ => return Err("原生固定区包含不支持的文档级内容".into()),
                    },
                    2 if !body_seen => return Err("原生固定区不支持带有子元素的页面背景".into()),
                    2 => {
                        index += 1;
                        if !matches!(
                            e.name().as_ref(),
                            b"w:p" | b"w:tbl" | b"w:sectPr" | b"w:bookmarkStart" | b"w:bookmarkEnd"
                        ) {
                            return Err(format!("原稿正文第 {index} 项的顶层结构不受支持"));
                        }
                    }
                    _ => {}
                }
                if e.name().as_ref() == b"w:p" {
                    brace = false;
                }
                if matches!(e.local_name().as_ref(), b"bookmarkStart" | b"bookmarkEnd")
                    && (depth < 2 || selected.iter().any(|span| span.contains(&(index - 1))))
                {
                    return Err("写作区含有无法转为正文的书签".into());
                }
                if (matches!(e.local_name().as_ref(), b"fldChar" | b"instrText")
                    && (depth < 2 || selected.iter().any(|span| span.contains(&(index - 1)))))
                    || matches!(
                        e.local_name().as_ref(),
                        b"hyperlink"
                            | b"fldSimple"
                            | b"delInstrText"
                            | b"altChunk"
                            | b"sdt"
                            | b"subDoc"
                    )
                {
                    return Err(format!(
                        "原稿正文第 {index} 项：暂不支持域、链接、控件或嵌入对象"
                    ));
                }
                depth += 1;
            }
            Event::End(_) => depth -= 1,
            Event::Text(t) => {
                let text = t.unescape().map_err(|e| e.to_string())?;
                if depth <= 2
                    && !text
                        .bytes()
                        .all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'))
                {
                    return Err("原稿含有未归属的正文文字".into());
                }
                if depth > 2
                    && !text.trim().is_empty()
                    && markup::has_placeholder(&mut brace, &text)
                {
                    return Err(format!("原稿正文第 {index} 项：暂不支持填写或正文占位符"));
                }
            }
            Event::CData(_) | Event::DocType(_) | Event::PI(_) => return Err(INVALID.into()),
            Event::Comment(_) | Event::Decl(_) if matches!(depth, 1 | 2) => {
                return Err(INVALID.into())
            }
            Event::Eof if depth == 0 && body_seen && background_seen == has_solid_background => {
                return Ok(())
            }
            Event::Eof => return Err(INVALID.into()),
            _ => {}
        }
    }
}

// No indirect relationships can enter the saved native edges. Also fail
// the import if the original package had a dangerous or dangling link
// that the legacy sanitizer could silently drop.
fn check_package(entries: &[SafeZipEntry], shell: &SanitizedDotxShell) -> Result<(), String> {
    validate_managed_parts(entries)?;
    links::check_source(entries)?;
    let mut doc_rels = Vec::new();
    let paths: HashSet<_> = entries
        .iter()
        .filter(|e| !e.is_dir)
        .map(|e| e.name.as_str())
        .collect();
    for entry in entries {
        let path = &entry.name;
        let lower_path = path.to_ascii_lowercase();
        if !lower_path.ends_with(".rels") && lower_path != "[content_types].xml" {
            continue;
        }
        let base = path.rsplit_once("/_rels/").map_or("", |(base, _)| base);
        let xml = std::str::from_utf8(&entry.bytes).map_err(|e| e.to_string())?;
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event().map_err(|e| e.to_string())? {
                Event::Start(e) | Event::Empty(e) => {
                    let relationship = e.local_name().as_ref() == b"Relationship";
                    let mut required = 0;
                    for attr in e.attributes() {
                        let attr = attr.map_err(|e| e.to_string())?;
                        let value = attr.unescape_value().map_err(|e| e.to_string())?;
                        let key = attr.key.as_ref();
                        if relationship {
                            match key {
                                b"Id" | b"Type" | b"Target"
                                    if !value.trim().is_empty() && !attr.value.contains(&b'&') =>
                                {
                                    required += 1
                                }
                                b"TargetMode" | b"xmlns" => {}
                                _ => return Err(format!("原稿部件 {path} 的关系属性无效")),
                            }
                        }
                        let forbidden = match key {
                            b"TargetMode" => value != "Internal",
                            b"Target" => {
                                value.starts_with("//")
                                    || value.contains('\\')
                                    || resolve_ooxml_target(base, &value)
                                        .is_none_or(|p| !paths.contains(p.as_str()))
                            }
                            b"Type" | b"ContentType" => {
                                let lower = value.to_ascii_lowercase();
                                [
                                    "macroenabled",
                                    "vbaproject",
                                    "activex",
                                    "/afchunk",
                                    "/attachedtemplate",
                                    "/subdocument",
                                    "/externallink",
                                ]
                                .iter()
                                .any(|flag| lower.contains(flag))
                            }
                            _ => false,
                        };
                        if forbidden {
                            return Err(format!("原稿部件 {path} 含有外部、活动或失效的引用"));
                        }
                    }
                    if relationship && required != 3 {
                        return Err(format!("原稿部件 {path} 的关系声明不完整"));
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
        if path == "word/_rels/document.xml.rels" {
            links::check_document_rels(xml)?;
            doc_rels = parse_doc_rels_xml(xml);
        }
    }
    stories::check_original(entries, shell)?;
    pictures::original(entries, &doc_rels, shell)?;
    check_layout_links(shell, &doc_rels)
}

fn check_extraction(
    selection: &CheckedNativeSpans<'_>,
    shell: &mut SanitizedDotxShell,
) -> Result<(), String> {
    let bytes = selection.bytes();
    let (first, later) = selection.spans().split_first().ok_or(INVALID)?;
    let (start, end) = (first.start, first.end);
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let parts = read_archive_ordered_entries_safely(&mut zip, ".docx", source_docx_zip_limits())?;
    check_package(&parts, shell)?;
    let doc = parts
        .iter()
        .find(|entry| entry.name == DOC)
        .ok_or(INVALID)?;
    let xml = std::str::from_utf8(&doc.bytes).map_err(|e| e.to_string())?;
    check_source(xml, shell.background.is_some(), selection.spans())?;
    let (_, _, children, section) = parse_raw_body_children(xml)?;
    if children.len() != selection.report().total_top_level_children
        || end > children.len()
        || section.as_deref() != Some(&shell.sect_pr_xml)
    {
        return Err("原生固定区需要可完整保留的末尾分节设置".into());
    }
    // A partial sanitization, rewritten TOC, inserted paragraph or removed
    // blank must fail even if a later read would accept the resulting XML.
    let mut fixed_tail = String::new();
    let mut remaining = later.iter().peekable();
    let mut shapes = vml::Inventory::default();
    let mut writing_links = HashSet::new();
    let mut namespaces = shell.doc_root_attrs.clone();
    namespaces.extend(shell.body_attrs.clone());
    for (range, mut saved) in [
        (0..start, shell.prefix_xml.as_str()),
        (end..children.len(), shell.suffix_xml.as_str()),
    ] {
        for index in range {
            let raw = &children[index].1;
            if remaining.peek().is_some_and(|span| span.end <= index) {
                remaining.next();
            }
            if !remaining.peek().is_some_and(|span| span.contains(&index)) {
                markup::check_child(raw, &mut shapes)
                    .map_err(|e| format!("原稿正文第 {} 项：{e}", index + 1))?;
                if !later.is_empty() && index >= end {
                    fixed_tail.push_str(raw);
                }
            } else {
                writing_links.extend(
                    crate::template_pkg::body_sanitize::collect_referenced_rids_ns(
                        raw,
                        &namespaces,
                    ),
                );
            }
            saved = saved
                .strip_prefix(raw)
                .ok_or_else(|| format!("无法原样保留正文第 {} 项", index + 1))?;
        }
        if !saved.is_empty() {
            return Err(INVALID.into());
        }
    }
    let fixed_images = shapes.finish()?;
    if !later.is_empty() {
        // A v5 layout keeps the fixed children once. Later writing spans
        // come only from the ordered converter, never the carrier shell.
        pictures::remove_writing_links(shell, &writing_links, &fixed_images)?;
        shell.suffix_xml = fixed_tail;
    }
    Ok(())
}

/// A checked cut is meaningful only for the immutable source that supplied
/// its child indices. Keep the report and ordered selections tied to it.
pub(crate) struct CheckedNativeSpans<'a> {
    bytes: &'a [u8],
    spans: Vec<Range<usize>>,
    report: DocxBodyStructureReport,
}

// Never include the input archive or the report's text in diagnostics.
impl fmt::Debug for CheckedNativeSpans<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CheckedNativeSpans")
            .field("spans", &self.spans)
            .finish_non_exhaustive()
    }
}

impl<'a> CheckedNativeSpans<'a> {
    pub(crate) fn new(bytes: &'a [u8], spans: Vec<Range<usize>>) -> Result<Self, String> {
        if spans.is_empty()
            || spans.iter().any(Range::is_empty)
            || spans.windows(2).any(|pair| pair[0].end >= pair[1].start)
        {
            return Err("写作区必须非空、按原稿顺序排列，区间之间须保留固定内容".into());
        }
        let report = inspect_native_boundaries(bytes)?;
        let total = report.total_top_level_children;
        if spans
            .iter()
            .any(|span| span.end > total || (span.start == 0 && span.end == total))
        {
            return Err("写作区不能超出正文范围或覆盖全部正文".into());
        }
        if let Some(i) = report.existing_slot_child_indices.first() {
            return Err(format!("原稿正文第 {} 项含有既有正文插槽", i + 1));
        }
        // scan_complex_fields_and_tocs sorts and merges its intervals.
        // Both cuts and contents move forward, so each notice is visited once.
        let mut notices = report.toc_notices.iter();
        let mut toc = notices.next();
        for i in spans.iter().flat_map(|span| [span.start, span.end]) {
            let cut = report
                .cut_boundaries
                .get(i)
                .filter(|cut| cut.cut_idx == i)
                .ok_or(INVALID)?;
            if !cut.allowed {
                return Err(format!(
                    "正文边界 {i} 无法划分：{}",
                    cut.disabled_reason.as_deref().unwrap_or(INVALID)
                ));
            }
            while toc.is_some_and(|notice| notice.range.end_child_idx_exclusive <= i) {
                toc = notices.next();
            }
            if toc.is_some_and(|notice| notice.range.start_child_idx < i) {
                return Err(format!("正文边界 {i} 不能拆分目录"));
            }
        }
        Ok(Self {
            bytes,
            spans,
            report,
        })
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        self.bytes
    }

    pub(crate) fn spans(&self) -> &[Range<usize>] {
        &self.spans
    }

    pub(crate) fn report(&self) -> &DocxBodyStructureReport {
        &self.report
    }
}

/// The caller separately converts [start, end) from the very same pinned
/// bytes. No path lookup or source ordinal survives in the master.
pub(crate) fn native_slot(
    bytes: &[u8],
    start: usize,
    end: usize,
) -> Result<(SanitizedDotxShell, CheckedNativeSpans<'_>), String> {
    let selection = CheckedNativeSpans::new(bytes, std::iter::once(start..end).collect())?;
    let shell = extract(&selection)?;
    Ok((shell, selection))
}

fn extract(selection: &CheckedNativeSpans<'_>) -> Result<SanitizedDotxShell, String> {
    let bytes = selection.bytes();
    let first = selection.spans().first().ok_or(INVALID)?;
    let (start, end) = (first.start, first.end);
    let DirectSource {
        mut shell,
        sections,
    } = DirectSource::open(bytes)?;
    if sections.inline.iter().any(|(i, _)| {
        selection
            .spans()
            .iter()
            .any(|r| r.start < *i && *i <= r.end)
    }) {
        return Err("写作区包含分节符，请将分节段落保留在固定区".into());
    }
    let preceding = sections
        .inline
        .iter()
        .take_while(|(i, _)| *i <= start)
        .count();
    let request = SlotExtractionRequest::user_range(start, end);
    let mut retained = crate::template_pkg::direct_sections::DirectSections::default();
    let mut checked = source_shell(bytes, request, Some(&mut retained))?;
    if retained.inline != sections.inline {
        return Err(INVALID.into());
    }
    check_extraction(selection, &mut checked)?;
    pictures::transfer(&mut shell, &mut checked)?;
    let mut physical = checked.slot_meta;
    physical.kind = TemplateSlotKind::BodyTag;
    physical.source_selection = None;
    if physical.has_prefix != (start > 0)
        || physical.has_suffix != (end < selection.report().total_top_level_children)
        || physical.slot_section_index != preceding
        || physical.native_toc.is_some()
        || checked.slot_had_inline_sect_pr
        || checked.existing_meta.is_some()
        || checked.background != shell.background
        || checked.sect_pr_xml != shell.sect_pr_xml
        || !checked.fields.is_empty()
        || !checked.diagnostics.is_empty()
    {
        return Err(INVALID.into());
    }
    // The direct source still owns the audited styles and story relationships.
    // The provisional style-only pass can prune formatting changes.
    // Only use the checked stories after comparing them with the original.
    shell.headers = checked.headers;
    shell.footers = checked.footers;
    shell.slot_sect_pr_xml = checked.slot_sect_pr_xml;
    shell.prefix_xml = checked.prefix_xml;
    shell.suffix_xml = checked.suffix_xml;
    shell.slot_meta = physical;
    // Empty roots preserve Word's implicit defaults. Injecting a default
    // Normal style would restyle the fixed text, and compatibilityMode=15
    // changes the placement of tables in documents with absent settings.
    let mut ids = shell.doc_rels.iter().map(|r| r.id.clone()).collect();
    for (kind, part) in [
        ("settings", &mut shell.settings_xml),
        ("styles", &mut shell.styles_xml),
    ] {
        if part.is_none() {
            *part = Some(format!(r#"<w:{kind} xmlns:w="{W_NS}"></w:{kind}>"#));
            crate::template_pkg::package::ensure_rel_entry(
                &mut shell.doc_rels,
                &mut ids,
                &format!("{REL_NS}/{kind}"),
                &format!("{kind}.xml"),
            );
        }
    }
    direct_stories::validate(&shell)?;
    Ok(shell)
}
