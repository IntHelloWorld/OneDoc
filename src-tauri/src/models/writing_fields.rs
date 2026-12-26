//! Detached fields have no proof text or source offsets. A typed run is the
//! only anchor. A literal placeholder or object replacement character is text.
use super::{studio_form, DocBlock, DocDocument, StudioFieldCell, TableSlot, TextRun};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

mod projection;
mod repeat;
#[cfg(test)]
mod tests;

const INVALID: &str = "[OD_PROTECTED] 填写项、所在段落或单元格已变更，请保留原有引用和格式";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WritingFieldForm {
    definitions: Vec<Definition>,
    occurrences: Vec<Occurrence>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "super::repeat_rows::patterns"
    )]
    pub repeat_rows: Vec<super::RepeatPattern>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Definition {
    key: String,
    label: String,
}

impl WritingFieldForm {
    pub(crate) fn hosts<'a>(&'a self, key: &'a str) -> impl Iterator<Item = &'a str> {
        self.occurrences
            .iter()
            .filter(move |o| o.key == key)
            .map(|o| o.block_id.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Occurrence {
    occurrence_id: String,
    key: String,
    block_id: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    cell: Option<StudioFieldCell>,
}

// V2 requires object records throughout the form. Flatten the existing field
// schema into map-only readers and check the optional cell as a named record.
// V1 retains its original decoder.
pub(super) fn read_named_form<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<WritingFieldForm>, D::Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Form {
        definitions: Vec<NamedDefinition>,
        occurrences: Vec<NamedOccurrence>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct NamedDefinition {
        #[serde(flatten)]
        definition: Definition,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct NamedOccurrence {
        #[serde(default, deserialize_with = "super::table_layout::present_record")]
        cell: Option<StudioFieldCell>,
        #[serde(flatten)]
        occurrence: Occurrence,
    }
    let named: Option<Form> = super::table_layout::present_record(d)?;
    Ok(named.map(|form| WritingFieldForm {
        repeat_rows: vec![],
        definitions: form.definitions.into_iter().map(|d| d.definition).collect(),
        occurrences: form
            .occurrences
            .into_iter()
            .map(|o| Occurrence {
                cell: o.cell,
                ..o.occurrence
            })
            .collect(),
    }))
}

struct Marker<'a> {
    index: usize,
    cell: Option<StudioFieldCell>,
    run: &'a TextRun,
}

fn markers(blocks: &[DocBlock], body: std::ops::Range<usize>) -> Result<Vec<Marker<'_>>, String> {
    let mut result = Vec::new();
    for (index, block) in blocks
        .iter()
        .enumerate()
        .filter(|(_, b)| b.has_field_refs())
    {
        match block {
            DocBlock::Paragraph {
                artwork: None,
                runs,
                ..
            } if runs.iter().all(|r| r.math.is_none()) => {
                for run in runs.iter().filter(|r| r.field_ref.is_some()) {
                    result.push(Marker {
                        index,
                        cell: None,
                        run,
                    });
                }
            }
            DocBlock::Table {
                caption: None,
                headers,
                rows,
                header_runs,
                row_runs,
                grid: Some(grid),
                ..
            } => {
                let layout =
                    grid.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref())?;
                let offset = usize::from(!headers.is_empty());
                for (row, line) in layout.iter().enumerate() {
                    let rich = if row < offset {
                        header_runs.as_ref()
                    } else {
                        row_runs.as_ref().map(|matrix| &matrix[row - offset])
                    };
                    let Some(rich) = rich else { continue };
                    for (col, runs) in rich.iter().enumerate() {
                        for run in runs.iter().filter(|r| r.field_ref.is_some()) {
                            if !matches!(line.slots[col], TableSlot::Origin { paragraphs, .. }
                                if !paragraphs || !body.contains(&index))
                            {
                                return Err(INVALID.into());
                            }
                            result.push(Marker {
                                index,
                                cell: Some(StudioFieldCell { row, col }),
                                run,
                            });
                        }
                    }
                }
            }
            DocBlock::Paragraph { .. }
            | DocBlock::Table { .. }
            | DocBlock::List { .. }
            | DocBlock::Heading { .. }
            | DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Toc { .. }
            | DocBlock::Divider { .. }
            | DocBlock::Image { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::SectionBreak { .. } => return Err(INVALID.into()),
        }
        if result.len() > 1024 {
            return Err(INVALID.into());
        }
    }
    Ok(result)
}

impl WritingFieldForm {
    /// Rebind an already validated document on Save As. The proof text and
    /// original UTF-16 positions are neither available nor needed here.
    pub(crate) fn rebind_copy(
        &mut self,
        blocks: &mut [DocBlock],
        hosts: &HashMap<String, String>,
    ) -> Result<(), String> {
        self.rebind(blocks, hosts, |_| {
            Ok(format!("o_{}", uuid::Uuid::new_v4().simple()))
        })
    }

    /// Translate only a comparison copy. Every occurrence, definition,
    /// cell origin and host must match before the new layout is eligible.
    pub(crate) fn align_copy(
        &mut self,
        blocks: &mut [DocBlock],
        hosts: &HashMap<String, String>,
        target: &Self,
    ) -> Result<(), String> {
        self.rebind(blocks, hosts, |i| {
            Ok(target
                .occurrences
                .get(i)
                .ok_or(INVALID)?
                .occurrence_id
                .clone())
        })?;
        if self != target {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn rebind(
        &mut self,
        blocks: &mut [DocBlock],
        hosts: &HashMap<String, String>,
        next: impl Fn(usize) -> Result<String, String>,
    ) -> Result<(), String> {
        let mut markers = HashMap::new();
        for (i, occurrence) in self.occurrences.iter_mut().enumerate() {
            occurrence.block_id = hosts.get(&occurrence.block_id).ok_or(INVALID)?.clone();
            let fresh = next(i)?;
            markers.insert(
                std::mem::replace(&mut occurrence.occurrence_id, fresh.clone()),
                fresh,
            );
        }
        let mut rebind = |run: &mut TextRun| -> Result<(), String> {
            if let Some(id) = &mut run.field_ref {
                *id = markers.remove(id).ok_or(INVALID)?;
            }
            Ok(())
        };
        for block in blocks.iter_mut().filter(|b| b.has_field_refs()) {
            if let DocBlock::Paragraph { runs, .. } = block {
                runs.iter_mut().try_for_each(&mut rebind)?;
            } else if let DocBlock::Table {
                header_runs,
                row_runs,
                ..
            } = block
            {
                header_runs
                    .iter_mut()
                    .flatten()
                    .flatten()
                    .try_for_each(&mut rebind)?;
                row_runs
                    .iter_mut()
                    .flatten()
                    .flatten()
                    .flatten()
                    .try_for_each(&mut rebind)?;
            } else {
                return Err(INVALID.into());
            }
        }
        if !markers.is_empty() {
            return Err(INVALID.into());
        }
        self.checked_runs(blocks)?;
        Ok(())
    }

    pub(crate) fn keys(&self) -> impl Iterator<Item = &str> {
        self.definitions.iter().map(|d| d.key.as_str())
    }

    pub(super) fn validate(&self, allowed: &HashSet<&str>) -> Result<(), String> {
        let mut keys = HashSet::new();
        let mut ids = HashSet::new();
        if !(1..=256).contains(&self.definitions.len())
            || !(1..=1024).contains(&self.occurrences.len())
            || self.definitions.iter().any(|d| {
                !studio_form::valid_key(&d.key)
                    || !studio_form::valid_label(&d.label)
                    || !allowed.contains(d.key.as_str())
                    || !keys.insert(&d.key)
            })
        {
            return Err(INVALID.into());
        }
        let mut unused = keys.clone();
        for o in &self.occurrences {
            if !studio_form::valid_occurrence_id(&o.occurrence_id)
                || !ids.insert(&o.occurrence_id)
                || !keys.contains(&o.key)
                || !super::writing_policy::valid_id(&o.block_id)
            {
                return Err(INVALID.into());
            }
            unused.remove(&o.key);
        }
        if !unused.is_empty() {
            return Err(INVALID.into());
        }
        Ok(())
    }

    // Disk ODXML intentionally omits block IDs. Resolve the host by typed
    // occurrence in document order, never by its text or previous ordinal.
    pub(crate) fn restore_hosts(
        &self,
        blocks: &mut [DocBlock],
        middle: std::ops::Range<usize>,
    ) -> Result<(), String> {
        let hosts = markers(blocks, middle.clone())?
            .into_iter()
            .map(|m| m.index)
            .collect::<Vec<_>>();
        if hosts.len() != self.occurrences.len() {
            return Err(INVALID.into());
        }
        for (index, occurrence) in hosts.into_iter().zip(&self.occurrences) {
            if middle.contains(&index) {
                blocks[index].id_mut().clone_from(&occurrence.block_id);
            }
        }
        // The caller verifies restored IDs, uniqueness and all addresses.
        Ok(())
    }

    pub(crate) fn checked_runs<'a>(
        &self,
        blocks: &'a [DocBlock],
    ) -> Result<Vec<&'a TextRun>, String> {
        // For internal projection, the policy is checked separately on the
        // canonical instance. No source coordinates survive in this form.
        self.checked_runs_with_body(blocks, 0..0)
    }

    pub(super) fn checked_runs_with_body<'a>(
        &self,
        blocks: &'a [DocBlock],
        body: std::ops::Range<usize>,
    ) -> Result<Vec<&'a TextRun>, String> {
        let markers = markers(blocks, body)?;
        if markers.len() != self.occurrences.len() {
            return Err(INVALID.into());
        }
        let mut refs = Vec::with_capacity(markers.len());
        for (marker, expected) in markers.into_iter().zip(&self.occurrences) {
            marker.run.validate_field_ref()?;
            if marker.run.field_ref.as_ref() != Some(&expected.occurrence_id)
                || blocks[marker.index].id() != expected.block_id
                || marker.cell != expected.cell
            {
                return Err(INVALID.into());
            }
            refs.push(marker.run);
        }
        Ok(refs)
    }

    /// The tracked paragraph renderer reuses the first run's properties.
    /// Refuse a changed host when that would silently flatten local styles.
    pub(crate) fn check_tracked(
        &self,
        base: &DocDocument,
        proposed: &DocDocument,
    ) -> Result<(), String> {
        let changed = self
            .occurrences
            .iter()
            .filter(|o| {
                base.fields
                    .as_ref()
                    .and_then(|v| v.get(&o.key))
                    .map_or("", String::as_str)
                    != proposed
                        .fields
                        .as_ref()
                        .and_then(|v| v.get(&o.key))
                        .map_or("", String::as_str)
            })
            .map(|o| o.block_id.as_str())
            .collect::<HashSet<_>>();
        let original = base
            .blocks
            .iter()
            .filter(|b| b.has_field_refs())
            .map(|b| (b.id(), b))
            .collect::<HashMap<_, _>>();
        let mixed = |block: &DocBlock| {
            let DocBlock::Paragraph { runs, .. } = block else {
                return false;
            };
            let style = |r: &TextRun| {
                (
                    r.bold,
                    r.italic,
                    r.underline,
                    r.code,
                    r.superscript,
                    r.color.clone(),
                    r.typography.clone(),
                )
            };
            runs.windows(2).any(|w| style(&w[0]) != style(&w[1]))
        };
        for next in proposed.blocks.iter().filter(|b| b.has_field_refs()) {
            let old = original.get(next.id()).ok_or(INVALID)?;
            if (changed.contains(next.id()) || *old != next) && (mixed(old) || mixed(next)) {
                return Err(
                    "填写项所在段落包含多种文字格式，无法无损生成红线修订，请改用普通 DOCX 导出"
                        .into(),
                );
            }
        }
        Ok(())
    }

    /// Called on a validated, ephemeral print copy. The writing document
    /// keeps the marker, including when the current field value is empty.
    pub(crate) fn project(&self, doc: &mut DocDocument) -> Result<(), String> {
        self.checked_runs(&doc.blocks)?;
        // Clone the typed pattern before normal projection fills it with the
        // original row's values. A newly added row has its own value space.
        self.expand_rows(&mut doc.blocks)?;
        let values: HashMap<_, _> = self
            .occurrences
            .iter()
            .map(|o| {
                let value = doc
                    .fields
                    .as_ref()
                    .and_then(|v| v.get(&o.key))
                    .map_or("", String::as_str);
                (&o.occurrence_id, value)
            })
            .collect();
        let fill = |runs: &mut [TextRun]| {
            for run in runs {
                if let Some(id) = run.field_ref.take() {
                    run.text = values[&id].into();
                }
            }
        };
        let cells = |texts: &mut [String], row: &mut [Vec<TextRun>]| {
            for (text, runs) in texts.iter_mut().zip(row) {
                if runs.iter().any(|r| r.field_ref.is_some()) {
                    fill(runs);
                    *text = runs.iter().map(|r| r.text.as_str()).collect();
                }
            }
        };
        for block in doc.blocks.iter_mut().filter(|b| b.has_field_refs()) {
            if let DocBlock::Paragraph { runs, .. } = block {
                fill(runs);
            }
            if let DocBlock::Table {
                headers,
                rows,
                header_runs,
                row_runs,
                ..
            } = block
            {
                if let Some(rich) = header_runs {
                    cells(headers, rich);
                    if !rich.iter().flatten().any(TextRun::has_text_style) {
                        *header_runs = None;
                    }
                }
                if let Some(rich) = row_runs {
                    for (row, runs) in rows.iter_mut().zip(rich.iter_mut()) {
                        cells(row, runs);
                    }
                    if !rich.iter().flatten().flatten().any(TextRun::has_text_style) {
                        *row_runs = None;
                    }
                }
                block.validate_table_grid()?;
            }
        }
        Ok(())
    }
}
