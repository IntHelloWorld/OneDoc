use super::bookmark_prune::{
    bookmark_attr, compute_prunable_bookmark_ids_from_pairs, scan_bookmark_refs_across_stories,
    BookmarkRefScan,
};
use crate::common::xml::{attr_val, local_name_bytes, local_name_str};
use crate::models::{BodyChildRange, StudioZoneSelection, TemplateSlotKind, TemplateSlotMeta};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashSet;
use std::io::Cursor;

const DEFAULT_SECT_PR: &str = "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1800\" w:bottom=\"1440\" w:left=\"1800\" w:header=\"851\" w:footer=\"992\" w:gutter=\"0\"/><w:docGrid w:linePitch=\"312\"/></w:sectPr>";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SlotExtractionRequest {
    AutoCompat,
    AutoStrict,
    UserTopLevelRange {
        start_child_idx: usize,
        end_child_idx_exclusive: usize,
        excluded_ranges: Vec<BodyChildRange>,
    },
    StyleOnly,
}

impl From<&StudioZoneSelection> for SlotExtractionRequest {
    fn from(zone: &StudioZoneSelection) -> Self {
        match zone {
            StudioZoneSelection::AutoCompat => Self::AutoCompat,
            StudioZoneSelection::AutoStrict => Self::AutoStrict,
            StudioZoneSelection::StyleOnly => Self::StyleOnly,
            StudioZoneSelection::UserTopLevelRange {
                start_child_idx,
                end_child_idx_exclusive,
                excluded_ranges,
            } => Self::UserTopLevelRange {
                start_child_idx: *start_child_idx,
                end_child_idx_exclusive: *end_child_idx_exclusive,
                excluded_ranges: excluded_ranges.clone(),
            },
        }
    }
}

impl SlotExtractionRequest {
    pub(crate) fn require_zone(zone: Option<&StudioZoneSelection>) -> Result<Self, String> {
        zone.map(Self::from)
            .ok_or_else(|| "[STUDIO_ZONE_REQUIRED] 请先手动选择正文范围或仅样式模式".to_string())
    }

    pub fn user_range(start_child_idx: usize, end_child_idx_exclusive: usize) -> Self {
        Self::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ExtractedBodyRegions {
    pub doc_root_attrs: Vec<(String, String)>,
    pub body_attrs: Vec<(String, String)>,
    pub prefix_xml: String,
    pub suffix_xml: String,
    pub slot_sect_pr_xml: String,
    pub trailing_sect_pr_xml: String,
    pub slot_had_inline_sect_pr: bool,
    pub slot_meta: TemplateSlotMeta,
    pub removed_body_bookmarks: HashSet<String>,
    pub surviving_bookmarks: HashSet<String>,
    pub prunable_doc_bookmarks: HashSet<String>,
    pub bookmark_ref_scan: BookmarkRefScan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BodyZone {
    Prefix,
    Slot,
    Suffix,
    Excluded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FldMarker {
    Begin,
    End,
}

#[derive(Debug, Clone)]
pub(super) struct BodyChildInfo {
    pub(super) local_root: String,
    pub(super) raw_xml: String,
    pub(super) is_od_body_sdt: bool,
    pub(super) is_standalone_body_placeholder: bool,
    pub(super) has_sdt_toc_gallery: bool,
    pub(super) nested_slot_error: Option<String>,
    pub(super) has_non_empty_content: bool,
    pub(super) inline_sect_prs: Vec<String>,
    pub(super) bookmark_starts: Vec<(String, String)>,
    pub(super) bookmark_ends: Vec<String>,
    pub(super) fld_markers: Vec<FldMarker>,
    pub(super) ends_with_inline_sect_pr: Option<String>,
    pub(super) ends_with_page_break: bool,
    pub(super) starts_with_page_break: bool,
    pub(super) is_pure_sect_break_para: bool,
}

fn write_event_to(w: &mut Writer<Cursor<Vec<u8>>>, ev: Event<'_>) -> Result<(), String> {
    w.write_event(ev)
        .map_err(|e| format!("XML 序列化失败: {e}"))
}

fn extract_sect_pr_type(sect_pr_xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(sect_pr_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                if depth == 1 && local_name_bytes(e.name().as_ref()) == b"type" {
                    return attr_val(e, "w:val").map(|v| v.trim().to_ascii_lowercase());
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if depth == 1 && local_name_bytes(e.name().as_ref()) == b"type" {
                    return attr_val(e, "w:val").map(|v| v.trim().to_ascii_lowercase());
                }
            }
            Ok(Event::End(_)) => depth = depth.saturating_sub(1),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn attr_is_truthy(e: &BytesStart<'_>) -> bool {
    match attr_val(e, "w:val") {
        Some(v) => !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false"),
        None => true,
    }
}

struct ChildInspectState<'a> {
    local_root: &'a str,
    stack: Vec<String>,
    is_od_body_sdt: bool,
    sdt_depth: usize,
    tc_depth: usize,
    txbx_depth: usize,
    top_para_text: String,
    top_para_disqualified: bool,
    has_sdt_toc_gallery: bool,
    has_non_empty_content: bool,
    nested_texts: Vec<(usize, String)>,
    nested_slot_error: Option<String>,
    inline_sect_prs: Vec<String>,
    bookmark_starts: Vec<(String, String)>,
    bookmark_ends: Vec<String>,
    fld_markers: Vec<FldMarker>,
    saw_visible_before_break: bool,
    starts_with_page_break: bool,
    ends_with_page_break: bool,
    saw_content_after_trailing_break: bool,
    has_ppr_page_break_before: bool,
    has_ppr_sect_pr: bool,
    p_non_sect_content: bool,
}

impl<'a> ChildInspectState<'a> {
    fn at_top_para(&self) -> bool {
        self.local_root == "p" && self.tc_depth == 0 && self.txbx_depth == 0 && self.sdt_depth == 0
    }

    fn check_sdt_tag(&mut self, e: &BytesStart<'_>) {
        let qn = e.name();
        let local = local_name_bytes(qn.as_ref());
        if local == b"docPartGallery"
            && self.local_root == "sdt"
            && self.stack.iter().any(|s| s == "sdtPr")
        {
            if let Some(val) = attr_val(e, "w:val") {
                if val.trim().eq_ignore_ascii_case("table of contents") {
                    self.has_sdt_toc_gallery = true;
                }
            }
            return;
        }
        if local != b"tag" {
            return;
        }
        let parent_is_sdt_pr = self.stack.last().map(|s| s == "sdtPr").unwrap_or(false);
        let gp_is_sdt = self
            .stack
            .len()
            .checked_sub(2)
            .and_then(|i| self.stack.get(i))
            .map(|s| s == "sdt")
            .unwrap_or(false);
        if !(parent_is_sdt_pr && gp_is_sdt) {
            return;
        }
        let Some(val) = attr_val(e, "w:val") else {
            return;
        };
        if val.trim() != "od:body" {
            return;
        }
        if self.local_root == "sdt"
            && self.sdt_depth == 1
            && self.tc_depth == 0
            && self.txbx_depth == 0
            && self.stack.len() == 2
        {
            self.is_od_body_sdt = true;
        } else if self.nested_slot_error.is_none() {
            self.nested_slot_error = Some(
                "od:body 插槽标记必须直接位于 w:body 顶层，不能嵌套在表格、文本框或嵌套内容控件中"
                    .to_string(),
            );
        }
    }

    fn record_element(
        &mut self,
        e: &BytesStart<'_>,
        local: &str,
        is_start: bool,
    ) -> Result<(), String> {
        match local {
            "sdt" if is_start => {
                self.sdt_depth += 1;
                if self.local_root == "p" {
                    self.top_para_disqualified = true;
                    self.has_non_empty_content = true;
                }
            }
            "tc" if is_start => {
                self.tc_depth += 1;
                if self.local_root == "p" {
                    self.top_para_disqualified = true;
                }
            }
            "txbxContent" if is_start => {
                self.txbx_depth += 1;
                if self.local_root == "p" {
                    self.top_para_disqualified = true;
                }
            }
            "tbl" | "drawing" | "pict" | "object" | "sym" => {
                self.has_non_empty_content = true;
                if self.at_top_para() {
                    self.top_para_disqualified = true;
                    self.saw_visible_before_break = true;
                    self.saw_content_after_trailing_break = true;
                    self.p_non_sect_content = true;
                }
            }
            "hyperlink" if is_start && self.at_top_para() => {
                self.top_para_disqualified = true;
            }
            "fldSimple" => {
                self.has_non_empty_content = true;
                if self.at_top_para() {
                    self.top_para_disqualified = true;
                    self.p_non_sect_content = true;
                }
            }
            "fldChar" => {
                self.has_non_empty_content = true;
                if self.at_top_para() {
                    self.top_para_disqualified = true;
                    self.p_non_sect_content = true;
                }
                match attr_val(e, "w:fldCharType").as_deref() {
                    Some("begin") => self.fld_markers.push(FldMarker::Begin),
                    Some("end") => self.fld_markers.push(FldMarker::End),
                    _ => {}
                }
            }
            "bookmarkStart" => {
                if let Some(id) = bookmark_attr(e, b"id")? {
                    self.bookmark_starts
                        .push((id, bookmark_attr(e, b"name")?.unwrap_or_default()));
                }
            }
            "bookmarkEnd" => {
                if let Some(id) = bookmark_attr(e, b"id")? {
                    self.bookmark_ends.push(id);
                }
            }
            "p" if is_start && !self.stack.is_empty() => {
                self.nested_texts.push((self.stack.len(), String::new()));
            }
            "pageBreakBefore"
                if self.local_root == "p"
                    && self.stack.last().map(|s| s == "pPr").unwrap_or(false)
                    && attr_is_truthy(e) =>
            {
                self.has_ppr_page_break_before = true;
            }
            "br" if !is_start => {
                self.has_non_empty_content = true;
                if attr_val(e, "w:type").as_deref() == Some("page") && self.at_top_para() {
                    if !self.saw_visible_before_break {
                        self.starts_with_page_break = true;
                    }
                    self.ends_with_page_break = true;
                    self.saw_content_after_trailing_break = false;
                    self.p_non_sect_content = true;
                }
            }
            _ => {}
        }
        self.check_sdt_tag(e);
        Ok(())
    }
}

fn inspect_body_child(local_root: &str, raw_xml: String) -> Result<BodyChildInfo, String> {
    let mut reader = Reader::from_str(&raw_xml);
    let mut buf = Vec::new();
    let mut st = ChildInspectState {
        local_root,
        stack: Vec::new(),
        is_od_body_sdt: false,
        sdt_depth: 0,
        tc_depth: 0,
        txbx_depth: 0,
        top_para_text: String::new(),
        top_para_disqualified: false,
        has_sdt_toc_gallery: false,
        has_non_empty_content: !matches!(
            local_root,
            "p" | "bookmarkStart" | "bookmarkEnd" | "proofErr" | "permStart" | "permEnd"
        ),
        nested_texts: Vec::new(),
        nested_slot_error: None,
        inline_sect_prs: Vec::new(),
        bookmark_starts: Vec::new(),
        bookmark_ends: Vec::new(),
        fld_markers: Vec::new(),
        saw_visible_before_break: false,
        starts_with_page_break: false,
        ends_with_page_break: false,
        saw_content_after_trailing_break: false,
        has_ppr_page_break_before: false,
        has_ppr_sect_pr: false,
        p_non_sect_content: false,
    };

    let mut capturing_sect = false;
    let mut sect_depth = 0usize;
    let mut sect_writer = Writer::new(Cursor::new(Vec::new()));

    loop {
        let ev = reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("word/document.xml 子节点解析失败: {e}"))?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if capturing_sect {
                    sect_depth += 1;
                    write_event_to(&mut sect_writer, Event::Start(e.to_owned()))?;
                    st.stack.push(local);
                } else if local == "sectPr"
                    && !st.stack.is_empty()
                    && st.tc_depth == 0
                    && st.txbx_depth == 0
                {
                    capturing_sect = true;
                    sect_depth = 1;
                    sect_writer = Writer::new(Cursor::new(Vec::new()));
                    write_event_to(&mut sect_writer, Event::Start(e.to_owned()))?;
                    if local_root == "p"
                        && st.stack.last().map(|s| s == "pPr").unwrap_or(false)
                        && st.stack.len() == 2
                    {
                        st.has_ppr_sect_pr = true;
                    }
                    st.stack.push(local);
                } else {
                    st.record_element(e, &local, true)?;
                    st.stack.push(local);
                }
            }
            Event::Empty(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if capturing_sect {
                    write_event_to(&mut sect_writer, Event::Empty(e.to_owned()))?;
                } else if local == "sectPr"
                    && !st.stack.is_empty()
                    && st.tc_depth == 0
                    && st.txbx_depth == 0
                {
                    let mut sw = Writer::new(Cursor::new(Vec::new()));
                    write_event_to(&mut sw, Event::Empty(e.to_owned()))?;
                    st.inline_sect_prs
                        .push(String::from_utf8_lossy(&sw.into_inner().into_inner()).to_string());
                    if local_root == "p"
                        && st.stack.last().map(|s| s == "pPr").unwrap_or(false)
                        && st.stack.len() == 2
                    {
                        st.has_ppr_sect_pr = true;
                    }
                } else {
                    st.record_element(e, &local, false)?;
                }
            }
            Event::Text(ref t) => {
                if capturing_sect {
                    write_event_to(&mut sect_writer, Event::Text(t.to_owned()))?;
                } else if st.stack.last().map(|s| s == "t").unwrap_or(false) {
                    if let Ok(decoded) = t.unescape() {
                        if !decoded.trim().is_empty() {
                            st.has_non_empty_content = true;
                        }
                        if st.at_top_para() {
                            st.top_para_text.push_str(&decoded);
                            if !decoded.trim().is_empty() {
                                st.saw_visible_before_break = true;
                                st.saw_content_after_trailing_break = true;
                                st.p_non_sect_content = true;
                            }
                        } else if let Some((_, cur_text)) = st.nested_texts.last_mut() {
                            cur_text.push_str(&decoded);
                        }
                    }
                }
            }
            Event::End(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if capturing_sect {
                    write_event_to(&mut sect_writer, Event::End(e.to_owned()))?;
                    sect_depth = sect_depth.saturating_sub(1);
                    if sect_depth == 0 {
                        capturing_sect = false;
                        st.inline_sect_prs.push(
                            String::from_utf8_lossy(sect_writer.get_ref().get_ref()).to_string(),
                        );
                    }
                    st.stack.pop();
                    buf.clear();
                    continue;
                }
                let closed_depth = st.stack.len().saturating_sub(1);
                if local == "p"
                    && st
                        .nested_texts
                        .last()
                        .map(|(d, _)| *d == closed_depth)
                        .unwrap_or(false)
                {
                    if let Some((_, txt)) = st.nested_texts.pop() {
                        let forbidden = st.tc_depth > 0
                            || st.txbx_depth > 0
                            || (st.is_od_body_sdt && st.sdt_depth > 1)
                            || (!st.is_od_body_sdt && st.sdt_depth > 0);
                        if forbidden && txt.contains("{{body}}") && st.nested_slot_error.is_none() {
                            st.nested_slot_error = Some(
                                "{{body}} 插槽标记必须直接位于 w:body 顶层，不能嵌套在表格、文本框或内容控件内"
                                    .to_string(),
                            );
                        }
                    }
                }
                match local.as_str() {
                    "sdt" => st.sdt_depth = st.sdt_depth.saturating_sub(1),
                    "tc" => st.tc_depth = st.tc_depth.saturating_sub(1),
                    "txbxContent" => st.txbx_depth = st.txbx_depth.saturating_sub(1),
                    _ => {}
                }
                st.stack.pop();
            }
            _ => {}
        }
        buf.clear();
    }

    let is_standalone_body_placeholder =
        local_root == "p" && st.top_para_text.trim() == "{{body}}" && !st.top_para_disqualified;
    if local_root == "p"
        && !is_standalone_body_placeholder
        && st.top_para_text.contains("{{body}}")
        && st.nested_slot_error.is_none()
    {
        st.nested_slot_error = Some(
            "{{body}} 占位符必须单独占一个纯文本段落，不能与文本、表格、图片、超链接或域混排"
                .to_string(),
        );
    }

    let ends_with_inline_sect_pr = if st.has_ppr_sect_pr || st.is_od_body_sdt {
        st.inline_sect_prs.last().cloned()
    } else {
        None
    };

    Ok(BodyChildInfo {
        local_root: local_root.to_string(),
        raw_xml,
        is_od_body_sdt: st.is_od_body_sdt,
        is_standalone_body_placeholder,
        has_sdt_toc_gallery: st.has_sdt_toc_gallery,
        nested_slot_error: st.nested_slot_error,
        has_non_empty_content: st.has_non_empty_content,
        inline_sect_prs: st.inline_sect_prs,
        bookmark_starts: st.bookmark_starts,
        bookmark_ends: st.bookmark_ends,
        fld_markers: st.fld_markers,
        ends_with_inline_sect_pr,
        ends_with_page_break: st.ends_with_page_break && !st.saw_content_after_trailing_break,
        starts_with_page_break: st.has_ppr_page_break_before || st.starts_with_page_break,
        is_pure_sect_break_para: local_root == "p" && st.has_ppr_sect_pr && !st.p_non_sect_content,
    })
}

#[path = "body_flow.rs"]
mod body_flow;
pub(crate) use body_flow::parse_raw_body_children;
use body_flow::{
    build_prefix_zone, build_suffix_zone, detect_prefix_flow, detect_suffix_flow,
    propagate_hf_into_sect_pr, style_only_regions, validate_zone_boundaries,
};

pub(super) fn inspect_raw_body_child(
    local_root: &str,
    raw_xml: String,
) -> Result<BodyChildInfo, String> {
    inspect_body_child(local_root, raw_xml)
}

pub fn extract_body_regions(
    doc_xml: &str,
    mode: SlotExtractionRequest,
) -> Result<ExtractedBodyRegions, String> {
    extract_body_regions_with_stories(doc_xml, mode, &[])
}

pub fn extract_body_regions_with_stories(
    doc_xml: &str,
    mode: SlotExtractionRequest,
    extra_stories: &[&str],
) -> Result<ExtractedBodyRegions, String> {
    extract_with_styles(doc_xml, mode, extra_stories, None)
}

pub(super) fn extract_with_styles(
    doc_xml: &str,
    mode: SlotExtractionRequest,
    extra_stories: &[&str],
    styles: Option<&str>,
) -> Result<ExtractedBodyRegions, String> {
    let (doc_root_attrs, body_attrs, raw_children, trailing_opt) =
        parse_raw_body_children(doc_xml)?;
    let mut infos = Vec::with_capacity(raw_children.len());
    for (local, raw) in raw_children {
        infos.push(inspect_body_child(&local, raw)?);
    }

    let fallback_inline_sect = infos
        .iter()
        .rev()
        .find_map(|c| c.inline_sect_prs.last().cloned());
    let trailing_sect_pr_xml = trailing_opt
        .or(fallback_inline_sect)
        .unwrap_or_else(|| DEFAULT_SECT_PR.to_string());

    if mode == SlotExtractionRequest::StyleOnly {
        let bookmark_ref_scan = scan_bookmark_refs_across_stories(extra_stories.iter().copied());
        return Ok(style_only_regions(
            doc_root_attrs,
            body_attrs,
            trailing_sect_pr_xml,
            bookmark_ref_scan,
        ));
    }

    for info in &infos {
        if let Some(ref err) = info.nested_slot_error {
            return Err(err.clone());
        }
    }

    let slot_hits: Vec<(usize, TemplateSlotKind)> = infos
        .iter()
        .enumerate()
        .filter_map(|(idx, info)| {
            if info.is_od_body_sdt {
                Some((idx, TemplateSlotKind::BodyTag))
            } else if info.is_standalone_body_placeholder {
                Some((idx, TemplateSlotKind::BodyPlaceholder))
            } else {
                None
            }
        })
        .collect();

    let (slot_start, slot_end, kind, is_excluded, source_selection) = match mode {
        SlotExtractionRequest::StyleOnly => unreachable!(),
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        } => {
            if start_child_idx >= end_child_idx_exclusive || end_child_idx_exclusive > infos.len() {
                return Err(format!(
                    "插槽选区范围无效：[{start_child_idx}, {end_child_idx_exclusive}) 超出顶层子元素数量 {}",
                    infos.len()
                ));
            }
            let mut excluded = vec![false; infos.len()];
            for r in &excluded_ranges {
                if r.start_child_idx >= r.end_child_idx_exclusive
                    || r.end_child_idx_exclusive > infos.len()
                {
                    return Err(format!(
                        "排除选区范围无效：[{}, {}) 超出顶层子元素数量 {}",
                        r.start_child_idx,
                        r.end_child_idx_exclusive,
                        infos.len()
                    ));
                }
                if r.start_child_idx < end_child_idx_exclusive
                    && start_child_idx < r.end_child_idx_exclusive
                {
                    return Err("当前版本支持单一连续正文区，多正文区将在后续版本开放".to_string());
                }
                for flag in &mut excluded[r.start_child_idx..r.end_child_idx_exclusive] {
                    *flag = true;
                }
            }
            if slot_hits
                .iter()
                .any(|(idx, _)| *idx < start_child_idx || *idx >= end_child_idx_exclusive)
            {
                return Err("固定区不能包含未选中的正文插槽标记 ({{body}} / od:body)".to_string());
            }
            (
                start_child_idx,
                end_child_idx_exclusive,
                TemplateSlotKind::UserSelectedRange,
                excluded,
                Some(StudioZoneSelection::UserTopLevelRange {
                    start_child_idx,
                    end_child_idx_exclusive,
                    excluded_ranges,
                }),
            )
        }
        SlotExtractionRequest::AutoCompat | SlotExtractionRequest::AutoStrict => {
            if slot_hits.len() > 1 {
                return Err(format!(
                    "模板正文顶层只能存在 1 个正文插槽 ({{{{body}}}} 或 od:body)，当前检测到 {} 个插槽",
                    slot_hits.len()
                ));
            }
            if let Some(&(idx, kind)) = slot_hits.first() {
                (idx, idx + 1, kind, vec![false; infos.len()], None)
            } else {
                let any_non_empty = infos.iter().any(|c| c.has_non_empty_content);
                if mode == SlotExtractionRequest::AutoStrict && any_non_empty {
                    return Err(
                        "未在模板正文顶层检测到 {{body}} 或 od:body 插槽标记；请添加唯一正文插槽，或改用手动选区 / 仅导入样式模式"
                            .to_string(),
                    );
                }
                let bookmark_ref_scan =
                    scan_bookmark_refs_across_stories(extra_stories.iter().copied());
                return Ok(style_only_regions(
                    doc_root_attrs,
                    body_attrs,
                    trailing_sect_pr_xml,
                    bookmark_ref_scan,
                ));
            }
        }
    };

    let native_toc = if kind == TemplateSlotKind::UserSelectedRange {
        super::native_toc::replace_prefix(&mut infos, doc_xml, styles, slot_start, &is_excluded)?
    } else {
        None
    };
    let prefix_out = build_prefix_zone(&infos, slot_start, &is_excluded);
    let slot_ends_with_inline_sect_pr = infos[slot_start..slot_end]
        .last()
        .is_some_and(|c| c.ends_with_inline_sect_pr.is_some());
    let slot_internal_sects: Vec<String> = {
        let mut list: Vec<String> = infos[slot_start..slot_end]
            .iter()
            .flat_map(|c| c.inline_sect_prs.iter().cloned())
            .collect();
        if slot_ends_with_inline_sect_pr {
            list.pop();
        }
        list
    };
    let mut slot_pending_sources = prefix_out.pending_hf_sources.clone();
    slot_pending_sources.extend(slot_internal_sects);
    let suffix_out = build_suffix_zone(
        &infos,
        slot_start,
        slot_end,
        &is_excluded,
        slot_ends_with_inline_sect_pr,
        &prefix_out.pending_hf_sources,
        trailing_sect_pr_xml.clone(),
    );
    let prefix_xml = prefix_out.prefix_xml;
    let suffix_xml = suffix_out.suffix_xml;
    let trailing_sect_pr_xml = suffix_out.trailing_sect_pr_xml;

    // Bookmark pruning must consider every candidate header and footer.
    // Strict TOC validation follows relationship pruning in the sanitizer.
    let candidate_stories = std::iter::once(prefix_xml.as_str())
        .chain(std::iter::once(suffix_xml.as_str()))
        .chain(extra_stories.iter().copied());
    let bookmark_ref_scan = scan_bookmark_refs_across_stories(candidate_stories);
    let prunable_doc_bookmarks = compute_prunable_bookmark_ids_from_pairs(
        infos.iter().flat_map(|c| {
            c.bookmark_starts
                .iter()
                .map(|(id, name)| (id.as_str(), name.as_str()))
        }),
        infos
            .iter()
            .flat_map(|c| c.bookmark_ends.iter().map(String::as_str)),
        &bookmark_ref_scan,
    );

    let (removed_body_bookmarks, surviving_bookmarks) = validate_zone_boundaries(
        &infos,
        slot_start,
        slot_end,
        &is_excluded,
        &prunable_doc_bookmarks,
    )?;

    let slot_section_index = prefix_out.section_count;
    let raw_slot_sect_pr = if slot_ends_with_inline_sect_pr {
        infos[slot_start..slot_end]
            .last()
            .and_then(|c| c.ends_with_inline_sect_pr.clone())
            .unwrap_or_else(|| trailing_sect_pr_xml.clone())
    } else {
        infos[slot_end..]
            .iter()
            .find_map(|c| c.inline_sect_prs.first().cloned())
            .unwrap_or_else(|| trailing_sect_pr_xml.clone())
    };
    let slot_sect_pr_xml = propagate_hf_into_sect_pr(&raw_slot_sect_pr, &slot_pending_sources);

    Ok(ExtractedBodyRegions {
        doc_root_attrs,
        body_attrs,
        prefix_xml,
        suffix_xml,
        slot_sect_pr_xml: slot_sect_pr_xml.clone(),
        trailing_sect_pr_xml: trailing_sect_pr_xml.clone(),
        slot_had_inline_sect_pr: slot_ends_with_inline_sect_pr,
        slot_meta: TemplateSlotMeta {
            kind,
            source_selection,
            native_toc,
            prefix_flow: detect_prefix_flow(
                &infos,
                slot_start,
                &is_excluded,
                prefix_out.effective_last_sect_pr.as_deref(),
                &slot_sect_pr_xml,
            ),
            suffix_flow: detect_suffix_flow(
                &infos,
                slot_start,
                slot_end,
                &is_excluded,
                suffix_out.first_break_sect_pr.as_deref(),
                &trailing_sect_pr_xml,
            ),
            has_prefix: prefix_out.has_prefix,
            has_suffix: suffix_out.has_suffix,
            slot_section_index,
        },
        removed_body_bookmarks,
        surviving_bookmarks,
        prunable_doc_bookmarks,
        bookmark_ref_scan,
    })
}
