use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{DotxRoleMap, DotxTemplateEntry, StyleProfile, TemplateSkeleton, TemplateSnippet};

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
#[serde(rename_all = "camelCase")]
pub struct TemplateLeakAuditRequest {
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStyleSplitInfo {
    pub role: String,
    pub original_style_id: String,
    pub derived_style_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioTemplateSaveRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub category: String,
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
    pub next_doc_overrides: Option<BTreeMap<String, serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioTemplateSaveResult {
    pub entry: DotxTemplateEntry,
    pub applied_to_library: bool,
    pub upgraded_current_document: bool,
    pub header_footer_locked: bool,
    pub split_roles: Vec<SharedStyleSplitInfo>,
    pub warnings: Vec<String>,
}
