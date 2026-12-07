use super::cache::RenderCache;
use super::transport::{OdCompileSource, RenderSourceInput, DEFAULT_RENDER_TIMEOUT_MS};
use super::{RenderFieldsMode, RenderMarkupMode, RenderServiceManager};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::docx_compiler::{block_bookmark_name, collect_toc_heading_estimates};
use crate::models::{DocBlock, DocDocument, FieldCacheHints, StyleProfile, TemplateSlotFlowMode};
use crate::od_format;
use crate::pdf_reader::extract_pdf_bookmark_pages;
use crate::template_pkg;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Default)]
pub struct TocConvergenceSource<'a> {
    pub workspace_root: Option<&'a str>,
    pub od_path: Option<&'a str>,
    pub native_template_id: Option<&'a str>,
    pub native_shell_hash: Option<&'a str>,
    pub heading_numbering_mode: Option<&'a str>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct NativeCoverInfo {
    pub(crate) prefix_is_independent_page: bool,
    pub(crate) slot_sect_pr_start: Option<usize>,
}

struct LogicalSection<'a> {
    page_number_start: Option<usize>,
    block_ids: Vec<&'a str>,
    headings: Vec<&'a str>,
}

struct TocRoundOutcome {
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

fn parse_sect_pr_pg_num_start(sect_pr_xml: &str) -> Option<usize> {
    let trimmed = sect_pr_xml.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut reader = Reader::from_str(trimmed);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"pgNumType" {
                    return attr_val(e, "w:start").and_then(|v| v.trim().parse::<usize>().ok());
                }
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
        buf.clear();
    }
}

async fn inspect_native_cover_info(
    templates_dir: Option<PathBuf>,
    style_id: String,
    source: &TocConvergenceSource<'_>,
) -> NativeCoverInfo {
    let od_path = source.od_path.map(ToOwned::to_owned);
    let native_id = source.native_template_id.map(ToOwned::to_owned);
    let native_hash = source.native_shell_hash.map(ToOwned::to_owned);
    tokio::task::spawn_blocking(move || {
        let od_file = od_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let Ok(Some(dotx_bytes)) = template_pkg::resolve_native_shell_bytes_pinned(
            templates_dir.as_deref(),
            &style_id,
            native_id.as_deref(),
            native_hash.as_deref(),
            || match od_file.as_deref().filter(|p| p.is_file()) {
                Some(p) => od_format::load_od_template_dotx(p),
                None => Ok(None),
            },
        ) else {
            return NativeCoverInfo::default();
        };
        let Ok(shell) = template_pkg::extract_and_sanitize_dotx_bytes(
            &dotx_bytes,
            template_pkg::SlotExtractionRequest::AutoCompat,
        ) else {
            return NativeCoverInfo::default();
        };
        let prefix_is_independent_page = shell.slot_meta.has_prefix
            && shell.slot_meta.prefix_flow == Some(TemplateSlotFlowMode::IndependentPage);
        let base_sect_pr = if !shell.slot_sect_pr_xml.trim().is_empty() {
            shell.slot_sect_pr_xml.as_str()
        } else {
            shell.sect_pr_xml.as_str()
        };
        let slot_sect_pr_start = parse_sect_pr_pg_num_start(base_sect_pr);
        NativeCoverInfo {
            prefix_is_independent_page,
            slot_sect_pr_start,
        }
    })
    .await
    .unwrap_or_default()
}

/// Maps 1-based physical PDF bookmark pages into printed heading page numbers,
/// accounting for Section 0 cover restarts (`IndependentPage` / `pgNumType/@w:start`)
/// and explicit `SectionBreak.page_number_start` resets across body sections.
pub fn compute_printed_heading_pages(
    doc: &DocDocument,
    bookmark_physical_pages: &BTreeMap<String, usize>,
) -> BTreeMap<String, usize> {
    compute_printed_heading_pages_with_cover_start(doc, bookmark_physical_pages, false, None)
}

pub(crate) fn compute_printed_heading_pages_with_cover_start(
    doc: &DocDocument,
    bookmark_physical_pages: &BTreeMap<String, usize>,
    prefix_is_independent_page: bool,
    slot_sect_pr_start: Option<usize>,
) -> BTreeMap<String, usize> {
    let mut sections: Vec<LogicalSection<'_>> = Vec::new();
    let mut current = LogicalSection {
        page_number_start: None,
        block_ids: Vec::new(),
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
                current.block_ids.push(id.as_str());
            } else {
                sections.push(current);
                current = LogicalSection {
                    page_number_start: start,
                    block_ids: vec![id.as_str()],
                    headings: Vec::new(),
                };
            }
            continue;
        }
        seen_non_section = true;
        let (id, is_heading) = block_id_and_is_heading(block);
        current.block_ids.push(id);
        if is_heading {
            current.headings.push(id);
        }
    }
    sections.push(current);

    let mut out = BTreeMap::new();
    let mut offset: isize = 0;

    for (sec_idx, sec) in sections.iter().enumerate() {
        let sec_first_phys = sec
            .block_ids
            .iter()
            .filter_map(|id| {
                bookmark_physical_pages
                    .get(&block_bookmark_name(id))
                    .copied()
            })
            .min();

        if sec_idx == 0 {
            let explicit_start = sec
                .page_number_start
                .or(slot_sect_pr_start)
                .or_else(|| prefix_is_independent_page.then_some(1));
            if let (Some(start), Some(p0)) = (explicit_start, sec_first_phys) {
                offset = start as isize - p0 as isize;
            }
        } else if let (Some(start), Some(pk)) = (sec.page_number_start, sec_first_phys) {
            offset = start as isize - pk as isize;
        }

        for hid in &sec.headings {
            if let Some(&phys_page) = bookmark_physical_pages.get(&block_bookmark_name(hid)) {
                let printed = (phys_page as isize + offset).max(1) as usize;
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

impl RenderServiceManager {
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
        cover_info: NativeCoverInfo,
    ) -> Option<TocRoundOutcome> {
        let compiled_source = RenderSourceInput::OdCompiled(Box::new(OdCompileSource {
            doc: doc.clone(),
            style: style.clone(),
            workspace_root: source.workspace_root.map(ToOwned::to_owned),
            od_path: source.od_path.map(ToOwned::to_owned),
            native_template_id: source.native_template_id.map(ToOwned::to_owned),
            native_shell_hash: source.native_shell_hash.map(ToOwned::to_owned),
            heading_numbering_mode: source.heading_numbering_mode.map(ToOwned::to_owned),
            field_cache_hints: hints,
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

        let printed_pages = compute_printed_heading_pages_with_cover_start(
            doc,
            &bookmark_pages,
            cover_info.prefix_is_independent_page,
            cover_info.slot_sect_pr_start,
        );
        Some(TocRoundOutcome {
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
        if !doc_has_toc(doc) || !self.has_usable_render_engine() {
            return None;
        }
        let initial_estimates = collect_toc_heading_estimates(doc, style);
        if initial_estimates.is_empty() {
            return None;
        }

        let templates_dir = self
            .inner
            .templates_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let cover_info = inspect_native_cover_info(templates_dir, style.id.clone(), &source).await;
        let run_id = uuid::Uuid::new_v4();

        let r1 = self
            .render_toc_round(
                doc,
                style,
                &source,
                format!("export-toc:{run_id}:r1"),
                None,
                cover_info,
            )
            .await?;
        let (r1_toc_pages, r1_complete) = filter_toc_pages(&initial_estimates, &r1.printed_pages);
        if r1_complete && r1_toc_pages == initial_estimates {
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
                cover_info,
            )
            .await?;
        let (r2_toc_pages, r2_complete) = filter_toc_pages(&initial_estimates, &r2.printed_pages);
        let converged = r1_complete && r2_complete && r2_toc_pages == r1_toc_pages;

        Some(FieldCacheHints {
            heading_pages: r2.printed_pages,
            total_pages: (r2.total_pages > 0).then_some(r2.total_pages),
            converged,
        })
    }
}
