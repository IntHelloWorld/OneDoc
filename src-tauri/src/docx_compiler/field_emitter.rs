use super::deliverable_props::is_onedoc_internal_prop;
use super::field_xml::transform_xml_fragment_inner;
use crate::common::crypto::sha256_hex;
use crate::common::xml::{escape_xml_attr, escape_xml_text};
use crate::template_pkg::field_markers::is_valid_ascii_field_key;
use crate::template_pkg::xml_sanitize::parse_field_instruction;
use crate::template_pkg::SanitizedDotxShell;
use std::collections::BTreeMap;

/// Controls how fixed-zone placeholders and fields are emitted in compiled `.docx` deliverables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FieldOutputMode {
    #[default]
    NativeDocProperty,
    StaticPlainText,
}

pub(super) struct TransformedShellXml {
    pub(super) prefix_xml: String,
    pub(super) suffix_xml: String,
    pub(super) headers: BTreeMap<String, String>,
    pub(super) footers: BTreeMap<String, String>,
    pub(super) deliverable_custom_props: BTreeMap<String, String>,
}

pub(super) struct FieldEmitCtx<'a> {
    pub(super) field_values: Option<&'a BTreeMap<String, String>>,
    pub(super) mode: FieldOutputMode,
    pub(super) deliverable_custom_props: BTreeMap<String, String>,
}

enum NativeFieldKind {
    DocProperty {
        prop_name: String,
        value: Option<String>,
    },
    CoreProperty {
        value: Option<String>,
    },
    Other,
}

pub(super) enum SeqItem {
    TextAtom {
        r_open: String,
        rpr: Option<String>,
        t_open: String,
        text: String,
        raw_if_whole_run: Option<String>,
    },
    FldBegin {
        raw: String,
        rpr: Option<String>,
        fld_char_xml: String,
    },
    FldSeparate {
        raw: String,
    },
    FldEnd {
        raw: String,
    },
    InstrText {
        raw: String,
        rpr: Option<String>,
        text: String,
    },
    ProofErr(String),
    Marker(String),
    FldSimple {
        instr: String,
        first_rpr: Option<String>,
        cached_text: String,
        raw: String,
    },
    Barrier(String),
}

fn deterministic_field_key(prefix: &str, raw: &str) -> String {
    let hex = sha256_hex(format!("onedoc:field_key:v1:{raw}").as_bytes());
    format!("{prefix}_{}", &hex[..8])
}

fn resolve_placeholder_value(
    inner: &str,
    values: &BTreeMap<String, String>,
) -> Option<(String, String)> {
    if is_valid_ascii_field_key(inner) {
        values.get(inner).map(|v| (inner.to_string(), v.clone()))
    } else {
        let machine = deterministic_field_key("field", inner);
        values
            .get(&machine)
            .or_else(|| values.get(inner))
            .map(|v| (machine, v.clone()))
    }
}

fn classify_native_field(
    instr: &str,
    values: Option<&BTreeMap<String, String>>,
) -> NativeFieldKind {
    let Some((cmd, arg)) = parse_field_instruction(instr) else {
        return NativeFieldKind::Other;
    };
    if cmd == "DOCPROPERTY" {
        let Some(prop_name) = arg.filter(|p| !is_onedoc_internal_prop(p)) else {
            return NativeFieldKind::Other;
        };
        let value = values.and_then(|map| {
            if is_valid_ascii_field_key(&prop_name) {
                map.get(&prop_name).cloned()
            } else {
                let machine = deterministic_field_key("docprop", &prop_name);
                map.get(&machine).or_else(|| map.get(&prop_name)).cloned()
            }
        });
        return NativeFieldKind::DocProperty { prop_name, value };
    }
    let core_key = match cmd.as_str() {
        "TITLE" => Some("title"),
        "SUBJECT" => Some("subject"),
        "AUTHOR" => Some("author"),
        "KEYWORDS" => Some("keywords"),
        "COMMENTS" => Some("comments"),
        _ => None,
    };
    if let Some(k) = core_key {
        let value = values.and_then(|map| map.get(k).or_else(|| map.get(cmd.as_str())).cloned());
        return NativeFieldKind::CoreProperty { value };
    }
    NativeFieldKind::Other
}

fn format_docproperty_instr(prop_name: &str) -> String {
    if is_valid_ascii_field_key(prop_name) && !prop_name.contains('-') && !prop_name.contains('.') {
        format!(" DOCPROPERTY {prop_name} \\* MERGEFORMAT ")
    } else {
        let esc = prop_name.replace('\\', "\\\\").replace('"', "\\\"");
        format!(" DOCPROPERTY \"{esc}\" \\* MERGEFORMAT ")
    }
}

fn format_t_runs_inner(val: &str) -> String {
    if !val.contains('\n') && !val.contains('\r') {
        return format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_xml_text(val));
    }
    let mut out = String::new();
    for (idx, raw_line) in val.split('\n').enumerate() {
        if idx > 0 {
            out.push_str("<w:br/>");
        }
        out.push_str(&format!(
            "<w:t xml:space=\"preserve\">{}</w:t>",
            escape_xml_text(raw_line.trim_end_matches('\r'))
        ));
    }
    out
}

fn emit_docproperty_complex_runs(
    out: &mut String,
    rpr: Option<&str>,
    instr: &str,
    begin_fld_char: Option<&str>,
    cached_val: &str,
) {
    let rpr_s = rpr.unwrap_or("");
    let begin_fc = begin_fld_char.unwrap_or("<w:fldChar w:fldCharType=\"begin\"/>");
    out.push_str(&format!("<w:r>{rpr_s}{begin_fc}</w:r>"));
    out.push_str(&format!(
        "<w:r>{rpr_s}<w:instrText xml:space=\"preserve\">{}</w:instrText></w:r>",
        escape_xml_text(instr)
    ));
    out.push_str(&format!(
        "<w:r>{rpr_s}<w:fldChar w:fldCharType=\"separate\"/></w:r>"
    ));
    out.push_str(&format!(
        "<w:r>{rpr_s}{}</w:r>",
        format_t_runs_inner(cached_val)
    ));
    out.push_str(&format!(
        "<w:r>{rpr_s}<w:fldChar w:fldCharType=\"end\"/></w:r>"
    ));
}

fn emit_static_run(out: &mut String, rpr: Option<&str>, val: &str) {
    out.push_str(&format!(
        "<w:r>{}{}</w:r>",
        rpr.unwrap_or(""),
        format_t_runs_inner(val)
    ));
}

fn find_ascii_placeholders(text: &str) -> Vec<(usize, usize, String)> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel_open) = text[cursor..].find("{{") {
        let start = cursor + rel_open;
        let inner_start = start + 2;
        let Some(rel_close) = text[inner_start..].find("}}") else {
            break;
        };
        let close_start = inner_start + rel_close;
        let end = close_start + 2;
        let inner = text[inner_start..close_start].trim();
        if !inner.is_empty() && inner != "body" {
            out.push((start, end, inner.to_string()));
        }
        cursor = end;
    }
    out
}

fn emit_raw_seq_item(item: &SeqItem, out: &mut String) {
    match item {
        SeqItem::TextAtom {
            raw_if_whole_run: Some(raw),
            ..
        } => out.push_str(raw),
        SeqItem::TextAtom {
            r_open,
            rpr,
            t_open,
            text,
            raw_if_whole_run: None,
        } => {
            out.push_str(r_open);
            if let Some(rp) = rpr {
                out.push_str(rp);
            }
            out.push_str(t_open);
            out.push_str(&escape_xml_text(text));
            out.push_str("</w:t></w:r>");
        }
        SeqItem::FldBegin { raw, .. }
        | SeqItem::FldSeparate { raw }
        | SeqItem::FldEnd { raw }
        | SeqItem::InstrText { raw, .. }
        | SeqItem::ProofErr(raw)
        | SeqItem::Marker(raw)
        | SeqItem::FldSimple { raw, .. }
        | SeqItem::Barrier(raw) => out.push_str(raw),
    }
}

fn flush_text_slice(items: &[SeqItem], out: &mut String, ctx: &mut FieldEmitCtx<'_>) {
    if items.is_empty() {
        return;
    }
    let Some(values) = ctx.field_values else {
        items.iter().for_each(|it| emit_raw_seq_item(it, out));
        return;
    };

    struct AtomSpan<'a> {
        byte_start: usize,
        byte_end: usize,
        r_open: &'a str,
        rpr: Option<&'a str>,
        t_open: &'a str,
    }
    let mut combined = String::new();
    let mut atoms: Vec<AtomSpan<'_>> = Vec::new();
    let mut item_byte_pos: Vec<usize> = Vec::with_capacity(items.len());
    for item in items {
        item_byte_pos.push(combined.len());
        if let SeqItem::TextAtom {
            r_open,
            rpr,
            t_open,
            text,
            ..
        } = item
        {
            let start = combined.len();
            combined.push_str(text);
            atoms.push(AtomSpan {
                byte_start: start,
                byte_end: combined.len(),
                r_open,
                rpr: rpr.as_deref(),
                t_open,
            });
        }
    }

    let mapped_hits: Vec<(usize, usize, String, String)> = find_ascii_placeholders(&combined)
        .into_iter()
        .filter_map(|(s, e, inner)| {
            resolve_placeholder_value(&inner, values).map(|(p, v)| (s, e, p, v))
        })
        .collect();
    if mapped_hits.is_empty() {
        items.iter().for_each(|it| emit_raw_seq_item(it, out));
        return;
    }

    let emit_unmatched_segment = |seg_start: usize, seg_end: usize, out: &mut String| {
        if seg_start >= seg_end {
            return;
        }
        for atom in &atoms {
            let (ov_s, ov_e) = (seg_start.max(atom.byte_start), seg_end.min(atom.byte_end));
            if ov_s < ov_e {
                out.push_str(atom.r_open);
                if let Some(rp) = atom.rpr {
                    out.push_str(rp);
                }
                let t_open_pres = if atom.t_open.contains("xml:space") {
                    atom.t_open
                } else {
                    "<w:t xml:space=\"preserve\">"
                };
                out.push_str(t_open_pres);
                out.push_str(&escape_xml_text(&combined[ov_s..ov_e]));
                out.push_str("</w:t></w:r>");
            }
        }
    };

    let mut emitted_non_text = vec![false; items.len()];
    let mut flush_non_text_up_to =
        |pos: usize, drop_proof_after: Option<usize>, out: &mut String| {
            for (idx, item) in items.iter().enumerate() {
                if emitted_non_text[idx] || item_byte_pos[idx] > pos {
                    continue;
                }
                match item {
                    SeqItem::Marker(raw) => {
                        out.push_str(raw);
                        emitted_non_text[idx] = true;
                    }
                    SeqItem::ProofErr(raw) => {
                        let drop = drop_proof_after
                            .is_some_and(|s| item_byte_pos[idx] > s && item_byte_pos[idx] < pos);
                        if !drop {
                            out.push_str(raw);
                        }
                        emitted_non_text[idx] = true;
                    }
                    _ => {}
                }
            }
        };

    let mut cursor = 0usize;
    for (m_start, m_end, prop_name, val) in mapped_hits {
        flush_non_text_up_to(m_start, None, out);
        if m_start > cursor {
            emit_unmatched_segment(cursor, m_start, out);
        }
        let first_rpr = atoms
            .iter()
            .find(|a| a.byte_end > m_start && a.byte_start < m_end)
            .or_else(|| atoms.iter().find(|a| a.byte_start == m_start))
            .and_then(|a| a.rpr);
        match ctx.mode {
            FieldOutputMode::NativeDocProperty => {
                let instr = format_docproperty_instr(&prop_name);
                emit_docproperty_complex_runs(out, first_rpr, &instr, None, &val);
                ctx.deliverable_custom_props.insert(prop_name, val);
            }
            FieldOutputMode::StaticPlainText => emit_static_run(out, first_rpr, &val),
        }
        flush_non_text_up_to(m_end, Some(m_start), out);
        cursor = m_end;
    }
    if cursor < combined.len() {
        emit_unmatched_segment(cursor, combined.len(), out);
    }
    flush_non_text_up_to(combined.len(), None, out);
}

pub(super) fn process_seq_items(items: Vec<SeqItem>, ctx: &mut FieldEmitCtx<'_>) -> String {
    let mut out = String::new();
    let mut text_buf: Vec<SeqItem> = Vec::new();
    let flush_buf = |buf: &mut Vec<SeqItem>, out: &mut String, ctx: &mut FieldEmitCtx<'_>| {
        if !buf.is_empty() {
            let drained = std::mem::take(buf);
            flush_text_slice(&drained, out, ctx);
        }
    };

    let mut iter = items.into_iter();
    while let Some(item) = iter.next() {
        match item {
            SeqItem::TextAtom { .. } | SeqItem::ProofErr(_) | SeqItem::Marker(_) => {
                text_buf.push(item)
            }
            SeqItem::FldSimple {
                instr,
                first_rpr,
                cached_text,
                raw,
            } => {
                flush_buf(&mut text_buf, &mut out, ctx);
                match classify_native_field(&instr, ctx.field_values) {
                    NativeFieldKind::DocProperty { prop_name, value } => match ctx.mode {
                        FieldOutputMode::NativeDocProperty => {
                            if let Some(val) = value {
                                ctx.deliverable_custom_props.insert(prop_name, val.clone());
                                out.push_str(&format!(
                                    "<w:fldSimple w:instr=\"{}\">",
                                    escape_xml_attr(&instr)
                                ));
                                emit_static_run(&mut out, first_rpr.as_deref(), &val);
                                out.push_str("</w:fldSimple>");
                            } else {
                                out.push_str(&raw);
                            }
                        }
                        FieldOutputMode::StaticPlainText => {
                            emit_static_run(
                                &mut out,
                                first_rpr.as_deref(),
                                &value.unwrap_or(cached_text),
                            );
                        }
                    },
                    NativeFieldKind::CoreProperty { value: Some(val) } => match ctx.mode {
                        FieldOutputMode::NativeDocProperty => {
                            out.push_str(&format!(
                                "<w:fldSimple w:instr=\"{}\">",
                                escape_xml_attr(&instr)
                            ));
                            emit_static_run(&mut out, first_rpr.as_deref(), &val);
                            out.push_str("</w:fldSimple>");
                        }
                        FieldOutputMode::StaticPlainText => {
                            emit_static_run(&mut out, first_rpr.as_deref(), &val)
                        }
                    },
                    _ => out.push_str(&raw),
                }
            }
            SeqItem::FldBegin {
                raw: begin_raw,
                rpr: begin_rpr,
                fld_char_xml,
            } => {
                flush_buf(&mut text_buf, &mut out, ctx);
                let mut frame_items = vec![SeqItem::FldBegin {
                    raw: begin_raw,
                    rpr: begin_rpr.clone(),
                    fld_char_xml: fld_char_xml.clone(),
                }];
                let (mut depth, mut seen_sep, mut has_nested) = (1usize, false, false);
                let (mut instr, mut instr_rpr, mut cached_rpr, mut cached_text) =
                    (String::new(), None, None, String::new());
                for next_it in iter.by_ref() {
                    match &next_it {
                        SeqItem::FldBegin { .. } => {
                            depth += 1;
                            has_nested = true;
                        }
                        SeqItem::FldSeparate { .. } if depth == 1 => seen_sep = true,
                        SeqItem::InstrText { text, rpr, .. } if depth == 1 && !seen_sep => {
                            instr.push_str(text);
                            if instr_rpr.is_none() {
                                instr_rpr = rpr.clone();
                            }
                        }
                        SeqItem::TextAtom { text, rpr, .. } if depth == 1 && seen_sep => {
                            cached_text.push_str(text);
                            if cached_rpr.is_none() {
                                cached_rpr = rpr.clone();
                            }
                        }
                        SeqItem::FldEnd { .. } => {
                            depth -= 1;
                            frame_items.push(next_it);
                            if depth == 0 {
                                break;
                            }
                            continue;
                        }
                        _ => {}
                    }
                    frame_items.push(next_it);
                }
                if depth != 0 || has_nested {
                    frame_items
                        .iter()
                        .for_each(|it| emit_raw_seq_item(it, &mut out));
                    continue;
                }
                let eff_rpr = cached_rpr.or(instr_rpr).or(begin_rpr);
                match classify_native_field(&instr, ctx.field_values) {
                    NativeFieldKind::DocProperty { prop_name, value } => match ctx.mode {
                        FieldOutputMode::NativeDocProperty => {
                            if let Some(val) = value {
                                ctx.deliverable_custom_props.insert(prop_name, val.clone());
                                emit_docproperty_complex_runs(
                                    &mut out,
                                    eff_rpr.as_deref(),
                                    &instr,
                                    Some(&fld_char_xml),
                                    &val,
                                );
                            } else {
                                frame_items
                                    .iter()
                                    .for_each(|it| emit_raw_seq_item(it, &mut out));
                            }
                        }
                        FieldOutputMode::StaticPlainText => {
                            emit_static_run(
                                &mut out,
                                eff_rpr.as_deref(),
                                &value.unwrap_or(cached_text),
                            );
                        }
                    },
                    NativeFieldKind::CoreProperty { value: Some(val) } => match ctx.mode {
                        FieldOutputMode::NativeDocProperty => {
                            emit_docproperty_complex_runs(
                                &mut out,
                                eff_rpr.as_deref(),
                                &instr,
                                Some(&fld_char_xml),
                                &val,
                            );
                        }
                        FieldOutputMode::StaticPlainText => {
                            emit_static_run(&mut out, eff_rpr.as_deref(), &val)
                        }
                    },
                    _ => frame_items
                        .iter()
                        .for_each(|it| emit_raw_seq_item(it, &mut out)),
                }
            }
            other => {
                flush_buf(&mut text_buf, &mut out, ctx);
                emit_raw_seq_item(&other, &mut out);
            }
        }
    }
    flush_buf(&mut text_buf, &mut out, ctx);
    out
}

pub(super) fn apply_fixed_zone_fields(
    shell: &SanitizedDotxShell,
    field_values: Option<&BTreeMap<String, String>>,
    mode: FieldOutputMode,
) -> Result<TransformedShellXml, String> {
    if field_values.is_none() && mode == FieldOutputMode::NativeDocProperty {
        return Ok(TransformedShellXml {
            prefix_xml: shell.prefix_xml.clone(),
            suffix_xml: shell.suffix_xml.clone(),
            headers: shell.headers.clone(),
            footers: shell.footers.clone(),
            deliverable_custom_props: BTreeMap::new(),
        });
    }
    let mut ctx = FieldEmitCtx {
        field_values,
        mode,
        deliverable_custom_props: BTreeMap::new(),
    };
    let prefix_xml = transform_xml_fragment_inner(&shell.prefix_xml, &mut ctx)?;
    let suffix_xml = transform_xml_fragment_inner(&shell.suffix_xml, &mut ctx)?;
    let mut headers = BTreeMap::new();
    for (k, v) in &shell.headers {
        headers.insert(k.clone(), transform_xml_fragment_inner(v, &mut ctx)?);
    }
    let mut footers = BTreeMap::new();
    for (k, v) in &shell.footers {
        footers.insert(k.clone(), transform_xml_fragment_inner(v, &mut ctx)?);
    }
    Ok(TransformedShellXml {
        prefix_xml,
        suffix_xml,
        headers,
        footers,
        deliverable_custom_props: ctx.deliverable_custom_props,
    })
}
