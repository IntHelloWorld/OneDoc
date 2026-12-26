use super::numerals::{
    format_heading_number_by_pattern, get_pattern_for_level, is_heading_level_managed,
};
use super::parser::{split_heading_num_prefix, strip_auto_numbering_prefix};
use super::unnumbered::{matches_configured_unnumbered_title, UnnumberedMatch};
use super::{ComputedHeadingDisplay, HeadingRenumberChange};
use crate::models::{
    slice_heading_runs, DocBlock, DocDocument, HeadingNumbering, MultiBodyPolicy, TextRun,
};
use std::collections::BTreeMap;

#[derive(Debug, Clone)]
pub(super) struct HeadingPlanEntry {
    pub block_id: String,
    pub level: u8,
    pub raw_text: String,
    pub raw_num_prefix: Option<String>,
    pub raw_numbered: Option<bool>,
    pub managed: bool,
    pub should_number: bool,
    pub clean_text: String,
    pub actual_prefix: String,
    pub expected_prefix: String,
    pub counters: Option<[u32; 4]>,
}

/// Single deterministic multi-level heading numbering state machine shared by
/// `compute_heading_display`, `renumber_document_headings`, and `check_heading_numbering_compliance`.
pub(super) fn compute_heading_numbering_plan(
    blocks: &[DocBlock],
    numbering: &HeadingNumbering,
) -> Vec<HeadingPlanEntry> {
    let mut counters: [u32; 4] = [0, 0, 0, 0];
    let mut in_unnumbered_h1 = false;
    let mut plan = Vec::new();

    for block in blocks {
        let DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            numbered,
            ..
        } = block
        else {
            continue;
        };

        let lvl = (*level).clamp(1, 4);
        let level_pattern = get_pattern_for_level(lvl, numbering).trim();
        let managed = !level_pattern.is_empty();

        let mut actual_prefix = num_prefix.clone().unwrap_or_default();
        let mut clean_text = text.clone();
        if actual_prefix.is_empty() && *numbered != Some(false) {
            if numbering.enabled {
                let stripped = strip_auto_numbering_prefix(text, lvl, numbering, true);
                if stripped.stripped {
                    if let Some(p) = stripped.prefix {
                        if !p.is_empty() {
                            actual_prefix = p;
                            clean_text = stripped.text;
                        }
                    }
                }
            } else {
                let split = split_heading_num_prefix(text, lvl, numbering);
                if split.matched {
                    actual_prefix = split.num_prefix;
                    clean_text = split.text;
                }
            }
        }

        let trimmed_clean = clean_text.trim();
        let unnumbered_match = if lvl == 1 {
            matches_configured_unnumbered_title(trimmed_clean, numbering)
        } else {
            UnnumberedMatch {
                matched: false,
                is_optional_intro: false,
            }
        };

        let should_number = if *numbered == Some(false) {
            if lvl == 1 {
                in_unnumbered_h1 = true;
            }
            false
        } else if *numbered == Some(true) {
            if lvl == 1 {
                in_unnumbered_h1 = false;
            }
            true
        } else if lvl == 1 && unnumbered_match.matched {
            if unnumbered_match.is_optional_intro && !actual_prefix.is_empty() {
                in_unnumbered_h1 = false;
                true
            } else {
                in_unnumbered_h1 = true;
                false
            }
        } else if lvl > 1 && in_unnumbered_h1 {
            false
        } else {
            if lvl == 1 {
                in_unnumbered_h1 = false;
            }
            true
        };

        if !should_number {
            plan.push(HeadingPlanEntry {
                block_id: id.clone(),
                level: lvl,
                raw_text: text.clone(),
                raw_num_prefix: num_prefix.clone(),
                raw_numbered: *numbered,
                managed,
                should_number: false,
                clean_text: if *numbered == Some(false) || !managed {
                    text.clone()
                } else {
                    clean_text
                },
                actual_prefix: num_prefix.clone().unwrap_or_default(),
                expected_prefix: String::new(),
                counters: None,
            });
            continue;
        }

        let idx = (lvl - 1) as usize;
        counters[idx] += 1;
        for c in &mut counters[idx + 1..] {
            *c = 0;
        }

        if !managed {
            plan.push(HeadingPlanEntry {
                block_id: id.clone(),
                level: lvl,
                raw_text: text.clone(),
                raw_num_prefix: num_prefix.clone(),
                raw_numbered: *numbered,
                managed: false,
                should_number: true,
                clean_text: text.clone(),
                actual_prefix,
                expected_prefix: num_prefix.clone().unwrap_or_default(),
                counters: Some(counters),
            });
            continue;
        }

        let expected_prefix = format_heading_number_by_pattern(lvl, counters, numbering);
        plan.push(HeadingPlanEntry {
            block_id: id.clone(),
            level: lvl,
            raw_text: text.clone(),
            raw_num_prefix: num_prefix.clone(),
            raw_numbered: *numbered,
            managed: true,
            should_number: true,
            clean_text,
            actual_prefix,
            expected_prefix,
            counters: Some(counters),
        });
    }

    plan
}

/// Pure deterministic heading display plan:
/// computes `BTreeMap<blockId, ComputedHeadingDisplay>` for every heading in `blocks`, where `text`
/// is already cleaned of any residual handwritten prefix (`clean_text`) to guard against
/// double numbering in preview/export.
/// Returns an empty map immediately when `!numbering.enabled`.
pub fn compute_heading_display(
    blocks: &[DocBlock],
    numbering: &HeadingNumbering,
) -> BTreeMap<String, ComputedHeadingDisplay> {
    let mut result = BTreeMap::new();
    if !numbering.enabled {
        return result;
    }

    let plan = compute_heading_numbering_plan(blocks, numbering);
    for entry in plan {
        let prefix = if entry.managed && entry.should_number {
            entry.expected_prefix
        } else {
            String::new()
        };
        result.insert(
            entry.block_id,
            ComputedHeadingDisplay {
                prefix,
                text: entry.clean_text,
            },
        );
    }
    result
}

/// Pure deterministic heading numbering function:
/// computes a `BTreeMap<blockId, prefix>` for every managed, numbered heading in `blocks`.
pub fn compute_heading_numbers(
    blocks: &[DocBlock],
    numbering: &HeadingNumbering,
) -> BTreeMap<String, String> {
    let mut result = BTreeMap::new();
    if !numbering.enabled {
        return result;
    }
    for (id, info) in compute_heading_display(blocks, numbering) {
        if !info.prefix.is_empty() {
            result.insert(id, info.prefix);
        }
    }
    result
}

/// The document, including fixed headings, supplies a single counter stream.
/// A section page restart never restarts the heading state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnedHeading {
    pub owner_id: String,
    pub block_id: String,
    pub level: u8,
    pub prefix: String,
    pub text: String,
}

pub fn multi_body_outline(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    numbering: &HeadingNumbering,
) -> Result<Vec<OwnedHeading>, String> {
    policy.validate_document(doc)?;
    let display = compute_heading_display(&doc.blocks, numbering);
    let mut result = Vec::new();
    for block in &doc.blocks {
        if let DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            ..
        } = block
        {
            let (prefix, title) = display_parts(
                id,
                *level,
                text,
                num_prefix.as_deref(),
                numbering,
                Some(&display),
            );
            result.push(OwnedHeading {
                owner_id: policy.block_owner_id(id)?,
                block_id: id.clone(),
                level: *level,
                prefix: prefix.to_owned(),
                text: title.to_owned(),
            });
        }
    }
    Ok(result)
}

/// Deterministically recompute `num_prefix` for all managed numbered headings in the document.
/// When `numbering.enabled == false` (unless `force == true`), returns cloned blocks and empty changes.
pub fn renumber_document_headings(
    blocks: &[DocBlock],
    numbering: &HeadingNumbering,
    force: bool,
) -> (Vec<DocBlock>, Vec<HeadingRenumberChange>) {
    if !numbering.enabled && !force {
        return (blocks.to_vec(), Vec::new());
    }

    let mut plan = compute_heading_numbering_plan(blocks, numbering).into_iter();

    let mut changes = Vec::new();
    let mut next_blocks = Vec::with_capacity(blocks.len());

    for block in blocks {
        let DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            numbered,
            runs,
            layout_ref,
        } = block
        else {
            next_blocks.push(block.clone());
            continue;
        };

        let entry = plan.next().expect("one numbering decision per heading");
        debug_assert_eq!(&entry.block_id, id);
        if !entry.managed {
            next_blocks.push(block.clone());
            continue;
        }

        let current_prefix = num_prefix.as_deref().unwrap_or("");
        let target_prefix = entry.expected_prefix.as_str();
        let target_text = entry.clean_text.as_str();

        if current_prefix == target_prefix && text == target_text {
            next_blocks.push(block.clone());
            continue;
        }

        changes.push(HeadingRenumberChange {
            block_id: id.clone(),
            level: *level,
            old_prefix: entry.actual_prefix.clone(),
            new_prefix: target_prefix.to_string(),
            text: target_text.to_string(),
        });

        next_blocks.push(DocBlock::Heading {
            id: id.clone(),
            level: *level,
            text: target_text.to_string(),
            num_prefix: if target_prefix.is_empty() {
                None
            } else {
                Some(target_prefix.to_string())
            },
            numbered: *numbered,
            runs: runs.as_ref().and_then(|runs| {
                slice_heading_runs(runs, text.len() - target_text.len()..text.len())
            }),
            layout_ref: layout_ref.clone(),
        });
    }

    (next_blocks, changes)
}

/// Compare two computed heading number maps (`prev_numbers` -> `next_numbers`)
/// and produce a `Vec<HeadingRenumberChange>` for `find_references_to_changed_numbers`.
pub fn diff_heading_numbers(
    prev_numbers: &BTreeMap<String, String>,
    next_numbers: &BTreeMap<String, String>,
    blocks: &[DocBlock],
) -> Vec<HeadingRenumberChange> {
    let mut changes = Vec::new();
    for block in blocks {
        let DocBlock::Heading {
            id, level, text, ..
        } = block
        else {
            continue;
        };
        let old_prefix = prev_numbers.get(id).map(String::as_str).unwrap_or("");
        let new_prefix = next_numbers.get(id).map(String::as_str).unwrap_or("");
        if old_prefix != new_prefix {
            changes.push(HeadingRenumberChange {
                block_id: id.clone(),
                level: *level,
                old_prefix: old_prefix.to_string(),
                new_prefix: new_prefix.to_string(),
                text: text.clone(),
            });
        }
    }
    changes
}

/// Unified heading display resolver for DOCX compilation and PDF HTML export (OD-1 B):
/// - When `display_map` is `Some` (`style.numbering.enabled == true`):
///   - For **managed** levels (`is_heading_level_managed(level, numbering) == true`), always uses
///     the deterministically computed `entry.prefix` + cleaned `entry.text`. This matches TS
///     `prepareDocForCompile` / `PagedPreview` identically (replacing stale/imported prefixes,
///     suppressing leftover prefixes on `numbered: Some(false)` or unnumbered titles, and staying
///     100% idempotent for transitional callers that already ran `prepareDocForCompile`).
///   - For **unmanaged** levels (empty pattern in `numbering`, e.g. `h4_pattern == ""`), preserves
///     explicit `num_prefix` + verbatim `text`.
/// - When `display_map` is `None` (`style.numbering.enabled == false`):
///   - Renders explicit `num_prefix` (if any) + verbatim `text`.
pub fn resolve_heading_display_text_for_export(
    id: &str,
    level: u8,
    text: &str,
    num_prefix: Option<&str>,
    numbering: &HeadingNumbering,
    display_map: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
) -> String {
    let (prefix, title) = display_parts(id, level, text, num_prefix, numbering, display_map);
    format!("{prefix}{title}")
}

fn display_parts<'a>(
    id: &str,
    level: u8,
    text: &'a str,
    num_prefix: Option<&'a str>,
    numbering: &HeadingNumbering,
    display_map: Option<&'a BTreeMap<String, ComputedHeadingDisplay>>,
) -> (&'a str, &'a str) {
    if is_heading_level_managed(level, numbering) {
        if let Some(entry) = display_map.and_then(|map| map.get(id)) {
            return (&entry.prefix, &entry.text);
        }
    }
    (num_prefix.unwrap_or_default(), text)
}

/// Number labels stay outside author formatting, including when normalization
/// consumes part of a run containing a handwritten label.
pub(crate) fn heading_display_runs(
    id: &str,
    level: u8,
    text: &str,
    runs: Option<&[TextRun]>,
    num_prefix: Option<&str>,
    numbering: &HeadingNumbering,
    display_map: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
) -> Vec<TextRun> {
    let (prefix, title) = display_parts(id, level, text, num_prefix, numbering, display_map);
    let Some(mut body) = runs.and_then(|r| {
        let suffix_start = text
            .strip_suffix(title)
            .expect("numbering removes only a leading label")
            .len();
        slice_heading_runs(r, suffix_start..text.len())
    }) else {
        return vec![TextRun::plain(format!("{prefix}{title}"))];
    };
    if !prefix.is_empty() {
        body.insert(0, TextRun::plain(prefix));
    }
    body
}
