use super::body_regions::BodyChildInfo;
use crate::common::xml::{local_name_bytes, local_name_str};
use crate::models::DocxBookmarkLink;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BookmarkRefScan {
    pub referenced_names_lower: HashSet<String>,
    pub has_uncertain_fields: bool,
}

impl BookmarkRefScan {
    pub fn is_prunable_name(&self, name: &str) -> bool {
        !self.has_uncertain_fields
            && is_ephemeral_bookmark_name(name)
            && !self
                .referenced_names_lower
                .contains(&name.trim().to_ascii_lowercase())
    }
}

pub fn is_ephemeral_bookmark_name(name: &str) -> bool {
    let trimmed = name.trim();
    trimmed.eq_ignore_ascii_case("_goback")
        || trimmed
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("_hlk"))
}

/// Compare bookmark identity after XML entity decoding, including inside
/// discarded regions. An invalid attribute cannot establish an identity.
pub(super) fn bookmark_attr(e: &BytesStart<'_>, key: &[u8]) -> Result<Option<String>, String> {
    let mut decoded = None;
    for attr in e.attributes() {
        let attr = attr.map_err(|e| e.to_string())?;
        if local_name_bytes(attr.key.as_ref()) != key {
            continue;
        }
        if decoded.is_some() {
            return Err("书签属性重名，无法确认目标".into());
        }
        decoded = Some(
            attr.unescape_value()
                .map_err(|e| e.to_string())?
                .into_owned(),
        );
    }
    Ok(decoded)
}

pub fn attr_local_val(e: &BytesStart<'_>, local_target: &[u8]) -> Option<String> {
    for attr in e.attributes().flatten() {
        if local_name_bytes(attr.key.as_ref()) == local_target {
            if let Ok(v) = attr.unescape_value() {
                return Some(v.into_owned());
            }
        }
    }
    None
}

pub fn should_strip_bookmark(
    local: &str,
    e: &BytesStart<'_>,
    prunable_ids: &HashSet<String>,
) -> bool {
    if prunable_ids.is_empty() || (local != "bookmarkStart" && local != "bookmarkEnd") {
        return false;
    }
    let Some(id) = attr_local_val(e, b"id") else {
        return false;
    };
    let trimmed_id = id.trim();
    !trimmed_id.is_empty() && prunable_ids.contains(trimmed_id)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum InstrToken {
    Word(String),
    Switch(char),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FieldPolicy {
    Prune,
    VerifyRetained,
}

fn tokenize_field_instruction(instr: &str, policy: FieldPolicy) -> Result<Vec<InstrToken>, ()> {
    let mut tokens = Vec::new();
    let mut chars = instr.chars().peekable();
    while let Some(&ch) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if ch == '"' {
            chars.next();
            let mut val = String::new();
            let mut closed = false;
            while let Some(c) = chars.next() {
                if c == '\\' {
                    if let Some(&next_c) = chars.peek() {
                        if next_c == '"' || next_c == '\\' {
                            val.push(next_c);
                            chars.next();
                            continue;
                        }
                    }
                }
                if c == '"' {
                    closed = true;
                    break;
                }
                val.push(c);
            }
            if !closed {
                return Err(());
            }
            tokens.push(InstrToken::Word(val));
            continue;
        }
        if ch == '\\' {
            chars.next();
            let Some(&sw) = chars.peek() else {
                return Err(());
            };
            if sw.is_whitespace() {
                return Err(());
            }
            chars.next();
            while let Some(&next_c) = chars.peek() {
                if next_c.is_whitespace() || next_c == '"' || next_c == '\\' {
                    break;
                }
                if policy == FieldPolicy::VerifyRetained {
                    return Err(());
                }
                chars.next();
            }
            tokens.push(InstrToken::Switch(sw.to_ascii_lowercase()));
            continue;
        }
        let mut word = String::new();
        while let Some(&c) = chars.peek() {
            if c.is_whitespace() || c == '\\' || c == '"' {
                break;
            }
            word.push(c);
            chars.next();
        }
        if !word.is_empty() {
            tokens.push(InstrToken::Word(word));
        }
    }
    Ok(tokens)
}

// The prefix reconstruction is allowed to discard exactly one outer field.
// Any other retained instruction needs a known, unambiguous target model.
fn retained_target<'a>(cmd: &str, args: &'a [InstrToken]) -> Result<Option<&'a str>, ()> {
    use InstrToken::{Switch, Word};
    let name = match cmd {
        "REF" | "PAGEREF" => {
            let [Word(name), options @ ..] = args else {
                return Err(());
            };
            let mut flags = options;
            while !flags.is_empty() {
                flags = match flags {
                    [Switch('h' | 'p'), rest @ ..] => rest,
                    [Switch('n' | 'r' | 't' | 'w'), rest @ ..] if cmd == "REF" => rest,
                    [Switch('*'), Word(format), rest @ ..]
                        if format.eq_ignore_ascii_case("MERGEFORMAT")
                            || format.eq_ignore_ascii_case("CHARFORMAT") =>
                    {
                        rest
                    }
                    _ => return Err(()),
                };
            }
            name
        }
        "HYPERLINK" => match args {
            [Switch('l'), Word(name)] => name,
            [Word(url)] if !url.trim().is_empty() && !url.trim().starts_with('#') => {
                return Ok(None)
            }
            _ => return Err(()),
        },
        // A bookmark alone cannot prove a note reference. The shell omits
        // footnotes/endnotes and their marks, even for a surviving bookmark.
        "NOTEREF" | "FOOTREF" => return Err(()),
        // These commands consume properties or counters, never bookmark names.
        "PAGE" | "NUMPAGES" | "SECTION" | "SECTIONPAGES" | "TITLE" | "SUBJECT" | "AUTHOR"
        | "KEYWORDS" | "COMMENTS" | "DOCPROPERTY" | "FILENAME" | "FILESIZE" | "DATE" | "TIME"
        | "CREATEDATE" | "SAVEDATE" | "PRINTDATE" | "LASTSAVEDBY" | "NUMCHARS" | "NUMWORDS"
        | "REVNUM" | "EDITTIME" => return Ok(None),
        // This includes bare bookmark references, formulas and fields with
        // optional scoped references (SEQ, TOA, INDEX, etc.).
        _ => return Err(()),
    };
    if name.is_empty()
        || name.chars().count() > 40
        || !name.chars().all(|c| c == '_' || c.is_alphanumeric())
    {
        return Err(());
    }
    Ok(Some(name))
}

fn inspect_field_instruction_into_scan(
    instr: &str,
    scan: &mut BookmarkRefScan,
    policy: FieldPolicy,
) {
    let trimmed = instr.trim();
    if trimmed.is_empty() && policy == FieldPolicy::Prune {
        return;
    }
    let Ok(tokens) = tokenize_field_instruction(trimmed, policy) else {
        scan.has_uncertain_fields = true;
        return;
    };
    let Some(InstrToken::Word(cmd)) = tokens.first() else {
        scan.has_uncertain_fields = true;
        return;
    };
    let cmd_upper = cmd.to_ascii_uppercase();
    if policy == FieldPolicy::VerifyRetained {
        match retained_target(&cmd_upper, &tokens[1..]) {
            Ok(Some(name)) => {
                scan.referenced_names_lower
                    .insert(name.to_ascii_lowercase());
            }
            Ok(None) => {}
            Err(()) => scan.has_uncertain_fields = true,
        }
        return;
    }
    if cmd_upper == "REF" || cmd_upper == "PAGEREF" {
        let target = tokens.iter().skip(1).find_map(|tok| match tok {
            InstrToken::Word(w) => {
                let t = w.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(t)
                }
            }
            InstrToken::Switch(_) => None,
        });
        match target {
            Some(name) => {
                scan.referenced_names_lower
                    .insert(name.to_ascii_lowercase());
            }
            None => {
                scan.has_uncertain_fields = true;
            }
        }
        return;
    }
    if cmd_upper == "HYPERLINK" {
        let mut idx = 1usize;
        while idx < tokens.len() {
            if tokens[idx] == InstrToken::Switch('l') {
                match tokens.get(idx + 1) {
                    Some(InstrToken::Word(name)) if !name.trim().is_empty() => {
                        scan.referenced_names_lower
                            .insert(name.trim().to_ascii_lowercase());
                    }
                    _ => {
                        scan.has_uncertain_fields = true;
                    }
                }
                break;
            }
            idx += 1;
        }
    }
}

struct ComplexFieldFrame {
    in_instr: bool,
    instr: String,
}

fn handle_bookmark_ref_element(
    local: &str,
    e: &BytesStart<'_>,
    scan: &mut BookmarkRefScan,
    fld_stack: &mut Vec<ComplexFieldFrame>,
    in_instr_text: &mut bool,
    policy: FieldPolicy,
) {
    if policy == FieldPolicy::VerifyRetained {
        let key: &[u8] = match local {
            "fldSimple" => b"instr",
            "fldChar" => b"fldCharType",
            "hyperlink" => b"anchor",
            _ => b"",
        };
        if !key.is_empty() && bookmark_attr(e, key).is_err() {
            scan.has_uncertain_fields = true;
            return;
        }
    }
    match local {
        "hyperlink" => {
            if let Some(anchor) = attr_local_val(e, b"anchor") {
                let t = anchor.trim();
                if !t.is_empty() {
                    scan.referenced_names_lower.insert(t.to_ascii_lowercase());
                } else if policy == FieldPolicy::VerifyRetained {
                    scan.has_uncertain_fields = true;
                }
            }
        }
        "fldSimple" => {
            if policy == FieldPolicy::VerifyRetained && !fld_stack.is_empty() {
                scan.has_uncertain_fields = true;
            }
            // The quoted bookmark argument may be XML-escaped in an attribute.
            if let Some(instr) = attr_local_val(e, b"instr") {
                inspect_field_instruction_into_scan(&instr, scan, policy);
            } else {
                scan.has_uncertain_fields = true;
            }
        }
        "fldChar" => {
            let ftype = attr_local_val(e, b"fldCharType")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            match ftype.as_str() {
                "begin" => {
                    if !fld_stack.is_empty() {
                        scan.has_uncertain_fields = true;
                    }
                    fld_stack.push(ComplexFieldFrame {
                        in_instr: true,
                        instr: String::new(),
                    });
                }
                "separate" => {
                    if let Some(top) = fld_stack.last_mut() {
                        if policy == FieldPolicy::VerifyRetained && !top.in_instr {
                            scan.has_uncertain_fields = true;
                        }
                        top.in_instr = false;
                    } else {
                        scan.has_uncertain_fields = true;
                    }
                }
                "end" => {
                    if let Some(frame) = fld_stack.pop() {
                        inspect_field_instruction_into_scan(&frame.instr, scan, policy);
                    } else {
                        scan.has_uncertain_fields = true;
                    }
                }
                _ => {
                    scan.has_uncertain_fields = true;
                }
            }
        }
        "instrText" => {
            if policy == FieldPolicy::VerifyRetained && fld_stack.last().is_none_or(|f| !f.in_instr)
            {
                scan.has_uncertain_fields = true;
            }
            *in_instr_text = true;
        }
        _ => {}
    }
}

pub fn scan_bookmark_refs_in_xml(xml: &str, scan: &mut BookmarkRefScan) {
    let mut stack = Vec::new();
    scan_bookmark_fragment(xml, scan, &mut stack, FieldPolicy::Prune);
    finish_bookmark_story(scan, &mut stack, FieldPolicy::Prune);
}

fn scan_bookmark_fragment(
    xml: &str,
    scan: &mut BookmarkRefScan,
    fld_stack: &mut Vec<ComplexFieldFrame>,
    policy: FieldPolicy,
) {
    if xml.trim().is_empty() {
        return;
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_instr_text = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                handle_bookmark_ref_element(&local, e, scan, fld_stack, &mut in_instr_text, policy);
            }
            Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                let mut dummy_instr = false;
                handle_bookmark_ref_element(&local, e, scan, fld_stack, &mut dummy_instr, policy);
            }
            Ok(Event::End(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"instrText" {
                    in_instr_text = false;
                }
            }
            Ok(Event::Text(ref t)) => {
                if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                    if let Ok(decoded) = t.unescape() {
                        if let Some(top) = fld_stack.last_mut() {
                            top.instr.push_str(&decoded);
                        }
                    } else {
                        scan.has_uncertain_fields = true;
                    }
                }
            }
            Ok(Event::CData(ref c)) => {
                if in_instr_text && fld_stack.last().is_some_and(|f| f.in_instr) {
                    if let Some(top) = fld_stack.last_mut() {
                        top.instr.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Err(_) => {
                scan.has_uncertain_fields = true;
                break;
            }
            _ => {}
        }
        buf.clear();
    }
}

fn finish_bookmark_story(
    scan: &mut BookmarkRefScan,
    fld_stack: &mut Vec<ComplexFieldFrame>,
    policy: FieldPolicy,
) {
    if !fld_stack.is_empty() {
        scan.has_uncertain_fields = true;
        while let Some(frame) = fld_stack.pop() {
            inspect_field_instruction_into_scan(&frame.instr, scan, policy);
        }
    }
}

pub fn scan_bookmark_refs_across_stories<'a, I>(stories: I) -> BookmarkRefScan
where
    I: IntoIterator<Item = &'a str>,
{
    let mut scan = BookmarkRefScan::default();
    for story_xml in stories {
        scan_bookmark_refs_in_xml(story_xml, &mut scan);
    }
    scan
}

pub(super) fn scan_retained_refs<'a>(
    stories: impl IntoIterator<Item = &'a str>,
) -> BookmarkRefScan {
    let mut scan = BookmarkRefScan::default();
    for story in stories {
        let mut stack = Vec::new();
        scan_bookmark_fragment(story, &mut scan, &mut stack, FieldPolicy::VerifyRetained);
        finish_bookmark_story(&mut scan, &mut stack, FieldPolicy::VerifyRetained);
    }
    scan
}

pub(super) fn scan_source_bookmarks<'a>(
    infos: &[BodyChildInfo],
    other_stories: impl Iterator<Item = (&'a String, &'a String)>,
) -> (BookmarkRefScan, Vec<DocxBookmarkLink>) {
    let mut targets = HashMap::new();
    for (idx, info) in infos.iter().enumerate() {
        for (_, name) in &info.bookmark_starts {
            // Word resolves repeated bookmark names to the first definition.
            targets
                .entry(name.trim().to_ascii_lowercase())
                .or_insert((idx, name));
        }
    }
    let mut links = Vec::new();
    let mut all = BookmarkRefScan::default();
    let mut merge = |source_child_idx, source_part: Option<&str>, refs: BookmarkRefScan| {
        for key in &refs.referenced_names_lower {
            if let Some(&(target_child_idx, name)) = targets.get(key) {
                links.push(DocxBookmarkLink {
                    name: name.clone(),
                    source_child_idx,
                    source_part: source_part.map(str::to_string),
                    target_child_idx,
                });
            }
        }
        all.has_uncertain_fields |= refs.has_uncertain_fields;
        all.referenced_names_lower
            .extend(refs.referenced_names_lower);
    };
    for (path, xml) in other_stories {
        let mut refs = BookmarkRefScan::default();
        scan_bookmark_refs_in_xml(xml, &mut refs);
        merge(None, Some(path), refs);
    }
    // Read the body as one story. A complex reference is complete at its end
    // marker and no legal cut can separate it from its instruction.
    let mut stack = Vec::new();
    for (idx, info) in infos.iter().enumerate() {
        let mut refs = BookmarkRefScan::default();
        scan_bookmark_fragment(&info.raw_xml, &mut refs, &mut stack, FieldPolicy::Prune);
        if idx + 1 == infos.len() {
            finish_bookmark_story(&mut refs, &mut stack, FieldPolicy::Prune);
        }
        merge(Some(idx), None, refs);
    }
    links.sort_unstable_by(|a, b| {
        (
            a.source_child_idx,
            &a.source_part,
            a.target_child_idx,
            &a.name,
        )
            .cmp(&(
                b.source_child_idx,
                &b.source_part,
                b.target_child_idx,
                &b.name,
            ))
    });
    (all, links)
}

pub fn compute_prunable_bookmark_ids_from_pairs<'a, IStarts, IEnds>(
    starts: IStarts,
    ends: IEnds,
    scan: &BookmarkRefScan,
) -> HashSet<String>
where
    IStarts: IntoIterator<Item = (&'a str, &'a str)>,
    IEnds: IntoIterator<Item = &'a str>,
{
    if scan.has_uncertain_fields {
        return HashSet::new();
    }
    let mut starts_by_id: HashMap<&'a str, Vec<&'a str>> = HashMap::new();
    for (id, name) in starts {
        starts_by_id.entry(id.trim()).or_default().push(name);
    }
    let mut end_counts: HashMap<&'a str, usize> = HashMap::new();
    for id in ends {
        *end_counts.entry(id.trim()).or_insert(0) += 1;
    }

    let mut prunable = HashSet::new();
    for (id, names) in starts_by_id {
        if id.is_empty() || names.len() != 1 {
            continue;
        }
        if end_counts.get(id).copied().unwrap_or(0) != 1 {
            continue;
        }
        if scan.is_prunable_name(names[0]) {
            prunable.insert(id.to_string());
        }
    }
    prunable
}

pub fn compute_prunable_bookmark_ids_for_xml(xml: &str, scan: &BookmarkRefScan) -> HashSet<String> {
    if scan.has_uncertain_fields || xml.trim().is_empty() {
        return HashSet::new();
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut starts: Vec<(String, String)> = Vec::new();
    let mut ends: Vec<String> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                match local_name_bytes(e.name().as_ref()) {
                    b"bookmarkStart" => {
                        let id = attr_local_val(e, b"id").unwrap_or_default();
                        let name = attr_local_val(e, b"name").unwrap_or_default();
                        starts.push((id, name));
                    }
                    b"bookmarkEnd" => {
                        let id = attr_local_val(e, b"id").unwrap_or_default();
                        ends.push(id);
                    }
                    _ => {}
                }
            }
            Err(_) => return HashSet::new(),
            _ => {}
        }
        buf.clear();
    }

    compute_prunable_bookmark_ids_from_pairs(
        starts.iter().map(|(id, name)| (id.as_str(), name.as_str())),
        ends.iter().map(String::as_str),
        scan,
    )
}
