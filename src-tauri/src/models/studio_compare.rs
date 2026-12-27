use serde::{Deserialize, Serialize};

use super::{
    BodyChildRange, DocDocument, DotxRoleMap, DoubleNumberingReport, StyleProfile, TemplateSlotMeta,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum StudioZoneSelection {
    AutoCompat,
    AutoStrict,
    #[serde(rename_all = "camelCase")]
    UserTopLevelRange {
        start_child_idx: usize,
        end_child_idx_exclusive: usize,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        excluded_ranges: Vec<BodyChildRange>,
    },
    StyleOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioConversionDiagnostic {
    pub code: String,
    pub severity: String,
    pub category: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_bookmark: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioAnchorMapping {
    pub source_anchor_id: String,
    pub draft_block_id: String,
    pub block_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub source_top_level_index: usize,
    pub is_prefix_fixed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenStudioLibrarySessionRequest {
    pub template_id: String,
    pub expected_revision: String,
    pub expected_shell_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum OpenStudioSessionRequest {
    Source(Box<OpenStudioSourceRequest>),
    Word(Box<OpenStudioDraftSessionRequest>),
    Library(OpenStudioLibrarySessionRequest),
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum OpenStudioSessionResult {
    Source(StudioSourceSessionInfo),
    Word(Box<StudioDraftSessionInfo>),
    Library(StudioLibrarySessionInfo),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenStudioSourceRequest {
    pub source_file_path: String,
    pub base_profile: StyleProfile,
    pub source_first: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSourceSessionInfo {
    pub session_id: String,
    pub source_doc_key: String,
    pub draft_doc_key: String,
    pub field_revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_body: Option<super::TextStyleSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioLibrarySessionInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinary_blocks: Option<Vec<super::DocBlock>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub example_ids: Vec<String>,
    pub session_id: String,
    pub draft_doc_key: String,
    pub template_id: String,
    pub template_revision: String,
    pub shell_hash: String,
    pub field_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenStudioDraftSessionRequest {
    pub source_file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub base_profile: StyleProfile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_map: Option<DotxRoleMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioDraftSessionInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_body: Option<super::TextStyleSpec>,
    pub field_revision: u64,
    pub session_id: String,
    pub source_file_path: String,
    pub source_render_path: String,
    pub source_doc_key: String,
    pub draft_doc_key: String,
    pub source_kind: String,
    pub dotx_normalized_in_memory: bool,
    pub converted_from_legacy: bool,
    pub profile: StyleProfile,
    pub role_map: DotxRoleMap,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_meta: Option<TemplateSlotMeta>,
    pub imported_doc: DocDocument,
    pub conversion_diagnostics: Vec<StudioConversionDiagnostic>,
    pub anchor_mappings: Vec<StudioAnchorMapping>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub double_numbering: Option<DoubleNumberingReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenderStudioDraftPdfRequest {
    pub expected_field_revision: u64,
    pub session_id: String,
    pub revision: u64,
    pub effective_profile: StyleProfile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_map: Option<DotxRoleMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_numbering_mode: Option<String>,
    pub doc: DocDocument,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderStudioDraftPdfResult {
    pub field_revision: u64,
    pub session_id: String,
    pub revision: u64,
    pub doc_key: String,
    pub ok: bool,
    pub cached: bool,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_truth_grade: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub degraded_to_approx: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_user_open_in_word: Option<bool>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_meta: Option<TemplateSlotMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
