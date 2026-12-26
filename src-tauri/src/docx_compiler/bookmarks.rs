use super::body_emitter::{BlockEmissionSpan, EmissionLedger};
use crate::common::crypto::sha256_bytes;
use crate::common::xml::{attr_val, escape_xml_attr, local_name_bytes};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

pub use super::bookmarks_package::{inject_external_docx_paragraph_bookmarks, strip_od_bookmarks};

pub const TABLE_ANCHOR_ROW_STRIDE: usize = 10;
const BASE32_LOWER: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";

/// Controls whether compiled `.docx` packages inject zero-width block anchor bookmarks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BookmarkInjectionMode {
    #[default]
    Disabled,
    Preview,
}

fn encode_base32_15bytes(bytes: &[u8; 15]) -> String {
    let mut out = String::with_capacity(24);
    for chunk in bytes.chunks_exact(5) {
        let (b0, b1, b2, b3, b4) = (chunk[0], chunk[1], chunk[2], chunk[3], chunk[4]);
        out.push(BASE32_LOWER[(b0 >> 3) as usize] as char);
        out.push(BASE32_LOWER[(((b0 & 0x07) << 2) | (b1 >> 6)) as usize] as char);
        out.push(BASE32_LOWER[((b1 >> 1) & 0x1f) as usize] as char);
        out.push(BASE32_LOWER[(((b1 & 0x01) << 4) | (b2 >> 4)) as usize] as char);
        out.push(BASE32_LOWER[(((b2 & 0x0f) << 1) | (b3 >> 7)) as usize] as char);
        out.push(BASE32_LOWER[((b3 >> 2) & 0x1f) as usize] as char);
        out.push(BASE32_LOWER[(((b3 & 0x03) << 3) | (b4 >> 5)) as usize] as char);
        out.push(BASE32_LOWER[(b4 & 0x1f) as usize] as char);
    }
    out
}

/// Computes the deterministic 26-char OneDoc block bookmark name (`"od" + base32_24`).
pub fn block_bookmark_name(block_id: &str) -> String {
    let digest = sha256_bytes(block_id.as_bytes());
    let first15: [u8; 15] = digest[..15].try_into().expect("15 bytes");
    format!("od{}", encode_base32_15bytes(&first15))
}

/// Permanent destinations are distinct from removable preview anchors.
/// Unlike the paragraph position and display label, the instance ID survives reflow.
pub(super) fn toc_bookmark_name(block_id: &str) -> String {
    format!("odtoc1{}", &block_bookmark_name(block_id)[2..])
}

/// Computes the deterministic table stride bookmark name (`"od" + base32_24 + "r" + row_idx`).
pub fn table_row_bookmark_name(block_id: &str, row_idx: usize) -> String {
    format!("{}r{row_idx}", block_bookmark_name(block_id))
}

/// Returns `true` strictly for OneDoc block/table-stride bookmarks (`^od[a-z2-7]{24}(?:r[0-9]+)?$`).
/// Never matches `_Toc*`, `_Ref*`, `_GoBack`, user bookmarks, or external `odp<n>` anchors.
pub fn is_onedoc_block_bookmark_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() < 26 || &bytes[..2] != b"od" {
        return false;
    }
    if !bytes[2..26]
        .iter()
        .all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7'))
    {
        return false;
    }
    if bytes.len() == 26 {
        return true;
    }
    bytes[26] == b'r' && bytes.len() > 27 && bytes[27..].iter().all(|b| b.is_ascii_digit())
}

#[derive(Debug, Clone)]
pub(super) struct ByteEdit {
    pub(super) pos: usize,
    pub(super) delete_len: usize,
    pub(super) insert: String,
}

#[derive(Debug, Default)]
struct TableSpanTarget {
    row0_names: Vec<String>,
    stride_block_ids: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct OdBodyInjectionPlan {
    para_names: HashMap<usize, Vec<String>>,
    table_targets: HashMap<usize, TableSpanTarget>,
}

fn find_next_non_section_anchor(spans: &[BlockEmissionSpan], from_idx: usize) -> Option<usize> {
    ((from_idx + 1)..spans.len())
        .find(|&idx| spans[idx].kind != "section_break" && spans[idx].anchor_elem.is_some())
}

fn attach_primary_to_plan(
    plan: &mut OdBodyInjectionPlan,
    spans: &[BlockEmissionSpan],
    editable: &std::ops::Range<usize>,
    target_span_idx: usize,
    bm_name: String,
) {
    let span = &spans[target_span_idx];
    if span.kind == "table" {
        if !span.elem_range.is_empty()
            && span.elem_range.start >= editable.start
            && span.elem_range.end <= editable.end
        {
            for elem_idx in span.elem_range.clone() {
                plan.table_targets
                    .entry(elem_idx)
                    .or_default()
                    .row0_names
                    .push(bm_name.clone());
            }
        }
    } else if let Some(anchor) = span.anchor_elem {
        if editable.contains(&anchor) {
            plan.para_names.entry(anchor).or_default().push(bm_name);
        }
    }
}

fn build_od_injection_plan(ledger: &EmissionLedger) -> OdBodyInjectionPlan {
    let mut plan = OdBodyInjectionPlan::default();
    let editable = &ledger.zones.editable_range;

    for (idx, span) in ledger.spans.iter().enumerate() {
        let primary_name = block_bookmark_name(&span.block_id);
        if span.kind == "section_break" {
            if let Some(next_idx) = find_next_non_section_anchor(&ledger.spans, idx) {
                attach_primary_to_plan(&mut plan, &ledger.spans, editable, next_idx, primary_name);
            } else if let Some(own_anchor) = span.anchor_elem {
                if editable.contains(&own_anchor) {
                    plan.para_names
                        .entry(own_anchor)
                        .or_default()
                        .push(primary_name);
                }
            }
        } else if span.kind == "table" {
            if !span.elem_range.is_empty()
                && span.elem_range.start >= editable.start
                && span.elem_range.end <= editable.end
            {
                for elem_idx in span.elem_range.clone() {
                    let entry = plan.table_targets.entry(elem_idx).or_default();
                    entry.row0_names.push(primary_name.clone());
                    entry.stride_block_ids.push(span.block_id.clone());
                }
            }
        } else if let Some(anchor) = span.anchor_elem {
            if editable.contains(&anchor) {
                plan.para_names
                    .entry(anchor)
                    .or_default()
                    .push(primary_name);
            }
        }
    }

    for target in plan.table_targets.values_mut() {
        let mut seen = HashSet::new();
        target.row0_names.retain(|n| seen.insert(n.clone()));
        let mut seen_ids = HashSet::new();
        target
            .stride_block_ids
            .retain(|id| seen_ids.insert(id.clone()));
    }
    plan
}

fn qname_prefix(raw_name: &[u8]) -> String {
    match raw_name.iter().rposition(|&b| b == b':') {
        Some(pos) => format!("{}:", String::from_utf8_lossy(&raw_name[..pos])),
        None => String::new(),
    }
}

fn build_bookmark_pair_xml(prefix: &str, names: &[String], next_id: &mut u64) -> String {
    let mut out = String::new();
    for name in names {
        let id = *next_id;
        *next_id = next_id.saturating_add(1);
        let esc = escape_xml_attr(name);
        out.push_str(&format!(
            "<{prefix}bookmarkStart {prefix}id=\"{id}\" {prefix}name=\"{esc}\"/><{prefix}bookmarkEnd {prefix}id=\"{id}\"/>"
        ));
    }
    out
}

fn update_fld_char_depth(e: &BytesStart<'_>, field_depth: &mut usize) {
    if local_name_bytes(e.name().as_ref()) != b"fldChar" {
        return;
    }
    if let Some(kind) = attr_val(e, "w:fldCharType") {
        match kind.trim() {
            "begin" => *field_depth = field_depth.saturating_add(1),
            "end" => *field_depth = field_depth.saturating_sub(1),
            _ => {}
        }
    }
}

struct ActiveParaCapture {
    depth: usize,
    open_end: usize,
    field_depth_at_open: usize,
    prefix: String,
    names: Vec<String>,
    in_ppr: bool,
    decided: bool,
}

impl ActiveParaCapture {
    fn start(
        open_end: usize,
        field_depth_at_open: usize,
        raw_p_name: &[u8],
        names: Vec<String>,
    ) -> Self {
        Self {
            depth: 1,
            open_end,
            field_depth_at_open,
            prefix: qname_prefix(raw_p_name),
            names,
            in_ppr: false,
            decided: false,
        }
    }
}

struct TableWalkState {
    tbl_depth: usize,
    tr_depth: usize,
    tc_depth: usize,
    txbx_depth: usize,
    next_tr_idx: usize,
    cur_tr_idx: usize,
    next_tc_idx: usize,
    cur_tc_idx: usize,
    p_captured_in_tc: bool,
}

impl TableWalkState {
    fn new() -> Self {
        Self {
            tbl_depth: 1,
            tr_depth: 0,
            tc_depth: 0,
            txbx_depth: 0,
            next_tr_idx: 0,
            cur_tr_idx: 0,
            next_tc_idx: 0,
            cur_tc_idx: 0,
            p_captured_in_tc: false,
        }
    }
}

fn emit_para_open(para: &mut ActiveParaCapture, next_id: &mut u64, edits: &mut Vec<ByteEdit>) {
    let pos = para.open_end;
    let ok = para.field_depth_at_open == 0;
    emit_para_at(para, pos, ok, next_id, edits);
}

fn emit_para_at(
    para: &mut ActiveParaCapture,
    pos: usize,
    field_ok: bool,
    next_id: &mut u64,
    edits: &mut Vec<ByteEdit>,
) {
    if !para.decided {
        if field_ok {
            let insert = build_bookmark_pair_xml(&para.prefix, &para.names, next_id);
            edits.push(ByteEdit {
                pos,
                delete_len: 0,
                insert,
            });
        }
        para.decided = true;
    }
}

fn emit_empty_para_expansion(
    raw_name: &[u8],
    tag_bytes: &[u8],
    pos_after: usize,
    names: &[String],
    next_id: &mut u64,
    edits: &mut Vec<ByteEdit>,
) {
    if names.is_empty() || !tag_bytes.ends_with(b"/>") {
        return;
    }
    let prefix = qname_prefix(raw_name);
    let tag_qname = String::from_utf8_lossy(raw_name);
    let bm = build_bookmark_pair_xml(&prefix, names, next_id);
    edits.push(ByteEdit {
        pos: pos_after - 2,
        delete_len: 2,
        insert: format!(">{bm}</{tag_qname}>"),
    });
}

pub(super) fn apply_byte_edits(src: &[u8], mut edits: Vec<ByteEdit>) -> Result<Vec<u8>, String> {
    if edits.is_empty() {
        return Ok(src.to_vec());
    }
    edits.sort_by_key(|e| e.pos);
    let extra: usize = edits.iter().map(|e| e.insert.len()).sum();
    let mut out = Vec::with_capacity(src.len() + extra);
    let mut cursor = 0usize;
    for edit in edits {
        if edit.pos < cursor || edit.pos + edit.delete_len > src.len() {
            return Err("XML 书签字节编辑区间越界或重叠".to_string());
        }
        out.extend_from_slice(&src[cursor..edit.pos]);
        out.extend_from_slice(edit.insert.as_bytes());
        cursor = edit.pos + edit.delete_len;
    }
    out.extend_from_slice(&src[cursor..]);
    Ok(out)
}

#[derive(Clone, Copy)]
pub(super) enum ScanTargetMode<'a> {
    OdLedger(&'a OdBodyInjectionPlan, usize, usize),
    ExternalParagraphs(&'a HashSet<String>),
}

fn tbl_row_names(
    mode: ScanTargetMode<'_>,
    tr_idx: usize,
    body_idx: usize,
    ext_idx: Option<usize>,
) -> Vec<String> {
    match mode {
        ScanTargetMode::OdLedger(plan, _, _) => {
            let Some(t) = plan.table_targets.get(&body_idx) else {
                return Vec::new();
            };
            if tr_idx == 0 {
                t.row0_names.clone()
            } else if tr_idx.is_multiple_of(TABLE_ANCHOR_ROW_STRIDE) {
                t.stride_block_ids
                    .iter()
                    .map(|id| table_row_bookmark_name(id, tr_idx))
                    .collect()
            } else {
                Vec::new()
            }
        }
        ScanTargetMode::ExternalParagraphs(existing) => {
            if tr_idx != 0 {
                return Vec::new();
            }
            let Some(idx) = ext_idx else {
                return Vec::new();
            };
            let cand = format!("odp{idx}");
            if existing.contains(&cand) {
                Vec::new()
            } else {
                vec![cand]
            }
        }
    }
}

pub(super) fn collect_bookmark_edits(
    doc_xml: &[u8],
    mode: ScanTargetMode<'_>,
    start_bookmark_id: u64,
) -> Result<Vec<ByteEdit>, String> {
    let mut reader = Reader::from_reader(doc_xml);
    let mut buf = Vec::new();
    let mut edits: Vec<ByteEdit> = Vec::new();
    let mut next_id = start_bookmark_id.max(1);

    let mut depth = 0usize;
    let mut body_depth: Option<usize> = None;
    let mut body_child_idx = 0usize;
    let mut top_level_p_tbl_idx = 0usize;
    let mut field_depth = 0usize;

    let mut active_para: Option<ActiveParaCapture> = None;
    let mut active_table: Option<TableWalkState> = None;
    let mut cur_table_idx: Option<usize> = None;
    let mut cur_ext_table_idx: Option<usize> = None;
    let mut completed_od_tables: HashSet<usize> = HashSet::new();

    loop {
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("解析 word/document.xml 失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let raw_name = e.name();
                let local = local_name_bytes(raw_name.as_ref());
                if body_depth.is_some() {
                    update_fld_char_depth(e, &mut field_depth);
                }

                if body_depth.is_none() && depth == 1 && local == b"body" {
                    body_depth = Some(depth + 1);
                } else if body_depth == Some(depth) {
                    match mode {
                        ScanTargetMode::OdLedger(plan, start, end) => {
                            if (start..end).contains(&body_child_idx) {
                                if local == b"p" {
                                    if let Some(names) = plan.para_names.get(&body_child_idx) {
                                        if !names.is_empty() {
                                            active_para = Some(ActiveParaCapture::start(
                                                pos_after,
                                                field_depth,
                                                raw_name.as_ref(),
                                                names.clone(),
                                            ));
                                        }
                                    }
                                } else if local == b"tbl"
                                    && plan.table_targets.contains_key(&body_child_idx)
                                    && completed_od_tables.insert(body_child_idx)
                                {
                                    active_table = Some(TableWalkState::new());
                                    cur_table_idx = Some(body_child_idx);
                                }
                            }
                        }
                        ScanTargetMode::ExternalParagraphs(existing) => {
                            if local == b"p" {
                                let idx = top_level_p_tbl_idx;
                                top_level_p_tbl_idx += 1;
                                let cand = format!("odp{idx}");
                                if !existing.contains(&cand) {
                                    active_para = Some(ActiveParaCapture::start(
                                        pos_after,
                                        field_depth,
                                        raw_name.as_ref(),
                                        vec![cand],
                                    ));
                                }
                            } else if local == b"tbl" {
                                let idx = top_level_p_tbl_idx;
                                top_level_p_tbl_idx += 1;
                                active_table = Some(TableWalkState::new());
                                cur_ext_table_idx = Some(idx);
                            }
                        }
                    }
                } else if let Some(ref mut para) = active_para {
                    para.depth += 1;
                    if !para.decided {
                        if para.depth == 2 && !para.in_ppr && local == b"pPr" {
                            para.in_ppr = true;
                        } else if !para.in_ppr {
                            emit_para_open(para, &mut next_id, &mut edits);
                        }
                    }
                } else if let Some(ref mut tbl) = active_table {
                    if local == b"tbl" {
                        tbl.tbl_depth += 1;
                    } else if local == b"txbxContent" {
                        tbl.txbx_depth += 1;
                    } else if tbl.tbl_depth == 1 && tbl.txbx_depth == 0 {
                        if local == b"tr" && tbl.tr_depth == 0 {
                            tbl.cur_tr_idx = tbl.next_tr_idx;
                            tbl.next_tr_idx += 1;
                            tbl.tr_depth = 1;
                            tbl.next_tc_idx = 0;
                            tbl.cur_tc_idx = 0;
                            tbl.tc_depth = 0;
                        } else if tbl.tr_depth > 0 && local == b"tr" {
                            tbl.tr_depth += 1;
                        } else if tbl.tr_depth == 1 && local == b"tc" && tbl.tc_depth == 0 {
                            tbl.cur_tc_idx = tbl.next_tc_idx;
                            tbl.next_tc_idx += 1;
                            tbl.tc_depth = 1;
                            tbl.p_captured_in_tc = false;
                        } else if tbl.tc_depth > 0 && local == b"tc" {
                            tbl.tc_depth += 1;
                        } else if tbl.tr_depth == 1
                            && tbl.tc_depth == 1
                            && tbl.cur_tc_idx == 0
                            && !tbl.p_captured_in_tc
                            && local == b"p"
                        {
                            tbl.p_captured_in_tc = true;
                            let names = tbl_row_names(
                                mode,
                                tbl.cur_tr_idx,
                                cur_table_idx.unwrap_or(0),
                                cur_ext_table_idx,
                            );
                            if !names.is_empty() {
                                active_para = Some(ActiveParaCapture::start(
                                    pos_after,
                                    field_depth,
                                    raw_name.as_ref(),
                                    names,
                                ));
                            }
                        }
                    }
                }
                depth += 1;
            }
            Event::Empty(ref e) => {
                let raw_name = e.name();
                let local = local_name_bytes(raw_name.as_ref());
                if body_depth.is_some() {
                    update_fld_char_depth(e, &mut field_depth);
                }

                if body_depth == Some(depth) {
                    let mut cand_names: Vec<String> = Vec::new();
                    match mode {
                        ScanTargetMode::OdLedger(plan, start, end) => {
                            if (start..end).contains(&body_child_idx) && local == b"p" {
                                if let Some(names) = plan.para_names.get(&body_child_idx) {
                                    cand_names = names.clone();
                                }
                            }
                        }
                        ScanTargetMode::ExternalParagraphs(existing) => {
                            if local == b"p" {
                                let idx = top_level_p_tbl_idx;
                                top_level_p_tbl_idx += 1;
                                let cand = format!("odp{idx}");
                                if !existing.contains(&cand) {
                                    cand_names.push(cand);
                                }
                            } else if local == b"tbl" {
                                top_level_p_tbl_idx += 1;
                            }
                        }
                    }
                    if field_depth == 0 {
                        emit_empty_para_expansion(
                            raw_name.as_ref(),
                            &doc_xml[pos_before..pos_after],
                            pos_after,
                            &cand_names,
                            &mut next_id,
                            &mut edits,
                        );
                    }
                    body_child_idx += 1;
                } else if let Some(ref mut para) = active_para {
                    if !para.decided {
                        if para.depth == 1 && !para.in_ppr && local == b"pPr" {
                            emit_para_at(
                                para,
                                pos_after,
                                field_depth == 0,
                                &mut next_id,
                                &mut edits,
                            );
                        } else if !para.in_ppr {
                            emit_para_open(para, &mut next_id, &mut edits);
                        }
                    }
                } else if let Some(ref mut tbl) = active_table {
                    if tbl.tbl_depth == 1 && tbl.txbx_depth == 0 {
                        if local == b"tr" && tbl.tr_depth == 0 {
                            tbl.next_tr_idx += 1;
                        } else if tbl.tr_depth == 1 && local == b"tc" && tbl.tc_depth == 0 {
                            tbl.next_tc_idx += 1;
                        } else if tbl.tr_depth == 1
                            && tbl.tc_depth == 1
                            && tbl.cur_tc_idx == 0
                            && !tbl.p_captured_in_tc
                            && local == b"p"
                        {
                            tbl.p_captured_in_tc = true;
                            let names = tbl_row_names(
                                mode,
                                tbl.cur_tr_idx,
                                cur_table_idx.unwrap_or(0),
                                cur_ext_table_idx,
                            );
                            if field_depth == 0 {
                                emit_empty_para_expansion(
                                    raw_name.as_ref(),
                                    &doc_xml[pos_before..pos_after],
                                    pos_after,
                                    &names,
                                    &mut next_id,
                                    &mut edits,
                                );
                            }
                        }
                    }
                }
            }
            Event::End(ref e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());

                if body_depth == Some(depth + 1) {
                    body_depth = None;
                    active_para = None;
                    active_table = None;
                } else if body_depth == Some(depth) {
                    if let Some(mut para) = active_para.take() {
                        emit_para_open(&mut para, &mut next_id, &mut edits);
                    }
                    active_table = None;
                    cur_table_idx = None;
                    cur_ext_table_idx = None;
                    body_child_idx += 1;
                } else {
                    if let Some(mut para) = active_para.take() {
                        para.depth = para.depth.saturating_sub(1);
                        if para.depth == 0 {
                            emit_para_open(&mut para, &mut next_id, &mut edits);
                        } else {
                            if para.in_ppr && para.depth == 1 && local == b"pPr" {
                                emit_para_at(
                                    &mut para,
                                    pos_after,
                                    field_depth == 0,
                                    &mut next_id,
                                    &mut edits,
                                );
                                para.in_ppr = false;
                            }
                            active_para = Some(para);
                        }
                    }
                    if let Some(ref mut tbl) = active_table {
                        if local == b"tbl" {
                            tbl.tbl_depth = tbl.tbl_depth.saturating_sub(1);
                        } else if local == b"txbxContent" {
                            tbl.txbx_depth = tbl.txbx_depth.saturating_sub(1);
                        } else if tbl.tbl_depth == 1 && tbl.txbx_depth == 0 {
                            if local == b"tc" {
                                tbl.tc_depth = tbl.tc_depth.saturating_sub(1);
                            } else if local == b"tr" {
                                tbl.tr_depth = tbl.tr_depth.saturating_sub(1);
                            }
                        }
                    }
                }
            }
            Event::Text(ref t) => {
                if let Some(ref mut para) = active_para {
                    if !para.decided && !para.in_ppr && !t.iter().all(|b| b.is_ascii_whitespace()) {
                        emit_para_open(para, &mut next_id, &mut edits);
                    }
                }
            }
            _ => {}
        }
        buf.clear();
    }
    if next_id > i32::MAX as u64 + 1 {
        return Err("书签编号已用尽".into());
    }
    Ok(edits)
}

/// Permanent TOC destinations are explicitly planned headings. Only temporary
/// section probes may also target the first cell of a top-level table.
pub(super) fn inject_toc_targets(
    doc_xml: &[u8],
    targets: &std::collections::BTreeMap<usize, String>,
    origins: &std::collections::BTreeMap<usize, String>,
    next_id: u64,
) -> Result<(Vec<u8>, u64), String> {
    let mut plan = OdBodyInjectionPlan::default();
    for (&index, name) in targets {
        plan.para_names.entry(index).or_default().push(name.clone());
    }
    let mut probes = OdBodyInjectionPlan::default();
    for (&index, name) in origins {
        probes
            .para_names
            .entry(index)
            .or_default()
            .push(name.clone());
        probes
            .table_targets
            .entry(index)
            .or_default()
            .row0_names
            .push(name.clone());
    }
    let count = targets.len() + origins.len();
    let next = next_id
        .checked_add(count as u64)
        .filter(|&id| id < i32::MAX as u64)
        .ok_or("目录书签编号已用尽")?;
    let mut edits = collect_bookmark_edits(
        doc_xml,
        ScanTargetMode::OdLedger(&plan, 0, usize::MAX),
        next_id,
    )?;
    // Keep physical page probes at the paragraph start even when the
    // associated heading begins after an inline page break.
    for edit in &mut edits {
        if edit.delete_len == 0 {
            edit.pos += super::toc_origin::leading_break_offset(&doc_xml[edit.pos..])?;
        }
    }
    if !origins.is_empty() {
        edits.extend(collect_bookmark_edits(
            doc_xml,
            ScanTargetMode::OdLedger(&probes, 0, usize::MAX),
            next_id + targets.len() as u64,
        )?);
    }
    if edits
        .iter()
        .map(|e| e.insert.matches("bookmarkStart ").count())
        .sum::<usize>()
        != count
    {
        return Err("目录书签位置无效或位于复杂域内".into());
    }
    Ok((apply_byte_edits(doc_xml, edits)?, next))
}

/// Injects zero-width block and table-stride preview bookmarks into compiled `word/document.xml`
/// strictly inside `ledger.zones.editable_range` and never inside `<w:fldChar begin..end>`.
pub(crate) fn inject_preview_bookmarks_into_doc_xml(
    doc_xml: &[u8],
    ledger: &EmissionLedger,
    start_bookmark_id: u64,
    toc_origin: Option<(usize, &str)>,
) -> Result<Vec<u8>, String> {
    if ledger.spans.is_empty() || ledger.zones.editable_range.is_empty() {
        return Ok(doc_xml.to_vec());
    }
    let mut plan = build_od_injection_plan(ledger);
    let existing = super::bookmarks_package::collect_existing_bookmarks(doc_xml)?;
    let r = &ledger.zones.editable_range;
    let mut start = r.start;
    if let Some((child, name)) = toc_origin {
        if !ledger.zones.prefix_range.contains(&child)
            || existing.names.iter().any(|n| n.eq_ignore_ascii_case(name))
            || ledger
                .spans
                .iter()
                .any(|s| block_bookmark_name(&s.block_id) == name)
        {
            return Err("目录分节定位书签冲突或超出固定区".to_string());
        }
        // Only one of these targets can match. The normal field, paragraph and
        // first-cell guards still apply, including for self-closing paragraphs.
        start = child;
        plan.para_names.insert(child, vec![name.to_string()]);
        plan.table_targets
            .entry(child)
            .or_default()
            .row0_names
            .push(name.to_string());
    }
    let edits = collect_bookmark_edits(
        doc_xml,
        ScanTargetMode::OdLedger(&plan, start, r.end),
        start_bookmark_id.max(existing.max_id + 1),
    )?;
    if let Some((_, name)) = toc_origin {
        if edits
            .iter()
            .filter(|edit| edit.insert.contains(name))
            .count()
            != 1
        {
            return Err("无法安全插入目录分节定位书签".to_string());
        }
    }
    apply_byte_edits(doc_xml, edits)
}
