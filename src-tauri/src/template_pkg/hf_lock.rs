use super::super::SanitizedDotxShell;
use crate::common::xml::{attr_val, local_name_str};
use crate::models::TemplateHeaderFooterLockInfo;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default)]
pub(crate) struct HfLockInspection {
    pub(crate) info: TemplateHeaderFooterLockInfo,
    pub(crate) part_reasons: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AltWrapperKind {
    Drawing,
    Pict,
    Shape,
}

impl AltWrapperKind {
    fn lock_reason(self) -> &'static str {
        match self {
            Self::Drawing => "页眉页脚包含浮图/绘图对象",
            Self::Pict | Self::Shape => "页眉页脚包含 VML 图形/艺术字",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct AltWrapperFrame {
    kind: AltWrapperKind,
    has_txbx: bool,
}

#[derive(Debug, Clone, Default)]
struct AltContentBranchTracker {
    has_choice: bool,
    has_fallback: bool,
    in_choice: bool,
    in_fallback: bool,
    in_p: bool,
    cur_p_text: String,
    choice_paras: Vec<String>,
    fallback_paras: Vec<String>,
    wrapper_stack: Vec<AltWrapperFrame>,
}

#[derive(Default)]
struct LockScanState {
    reasons: Vec<String>,
    alt_stack: Vec<AltContentBranchTracker>,
    txbx_depth: usize,
    fld_depth: usize,
    in_fld_collect: bool,
    cur_fld_instr: String,
    in_instr_text: bool,
}

fn push_unique_reason(list: &mut Vec<String>, reason: &str) {
    if !list.iter().any(|item| item == reason) {
        list.push(reason.to_string());
    }
}

fn flush_alt_wrapper_frames(alt: &mut AltContentBranchTracker, reasons: &mut Vec<String>) {
    while let Some(frame) = alt.wrapper_stack.pop() {
        if !frame.has_txbx {
            push_unique_reason(reasons, frame.kind.lock_reason());
        }
    }
}

fn is_allowed_simple_hf_field(instr: &str) -> bool {
    let trimmed = instr.trim();
    if trimmed.is_empty() {
        return true;
    }
    let keyword = trimmed
        .split(|ch: char| ch.is_whitespace() || ch == '\\')
        .find(|part| !part.is_empty())
        .unwrap_or("")
        .to_ascii_uppercase();
    keyword.is_empty() || matches!(keyword.as_str(), "PAGE" | "NUMPAGES")
}

fn record_open_hf_element(st: &mut LockScanState, e: &BytesStart<'_>, is_start: bool) {
    let local = local_name_str(e.name().as_ref());
    match local.as_str() {
        "drawing" | "pict" | "shape" => {
            let kind = match local.as_str() {
                "drawing" => AltWrapperKind::Drawing,
                "pict" => AltWrapperKind::Pict,
                _ => AltWrapperKind::Shape,
            };
            // Paired mc:AlternateContent textboxes wrap wps:txbx in <w:drawing> and v:textbox in
            // <w:pict><v:shape>; defer locking inside Choice/Fallback unless no txbxContent appears
            // or a wrapper is nested inside an active textbox.
            if is_start && st.txbx_depth == 0 {
                if let Some(alt) = st
                    .alt_stack
                    .last_mut()
                    .filter(|alt| alt.in_choice || alt.in_fallback)
                {
                    alt.wrapper_stack.push(AltWrapperFrame {
                        kind,
                        has_txbx: false,
                    });
                } else {
                    push_unique_reason(&mut st.reasons, kind.lock_reason());
                }
            } else {
                push_unique_reason(&mut st.reasons, kind.lock_reason());
            }
        }
        "pic" => push_unique_reason(&mut st.reasons, "页眉页脚包含浮图/绘图对象"),
        "imagedata" | "textpath" | "group" => {
            push_unique_reason(&mut st.reasons, "页眉页脚包含 VML 图形/艺术字");
        }
        "tbl" => push_unique_reason(&mut st.reasons, "页眉页脚包含复杂表格"),
        "txbxContent" => {
            if is_start {
                st.txbx_depth += 1;
            }
            if let Some(alt) = st
                .alt_stack
                .last_mut()
                .filter(|alt| alt.in_choice || alt.in_fallback)
            {
                if is_start {
                    for frame in &mut alt.wrapper_stack {
                        frame.has_txbx = true;
                    }
                } else {
                    push_unique_reason(&mut st.reasons, "页眉页脚包含独立文本框");
                }
            } else {
                push_unique_reason(&mut st.reasons, "页眉页脚包含独立文本框");
            }
        }
        "AlternateContent" => {
            if is_start {
                st.alt_stack.push(AltContentBranchTracker::default());
            } else {
                push_unique_reason(&mut st.reasons, "页眉页脚包含未配对 AlternateContent");
            }
        }
        "Choice" => {
            if let Some(alt) = st.alt_stack.last_mut() {
                alt.has_choice = true;
                if is_start {
                    alt.in_choice = true;
                    alt.in_fallback = false;
                }
            }
        }
        "Fallback" => {
            if let Some(alt) = st.alt_stack.last_mut() {
                alt.has_fallback = true;
                if is_start {
                    alt.in_fallback = true;
                    alt.in_choice = false;
                }
            }
        }
        "p" if is_start => {
            if let Some(alt) = st.alt_stack.last_mut() {
                if alt.in_choice || alt.in_fallback {
                    alt.in_p = true;
                    alt.cur_p_text.clear();
                }
            }
        }
        "fldSimple" => {
            if let Some(instr) = attr_val(e, "w:instr") {
                if !is_allowed_simple_hf_field(&instr) {
                    push_unique_reason(&mut st.reasons, "页眉页脚包含非页码动态域");
                }
            }
        }
        "instrText" if is_start && st.in_fld_collect => {
            st.in_instr_text = true;
        }
        "fldChar" => match attr_val(e, "w:fldCharType").as_deref() {
            Some("begin") => {
                st.fld_depth += 1;
                if st.fld_depth == 1 {
                    st.in_fld_collect = true;
                    st.cur_fld_instr.clear();
                }
            }
            Some("separate") => {
                if st.fld_depth == 1 && st.in_fld_collect {
                    st.in_fld_collect = false;
                    if !is_allowed_simple_hf_field(&st.cur_fld_instr) {
                        push_unique_reason(&mut st.reasons, "页眉页脚包含非页码动态域");
                    }
                    st.cur_fld_instr.clear();
                }
            }
            Some("end") => {
                if st.fld_depth == 1 && st.in_fld_collect {
                    st.in_fld_collect = false;
                    if !is_allowed_simple_hf_field(&st.cur_fld_instr) {
                        push_unique_reason(&mut st.reasons, "页眉页脚包含非页码动态域");
                    }
                    st.cur_fld_instr.clear();
                }
                st.fld_depth = st.fld_depth.saturating_sub(1);
            }
            _ => {}
        },
        _ => {}
    }
}

pub(super) fn inspect_hf_part_lock_reasons(part_xml: &str) -> Vec<String> {
    let mut st = LockScanState::default();
    let mut reader = Reader::from_str(part_xml);
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) => record_open_hf_element(&mut st, e, true),
            Ok(Event::Empty(ref e)) => record_open_hf_element(&mut st, e, false),
            Ok(Event::Text(ref t)) => {
                let s = t
                    .unescape()
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| String::from_utf8_lossy(t.as_ref()).into_owned());
                if st.in_instr_text && st.in_fld_collect {
                    st.cur_fld_instr.push_str(&s);
                }
                if let Some(alt) = st.alt_stack.last_mut() {
                    if alt.in_p && (alt.in_choice || alt.in_fallback) {
                        alt.cur_p_text.push_str(&s);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "instrText" => st.in_instr_text = false,
                    "txbxContent" => st.txbx_depth = st.txbx_depth.saturating_sub(1),
                    "drawing" | "pict" | "shape" => {
                        let expected_kind = match local.as_str() {
                            "drawing" => AltWrapperKind::Drawing,
                            "pict" => AltWrapperKind::Pict,
                            _ => AltWrapperKind::Shape,
                        };
                        if let Some(alt) = st
                            .alt_stack
                            .last_mut()
                            .filter(|alt| alt.in_choice || alt.in_fallback)
                        {
                            if let Some(pos) = alt
                                .wrapper_stack
                                .iter()
                                .rposition(|f| f.kind == expected_kind)
                            {
                                let frame = alt.wrapper_stack.remove(pos);
                                if !frame.has_txbx {
                                    push_unique_reason(&mut st.reasons, frame.kind.lock_reason());
                                }
                            }
                        }
                    }
                    "p" => {
                        if let Some(alt) = st.alt_stack.last_mut() {
                            if alt.in_p {
                                let text = alt.cur_p_text.trim().to_string();
                                if alt.in_choice {
                                    alt.choice_paras.push(text);
                                } else if alt.in_fallback {
                                    alt.fallback_paras.push(text);
                                }
                                alt.in_p = false;
                                alt.cur_p_text.clear();
                            }
                        }
                    }
                    "Choice" => {
                        if let Some(alt) = st.alt_stack.last_mut() {
                            flush_alt_wrapper_frames(alt, &mut st.reasons);
                            alt.in_choice = false;
                        }
                    }
                    "Fallback" => {
                        if let Some(alt) = st.alt_stack.last_mut() {
                            flush_alt_wrapper_frames(alt, &mut st.reasons);
                            alt.in_fallback = false;
                        }
                    }
                    "AlternateContent" => {
                        if let Some(mut alt) = st.alt_stack.pop() {
                            flush_alt_wrapper_frames(&mut alt, &mut st.reasons);
                            if !alt.has_choice
                                || !alt.has_fallback
                                || alt.choice_paras != alt.fallback_paras
                            {
                                push_unique_reason(
                                    &mut st.reasons,
                                    "页眉页脚包含未配对 AlternateContent",
                                );
                            }
                        }
                    }
                    _ => {}
                }
            }
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    while let Some(mut alt) = st.alt_stack.pop() {
        flush_alt_wrapper_frames(&mut alt, &mut st.reasons);
    }

    st.reasons
}

pub(crate) fn inspect_hf_field_rewrite_lock_detailed(
    shell: &SanitizedDotxShell,
) -> HfLockInspection {
    let mut locked_parts = Vec::new();
    let mut all_reasons = Vec::new();
    let mut part_reasons = BTreeMap::new();

    for (part, xml) in shell.headers.iter().chain(shell.footers.iter()) {
        let reasons = inspect_hf_part_lock_reasons(xml);
        if !reasons.is_empty() {
            locked_parts.push(part.clone());
            for reason in &reasons {
                push_unique_reason(&mut all_reasons, reason);
            }
            part_reasons.insert(part.clone(), reasons);
        }
    }

    locked_parts.sort();

    HfLockInspection {
        info: TemplateHeaderFooterLockInfo {
            locked: !locked_parts.is_empty(),
            locked_parts,
            reasons: all_reasons,
        },
        part_reasons,
    }
}

pub fn inspect_hf_field_rewrite_lock(shell: &SanitizedDotxShell) -> TemplateHeaderFooterLockInfo {
    inspect_hf_field_rewrite_lock_detailed(shell).info
}
