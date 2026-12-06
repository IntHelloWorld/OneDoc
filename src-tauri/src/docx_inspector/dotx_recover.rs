use super::dotx_inspect::inspect_sanitized_dotx_shell;
use super::style_analysis::analyze_docx_styles;
use crate::models::{DotxMetadata, DotxTemplateEntry, StyleProfile};
use crate::template_pkg::{
    compute_shell_hash, load_dotx_bytes, read_dotx_entry_from_bytes, sanitize_dotx_bytes,
    validate_template_id, write_sanitized_dotx_bytes, ONEDOC_META_VERSION,
};
use std::path::Path;
use uuid::Uuid;

fn non_empty_vec<T>(items: &[T]) -> Option<Vec<T>>
where
    T: Clone,
{
    if items.is_empty() {
        None
    } else {
        Some(items.to_vec())
    }
}

fn meta_to_entry(
    meta: DotxMetadata,
    warnings: Vec<String>,
    shell_refreshed: Option<bool>,
) -> DotxTemplateEntry {
    DotxTemplateEntry {
        id: meta.template_id,
        name: meta.profile.name.clone(),
        description: meta.profile.description.clone(),
        category: meta.profile.category.clone(),
        shell_hash: meta.shell_hash,
        source_kind: meta.source_kind,
        profile: meta.profile,
        role_map: meta.role_map,
        fonts: meta.fonts,
        warnings,
        double_numbering: meta.double_numbering,
        shell_refreshed,
        slot_meta: meta.slot_meta,
        fields: meta.fields,
        diagnostics: meta.diagnostics,
    }
}

/// Imports or re-syncs a `.dotx` / `.docx` package following E02-T05 4-step dual-channel recovery:
/// (A) `customXml` found & `shellHash` matches -> use directly;
/// (B) `customXml` found & `shellHash` drifted -> re-run `docx_inspector` (`w:name` resolution) and update;
/// (C) `customXml` missing & `docProps/custom.xml` has `onedocTemplateId` -> recover from library or re-analyze;
/// (D) Fresh external template -> analyze via `docx_inspector`, mint ID, and emit dual-channel `.dotx`.
pub fn import_or_refresh_dotx_package(
    raw_bytes: &[u8],
    base_fallback: &StyleProfile,
    name_hint: &str,
    templates_dir: Option<&Path>,
    raw_source_path: Option<&Path>,
    name_override: Option<&str>,
) -> Result<(Vec<u8>, DotxTemplateEntry), String> {
    let shell = sanitize_dotx_bytes(raw_bytes)?;
    let live_hash = compute_shell_hash(&shell);
    let mut warnings = shell.warnings.clone();
    let live_slot_meta = Some(shell.slot_meta.clone());
    let live_fields = non_empty_vec(&shell.fields);
    let live_diags = non_empty_vec(&shell.diagnostics);

    let mut refreshed_flag: Option<bool> = None;

    let mut meta: DotxMetadata = if let Some(existing) = shell.existing_meta.clone() {
        let inherited_item_id = existing
            .custom_xml_item_id
            .clone()
            .or_else(|| shell.existing_item_id.clone());
        if existing.shell_hash == live_hash {
            // Step A: customXml intact & shellHash unchanged
            if existing.double_numbering.is_none() {
                let inspected = inspect_sanitized_dotx_shell(
                    &shell,
                    &existing.profile,
                    &existing.profile.name,
                )?;
                warnings.extend(inspected.warnings);
                DotxMetadata {
                    fonts: if existing.fonts.is_empty() {
                        inspected.fonts
                    } else {
                        existing.fonts
                    },
                    double_numbering: Some(inspected.double_numbering),
                    slot_meta: existing.slot_meta.or(live_slot_meta),
                    fields: existing.fields.or(live_fields),
                    diagnostics: existing.diagnostics.or(live_diags),
                    custom_xml_item_id: inherited_item_id,
                    ..existing
                }
            } else {
                DotxMetadata {
                    slot_meta: existing.slot_meta.or(live_slot_meta),
                    fields: existing.fields.or(live_fields),
                    diagnostics: existing.diagnostics.or(live_diags),
                    custom_xml_item_id: inherited_item_id,
                    ..existing
                }
            }
        } else {
            // Step B: shellHash changed (Word/WPS edit) -> re-run inspector (w:name mapping!)
            let inspected =
                inspect_sanitized_dotx_shell(&shell, &existing.profile, &existing.profile.name)?;
            let mut new_profile = inspected.profile;
            warnings.extend(inspected.warnings);
            new_profile.id = existing.template_id.clone();
            new_profile.name = existing.profile.name.clone();
            new_profile.description = existing.profile.description.clone();
            refreshed_flag = Some(true);
            let source_kind = if existing.source_kind == "ods_migrated" {
                "external_dotx".to_string()
            } else {
                existing.source_kind
            };
            DotxMetadata {
                template_id: existing.template_id,
                shell_hash: live_hash,
                meta_version: existing.meta_version.max(ONEDOC_META_VERSION),
                source_kind,
                profile: new_profile,
                role_map: inspected.role_map,
                fonts: inspected.fonts,
                double_numbering: Some(inspected.double_numbering),
                slot_meta: live_slot_meta,
                fields: live_fields,
                diagnostics: live_diags,
                custom_xml_item_id: inherited_item_id,
            }
        }
    } else if let Some(ref tid) = shell.doc_props_custom.template_id {
        // Step C: customXml stripped, fallback to docProps/custom.xml + local templates library
        let clean_tid = validate_template_id(tid)
            .map(str::to_string)
            .unwrap_or_else(|_| format!("tpl-{}", &Uuid::new_v4().to_string()[..8]));
        let prev_bytes =
            templates_dir.and_then(|dir| load_dotx_bytes(dir, &clean_tid).ok().flatten());
        let recovered = prev_bytes
            .as_deref()
            .and_then(|bytes| read_dotx_entry_from_bytes(bytes).ok());
        let prev_item_id = prev_bytes
            .as_deref()
            .and_then(|bytes| sanitize_dotx_bytes(bytes).ok())
            .and_then(|s| {
                s.existing_item_id
                    .or_else(|| s.existing_meta.and_then(|m| m.custom_xml_item_id))
            });
        let inherited_item_id = shell.existing_item_id.clone().or(prev_item_id);

        if let Some(prev) = recovered {
            if prev.shell_hash == live_hash {
                refreshed_flag = Some(true);
                DotxMetadata {
                    template_id: clean_tid,
                    shell_hash: live_hash,
                    meta_version: ONEDOC_META_VERSION,
                    source_kind: if prev.source_kind == "ods_migrated" {
                        "external_dotx".to_string()
                    } else {
                        prev.source_kind
                    },
                    profile: prev.profile,
                    role_map: prev.role_map,
                    fonts: prev.fonts,
                    double_numbering: prev.double_numbering,
                    slot_meta: prev.slot_meta.or(live_slot_meta),
                    fields: prev.fields.or(live_fields),
                    diagnostics: prev.diagnostics.or(live_diags),
                    custom_xml_item_id: inherited_item_id,
                }
            } else {
                let inspected = inspect_sanitized_dotx_shell(&shell, &prev.profile, &prev.name)?;
                let mut prof = inspected.profile;
                warnings.extend(inspected.warnings);
                prof.id = clean_tid.clone();
                prof.name = prev.name;
                prof.description = prev.description;
                refreshed_flag = Some(true);
                DotxMetadata {
                    template_id: clean_tid,
                    shell_hash: live_hash,
                    meta_version: ONEDOC_META_VERSION,
                    source_kind: "external_dotx".to_string(),
                    profile: prof,
                    role_map: inspected.role_map,
                    fonts: inspected.fonts,
                    double_numbering: Some(inspected.double_numbering),
                    slot_meta: live_slot_meta,
                    fields: live_fields,
                    diagnostics: live_diags,
                    custom_xml_item_id: inherited_item_id,
                }
            }
        } else {
            let inspected = inspect_sanitized_dotx_shell(&shell, base_fallback, name_hint)?;
            let mut prof = inspected.profile;
            warnings.extend(inspected.warnings);
            prof.id = clean_tid.clone();
            refreshed_flag = Some(true);
            DotxMetadata {
                template_id: clean_tid,
                shell_hash: live_hash,
                meta_version: ONEDOC_META_VERSION,
                source_kind: "external_dotx".to_string(),
                profile: prof,
                role_map: inspected.role_map,
                fonts: inspected.fonts,
                double_numbering: Some(inspected.double_numbering),
                slot_meta: live_slot_meta,
                fields: live_fields,
                diagnostics: live_diags,
                custom_xml_item_id: inherited_item_id,
            }
        }
    } else {
        // Step D: Brand-new external template import
        let minted_id = format!("tpl-{}", &Uuid::new_v4().to_string()[..8]);
        let seeded_fallback = raw_source_path
            .and_then(|p| analyze_docx_styles(&p.to_string_lossy(), base_fallback.clone()).ok())
            .map(|a| a.profile)
            .unwrap_or_else(|| base_fallback.clone());

        let inspected = inspect_sanitized_dotx_shell(&shell, &seeded_fallback, name_hint)?;
        let mut prof = inspected.profile;
        warnings.extend(inspected.warnings);
        prof.id = minted_id.clone();
        prof.name = name_hint.to_string();
        prof.description = format!("从外部 Word 母版《{name_hint}》导入的标准 .dotx 模板");
        DotxMetadata {
            template_id: minted_id,
            shell_hash: live_hash,
            meta_version: ONEDOC_META_VERSION,
            source_kind: "external_dotx".to_string(),
            profile: prof,
            role_map: inspected.role_map,
            fonts: inspected.fonts,
            double_numbering: Some(inspected.double_numbering),
            slot_meta: live_slot_meta,
            fields: live_fields,
            diagnostics: live_diags,
            custom_xml_item_id: shell.existing_item_id.clone(),
        }
    };

    if let Some(custom_name) = name_override.map(str::trim).filter(|s| !s.is_empty()) {
        meta.profile.name = custom_name.to_string();
    }
    meta.profile.schema_version = Some(meta.profile.schema_version.unwrap_or(1).max(1));

    let clean_bytes = write_sanitized_dotx_bytes(&shell, &meta)?;
    let entry = meta_to_entry(meta, warnings, refreshed_flag);
    Ok((clean_bytes, entry))
}
