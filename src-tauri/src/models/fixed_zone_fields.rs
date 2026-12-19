use serde::{Deserialize, Serialize};

use super::{
    DocxHeaderFooterPart, StudioZoneSelection, TemplateFieldDef, TemplateFieldDiagnostic,
    TemplateHeaderFooterLockInfo,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FixedZoneAnchorConfidence {
    Paragraph,
    Cell,
    TableFallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HfKind {
    Default,
    First,
    Even,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HfSectionScope {
    pub section_index: usize,
    pub part: String,
    pub zone: String,
    pub header_footer_kind: HfKind,
    pub scope_label: String,
    pub link_to_previous: bool,
    pub sync_section_indices: Vec<usize>,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lock_reasons: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FixedZoneAltBranch {
    Choice,
    Fallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FixedZoneAltPairingStatus {
    Paired,
    Unpaired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneLockedSpan {
    pub char_start: usize,
    pub char_end: usize,
    pub kind: String,
    pub label: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneExistingToken {
    pub char_start: usize,
    pub char_end: usize,
    pub raw_token: String,
    pub field_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneParaItem {
    pub part: String,
    pub zone: String,
    pub para_index: usize,
    pub text: String,
    pub in_table_cell: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insertable_cell: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_para_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_child_idx: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_confidence: Option<FixedZoneAnchorConfidence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub col_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_content_scope_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_branch: Option<FixedZoneAltBranch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_pairing_status: Option<FixedZoneAltPairingStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_para_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_blocked_reason: Option<String>,
    pub locked_spans: Vec<FixedZoneLockedSpan>,
    pub existing_tokens: Vec<FixedZoneExistingToken>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneTextView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_paragraphs: Option<Vec<FixedZoneParaItem>>,
    pub target_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_revision: Option<String>,
    pub can_edit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only_reason: Option<String>,
    pub paragraphs: Vec<FixedZoneParaItem>,
    pub fields: Vec<TemplateFieldDef>,
    pub diagnostics: Vec<TemplateFieldDiagnostic>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hf_scopes: Vec<HfSectionScope>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub header_footer_parts: Vec<DocxHeaderFooterPart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer_lock: Option<TemplateHeaderFooterLockInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixedZoneTextViewRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_field_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_od_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FixedZoneFieldAction {
    Mark,
    InsertCell,
    Rename,
    Replace,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixedZoneFieldLabel {
    pub field_key: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixedZoneFieldRewriteOp {
    pub part: String,
    pub para_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<FixedZoneFieldAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_child_idx: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement_text: Option<String>,
    pub char_start: usize,
    pub char_end: usize,
    pub occurrence_index: usize,
    pub expected_selected_text: String,
    pub field_key: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyFixedZoneFieldRewritesRequest {
    pub session_id: String,
    pub expected_field_revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    pub ops: Vec<FixedZoneFieldRewriteOp>,
    pub labels: Vec<FixedZoneFieldLabel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneAppliedRewriteItem {
    pub part: String,
    pub para_index: usize,
    pub field_key: String,
    pub replaced_text: String,
    pub paired_alt_branch_synced: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_para_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixedZoneFieldRewriteReport {
    pub target_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    pub rewritten_count: usize,
    pub applied_items: Vec<FixedZoneAppliedRewriteItem>,
    pub shell_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_revision: Option<String>,
    pub fields: Vec<TemplateFieldDef>,
    pub diagnostics: Vec<TemplateFieldDiagnostic>,
    pub view: FixedZoneTextView,
}
