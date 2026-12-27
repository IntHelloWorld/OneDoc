//! A reference can support an inspection of physical cuts. It cannot
//! authorize an edit, substitute for an authoring render or supply XML.
use super::{StudioFields, StudioSessionEntry, TemplateStudioSessionManager, STALE};
use crate::models::{
    DocxBodyChildKind, DocxBodyStructureReport, StudioPageMode, StudioPagination,
    StudioSourceRangeRequest as Request, StudioSourceRangeReview as Review, StudioWordLayout,
    StudioWordOwner, StudioWordUnit, StudioWordUnitKind as Kind, StudioWordZone,
};
use crate::template_pkg::inspect_native_boundaries;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

const INCOMPLETE: &str = "请在同一次原稿排版中选择完整连续的段落或表格";
const INVALID_CUT: &str = "所选范围会拆分书签、域或其他受保护结构，请调整选区";

#[derive(Debug)]
struct Member {
    unit: StudioWordUnit,
    start: i32,
    end: i32,
    cursor: i32,
    pictures: BTreeSet<i32>,
    valid: bool,
}

impl Member {
    fn complete(&self) -> bool {
        self.valid
            && self.start >= 0
            && self.cursor == self.end
            && self.end > self.start
            && self.unit.picture_count == self.pictures.len()
    }
}

/// Only keep structural witnesses for the current mapped window. Never pin
/// an additional PDF, XML or the document's text in the session.
pub(in crate::render_service::studio_session) struct SourcePrint {
    input: String,
    pdf: String,
    members: BTreeMap<usize, Member>,
    pending: std::sync::Mutex<Option<Review>>,
}

impl SourcePrint {
    pub(super) fn capture(page: &StudioPagination) -> Option<Self> {
        if page.mode != StudioPageMode::Reference {
            return None;
        }
        Some(Self {
            input: page.input_sha256.clone(),
            pdf: page.pdf_sha256.clone(),
            members: members(page.layout.as_ref()?),
            pending: Default::default(),
        })
    }

    fn check(&self, req: &Request, report: &DocxBodyStructureReport) -> Result<Review, String> {
        let start = *req.children.first().ok_or(INCOMPLETE)?;
        let end = start.checked_add(req.children.len()).ok_or(INCOMPLETE)?;
        let total = report.total_top_level_children;
        if end > total
            || report.children.len() != total
            || !req.children.iter().copied().eq(start..end)
        {
            return Err(INCOMPLETE.into());
        }
        if start == 0 && end == total {
            return Err("整篇都要编辑时，请使用普通制模。".into());
        }
        for cut in [start, end] {
            let boundary = report
                .cut_boundaries
                .get(cut)
                .filter(|b| b.cut_idx == cut)
                .ok_or(INVALID_CUT)?;
            if !boundary.allowed {
                return Err(boundary
                    .disabled_reason
                    .as_deref()
                    .unwrap_or(INVALID_CUT)
                    .to_owned());
            }
        }
        let mut tables = 0;
        let mut previous: Option<&Member> = None;
        for index in start..end {
            let member = self
                .members
                .get(&index)
                .filter(|m| m.complete())
                .ok_or(INCOMPLETE)?;
            let child = &report.children[index];
            if child.child_idx != index
                || child.has_section_break
                || child.contains_toc
                || previous.is_some_and(|p| {
                    p.end != member.start
                        || p.unit.ordinal.checked_add(1) != Some(member.unit.ordinal)
                })
            {
                return Err(INCOMPLETE.into());
            }
            match (child.kind, member.unit.kind) {
                (DocxBodyChildKind::Table, Kind::Table) => tables += 1,
                (DocxBodyChildKind::Paragraph, Kind::Paragraph | Kind::Picture) => {}
                _ => return Err(INCOMPLETE.into()),
            }
            previous = Some(member);
        }
        Ok(Review {
            review_id: uuid::Uuid::new_v4().to_string(),
            start_child_idx: start,
            end_child_idx_exclusive: end,
            total_children: total,
            tables,
        })
    }
}

fn members(layout: &StudioWordLayout) -> BTreeMap<usize, Member> {
    let mut map = BTreeMap::new();
    let mut record =
        |owner: &StudioWordOwner, story: i32, start: i32, end: i32, line: Option<i32>| {
            let Some(unit) = &owner.unit else { return };
            if owner.zone != StudioWordZone::Source {
                return;
            }
            let member = map.entry(owner.child_index).or_insert_with(|| Member {
                unit: unit.clone(),
                start: owner.paragraph_start,
                end: owner.paragraph_end,
                cursor: owner.paragraph_start,
                pictures: BTreeSet::new(),
                valid: true,
            });
            member.valid &= story == 1
                && start < end
                && owner.block_id == format!("source:{}", owner.child_index)
                && member.unit == *unit
                && member.start == owner.paragraph_start
                && member.end == owner.paragraph_end;
            if let Some(kind) = line {
                member.valid &= kind == i32::from(unit.kind == Kind::Table)
                    && start == member.cursor
                    && end <= member.end;
                member.cursor = end;
            } else {
                member.valid &= member.pictures.insert(start);
            }
        };
    for page in &layout.pages {
        for line in &page.lines {
            let range = &line.range;
            if let Some(owner) = &range.owner {
                record(
                    owner,
                    range.story,
                    range.start,
                    range.end,
                    Some(line.line_type),
                );
            }
        }
        for picture in &page.pictures {
            if let Some(owner) = &picture.owner {
                record(owner, picture.story, picture.start, picture.end, None);
            }
        }
    }
    map
}

fn current(
    entry: &StudioSessionEntry,
    fields: &StudioFields,
    req: &Request,
) -> Result<Arc<SourcePrint>, String> {
    if !fields.unassigned_source()
        || !fields.matches(&entry.fields)
        || !entry.page_request.is_some_and(|(revision, generation)| {
            revision == req.revision && generation.to_string() == req.generation
        })
    {
        return Err(STALE.into());
    }
    entry
        .source_print
        .as_ref()
        .filter(|p| p.input == req.input_sha256 && p.pdf == req.pdf_sha256)
        .cloned()
        .ok_or_else(|| STALE.into())
}

impl TemplateStudioSessionManager {
    /// Pin only the source. No legacy importer, disk cache, diagnostics
    /// document or authoring print is needed to choose a writing span.
    pub(crate) fn open_source_range_session(
        &self,
        request: crate::models::OpenStudioSourceRequest,
    ) -> Result<crate::models::StudioSourceSessionInfo, String> {
        use super::super::{
            normalize_dotx_content_types_in_memory, source_file, studio_draft_doc_key,
            studio_source_doc_key,
        };
        use uuid::Uuid;

        let (path, kind) = source_file(&request.source_file_path)?;
        if !request.source_first || !matches!(kind.as_str(), "docx" | "dotx") {
            return Err("请使用无宏的 DOCX 或 DOTX 原稿划区。".into());
        }
        let profile = request.base_profile;
        crate::style_store::validate_style_profile(&profile)?;
        let raw = std::fs::read(path).map_err(|e| format!("读取原稿失败: {e}"))?;
        if raw.len() as u64 > crate::template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
            return Err("源 Word 文件超过 32 MiB 上限".into());
        }
        let (bytes, _) = normalize_dotx_content_types_in_memory(&raw)?;
        crate::render_service::studio_page_input::check_range_source(&bytes)?;
        let session_id = format!("ss-{}", Uuid::new_v4().simple());
        let mut fields = StudioFields::new(&session_id, bytes, None, None);
        fields.source_first = true;
        let info = crate::models::StudioSourceSessionInfo {
            source_body: fields.source_body(&profile),
            field_revision: 0,
            source_doc_key: studio_source_doc_key(&session_id),
            draft_doc_key: studio_draft_doc_key(&session_id),
            session_id: session_id.clone(),
        };
        let mut guard = self.inner.lock().map_err(|_| STALE)?;
        if guard.sessions.contains_key(&session_id) {
            return Err("Studio 会话 ID 已被使用".into());
        }
        guard.sessions.insert(
            session_id,
            StudioSessionEntry {
                fields,
                session_dir: None,
                base_profile: profile,
                base_role_map: Default::default(),
                double_numbering: None,
                page_request: None,
                direct_print: None,
                source_print: None,
                highest_revision: 0,
                completed_revision: 0,
                last_engine: None,
            },
        );
        Ok(info)
    }

    pub(crate) fn review_studio_source_range(&self, req: Request) -> Result<Review, String> {
        self.with_fields(&req.session_id, req.field_revision, |fields| {
            let printed = || {
                let guard = self.inner.lock().map_err(|_| STALE)?;
                current(
                    guard.sessions.get(&req.session_id).ok_or(STALE)?,
                    fields,
                    &req,
                )
            };
            let print = printed()?;
            crate::render_service::studio_page_input::check_range_source(&fields.bytes)?;
            let report = inspect_native_boundaries(&fields.bytes)?;
            let review = print.check(&req, &report)?;
            if !Arc::ptr_eq(&print, &printed()?) {
                return Err(STALE.into());
            }
            *print.pending.lock().map_err(|_| STALE)? = Some(review.clone());
            Ok(review)
        })
    }

    /// A cancellation can arrive before or just after confirmation. Never
    /// disturb a newer review on the same print or an unrelated history item.
    pub(crate) fn discard_studio_source_range(
        &self,
        session_id: &str,
        field_revision: u64,
        review_id: &str,
    ) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|_| STALE)?;
        let Some(entry) = guard.sessions.get(session_id) else {
            return Ok(());
        };
        if entry.fields.revision != field_revision {
            return Ok(());
        }
        if let Some(print) = &entry.source_print {
            let mut pending = print.pending.lock().map_err(|_| STALE)?;
            if pending
                .as_ref()
                .is_some_and(|review| review.review_id == review_id)
            {
                *pending = None;
            }
        }
        entry
            .fields
            .source_ranges
            .lock()
            .map_err(|_| STALE)?
            .retain(|_, receipt| receipt.review_id != review_id);
        Ok(())
    }

    /// Keep the reference proof separate from the receipt used by draft history.
    /// A failed preflight changes neither the selection nor the authoring draft.
    pub(crate) fn confirm_studio_source_range(
        &self,
        input: crate::models::ConfirmStudioSourceRangeRequest,
    ) -> Result<crate::models::StudioDirectChanges, String> {
        let req = input.source;
        let review = input.review;
        self.with_fields(&req.session_id, req.field_revision, |fields| {
            let span = review.start_child_idx..review.end_child_idx_exclusive;
            let print = {
                let guard = self.inner.lock().map_err(|_| STALE)?;
                current(
                    guard.sessions.get(&req.session_id).ok_or(STALE)?,
                    fields,
                    &req,
                )?
            };
            if print.pending.lock().map_err(|_| STALE)?.as_ref() != Some(&review)
                || !req.children.iter().copied().eq(span.clone())
            {
                return Err(STALE.into());
            }
            let style = crate::render_service::studio_authoring::native_layout_key(
                &input.effective_profile,
            );
            let base_hash = crate::render_service::studio_authoring::preflight_source_range(
                fields,
                input.effective_profile,
                input.heading_numbering_mode.as_deref(),
                span.clone(),
            )?;
            let guard = self.inner.lock().map_err(|_| STALE)?;
            let active = current(
                guard.sessions.get(&req.session_id).ok_or(STALE)?,
                fields,
                &req,
            )?;
            if !Arc::ptr_eq(&print, &active) {
                return Err(STALE.into());
            }
            let mut pending = print.pending.lock().map_err(|_| STALE)?;
            let mut receipts = fields.source_ranges.lock().map_err(|_| STALE)?;
            if pending.as_ref() != Some(&review) {
                return Err(STALE.into());
            }
            if receipts.len() >= 256 {
                return Err("本次会话选区记录已满，请保存模板后重新打开".into());
            }
            let token = uuid::Uuid::new_v4().to_string();
            receipts.insert(
                token.clone(),
                super::super::fields::ConfirmedSourceRange {
                    review_id: review.review_id,
                    span,
                    style,
                    mode: input.heading_numbering_mode,
                },
            );
            *pending = None;
            Ok(crate::models::StudioDirectChanges {
                base_hash,
                source_range: Some(token),
                operations: vec![],
            })
        })
    }
}

#[cfg(test)]
#[path = "studio_source_range_tests.rs"]
mod tests;
