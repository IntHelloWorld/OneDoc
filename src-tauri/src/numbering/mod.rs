pub mod cross_ref;
mod cross_ref_scan;
mod cross_ref_tokens;
pub mod numerals;
pub mod parser;
mod pattern_matcher;
pub mod plan;
mod unnumbered;

#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

pub use cross_ref::{
    check_heading_numbering_compliance, find_references_between_number_maps,
    find_references_to_changed_numbers,
};
pub use numerals::{
    format_heading_number_by_pattern, get_pattern_for_level, is_heading_level_managed,
    parse_chinese_numeral, to_chinese_numeral,
};
pub use parser::{split_heading_num_prefix, strip_auto_numbering_prefix};
pub use plan::{
    compute_heading_display, compute_heading_numbers, diff_heading_numbers, multi_body_outline,
    renumber_document_headings, resolve_heading_display_text_for_export, OwnedHeading,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputedHeadingDisplay {
    pub prefix: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadingRenumberChange {
    pub block_id: String,
    pub level: u8,
    pub old_prefix: String,
    pub new_prefix: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitHeadingPrefixResult {
    pub num_prefix: String,
    pub text: String,
    pub matched: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambiguous: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StripAutoNumberingPrefixResult {
    pub stripped: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HeadingComplianceIssueKind {
    HeadingNumberingMismatch,
    HeadingManualPrefix,
    StaleCrossReference,
}

impl HeadingComplianceIssueKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::HeadingNumberingMismatch => "heading-numbering-mismatch",
            Self::HeadingManualPrefix => "heading-manual-prefix",
            Self::StaleCrossReference => "stale-cross-reference",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HeadingComplianceSeverity {
    Warning,
    Info,
}

impl HeadingComplianceSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Warning => "warning",
            Self::Info => "info",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadingComplianceIssue {
    pub kind: HeadingComplianceIssueKind,
    pub severity: HeadingComplianceSeverity,
    pub block_id: String,
    pub message: String,
    pub suggestion: String,
    pub auto_fixable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeadingComplianceResult {
    pub issues: Vec<HeadingComplianceIssue>,
    pub expected_prefixes: std::collections::BTreeMap<String, String>,
    pub valid_heading_numbers: std::collections::BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedNumberReferenceHit {
    pub block_id: String,
    pub reference_text: String,
    pub heading_block_id: String,
    pub heading_text: String,
    pub old_prefix: String,
    pub new_prefix: String,
    pub message: String,
    pub suggestion: String,
}
