mod emit;
mod fixed;
mod numbering;

use super::body_emitter::{EmissionLedger, StyleRefContext};
use super::bookmarks::{
    block_bookmark_name, inject_preview_bookmarks_into_doc_xml, inject_toc_targets,
    BookmarkInjectionMode,
};
use super::bookmarks_package::collect_existing_bookmarks;
use super::field_emitter::TransformedShellXml;
use super::toc_origin::{linked_origins, NativeTocOrigin};
use crate::models::{DocBlock, DocDocument, NativeTocLayout, StyleProfile};
use crate::numbering::{compute_heading_display, is_heading_level_managed};
use fixed::{Outline, RunLook};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Clone, Debug)]
enum Target {
    Prefix(usize),
    Editable,
    Suffix(usize),
}

#[derive(Clone, Debug)]
struct Row {
    target: Target,
    key: String,
    level: u8,
    title: String,
    prefix: String,
    look: RunLook,
    bookmark: String,
    estimate: usize,
}

#[derive(Clone, Debug)]
pub(super) struct LinkedToc {
    layout: NativeTocLayout,
    rows: Vec<Row>,
    first_free_bookmark_id: u64,
}

impl LinkedToc {
    #[allow(clippy::too_many_arguments)]
    fn build(
        layout: &NativeTocLayout,
        doc: &DocDocument,
        style: &StyleProfile,
        styles: &str,
        fixed: &TransformedShellXml,
        stories: &[&str],
        ctx: &StyleRefContext,
        numbering: Option<&str>,
    ) -> Result<Self, String> {
        let max_level = doc
            .blocks
            .iter()
            .filter_map(|block| {
                if let DocBlock::Toc { max_level, .. } = block {
                    Some(max_level.unwrap_or(3).clamp(1, 4))
                } else {
                    None
                }
            })
            .max()
            .ok_or("缺少动态目录")?;
        let outline = Outline::parse(styles)?;
        let mut rows = outline.rows(
            &fixed.prefix_xml,
            true,
            max_level,
            &fixed.deliverable_custom_props,
        )?;
        let estimates = super::collect_toc_heading_estimates(doc, style);
        let display = style
            .numbering
            .enabled
            .then(|| compute_heading_display(&doc.blocks, &style.numbering));
        let mut ids = HashSet::new();
        let mut numbers =
            numbering::NativeNumbers::new(ctx, &outline, numbering, &fixed.prefix_xml)?;
        for block in &doc.blocks {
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
            if id.contains('\0') || !ids.insert(id) {
                return Err("目录标题 ID 无效或重复".into());
            }
            let level = (*level).clamp(1, 4);
            let native = numbers.next(level, *numbered)?;
            let Some(&estimate) = estimates.get(id) else {
                continue;
            };
            // Split the live number from its text before applying the native
            // number tab. Whitespace in a literal heading is not a separator.
            let (prefix, title) = if let Some(number) = native.as_deref() {
                (number, text.clone())
            } else if style.numbering.enabled && is_heading_level_managed(level, &style.numbering) {
                let entry = display
                    .as_ref()
                    .and_then(|d| d.get(id))
                    .ok_or("缺少标题编号")?;
                (entry.prefix.as_str(), entry.text.clone())
            } else {
                (num_prefix.as_deref().unwrap_or(""), text.clone())
            };
            rows.push(Row {
                target: Target::Editable,
                key: id.clone(),
                level,
                title,
                prefix: prefix.trim_end().to_string(),
                look: RunLook::default(),
                bookmark: String::new(),
                estimate,
            });
        }
        rows.extend(outline.rows(
            &fixed.suffix_xml,
            false,
            max_level,
            &fixed.deliverable_custom_props,
        )?);

        // Word compares names case-insensitively. The permanent lowercase
        // odtoc names survive preview cleanup and are visible in PDF outlines.
        let mut names = HashSet::new();
        let mut first_free_bookmark_id = 1;
        for story in stories {
            let existing = collect_existing_bookmarks(story.as_bytes())?;
            first_free_bookmark_id = first_free_bookmark_id.max(existing.max_id + 1);
            for name in existing.names {
                names.insert(name.to_ascii_lowercase());
            }
        }
        for row in &mut rows {
            let base = format!("odtoc1{}", &block_bookmark_name(&row.key)[2..]);
            row.bookmark = base.clone();
            let mut seq = 0usize;
            while !names.insert(row.bookmark.clone()) {
                seq += 1;
                row.bookmark = format!("{base}{seq}");
            }
        }
        Ok(Self {
            layout: layout.clone(),
            first_free_bookmark_id,
            rows,
        })
    }

    fn inject(
        &self,
        xml: Vec<u8>,
        ledger: &EmissionLedger,
        closing_break: bool,
        start_id: u64,
        probe: Option<&OnceLock<NativeTocOrigin>>,
    ) -> Result<(Vec<u8>, u64), String> {
        let editable: HashMap<_, _> = ledger
            .spans
            .iter()
            .filter(|s| s.kind == "heading")
            .map(|s| (s.block_id.as_str(), s.anchor_elem))
            .collect();
        let mut targets = BTreeMap::new();
        for row in &self.rows {
            let child = match row.target {
                Target::Prefix(i) => ledger.zones.prefix_range.clone().nth(i),
                Target::Suffix(i) => ledger
                    .zones
                    .suffix_range
                    .clone()
                    .nth(i + usize::from(closing_break)),
                Target::Editable => editable
                    .get(row.key.as_str())
                    .copied()
                    .flatten()
                    .filter(|i| ledger.zones.editable_range.contains(i)),
            }
            .ok_or("目录标题没有对应的段落")?;
            if targets.insert(child, row.bookmark.clone()).is_some() {
                return Err("目录标题目标重叠".into());
            }
        }
        let mut origins = BTreeMap::new();
        if let Some(probe) = probe {
            let refs = self.rows.iter().map(|r| (r.key.clone(), r.estimate));
            let measured = linked_origins(&xml, &targets, refs, &mut origins)?;
            probe.set(measured).map_err(|_| "重复测量目录页码起点")?;
        }
        inject_toc_targets(
            &xml,
            &targets,
            &origins,
            start_id.max(self.first_free_bookmark_id),
        )
    }
}

pub(super) fn prepare(
    shell: &crate::template_pkg::SanitizedDotxShell,
    doc: &DocDocument,
    style: &StyleProfile,
    styles: &str,
    fixed: &TransformedShellXml,
    stories: &[&str],
    ctx: &StyleRefContext,
) -> Result<Option<std::sync::Arc<LinkedToc>>, String> {
    shell
        .managed_slot_meta()
        .native_toc
        .as_ref()
        .map(|layout| {
            LinkedToc::build(
                layout,
                doc,
                style,
                styles,
                fixed,
                stories,
                ctx,
                shell.numbering_xml.as_deref(),
            )
            .map(std::sync::Arc::new)
        })
        .transpose()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_native_bookmarks(
    raw_doc_xml: Vec<u8>,
    ledger: &EmissionLedger,
    plan: &super::slot_plan::SlotAssemblyPlan,
    linked_toc: Option<&LinkedToc>,
    mode: BookmarkInjectionMode,
    base_bm: u64,
    body_imgs: u64,
    toc_probe: Option<&OnceLock<NativeTocOrigin>>,
) -> Result<Vec<u8>, String> {
    let (xml, next, origin) = if let Some(toc) = linked_toc {
        let (xml, next) = toc.inject(
            raw_doc_xml,
            ledger,
            plan.emit_body_closing_sect_break,
            base_bm,
            toc_probe,
        )?;
        (xml, next, None)
    } else {
        (
            raw_doc_xml,
            base_bm,
            super::toc_origin::measure_origin(plan, toc_probe)?,
        )
    };
    if mode == BookmarkInjectionMode::Disabled {
        return Ok(xml);
    }
    let start = if next.saturating_add(body_imgs) < (i32::MAX as u64).saturating_sub(100_000) {
        next + body_imgs
    } else {
        next
    };
    inject_preview_bookmarks_into_doc_xml(&xml, ledger, start, origin)
}
