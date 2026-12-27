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

/// A profile edit and optional operation sequence over a pinned native master.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioDirectDraft {
    pub effective_profile: StyleProfile,
    #[serde(
        default,
        deserialize_with = "super::studio_direct::direct_changes",
        skip_serializing_if = "Option::is_none"
    )]
    pub changes: Option<super::StudioDirectChanges>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub heading_numbering_mode: Option<String>,
}

fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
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
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub draft: Option<Box<StudioPageDraft>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub direct_draft: Option<Box<StudioDirectDraft>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub map_pages: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

/// Inspection only. The owner coordinates must match one live mapped source.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioSourceRangeRequest {
    pub session_id: String,
    pub revision: u64,
    pub field_revision: u64,
    pub generation: String,
    pub input_sha256: String,
    pub pdf_sha256: String,
    pub children: Vec<usize>,
    #[serde(default)]
    pub retain: bool,
    #[serde(default)]
    pub retained: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmStudioSourceRangeRequest {
    pub source: StudioSourceRangeRequest,
    pub review: StudioSourceRangeReview,
    pub effective_profile: super::StyleProfile,
    pub heading_numbering_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioSourceRangeReview {
    pub review_id: String,
    pub start_child_idx: usize,
    pub end_child_idx_exclusive: usize,
    pub total_children: usize,
    pub tables: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub regions: Vec<StudioSourceRegion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioSourceRegion {
    pub start_child_idx: usize,
    pub end_child_idx_exclusive: usize,
    pub tables: usize,
}

/// One immutable pagination. Page boxes and displayed pixels are taken from
/// this exact output by PDF.js when each physical page is requested.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direct_content: Option<super::StudioDirectContent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<StudioWordLayout>,
}

/// Physical pages and point coordinates from the same open Word document
/// that produced the PDF. Offsets are half-open, story-local Word CPs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioWordLayout {
    pub page_count: u32,
    pub pages: Vec<StudioWordMapPage>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioWordMapPage {
    pub page_number: u32,
    pub lines: Vec<StudioWordLine>,
    pub cells: Vec<StudioWordCell>,
    pub pictures: Vec<StudioWordPicture>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudioWordBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudioWordRange {
    pub story: i32,
    pub start: i32,
    pub end: i32,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<StudioWordOwner>,
    /// One CP per UTF-16 code unit when the range is not linear. A negative
    /// entry is explicitly unresolved (e.g. the second cell terminator byte).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub positions: Option<Vec<i32>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWordLine {
    #[serde(flatten)]
    pub bounds: StudioWordBox,
    #[serde(flatten)]
    pub range: StudioWordRange,
    pub line_type: i32,
    pub rectangle: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWordCell {
    #[serde(flatten)]
    pub bounds: StudioWordBox,
    #[serde(flatten)]
    pub range: StudioWordRange,
    pub table: usize,
    pub cell: usize,
    pub row: usize,
    pub col: usize,
    pub span: usize,
    pub row_span: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWordPicture {
    #[serde(flatten)]
    pub bounds: StudioWordBox,
    pub story: i32,
    pub start: i32,
    pub end: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<StudioWordOwner>,
    pub kind: StudioWordPictureKind,
    pub centered: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioWordPictureKind {
    Inline,
    Floating,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioWordUnit {
    /// Zero based. Includes opaque and non-emitting logical members.
    pub ordinal: usize,
    pub kind: StudioWordUnitKind,
    pub picture_count: usize,
    /// Heading numbers emitted by the compiler occupy Word positions but
    /// are never part of the editable string.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generated_prefix: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub trailing_spacer: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioWordUnitKind {
    Paragraph,
    Table,
    Picture,
    Boundary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioWordOwner {
    pub block_id: String,
    pub child_index: usize,
    pub zone: StudioWordZone,
    pub paragraph_start: i32,
    pub paragraph_end: i32,
    /// A structural witness never confers a text position.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<StudioWordUnit>,
    pub marks: Vec<StudioWordMark>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioWordZone {
    Source,
    Editable,
    Prefix,
    Suffix,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioWordMark {
    pub kind: StudioWordMarkKind,
    pub position: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioWordMarkKind {
    Paragraph,
    Empty,
    Cell,
    Line,
    Page,
    Section,
    Before,
    Tab,
    Space,
}
