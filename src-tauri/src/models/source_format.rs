use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceFormatRequest {
    pub session_id: String,
    pub target: SourceFormatTarget,
    #[serde(default, deserialize_with = "super::run_typography::present")]
    pub paragraph_index: Option<usize>,
    #[serde(default, deserialize_with = "super::run_typography::present")]
    pub run_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SourceFormatTarget {
    Direct {
        index: usize,
        id: String,
        child_idx: usize,
        base_hash: String,
        input_sha256: String,
        draft: Box<super::StudioDirectDraft>,
    },
    Body {
        child_idx: usize,
    },
    HeaderFooter {
        section_index: usize,
        zone: String,
        variant: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFormatReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_profile: Option<super::StyleProfile>,
    pub part: String,
    pub section_index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child_idx: Option<usize>,
    pub shared_sections: Vec<usize>,
    pub locked: bool,
    pub paragraphs: Vec<SourceParagraphRef>,
    pub paragraph_index: usize,
    pub runs: Vec<SourceRunRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_index: Option<usize>,
    pub properties: Vec<SourceFormatProperty>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceParagraphRef {
    pub index: usize,
    pub excerpt: String,
    pub cell_path: Vec<SourceCellRef>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceCellRef {
    pub row: usize,
    pub column: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceRunRef {
    pub index: usize,
    pub excerpt: String,
}

/// Retain the native value and unit even when a template control rounds for display.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFormatProperty {
    pub key: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}
