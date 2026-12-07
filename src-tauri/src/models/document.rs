use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

impl TextRun {
    pub fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            bold: None,
            italic: None,
            underline: None,
            code: None,
            color: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DocBlock {
    Title {
        id: String,
        text: String,
    },
    Subtitle {
        id: String,
        text: String,
    },
    Heading {
        id: String,
        level: u8,
        text: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "numPrefix",
            alias = "num_prefix"
        )]
        num_prefix: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        numbered: Option<bool>,
    },
    Paragraph {
        id: String,
        runs: Vec<TextRun>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        indent: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        align: Option<String>,
    },
    List {
        id: String,
        ordered: bool,
        items: Vec<Vec<TextRun>>,
    },
    Quote {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        variant: Option<String>,
    },
    CodeBlock {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        language: Option<String>,
        code: String,
    },
    Table {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
        headers: Vec<String>,
        rows: Vec<Vec<String>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "colWidths",
            alias = "col_widths"
        )]
        col_widths: Option<Vec<f64>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "colAligns",
            alias = "col_aligns"
        )]
        col_aligns: Option<Vec<String>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "headerRuns",
            alias = "header_runs"
        )]
        header_runs: Option<Vec<Vec<TextRun>>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "rowRuns",
            alias = "row_runs"
        )]
        row_runs: Option<Vec<Vec<Vec<TextRun>>>>,
    },
    Divider {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        style: Option<String>,
    },
    PageBreak {
        id: String,
    },
    Image {
        id: String,
        src: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        alt: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "widthMm",
            alias = "width_mm"
        )]
        width_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        align: Option<String>,
    },
    Toc {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "maxLevel",
            alias = "max_level"
        )]
        max_level: Option<u8>,
    },
    SectionBreak {
        id: String,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "breakType",
            alias = "break_type"
        )]
        break_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        orientation: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "pageNumberStyle",
            alias = "page_number_style"
        )]
        page_number_style: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "pageNumberStart",
            alias = "page_number_start"
        )]
        page_number_start: Option<u32>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "differentFirstPage",
            alias = "different_first_page"
        )]
        different_first_page: Option<bool>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "headerText",
            alias = "header_text"
        )]
        header_text: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "footerText",
            alias = "footer_text"
        )]
        footer_text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocDocument {
    pub id: String,
    pub title: String,
    pub style_profile_id: String,
    pub blocks: Vec<DocBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<BTreeMap<String, String>>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldCacheHints {
    #[serde(default)]
    pub heading_pages: BTreeMap<String, usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_pages: Option<usize>,
    pub converged: bool,
}
