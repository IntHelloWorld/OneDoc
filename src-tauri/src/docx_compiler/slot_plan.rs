use super::body_emitter::{BodySection, BodyZoneRanges, EmissionLedger};
use super::numbering_xml::{build_footer_xml_with_opts, build_header_xml_with_text};
use super::ooxml_patch::{
    ct_sectpr_order, patch_sect_pr_xml, split_direct_children, OdIdAllocator,
};
use super::sections::SectionHeaderFooterRefs;
use crate::common::xml::{attr_val, local_name_bytes};
use crate::models::{StudioZoneSelection, StyleProfile, TemplateSlotFlowMode, TemplateSlotKind};
use crate::ooxml::spec::{CT_FOOTER, CT_HEADER, REL_FOOTER, REL_HEADER, W_NS};
use crate::template_pkg::{authoring, SanitizedDotxShell, SanitizedRel};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::BTreeMap;
use zip::CompressionMethod;

const DEFAULT_FALLBACK_SECT_PR: &str = "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1800\" w:bottom=\"1440\" w:left=\"1800\" w:header=\"851\" w:footer=\"992\" w:gutter=\"0\"/><w:docGrid w:linePitch=\"312\"/></w:sectPr>";

pub(super) struct SlotAssemblyPlan {
    pub(super) prefix_elements: Vec<String>,
    pub(super) section_sect_prs: Vec<String>,
    pub(super) emit_body_closing_sect_break: bool,
    pub(super) suffix_elements: Vec<String>,
    pub(super) trailing_sect_pr: String,
}

#[derive(PartialEq, Eq)]
enum SectionTail {
    NoBreak,
    AtBreak { inline: bool },
    FixedContent,
}

struct FixedZone {
    elements: Vec<String>,
    tail: SectionTail,
    leading_paragraph: Option<usize>,
}

impl FixedZone {
    fn closes_selected_section(
        &self,
        shell: &SanitizedDotxShell,
        selection: Option<&StudioZoneSelection>,
    ) -> bool {
        let Some(StudioZoneSelection::UserTopLevelRange {
            excluded_ranges, ..
        }) = selection
        else {
            return false;
        };
        // Either case can introduce a generated closing paragraph. Only an
        // original fixed carrier establishes an existing section boundary.
        if shell.slot_had_inline_sect_pr || !excluded_ranges.is_empty() {
            return false;
        }
        let Some(index) = self.leading_paragraph else {
            return false;
        };
        let paragraph = &self.elements[index];
        find_direct_inline_sect_pr_span(paragraph)
            .is_some_and(|(start, end)| &paragraph[start..end] == shell.slot_sect_pr_xml.as_str())
    }
}

fn split_top_level_elements(fragment: &str) -> Result<FixedZone, String> {
    enum Ancestor {
        Paragraph,
        Properties,
        Other,
    }
    let mut reader = Reader::from_str(fragment);
    let mut buf = Vec::new();
    let mut ancestors = Vec::new();
    let mut cur_start: Option<usize> = None;
    let mut cur_is_sect = false;
    let mut out = Vec::new();
    let mut tail = SectionTail::NoBreak;
    let mut nested_story_depth = None;
    let mut leading_paragraph = None;
    let mut before_content = true;

    loop {
        let depth = ancestors.len();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("固定区 XML 解析失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        // A block control can wrap both a closing paragraph and the next section.
        // Count actual blocks in order, excluding table cells and text boxes.
        match &ev {
            Event::Start(e) | Event::Empty(e) if nested_story_depth.is_none() => {
                let name = e.name();
                let local = local_name_bytes(name.as_ref());
                // Identify the original carrier before wrapping any loose sectPr
                // in a synthetic paragraph. Range markers do not take up a line.
                if depth == 0
                    && before_content
                    && !matches!(
                        local,
                        b"bookmarkStart" | b"bookmarkEnd" | b"proofErr" | b"permStart" | b"permEnd"
                    )
                {
                    leading_paragraph = (local == b"p").then_some(out.len());
                    before_content = false;
                }
                match local {
                    b"tc" | b"txbxContent" if matches!(ev, Event::Start(_)) => {
                        nested_story_depth = Some(depth + 1);
                    }
                    b"sectPr" => {
                        tail = SectionTail::AtBreak {
                            inline: matches!(
                                ancestors.as_slice(),
                                [.., Ancestor::Paragraph, Ancestor::Properties]
                            ),
                        }
                    }
                    b"p" | b"tbl" if matches!(tail, SectionTail::AtBreak { .. }) => {
                        tail = SectionTail::FixedContent;
                    }
                    _ => {}
                }
            }
            Event::End(_) if nested_story_depth == Some(depth) => nested_story_depth = None,
            _ => {}
        }

        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                if depth == 0 {
                    cur_start = Some(pos_before);
                    cur_is_sect = local_name_bytes(e.name().as_ref()) == b"sectPr";
                }
                ancestors.push(match local_name_bytes(e.name().as_ref()) {
                    b"p" => Ancestor::Paragraph,
                    b"pPr" => Ancestor::Properties,
                    _ => Ancestor::Other,
                });
            }
            Event::Empty(ref e) => {
                if depth == 0 {
                    let is_sect = local_name_bytes(e.name().as_ref()) == b"sectPr";
                    let raw = fragment[pos_before..pos_after].to_string();
                    out.push(if is_sect {
                        format!("<w:p><w:pPr>{raw}</w:pPr></w:p>")
                    } else {
                        raw
                    });
                }
            }
            Event::End(_) => {
                if depth == 1 {
                    if let Some(start) = cur_start.take() {
                        let raw = fragment[start..pos_after].to_string();
                        out.push(if cur_is_sect {
                            format!("<w:p><w:pPr>{raw}</w:pPr></w:p>")
                        } else {
                            raw
                        });
                    }
                    cur_is_sect = false;
                }
                ancestors.pop();
            }
            _ => {}
        }
        buf.clear();
    }
    Ok(FixedZone {
        elements: out,
        tail,
        leading_paragraph,
    })
}

fn find_direct_inline_sect_pr_span(el_xml: &str) -> Option<(usize, usize)> {
    let mut reader = Reader::from_str(el_xml);
    let mut buf = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    let mut sect_start: Option<usize> = None;
    let mut sect_depth = 0usize;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event_into(&mut buf) {
            Ok(ev) => ev,
            Err(_) => break,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local =
                    String::from_utf8_lossy(local_name_bytes(e.name().as_ref())).to_string();
                if sect_start.is_some() {
                    sect_depth += 1;
                } else if local == "sectPr"
                    && stack.len() == 2
                    && stack[0] == "p"
                    && stack[1] == "pPr"
                {
                    sect_start = Some(pos_before);
                    sect_depth = 1;
                }
                stack.push(local);
            }
            Event::Empty(ref e) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if sect_start.is_none()
                    && local == b"sectPr"
                    && stack.len() == 2
                    && stack[0] == "p"
                    && stack[1] == "pPr"
                {
                    return Some((pos_before, pos_after));
                }
            }
            Event::End(_) => {
                if let Some(start) = sect_start {
                    sect_depth = sect_depth.saturating_sub(1);
                    if sect_depth == 0 {
                        return Some((start, pos_after));
                    }
                }
                stack.pop();
            }
            _ => {}
        }
        buf.clear();
    }
    None
}

fn replace_direct_inline_sect_pr(el_xml: &str, new_sect_pr: &str) -> Result<String, String> {
    let Some((start, end)) = find_direct_inline_sect_pr_span(el_xml) else {
        return Err("段落中缺少可替换的 <w:pPr><w:sectPr>".to_string());
    };
    let mut out = String::with_capacity(el_xml.len() + new_sect_pr.len());
    out.push_str(&el_xml[..start]);
    out.push_str(new_sect_pr);
    out.push_str(&el_xml[end..]);
    Ok(out)
}

pub(super) fn alloc_hf_part(
    is_header: bool,
    xml: Vec<u8>,
    alloc: &mut OdIdAllocator,
    doc_rels: &mut Vec<SanitizedRel>,
    entries: &mut BTreeMap<String, (Vec<u8>, CompressionMethod)>,
    overrides: &mut BTreeMap<String, String>,
    compression: CompressionMethod,
) -> String {
    let (filename, rel_type, ct) = if is_header {
        (alloc.alloc_header_filename(), REL_HEADER, CT_HEADER)
    } else {
        (alloc.alloc_footer_filename(), REL_FOOTER, CT_FOOTER)
    };
    let rid = alloc.alloc_rid();
    doc_rels.push(SanitizedRel {
        id: rid.clone(),
        rel_type: rel_type.to_string(),
        target: filename.clone(),
    });
    overrides.insert(format!("/word/{filename}"), ct.to_string());
    entries.insert(format!("word/{filename}"), (xml, compression));
    rid
}

fn inspect_hf_presence(
    children: &[(String, String)],
) -> (bool, bool, bool, bool, bool, bool, bool) {
    let (mut h_def, mut h_first, mut h_even) = (false, false, false);
    let (mut f_def, mut f_first, mut f_even) = (false, false, false);
    let mut has_title_pg = false;

    for (name, xml) in children {
        if name == "titlePg" && !xml.contains("=\"0\"") && !xml.contains("=\"false\"") {
            has_title_pg = true;
            continue;
        }
        if name != "headerReference" && name != "footerReference" {
            continue;
        }
        let mut rdr = Reader::from_str(xml);
        let mut buf = Vec::new();
        while let Ok(ev) = rdr.read_event_into(&mut buf) {
            match ev {
                Event::Start(ref e) | Event::Empty(ref e) => {
                    let tp = attr_val(e, "w:type").unwrap_or_else(|| "default".to_string());
                    match (name.as_str(), tp.to_ascii_lowercase().as_str()) {
                        ("headerReference", "first") => h_first = true,
                        ("headerReference", "even") => h_even = true,
                        ("headerReference", _) => h_def = true,
                        ("footerReference", "first") => f_first = true,
                        ("footerReference", "even") => f_even = true,
                        ("footerReference", _) => f_def = true,
                        _ => {}
                    }
                    break;
                }
                Event::Eof => break,
                _ => {}
            }
            buf.clear();
        }
    }
    (h_def, h_first, h_even, f_def, f_first, f_even, has_title_pg)
}

fn ensure_pg_num_start_1(children: &mut Vec<(String, String)>) {
    if let Some((_, existing_pg)) = children.iter_mut().find(|(n, _)| n == "pgNumType") {
        let mut fmt = None;
        let mut start = None;
        let mut chap_style = None;
        let mut chap_sep = None;
        let mut rdr = Reader::from_str(existing_pg);
        let mut buf = Vec::new();
        while let Ok(ev) = rdr.read_event_into(&mut buf) {
            match ev {
                Event::Start(ref e) | Event::Empty(ref e) => {
                    fmt = attr_val(e, "w:fmt");
                    start = attr_val(e, "w:start");
                    chap_style = attr_val(e, "w:chapStyle");
                    chap_sep = attr_val(e, "w:chapSep");
                    break;
                }
                Event::Eof => break,
                _ => {}
            }
            buf.clear();
        }
        if start.is_none() {
            let mut attrs = Vec::new();
            if let Some(f) = fmt {
                attrs.push(format!("w:fmt=\"{f}\""));
            }
            attrs.push("w:start=\"1\"".to_string());
            if let Some(cs) = chap_style {
                attrs.push(format!("w:chapStyle=\"{cs}\""));
            }
            if let Some(cp) = chap_sep {
                attrs.push(format!("w:chapSep=\"{cp}\""));
            }
            *existing_pg = format!("<w:pgNumType {}/>", attrs.join(" "));
        }
    } else {
        children.push((
            "pgNumType".to_string(),
            "<w:pgNumType w:start=\"1\"/>".to_string(),
        ));
    }
}

fn strip_pg_num_start_if_unrequested(children: &mut Vec<(String, String)>) {
    let Some(idx) = children.iter().position(|(n, _)| n == "pgNumType") else {
        return;
    };
    let mut fmt = None;
    let mut chap_style = None;
    let mut chap_sep = None;
    {
        let mut rdr = Reader::from_str(&children[idx].1);
        let mut buf = Vec::new();
        while let Ok(ev) = rdr.read_event_into(&mut buf) {
            match ev {
                Event::Start(ref e) | Event::Empty(ref e) => {
                    fmt = attr_val(e, "w:fmt");
                    chap_style = attr_val(e, "w:chapStyle");
                    chap_sep = attr_val(e, "w:chapSep");
                    break;
                }
                Event::Eof => break,
                _ => {}
            }
            buf.clear();
        }
    }
    let mut attrs = Vec::new();
    if let Some(f) = fmt {
        attrs.push(format!("w:fmt=\"{f}\""));
    }
    if let Some(cs) = chap_style {
        attrs.push(format!("w:chapStyle=\"{cs}\""));
    }
    if let Some(cp) = chap_sep {
        attrs.push(format!("w:chapSep=\"{cp}\""));
    }
    if attrs.is_empty() {
        children.remove(idx);
    } else {
        children[idx].1 = format!("<w:pgNumType {}/>", attrs.join(" "));
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_anti_bleed_and_pg_start(
    sect_pr_xml: &str,
    need_hf_anti_bleed: bool,
    force_pg_start_1: bool,
    need_even_odd: bool,
    alloc: &mut OdIdAllocator,
    doc_rels: &mut Vec<SanitizedRel>,
    entries: &mut BTreeMap<String, (Vec<u8>, CompressionMethod)>,
    overrides: &mut BTreeMap<String, String>,
    compression: CompressionMethod,
) -> Result<String, String> {
    if !need_hf_anti_bleed && !force_pg_start_1 {
        return Ok(sect_pr_xml.to_string());
    }
    let mut split = split_direct_children(sect_pr_xml)?;
    if need_hf_anti_bleed {
        let (h_def, h_first, h_even, f_def, f_first, f_even, has_title_pg) =
            inspect_hf_presence(&split.children);
        let mut push_missing = |is_hdr: bool, tp: &str, missing: bool| {
            if !missing {
                return;
            }
            let kind = if is_hdr { "hdr" } else { "ftr" };
            let xml = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:{kind} xmlns:w=\"{W_NS}\"><w:p/></w:{kind}>");
            let rid = alloc_hf_part(
                is_hdr,
                xml.into_bytes(),
                alloc,
                doc_rels,
                entries,
                overrides,
                compression,
            );
            let tag = if is_hdr {
                "headerReference"
            } else {
                "footerReference"
            };
            split.children.push((
                tag.to_string(),
                format!("<w:{tag} w:type=\"{tp}\" r:id=\"{rid}\"/>"),
            ));
        };
        push_missing(true, "default", !h_def);
        push_missing(false, "default", !f_def);
        if has_title_pg {
            push_missing(true, "first", !h_first);
            push_missing(false, "first", !f_first);
        }
        if need_even_odd {
            push_missing(true, "even", !h_even);
            push_missing(false, "even", !f_even);
        }
    }
    if force_pg_start_1 {
        ensure_pg_num_start_1(&mut split.children);
    }
    split
        .children
        .sort_by_key(|(name, _)| ct_sectpr_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

/// A writer's section can replace only the default header or footer. Keep
/// the other story, including first/even variants, on its original part.
fn inherit_stories(
    patched: &str,
    prior: &str,
    cfg: &super::sections::SectionConfig,
    style: &StyleProfile,
    mut allocate: impl FnMut(bool, Vec<u8>) -> String,
) -> Result<String, String> {
    let mut result = split_direct_children(patched)?;
    let previous = split_direct_children(prior)?;
    let story = |name: &str| matches!(name, "headerReference" | "footerReference");
    result.children.retain(|(name, _)| !story(name));
    for (name, xml) in previous.children {
        let replace = match name.as_str() {
            "headerReference" => cfg.header_text.is_some(),
            "footerReference" => cfg.footer_text.is_some(),
            _ => continue,
        };
        if !replace || !default_story(&xml)? {
            result.children.push((name, xml));
        }
    }
    if let Some(text) = cfg.header_text.as_deref() {
        let rid = allocate(true, build_header_xml_with_text(style, Some(text))?);
        result.children.push((
            "headerReference".into(),
            format!(r#"<w:headerReference w:type="default" r:id="{rid}"/>"#),
        ));
    }
    if let Some(text) = cfg.footer_text.as_deref() {
        let hf = &style.header_footer;
        let show_page = match cfg.page_number_style.as_deref() {
            Some(format) => !format.eq_ignore_ascii_case("none"),
            None => hf.show_footer && hf.show_page_number,
        };
        let rid = allocate(
            false,
            build_footer_xml_with_opts(style, Some(text), show_page, false)?,
        );
        result.children.push((
            "footerReference".into(),
            format!(r#"<w:footerReference w:type="default" r:id="{rid}"/>"#),
        ));
    }
    result
        .children
        .sort_by_key(|(name, _)| ct_sectpr_order(name));
    let body: String = result.children.into_iter().map(|(_, xml)| xml).collect();
    Ok(format!("{}{body}{}", result.open_tag, result.close_tag))
}

fn default_story(xml: &str) -> Result<bool, String> {
    let mut reader = Reader::from_str(xml);
    let (Event::Empty(tag) | Event::Start(tag)) = reader.read_event().map_err(|e| e.to_string())?
    else {
        return Err("分节的页眉页脚引用无效".into());
    };
    match attr_val(&tag, "w:type").as_deref() {
        Some("default") => Ok(true),
        Some("first" | "even") => Ok(false),
        _ => Err("分节的页眉页脚类型无效".into()),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_slot_assembly_plan<F>(
    shell: &SanitizedDotxShell,
    inherit_sections: bool,
    prefix_xml: &str,
    suffix_xml: &str,
    sections: &[BodySection],
    snapshot: &StyleProfile,
    effective_style: &StyleProfile,
    need_even_odd_active: bool,
    compression: CompressionMethod,
    alloc: &mut OdIdAllocator,
    doc_rels: &mut Vec<SanitizedRel>,
    entries: &mut BTreeMap<String, (Vec<u8>, CompressionMethod)>,
    overrides: &mut BTreeMap<String, String>,
    ledger: &mut EmissionLedger,
    mut alloc_section_hf: F,
) -> Result<SlotAssemblyPlan, String>
where
    F: FnMut(
        usize,
        &super::sections::SectionConfig,
        &mut OdIdAllocator,
        &mut Vec<SanitizedRel>,
        &mut BTreeMap<String, (Vec<u8>, CompressionMethod)>,
        &mut BTreeMap<String, String>,
    ) -> Result<SectionHeaderFooterRefs, String>,
{
    let prefix = split_top_level_elements(prefix_xml)?;
    let suffix = split_top_level_elements(suffix_xml)?;

    // A direct slot owns only the editable children. Its section is
    // already closed by the first fixed suffix carrier or the terminal
    // sectPr. Preserve linked stories and the original restart sequence
    // even when a retained section break immediately precedes the slot.
    if let Some(meta) = native_slot_meta(shell) {
        if meta.slot_meta.as_ref() != Some(&shell.slot_meta)
            || shell.slot_had_inline_sect_pr
            || shell.sect_pr_xml.trim().is_empty()
            || sections.len() != 1
            || ledger.spans.iter().any(|span| span.kind == "section_break")
            || snapshot.page != effective_style.page
            || snapshot.header_footer != effective_style.header_footer
        {
            return Err("原稿固定区的分节、页面设置和页眉页脚不能重写".into());
        }
        position_ledger(ledger, prefix.elements.len(), suffix.elements.len());
        return Ok(SlotAssemblyPlan {
            prefix_elements: prefix.elements,
            section_sect_prs: vec![shell.slot_sect_pr_xml.clone()],
            emit_body_closing_sect_break: false,
            suffix_elements: suffix.elements,
            trailing_sect_pr: shell.sect_pr_xml.clone(),
        });
    }

    // A manual range can follow fixed pages in the same native section.
    // A page break changes flow, but does not end that section's linked stories.
    let independent_page =
        shell.slot_meta.prefix_flow == Some(TemplateSlotFlowMode::IndependentPage);
    let managed = shell.managed_slot_meta();
    let (need_hf_anti_bleed, force_pg_start_1) = match prefix.tail {
        _ if !shell.slot_meta.has_prefix => (false, false),
        SectionTail::NoBreak => (independent_page, independent_page),
        _ if managed.kind != TemplateSlotKind::UserSelectedRange => {
            // Automatic slots retain the direct-paragraph boundary rule.
            let isolate = independent_page
                || prefix
                    .elements
                    .iter()
                    .any(|el| find_direct_inline_sect_pr_span(el).is_some());
            (isolate, independent_page)
        }
        // A complete existing section can start on an independent page and
        // still inherit its stories and counter from the preceding section.
        SectionTail::AtBreak { inline: true }
            if suffix.closes_selected_section(shell, managed.source_selection.as_ref()) =>
        {
            (false, false)
        }
        SectionTail::AtBreak { .. } => (true, independent_page),
        SectionTail::FixedContent => (false, false),
    };
    let prefix_elements = prefix.elements;
    let mut suffix_elements = suffix.elements;

    let base_slot_sect_pr = if !shell.slot_sect_pr_xml.trim().is_empty() {
        shell.slot_sect_pr_xml.as_str()
    } else if !shell.sect_pr_xml.trim().is_empty() {
        shell.sect_pr_xml.as_str()
    } else {
        DEFAULT_FALLBACK_SECT_PR
    };
    let trailing_base_sect_pr = if !shell.sect_pr_xml.trim().is_empty() {
        shell.sect_pr_xml.as_str()
    } else {
        base_slot_sect_pr
    };

    let hf_override_global = effective_style.header_footer != snapshot.header_footer;
    let mut section_sect_prs = Vec::with_capacity(sections.len());
    let mut previous_format = None;
    for (s_idx, sec) in sections.iter().enumerate() {
        let sec_has_hf_override = !inherit_sections
            && (sec.cfg.header_text.is_some()
                || sec.cfg.footer_text.is_some()
                || sec.cfg.different_first_page.is_some()
                || (s_idx == 0 && hf_override_global));
        let hf_refs = if sec_has_hf_override {
            Some(alloc_section_hf(
                s_idx, &sec.cfg, alloc, doc_rels, entries, overrides,
            )?)
        } else {
            None
        };
        let force_title_pg = hf_refs
            .as_ref()
            .map(|r| r.different_first_page)
            .or(sec.cfg.different_first_page);

        // Hiding the footer PAGE field keeps the printed format for
        // PAGEREF and does not introduce a new counter.
        let mut continued;
        let cfg = if inherit_sections && sec.cfg.page_number_style.as_deref() == Some("none") {
            continued = sec.cfg.clone();
            continued.page_number_style.clone_from(&previous_format);
            &continued
        } else {
            if inherit_sections {
                previous_format.clone_from(&sec.cfg.page_number_style);
            }
            &sec.cfg
        };
        let mut patched = patch_sect_pr_xml(
            base_slot_sect_pr,
            Some(&snapshot.page),
            &sec.geom,
            hf_refs.as_ref(),
            force_title_pg,
            if s_idx == 0
                && !sec_has_hf_override
                && sec.cfg.page_number_style.is_none()
                && sec.cfg.page_number_start.is_none()
            {
                None
            } else {
                Some(cfg)
            },
        )?;

        if s_idx == 0 {
            let apply_pg1 = force_pg_start_1 && sec.cfg.page_number_start.is_none();
            patched = apply_anti_bleed_and_pg_start(
                &patched,
                need_hf_anti_bleed,
                apply_pg1,
                need_even_odd_active,
                alloc,
                doc_rels,
                entries,
                overrides,
                compression,
            )?;
        } else if sec.cfg.page_number_start.is_none() {
            let mut split = split_direct_children(&patched)?;
            strip_pg_num_start_if_unrequested(&mut split.children);
            let body: String = split.children.into_iter().map(|(_, s)| s).collect();
            patched = format!("{}{body}{}", split.open_tag, split.close_tag);
        }
        if inherit_sections {
            patched = inherit_stories(
                &patched,
                section_sect_prs
                    .last()
                    .map(String::as_str)
                    .unwrap_or(base_slot_sect_pr),
                &sec.cfg,
                effective_style,
                |header, bytes| {
                    alloc_hf_part(
                        header,
                        bytes,
                        alloc,
                        doc_rels,
                        entries,
                        overrides,
                        compression,
                    )
                },
            )?;
        }
        section_sect_prs.push(patched);
    }

    let first_suffix_sect_idx = suffix_elements
        .iter()
        .position(|el| find_direct_inline_sect_pr_span(el).is_some());

    let last_body_sect_pr = section_sect_prs
        .last()
        .cloned()
        .unwrap_or_else(|| base_slot_sect_pr.to_string());

    let (emit_body_closing_sect_break, trailing_sect_pr) = if suffix_elements.is_empty() {
        (false, last_body_sect_pr)
    } else if shell.slot_had_inline_sect_pr {
        (true, trailing_base_sect_pr.to_string())
    } else if let Some(idx) = first_suffix_sect_idx {
        suffix_elements[idx] =
            replace_direct_inline_sect_pr(&suffix_elements[idx], &last_body_sect_pr)?;
        (false, trailing_base_sect_pr.to_string())
    } else {
        (false, last_body_sect_pr)
    };

    let suffix_count = usize::from(emit_body_closing_sect_break) + suffix_elements.len();
    position_ledger(ledger, prefix_elements.len(), suffix_count);
    Ok(SlotAssemblyPlan {
        prefix_elements,
        section_sect_prs,
        emit_body_closing_sect_break,
        suffix_elements,
        trailing_sect_pr,
    })
}

pub(super) fn native_slot_meta(shell: &SanitizedDotxShell) -> Option<&crate::models::DotxMetadata> {
    shell.existing_meta.as_ref().filter(|m| {
        shell.slot_meta.kind == TemplateSlotKind::BodyTag
            && matches!(
                m.source_kind.as_str(),
                authoring::MASTER | authoring::WRITING
            )
    })
}

fn position_ledger(ledger: &mut EmissionLedger, prefix_count: usize, suffix_count: usize) {
    let editable_count = ledger.zones.editable_range.end;
    for span in &mut ledger.spans {
        span.elem_range =
            (span.elem_range.start + prefix_count)..(span.elem_range.end + prefix_count);
        span.anchor_elem = span.anchor_elem.map(|a| a + prefix_count);
    }
    ledger.zones = BodyZoneRanges {
        prefix_range: 0..prefix_count,
        editable_range: prefix_count..(prefix_count + editable_count),
        suffix_range: (prefix_count + editable_count)
            ..(prefix_count + editable_count + suffix_count),
    };
}
