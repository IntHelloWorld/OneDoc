use super::fixed_zone_para::{
    build_para_record, contains_direct_text_or_field, contains_paragraph_descendant,
    is_meaningful_para, split_open_inner_close, InternalParaRecord,
};
use crate::common::xml::{
    advance_to_matching_end, attr_val, local_name_str, parse_seq_container_with, XmlRunSeqItem,
};
use crate::models::{FixedZoneAltBranch, FixedZoneAltPairingStatus};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;

#[derive(Debug, Clone)]
struct AltBranchCapture {
    branch: FixedZoneAltBranch,
    branch_seq: usize,
    para_indices: Vec<usize>,
}

#[derive(Debug, Clone)]
struct AltScopeCapture {
    branches: Vec<AltBranchCapture>,
}

#[derive(Debug, Clone)]
pub(crate) struct TableWalkFrame {
    pub(crate) table_id: String,
    pub(crate) row_index: usize,
    pub(crate) col_index: usize,
    pub(crate) nested: bool,
}

pub(crate) struct WalkCtx {
    pub(crate) part: String,
    pub(crate) zone: String,
    next_para_idx: usize,
    title_offsets: std::collections::HashSet<usize>,
    title_para: Option<usize>,
    next_alt_idx: usize,
    next_table_idx: usize,
    next_top_level_idx: usize,
    frag_depth: usize,
    pub(crate) active_top_level_idx: Option<usize>,
    pub(crate) tc_depth: usize,
    single_cell_para: Option<usize>,
    pub(crate) table_stack: Vec<TableWalkFrame>,
    pub(crate) nested_table_ids: std::collections::HashSet<String>,
    pub(crate) alt_stack: Vec<(String, FixedZoneAltBranch, usize)>,
    scopes: HashMap<String, AltScopeCapture>,
    scope_order: Vec<String>,
    pub(crate) records: Vec<InternalParaRecord>,
}

impl WalkCtx {
    pub(crate) fn new(part: &str, zone: &str) -> Self {
        Self {
            part: part.to_string(),
            zone: zone.to_string(),
            next_para_idx: 0,
            title_offsets: Default::default(),
            title_para: None,
            next_alt_idx: 0,
            next_table_idx: 0,
            next_top_level_idx: 0,
            frag_depth: 0,
            active_top_level_idx: None,
            tc_depth: 0,
            single_cell_para: None,
            table_stack: Vec::new(),
            nested_table_ids: std::collections::HashSet::new(),
            alt_stack: Vec::new(),
            scopes: HashMap::new(),
            scope_order: Vec::new(),
            records: Vec::new(),
        }
    }

    pub(super) fn paragraph(
        &self,
        index: usize,
        items: Vec<XmlRunSeqItem>,
        original: Option<&str>,
    ) -> InternalParaRecord {
        let mut rec = build_para_record(
            &self.part,
            &self.zone,
            self.tc_depth > 0,
            &self.alt_stack,
            index,
            items,
        );
        if self.title_para == Some(index) {
            if let Some(inner) = original {
                super::rebindable_title::classify(&mut rec, inner);
            }
        }
        rec
    }

    fn alloc_para_idx(&mut self) -> usize {
        let idx = self.next_para_idx;
        self.next_para_idx += 1;
        idx
    }

    fn alloc_table_id(&mut self) -> String {
        let idx = self.next_table_idx;
        self.next_table_idx += 1;
        format!("{}#tbl-{idx}", self.part)
    }

    fn alloc_top_level_idx(&mut self) -> usize {
        let idx = self.next_top_level_idx;
        self.next_top_level_idx += 1;
        idx
    }

    fn alloc_alt_scope(&mut self) -> String {
        let id = format!("alt-{}", self.next_alt_idx);
        self.next_alt_idx += 1;
        self.scope_order.push(id.clone());
        self.scopes.insert(
            id.clone(),
            AltScopeCapture {
                branches: Vec::new(),
            },
        );
        id
    }

    fn register_para_in_scopes(&mut self, para_idx: usize) {
        if let Some((scope_id, branch, branch_seq)) = self.alt_stack.last() {
            if let Some(scope) = self.scopes.get_mut(scope_id) {
                if let Some(entry) = scope
                    .branches
                    .iter_mut()
                    .find(|b| b.branch == *branch && b.branch_seq == *branch_seq)
                {
                    entry.para_indices.push(para_idx);
                }
            }
        }
    }
}

pub(crate) fn walk_or_rewrite_story<F>(
    xml: &str,
    ctx: &mut WalkCtx,
    on_para: &mut F,
) -> Result<String, String>
where
    F: FnMut(&WalkCtx, usize, Vec<XmlRunSeqItem>, Option<&str>) -> Result<String, String>,
{
    if matches!(ctx.zone.as_str(), "prefix" | "suffix") {
        ctx.title_offsets = super::rebindable_title::safe_paragraphs(xml)?;
    }
    walk_or_rewrite_fragment_dyn(xml, ctx, on_para)
}

type ParaCallback<'a> =
    &'a mut dyn FnMut(&WalkCtx, usize, Vec<XmlRunSeqItem>, Option<&str>) -> Result<String, String>;

/// Only a visible cell with a single direct paragraph has a unique insertion
/// point. A merged range's continuation cells have no independent text.
fn single_cell_paragraph(inner: &str) -> Result<bool, String> {
    let mut reader = Reader::from_str(inner);
    let mut depth = 0usize;
    let mut in_props = false;
    let mut found = false;
    loop {
        let event = reader
            .read_event()
            .map_err(|e| format!("单元格 XML 解析失败: {e}"))?;
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let name = local_name_str(e.name().as_ref());
                if depth == 0 {
                    in_props = name == "tcPr";
                    if name == "p" && !found {
                        found = true;
                    } else if !in_props {
                        return Ok(false);
                    }
                } else if depth == 1
                    && in_props
                    && matches!(name.as_str(), "vMerge" | "hMerge")
                    && attr_val(e, "w:val").as_deref() != Some("restart")
                {
                    return Ok(false);
                }
                depth += usize::from(matches!(event, Event::Start(_)));
            }
            Event::End(_) => depth -= 1,
            Event::Eof => return Ok(found),
            _ => {}
        }
    }
}

pub(super) fn is_fixed_root(local: &str) -> bool {
    matches!(local, "p" | "tbl" | "sdt" | "AlternateContent")
}

fn walk_paragraph(
    inner: &str,
    ctx: &mut WalkCtx,
    para_idx: usize,
    on_para: ParaCallback<'_>,
) -> Result<String, String> {
    ctx.frag_depth += 1;
    let title_candidate = ctx.title_para == Some(para_idx)
        && (inner.contains("fldChar") || inner.contains("fldSimple"));
    let mut nested_changed = false;
    let mut nested = |frag: &str| {
        let xml = walk_or_rewrite_fragment_dyn(frag, ctx, on_para)?;
        nested_changed |= xml != frag;
        Ok(xml)
    };
    let items = if title_candidate {
        super::rebindable_title::parse_candidate(inner, &mut nested)
    } else {
        parse_seq_container_with(inner, &mut nested)
    };
    ctx.frag_depth -= 1;
    on_para(ctx, para_idx, items?, (!nested_changed).then_some(inner))
}

fn walk_or_rewrite_fragment_dyn(
    xml: &str,
    ctx: &mut WalkCtx,
    on_para: ParaCallback<'_>,
) -> Result<String, String> {
    if xml.is_empty() {
        return Ok(String::new());
    }
    let mut out = String::with_capacity(xml.len() + 64);
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut wrapper_depth = 0usize;

    loop {
        buf.clear();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("固定区 XML 解析失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;

        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let prev_top = ctx.active_top_level_idx;
                if ctx.frag_depth == 0 && wrapper_depth == 0 && is_fixed_root(&local) {
                    ctx.active_top_level_idx = Some(ctx.alloc_top_level_idx());
                }
                match local.as_str() {
                    "p" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_p = &xml[pos_before..end];
                        let para_idx = ctx.alloc_para_idx();
                        if ctx.frag_depth == 0 && ctx.title_offsets.contains(&pos_before) {
                            ctx.title_para = Some(para_idx);
                        }
                        ctx.register_para_in_scopes(para_idx);
                        if let Some((open_tag, inner, close_tag)) = split_open_inner_close(raw_p) {
                            let new_inner = walk_paragraph(inner, ctx, para_idx, on_para)?;
                            out.push_str(open_tag);
                            out.push_str(&new_inner);
                            out.push_str(close_tag);
                        } else {
                            out.push_str(raw_p);
                        }
                    }
                    "tbl" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_tbl = &xml[pos_before..end];
                        let is_nested = !ctx.table_stack.is_empty();
                        if is_nested {
                            for parent in &ctx.table_stack {
                                ctx.nested_table_ids.insert(parent.table_id.clone());
                            }
                        }
                        let table_id = ctx.alloc_table_id();
                        if is_nested {
                            ctx.nested_table_ids.insert(table_id.clone());
                        }
                        if let Some((open_tag, inner, close_tag)) = split_open_inner_close(raw_tbl)
                        {
                            ctx.table_stack.push(TableWalkFrame {
                                table_id,
                                row_index: 0,
                                col_index: 0,
                                nested: is_nested,
                            });
                            ctx.frag_depth += 1;
                            let res = walk_or_rewrite_fragment_dyn(inner, ctx, on_para);
                            ctx.frag_depth = ctx.frag_depth.saturating_sub(1);
                            ctx.table_stack.pop();
                            out.push_str(open_tag);
                            out.push_str(&res?);
                            out.push_str(close_tag);
                        } else {
                            out.push_str(raw_tbl);
                        }
                    }
                    "tr" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_tr = &xml[pos_before..end];
                        if let Some((open_tag, inner, close_tag)) = split_open_inner_close(raw_tr) {
                            if let Some(frame) = ctx.table_stack.last_mut() {
                                frame.col_index = 0;
                            }
                            ctx.frag_depth += 1;
                            let res = walk_or_rewrite_fragment_dyn(inner, ctx, on_para);
                            ctx.frag_depth = ctx.frag_depth.saturating_sub(1);
                            if let Some(frame) = ctx.table_stack.last_mut() {
                                frame.row_index += 1;
                            }
                            out.push_str(open_tag);
                            out.push_str(&res?);
                            out.push_str(close_tag);
                        } else {
                            out.push_str(raw_tr);
                        }
                    }
                    "tc" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_tc = &xml[pos_before..end];
                        if let Some((open_tag, inner, close_tag)) = split_open_inner_close(raw_tc) {
                            let parent_para = ctx.single_cell_para;
                            ctx.single_cell_para = (!ctx.table_stack.is_empty()
                                && single_cell_paragraph(inner)?)
                            .then_some(ctx.next_para_idx);
                            ctx.tc_depth += 1;
                            ctx.frag_depth += 1;
                            let res = walk_or_rewrite_fragment_dyn(inner, ctx, on_para);
                            ctx.frag_depth = ctx.frag_depth.saturating_sub(1);
                            ctx.tc_depth = ctx.tc_depth.saturating_sub(1);
                            ctx.single_cell_para = parent_para;
                            if let Some(frame) = ctx.table_stack.last_mut() {
                                frame.col_index += 1;
                            }
                            out.push_str(open_tag);
                            out.push_str(&res?);
                            out.push_str(close_tag);
                        } else {
                            out.push_str(raw_tc);
                        }
                    }
                    "hyperlink" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        out.push_str(&xml[pos_before..end]);
                    }
                    "sdt" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_sdt = &xml[pos_before..end];
                        if contains_paragraph_descendant(raw_sdt) {
                            if let Some((open_tag, inner, close_tag)) =
                                split_open_inner_close(raw_sdt)
                            {
                                ctx.frag_depth += 1;
                                let inner_out = walk_or_rewrite_fragment_dyn(inner, ctx, on_para);
                                ctx.frag_depth = ctx.frag_depth.saturating_sub(1);
                                out.push_str(open_tag);
                                out.push_str(&inner_out?);
                                out.push_str(close_tag);
                            } else {
                                out.push_str(raw_sdt);
                            }
                        } else {
                            out.push_str(raw_sdt);
                        }
                    }
                    "AlternateContent" => {
                        let end = advance_to_matching_end(&mut reader, &mut buf)?;
                        let raw_alt = &xml[pos_before..end];
                        let scope_id = ctx.alloc_alt_scope();
                        if let Some((open_tag, inner, close_tag)) = split_open_inner_close(raw_alt)
                        {
                            ctx.frag_depth += 1;
                            let rewritten_inner =
                                walk_alt_content_children(inner, &scope_id, ctx, on_para);
                            ctx.frag_depth = ctx.frag_depth.saturating_sub(1);
                            out.push_str(open_tag);
                            out.push_str(&rewritten_inner?);
                            out.push_str(close_tag);
                        } else {
                            out.push_str(raw_alt);
                        }
                    }
                    _ => {
                        wrapper_depth += 1;
                        out.push_str(&xml[pos_before..pos_after]);
                    }
                }
                ctx.active_top_level_idx = prev_top;
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let prev_top = ctx.active_top_level_idx;
                if ctx.frag_depth == 0 && wrapper_depth == 0 && is_fixed_root(&local) {
                    ctx.active_top_level_idx = Some(ctx.alloc_top_level_idx());
                }
                if local == "p" {
                    let para_idx = ctx.alloc_para_idx();
                    ctx.register_para_in_scopes(para_idx);
                    let inserted = on_para(ctx, para_idx, Vec::new(), Some(""))?;
                    if !inserted.is_empty() {
                        let raw = &xml[pos_before..pos_after];
                        let open = raw.strip_suffix("/>").ok_or("单元格段落起始标记无效")?;
                        out.push_str(open);
                        out.push('>');
                        out.push_str(&inserted);
                        out.push_str("</");
                        out.push_str(
                            std::str::from_utf8(e.name().as_ref())
                                .map_err(|_| "单元格段落名无效")?,
                        );
                        out.push('>');
                        ctx.active_top_level_idx = prev_top;
                        continue;
                    }
                }
                ctx.active_top_level_idx = prev_top;
                out.push_str(&xml[pos_before..pos_after]);
            }
            Event::End(_) => {
                wrapper_depth -= 1;
                out.push_str(&xml[pos_before..pos_after]);
            }
            _ => out.push_str(&xml[pos_before..pos_after]),
        }
    }

    Ok(out)
}

fn walk_alt_content_children(
    inner: &str,
    scope_id: &str,
    ctx: &mut WalkCtx,
    on_para: ParaCallback<'_>,
) -> Result<String, String> {
    let mut out = String::with_capacity(inner.len() + 32);
    let mut reader = Reader::from_str(inner);
    let mut buf = Vec::new();
    let mut branch_seq = 0usize;

    loop {
        buf.clear();
        let pos_before = reader.buffer_position() as usize;
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("AlternateContent 解析失败: {e}"))?;
        let pos_after = reader.buffer_position() as usize;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                let branch_kind = match local.as_str() {
                    "Choice" => Some(FixedZoneAltBranch::Choice),
                    "Fallback" => Some(FixedZoneAltBranch::Fallback),
                    _ => None,
                };
                if let Some(branch) = branch_kind {
                    let end = advance_to_matching_end(&mut reader, &mut buf)?;
                    let raw_branch = &inner[pos_before..end];
                    let seq = branch_seq;
                    branch_seq += 1;
                    if let Some(scope) = ctx.scopes.get_mut(scope_id) {
                        scope.branches.push(AltBranchCapture {
                            branch,
                            branch_seq: seq,
                            para_indices: Vec::new(),
                        });
                    }
                    ctx.alt_stack.push((scope_id.to_string(), branch, seq));
                    let res: Result<String, String> = if let Some((open_tag, b_inner, close_tag)) =
                        split_open_inner_close(raw_branch)
                    {
                        if contains_paragraph_descendant(b_inner) {
                            let new_b = walk_or_rewrite_fragment_dyn(b_inner, ctx, on_para)?;
                            Ok(format!("{open_tag}{new_b}{close_tag}"))
                        } else if contains_direct_text_or_field(b_inner) {
                            let para_idx = ctx.alloc_para_idx();
                            ctx.register_para_in_scopes(para_idx);
                            let new_b = walk_paragraph(b_inner, ctx, para_idx, on_para)?;
                            Ok(format!("{open_tag}{new_b}{close_tag}"))
                        } else {
                            Ok(raw_branch.to_string())
                        }
                    } else {
                        Ok(raw_branch.to_string())
                    };
                    ctx.alt_stack.pop();
                    out.push_str(&res?);
                } else {
                    out.push_str(&inner[pos_before..pos_after]);
                }
            }
            _ => out.push_str(&inner[pos_before..pos_after]),
        }
    }

    Ok(out)
}

fn locked_sig(rec: &InternalParaRecord) -> Vec<(&str, usize, usize, &str)> {
    rec.locked_spans
        .iter()
        .map(|s| (s.kind.as_str(), s.char_start, s.char_end, s.text.as_str()))
        .collect()
}

fn resolve_scope_pairing(ctx: &mut WalkCtx) {
    let mut rec_pos_by_idx: HashMap<usize, usize> = HashMap::new();
    for (pos, rec) in ctx.records.iter().enumerate() {
        rec_pos_by_idx.insert(rec.para_index, pos);
    }

    let mut scope_paired: HashMap<String, (bool, Option<String>)> = HashMap::new();
    let mut para_peers: HashMap<usize, Vec<usize>> = HashMap::new();

    for scope_id in &ctx.scope_order {
        let Some(scope) = ctx.scopes.get(scope_id) else {
            continue;
        };
        let choices: Vec<&AltBranchCapture> = scope
            .branches
            .iter()
            .filter(|b| b.branch == FixedZoneAltBranch::Choice)
            .collect();
        let fallbacks: Vec<&AltBranchCapture> = scope
            .branches
            .iter()
            .filter(|b| b.branch == FixedZoneAltBranch::Fallback)
            .collect();

        if choices.is_empty() || fallbacks.len() != 1 {
            let reason = if fallbacks.is_empty() {
                "AlternateContent 缺少 Fallback 分支，无法保证双分支同步，请使用「在 Word 中微调固定区」"
            } else {
                "AlternateContent 分支结构不完整，请使用「在 Word 中微调固定区」"
            };
            scope_paired.insert(scope_id.clone(), (false, Some(reason.to_string())));
            continue;
        }

        let fb = fallbacks[0];
        let meaningful_for = |branch: &AltBranchCapture| -> Vec<usize> {
            branch
                .para_indices
                .iter()
                .copied()
                .filter(|pidx| {
                    rec_pos_by_idx
                        .get(pidx)
                        .is_some_and(|&pos| is_meaningful_para(&ctx.records[pos]))
                })
                .collect()
        };

        let fb_paras = meaningful_for(fb);
        if fb_paras.is_empty() {
            scope_paired.insert(
                scope_id.clone(),
                (
                    false,
                    Some(
                        "AlternateContent 的 Fallback 分支无对等文本内容，请使用「在 Word 中微调固定区」"
                            .to_string(),
                    ),
                ),
            );
            continue;
        }

        let mut all_ok = true;
        let mut mismatch_reason = None;
        let mut per_branch_paras: Vec<Vec<usize>> = Vec::with_capacity(choices.len() + 1);
        for ch in &choices {
            let ch_paras = meaningful_for(ch);
            if ch_paras.len() != fb_paras.len() {
                all_ok = false;
                mismatch_reason = Some(
                    "AlternateContent 的 Choice 与 Fallback 段落数量不一致，请使用「在 Word 中微调固定区」"
                        .to_string(),
                );
                break;
            }
            for (&c_idx, &f_idx) in ch_paras.iter().zip(fb_paras.iter()) {
                let c_rec = &ctx.records[rec_pos_by_idx[&c_idx]];
                let f_rec = &ctx.records[rec_pos_by_idx[&f_idx]];
                if c_rec.text != f_rec.text
                    || locked_sig(c_rec) != locked_sig(f_rec)
                    || c_rec.insertable_cell != f_rec.insertable_cell
                    || c_rec.existing_tokens != f_rec.existing_tokens
                {
                    all_ok = false;
                    mismatch_reason = Some(
                        "AlternateContent 的 Choice 与 Fallback 文本内容不对等，请使用「在 Word 中微调固定区」"
                            .to_string(),
                    );
                    break;
                }
            }
            if !all_ok {
                break;
            }
            per_branch_paras.push(ch_paras);
        }
        if all_ok {
            per_branch_paras.push(fb_paras);
            for slot_k in 0..per_branch_paras[0].len() {
                let group: Vec<usize> = per_branch_paras.iter().map(|v| v[slot_k]).collect();
                for &pidx in &group {
                    let peers: Vec<usize> = group.iter().copied().filter(|&x| x != pidx).collect();
                    para_peers.insert(pidx, peers);
                }
            }
            scope_paired.insert(scope_id.clone(), (true, None));
        } else {
            scope_paired.insert(scope_id.clone(), (false, mismatch_reason));
        }
    }

    for rec in &mut ctx.records {
        if rec.alt_path.is_empty() {
            continue;
        }
        if rec.alt_path.len() > 1 {
            rec.alt_pairing_status = Some(FixedZoneAltPairingStatus::Unpaired);
            rec.alt_blocked_reason =
                Some("嵌套的 AlternateContent 无法唯一配对，请在 Word 中微调固定区".into());
            continue;
        }
        let mut paired = true;
        let mut reason: Option<String> = None;
        for (sid, _, _) in &rec.alt_path {
            if let Some((ok, r)) = scope_paired.get(sid) {
                if !ok {
                    paired = false;
                    reason = r.clone();
                    break;
                }
            }
        }
        if paired {
            rec.alt_pairing_status = Some(FixedZoneAltPairingStatus::Paired);
            rec.paired_para_indices = para_peers.remove(&rec.para_index).unwrap_or_default();
        } else {
            rec.alt_pairing_status = Some(FixedZoneAltPairingStatus::Unpaired);
            rec.alt_blocked_reason = reason.or_else(|| {
                Some("AlternateContent 分支无法配对，请使用「在 Word 中微调固定区」".to_string())
            });
        }
    }
}

pub(crate) fn collect_story_para_records(
    part: &str,
    zone: &str,
    xml: &str,
) -> Result<Vec<InternalParaRecord>, String> {
    collect_sourced_para_records(part, zone, xml, None)
}

pub(super) fn collect_sourced_para_records(
    part: &str,
    zone: &str,
    xml: &str,
    expected_roots: Option<usize>,
) -> Result<Vec<InternalParaRecord>, String> {
    let mut ctx = WalkCtx::new(part, zone);
    let mut captured: Vec<InternalParaRecord> = Vec::new();
    let _ = walk_or_rewrite_story(xml, &mut ctx, &mut |walk, para_idx, items, original| {
        let mut rec = walk.paragraph(para_idx, items, original);
        rec.top_level_item_idx = walk.active_top_level_idx;
        rec.insertable_cell = walk.single_cell_para == Some(para_idx)
            && rec.text.is_empty()
            && rec.locked_spans.is_empty();
        if let Some(frame) = walk.table_stack.last() {
            rec.table_id = Some(frame.table_id.clone());
            rec.row_index = Some(frame.row_index);
            rec.col_index = Some(frame.col_index);
            rec.has_nested_tbl = frame.nested;
        }
        captured.push(rec);
        Ok(String::new())
    })?;
    // Sanitizing a removed or unwrapped root can shift every subsequent
    // position. Never rebase a field by guessing which duplicate text survived.
    let aligned = expected_roots.is_some_and(|n| n == ctx.next_top_level_idx);
    for rec in &mut captured {
        if !aligned {
            rec.top_level_item_idx = None;
        }
        if let Some(ref tid) = rec.table_id {
            if ctx.nested_table_ids.contains(tid) {
                rec.has_nested_tbl = true;
            }
        }
    }
    captured.sort_by_key(|r| r.para_index);
    ctx.records = captured;
    resolve_scope_pairing(&mut ctx);
    Ok(ctx.records)
}
