use super::body_sanitize::collect_referenced_rids_ns;
use super::doc_props::scan_foreign_custom_doc_props;
use super::package::validate_managed_odtpl_bytes;
use super::sanitizer::SanitizedDotxShell;
use super::xml_sanitize::parse_field_instruction;
use crate::common::image::{parse_image_dimensions, sniff_image_format};
use crate::common::xml::{attr_val, local_name_str};
use crate::common::zip_guard::resolve_ooxml_target;
use crate::models::{
    DocBlock, TemplateHeaderFooterLockInfo, TemplateLeakAuditReport, TemplateLeakCustomPropItem,
    TemplateLeakDocPropItem, TemplateLeakHeadingItem, TemplateLeakImageItem, TemplateLeakTextItem,
    TemplateSanitizationNotice, TemplateSkeleton,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, BTreeSet, HashSet};

fn is_allowed_hf_field_cmd(cmd: &str) -> bool {
    cmd == "PAGE" || cmd == "NUMPAGES"
}

fn inspect_hf_part_lock(part: &str, xml: &str, reasons: &mut Vec<String>) -> bool {
    let mut locked = false;
    let mut seen_reasons: HashSet<String> = HashSet::new();
    let mut push_reason = |reason: String| {
        locked = true;
        if seen_reasons.insert(reason.clone()) {
            reasons.push(reason);
        }
    };

    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_instr = false;
    let mut fld_frames: Vec<(String, bool)> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "drawing" | "pict" | "shape" | "txbxContent" | "AlternateContent" => {
                        push_reason(format!("{part}: 包含图形/文本框/浮动对象 (<{local}>)"));
                    }
                    "tbl" => {
                        push_reason(format!("{part}: 包含复杂表格排版 (<w:tbl>)"));
                    }
                    "fldSimple" => {
                        let instr = attr_val(e, "w:instr").unwrap_or_default();
                        match parse_field_instruction(&instr) {
                            Some((cmd, _)) if is_allowed_hf_field_cmd(&cmd) => {}
                            Some((cmd, _)) => {
                                push_reason(format!("{part}: 包含非页码动态域 ({cmd})"));
                            }
                            None => {
                                push_reason(format!("{part}: 包含未识别动态域 (<w:fldSimple>)"));
                            }
                        }
                    }
                    "fldChar" => match attr_val(e, "w:fldCharType").as_deref() {
                        Some("begin") => fld_frames.push((String::new(), false)),
                        Some("separate") => {
                            if let Some(top) = fld_frames.last_mut() {
                                top.1 = true;
                            }
                        }
                        Some("end") => {
                            if let Some((instr, _)) = fld_frames.pop() {
                                match parse_field_instruction(&instr) {
                                    Some((cmd, _)) if is_allowed_hf_field_cmd(&cmd) => {}
                                    Some((cmd, _)) => {
                                        push_reason(format!("{part}: 包含非页码动态域 ({cmd})"));
                                    }
                                    None if !instr.trim().is_empty() => {
                                        push_reason(format!("{part}: 包含复杂域指令"));
                                    }
                                    None => {}
                                }
                            }
                        }
                        _ => {}
                    },
                    "instrText" if is_start => {
                        in_instr = true;
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref t)) if in_instr => {
                if let Ok(decoded) = t.unescape() {
                    if let Some(top) = fld_frames.last_mut() {
                        if !top.1 {
                            top.0.push_str(&decoded);
                        }
                    }
                }
            }
            Ok(Event::CData(ref c)) if in_instr => {
                if let Some(top) = fld_frames.last_mut() {
                    if !top.1 {
                        top.0.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                if local_name_str(e.name().as_ref()) == "instrText" {
                    in_instr = false;
                }
            }
            _ => {}
        }
        buf.clear();
    }

    locked
}

pub fn inspect_header_footer_lock(shell: &SanitizedDotxShell) -> TemplateHeaderFooterLockInfo {
    let mut locked_parts = Vec::new();
    let mut reasons = Vec::new();

    for (part, xml) in shell.headers.iter().chain(shell.footers.iter()) {
        if inspect_hf_part_lock(part, xml, &mut reasons) {
            locked_parts.push(part.clone());
        }
    }

    TemplateHeaderFooterLockInfo {
        locked: !locked_parts.is_empty(),
        locked_parts,
        reasons,
    }
}

fn find_next_placeholder_open(text: &str, from: usize) -> Option<(usize, usize)> {
    let slice = &text[from..];
    for (idx, ch) in slice.char_indices() {
        if ch != '{' && ch != '｛' {
            continue;
        }
        let after_first = idx + ch.len_utf8();
        let Some(second) = slice[after_first..].chars().next() else {
            break;
        };
        if second == '{' || second == '｛' {
            return Some((from + idx, from + after_first + second.len_utf8()));
        }
    }
    None
}

fn find_next_placeholder_close(text: &str, from: usize) -> Option<usize> {
    let slice = &text[from..];
    for (idx, ch) in slice.char_indices() {
        if ch != '}' && ch != '｝' {
            continue;
        }
        let after_first = idx + ch.len_utf8();
        let Some(second) = slice[after_first..].chars().next() else {
            break;
        };
        if second == '}' || second == '｝' {
            return Some(from + after_first + second.len_utf8());
        }
    }
    None
}

fn strip_placeholder_tokens(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0usize;
    while let Some((open_start, inner_start)) = find_next_placeholder_open(raw, cursor) {
        let Some(close_end) = find_next_placeholder_close(raw, inner_start) else {
            break;
        };
        out.push_str(&raw[cursor..open_start]);
        cursor = close_end;
    }
    out.push_str(&raw[cursor..]);
    out
}

fn is_decoration_punct(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '—'
            | '–'
            | '―'
            | '－'
            | '-'
            | '/'
            | '|'
            | '\\'
            | '·'
            | '•'
            | '*'
            | '='
            | '_'
            | '.'
            | ','
            | '、'
    )
}

fn clean_fixed_zone_paragraph_text(raw: &str, had_field: bool) -> Option<String> {
    let no_tokens = strip_placeholder_tokens(raw);
    let collapsed = no_tokens.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = if had_field {
        collapsed
            .trim_matches(|c: char| {
                matches!(c, ' ' | '\t' | '—' | '–' | '―' | '－' | '-' | '/' | '|')
            })
            .trim()
    } else {
        collapsed.trim()
    };
    if trimmed.is_empty() || trimmed.chars().all(is_decoration_punct) {
        return None;
    }

    if had_field {
        let residual: String = trimmed
            .split_whitespace()
            .filter(|tok| {
                let lower = tok.to_ascii_lowercase();
                !matches!(lower.as_str(), "page" | "of")
            })
            .collect::<Vec<_>>()
            .join(" ");
        let without_zh_page = residual.replace(['第', '页', '共'], "");
        if without_zh_page.trim().chars().all(is_decoration_punct) {
            return None;
        }
    }

    Some(trimmed.to_string())
}

fn scan_part_fixed_texts(
    part: &str,
    zone: &str,
    xml: &str,
    seen: &mut HashSet<(String, String)>,
    out: &mut Vec<TemplateLeakTextItem>,
) {
    if xml.trim().is_empty() {
        return;
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut para_stack: Vec<(String, bool)> = Vec::new();
    let mut in_t = false;
    let mut in_instr_text = false;
    let mut fld_simple_depth = 0usize;
    let mut fld_depth = 0usize;

    let flush_para = |raw: String,
                      had_field: bool,
                      seen: &mut HashSet<(String, String)>,
                      out: &mut Vec<TemplateLeakTextItem>| {
        if let Some(cleaned) = clean_fixed_zone_paragraph_text(&raw, had_field) {
            if seen.insert((part.to_string(), cleaned.clone())) {
                out.push(TemplateLeakTextItem {
                    part: part.to_string(),
                    zone: zone.to_string(),
                    text: cleaned,
                });
            }
        }
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "p" => para_stack.push((String::new(), false)),
                    "t" => in_t = true,
                    "instrText" => in_instr_text = true,
                    "fldSimple" => {
                        fld_simple_depth += 1;
                        if let Some(top) = para_stack.last_mut() {
                            top.1 = true;
                        }
                    }
                    "fldChar" => {
                        if let Some(top) = para_stack.last_mut() {
                            top.1 = true;
                        }
                        match attr_val(e, "w:fldCharType").as_deref() {
                            Some("begin") => fld_depth += 1,
                            Some("end") => fld_depth = fld_depth.saturating_sub(1),
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "br" | "cr" | "tab" => {
                        if let Some((buf_str, _)) = para_stack.last_mut() {
                            if !buf_str.is_empty() && !buf_str.ends_with(char::is_whitespace) {
                                buf_str.push(' ');
                            }
                        }
                    }
                    "fldSimple" => {
                        if let Some(top) = para_stack.last_mut() {
                            top.1 = true;
                        }
                    }
                    "fldChar" => {
                        if let Some(top) = para_stack.last_mut() {
                            top.1 = true;
                        }
                        match attr_val(e, "w:fldCharType").as_deref() {
                            Some("begin") => fld_depth += 1,
                            Some("end") => fld_depth = fld_depth.saturating_sub(1),
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref t)) => {
                if in_t && !in_instr_text && fld_simple_depth == 0 && fld_depth == 0 {
                    if let Ok(decoded) = t.unescape() {
                        if let Some((buf_str, _)) = para_stack.last_mut() {
                            buf_str.push_str(&decoded);
                        }
                    }
                }
            }
            Ok(Event::CData(ref c)) => {
                if in_t && !in_instr_text && fld_simple_depth == 0 && fld_depth == 0 {
                    if let Some((buf_str, _)) = para_stack.last_mut() {
                        buf_str.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "t" => in_t = false,
                    "instrText" => in_instr_text = false,
                    "fldSimple" => fld_simple_depth = fld_simple_depth.saturating_sub(1),
                    "p" => {
                        if let Some((raw, had_field)) = para_stack.pop() {
                            flush_para(raw, had_field, seen, out);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        buf.clear();
    }

    while let Some((raw, had_field)) = para_stack.pop() {
        flush_para(raw, had_field, seen, out);
    }
}

fn scan_embedded_images(shell: &SanitizedDotxShell) -> Vec<TemplateLeakImageItem> {
    let mut doc_and_body_xmlns = shell.doc_root_attrs.clone();
    doc_and_body_xmlns.extend(shell.body_attrs.clone());

    let prefix_rids = collect_referenced_rids_ns(&shell.prefix_xml, &doc_and_body_xmlns);
    let suffix_rids = collect_referenced_rids_ns(&shell.suffix_xml, &doc_and_body_xmlns);

    let mut media_refs: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for rel in &shell.doc_rels {
        if !rel.rel_type.to_ascii_lowercase().ends_with("/image") {
            continue;
        }
        let Some(target_path) = resolve_ooxml_target("word", &rel.target) else {
            continue;
        };
        if prefix_rids.contains(&rel.id) {
            media_refs
                .entry(target_path.clone())
                .or_default()
                .insert("prefix".to_string());
        }
        if suffix_rids.contains(&rel.id) {
            media_refs
                .entry(target_path)
                .or_default()
                .insert("suffix".to_string());
        }
    }

    for (part_path, xml) in shell.headers.iter().chain(shell.footers.iter()) {
        let file_name = part_path.strip_prefix("word/").unwrap_or(part_path);
        let rels_key = format!("word/_rels/{file_name}.rels");
        let Some(rels) = shell.part_rels.get(&rels_key) else {
            continue;
        };
        let part_rids = collect_referenced_rids_ns(xml, &[]);
        for rel in rels {
            if !rel.rel_type.to_ascii_lowercase().ends_with("/image") {
                continue;
            }
            if !part_rids.contains(&rel.id) {
                continue;
            }
            if let Some(target_path) = resolve_ooxml_target("word", &rel.target) {
                media_refs
                    .entry(target_path)
                    .or_default()
                    .insert(part_path.clone());
            }
        }
    }

    shell
        .media
        .iter()
        .map(|(path, bytes)| {
            let format = sniff_image_format(bytes)
                .map(|(ext, _)| ext.to_string())
                .unwrap_or_else(|| {
                    path.rsplit('.')
                        .next()
                        .unwrap_or("unknown")
                        .to_ascii_lowercase()
                });
            let (width_px, height_px) = parse_image_dimensions(bytes);
            let referenced_parts = media_refs
                .get(path)
                .map(|s| s.iter().cloned().collect())
                .unwrap_or_default();
            TemplateLeakImageItem {
                path: path.clone(),
                format,
                width_px,
                height_px,
                size_bytes: bytes.len() as u64,
                referenced_parts,
            }
        })
        .collect()
}

/// Extracts heading outline items using an exhaustive `match` over all 13 `DocBlock` variants.
pub fn extract_outline_headings_from_skeleton(
    skeleton: Option<&TemplateSkeleton>,
) -> Vec<TemplateLeakHeadingItem> {
    let mut out = Vec::new();
    let Some(skel) = skeleton else {
        return out;
    };
    for block in &skel.blocks {
        match block {
            DocBlock::Heading {
                id, level, text, ..
            } => {
                out.push(TemplateLeakHeadingItem {
                    block_id: id.clone(),
                    level: *level,
                    text: text.clone(),
                });
            }
            DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Paragraph { .. }
            | DocBlock::List { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Table { .. }
            | DocBlock::Divider { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::Image { .. }
            | DocBlock::Toc { .. }
            | DocBlock::SectionBreak { .. } => {}
        }
    }
    out
}

fn bounded_custom_prop_preview(inner_xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(inner_xml);
    let mut buf = Vec::new();
    let mut raw = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Text(ref t)) => {
                if let Ok(decoded) = t.unescape() {
                    raw.push_str(&decoded);
                }
            }
            Ok(Event::CData(ref c)) => {
                raw.push_str(&String::from_utf8_lossy(c.as_ref()));
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    const MAX_PREVIEW_CHARS: usize = 80;
    let count = trimmed.chars().count();
    if count <= MAX_PREVIEW_CHARS {
        Some(trimmed.to_string())
    } else {
        let prefix: String = trimmed.chars().take(MAX_PREVIEW_CHARS).collect();
        Some(format!("{prefix}..."))
    }
}

fn scan_custom_properties(shell: &SanitizedDotxShell) -> Vec<TemplateLeakCustomPropItem> {
    let mut allowed: HashSet<&str> = HashSet::new();
    for field in &shell.fields {
        if matches!(field.source_kind.as_str(), "docproperty" | "placeholder") {
            let key = field.key.trim();
            if !key.is_empty() {
                allowed.insert(key);
            }
            let label = field.label.trim();
            if !label.is_empty() {
                allowed.insert(label);
            }
        }
    }
    shell
        .doc_props_custom
        .foreign_props
        .iter()
        .map(|prop| {
            let referenced_by_field = allowed.contains(prop.name.trim());
            TemplateLeakCustomPropItem {
                name: prop.name.clone(),
                referenced_by_field,
                will_strip_on_save: !referenced_by_field,
                value_preview: bounded_custom_prop_preview(&prop.inner_xml),
            }
        })
        .collect()
}

fn scan_sanitization_notices(shell: &SanitizedDotxShell) -> Vec<TemplateSanitizationNotice> {
    let mut notices = Vec::new();
    let mut seen: HashSet<(String, String, Option<String>)> = HashSet::new();

    for diag in &shell.diagnostics {
        let key = (diag.code.clone(), diag.message.clone(), diag.part.clone());
        if seen.insert(key) {
            notices.push(TemplateSanitizationNotice {
                code: diag.code.clone(),
                severity: diag.severity.clone(),
                message: diag.message.clone(),
                part: diag.part.clone(),
            });
        }
    }

    for warn in &shell.warnings {
        let lower = warn.to_ascii_lowercase();
        if lower.contains("docvars") {
            let part = Some("word/settings.xml".to_string());
            let key = ("docvars_stripped".to_string(), warn.clone(), part.clone());
            if seen.insert(key) {
                notices.push(TemplateSanitizationNotice {
                    code: "docvars_stripped".to_string(),
                    severity: "warning".to_string(),
                    message: warn.clone(),
                    part,
                });
            }
        } else if lower.contains("vanish")
            && !notices.iter().any(|n| n.code == "hidden_vanish_stripped")
        {
            let key = ("hidden_vanish_stripped".to_string(), warn.clone(), None);
            if seen.insert(key) {
                notices.push(TemplateSanitizationNotice {
                    code: "hidden_vanish_stripped".to_string(),
                    severity: "warning".to_string(),
                    message: warn.clone(),
                    part: None,
                });
            }
        }
    }

    notices
}

pub fn scan_template_leak_audit_with_doc_props(
    shell: &SanitizedDotxShell,
    template_id: Option<&str>,
    shell_hash: Option<&str>,
    template_revision: Option<&str>,
    draft_skeleton: Option<&TemplateSkeleton>,
    extra_doc_props: Vec<TemplateLeakDocPropItem>,
) -> TemplateLeakAuditReport {
    let mut fixed_zone_texts = Vec::new();
    let mut seen_texts = HashSet::new();
    scan_part_fixed_texts(
        "prefix",
        "prefix",
        &shell.prefix_xml,
        &mut seen_texts,
        &mut fixed_zone_texts,
    );
    scan_part_fixed_texts(
        "suffix",
        "suffix",
        &shell.suffix_xml,
        &mut seen_texts,
        &mut fixed_zone_texts,
    );
    for (part, xml) in &shell.headers {
        scan_part_fixed_texts(part, "header", xml, &mut seen_texts, &mut fixed_zone_texts);
    }
    for (part, xml) in &shell.footers {
        scan_part_fixed_texts(part, "footer", xml, &mut seen_texts, &mut fixed_zone_texts);
    }

    let embedded_images = scan_embedded_images(shell);
    let outline_skeleton = draft_skeleton.or_else(|| {
        shell
            .existing_meta
            .as_ref()
            .and_then(|m| m.skeleton.as_ref())
    });
    let outline_headings = extract_outline_headings_from_skeleton(outline_skeleton);
    let custom_properties = scan_custom_properties(shell);
    let sanitization_notices = scan_sanitization_notices(shell);
    let header_footer_lock = inspect_header_footer_lock(shell);

    let mut doc_props_items = extra_doc_props;
    let mut seen_doc_props: HashSet<(String, String, String)> = doc_props_items
        .iter()
        .map(|item| (item.part.clone(), item.key.clone(), item.value.clone()))
        .collect();
    scan_foreign_custom_doc_props(
        &shell.fields,
        &shell.doc_props_custom.foreign_props,
        &mut seen_doc_props,
        &mut doc_props_items,
    );

    TemplateLeakAuditReport {
        template_id: template_id.map(str::to_string),
        shell_hash: shell_hash.map(str::to_string),
        template_revision: template_revision.map(str::to_string),
        fixed_zone_texts,
        embedded_images,
        outline_headings,
        custom_properties,
        sanitization_notices,
        header_footer_lock,
        doc_props_items,
    }
}

pub fn scan_template_leak_audit(
    shell: &SanitizedDotxShell,
    template_id: Option<&str>,
    shell_hash: Option<&str>,
    template_revision: Option<&str>,
    draft_skeleton: Option<&TemplateSkeleton>,
) -> TemplateLeakAuditReport {
    scan_template_leak_audit_with_doc_props(
        shell,
        template_id,
        shell_hash,
        template_revision,
        draft_skeleton,
        Vec::new(),
    )
}

pub fn scan_odtpl_bytes_leak_audit(
    bytes: &[u8],
    draft_skeleton: Option<&TemplateSkeleton>,
) -> Result<TemplateLeakAuditReport, String> {
    let (shell, entry) = validate_managed_odtpl_bytes(bytes)?;
    let doc_props_items = super::doc_props::scan_doc_props_from_zip_bytes(
        bytes,
        &shell.fields,
        Some(&shell.doc_props_custom.foreign_props),
    )?;
    Ok(scan_template_leak_audit_with_doc_props(
        &shell,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        draft_skeleton,
        doc_props_items,
    ))
}

#[cfg(test)]
#[path = "leak_audit_tests.rs"]
mod tests;
