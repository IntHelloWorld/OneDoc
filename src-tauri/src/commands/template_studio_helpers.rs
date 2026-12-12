use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::docx_compiler::{
    self, SharedStyleConflictStrategy, TemplateBakeOutcome, TemplateBakeRequest,
};
use crate::docx_inspector;
use crate::models::{
    DotxMetadata, DotxRoleMap, DotxTemplateEntry, OdPackagePayload, StudioZoneSelection,
    StyleProfile, TemplateHeaderFooterLockInfo, TemplateLeakAuditReport, TemplateSkeleton,
    TemplateSnippet,
};
use crate::od_format::{self, OdTemplateDotxWrite, OdWriteOptions};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{self, ONEDOC_META_VERSION};

pub(super) fn non_empty_vec<T: Clone>(items: &[T]) -> Option<Vec<T>> {
    if items.is_empty() {
        None
    } else {
        Some(items.to_vec())
    }
}

pub(in crate::commands) fn resolve_od_lookup_id(payload: &OdPackagePayload) -> Option<&str> {
    payload
        .native_template
        .as_ref()
        .map(|t| t.id.trim())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let tid = payload.manifest.template_id.trim();
            (!tid.is_empty()).then_some(tid)
        })
}

pub(in crate::commands) fn empty_builtin_audit_report(
    tid: &str,
    draft_skeleton: Option<&TemplateSkeleton>,
) -> TemplateLeakAuditReport {
    TemplateLeakAuditReport {
        template_id: Some(tid.to_string()),
        shell_hash: None,
        template_revision: None,
        fixed_zone_texts: Vec::new(),
        embedded_images: Vec::new(),
        outline_headings: template_pkg::extract_outline_headings_from_skeleton(draft_skeleton),
        custom_properties: Vec::new(),
        sanitization_notices: Vec::new(),
        header_footer_lock: TemplateHeaderFooterLockInfo::default(),
        doc_props_items: Vec::new(),
    }
}

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

pub(super) fn studio_zone_to_slot_extraction(
    zone: Option<&StudioZoneSelection>,
) -> template_pkg::SlotExtractionRequest {
    match zone {
        None | Some(StudioZoneSelection::AutoCompat) => {
            template_pkg::SlotExtractionRequest::AutoCompat
        }
        Some(StudioZoneSelection::AutoStrict) => template_pkg::SlotExtractionRequest::AutoStrict,
        Some(StudioZoneSelection::UserTopLevelRange {
            start_child_idx,
            end_child_idx_exclusive,
            excluded_ranges,
        }) => template_pkg::SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: *start_child_idx,
            end_child_idx_exclusive: *end_child_idx_exclusive,
            excluded_ranges: excluded_ranges.clone(),
        },
        Some(StudioZoneSelection::StyleOnly) => template_pkg::SlotExtractionRequest::StyleOnly,
    }
}

pub(in crate::commands) fn read_source_file_for_audit(
    path: &Path,
    zone_selection: Option<&StudioZoneSelection>,
) -> Result<(Vec<u8>, template_pkg::SanitizedDotxShell), String> {
    let ext_lower = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext_lower.as_deref() {
        Some(ext @ ("docm" | "dotm")) => {
            return Err(format!(
                "安全拦截：禁止审查或导入含宏模板/文档 (.{ext})，请另存为无宏 .dotx / .docx 或 .odtpl"
            ));
        }
        Some("odtpl") | Some("dotx") | Some("docx") => {}
        _ => {
            return Err("不支持的审查文件格式，仅支持 .odtpl、.dotx 或 .docx".to_string());
        }
    }
    let meta = fs::metadata(path).map_err(|e| format!("无法读取模板文件信息: {e}"))?;
    if !meta.is_file() {
        return Err("指定的模板路径不是普通文件".to_string());
    }
    match ext_lower.as_deref() {
        Some("odtpl") => {
            if meta.len() > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
                return Err("安全拦截：.odtpl 模板包体积超过 8 MiB 上限".to_string());
            }
            let bytes = fs::read(path).map_err(|e| format!("读取 .odtpl 模板失败: {e}"))?;
            if bytes.starts_with(&OLE2_MAGIC) {
                return Err(
                    "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，无法读取模板".to_string(),
                );
            }
            let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
            if shell.existing_meta.is_none() {
                return Err(
                    "该 .odtpl 文件缺少 OneDoc 受管元数据；若这是普通 Word 文档或母版，请通过「从 Word 制作模板」导入"
                        .to_string(),
                );
            }
            Ok((bytes, shell))
        }
        Some("dotx") | Some("docx") => {
            if meta.len() > template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
                return Err("安全拦截：源 Word 模板文件超过 32 MiB 上限".to_string());
            }
            let bytes = fs::read(path).map_err(|e| format!("读取 Word 模板文件失败: {e}"))?;
            if bytes.starts_with(&OLE2_MAGIC) {
                return Err(
                    "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，无法读取模板，请先解除密码保护"
                        .to_string(),
                );
            }
            let slot_mode = studio_zone_to_slot_extraction(zone_selection);
            let shell = template_pkg::sanitize_source_word_bytes_with_mode(&bytes, slot_mode)?;
            Ok((bytes, shell))
        }
        _ => unreachable!(),
    }
}

pub(super) fn parse_conflict_strategy(
    raw: Option<&str>,
) -> Result<SharedStyleConflictStrategy, String> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("reject") | Some("Reject") => Ok(SharedStyleConflictStrategy::Reject),
        Some("split_derived") | Some("splitDerived") | Some("SplitDerived") => {
            Ok(SharedStyleConflictStrategy::SplitDerived)
        }
        Some(other) => Err(format!("不支持的共享样式冲突策略: {other}")),
    }
}

pub(super) fn parse_heading_numbering_mode(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(mode) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if matches!(mode, "native" | "suppress" | "none") {
        Ok(Some(mode.to_string()))
    } else {
        Err("非法标题编号模式，仅支持 native / suppress / none".to_string())
    }
}

pub(super) fn resolve_next_skeleton(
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

pub(super) fn resolve_next_snippets(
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
pub(in crate::commands) fn bake_existing_shell_bytes(
    base_bytes: &[u8],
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
    let shell = template_pkg::sanitize_dotx_bytes(base_bytes)?;
    bake_sanitized_shell_to_dotx(
        shell,
        target_id,
        profile,
        fallback_base_profile,
        role_map_override,
        heading_numbering_mode,
        skeleton_req,
        clear_skeleton,
        snippets_req,
        clear_snippets,
        clear_existing_item_id,
        source_kind_override,
        conflict_strategy,
    )
}

#[allow(clippy::too_many_arguments)]
pub(in crate::commands) fn bake_sanitized_shell_to_dotx(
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
    if clear_existing_item_id {
        shell.existing_item_id = None;
        shell.doc_props_custom.template_id = None;
        shell.doc_props_custom.shell_hash = None;
        shell.doc_props_custom.meta_version = None;
    }

    let existing_meta = shell.existing_meta.clone();
    let inspected_fallback = existing_meta
        .as_ref()
        .map(|m| m.profile.clone())
        .or_else(|| fallback_base_profile.cloned())
        .unwrap_or_else(preset_gov_gbt9704);
    let inspected_before =
        docx_inspector::inspect_sanitized_dotx_shell(&shell, &inspected_fallback, &profile.name)?;

    let bake_base = existing_meta
        .as_ref()
        .map(|m| m.profile.clone())
        .or_else(|| fallback_base_profile.cloned())
        .unwrap_or_else(|| inspected_before.profile.clone());

    let base_role_map = role_map_override
        .cloned()
        .or_else(|| existing_meta.as_ref().map(|m| m.role_map.clone()))
        .unwrap_or_else(|| inspected_before.role_map.clone());

    let bake_outcome = docx_compiler::bake_style_into_shell(
        &mut shell,
        &TemplateBakeRequest {
            base_profile: &bake_base,
            effective_profile: profile,
            role_map: &base_role_map,
            conflict_strategy,
        },
    )?;

    let inspected_after =
        docx_inspector::inspect_sanitized_dotx_shell(&shell, profile, &profile.name)?;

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
        .or(Some(inspected_after.double_numbering));
    if let Some(mode) = heading_numbering_mode {
        if let Some(ref mut dn) = next_dn {
            dn.recommended_choice = mode.to_string();
        }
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
        fonts: if inspected_after.fonts.is_empty() {
            shell.fonts.clone()
        } else {
            inspected_after.fonts
        },
        double_numbering: next_dn,
        slot_meta: Some(shell.slot_meta.clone()),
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

pub(super) fn build_fresh_dotx_from_profile(
    profile: &StyleProfile,
    source_kind: &str,
    skeleton: Option<TemplateSkeleton>,
    snippets: Option<Vec<TemplateSnippet>>,
) -> Result<(Vec<u8>, DotxTemplateEntry, TemplateBakeOutcome), String> {
    let seed = docx_compiler::build_builtin_shell_seed(profile)?;
    let clean_bytes = template_pkg::build_builtin_dotx_from_parts_with_payload(
        seed,
        source_kind,
        None,
        skeleton,
        snippets,
    )?;
    let entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
    let outcome = TemplateBakeOutcome {
        updated_role_map: entry.role_map.clone(),
        split_roles: Vec::new(),
        header_footer_locked: false,
        warnings: Vec::new(),
    };
    Ok((clean_bytes, entry, outcome))
}

pub(super) fn upgrade_od_file_with_embedded_template(
    od_path: &Path,
    od_payload: &OdPackagePayload,
    entry: &DotxTemplateEntry,
    clean_bytes: &[u8],
    next_overrides: &BTreeMap<String, serde_json::Value>,
) -> Result<(), String> {
    let opts = OdWriteOptions {
        existing_or_workspace_root: od_path.parent(),
        source_od_path: None,
        fallback_assets: None,
        create_new: false,
    };
    od_format::write_od_file_with_template(
        od_path,
        &od_payload.document,
        &entry.profile,
        next_overrides,
        &opts,
        OdTemplateDotxWrite::Embed(clean_bytes),
    )?;
    Ok(())
}
