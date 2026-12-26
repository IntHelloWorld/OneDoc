//! Shared Studio bake for in-memory page projections and saved templates.
//! Callers own source validation, publication and disk concurrency checks.
use crate::docx_compiler::{
    self, SharedStyleConflictStrategy, TemplateBakeOutcome, TemplateBakeRequest,
};
use crate::docx_inspector;
use crate::models::{
    DotxMetadata, DotxRoleMap, DotxTemplateEntry, StyleProfile, TemplateSkeleton, TemplateSnippet,
};
use crate::template_pkg::{self, ONEDOC_META_VERSION};

fn non_empty_vec<T: Clone>(items: &[T]) -> Option<Vec<T>> {
    if items.is_empty() {
        None
    } else {
        Some(items.to_vec())
    }
}

pub(crate) fn resolve_next_skeleton(
    existing: Option<TemplateSkeleton>,
    incoming: Option<TemplateSkeleton>,
    clear: bool,
) -> Option<TemplateSkeleton> {
    if clear {
        None
    } else {
        incoming.or(existing)
    }
}

pub(crate) fn resolve_next_snippets(
    existing: Option<Vec<TemplateSnippet>>,
    incoming: Option<Vec<TemplateSnippet>>,
    clear: bool,
) -> Option<Vec<TemplateSnippet>> {
    if clear {
        None
    } else {
        incoming.or(existing)
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn bake_sanitized_shell_to_dotx(
    mut shell: template_pkg::SanitizedDotxShell,
    target_id: &str,
    profile: &StyleProfile,
    fallback_base_profile: Option<&StyleProfile>,
    role_map_override: Option<&DotxRoleMap>,
    heading_numbering_mode: Option<&str>,
    skeleton_req: Option<TemplateSkeleton>,
    clear_skeleton: bool,
    snippets_req: Option<Vec<TemplateSnippet>>,
    clear_snippets: bool,
    clear_existing_item_id: bool,
    source_kind_override: Option<&str>,
    conflict_strategy: SharedStyleConflictStrategy,
) -> Result<(Vec<u8>, DotxTemplateEntry, TemplateBakeOutcome), String> {
    let slot_meta = shell.managed_slot_meta().clone();
    if clear_existing_item_id {
        shell.existing_item_id = None;
        shell.doc_props_custom.template_id = None;
        shell.doc_props_custom.shell_hash = None;
        shell.doc_props_custom.meta_version = None;
    }

    let existing_meta = shell.existing_meta.clone();
    let bake_base = existing_meta
        .as_ref()
        .map(|m| m.profile.clone())
        .or_else(|| fallback_base_profile.cloned())
        .unwrap_or_else(|| profile.clone());

    let base_role_map = role_map_override
        .cloned()
        .or_else(|| existing_meta.as_ref().map(|m| m.role_map.clone()))
        .unwrap_or_default();

    let bake_request = TemplateBakeRequest {
        base_profile: &bake_base,
        effective_profile: profile,
        role_map: &base_role_map,
        conflict_strategy,
    };
    let stories = if source_kind_override == Some(template_pkg::authoring::WRITING) {
        docx_compiler::StoryUpdate::Direct {
            independent_even_footer: bake_base.header_footer != profile.header_footer
                && docx_inspector::independent_even_footer(&shell)?,
        }
    } else {
        docx_compiler::StoryUpdate::Rebuild
    };
    let bake_outcome =
        docx_compiler::bake_studio_style_into_shell(&mut shell, &bake_request, stories)?;

    let (numbering, fonts) = docx_inspector::inspect_studio_shell_safety(
        &shell,
        profile,
        &bake_outcome.updated_role_map,
    );

    let next_skeleton = resolve_next_skeleton(
        existing_meta.as_ref().and_then(|m| m.skeleton.clone()),
        skeleton_req,
        clear_skeleton,
    );
    let next_snippets = resolve_next_snippets(
        existing_meta.as_ref().and_then(|m| m.snippets.clone()),
        snippets_req,
        clear_snippets,
    );
    template_pkg::validate_template_payload(next_skeleton.as_ref(), next_snippets.as_deref())?;

    let mut next_dn = existing_meta
        .as_ref()
        .and_then(|m| m.double_numbering.clone())
        .unwrap_or(numbering);
    bake_request.record_heading_indent_edits(&mut next_dn);
    if let Some(mode) = heading_numbering_mode {
        next_dn.recommended_choice = mode.to_string();
    }

    template_pkg::canonicalize_dotx_shell_doc_rels(&mut shell);
    let shell_hash = template_pkg::compute_shell_hash(&shell);
    let source_kind = source_kind_override
        .map(str::to_string)
        .or_else(|| existing_meta.as_ref().map(|m| m.source_kind.clone()))
        .unwrap_or_else(|| "external_dotx".to_string());
    let item_id = if clear_existing_item_id {
        None
    } else {
        existing_meta
            .as_ref()
            .and_then(|m| m.custom_xml_item_id.clone())
            .or_else(|| shell.existing_item_id.clone())
    };

    let meta = DotxMetadata {
        template_id: target_id.to_string(),
        shell_hash,
        meta_version: existing_meta
            .as_ref()
            .map(|m| m.meta_version.max(ONEDOC_META_VERSION))
            .unwrap_or(ONEDOC_META_VERSION),
        source_kind,
        profile: profile.clone(),
        role_map: bake_outcome.updated_role_map.clone(),
        fonts,
        double_numbering: Some(next_dn),
        slot_meta: Some(slot_meta),
        fields: non_empty_vec(&shell.fields),
        diagnostics: non_empty_vec(&shell.diagnostics),
        custom_xml_item_id: item_id,
        skeleton: next_skeleton,
        snippets: next_snippets,
    };

    let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
    let mut entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
    entry.warnings.extend(bake_outcome.warnings.clone());
    Ok((clean_bytes, entry, bake_outcome))
}
