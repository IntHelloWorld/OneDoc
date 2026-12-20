mod engines;
mod external_engines;
mod html_renderer;
mod process_utils;
mod word_com;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_print: Option<bool>,
    pub message: String,
}

pub(crate) use engines::{export_pdf_with_shell, PdfExportOptions};
pub use html_renderer::{render_document_html, render_document_html_with_assets};

#[cfg(test)]
mod tests;
