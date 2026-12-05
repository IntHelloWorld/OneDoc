mod alignment;
mod comments;
mod diff;
mod patch;
mod redline;
mod redline_pkg;
mod redline_xml;
mod xml_helpers;

use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, SafeZipEntry as SafeDocxEntry, ZipLimits,
};
use serde::{Deserialize, Serialize};
use std::io::Read;
use zip::ZipArchive;

pub use patch::patch_docx;
pub use redline::{export_docx_redline, export_docx_redline_with_shell};
pub use xml_helpers::inspect_docx_paragraphs;
fn read_docx_entries_safely<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Vec<SafeDocxEntry>, String> {
    read_archive_ordered_entries_safely(archive, ".docx", ZipLimits::default_archive())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphInfo {
    pub index: usize,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    pub in_table: bool,
    pub has_drawing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum DocxPatchOperation {
    ReplaceParagraph {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(rename = "newText", alias = "new_text")]
        new_text: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    FindReplace {
        find: String,
        replace: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurrence: Option<usize>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    InsertAfter {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        text: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "styleId",
            alias = "style_id"
        )]
        style_id: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    DeleteParagraph {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "asTrackChange",
            alias = "as_track_change"
        )]
        as_track_change: Option<bool>,
    },
    AddComment {
        #[serde(rename = "paragraphIndex", alias = "paragraph_index")]
        paragraph_index: usize,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "targetText",
            alias = "target_text"
        )]
        target_text: Option<String>,
        comment: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        author: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPatchResult {
    pub output_path: String,
    pub applied_count: usize,
    pub track_changes_count: usize,
    pub comments_added: usize,
    pub warnings: Vec<String>,
}

#[cfg(test)]
mod tests;
