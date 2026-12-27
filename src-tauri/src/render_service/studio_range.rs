//! One pending native review per successful authoring print. Reprinting,
//! cancellation and close retire it with the page ticket. Only a confirmed
//! partition survives in the session to support direct history replay.
use super::{
    draft_hash, DirectPrint, StudioFields, StudioSessionEntry, TemplateStudioSessionManager, STALE,
};
use crate::render_service::studio_authoring::{
    self, multi_body,
    ownership::{self, Ownership},
    ranges::{
        review_range, RangeAction, RangeEdit, RangeReview, RangeRevision,
        StudioRangeAction as Action, StudioRangeRequest as Request, StudioRangeResult as Response,
    },
    PreparedMaster,
};
use crate::template_pkg::{authoring, compute_template_revision};
use uuid::Uuid;

pub(super) struct Pending {
    id: String,
    review: RangeReview,
}

fn printed<'a>(
    entry: Option<&'a mut StudioSessionEntry>,
    fields: &StudioFields,
    req: &Request,
    draft: &str,
) -> Result<&'a mut DirectPrint, String> {
    let entry = entry
        .filter(|entry| {
            fields.matches(&entry.fields)
                && entry
                    .page_request
                    .as_ref()
                    .is_some_and(|(revision, generation)| {
                        *revision == req.revision && generation.to_string() == req.generation
                    })
        })
        .ok_or(STALE)?;
    entry
        .direct_print
        .as_mut()
        .filter(|p| p.draft == draft && p.input == req.input_sha256)
        .ok_or_else(|| STALE.into())
}

fn selection(
    action: &Action,
    master: &authoring::OpenMaster,
    revision: RangeRevision,
) -> Result<RangeEdit, String> {
    let (ids, action) = match action {
        Action::Fix { ids } => (ids, RangeAction::Fix),
        Action::Resize { owner_id, ids } => (
            ids,
            RangeAction::Resize {
                owner_id: owner_id.clone(),
            },
        ),
        Action::Release { owner_id, ids } => (
            ids,
            RangeAction::Release {
                owner_id: owner_id.clone(),
            },
        ),
        Action::Confirm { .. } | Action::Cancel { .. } => return Err(STALE.into()),
    };
    let first = ids.first().ok_or(STALE)?;
    let start = master
        .blocks
        .iter()
        .position(|b| b.id() == first)
        .ok_or(STALE)?;
    let range = master
        .blocks
        .get(start..start.checked_add(ids.len()).ok_or(STALE)?)
        .ok_or(STALE)?;
    if !range.iter().map(|b| b.id()).eq(ids) {
        return Err(STALE.into());
    }
    if !matches!(action, RangeAction::Release { .. })
        && ids.iter().any(|id| master.example_ids.contains(id))
    {
        return Err("[OD_PROTECTED] 请先将选中的示例恢复为普通内容再固定".into());
    }
    Ok(RangeEdit {
        revision,
        action,
        blocks: range.to_vec(),
    })
}

fn preflight(
    prepared: &PreparedMaster,
    after: &multi_body::MasterBody,
    single: bool,
) -> Result<(), String> {
    let master = &prepared.master;
    if !single {
        multi_body::build_master(&master.writing_bytes, after)?;
        return Ok(());
    }
    // Last release is a separate, explicit attempt to represent the complete
    // graph with one writable span. Never flatten an incompatible v4 body.
    if after.owners.iter().filter(|o| !o.fixed).count() != 1 {
        return Err(STALE.into());
    }
    if after
        .owners
        .iter()
        .filter(|o| o.fixed)
        .flat_map(|o| &o.blocks)
        .any(|b| !crate::models::whole_unit(b))
    {
        return Err("[OD_PROTECTED] 旧版模板无法完整编辑剩余的固定范围".into());
    }
    let edges = Ownership::from_body(after).edges(&master.blocks);
    let bytes = authoring::encode_master(
        &master.writing_bytes,
        master.blocks.clone(),
        edges,
        after.form.clone(),
        after.example_ids.clone(),
    )?;
    let reopened = authoring::open(&bytes)?;
    studio_authoring::validate_master(&reopened)
}

impl TemplateStudioSessionManager {
    pub(crate) fn review_studio_range(&self, req: Request) -> Result<Response, String> {
        let draft = draft_hash(&req.direct_draft)?;
        {
            let mut guard = self.inner.lock().map_err(|_| STALE)?;
            let entry = guard.sessions.get_mut(&req.session_id).ok_or(STALE)?;
            let fields = entry.fields.clone();
            printed(Some(entry), &fields, &req, &draft)?;
        }
        self.with_fields(&req.session_id, 0, |fields| {
            let pending = {
                let mut guard = self.inner.lock().map_err(|_| STALE)?;
                let current = printed(
                    guard.sessions.get_mut(&req.session_id),
                    fields,
                    &req,
                    &draft,
                )?;
                if let Action::Cancel { review_id } | Action::Confirm { review_id, .. } =
                    &req.action
                {
                    if current.pending.as_ref().is_none_or(|p| &p.id != review_id) {
                        return Err(STALE.into());
                    }
                }
                current.pending.take()
            };
            if matches!(req.action, Action::Cancel { .. }) {
                return Ok(Response::Cancelled);
            }

            let mut profile = req.direct_draft.effective_profile.clone();
            profile.id = fields.direct_draft_id()?;
            let prepared = studio_authoring::prepare(
                fields,
                profile,
                req.direct_draft.heading_numbering_mode.as_deref(),
                req.direct_draft.changes.clone(),
            )?;
            let master = &prepared.master;
            if master.shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag {
                return Err(
                    "[OD_PROTECTED] 原生固定内容无法无损释放，请在原稿中重新选择写作区".into(),
                );
            }
            let body = ownership::current(
                &prepared.base_hash,
                prepared.owners.as_ref(),
                &master.blocks,
                master.protection.as_ref(),
                &master.form,
                &master.example_ids,
            )?;
            let revision = RangeRevision {
                master_revision: compute_template_revision(&prepared.bytes),
                generation: req.revision,
            };
            if let Action::Confirm { impact, .. } = &req.action {
                let after = pending
                    .ok_or(STALE)?
                    .review
                    .confirm(&body, &revision, impact)?;
                preflight(&prepared, &after, impact.single_writable_span)?;
                let mut prefix = prepared.base_hash;
                if let Some(changes) = &req.direct_draft.changes {
                    for op in &changes.operations {
                        prefix = ownership::digest(&(&prefix, op))?;
                    }
                }
                let approved = ownership::Approved::new(&prefix, &body, &after)?;
                fields.check_disk()?;
                let mut guard = self.inner.lock().map_err(|_| STALE)?;
                let entry = guard.sessions.get_mut(&req.session_id).ok_or(STALE)?;
                printed(Some(entry), fields, &req, &draft)?;
                let receipt = fields.receipts.record(approved)?;
                entry.direct_print = None;
                Ok(Response::Confirmed { receipt })
            } else {
                let edit = selection(&req.action, master, revision.clone())?;
                let review = review_range(&body, &revision, edit)?;
                let review_id = Uuid::new_v4().simple().to_string();
                let impact = Box::new(review.impact().clone());
                fields.check_disk()?;
                let mut guard = self.inner.lock().map_err(|_| STALE)?;
                printed(
                    guard.sessions.get_mut(&req.session_id),
                    fields,
                    &req,
                    &draft,
                )?
                .pending = Some(Pending {
                    id: review_id.clone(),
                    review,
                });
                Ok(Response::Review { review_id, impact })
            }
        })
    }
}
