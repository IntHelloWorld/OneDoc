mod emit;
mod fixed;
mod labels;
mod numbering;
mod pages;

use super::body_emitter::{EmissionLedger, StyleRefContext};
use super::bookmarks::{
    inject_preview_bookmarks_into_doc_xml, inject_toc_targets, toc_bookmark_name,
    BookmarkInjectionMode,
};
use super::bookmarks_package::collect_existing_bookmarks;
use super::field_emitter::TransformedShellXml;
use super::template_bake::{get_role_style_id, get_typography_spec};
use super::toc_origin::{linked_origins, NativeTocOrigin};
use crate::models::{DocBlock, DocDocument, NativeTocLayout, StyleProfile};
use crate::numbering::{compute_heading_display, is_heading_level_managed};
use crate::template_pkg::PrefixTocStyles;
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
    native: bool,
    look: RunLook,
    bookmark: String,
    estimate: usize,
}

impl Row {
    fn native_prefix(&self) -> Option<String> {
        self.native.then(|| {
            if self.prefix.is_empty() {
                String::new()
            } else {
                format!("{} ", self.prefix)
            }
        })
    }
}

#[derive(Clone, Debug)]
pub(super) struct LinkedToc {
    layout: NativeTocLayout,
    prefix_styles: Option<PrefixTocStyles>,
    rows: Vec<Row>,
    first_free_bookmark_id: u64,
    references_at_level: [usize; 4],
}

pub(super) fn active_layout<'a>(
    shell: &'a crate::template_pkg::SanitizedDotxShell,
    doc: &DocDocument,
    policy: &super::NativeTocPolicy<'_>,
) -> Result<(bool, Option<&'a NativeTocLayout>), String> {
    // A detached v4 shell has no retained TOC or authored row variants.
    // Use the compiler's own paragraph roles and link each row by instance ID.
    static GENERATED: NativeTocLayout = NativeTocLayout {
        title_style: None,
        prefix_max_level: None,
        hyperlink_style: None,
        levels: Vec::new(),
    };
    let layout = shell.managed_slot_meta().native_toc.as_ref();
    if let super::NativeTocPolicy::MultiBody { regions, .. } = policy {
        // A v5 carrier consists exclusively of native children already
        // bound to fixed block IDs. Neither version has a shell TOC.
        if layout.is_some()
            || (regions.is_none() && (!shell.prefix_xml.is_empty() || !shell.suffix_xml.is_empty()))
        {
            return Err("多正文版式不能携带额外的固定内容或模板目录".into());
        }
        // Each field includes levels 1..=depth. A heading visible in the
        // shallowest contents is therefore required for every field to close
        // with at least one linked row, even when deeper fields have targets.
        let Some(depth) = super::media_renderer::editable_toc_depths(doc).min() else {
            return Ok((false, None));
        };
        if !doc.blocks.iter().any(|block| {
            matches!(block, DocBlock::Heading { level, .. } if (*level).clamp(1, 4) <= depth)
        }) {
            return Err("目录范围内没有可定位的标题".into());
        }
        return Ok((true, Some(&GENERATED)));
    }
    let prefix = layout.is_some_and(|l| l.prefix_max_level.is_some());
    if !prefix
        && shell
            .prefix_xml
            .contains(crate::template_pkg::PREFIX_TOC_ANCHOR)
    {
        return Err("固定目录缺少与当前模板匹配的格式信息，请重新制模".into());
    }
    let active = prefix || doc.blocks.iter().any(|b| matches!(b, DocBlock::Toc { .. }));
    if active
        && layout.is_none()
        && shell
            .existing_meta
            .as_ref()
            .is_some_and(|m| m.source_kind == crate::template_pkg::authoring::WRITING)
    {
        let any = super::media_renderer::editable_toc_depths(doc)
            .max()
            .is_some_and(|depth| {
                doc.blocks
                    .iter()
                    .any(|b| matches!(b, DocBlock::Heading {level,..} if *level <= depth))
            });
        return Ok((any, any.then_some(&GENERATED)));
    }
    Ok((active, layout.filter(|_| active)))
}

impl LinkedToc {
    pub(super) fn destinations(&self) -> HashMap<&str, (&str, Option<String>)> {
        self.rows
            .iter()
            .map(|r| {
                let label = r.native_prefix().map(|prefix| prefix + &r.title);
                (r.key.as_str(), (r.bookmark.as_str(), label))
            })
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn build(
        layout: &NativeTocLayout,
        doc: &DocDocument,
        style: &StyleProfile,
        styles: &str,
        generated_ids: &[String],
        fixed: &TransformedShellXml,
        stories: &[&str],
        ctx: &StyleRefContext,
        numbering: Option<&str>,
    ) -> Result<Self, String> {
        let mut references_at_level = [0; 4];
        for depth in super::media_renderer::editable_toc_depths(doc).chain(layout.prefix_max_level)
        {
            for count in references_at_level.iter_mut().take(depth.into()) {
                *count += 1;
            }
        }
        let max_level = references_at_level
            .iter()
            .rposition(|n| *n > 0)
            .ok_or("缺少动态目录")? as u8
            + 1;
        let outline = Outline::parse(styles)?;
        let mut prefix_styles = PrefixTocStyles::resolve(
            layout,
            styles,
            &ctx.toc_style_ids[..usize::from(max_level)],
            generated_ids,
        )?;
        if let Some(plan) = &mut prefix_styles {
            if !outline.visible(plan.hyperlink.as_deref()) {
                plan.hyperlink = None;
            }
        }
        let mut rows = outline.rows(
            &fixed.prefix_xml,
            true,
            max_level,
            &fixed.deliverable_custom_props,
        )?;
        let estimates = super::media_renderer::heading_estimates_through(doc, style, max_level);
        let display = style
            .numbering
            .enabled
            .then(|| compute_heading_display(&doc.blocks, &style.numbering));
        let mut ids = HashSet::new();
        let mut numbers =
            numbering::NativeNumbers::new(ctx, &outline, numbering, &fixed.prefix_xml)?;
        for block in &doc.blocks {
            if let DocBlock::SectionBreak {
                page_number_style: Some(style),
                ..
            } = block
            {
                // "none" disables the footer PAGE field and keeps the
                // section's format. Other unknown overrides must not vanish.
                if !style.eq_ignore_ascii_case("none")
                    && super::sections::map_page_num_fmt(Some(style)).is_none()
                {
                    return Err("目录页码样式不受支持，请使用阿拉伯数字或大小写罗马数字".into());
                }
            }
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
            // A full Word update carries direct font faces into the label.
            // Bound roles emit a StyleRef run with no direct font selection.
            let role = format!("h{level}");
            let look =
                if prefix_styles.is_some() && get_role_style_id(&ctx.role_map, &role).is_none() {
                    let spec = get_typography_spec(&style.typography, &role);
                    RunLook {
                        face: Some(spec.font_en.clone()),
                        high_ansi: Some(spec.font_en.clone()),
                        east_asia: Some(spec.font_zh.clone()),
                        complex_script: Some(spec.font_en.clone()),
                        fill: None,
                    }
                } else {
                    RunLook::default()
                };
            rows.push(Row {
                target: Target::Editable,
                key: id.clone(),
                level,
                title,
                prefix: prefix.trim_end().to_string(),
                native: native.is_some(),
                look,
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
            let base = toc_bookmark_name(&row.key);
            row.bookmark = base.clone();
            let mut seq = 0usize;
            while !names.insert(row.bookmark.clone()) {
                seq += 1;
                row.bookmark = format!("{base}{seq}");
            }
        }
        Ok(Self {
            layout: layout.clone(),
            prefix_styles,
            first_free_bookmark_id,
            rows,
            references_at_level,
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
        let refs = self.rows.iter().map(|r| (r.key.clone(), r.estimate));
        let mut pages = linked_origins(&xml, &targets, refs, probe.map(|_| &mut origins))?;
        for (page, row) in pages.iter_mut().zip(&self.rows) {
            page.native_prefix = row.native_prefix();
        }
        let xml = self.format_page_labels(xml, &pages)?;
        if let Some(probe) = probe {
            probe
                .set(NativeTocOrigin::Linked(pages))
                .map_err(|_| "重复测量目录页码起点")?;
        }
        inject_toc_targets(
            &xml,
            &targets,
            &origins,
            start_id.max(self.first_free_bookmark_id),
        )
    }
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
