use crate::common::crypto::sha256_hex;
use crate::common::xml::{attr_val, local_name_str};
use crate::models::{TemplateFieldDef, TemplateFieldDiagnostic, TemplateFieldLocation};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanStoryKind {
    Prefix,
    Suffix,
    Header,
    Footer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AltBranch {
    Choice,
    Fallback,
}

struct AltScope {
    choice_tokens: HashMap<String, String>,
    fallback_tokens: HashMap<String, String>,
}

impl AltScope {
    fn new() -> Self {
        Self {
            choice_tokens: HashMap::new(),
            fallback_tokens: HashMap::new(),
        }
    }
}

struct FieldScannerFrame {
    instr: String,
    seen_separate: bool,
}

struct FieldAccum {
    def: TemplateFieldDef,
    locations_set: HashSet<TemplateFieldLocation>,
    covered_in_alt: bool,
    uncovered_in_alt: bool,
}

#[derive(Default)]
struct ScanRegistry {
    order: Vec<String>,
    fields: HashMap<String, FieldAccum>,
    diagnostics: Vec<TemplateFieldDiagnostic>,
    diag_seen: HashSet<(String, String, Option<String>)>,
}

impl ScanRegistry {
    fn push_diag(
        &mut self,
        code: &str,
        severity: &str,
        message: String,
        part: &str,
        raw_token: Option<String>,
    ) {
        let key = (code.to_string(), part.to_string(), raw_token.clone());
        if self.diag_seen.insert(key) {
            self.diagnostics.push(TemplateFieldDiagnostic {
                severity: severity.to_string(),
                code: code.to_string(),
                message,
                part: Some(part.to_string()),
                raw_token,
            });
        }
    }

    fn record_field(
        &mut self,
        key: String,
        label: String,
        source_kind: &str,
        required: bool,
        location: TemplateFieldLocation,
    ) -> String {
        let entry = self.fields.entry(key.clone()).or_insert_with(|| {
            self.order.push(key.clone());
            FieldAccum {
                def: TemplateFieldDef {
                    key: key.clone(),
                    label,
                    source_kind: source_kind.to_string(),
                    locations: Vec::new(),
                    required,
                    has_fallback_coverage: None,
                },
                locations_set: HashSet::new(),
                covered_in_alt: false,
                uncovered_in_alt: false,
            }
        });

        if source_kind == "placeholder" && entry.def.source_kind != "placeholder" {
            entry.def.source_kind = "placeholder".to_string();
        }
        if required {
            entry.def.required = true;
        }
        if entry.locations_set.insert(location) {
            entry.def.locations.push(location);
        }
        key
    }

    fn finalize(mut self) -> (Vec<TemplateFieldDef>, Vec<TemplateFieldDiagnostic>) {
        let mut out = Vec::with_capacity(self.order.len());
        for k in self.order {
            if let Some(mut acc) = self.fields.remove(&k) {
                acc.def.locations.sort();
                acc.def.has_fallback_coverage = if acc.uncovered_in_alt {
                    Some(false)
                } else if acc.covered_in_alt {
                    Some(true)
                } else {
                    None
                };
                out.push(acc.def);
            }
        }
        (out, self.diagnostics)
    }
}

pub fn is_valid_ascii_field_key(s: &str) -> bool {
    let mut bytes = s.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

fn deterministic_fallback_key(prefix: &str, raw: &str) -> String {
    let hex = sha256_hex(format!("onedoc:field_key:v1:{raw}").as_bytes());
    format!("{prefix}_{}", &hex[..8])
}

fn is_onedoc_internal_prop(name: &str) -> bool {
    matches!(name, "onedocTemplateId" | "shellHash" | "onedocMetaVersion")
}

fn current_location(
    story: ScanStoryKind,
    tc_depth: usize,
    txbx_depth: usize,
    branch_stack: &[AltBranch],
    pict_depth: usize,
) -> TemplateFieldLocation {
    if txbx_depth > 0 {
        return match branch_stack.last() {
            Some(AltBranch::Fallback) => TemplateFieldLocation::TextboxFallback,
            Some(AltBranch::Choice) => TemplateFieldLocation::TextboxChoice,
            None => {
                if pict_depth > 0 {
                    TemplateFieldLocation::TextboxFallback
                } else {
                    TemplateFieldLocation::TextboxChoice
                }
            }
        };
    }
    match story {
        ScanStoryKind::Prefix => {
            if tc_depth > 0 {
                TemplateFieldLocation::PrefixTable
            } else {
                TemplateFieldLocation::PrefixBody
            }
        }
        ScanStoryKind::Suffix => {
            if tc_depth > 0 {
                TemplateFieldLocation::SuffixTable
            } else {
                TemplateFieldLocation::SuffixBody
            }
        }
        ScanStoryKind::Header => TemplateFieldLocation::Header,
        ScanStoryKind::Footer => TemplateFieldLocation::Footer,
    }
}

#[path = "field_tokens.rs"]
mod field_tokens;
use field_tokens::{
    close_alt_scope, handle_fld_char_event, process_native_field_instr, scan_flushed_text,
};

fn scan_story_xml(xml: &str, part_name: &str, story: ScanStoryKind, reg: &mut ScanRegistry) {
    if xml.is_empty() {
        return;
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut para_stack: Vec<String> = Vec::new();
    let mut tc_depth = 0usize;
    let mut txbx_depth = 0usize;
    let mut pict_depth = 0usize;
    let mut fld_simple_depth = 0usize;
    let mut fld_frames: Vec<FieldScannerFrame> = Vec::new();
    let mut alt_stack: Vec<AltScope> = Vec::new();
    let mut branch_stack: Vec<AltBranch> = Vec::new();
    let mut in_t = false;
    let mut in_instr_text = false;

    let flush_top = |para_stack: &mut Vec<String>,
                     tc_depth: usize,
                     txbx_depth: usize,
                     pict_depth: usize,
                     alt_stack: &mut Vec<AltScope>,
                     branch_stack: &[AltBranch],
                     reg: &mut ScanRegistry| {
        if let Some(top) = para_stack.last_mut() {
            if !top.is_empty() {
                let text = std::mem::take(top);
                let loc = current_location(story, tc_depth, txbx_depth, branch_stack, pict_depth);
                scan_flushed_text(&text, part_name, loc, reg, alt_stack, branch_stack);
            }
        }
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "p" => para_stack.push(String::new()),
                    "t" => in_t = true,
                    "instrText" => in_instr_text = true,
                    "tc" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        tc_depth += 1;
                    }
                    "txbxContent" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        txbx_depth += 1;
                    }
                    "pict" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        pict_depth += 1;
                    }
                    "AlternateContent" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        alt_stack.push(AltScope::new());
                    }
                    "Choice" if !alt_stack.is_empty() => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        branch_stack.push(AltBranch::Choice);
                    }
                    "Fallback" if !alt_stack.is_empty() => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        branch_stack.push(AltBranch::Fallback);
                    }
                    "hyperlink" | "sdt" | "sdtContent" | "tbl" | "drawing" | "object" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                    }
                    "fldSimple" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        fld_simple_depth += 1;
                        if let Some(instr) = attr_val(e, "w:instr") {
                            let loc = current_location(
                                story,
                                tc_depth,
                                txbx_depth,
                                &branch_stack,
                                pict_depth,
                            );
                            process_native_field_instr(
                                &instr,
                                part_name,
                                loc,
                                reg,
                                &mut alt_stack,
                                &branch_stack,
                            );
                        }
                    }
                    "fldChar" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        let loc = current_location(
                            story,
                            tc_depth,
                            txbx_depth,
                            &branch_stack,
                            pict_depth,
                        );
                        handle_fld_char_event(
                            e,
                            part_name,
                            loc,
                            &mut fld_frames,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "br" | "cr" | "tab" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                    }
                    "fldSimple" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        if let Some(instr) = attr_val(e, "w:instr") {
                            let loc = current_location(
                                story,
                                tc_depth,
                                txbx_depth,
                                &branch_stack,
                                pict_depth,
                            );
                            process_native_field_instr(
                                &instr,
                                part_name,
                                loc,
                                reg,
                                &mut alt_stack,
                                &branch_stack,
                            );
                        }
                    }
                    "fldChar" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        let loc = current_location(
                            story,
                            tc_depth,
                            txbx_depth,
                            &branch_stack,
                            pict_depth,
                        );
                        handle_fld_char_event(
                            e,
                            part_name,
                            loc,
                            &mut fld_frames,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref t)) => {
                if let Ok(decoded) = t.unescape() {
                    if in_instr_text {
                        if let Some(top) = fld_frames.last_mut() {
                            if !top.seen_separate {
                                top.instr.push_str(&decoded);
                            }
                        }
                    } else if in_t && fld_simple_depth == 0 && fld_frames.is_empty() {
                        if let Some(buf_str) = para_stack.last_mut() {
                            buf_str.push_str(&decoded);
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                match local.as_str() {
                    "t" => in_t = false,
                    "instrText" => in_instr_text = false,
                    "p" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        para_stack.pop();
                    }
                    "tc" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        tc_depth = tc_depth.saturating_sub(1);
                    }
                    "txbxContent" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        txbx_depth = txbx_depth.saturating_sub(1);
                    }
                    "pict" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        pict_depth = pict_depth.saturating_sub(1);
                    }
                    "Choice" | "Fallback" if !branch_stack.is_empty() => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        branch_stack.pop();
                    }
                    "AlternateContent" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        if let Some(scope) = alt_stack.pop() {
                            close_alt_scope(scope, part_name, reg);
                        }
                    }
                    "hyperlink" | "sdt" | "sdtContent" | "tbl" | "drawing" | "object" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                    }
                    "fldSimple" => {
                        flush_top(
                            &mut para_stack,
                            tc_depth,
                            txbx_depth,
                            pict_depth,
                            &mut alt_stack,
                            &branch_stack,
                            reg,
                        );
                        fld_simple_depth = fld_simple_depth.saturating_sub(1);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        buf.clear();
    }
}

pub fn scan_template_fields(
    prefix_xml: &str,
    suffix_xml: &str,
    headers: &BTreeMap<String, String>,
    footers: &BTreeMap<String, String>,
) -> (Vec<TemplateFieldDef>, Vec<TemplateFieldDiagnostic>) {
    let mut reg = ScanRegistry::default();
    scan_story_xml(prefix_xml, "prefix", ScanStoryKind::Prefix, &mut reg);
    scan_story_xml(suffix_xml, "suffix", ScanStoryKind::Suffix, &mut reg);
    for (path, xml) in headers {
        scan_story_xml(xml, path, ScanStoryKind::Header, &mut reg);
    }
    for (path, xml) in footers {
        scan_story_xml(xml, path, ScanStoryKind::Footer, &mut reg);
    }
    reg.finalize()
}
