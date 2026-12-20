use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{
    DotxRoleMap, DotxTemplateEntry, StudioZoneSelection, StyleProfile, TemplateFieldDef,
    TemplateSkeleton, TemplateSnippet,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakTextItem {
    pub part: String,
    pub zone: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakImageItem {
    pub path: String,
    pub format: String,
    pub width_px: u32,
    pub height_px: u32,
    pub size_bytes: u64,
    pub referenced_parts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakHeadingItem {
    pub block_id: String,
    pub level: u8,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakCustomPropItem {
    pub name: String,
    pub referenced_by_field: bool,
    pub will_strip_on_save: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_preview: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakDocPropItem {
    pub part: String,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSanitizationNotice {
    pub code: String,
    pub severity: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateHeaderFooterLockInfo {
    pub locked: bool,
    pub locked_parts: Vec<String>,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateLeakAuditRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_field_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_od_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_skeleton: Option<TemplateSkeleton>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_override: Option<StyleProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_numbering_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strip_metadata: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_package: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakAuditReport {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_revision: Option<String>,
    pub fixed_zone_texts: Vec<TemplateLeakTextItem>,
    pub embedded_images: Vec<TemplateLeakImageItem>,
    pub outline_headings: Vec<TemplateLeakHeadingItem>,
    pub custom_properties: Vec<TemplateLeakCustomPropItem>,
    pub sanitization_notices: Vec<TemplateSanitizationNotice>,
    pub header_footer_lock: TemplateHeaderFooterLockInfo,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub doc_props_items: Vec<TemplateLeakDocPropItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStyleSplitInfo {
    pub role: String,
    pub original_style_id: String,
    pub derived_style_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioTemplateSaveRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_disk_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direct_authoring: Option<bool>,
    #[serde(
        default,
        deserialize_with = "super::studio_direct::direct_changes",
        skip_serializing_if = "Option::is_none"
    )]
    pub direct_changes: Option<super::StudioDirectChanges>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_field_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub category: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_profile: Option<StyleProfile>,
    pub effective_profile: StyleProfile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_map: Option<DotxRoleMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_numbering_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<TemplateSkeleton>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_skeleton: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippets: Option<Vec<TemplateSnippet>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_snippets: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_style_conflict_strategy: Option<String>,
    pub apply_to_library: bool,
    pub upgrade_current_document: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_od_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_native_template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_native_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyChildRange {
    pub start_child_idx: usize,
    pub end_child_idx_exclusive: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxCutBoundary {
    pub cut_idx: usize,
    pub allowed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nearest_legal_cut_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_break_at_boundary: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_index_after: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_restart: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer_changed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_change_summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBodyGroup {
    pub group_id: String,
    pub kind: String,
    pub title: String,
    pub preview_text: String,
    pub range: BodyChildRange,
    pub child_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_level: Option<u8>,
    pub contains_toc: bool,
    pub has_section_break: bool,
    pub has_page_break: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_break_after: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_restart: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer_changed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_change_summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTocNotice {
    pub code: String,
    pub message: String,
    pub range: BodyChildRange,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub static_warning: Option<String>,
    /// Transient source review. No cached heading or notice enters the template.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxFieldSummary {
    pub total_count: usize,
    pub placeholder_keys: Vec<String>,
    pub docproperty_keys: Vec<String>,
    pub core_property_keys: Vec<String>,
    pub fields: Vec<TemplateFieldDef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocxBodyChildKind {
    Paragraph,
    Table,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBodyChild {
    pub child_idx: usize,
    pub kind: DocxBodyChildKind,
    pub preview_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
    pub section_index: usize,
    pub contains_toc: bool,
    pub has_section_break: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub field_keys: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBookmarkLink {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_child_idx: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_part: Option<String>,
    pub target_child_idx: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterPart {
    pub part: String,
    pub field_keys: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBodyStructureReport {
    pub total_top_level_children: usize,
    pub children: Vec<DocxBodyChild>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bookmark_links: Vec<DocxBookmarkLink>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub header_footer_parts: Vec<DocxHeaderFooterPart>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub header_footer_scopes: Vec<super::HfSectionScope>,
    pub existing_slot_child_indices: Vec<usize>,
    pub groups: Vec<DocxBodyGroup>,
    pub cut_boundaries: Vec<DocxCutBoundary>,
    pub toc_notices: Vec<DocxTocNotice>,
    pub fields_summary: DocxFieldSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contains_toc: Option<bool>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioTemplateSaveResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_revision: Option<String>,
    pub entry: DotxTemplateEntry,
    pub applied_to_library: bool,
    pub upgraded_current_document: bool,
    pub header_footer_locked: bool,
    pub split_roles: Vec<SharedStyleSplitInfo>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OdtplNetBudgetRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_field_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<TemplateSkeleton>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdtplNetBudgetReport {
    pub status: String,
    pub estimated_archive_bytes: u64,
    pub max_archive_bytes: u64,
    pub bytes_ratio_percent: f64,
    pub estimated_entry_count: usize,
    pub max_entry_count: usize,
    pub entries_ratio_percent: f64,
    pub media_count: usize,
    pub media_bytes: u64,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub largest_media_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinExemplarInfo {
    pub preset_id: String,
    pub exemplar_path: String,
    pub version: String,
    pub title: String,
    pub archive_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachExemplarAlignRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    pub source_file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_draft: Option<StyleProfile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_override_pointers: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub existing_field_keys: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachAlignFieldItem {
    pub key: String,
    pub label: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_part: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_anchor_id: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachAlignReviewItem {
    pub kind: String,
    pub label: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachExemplarAlignmentReport {
    pub status: String,
    pub summary: String,
    pub shell_hash_matched: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aligned_shell_hash: Option<String>,
    pub preserved_override_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preserved_override_pointers: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preserved_field_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unmatched_field_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub field_items: Vec<AttachAlignFieldItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_items: Vec<AttachAlignReviewItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reconciled_profile: Option<StyleProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structure_report: Option<DocxBodyStructureReport>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneReloadFieldItem {
    pub key: String,
    pub label: String,
    pub status: String,
    pub part: String,
    pub zone: String,
    pub para_index: usize,
    pub before_context: String,
    pub after_context: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_part: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_para_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_before_context: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_after_context: Option<String>,
    pub clue_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub affected_filled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneReloadFieldDiffReport {
    pub matched: Vec<FixedZoneReloadFieldItem>,
    pub needs_relocation: Vec<FixedZoneReloadFieldItem>,
    pub invalidated: Vec<FixedZoneReloadFieldItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub added_keys: Vec<String>,
    pub summary: String,
}
