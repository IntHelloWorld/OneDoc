mod cache;
#[cfg(target_os = "windows")]
mod com_disp;
#[cfg(target_os = "windows")]
mod com_win;
mod doc_convert;
mod engines;
mod manager;
mod multi_body_output;
pub mod multi_body_word;
pub use multi_body_output::MultiBodyOutput;
mod pipeline;
mod protocol;
mod state;
pub(crate) mod studio_authoring;
pub use studio_authoring::multi_body;
pub(crate) mod studio_bake;
mod studio_page_input;
pub(crate) use studio_page_input::check_print_source;
mod studio_session;
mod studio_session_compile;
mod studio_window;
mod toc_converge;
mod transport;
mod word_layout;
mod worker;

#[cfg(test)]
mod tests;

use crate::models::{DocDocument, StyleProfile};
use serde::{Deserialize, Serialize};

pub const RENDER_PROGRESS_EVENT_NAME: &str = "onedoc://render-progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderEngineKind {
    Word,
    Wps,
    LibreOffice,
}

impl RenderEngineKind {
    pub fn id_str(self) -> &'static str {
        match self {
            Self::Word => "word",
            Self::Wps => "wps",
            Self::LibreOffice => "libreoffice",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Word => "Microsoft Word",
            Self::Wps => "WPS Office",
            Self::LibreOffice => "LibreOffice",
        }
    }

    pub fn is_truth_grade(self) -> bool {
        matches!(self, Self::Word | Self::Wps)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderMarkupMode {
    #[default]
    Final,
    All,
}

impl RenderMarkupMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Final => "final",
            Self::All => "all",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderFieldsMode {
    #[default]
    None,
    Toc,
}

impl RenderFieldsMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Toc => "toc",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedRenderEngine {
    pub kind: RenderEngineKind,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub is_truth_grade: bool,
    pub is_default_docx_host: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderEnginesStatus {
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_engine: Option<DetectedRenderEngine>,
    pub engines: Vec<DetectedRenderEngine>,
    pub truth_preview_supported: bool,
    pub circuit_broken: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub circuit_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_hint: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderDocxPdfRequest {
    pub doc_key: String,
    #[serde(default)]
    pub request_id: Option<u64>,
    #[serde(default)]
    pub docx_path: Option<String>,
    #[serde(default)]
    pub doc: Option<DocDocument>,
    #[serde(default)]
    pub style: Option<StyleProfile>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub od_path: Option<String>,
    #[serde(default)]
    pub native_template_id: Option<String>,
    #[serde(default)]
    pub native_shell_hash: Option<String>,
    #[serde(default)]
    pub native_template_revision: Option<String>,
    #[serde(default)]
    pub heading_numbering_mode: Option<String>,
    #[serde(default)]
    pub markup: Option<RenderMarkupMode>,
    #[serde(default)]
    pub fields: Option<RenderFieldsMode>,
    #[serde(default)]
    pub engine: Option<RenderEngineKind>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderDocxPdfResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf_path: Option<String>,
    pub cached: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<RenderEngineKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub degraded_to_approx: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_user_open_in_word: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelRenderResult {
    pub doc_key: String,
    pub cancelled_queued: bool,
    pub cancelled_active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderStage {
    Queued,
    Compiling,
    CheckingCache,
    Rendering,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderProgressEvent {
    pub doc_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<u64>,
    pub instance_id: u64,
    pub stage: RenderStage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<RenderEngineKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

pub use doc_convert::ConvertedDocxResult;
pub use engines::resolve_engine_executable;
pub use manager::RenderServiceManager;
pub(crate) use studio_session::StudioFields;
pub use studio_session::TemplateStudioSessionManager;
pub use toc_converge::{compute_printed_heading_pages, TocConvergenceSource};
pub use worker::run_render_worker_from_stdio;
