use super::cache::RenderCache;
use super::transport::{OdCompileSource, RenderSourceInput, DEFAULT_RENDER_TIMEOUT_MS};
use super::{RenderFieldsMode, RenderMarkupMode, RenderServiceManager};
use crate::docx_compiler::{block_bookmark_name, collect_toc_heading_estimates, NativeTocOrigin};
use crate::models::{DocBlock, DocDocument, FieldCacheHints, StyleProfile};
use crate::pdf_reader::extract_pdf_bookmark_pages;
use crate::{od_format, template_pkg};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

#[derive(Debug, Clone, Default)]
pub struct TocConvergenceSource<'a> {
    pub workspace_root: Option<&'a str>,
    pub od_path: Option<&'a str>,
    pub native_template_id: Option<&'a str>,
    pub native_shell_hash: Option<&'a str>,
    pub native_template_revision: Option<&'a str>,
    pub heading_numbering_mode: Option<&'a str>,
}

struct LogicalSection<'a> {
    page_number_start: Option<usize>,
    first_id: Option<&'a str>,
    headings: Vec<&'a str>,
}

struct TocRoundOutcome {
    linked_estimates: Option<BTreeMap<String, usize>>,
    printed_pages: BTreeMap<String, usize>,
    total_pages: usize,
}

struct ExportTocCacheCleanup {
    cache: Option<Arc<RenderCache>>,
    pdf_path: Option<PathBuf>,
}

impl Drop for ExportTocCacheCleanup {
    fn drop(&mut self) {
        if let (Some(cache), Some(path)) = (&self.cache, self.pdf_path.as_deref()) {
            cache.remove_entry_by_pdf_path(path);
        }
    }
}

fn doc_has_toc(doc: &DocDocument) -> bool {
    doc.blocks.iter().any(|block| match block {
        DocBlock::Toc { .. } => true,
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Paragraph { .. }
        | DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Table { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Image { .. }
        | DocBlock::SectionBreak { .. } => false,
    })
}

fn block_id_and_is_heading(block: &DocBlock) -> (&str, bool) {
    match block {
        DocBlock::Heading { id, .. } => (id.as_str(), true),
        DocBlock::Title { id, .. }
        | DocBlock::Subtitle { id, .. }
        | DocBlock::Paragraph { id, .. }
        | DocBlock::List { id, .. }
        | DocBlock::Quote { id, .. }
        | DocBlock::CodeBlock { id, .. }
        | DocBlock::Table { id, .. }
        | DocBlock::Divider { id, .. }
        | DocBlock::PageBreak { id, .. }
        | DocBlock::Image { id, .. }
        | DocBlock::Toc { id, .. }
        | DocBlock::SectionBreak { id, .. } => (id.as_str(), false),
    }
}

/// Maps physical PDF bookmark pages into printed numbers for a document
/// without a native prefix, accounting for explicit section restarts.
pub fn compute_printed_heading_pages(
    doc: &DocDocument,
    bookmark_physical_pages: &BTreeMap<String, usize>,
) -> BTreeMap<String, usize> {
    compute_printed_heading_pages_with_origin(doc, bookmark_physical_pages, None)
}

pub(super) fn compute_printed_heading_pages_with_origin(
    doc: &DocDocument,
    bookmark_physical_pages: &BTreeMap<String, usize>,
    native_origin: Option<&NativeTocOrigin>,
) -> BTreeMap<String, usize> {
    if let Some(NativeTocOrigin::Linked(pages)) = native_origin {
        let mut measured = BTreeMap::new();
        for page in pages {
            let base = match &page.physical_origin {
                Some(name) => bookmark_physical_pages.get(name).copied(),
                None => Some(1),
            };
            let destination = bookmark_physical_pages.get(&page.destination).copied();
            if let Some(printed) = base
                .filter(|&p| p > 0)
                .and_then(|p| destination?.checked_sub(p))
                .and_then(|delta| delta.checked_add(page.printed_start as usize))
            {
                measured.insert(page.key.clone(), printed);
            }
        }
        return measured;
    }
    let mut sections: Vec<LogicalSection<'_>> = Vec::new();
    let mut current = LogicalSection {
        page_number_start: None,
        first_id: None,
        headings: Vec::new(),
    };
    let mut seen_non_section = false;

    for block in &doc.blocks {
        if let DocBlock::SectionBreak {
            id,
            page_number_start,
            ..
        } = block
        {
            let start = page_number_start.map(|v| v as usize);
            if !seen_non_section {
                current.page_number_start = start;
                current.first_id = Some(id.as_str());
            } else {
                sections.push(current);
                current = LogicalSection {
                    page_number_start: start,
                    first_id: Some(id.as_str()),
                    headings: Vec::new(),
                };
            }
            continue;
        }
        seen_non_section = true;
        let (id, is_heading) = block_id_and_is_heading(block);
        current.first_id.get_or_insert(id);
        if is_heading {
            current.headings.push(id);
        }
    }
    sections.push(current);

    let mut out = BTreeMap::new();
    let mut base = (1usize, 1usize);
    for (sec_idx, sec) in sections.iter().enumerate() {
        let first = sec
            .first_id
            .and_then(|id| bookmark_physical_pages.get(&block_bookmark_name(id)))
            .copied();
        // Only the first block can locate a restart. A later surviving bookmark
        // may already be a different physical page after repagination.
        let restart = match (sec_idx, native_origin) {
            (0, Some(NativeTocOrigin::Document(start))) => Some((*start as usize, Some(1))),
            (0, Some(NativeTocOrigin::Editable(start))) => Some((*start as usize, first)),
            (
                0,
                Some(NativeTocOrigin::Retained {
                    start, bookmark, ..
                }),
            ) => Some((
                *start as usize,
                bookmark_physical_pages.get(bookmark).copied(),
            )),
            _ => sec.page_number_start.map(|start| (start, first)),
        };
        if let Some((printed, physical)) = restart {
            let Some(physical) = physical else {
                return BTreeMap::new();
            };
            if physical == 0 || first.is_some_and(|p| p < physical) {
                return BTreeMap::new();
            }
            base = (printed, physical);
        }
        for hid in &sec.headings {
            if let Some(&page) = bookmark_physical_pages.get(&block_bookmark_name(hid)) {
                let Some(printed) = page
                    .checked_sub(base.1)
                    .and_then(|delta| base.0.checked_add(delta))
                else {
                    return BTreeMap::new();
                };
                out.insert((*hid).to_string(), printed);
            }
        }
    }

    out
}

fn filter_toc_pages(
    initial_estimates: &BTreeMap<String, usize>,
    printed_pages: &BTreeMap<String, usize>,
) -> (BTreeMap<String, usize>, bool) {
    let mut subset = BTreeMap::new();
    let mut complete = true;
    for id in initial_estimates.keys() {
        if let Some(&page) = printed_pages.get(id) {
            subset.insert(id.clone(), page);
        } else {
            complete = false;
        }
    }
    (subset, complete)
}

/// Multi-body output cannot publish partial or estimated pages. Retain
/// the measurement stream until duplicate destinations have been checked.
pub(super) fn checked_linked_pages(
    doc: &DocDocument,
    origin: &NativeTocOrigin,
    physical: impl IntoIterator<Item = (String, usize)>,
    total: usize,
) -> Result<BTreeMap<String, usize>, String> {
    const INVALID: &str = "多正文目录缺少有效的分页或书签定位信息";
    let NativeTocOrigin::Linked(rows) = origin else {
        return Err(INVALID.into());
    };
    if rows.is_empty() || total == 0 {
        return Err(INVALID.into());
    }
    let mut bookmarks = BTreeMap::new();
    for (name, page) in physical {
        if !(1..=total).contains(&page)
            || bookmarks.insert(name.to_ascii_lowercase(), page).is_some()
        {
            return Err(INVALID.into());
        }
    }
    let mut last = 0;
    let mut origin_name = None;
    for row in rows {
        if row.physical_origin.as_deref() != origin_name {
            origin_name = row.physical_origin.as_deref();
            let start = *bookmarks.get(origin_name.ok_or(INVALID)?).ok_or(INVALID)?;
            if start < last {
                return Err(INVALID.into());
            }
            last = start;
        }
        let page = *bookmarks.get(&row.destination).ok_or(INVALID)?;
        if page < last {
            return Err(INVALID.into());
        }
        last = page;
    }
    let result = compute_printed_heading_pages_with_origin(doc, &bookmarks, Some(origin));
    if result.len() != rows.len() || result.values().any(|&v| v == 0) {
        return Err(INVALID.into());
    }
    Ok(result)
}

impl RenderServiceManager {
    /// A retained contents field has no editable block. Resolve the same pinned
    /// shell as the render worker before starting any truth-render rounds.
    async fn has_prefix_toc(
        &self,
        doc: &DocDocument,
        style: &StyleProfile,
        source: &TocConvergenceSource<'_>,
    ) -> Option<bool> {
        let templates_dir = self
            .inner
            .templates_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let od = source
            .od_path
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        if templates_dir.is_none() && od.is_none() {
            return Some(false);
        }
        let style = style.clone();
        let mut doc = doc.clone();
        let heading = source.heading_numbering_mode.map(str::to_owned);
        let native_id = source.native_template_id.map(str::to_owned);
        let hash = source.native_shell_hash.map(str::to_owned);
        let revision = source.native_template_revision.map(str::to_owned);
        tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let bytes = od_format::resolve_native_shell_for_export(
                templates_dir.as_deref(),
                &mut [&mut doc],
                &style,
                native_id.as_deref(),
                hash.as_deref(),
                revision.as_deref(),
                heading.as_deref(),
                od.as_deref(),
            )?;
            let Some(bytes) = bytes else {
                return Ok(false);
            };
            let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
            Ok(shell
                .managed_slot_meta()
                .native_toc
                .as_ref()
                .is_some_and(|l| l.prefix_max_level.is_some()))
        })
        .await
        .ok()?
        .ok()
    }

    fn has_usable_render_engine(&self) -> bool {
        let engines = self.inner.prober.probe();
        let Some(active) = engines.into_iter().next() else {
            return false;
        };
        self.inner.check_circuit_broken(active.kind).is_none()
    }

    async fn render_toc_round(
        &self,
        doc: &DocDocument,
        style: &StyleProfile,
        source: &TocConvergenceSource<'_>,
        doc_key: String,
        hints: Option<FieldCacheHints>,
    ) -> Option<TocRoundOutcome> {
        let toc_probe = Arc::new(OnceLock::new());
        let compiled_source = RenderSourceInput::OdCompiled(Box::new(OdCompileSource {
            doc: doc.clone(),
            style: style.clone(),
            workspace_root: source.workspace_root.map(ToOwned::to_owned),
            od_path: source.od_path.map(ToOwned::to_owned),
            native_template_id: source.native_template_id.map(ToOwned::to_owned),
            native_shell_hash: source.native_shell_hash.map(ToOwned::to_owned),
            native_template_revision: source.native_template_revision.map(ToOwned::to_owned),
            heading_numbering_mode: source.heading_numbering_mode.map(ToOwned::to_owned),
            field_cache_hints: hints,
            toc_probe: Some(toc_probe.clone()),
        }));

        let res = self
            .enqueue_render_job(
                doc_key,
                None,
                compiled_source,
                None,
                RenderMarkupMode::Final,
                RenderFieldsMode::None,
                DEFAULT_RENDER_TIMEOUT_MS,
            )
            .await
            .ok()?;

        let cache = self
            .inner
            .cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let _cleanup = ExportTocCacheCleanup {
            cache,
            pdf_path: (!res.cached)
                .then(|| res.pdf_path.as_deref().map(PathBuf::from))
                .flatten(),
        };

        if !res.ok {
            return None;
        }
        let pdf_path = PathBuf::from(res.pdf_path.as_deref()?);
        let (bookmark_pages, total_pages) = tokio::task::spawn_blocking(move || {
            let pdf_bytes = std::fs::read(&pdf_path).map_err(|e| {
                format!(
                    "读取 TOC 收敛中间 PDF 失败 {}: {e}",
                    Path::new(&pdf_path).display()
                )
            })?;
            extract_pdf_bookmark_pages(&pdf_bytes)
        })
        .await
        .ok()?
        .ok()?;

        let printed_pages =
            compute_printed_heading_pages_with_origin(doc, &bookmark_pages, toc_probe.get());
        let linked_estimates = match toc_probe.get() {
            Some(NativeTocOrigin::Linked(pages)) => {
                Some(pages.iter().map(|p| (p.key.clone(), p.estimate)).collect())
            }
            _ => None,
        };
        Some(TocRoundOutcome {
            linked_estimates,
            printed_pages,
            total_pages,
        })
    }

    /// Runs up to 2 truth-render rounds to converge printed TOC heading pages before `.docx` export.
    pub async fn converge_toc_hints_for_export(
        &self,
        doc: &DocDocument,
        style: &StyleProfile,
        source: TocConvergenceSource<'_>,
    ) -> Option<FieldCacheHints> {
        let initial_estimates = collect_toc_heading_estimates(doc, style);
        // An attached template can have only retained outline entries.
        let editable = doc_has_toc(doc)
            && (!initial_estimates.is_empty()
                || source.native_template_id.is_some()
                || source.od_path.is_some());
        if !editable && !self.has_prefix_toc(doc, style, &source).await? {
            return None;
        }
        if !self.has_usable_render_engine() {
            return None;
        }

        let run_id = uuid::Uuid::new_v4();

        let r1 = self
            .render_toc_round(doc, style, &source, format!("export-toc:{run_id}:r1"), None)
            .await?;
        let estimates = r1.linked_estimates.as_ref().unwrap_or(&initial_estimates);
        if estimates.is_empty() {
            return None;
        }
        let (r1_toc_pages, r1_complete) = filter_toc_pages(estimates, &r1.printed_pages);
        if r1_complete && &r1_toc_pages == estimates {
            return Some(FieldCacheHints {
                heading_pages: r1.printed_pages,
                total_pages: (r1.total_pages > 0).then_some(r1.total_pages),
                converged: true,
            });
        }

        let r1_hints = FieldCacheHints {
            heading_pages: r1.printed_pages,
            total_pages: (r1.total_pages > 0).then_some(r1.total_pages),
            converged: false,
        };
        let r2 = self
            .render_toc_round(
                doc,
                style,
                &source,
                format!("export-toc:{run_id}:r2"),
                Some(r1_hints),
            )
            .await?;
        let (r2_toc_pages, r2_complete) = filter_toc_pages(estimates, &r2.printed_pages);
        let converged = r1_complete
            && r2_complete
            && r2_toc_pages == r1_toc_pages
            && r2.linked_estimates == r1.linked_estimates;

        Some(FieldCacheHints {
            heading_pages: r2.printed_pages,
            total_pages: (r2.total_pages > 0).then_some(r2.total_pages),
            converged,
        })
    }
}
