//! A reference can support an inspection of physical cuts. It cannot
//! authorize an edit, substitute for an authoring render or supply XML.
use super::{StudioFields, StudioSessionEntry, TemplateStudioSessionManager, STALE};
use crate::models::{
    DocxBodyChildKind, DocxBodyStructureReport, StudioPageMode, StudioPagination,
    StudioSourceRangeRequest as Request, StudioSourceRangeReview as Review, StudioWordLayout,
    StudioWordOwner, StudioWordUnit, StudioWordUnitKind as Kind, StudioWordZone,
};
use crate::template_pkg::inspect_docx_body_structure_bytes;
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
            let report = inspect_docx_body_structure_bytes(&fields.bytes)?;
            let review = print.check(&req, &report)?;
            if !Arc::ptr_eq(&print, &printed()?) {
                return Err(STALE.into());
            }
            Ok(review)
        })
    }
}

#[cfg(test)]
#[path = "studio_source_range_tests.rs"]
mod tests;
