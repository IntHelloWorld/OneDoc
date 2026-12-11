use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::style::{DotxRoleMap, StyleProfile, TextStyleSpec};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExemplarSourceStyleCard {
    pub source_style_id: String,
    pub display_name: String,
    /// `"paragraph" | "tableHeader" | "tableBody" | "headerFooter" | "directCluster"`
    pub source_kind: String,
    pub preview_spec: TextStyleSpec,
    pub sample_excerpt: String,
    pub occurrence_count: usize,
    pub auto_assigned_roles: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_style_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_numbering_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_bg: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExemplarRoleSlotSummary {
    pub role: String,
    pub assigned_source_style_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_source_style_id: Option<String>,
    pub preset_fallback: bool,
    pub needs_confirmation: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExemplarStylePool {
    pub cards: Vec<ExemplarSourceStyleCard>,
    pub role_slots: Vec<ExemplarRoleSlotSummary>,
    pub matched_role_count: usize,
    pub pending_confirm_count: usize,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StyleClaimApplyMode {
    #[default]
    PreserveManual,
    OverwriteAll,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleStyleClaimAssignment {
    pub role: String,
    pub source_style_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_source_style_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimSubmission {
    pub assignments: Vec<RoleStyleClaimAssignment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_content_owner_by_source: Option<BTreeMap<String, String>>,
    pub mode: StyleClaimApplyMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimRolePlanItem {
    pub role: String,
    /// `"update" | "partial_preserve_manual" | "preserve_manual_all" | "preset_fallback" | "unchanged"`
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_source_style_id: Option<String>,
    pub merged_source_style_ids: Vec<String>,
    pub is_one_to_many_derived: bool,
    pub preset_fallback: bool,
    pub updated_pointers: Vec<String>,
    pub preserved_manual_pointers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimPlan {
    pub mode: StyleClaimApplyMode,
    pub will_update_count: usize,
    pub will_preserve_manual_count: usize,
    pub updated_roles: Vec<String>,
    pub preserved_manual_roles: Vec<String>,
    pub role_items: Vec<StyleClaimRolePlanItem>,
    pub primary_content_owner_by_source: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimPlanRequest {
    pub current_draft: StyleProfile,
    pub pool: ExemplarStylePool,
    pub submission: StyleClaimSubmission,
    pub manual_override_pointers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimApplyRequest {
    pub current_draft: StyleProfile,
    pub pool: ExemplarStylePool,
    pub submission: StyleClaimSubmission,
    pub manual_override_pointers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_role_map: Option<DotxRoleMap>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleClaimApplyResult {
    pub profile: StyleProfile,
    pub role_map: DotxRoleMap,
    pub plan: StyleClaimPlan,
}
