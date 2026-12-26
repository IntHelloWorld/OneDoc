//! The proof stays in the ordinary master. A field names a verified range
//! in one host. A writing document gets a separate, offset-free projection.
use super::{DocBlock, ExpandedTableRow, TableSlot};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioFieldForm {
    pub definitions: Vec<StudioFieldDefinition>,
    pub occurrences: Vec<StudioFieldOccurrence>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "super::repeat_rows::patterns"
    )]
    pub repeat_rows: Vec<super::RepeatPattern>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioFieldDefinition {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioFieldCell {
    pub row: usize,
    pub col: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioFieldOccurrence {
    pub occurrence_id: String,
    pub key: String,
    pub block_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell: Option<StudioFieldCell>,
    pub start: usize,
    pub end: usize,
}

pub(super) fn valid_id(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|s| {
        s.len() == 32
            && s.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    })
}

pub(crate) fn valid_key(value: &str) -> bool {
    valid_id(value, "f_")
}

pub(crate) fn valid_occurrence_id(value: &str) -> bool {
    valid_id(value, "o_")
}

pub(crate) fn valid_label(value: &str) -> bool {
    !value.is_empty()
        && value.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') == value
        && value.encode_utf16().count() <= 80
        && valid_value(value)
}

fn invalid_char(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}')
}

pub(crate) fn valid_value(value: &str) -> bool {
    value.encode_utf16().count() <= 4096 && !value.contains(invalid_char)
}

const HOST: &str = "请选择普通段落或单个可编辑单元格内的位置";
const RANGE: &str = "填写项选区无效，请重新选择完整文字或空白位置";
const DEFINITION: &str = "填写项名称、初值或标识无效";
const LINK: &str = "填写项和出现位置不匹配或重复";

pub(crate) fn host_text<'a>(
    block: &'a DocBlock,
    cell: Option<&StudioFieldCell>,
    layout: &mut Option<Vec<ExpandedTableRow>>,
) -> Result<Cow<'a, str>, String> {
    match block {
        DocBlock::Paragraph {
            runs,
            artwork: None,
            ..
        } if cell.is_none() && runs.iter().all(|r| r.math.is_none()) => {
            Ok(Cow::Owned(runs.iter().map(|r| r.text.as_str()).collect()))
        }
        DocBlock::Table {
            headers,
            rows,
            header_runs,
            row_runs,
            grid: Some(grid),
            caption: None,
            ..
        } => {
            let &StudioFieldCell { row, col } = cell.ok_or(HOST)?;
            if layout.is_none() {
                *layout = Some(grid.expand(
                    headers,
                    rows,
                    header_runs.as_deref(),
                    row_runs.as_deref(),
                )?);
            }
            let layout = layout.as_ref().ok_or(HOST)?;
            if !matches!(
                layout.get(row).and_then(|r| r.slots.get(col)),
                Some(TableSlot::Origin { .. })
            ) {
                return Err(HOST.into());
            }
            let (value, runs) = if !headers.is_empty() && row == 0 {
                (&headers[col], header_runs.as_ref().map(|v| &v[col]))
            } else {
                let i = row - usize::from(!headers.is_empty());
                (&rows[i][col], row_runs.as_ref().map(|v| &v[i][col]))
            };
            if runs.is_some_and(|v| v.iter().any(|r| r.math.is_some())) {
                return Err(HOST.into());
            }
            Ok(Cow::Borrowed(value))
        }
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Paragraph { .. }
        | DocBlock::Table { .. }
        | DocBlock::List { .. }
        | DocBlock::Image { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::SectionBreak { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. } => Err(HOST.into()),
    }
}

// A large shared paragraph is scanned once. The caller orders occurrences
// by host and UTF-16 start, with no overlap. Keep a byte cursor at the next
// complete grapheme so adjacent spans share the same boundary.
fn check_spans<'a>(
    text: &'a str,
    spans: &[&StudioFieldOccurrence],
    mut visit: impl FnMut(&StudioFieldOccurrence, &str),
) -> Result<&'a str, String> {
    let mut source = text.graphemes(true);
    let mut offset = 0;
    let mut byte = 0;
    let mut boundary = |n| {
        while offset < n {
            let grapheme = source.next().ok_or(RANGE)?;
            offset += grapheme.encode_utf16().count();
            byte += grapheme.len();
        }
        if offset != n {
            return Err(RANGE);
        }
        Ok(byte)
    };
    let mut proof = "";
    for item in spans {
        let start = boundary(item.start)?;
        let end = boundary(item.end)?;
        proof = &text[start..end];
        // A cell's logical text includes one LF per paragraph boundary.
        // Either side is a valid caret, but the separator cannot be bound.
        if proof.contains(invalid_char) {
            return Err(RANGE.into());
        }
        visit(item, proof);
    }
    Ok(proof)
}

impl StudioFieldOccurrence {
    pub(crate) fn validate(&self, block: &DocBlock) -> Result<String, String> {
        if block.id() != self.block_id || !valid_occurrence_id(&self.occurrence_id) {
            return Err(LINK.into());
        }
        let text = host_text(block, self.cell.as_ref(), &mut None)?;
        check_spans(&text, &[self], |_, _| {}).map(str::to_owned)
    }

    pub(crate) fn conflicts(&self, other: &Self) -> bool {
        self.block_id == other.block_id
            && self.cell == other.cell
            && if self.start == self.end || other.start == other.end {
                self.start <= other.end && other.start <= self.end
            } else {
                self.start < other.end && other.start < self.end
            }
    }
}

impl StudioFieldDefinition {
    pub(crate) fn validate(&self, reserved: &[String]) -> Result<(), String> {
        if !valid_key(&self.key)
            || reserved.contains(&self.key)
            || !valid_label(&self.label)
            || self
                .initial
                .as_ref()
                .is_some_and(|s| s.is_empty() || !valid_value(s))
        {
            return Err(DEFINITION.into());
        }
        Ok(())
    }
}

impl StudioFieldForm {
    pub(crate) fn check_size(&self) -> Result<(), String> {
        if !(1..=256).contains(&self.definitions.len())
            || !(1..=1024).contains(&self.occurrences.len())
        {
            return Err("请保留 1 到 256 个填写项和 1 到 1024 个填写位置".into());
        }
        Ok(())
    }

    pub(crate) fn validate(&self, blocks: &[DocBlock], reserved: &[String]) -> Result<(), String> {
        self.validate_with_body(blocks, reserved, 0..blocks.len())
    }

    pub(crate) fn validate_with_body(
        &self,
        blocks: &[DocBlock],
        reserved: &[String],
        body: std::ops::Range<usize>,
    ) -> Result<(), String> {
        self.check_size()?;
        let mut keys = HashSet::new();
        for d in &self.definitions {
            d.validate(reserved)?;
            if !keys.insert(&d.key) {
                return Err(LINK.into());
            }
        }
        let mut ids = HashSet::new();
        let mut used = HashSet::new();
        for o in &self.occurrences {
            if !keys.contains(&o.key)
                || !valid_occurrence_id(&o.occurrence_id)
                || !ids.insert(&o.occurrence_id)
            {
                return Err(LINK.into());
            }
            used.insert(&o.key);
        }
        if keys != used {
            return Err(LINK.into());
        }
        self.visit_spans(blocks, body.clone(), |_, _| {})?;
        self.validate_patterns(blocks, body)
    }

    fn visit_spans(
        &self,
        blocks: &[DocBlock],
        body: std::ops::Range<usize>,
        mut visit: impl FnMut(&StudioFieldOccurrence, &str),
    ) -> Result<(), String> {
        let hosts: HashMap<_, _> = blocks
            .iter()
            .enumerate()
            .map(|(i, b)| (b.id(), i))
            .collect();
        let mut ordered: Vec<_> = self.occurrences.iter().collect();
        ordered.sort_unstable_by_key(|o| (hosts.get(o.block_id.as_str()), &o.cell, o.start, o.end));
        for group in ordered.chunk_by(|a, b| a.block_id == b.block_id) {
            let index = *hosts.get(group[0].block_id.as_str()).ok_or(HOST)?;
            let block = &blocks[index];
            let mut layout = None;
            for spans in group.chunk_by(|a, b| a.cell == b.cell) {
                if spans.windows(2).any(|pair| pair[0].conflicts(pair[1])) {
                    return Err(LINK.into());
                }
                let cell = spans[0].cell.as_ref();
                let text = host_text(block, cell, &mut layout)?;
                // The fixed edge digest pins the paragraph boundaries as well
                // as the marker. A freely writable middle has no such witness.
                if let (Some(cell), Some(rows)) = (cell, &layout) {
                    if body.contains(&index)
                        && matches!(
                            rows[cell.row].slots[cell.col],
                            TableSlot::Origin {
                                paragraphs: true,
                                ..
                            }
                        )
                    {
                        return Err("请先固定表格，再设置多段落单元格的填写项".into());
                    }
                }
                check_spans(&text, spans, &mut visit)?;
            }
        }
        Ok(())
    }

    /// A disposable form contains only the locations that must change for
    /// complete printing. Preserve identical selections and their styled runs.
    pub(crate) fn for_complete_proof(mut self, blocks: &[DocBlock]) -> Result<Self, String> {
        self.repeat_rows.clear();
        let mut counts = HashMap::new();
        for at in &self.occurrences {
            *counts.entry(at.key.clone()).or_insert(0usize) += 1;
        }
        let mut values = HashMap::new();
        let mut unchanged = HashSet::new();
        // The master has already passed validation against its real edges.
        self.visit_spans(blocks, 0..0, |at, text| {
            if text.trim().is_empty() {
                return;
            }
            // A single original selection is already representative, even
            // if longer than an editable value. Never duplicate such a span.
            if counts[&at.key] == 1
                || (valid_value(text)
                    && values
                        .entry(at.key.clone())
                        .or_insert_with(|| text.to_owned())
                        == text)
            {
                unchanged.insert(at.occurrence_id.clone());
            }
        })?;
        self.occurrences
            .retain(|o| !unchanged.contains(&o.occurrence_id));
        self.definitions.retain_mut(|d| {
            d.initial = Some(values.remove(&d.key).unwrap_or_else(|| d.label.clone()));
            self.occurrences.iter().any(|o| o.key == d.key)
        });
        Ok(self)
    }
}
