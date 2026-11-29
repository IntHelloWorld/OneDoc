use super::diff::format_text_body_runs;
use super::xml_helpers::split_paragraph_outer;
use crate::common::xml::{attr_val, escape_xml_attr, local_name_bytes as local_name};
use crate::ooxml::spec::{CT_COMMENTS, REL_COMMENTS, W_NS};
use quick_xml::events::Event;
use quick_xml::Reader;
fn find_direct_run_match_and_wrap_comment(inner: &str, needle: &str, cid: u64) -> Option<String> {
    // Locate top-level <w:r>...</w:r> slices directly inside paragraph inner XML
    let mut reader = Reader::from_str(inner);
    let mut depth = 0usize;
    let mut run_start: Option<usize> = None;
    let mut rpr_start: Option<usize> = None;
    let mut current_rpr: Option<String> = None;
    let mut run_text = String::new();
    let mut in_t = false;
    let mut run_has_special = false;

    #[derive(Clone)]
    struct RunSpan {
        start: usize,
        end: usize,
        rpr: String,
        text: String,
        char_start: usize,
        char_end: usize,
    }

    let mut runs: Vec<RunSpan> = Vec::new();
    let mut total_chars = 0usize;

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = match reader.read_event() {
            Ok(e) => e,
            Err(_) => return None,
        };
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Start(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                depth += 1;
                if depth == 1 && local == b"r" {
                    run_start = Some(pos_before);
                    current_rpr = None;
                    run_text.clear();
                    in_t = false;
                    run_has_special = false;
                } else if run_start.is_some() {
                    if depth == 2 && local == b"rPr" {
                        rpr_start = Some(pos_before);
                    } else if local == b"t" && depth == 2 {
                        in_t = true;
                    } else if matches!(local, b"drawing" | b"pict" | b"fldChar" | b"instrText") {
                        run_has_special = true;
                    }
                }
            }
            Event::Empty(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if run_start.is_some()
                    && matches!(
                        local,
                        b"drawing" | b"pict" | b"fldChar" | b"br" | b"tab" | b"commentReference"
                    )
                {
                    run_has_special = true;
                }
            }
            Event::Text(ref e) => {
                if run_start.is_some() && in_t {
                    if let Ok(t) = e.unescape() {
                        run_text.push_str(&t);
                    }
                }
            }
            Event::End(ref e) => {
                let n = e.name();
                let local = local_name(n.as_ref());
                if run_start.is_some() {
                    if local == b"t" && depth == 2 {
                        in_t = false;
                    } else if depth == 2 && local == b"rPr" {
                        if let Some(s) = rpr_start.take() {
                            current_rpr = Some(inner[s..pos_after].to_string());
                        }
                    } else if depth == 1 && local == b"r" {
                        if let Some(rs) = run_start.take() {
                            if !run_has_special && !run_text.is_empty() {
                                let len = run_text.chars().count();
                                runs.push(RunSpan {
                                    start: rs,
                                    end: pos_after,
                                    rpr: current_rpr.take().unwrap_or_default(),
                                    text: std::mem::take(&mut run_text),
                                    char_start: total_chars,
                                    char_end: total_chars + len,
                                });
                                total_chars += len;
                            }
                        }
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Event::Eof => break,
            _ => {}
        }
    }

    if runs.is_empty() {
        return None;
    }

    let combined: String = runs.iter().map(|r| r.text.as_str()).collect();
    let byte_idx = combined.find(needle)?;
    let match_start_char = combined[..byte_idx].chars().count();
    let match_end_char = match_start_char + needle.chars().count();

    let first_idx = runs.iter().position(|r| r.char_end > match_start_char)?;
    let last_idx = runs.iter().rposition(|r| r.char_start < match_end_char)?;

    // Ensure no unrelated non-run elements sit strictly between first_idx and last_idx
    for w in runs[first_idx..=last_idx].windows(2) {
        if !inner[w[0].end..w[1].start].trim().is_empty() {
            return None;
        }
    }

    let mut replacement = String::new();
    let first_run = &runs[first_idx];
    let last_run = &runs[last_idx];
    let slice_start = first_run.start;
    let slice_end = last_run.end;

    // Prefix of first_run before match
    let local_start = match_start_char.saturating_sub(first_run.char_start);
    if local_start > 0 {
        let prefix: String = first_run.text.chars().take(local_start).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &prefix)
        ));
    }

    replacement.push_str(&format!("<w:commentRangeStart w:id=\"{}\"/>", cid));

    if first_idx == last_idx {
        let local_end = match_end_char.saturating_sub(first_run.char_start);
        let mid: String = first_run
            .text
            .chars()
            .skip(local_start)
            .take(local_end.saturating_sub(local_start))
            .collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &mid)
        ));
        replacement.push_str(&format!(
            "<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        ));
        let suffix: String = first_run.text.chars().skip(local_end).collect();
        if !suffix.is_empty() {
            replacement.push_str(&format!(
                "<w:r>{}{}</w:r>",
                first_run.rpr,
                format_text_body_runs("w:t", &suffix)
            ));
        }
    } else {
        let first_mid: String = first_run.text.chars().skip(local_start).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            first_run.rpr,
            format_text_body_runs("w:t", &first_mid)
        ));
        for mid_run in &runs[first_idx + 1..last_idx] {
            replacement.push_str(&inner[mid_run.start..mid_run.end]);
        }
        let local_end = match_end_char.saturating_sub(last_run.char_start);
        let last_mid: String = last_run.text.chars().take(local_end).collect();
        replacement.push_str(&format!(
            "<w:r>{}{}</w:r>",
            last_run.rpr,
            format_text_body_runs("w:t", &last_mid)
        ));
        replacement.push_str(&format!(
            "<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        ));
        let suffix: String = last_run.text.chars().skip(local_end).collect();
        if !suffix.is_empty() {
            replacement.push_str(&format!(
                "<w:r>{}{}</w:r>",
                last_run.rpr,
                format_text_body_runs("w:t", &suffix)
            ));
        }
    }

    let mut out = String::with_capacity(inner.len() + replacement.len());
    out.push_str(&inner[..slice_start]);
    out.push_str(&replacement);
    out.push_str(&inner[slice_end..]);
    Some(out)
}

pub(super) fn attach_comment_to_paragraph(
    p_xml: &str,
    target_text: Option<&str>,
    cid: u64,
    paragraph_index: usize,
    warnings: &mut Vec<String>,
) -> String {
    let Some((open_tag, ppr, inner)) = split_paragraph_outer(p_xml) else {
        return p_xml.to_string();
    };

    let new_inner = if let Some(needle) = target_text.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Some(wrapped) = find_direct_run_match_and_wrap_comment(&inner, needle, cid) {
            wrapped
        } else {
            warnings.push(format!(
                "段落 {} 中未找到可精确切分的批注目标 \"{}\"，已将批注挂载到整段",
                paragraph_index, needle
            ));
            format!(
                "<w:commentRangeStart w:id=\"{cid}\"/>{inner}<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
            )
        }
    } else {
        format!(
            "<w:commentRangeStart w:id=\"{cid}\"/>{inner}<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:commentReference w:id=\"{cid}\"/></w:r>"
        )
    };

    format!("{open_tag}{ppr}{new_inner}</w:p>")
}

pub(super) fn replace_occurrence_in_text(
    text: &str,
    find: &str,
    replace: &str,
    occurrence: Option<usize>,
    seen_matches: &mut usize,
) -> (String, bool) {
    if find.is_empty() {
        return (text.to_string(), false);
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    let mut changed = false;

    while let Some(rel_idx) = text[cursor..].find(find) {
        let abs_idx = cursor + rel_idx;
        *seen_matches += 1;
        let should_replace = match occurrence {
            None => true,
            Some(target) => *seen_matches == target.max(1),
        };
        out.push_str(&text[cursor..abs_idx]);
        if should_replace {
            out.push_str(replace);
            changed = true;
        } else {
            out.push_str(find);
        }
        cursor = abs_idx + find.len();
    }
    out.push_str(&text[cursor..]);
    (out, changed)
}

#[derive(Clone)]
pub(super) struct PendingComment {
    pub(super) id: u64,
    pub(super) author: String,
    pub(super) date: String,
    pub(super) text: String,
}

fn build_comment_element_xml(c: &PendingComment) -> String {
    let initials: String = c
        .author
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .take(2)
        .collect();
    let mut xml = format!(
        "<w:comment w:id=\"{}\" w:author=\"{}\" w:date=\"{}\" w:initials=\"{}\">",
        c.id,
        escape_xml_attr(&c.author),
        c.date,
        escape_xml_attr(&initials)
    );
    for line in c.text.lines() {
        xml.push_str(&format!(
            "<w:p><w:r>{}</w:r></w:p>",
            format_text_body_runs("w:t", line)
        ));
    }
    if c.text.is_empty() {
        xml.push_str("<w:p><w:r><w:t xml:space=\"preserve\"/></w:r></w:p>");
    }
    xml.push_str("</w:comment>");
    xml
}

pub(super) fn merge_comments_xml(existing: Option<&str>, comments: &[PendingComment]) -> Vec<u8> {
    let mut rendered = String::new();
    for c in comments {
        rendered.push_str(&build_comment_element_xml(c));
    }
    if let Some(raw) = existing {
        if let Some(pos) = raw.rfind("</w:comments>") {
            let mut out = String::with_capacity(raw.len() + rendered.len());
            out.push_str(&raw[..pos]);
            out.push_str(&rendered);
            out.push_str(&raw[pos..]);
            return out.into_bytes();
        }
        if let Some(pos) = raw.rfind("/>") {
            if raw[..pos].contains("<w:comments") {
                let mut out = String::with_capacity(raw.len() + rendered.len() + 16);
                out.push_str(&raw[..pos]);
                out.push('>');
                out.push_str(&rendered);
                out.push_str("</w:comments>");
                return out.into_bytes();
            }
        }
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:comments xmlns:w=\"{W_NS}\">{rendered}</w:comments>"
    )
    .into_bytes()
}

pub(super) fn ensure_comments_rel(rels_xml: &str) -> Vec<u8> {
    if rels_xml.contains(REL_COMMENTS) {
        return rels_xml.as_bytes().to_vec();
    }

    // Find max rIdN
    let mut max_rid: u64 = 0;
    let mut rest = rels_xml;
    while let Some(pos) = rest.find("Id=\"rId") {
        let after = &rest[pos + 7..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<u64>() {
            max_rid = max_rid.max(n);
        }
        rest = after;
    }
    let next_rid = max_rid + 1;
    let rel_tag = format!(
        "<Relationship Id=\"rId{}\" Type=\"{}\" Target=\"comments.xml\"/>",
        next_rid, REL_COMMENTS
    );

    if let Some(pos) = rels_xml.rfind("</Relationships>") {
        let mut out = String::with_capacity(rels_xml.len() + rel_tag.len());
        out.push_str(&rels_xml[..pos]);
        out.push_str(&rel_tag);
        out.push_str(&rels_xml[pos..]);
        return out.into_bytes();
    }
    rels_xml.as_bytes().to_vec()
}

pub(super) fn ensure_comments_content_type(ct_xml: &str) -> Vec<u8> {
    if ct_xml.contains("/word/comments.xml") {
        return ct_xml.as_bytes().to_vec();
    }
    let override_tag =
        format!("<Override PartName=\"/word/comments.xml\" ContentType=\"{CT_COMMENTS}\"/>");
    if let Some(pos) = ct_xml.rfind("</Types>") {
        let mut out = String::with_capacity(ct_xml.len() + override_tag.len());
        out.push_str(&ct_xml[..pos]);
        out.push_str(&override_tag);
        out.push_str(&ct_xml[pos..]);
        return out.into_bytes();
    }
    ct_xml.as_bytes().to_vec()
}

pub(super) fn max_comment_id_in_xml(xml: &str) -> u64 {
    let mut reader = Reader::from_str(xml);
    let mut max_id = 0u64;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == b"comment" {
                    if let Some(v) = attr_val(e, "w:id") {
                        if let Ok(n) = v.parse::<u64>() {
                            max_id = max_id.max(n);
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    max_id
}
