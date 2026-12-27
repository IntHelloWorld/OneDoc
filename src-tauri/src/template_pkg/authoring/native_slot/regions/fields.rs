//! A v5 exception changes one text node or one physical origin. The author
//! keeps the proof. The writing carrier contains only a blank, styled node
//! and the detached form addresses its host by fresh IDs, never by text.
use super::{hosts, visible_text, Child, MasterBody, Regions, SanitizedDotxShell, BAD};
use crate::models::{
    DocBlock, DocDocument, StudioFieldCell, StudioFieldForm, StudioFieldOccurrence,
    WritingFieldForm,
};
use std::collections::{BTreeMap, HashSet};
use std::ops::Range;

const UNAVAILABLE: &str = "原生填写项仅支持固定段落中的一处短文字或固定表格的单个起始格";
const DUPLICATE: &str = "每个原生填写项只能对应一处，每段文字或每个单元格最多一项";

enum Output<'a> {
    Blank,
    Complete(&'a BTreeMap<String, String>),
    Writing(&'a BTreeMap<String, String>),
}

impl Child {
    fn cut(
        &self,
        cell: Option<&StudioFieldCell>,
        selection: Option<Range<usize>>,
    ) -> Result<hosts::Cut, String> {
        match (self.tag.as_str(), cell) {
            ("p", None) => hosts::text_cut(&self.xml, selection),
            ("tbl", Some(cell)) => self
                .grid
                .as_ref()
                .ok_or(UNAVAILABLE)?
                .cut(&self.xml, cell, selection),
            _ => Err(UNAVAILABLE.into()),
        }
    }

    fn render(&self, output: &Output<'_>) -> Result<String, String> {
        let mut cursor = 0;
        let mut out = String::new();
        for (key, cut) in &self.cuts {
            out.push_str(self.xml.get(cursor..cut.range.start).ok_or(BAD)?);
            let value = match output {
                Output::Blank => Some(""),
                Output::Writing(values) => Some(values.get(key).map_or("", String::as_str)),
                Output::Complete(values) => values.get(key).map(String::as_str),
            };
            if let Some(value) = value {
                out.push_str(&cut.replace(value));
            } else {
                out.push_str(self.xml.get(cut.range.clone()).ok_or(BAD)?);
            }
            cursor = cut.range.end;
        }
        out.push_str(self.xml.get(cursor..).ok_or(BAD)?);
        Ok(out)
    }
}

impl Regions {
    pub(super) fn author_fields(&mut self, form: &StudioFieldForm) -> Result<(), String> {
        if !form.repeat_rows.is_empty() {
            return Err(UNAVAILABLE.into());
        }
        let mut keys = HashSet::new();
        let mut hosts = HashSet::new();
        for o in &form.occurrences {
            if !keys.insert(&o.key) || !hosts.insert((&o.block_id, &o.cell)) {
                return Err(DUPLICATE.into());
            }
            let child = self.fixed.get_mut(&o.block_id).ok_or(UNAVAILABLE)?;
            // StudioFieldForm has already checked the graphemes, label,
            // identity and projection. Prove the original XML cut too.
            let cut = child.cut(o.cell.as_ref(), Some(o.start..o.end))?;
            child.cuts.push((o.key.clone(), cut));
        }
        for child in self.fixed.values_mut() {
            child.cuts.sort_by_key(|(_, cut)| cut.range.start);
        }
        Ok(())
    }

    pub(super) fn writing_fields(&mut self, form: &WritingFieldForm) -> Result<(), String> {
        if !form.repeat_rows.is_empty() {
            return Err(UNAVAILABLE.into());
        }
        let mut keys = HashSet::new();
        let mut hosts = HashSet::new();
        let mut markers = BTreeMap::<&str, Vec<StudioFieldOccurrence>>::new();
        for (id, key, occurrence_id, cell) in form.targets() {
            if !keys.insert(key) || !hosts.insert((id, cell)) {
                return Err(DUPLICATE.into());
            }
            let child = self.fixed.get_mut(id).ok_or(UNAVAILABLE)?;
            let cut = child.cut(cell, None)?;
            markers.entry(id).or_default().push(StudioFieldOccurrence {
                block_id: id.into(),
                key: key.into(),
                occurrence_id: occurrence_id.into(),
                cell: cell.cloned(),
                start: cut.offset,
                end: cut.offset,
            });
            if child
                .cuts
                .last()
                .is_some_and(|(_, prev)| prev.range.end > cut.range.start)
            {
                return Err(BAD.into());
            }
            child.cuts.push((key.into(), cut));
        }
        for (id, group) in markers {
            let child = self.fixed.get_mut(id).ok_or(BAD)?;
            let mut block = child.view(id);
            WritingFieldForm::bind_block(&mut block, &group)?;
            child.expected = Some(Box::new(block));
        }
        Ok(())
    }

    pub(crate) fn clear_proofs(
        shell: &mut SanitizedDotxShell,
        body: &MasterBody,
    ) -> Result<(), String> {
        let map = Self::master(shell, body)?;
        let mut prefix = String::new();
        let mut suffix = String::new();
        for (index, owner) in body
            .owners
            .iter()
            .enumerate()
            .filter(|(_, owner)| owner.fixed)
        {
            for block in &owner.blocks {
                let child = map.child(block.id()).ok_or(BAD)?;
                let out = if index == 0 { &mut prefix } else { &mut suffix };
                out.push_str(&child.render(&Output::Blank)?);
            }
        }
        shell.prefix_xml = prefix;
        shell.suffix_xml = suffix;
        Ok(())
    }

    /// Called after checking the immutable host and projecting its typed
    /// values. The disposable XML and its ledger must agree on this pass.
    pub(crate) fn printed(&self, doc: &DocDocument, complete: bool) -> Result<Self, String> {
        let mut output = self.clone();
        let empty = BTreeMap::new();
        let values = doc.fields.as_ref().unwrap_or(&empty);
        let mode = if complete {
            Output::Complete(values)
        } else {
            Output::Writing(values)
        };
        for block in &doc.blocks {
            let Some(child) = output.fixed.get_mut(block.id()) else {
                continue;
            };
            if child.cuts.is_empty() {
                continue;
            }
            child.xml = child.render(&mode)?;
            // Identify the exact projection independently, before authorizing
            // the ledger substitution. A print copy may have split plain runs.
            if child.tag == "tbl" {
                let mut view = hosts::Table::read(&child.xml)?.ok_or(BAD)?.view;
                *view.id_mut() = block.id().to_owned();
                if view != *block {
                    return Err(BAD.into());
                }
            } else {
                let DocBlock::Paragraph { runs, .. } = block else {
                    return Err(BAD.into());
                };
                if visible_text(&child.xml)?
                    != runs.iter().map(|r| r.text.as_str()).collect::<String>()
                {
                    return Err(BAD.into());
                }
            }
            child.expected = Some(Box::new(block.clone()));
        }
        Ok(output)
    }
}
