use super::{DocDocument, DotxTemplateEntry, StyleProfile};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OdManifest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_capabilities: Option<Vec<String>>,
    pub format: String,
    pub schema_version: u32,
    pub doc_id: String,
    pub title: String,
    pub template_id: String,
    pub template_name: String,
    pub template_hash: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdPackagePayload {
    pub disk_revision: String,
    pub path: String,
    pub manifest: OdManifest,
    pub document: DocDocument,
    pub doc_xml: String,
    pub template_snapshot: StyleProfile,
    pub doc_overrides: BTreeMap<String, serde_json::Value>,
    pub assets: BTreeMap<String, String>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_template: Option<DotxTemplateEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdSaveResult {
    pub disk_revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub writing_template: Option<DotxTemplateEntry>,
    pub path: String,
    pub manifest: OdManifest,
    pub doc_xml: String,
    pub document: DocDocument,
    pub assets: BTreeMap<String, String>,
    pub assets_written: usize,
    pub assets_removed: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeNode {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileTreeNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileContent {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedStyleResult {
    pub profile: StyleProfile,
    pub summary: Vec<String>,
}
