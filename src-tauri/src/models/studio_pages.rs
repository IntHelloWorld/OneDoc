use super::{DocDocument, DotxRoleMap, StudioZoneSelection, StyleProfile};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioPageMode {
    Reference,
    Authoring,
    Complete,
    Starting,
}

/// A projection already chosen by the caller. This transport never infers a
/// writing document from a reference or assigns permission to a proof.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioPageDraft {
    pub doc: DocDocument,
    pub effective_profile: StyleProfile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_map: Option<DotxRoleMap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_numbering_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_selection: Option<StudioZoneSelection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenderStudioPagesRequest {
    pub session_id: String,
    pub document_id: String,
    pub revision: u64,
    pub expected_field_revision: u64,
    pub mode: StudioPageMode,
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<Box<StudioPageDraft>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

/// One immutable pagination. Page boxes and displayed pixels are taken from
/// this exact output by PDF.js when each physical page is requested.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioPagination {
    pub session_id: String,
    pub document_id: String,
    pub revision: u64,
    pub field_revision: u64,
    pub mode: StudioPageMode,
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
    pub generation: String,
    pub input_sha256: String,
    pub environment_sha256: String,
    pub pdf_sha256: String,
    pub pdf_base64: String,
}
