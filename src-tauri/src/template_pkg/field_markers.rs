use super::bookmark_prune::attr_local_val;
use crate::common::crypto::sha256_hex;
use crate::common::xml::local_name_str;
use crate::models::{
    DocxHeaderFooterPart, TemplateFieldDef, TemplateFieldDiagnostic, TemplateFieldLocation,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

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
    region_keys: Option<BTreeSet<String>>,
    fields: HashMap<String, FieldAccum>,
    diagnostics: Vec<TemplateFieldDiagnostic>,
    diag_seen: HashSet<(String, String, Option<String>)>,
}

impl ScanRegistry {
    fn capture_keys(&mut self, scan: impl FnOnce(&mut Self)) -> Vec<String> {
        self.region_keys = Some(BTreeSet::new());
        scan(self);
        self.region_keys.take().unwrap().into_iter().collect()
    }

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
        if let Some(keys) = &mut self.region_keys {
            keys.insert(key.clone());
        }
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

pub(super) fn placeholder_key(inner: &str) -> String {
    if is_valid_ascii_field_key(inner) {
        inner.to_string()
    } else {
        deterministic_fallback_key("field", inner)
    }
}

/// Keep display names only for live placeholders. Locations, native property
/// names and AlternateContent coverage always come from the XML being scanned.
pub(super) fn preserve_placeholder_labels(
    fields: &mut [TemplateFieldDef],
    base: &[TemplateFieldDef],
) {
    let labels: HashMap<_, _> = base
        .iter()
        .filter(|f| f.source_kind == "placeholder" && !f.label.trim().is_empty())
        .map(|f| (&f.key, &f.label))
        .collect();
    for field in fields.iter_mut().filter(|f| f.source_kind == "placeholder") {
        if let Some(label) = labels.get(&field.key) {
            field.label.clone_from(label);
        }
    }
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

/// The inventory, editable spans and post-rewrite validation must agree on
/// exactly which characters form a marker, including mixed-width braces.
pub(super) fn marker_spans(
    text: &str,
) -> impl Iterator<Item = (std::ops::Range<usize>, &str, bool)> {
    let mut cursor = 0;
    std::iter::from_fn(move || {
        let (start, inner_start, wide_open) = field_tokens::find_next_brace_open(text, cursor)?;
        let (inner_end, end, wide_close) = field_tokens::find_next_brace_close(text, inner_start)?;
        cursor = end;
        Some((
            start..end,
            text[inner_start..inner_end].trim(),
            wide_open || wide_close,
        ))
    })
}

fn scan_story_xml(xml: &str, part_name: &str, story: ScanStoryKind, reg: &mut ScanRegistry) {
    scan_fragment(xml, part_name, story, reg, &mut Vec::new());
}

fn scan_fragment(
    xml: &str,
    part_name: &str,
    story: ScanStoryKind,
    reg: &mut ScanRegistry,
    fld_frames: &mut Vec<FieldScannerFrame>,
) {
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
                        if let Some(instr) = attr_local_val(e, b"instr") {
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
                            fld_frames,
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
                        if let Some(instr) = attr_local_val(e, b"instr") {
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
                            fld_frames,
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
    let scan = scan_fixed_fields(prefix_xml, suffix_xml, headers, footers);
    (scan.fields, scan.diagnostics)
}

pub(super) fn scan_fixed_fields(
    prefix_xml: &str,
    suffix_xml: &str,
    headers: &BTreeMap<String, String>,
    footers: &BTreeMap<String, String>,
) -> ScannedFields {
    let mut reg = ScanRegistry::default();
    scan_story_xml(prefix_xml, "prefix", ScanStoryKind::Prefix, &mut reg);
    scan_story_xml(suffix_xml, "suffix", ScanStoryKind::Suffix, &mut reg);
    finish_with_headers_and_footers(reg, Vec::new(), headers, footers)
}

pub(super) struct ScannedFields {
    pub child_keys: Vec<Vec<String>>,
    pub header_footer_parts: Vec<DocxHeaderFooterPart>,
    pub fields: Vec<TemplateFieldDef>,
    pub diagnostics: Vec<TemplateFieldDiagnostic>,
}

pub(super) fn scan_source_fields<'a>(
    children: impl Iterator<Item = &'a str>,
    headers: &BTreeMap<String, String>,
    footers: &BTreeMap<String, String>,
) -> ScannedFields {
    let mut reg = ScanRegistry::default();
    // Field instructions and cached results may span several direct body children.
    let mut frames = Vec::new();
    let mut child_keys = Vec::new();
    for xml in children {
        child_keys.push(reg.capture_keys(|reg| {
            scan_fragment(xml, "prefix", ScanStoryKind::Prefix, reg, &mut frames);
        }));
    }
    finish_with_headers_and_footers(reg, child_keys, headers, footers)
}

fn finish_with_headers_and_footers(
    mut reg: ScanRegistry,
    child_keys: Vec<Vec<String>>,
    headers: &BTreeMap<String, String>,
    footers: &BTreeMap<String, String>,
) -> ScannedFields {
    // Keep even empty parts. A reference can survive after its cached text
    // or a dangling hyperlink has been removed by the sanitizer.
    let mut header_footer_parts = Vec::with_capacity(headers.len() + footers.len());
    for (parts, story) in [
        (headers, ScanStoryKind::Header),
        (footers, ScanStoryKind::Footer),
    ] {
        for (path, xml) in parts {
            let field_keys = reg.capture_keys(|reg| scan_story_xml(xml, path, story, reg));
            header_footer_parts.push(DocxHeaderFooterPart {
                part: path.clone(),
                field_keys,
            });
        }
    }
    let (fields, diagnostics) = reg.finalize();
    ScannedFields {
        child_keys,
        header_footer_parts,
        fields,
        diagnostics,
    }
}
