mod ast_import;
mod conversion_diag;
mod doc_parser;
mod doc_parser_para;
mod doc_parser_table;
mod dotx_diff;
mod dotx_inspect;
mod dotx_recover;
mod double_numbering;
mod equation_import;
mod header_footer;
mod image_import;
mod inline_loss;
mod legacy_equation;
mod numbering_parse;
mod office_math;
mod ordinary;
mod outline;
#[cfg(test)]
pub(crate) use ordinary::convert_ordinary_content;
pub(crate) use ordinary::{convert_for_review, ReviewSource};
mod role_assign;
mod role_cluster;
mod run_typography;
mod source_format;
mod style_analysis;
mod style_profile;
mod style_resolve;
mod styles_xml;
mod table_import;
mod table_infer;
mod theme;

use crate::models::{DoubleNumberingReport, StyleProfile, TextStyleSpec};
use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InferredRoleCluster {
    pub cluster_id: String,
    pub suggested_role: String,
    pub confidence: f64,
    pub paragraph_count: usize,
    pub sample_texts: Vec<String>,
    pub spec: TextStyleSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_numbering_pattern: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxStyleAnalysis {
    pub profile: StyleProfile,
    pub summary: Vec<String>,
    pub clusters: Vec<InferredRoleCluster>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub double_numbering: Option<DoubleNumberingReport>,
}
pub use ast_import::{
    extract_docx_text, import_docx_for_conversion, import_docx_to_ast_with_mapping,
};
pub use conversion_diag::{inspect_docx_conversion_losses, DocxConversionInspection};
pub use dotx_diff::{compute_field_schema_diff, compute_template_reload_diff};
pub use dotx_inspect::inspect_sanitized_dotx_shell;
pub(crate) use dotx_inspect::{direct_page, independent_even_footer, inspect_studio_shell_safety};
pub use dotx_recover::import_or_refresh_dotx_package;
pub(crate) use source_format::direct_body_style;
pub use source_format::resolve_source_format;
pub use style_analysis::analyze_docx_styles;
pub use style_profile::{apply_role_mapping_to_profile, extract_docx_style_profile};

#[cfg(test)]
mod tests;
