//! One in-memory conversion and bake for editable master pages and direct save.
//! No source paths, library writes, or caller-provided document trees.
use super::studio_bake::bake_sanitized_shell_to_dotx;
use super::StudioFields;
use crate::common::crypto::sha256_hex;
use crate::docx_compiler::{
    compile_read_only_native_docx, EmissionLedger, SharedStyleConflictStrategy, TemplateBakeOutcome,
};
use crate::docx_inspector::ReviewSource;
use crate::models::{
    DocBlock, DocDocument, StudioDirectChanges, StudioDirectDraft, StudioDirectProtection,
    StudioFieldForm, StudioPageMode, StyleProfile,
};
use crate::od_format;
use crate::style_store;
use crate::template_pkg::{self, authoring};
use std::collections::BTreeMap;

mod edits;
pub mod multi_body;
pub(crate) mod ownership;
pub mod ranges;

pub(crate) struct PreparedMaster {
    pub(crate) bytes: Vec<u8>,
    pub(crate) base_hash: String,
    pub(crate) owners: Option<ownership::Ownership>,
    pub(crate) master: authoring::OpenMaster,
    pub(crate) outcome: TemplateBakeOutcome,
    settings: crate::models::StudioPageSettings,
}

pub(crate) fn initialize_writing(
    doc: &mut DocDocument,
    master: &authoring::OpenMaster,
) -> Result<Option<crate::models::WritingPolicy>, String> {
    let blocks = master.projected_blocks();
    let old_ids = blocks.iter().map(|b| b.id().to_owned()).collect::<Vec<_>>();
    doc.blocks = authoring::writing_blocks(blocks);
    let form = master
        .form
        .clone()
        .map(|source| crate::models::WritingFieldForm::initialize(source, &old_ids, doc))
        .transpose()?;
    let guarded = master.protection.is_some() || form.is_some();
    let canonical = validate_projection(&doc.blocks)?;
    if guarded {
        doc.blocks = canonical;
        let protection =
            master
                .protection
                .clone()
                .unwrap_or_else(|| authoring::writing::Protection {
                    prefix_ids: vec![],
                    suffix_ids: vec![],
                    editable_field_keys: vec![],
                });
        Ok(Some(protection.bind(doc, form)?))
    } else {
        Ok(None)
    }
}

/// Exercise the same substitution and disk round trip as creation before a
/// field-bearing master can be published or accepted from the library.
pub(crate) fn validate_master(master: &authoring::OpenMaster) -> Result<(), String> {
    validate_projection(&master.blocks)?;
    if master.form.is_some() || !master.example_ids.is_empty() {
        let mut doc = DocDocument {
            id: "preflight".into(),
            title: String::new(),
            style_profile_id: String::new(),
            blocks: Vec::new(),
            fields: None,
            updated_at: String::new(),
        };
        initialize_writing(&mut doc, master)?;
    }
    Ok(())
}

fn validate_projection(blocks: &[DocBlock]) -> Result<Vec<DocBlock>, String> {
    let xml = od_format::try_document_to_od_xml(blocks, None)?;
    let mut parsed = od_format::od_xml_to_document(&xml)?;
    if parsed.blocks.len() != blocks.len()
        || !parsed.warnings.is_empty()
        || od_format::try_document_to_od_xml(&parsed.blocks, None)? != xml
    {
        return Err("普通内容不能无损写入文档，请检查图片、表格和段落格式".into());
    }
    // A blank line or a plain heading can have more than one equivalent
    // run representation. Bind fixed objects to the exact disk representation.
    for (block, original) in parsed.blocks.iter_mut().zip(blocks) {
        *block.id_mut() = original.id().into();
    }
    Ok(parsed.blocks)
}

pub(crate) fn prepare(
    fields: &StudioFields,
    profile: StyleProfile,
    mode: Option<&str>,
    changes: Option<StudioDirectChanges>,
) -> Result<PreparedMaster, String> {
    let prepared = build_master(fields, profile, mode, changes, None)?;
    if prepared.owners.is_none() {
        validate_master(&prepared.master)?;
    }
    Ok(prepared)
}

pub(super) fn native_layout_key(profile: &StyleProfile) -> String {
    let mut layout = profile.clone();
    layout.id.clear();
    layout.name.clear();
    layout.category.clear();
    layout.description.clear();
    style_store::compute_style_hash(&layout)
}

pub(super) fn preflight_source_range(
    fields: &StudioFields,
    mut profile: StyleProfile,
    mode: Option<&str>,
    ranges: Vec<std::ops::Range<usize>>,
) -> Result<String, String> {
    profile.id = fields.direct_draft_id()?;
    let prepared = build_master(fields, profile, mode, None, Some(ranges))?;
    if prepared.owners.is_none() {
        validate_master(&prepared.master)?;
    }
    Ok(prepared.base_hash)
}

fn build_master(
    fields: &StudioFields,
    mut profile: StyleProfile,
    mode: Option<&str>,
    changes: Option<StudioDirectChanges>,
    initial_range: Option<Vec<std::ops::Range<usize>>>,
) -> Result<PreparedMaster, String> {
    let draft_id = fields.direct_draft_id()?;
    let range = match changes.as_ref().and_then(|c| c.source_range.as_ref()) {
        None => initial_range,
        Some(id) => Some(
            fields
                .source_ranges
                .lock()
                .map_err(|_| "原稿选区记录已损坏")?
                .get(id)
                .filter(|proof| {
                    proof.style == native_layout_key(&profile) && proof.mode.as_deref() == mode
                })
                .map(|proof| proof.spans.clone())
                .ok_or("请重新确认原稿选区")?,
        ),
    };
    if let Some(changes) = &changes {
        let count = range.as_ref().filter(|spans| spans.len() > 1).map(Vec::len);
        if changes.source_region_count != count {
            return Err("原稿划区数量与确认结果不符，请重新选择".into());
        }
    }
    if range.is_none() && fields.source_first {
        return Err("请先确认原稿选区".into());
    }
    if range.is_some() && !fields.unassigned_source() {
        return Err("该会话不支持原稿划区".into());
    }
    if mode.is_some_and(|mode| !matches!(mode, "suppress" | "native" | "none")) {
        return Err("标题编号策略无效".into());
    }
    style_store::validate_style_profile(&profile)?;
    let (range, multiple) = match range {
        Some(mut spans) if spans.len() == 1 => (spans.pop(), None),
        Some(spans) => (None, Some(spans)),
        None => (None, None),
    };
    let mut caches = BTreeMap::new();
    let mut owners = None;
    let (shell, mut blocks, mut protection, mut form, mut example_ids) = match &fields.library {
        Some(source) => {
            let master = if source.multi_body {
                let (view, partition) =
                    open_partition(&fields.bytes, &source.info.template_revision)?;
                owners = Some(partition);
                view
            } else {
                authoring::open(&fields.bytes)?
            };
            (
                master.shell,
                master.blocks,
                master.protection,
                master.form,
                master.example_ids,
            )
        }
        None if multiple.is_some() => {
            super::check_print_source(&fields.bytes)?;
            let spans = multiple.ok_or("原稿写作区已失效")?;
            let checked = authoring::CheckedNativeSpans::new(&fields.bytes, spans)?;
            let shell = authoring::regions::layout(&checked)?;
            crate::docx_inspector::direct_page(&shell, &mut profile);
            let groups = crate::docx_inspector::convert_for_review(
                ReviewSource::Selected(&checked),
                &mut profile,
                &mut caches,
                mode,
            )?;
            if !caches.is_empty() {
                return Err("原生写作区不能包含自动目录".into());
            }
            let body = authoring::regions::partition(&checked, &shell, groups, &draft_id)?;
            let partition = ownership::Ownership::from_body(&body);
            let blocks: Vec<_> = body.owners.into_iter().flat_map(|o| o.blocks).collect();
            let edges = partition.edges(&blocks);
            owners = Some(partition);
            (shell, blocks, edges, None, vec![])
        }
        None => {
            super::check_print_source(&fields.bytes)?;
            let mut convert = |shell: &template_pkg::SanitizedDotxShell,
                               input: ReviewSource<'_>|
             -> Result<Vec<DocBlock>, String> {
                crate::docx_inspector::direct_page(shell, &mut profile);
                let groups = crate::docx_inspector::convert_for_review(
                    input,
                    &mut profile,
                    &mut caches,
                    mode,
                )?;
                let [blocks]: [Vec<DocBlock>; 1] = groups
                    .try_into()
                    .map_err(|_| "当前模板只能保存一个连续正文区".to_string())?;
                Ok(blocks)
            };
            let (mut blocks, shell) = if let Some(span) = &range {
                let (shell, checked) = authoring::native_slot(&fields.bytes, span.start, span.end)?;
                (convert(&shell, ReviewSource::Selected(&checked))?, shell)
            } else {
                let source = authoring::DirectSource::open(&fields.bytes)?;
                (
                    convert(source.shell(), ReviewSource::Whole(&fields.bytes))?,
                    source.into_single_section()?,
                )
            };
            // Source order is immutable within the session. The importer normally
            // mints new IDs, so bind each ordinal to this pinned source instead.
            let scope = match range {
                Some(span) => format!("{draft_id}:{}:{}", span.start, span.end),
                None => draft_id.clone(),
            };
            for (index, block) in blocks.iter_mut().enumerate() {
                let key = sha256_hex(format!("{scope}:{index}").as_bytes());
                *block.id_mut() = format!("b-{}", &key[..32]);
            }
            (shell, blocks, None, None, vec![])
        }
    };
    // Save As rewrites the profile identity. The observed content, native
    // draft identity and session stay constant through every replay.
    let baseline = (
        &fields.session_id,
        draft_id,
        &blocks,
        &protection,
        &form,
        &example_ids,
    );
    let base_hash = sha256_hex(&serde_json::to_vec(&baseline).map_err(|e| e.to_string())?);
    let base_profile = shell
        .existing_meta
        .as_ref()
        .map_or_else(|| profile.clone(), |m| m.profile.clone());
    if shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag {
        if native_layout_key(&base_profile) != native_layout_key(&profile) {
            return Err("原稿固定区的版式和样式不能重写".into());
        }
        if let (Some(meta), Some(choice)) = (&shell.existing_meta, mode) {
            let saved = meta
                .double_numbering
                .as_ref()
                .map(|n| n.recommended_choice.as_str());
            if saved != Some(choice) {
                return Err("原稿固定区的标题编号策略不能重写".into());
            }
        }
    }
    let prior_contents = caches
        .into_iter()
        .map(|(i, rows)| (blocks[i].id().to_owned(), rows))
        .collect();
    if let Some(changes) = changes {
        if shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag {
            use crate::models::{StudioDirectOperation as Op, StudioExampleAction};
            let fixed: std::collections::HashSet<_> = owners
                .iter()
                .flat_map(|p| p.visible(&blocks))
                .filter(|o| o.fixed)
                .flat_map(|o| o.block_ids)
                .collect();
            for op in &changes.operations {
                match op {
                    Op::Update { id, .. } if fixed.contains(id) => {
                        return Err("[OD_PROTECTED] 不能修改原生固定内容".into());
                    }
                    Op::Update { block, .. }
                        if matches!(
                            block.as_ref(),
                            DocBlock::Title { .. }
                                | DocBlock::Subtitle { .. }
                                | DocBlock::Heading { .. }
                                | DocBlock::Paragraph { artwork: None, .. }
                        ) => {}
                    // Neither the partition nor any field can be changed by
                    // an example operation. Replay checks the exact range
                    // and, for v5, a single writable owner.
                    Op::SetExamples(change)
                        if matches!(
                            change.action,
                            StudioExampleAction::Mark | StudioExampleAction::Restore
                        ) && change.unlock_ids.is_empty()
                            && change.unbind_ids.is_empty() => {}
                    Op::Bind {
                        id,
                        definition: Some(_),
                        ..
                    }
                    | Op::EditField { id, .. }
                    | Op::Unbind { id, .. }
                        if fixed.contains(id) => {}
                    _ => {
                        return Err(concat!(
                            "保留原稿固定区的模板仅支持在可编辑区修改文字、标记或恢复示例，",
                            "或在多区模板的固定内容中设置独立填写项"
                        )
                        .into())
                    }
                }
            }
        }
        edits::apply(
            &mut blocks,
            ownership::Replay {
                base: &base_hash,
                receipts: &fields.receipts,
                owners: &mut owners,
            },
            changes,
            &mut protection,
            &mut form,
            &mut profile,
            &mut example_ids,
        )?;
    }
    style_store::validate_style_profile(&profile)?;
    profile.validate_layout_references(&blocks)?;
    let header_footer_lock = template_pkg::inspect_header_footer_lock(&shell);
    if header_footer_lock.locked
        && (base_profile.header_footer != profile.header_footer
            || blocks.iter().any(|b| {
                matches!(
                    b,
                    DocBlock::SectionBreak {
                        header_text: Some(_),
                        ..
                    } | DocBlock::SectionBreak {
                        footer_text: Some(_),
                        ..
                    } | DocBlock::SectionBreak {
                        different_first_page: Some(_),
                        ..
                    } | DocBlock::SectionBreak {
                        page_number_style: Some(_),
                        ..
                    }
                )
            }))
    {
        return Err("复杂页眉或页脚已锁定，不能覆盖或重置其内容".into());
    }
    let settings = crate::models::StudioPageSettings {
        page: profile.page.clone(),
        header_footer: profile.header_footer.clone(),
        header_footer_lock,
        prior_contents,
        printed_labels: BTreeMap::new(),
        native_levels: vec![],
        native_prefixes: BTreeMap::new(),
    };
    let (writing, _, outcome) = bake_sanitized_shell_to_dotx(
        shell,
        &profile.id,
        &profile,
        Some(&base_profile),
        None,
        mode,
        None,
        true,
        None,
        true,
        true,
        Some(authoring::WRITING),
        SharedStyleConflictStrategy::Reject,
    )?;
    // A plain heading omits redundant run segmentation on the wire.
    // Verify both the canonical content and the exact fixed identities.
    let canonical = serde_json::to_vec(&(&blocks, &protection, &form, &example_ids))
        .map_err(|e| e.to_string())?;
    let (bytes, prospective) = if let Some(plan) = &owners {
        let body = plan.body(&blocks, &form, &example_ids)?;
        let bytes = multi_body::build_master(&writing, &body)?;
        let reopened = authoring::multi_body::open_master(
            &bytes,
            &template_pkg::compute_template_revision(&bytes),
        )?;
        let (view, _) = partition_view(reopened)?;
        (bytes, view)
    } else {
        let bytes = authoring::encode_master(&writing, blocks, protection, form, example_ids)?;
        let prospective = authoring::open(&bytes)?;
        (bytes, prospective)
    };
    let entry = &prospective.entry;
    if entry.id != profile.id
        || serde_json::to_vec(&(
            &prospective.blocks,
            &prospective.protection,
            &prospective.form,
            &prospective.example_ids,
        ))
        .map_err(|e| e.to_string())?
            != canonical
        || style_store::compute_style_hash(&profile)
            != style_store::compute_style_hash(&entry.profile)
    {
        return Err("可编辑模板重开校验失败".into());
    }

    Ok(PreparedMaster {
        owners,
        bytes,
        settings,
        base_hash,
        master: prospective,
        outcome,
    })
}

pub(crate) fn checked_partition(
    package: authoring::multi_body::OpenMaster,
) -> Result<authoring::OpenMaster, String> {
    partition_view(multi_body::check_master(package)?.into_package()).map(|(view, _)| view)
}

fn open_partition(
    bytes: &[u8],
    revision: &str,
) -> Result<(authoring::OpenMaster, ownership::Ownership), String> {
    partition_view(multi_body::open_master(bytes, revision)?.into_package())
}

// A flat view is used only to address ordinary Studio operations and compile
// author pages. It must never be passed to single-span writing creation.
fn partition_view(
    package: authoring::multi_body::OpenMaster,
) -> Result<(authoring::OpenMaster, ownership::Ownership), String> {
    let ownership = ownership::Ownership::from_body(&package.body);
    let blocks: Vec<_> = package
        .body
        .owners
        .into_iter()
        .flat_map(|o| o.blocks)
        .collect();
    let (shell, _) = template_pkg::validate_managed_odtpl_bytes(&package.shell_bytes)?;
    let view = authoring::OpenMaster {
        entry: package.entry,
        protection: ownership.edges(&blocks),
        blocks,
        shell,
        writing_bytes: package.shell_bytes,
        form: package.body.form,
        example_ids: package.body.example_ids,
    };
    Ok((view, ownership))
}

fn representative_values(doc: &mut DocDocument, form: StudioFieldForm) -> Result<(), String> {
    let changes = form.for_complete_proof(&doc.blocks)?;
    if changes.occurrences.is_empty() {
        return Ok(());
    }
    let ids = doc
        .blocks
        .iter()
        .map(|b| b.id().to_owned())
        .collect::<Vec<_>>();
    let projected = crate::models::WritingFieldForm::initialize(changes, &ids, doc)?;
    projected.project(doc)
}

pub(crate) struct CompiledMaster {
    starting: Option<StartingProof>,
    regions: Option<authoring::regions::Regions>,
    pub owners: Option<Vec<crate::models::StudioRangeOwner>>,
    pub(super) shell: template_pkg::SanitizedDotxShell,
    numbering_mode: Option<String>,
    pub effective_profile: StyleProfile,
    pub settings: crate::models::StudioPageSettings,
    pub origin: crate::docx_compiler::NativeTocOrigin,
    pub bytes: Vec<u8>,
    pub doc: DocDocument,
    pub ledger: EmissionLedger,
    pub base_hash: String,
    pub protection: Option<StudioDirectProtection>,
    pub form: Option<StudioFieldForm>,
    pub example_ids: Vec<String>,
}

struct StartingProof {
    writing: multi_body::OpenWriting,
    assets: std::collections::HashMap<String, Vec<u8>>,
}

fn print(
    starting: Option<&StartingProof>,
    regions: Option<&authoring::regions::Regions>,
    doc: &DocDocument,
    profile: &StyleProfile,
    shell: &template_pkg::SanitizedDotxShell,
    mode: Option<&str>,
    hints: Option<&crate::models::FieldCacheHints>,
) -> Result<
    (
        Vec<u8>,
        EmissionLedger,
        crate::docx_compiler::NativeTocOrigin,
    ),
    String,
> {
    let probe = std::sync::OnceLock::new();
    let (bytes, ledger) = if let Some(proof) = starting {
        let outline =
            crate::numbering::multi_body_outline(proof.writing.policy(), doc, &profile.numbering)?;
        let (bytes, _, ledger) = crate::docx_compiler::compile_multi_body(
            &proof.writing,
            doc,
            &proof.assets,
            &outline,
            hints,
            crate::docx_compiler::BookmarkInjectionMode::Preview,
            Some(&probe),
        )?;
        (bytes, ledger)
    } else {
        compile_read_only_native_docx(doc, profile, shell, mode, hints, &probe, regions)?
    };
    Ok((
        bytes,
        ledger,
        probe.into_inner().ok_or("未取得目录页码起点")?,
    ))
}

impl CompiledMaster {
    /// Keep one frozen projection across measurement rounds. A second
    /// construction would assign fresh writing IDs and invalidate all hints.
    pub(super) fn recompile(
        &mut self,
        hints: &crate::models::FieldCacheHints,
    ) -> Result<(), String> {
        (self.bytes, self.ledger, self.origin) = print(
            self.starting.as_ref(),
            self.regions.as_ref(),
            &self.doc,
            &self.effective_profile,
            &self.shell,
            self.numbering_mode.as_deref(),
            Some(hints),
        )?;
        Ok(())
    }
}

pub(crate) fn compile(
    fields: &StudioFields,
    mut draft: StudioDirectDraft,
    view: StudioPageMode,
    hints: Option<&crate::models::FieldCacheHints>,
) -> Result<CompiledMaster, String> {
    draft.effective_profile.id = fields.direct_draft_id()?;
    let mode = draft.heading_numbering_mode.as_deref();
    let PreparedMaster {
        master,
        owners,
        bytes: master_bytes,
        base_hash,
        mut settings,
        ..
    } = match view {
        StudioPageMode::Reference => return Err("原稿不能使用模板编辑草稿".into()),
        StudioPageMode::Authoring | StudioPageMode::Complete => {
            prepare(fields, draft.effective_profile, mode, draft.changes)?
        }
        StudioPageMode::Starting => {
            // Construction below performs the normal field and writing
            // preflight on the actual instance passed to the compiler.
            let prepared =
                build_master(fields, draft.effective_profile, mode, draft.changes, None)?;
            validate_projection(&prepared.master.blocks)?;
            prepared
        }
    };
    if let Some(report) = master.entry.double_numbering.as_ref().filter(|r| {
        r.has_native_heading_numbering
            && mode.map_or(r.recommended_choice != "suppress", |m| m == "native")
    }) {
        settings.native_levels = report
            .affected_roles
            .iter()
            .filter_map(|hit| match hit.role.as_str() {
                "h1" => Some(1),
                "h2" => Some(2),
                "h3" => Some(3),
                "h4" => Some(4),
                _ => None,
            })
            .collect();
    }
    let mut doc = DocDocument {
        id: super::studio_session::studio_draft_doc_key(&fields.session_id),
        title: master.entry.name.clone(),
        style_profile_id: master.entry.id.clone(),
        blocks: Vec::new(),
        fields: None,
        updated_at: String::new(),
    };
    let authoring = view == StudioPageMode::Authoring;
    let mut starting = None;
    let mut regions = match &owners {
        Some(plan)
            if view != StudioPageMode::Starting
                && master.shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag =>
        {
            let body = plan.body(&master.blocks, &master.form, &master.example_ids)?;
            Some(authoring::regions::Regions::master(&master.shell, &body)?)
        }
        _ => None,
    };
    let visible = owners
        .as_ref()
        .filter(|_| authoring)
        .map(|p| p.visible(&master.blocks));
    if view == StudioPageMode::Starting && owners.is_some() {
        let checked = multi_body::open_master(
            &master_bytes,
            &template_pkg::compute_template_revision(&master_bytes),
        )?;
        let instance = checked.initialize_writing(&doc.title, "")?;
        doc = instance.initial.doc;
        let writing = multi_body::verify_writing(
            &instance.snapshot,
            &instance.revision,
            &doc,
            &instance.initial.assets,
        )?;
        starting = Some(StartingProof {
            writing,
            assets: instance.initial.assets.into_iter().collect(),
        });
    } else if view == StudioPageMode::Starting {
        let policy = initialize_writing(&mut doc, &master)?;
        if let Some(form) = policy.and_then(|p| p.form) {
            form.project(&mut doc)?;
        }
    } else {
        doc.blocks = master.blocks;
        if view == StudioPageMode::Complete {
            if let Some(form) = &master.form {
                representative_values(&mut doc, form.clone())?;
                if let Some(original) = &regions {
                    regions = Some(original.printed(&doc, true)?);
                }
            }
        }
    }
    if !authoring {
        settings.prior_contents.clear();
    }
    let (bytes, ledger, origin) = print(
        starting.as_ref(),
        regions.as_ref(),
        &doc,
        &master.entry.profile,
        &master.shell,
        mode,
        hints,
    )?;
    Ok(CompiledMaster {
        owners: visible,
        starting,
        regions,
        shell: master.shell,
        numbering_mode: draft.heading_numbering_mode,
        origin,
        settings,
        effective_profile: master.entry.profile,
        bytes,
        doc,
        ledger,
        base_hash,
        form: master.form.filter(|_| authoring),
        example_ids: if authoring {
            master.example_ids
        } else {
            Vec::new()
        },
        protection: master
            .protection
            .filter(|_| authoring)
            .map(|p| StudioDirectProtection {
                prefix_ids: p.prefix_ids,
                suffix_ids: p.suffix_ids,
                editable_field_keys: p.editable_field_keys,
            }),
    })
}
