use super::xml_sanitize::parse_field_instruction;
use crate::common::xml::{
    escape_xml_text, extract_first_rpr_and_text, flatten_text_atoms, local_name_bytes,
    local_name_str, XmlRunSeqItem,
};
use crate::models::{
    FixedZoneAltBranch, FixedZoneAltPairingStatus, FixedZoneExistingToken, FixedZoneLockedSpan,
};
use quick_xml::events::Event;
use quick_xml::Reader;

#[derive(Debug, Clone)]
pub(crate) enum ParaSegment {
    LeadingRaw(String),
    EditableSlice {
        char_start: usize,
        char_end: usize,
        items: Vec<XmlRunSeqItem>,
    },
    LockedRaw(String),
    RebindableTitle {
        char_start: usize,
        char_end: usize,
        raw: String,
        run_prefix: String,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct InternalParaRecord {
    pub(crate) part: String,
    pub(crate) zone: String,
    pub(crate) para_index: usize,
    pub(crate) text: String,
    pub(crate) in_table_cell: bool,
    pub(crate) insertable_cell: bool,
    pub(crate) alt_path: Vec<(String, FixedZoneAltBranch, usize)>,
    pub(crate) locked_spans: Vec<FixedZoneLockedSpan>,
    pub(crate) existing_tokens: Vec<FixedZoneExistingToken>,
    pub(crate) segments: Vec<ParaSegment>,
    pub(crate) alt_pairing_status: Option<FixedZoneAltPairingStatus>,
    pub(crate) paired_para_indices: Vec<usize>,
    pub(crate) alt_blocked_reason: Option<String>,
    pub(crate) top_level_item_idx: Option<usize>,
    pub(crate) table_id: Option<String>,
    pub(crate) row_index: Option<usize>,
    pub(crate) col_index: Option<usize>,
    pub(crate) has_nested_tbl: bool,
}

impl InternalParaRecord {
    pub(crate) fn canonical_para_index(&self) -> Option<usize> {
        self.paired_para_indices
            .iter()
            .min()
            .map(|peer| (*peer).min(self.para_index))
    }
}

pub(crate) fn is_ppr_element(raw: &str) -> bool {
    let mut r = Reader::from_str(raw);
    let mut buf = Vec::new();
    while let Ok(ev) = r.read_event_into(&mut buf) {
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                return local_name_bytes(e.name().as_ref()) == b"pPr";
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    false
}

pub(crate) fn root_local_name(raw: &str) -> Option<String> {
    let mut r = Reader::from_str(raw);
    let mut buf = Vec::new();
    while let Ok(ev) = r.read_event_into(&mut buf) {
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                return Some(local_name_str(e.name().as_ref()));
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

pub(crate) fn contains_paragraph_descendant(xml: &str) -> bool {
    let mut r = Reader::from_str(xml);
    let mut buf = Vec::new();
    while let Ok(ev) = r.read_event_into(&mut buf) {
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                if local_name_bytes(e.name().as_ref()) == b"p" {
                    return true;
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    false
}

pub(crate) fn contains_direct_text_or_field(xml: &str) -> bool {
    let mut r = Reader::from_str(xml);
    let mut buf = Vec::new();
    while let Ok(ev) = r.read_event_into(&mut buf) {
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                if matches!(
                    local_name_bytes(e.name().as_ref()),
                    b"t" | b"fldSimple" | b"fldChar"
                ) {
                    return true;
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    false
}

pub(crate) fn split_open_inner_close(raw_el: &str) -> Option<(&str, &str, &str)> {
    let open_end = raw_el.find('>')?;
    if raw_el[..=open_end].ends_with("/>") {
        return None;
    }
    let close_start = raw_el.rfind("</")?;
    if open_end >= close_start {
        return None;
    }
    Some((
        &raw_el[..=open_end],
        &raw_el[open_end + 1..close_start],
        &raw_el[close_start..],
    ))
}

fn format_field_label(instr: &str) -> String {
    match parse_field_instruction(instr) {
        Some((cmd, Some(arg))) => format!("{cmd}: {arg}"),
        Some((cmd, None)) => cmd,
        None => "域".to_string(),
    }
}

fn classify_barrier(raw: &str) -> (&'static str, String, String) {
    let local = root_local_name(raw).unwrap_or_default();
    match local.as_str() {
        "hyperlink" => {
            let (_, txt) = extract_first_rpr_and_text(raw);
            let disp = if txt.is_empty() {
                "[超链接]".to_string()
            } else {
                txt
            };
            ("hyperlink", "超链接".to_string(), disp)
        }
        "sdt" => {
            let (_, txt) = extract_first_rpr_and_text(raw);
            let disp = if txt.is_empty() {
                "[内容控件]".to_string()
            } else {
                txt
            };
            ("sdt", "内容控件".to_string(), disp)
        }
        "r" => {
            if raw.contains("<w:tab") || raw.contains(":tab") {
                ("non_text_barrier", "制表符".to_string(), "\t".to_string())
            } else if raw.contains("<w:br")
                || raw.contains(":br")
                || raw.contains("<w:cr")
                || raw.contains(":cr")
            {
                ("non_text_barrier", "换行符".to_string(), "\n".to_string())
            } else if raw.contains("AlternateContent") {
                (
                    "non_text_barrier",
                    "文本框/图形".to_string(),
                    "[文本框/图形]".to_string(),
                )
            } else if raw.contains("drawing") || raw.contains("pict") {
                ("non_text_barrier", "图形".to_string(), "[图形]".to_string())
            } else if raw.contains("object") {
                (
                    "non_text_barrier",
                    "内嵌对象".to_string(),
                    "[内嵌对象]".to_string(),
                )
            } else {
                (
                    "non_text_barrier",
                    "非文本".to_string(),
                    "[非文本]".to_string(),
                )
            }
        }
        "AlternateContent" => (
            "non_text_barrier",
            "文本框/图形".to_string(),
            "[文本框/图形]".to_string(),
        ),
        "drawing" | "pict" => ("non_text_barrier", "图形".to_string(), "[图形]".to_string()),
        "tab" => ("non_text_barrier", "制表符".to_string(), "\t".to_string()),
        "br" | "cr" => ("non_text_barrier", "换行符".to_string(), "\n".to_string()),
        _ => (
            "non_text_barrier",
            "非文本".to_string(),
            "[非文本]".to_string(),
        ),
    }
}

fn scan_existing_placeholders_in_slice(
    slice_text: &str,
    slice_char_start: usize,
    out: &mut Vec<FixedZoneExistingToken>,
) {
    let mut cursor = 0;
    let mut position = slice_char_start;
    for (span, inner, fullwidth) in super::field_markers::marker_spans(slice_text) {
        if !fullwidth && !inner.is_empty() && inner != "body" {
            let char_start = position + slice_text[cursor..span.start].chars().count();
            let char_end = char_start + slice_text[span.clone()].chars().count();
            position = char_end;
            cursor = span.end;
            out.push(FixedZoneExistingToken {
                char_start,
                char_end,
                raw_token: slice_text[span].to_string(),
                field_key: super::field_markers::placeholder_key(inner),
            });
        }
    }
}

struct FldAccum {
    depth: usize,
    raws: Vec<String>,
    instr: String,
    cached: String,
    seen_sep: bool,
}

impl FldAccum {
    fn new() -> Self {
        Self {
            depth: 0,
            raws: Vec::new(),
            instr: String::new(),
            cached: String::new(),
            seen_sep: false,
        }
    }

    fn consume(&mut self, item: &XmlRunSeqItem) {
        let mut raw_str = String::new();
        match item {
            XmlRunSeqItem::TextAtom {
                raw_if_whole_run: Some(r),
                text: t,
                ..
            } => {
                raw_str.push_str(r);
                if self.depth == 1 && self.seen_sep {
                    self.cached.push_str(t);
                }
            }
            XmlRunSeqItem::TextAtom {
                r_open,
                rpr,
                t_open,
                text: t,
                raw_if_whole_run: None,
            } => {
                raw_str.push_str(r_open);
                if let Some(rp) = rpr {
                    raw_str.push_str(rp);
                }
                raw_str.push_str(t_open);
                raw_str.push_str(&escape_xml_text(t));
                raw_str.push_str("</w:t></w:r>");
                if self.depth == 1 && self.seen_sep {
                    self.cached.push_str(t);
                }
            }
            XmlRunSeqItem::FldBegin { raw, .. } => {
                self.depth += 1;
                raw_str.push_str(raw);
            }
            XmlRunSeqItem::FldSeparate { raw } => {
                if self.depth == 1 {
                    self.seen_sep = true;
                }
                raw_str.push_str(raw);
            }
            XmlRunSeqItem::InstrText { raw, text: it, .. } => {
                if self.depth == 1 && !self.seen_sep {
                    self.instr.push_str(it);
                }
                raw_str.push_str(raw);
            }
            XmlRunSeqItem::FldEnd { raw } => {
                self.depth -= 1;
                raw_str.push_str(raw);
            }
            XmlRunSeqItem::ProofErr(r)
            | XmlRunSeqItem::Marker(r)
            | XmlRunSeqItem::FldSimple { raw: r, .. }
            | XmlRunSeqItem::Barrier(r) => raw_str.push_str(r),
        }
        self.raws.push(raw_str);
    }

    fn finish_span(
        &mut self,
        fallback_disp: &str,
        fallback_label: Option<&str>,
        text: &mut String,
        char_len: &mut usize,
        locked_spans: &mut Vec<FixedZoneLockedSpan>,
        segments: &mut Vec<ParaSegment>,
    ) {
        let disp = if self.cached.is_empty() {
            fallback_disp.to_string()
        } else {
            std::mem::take(&mut self.cached)
        };
        let label = fallback_label
            .map(str::to_string)
            .unwrap_or_else(|| format_field_label(&self.instr));
        let span_start = *char_len;
        text.push_str(&disp);
        *char_len += disp.chars().count();
        locked_spans.push(FixedZoneLockedSpan {
            char_start: span_start,
            char_end: *char_len,
            kind: "complex_field".to_string(),
            label,
            text: disp,
        });
        segments.push(ParaSegment::LockedRaw(self.raws.concat()));
        self.raws.clear();
        self.instr.clear();
        self.cached.clear();
        self.seen_sep = false;
    }
}

pub(crate) fn build_para_record(
    part: &str,
    zone: &str,
    in_table_cell: bool,
    alt_path: &[(String, FixedZoneAltBranch, usize)],
    para_index: usize,
    items: Vec<XmlRunSeqItem>,
) -> InternalParaRecord {
    let mut text = String::new();
    let mut char_len = 0usize;
    let mut locked_spans: Vec<FixedZoneLockedSpan> = Vec::new();
    let mut existing_tokens: Vec<FixedZoneExistingToken> = Vec::new();
    let mut segments: Vec<ParaSegment> = Vec::new();
    let mut cur_slice: Vec<XmlRunSeqItem> = Vec::new();
    let mut cur_slice_start = 0usize;
    let mut seen_non_ppr = false;
    let mut fld = FldAccum::new();

    let flush_slice = |cur: &mut Vec<XmlRunSeqItem>,
                       start: usize,
                       end: usize,
                       segs: &mut Vec<ParaSegment>,
                       tokens: &mut Vec<FixedZoneExistingToken>| {
        if cur.is_empty() {
            return;
        }
        let drained = std::mem::take(cur);
        let (combined, _, _) = flatten_text_atoms(&drained);
        scan_existing_placeholders_in_slice(&combined, start, tokens);
        segs.push(ParaSegment::EditableSlice {
            char_start: start,
            char_end: end,
            items: drained,
        });
    };

    for item in items {
        if fld.depth > 0 {
            fld.consume(&item);
            if fld.depth == 0 {
                fld.finish_span(
                    "[复杂域]",
                    None,
                    &mut text,
                    &mut char_len,
                    &mut locked_spans,
                    &mut segments,
                );
                cur_slice_start = char_len;
            }
            continue;
        }

        match item {
            XmlRunSeqItem::Barrier(ref raw) if !seen_non_ppr && is_ppr_element(raw) => {
                segments.push(ParaSegment::LeadingRaw(raw.clone()));
            }
            XmlRunSeqItem::TextAtom { text: ref t, .. } => {
                seen_non_ppr = true;
                text.push_str(t);
                char_len += t.chars().count();
                cur_slice.push(item);
            }
            XmlRunSeqItem::ProofErr(_) | XmlRunSeqItem::Marker(_) => {
                seen_non_ppr = true;
                cur_slice.push(item);
            }
            XmlRunSeqItem::FldSimple {
                instr,
                cached_text,
                raw,
                ..
            } => {
                seen_non_ppr = true;
                flush_slice(
                    &mut cur_slice,
                    cur_slice_start,
                    char_len,
                    &mut segments,
                    &mut existing_tokens,
                );
                let disp = if cached_text.is_empty() {
                    "[域]".to_string()
                } else {
                    cached_text
                };
                let span_start = char_len;
                text.push_str(&disp);
                char_len += disp.chars().count();
                locked_spans.push(FixedZoneLockedSpan {
                    char_start: span_start,
                    char_end: char_len,
                    kind: "fld_simple".to_string(),
                    label: format_field_label(&instr),
                    text: disp,
                });
                segments.push(ParaSegment::LockedRaw(raw));
                cur_slice_start = char_len;
            }
            XmlRunSeqItem::FldBegin { raw, .. } => {
                seen_non_ppr = true;
                flush_slice(
                    &mut cur_slice,
                    cur_slice_start,
                    char_len,
                    &mut segments,
                    &mut existing_tokens,
                );
                fld.depth = 1;
                fld.raws.push(raw);
            }
            XmlRunSeqItem::FldSeparate { raw }
            | XmlRunSeqItem::FldEnd { raw }
            | XmlRunSeqItem::InstrText { raw, .. } => {
                seen_non_ppr = true;
                flush_slice(
                    &mut cur_slice,
                    cur_slice_start,
                    char_len,
                    &mut segments,
                    &mut existing_tokens,
                );
                let disp = "[域标记]".to_string();
                let span_start = char_len;
                text.push_str(&disp);
                char_len += disp.chars().count();
                locked_spans.push(FixedZoneLockedSpan {
                    char_start: span_start,
                    char_end: char_len,
                    kind: "complex_field".to_string(),
                    label: "跨段复杂域".to_string(),
                    text: disp,
                });
                segments.push(ParaSegment::LockedRaw(raw));
                cur_slice_start = char_len;
            }
            XmlRunSeqItem::Barrier(raw) => {
                seen_non_ppr = true;
                flush_slice(
                    &mut cur_slice,
                    cur_slice_start,
                    char_len,
                    &mut segments,
                    &mut existing_tokens,
                );
                let (kind, label, disp) = classify_barrier(&raw);
                let span_start = char_len;
                text.push_str(&disp);
                char_len += disp.chars().count();
                locked_spans.push(FixedZoneLockedSpan {
                    char_start: span_start,
                    char_end: char_len,
                    kind: kind.to_string(),
                    label,
                    text: disp,
                });
                segments.push(ParaSegment::LockedRaw(raw));
                cur_slice_start = char_len;
            }
        }
    }

    if fld.depth > 0 && !fld.raws.is_empty() {
        fld.finish_span(
            "[跨段域]",
            Some("跨段复杂域"),
            &mut text,
            &mut char_len,
            &mut locked_spans,
            &mut segments,
        );
        cur_slice_start = char_len;
    }

    flush_slice(
        &mut cur_slice,
        cur_slice_start,
        char_len,
        &mut segments,
        &mut existing_tokens,
    );

    InternalParaRecord {
        part: part.to_string(),
        zone: zone.to_string(),
        para_index,
        text,
        in_table_cell,
        insertable_cell: false,
        alt_path: alt_path.to_vec(),
        locked_spans,
        existing_tokens,
        segments,
        alt_pairing_status: None,
        paired_para_indices: Vec::new(),
        alt_blocked_reason: None,
        top_level_item_idx: None,
        table_id: None,
        row_index: None,
        col_index: None,
        has_nested_tbl: false,
    }
}

pub(crate) fn is_meaningful_para(rec: &InternalParaRecord) -> bool {
    // Explicitly replacing the only marker with "" leaves its styled w:t.
    // Keep that paragraph addressable in the projected inventory and peers.
    !rec.text.is_empty()
        || !rec.locked_spans.is_empty()
        || rec.insertable_cell
        || rec.segments.iter().any(|segment| {
            matches!(segment,
                ParaSegment::EditableSlice { items, .. }
                if items.iter().any(|item| matches!(item, XmlRunSeqItem::TextAtom { .. }))
            )
        })
}

pub(crate) fn count_non_overlapping_before(
    haystack: &str,
    needle: &str,
    target_char_start: usize,
) -> usize {
    if needle.is_empty() || target_char_start == 0 {
        return 0;
    }
    let prefix: String = haystack.chars().take(target_char_start).collect();
    let mut count = 0usize;
    let mut cursor = 0usize;
    while let Some(rel) = prefix[cursor..].find(needle) {
        count += 1;
        cursor += rel + needle.len();
    }
    count
}
