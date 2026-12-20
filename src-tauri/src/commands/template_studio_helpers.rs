use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::docx_compiler::{self, SharedStyleConflictStrategy, TemplateBakeOutcome};
use crate::models::{
    DotxRoleMap, DotxTemplateEntry, OdPackagePayload, StudioZoneSelection, StyleProfile,
    TemplateHeaderFooterLockInfo, TemplateLeakAuditReport, TemplateSkeleton, TemplateSnippet,
};
use crate::od_format::{self, OdTemplateDotxWrite, OdWriteOptions};
use crate::render_service::studio_bake::bake_sanitized_shell_to_dotx;
use crate::template_pkg;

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
            let slot_mode = template_pkg::SlotExtractionRequest::require_zone(zone_selection)?;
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
) -> Result<String, String> {
    let opts = OdWriteOptions {
        existing_or_workspace_root: od_path.parent(),
        source_od_path: None,
        fallback_assets: None,
        create_new: false,
    };
    let result = od_format::write_reviewed_od(
        od_path,
        &od_payload.document,
        &entry.profile,
        next_overrides,
        &opts,
        OdTemplateDotxWrite::Embed(clean_bytes),
        Some(&od_payload.disk_revision),
    )?;
    Ok(result.disk_revision)
}
