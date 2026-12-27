use super::{
    parse_inline_math, MathKind, ParagraphArtwork, PictureLayout, RunTypography, TableGrid,
};
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct TextRun {
    pub text: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub field_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub math: Option<MathKind>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub bold: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_superscript"
    )]
    pub superscript: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub typography: Option<Box<RunTypography>>,
}

fn read_superscript<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    if bool::deserialize(deserializer)? {
        Ok(Some(true))
    } else {
        Err(serde::de::Error::custom(
            "上标必须为 true，取消时请移除属性",
        ))
    }
}

// Derive the field mapping once. The wire decoder also validates the relationship
// between the math discriminator, the linear expression and text-only styles.
impl Serialize for TextRun {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.validate_typography()
            .map_err(serde::ser::Error::custom)?;
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for TextRun {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let run = Self::deserialize(deserializer)?;
        run.validate_field_ref().map_err(serde::de::Error::custom)?;
        if run.math.is_some() {
            if run.bold.is_some()
                || run.italic.is_some()
                || run.underline.is_some()
                || run.superscript.is_some()
                || run.code.is_some()
                || run.color.is_some()
                || run.typography.is_some()
            {
                return Err(serde::de::Error::custom("行内公式不能带有文字样式"));
            }
            parse_inline_math(&run.text).map_err(serde::de::Error::custom)?;
        }
        Ok(run)
    }
}

impl TextRun {
    /// Direct Word import and ODXML readback must agree on text boundaries.
    /// Keep this pattern exhaustive so new run properties require a decision.
    fn text_attributes(&self) -> Option<impl PartialEq + '_> {
        let Self {
            text: _,
            math: None,
            field_ref: None,
            bold,
            italic,
            underline,
            superscript,
            code,
            color,
            typography,
        } = self
        else {
            return None;
        };
        Some((
            bold,
            italic,
            underline,
            superscript,
            code,
            color,
            typography,
        ))
    }

    pub(crate) fn can_join_text(&self, next: &Self) -> bool {
        self.text_attributes()
            .zip(next.text_attributes())
            .is_some_and(|(a, b)| a == b)
    }

    pub(crate) fn validate_field_ref(&self) -> Result<(), String> {
        if let Some(id) = &self.field_ref {
            if self.text != "\u{fffc}"
                || self.math.is_some()
                || !super::studio_form::valid_occurrence_id(id)
            {
                return Err("[OD_PROTECTED] 填写项引用无效".into());
            }
        }
        Ok(())
    }

    pub(crate) fn validate_typography(&self) -> Result<(), String> {
        self.validate_field_ref()?;
        if let Some(properties) = &self.typography {
            if self.math.is_some() {
                return Err("行内公式不能带有文字样式".into());
            }
            properties.validate()?;
        }
        Ok(())
    }

    pub(crate) fn has_text_style(&self) -> bool {
        self.field_ref.is_some()
            || self.bold.is_some()
            || self.italic.is_some()
            || self.underline == Some(true)
            || self.superscript == Some(true)
            || self.code == Some(true)
            || self.color.is_some()
            || self.typography.is_some()
    }

    pub fn equation(text: String) -> Result<Self, String> {
        parse_inline_math(&text)?;
        Ok(Self {
            math: Some(MathKind::Omml),
            ..Self::plain(text)
        })
    }

    pub fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            field_ref: None,
            math: None,
            bold: None,
            italic: None,
            underline: None,
            superscript: None,
            typography: None,
            code: None,
            color: None,
        }
    }
}

// Table cells are a text-only rich-run host. Reject math here so every
// package accepted via IPC can also be opened by the ODXML reader.
type CellRuns = Vec<TextRun>;

fn table_headers<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<CellRuns>>, D::Error> {
    let cells = Option::<Vec<CellRuns>>::deserialize(d)?;
    if cells.iter().flatten().flatten().any(|r| r.math.is_some()) {
        return Err(serde::de::Error::custom("表头暂不支持公式"));
    }
    Ok(cells)
}

fn table_rows<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<Vec<CellRuns>>>, D::Error> {
    let rows = Option::<Vec<Vec<CellRuns>>>::deserialize(d)?;
    if rows
        .iter()
        .flatten()
        .flatten()
        .flatten()
        .any(|r| r.math.is_some())
    {
        return Err(serde::de::Error::custom("表格暂不支持公式"));
    }
    Ok(rows)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", tag = "type", rename_all = "snake_case")]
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
        /// Optional styling for the exact heading text, excluding its numbering prefix.
        #[serde(
            default,
            skip_serializing_if = "super::heading_runs::is_plain",
            deserialize_with = "super::heading_runs::deserialize_heading_runs"
        )]
        runs: Option<Vec<TextRun>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "numPrefix",
            alias = "num_prefix"
        )]
        num_prefix: Option<String>,
        #[serde(
            default,
            rename = "layoutRef",
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::heading_layout::deserialize_layout_ref"
        )]
        layout_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        numbered: Option<bool>,
    },
    Paragraph {
        id: String,
        #[serde(
            default,
            rename = "layoutRef",
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::heading_layout::deserialize_layout_ref"
        )]
        layout_ref: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::run_typography::present"
        )]
        artwork: Option<Box<ParagraphArtwork>>,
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
            alias = "header_runs",
            deserialize_with = "table_headers"
        )]
        header_runs: Option<Vec<Vec<TextRun>>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "rowRuns",
            alias = "row_runs",
            deserialize_with = "table_rows"
        )]
        row_runs: Option<Vec<Vec<Vec<TextRun>>>>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::table_layout::present_record"
        )]
        grid: Option<Box<TableGrid>>,
    },
    Divider {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        style: Option<String>,
    },
    PageBreak {
        id: String,
        #[serde(
            default,
            rename = "layoutRef",
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::heading_layout::deserialize_layout_ref"
        )]
        layout_ref: Option<String>,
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
            alias = "width_mm",
            deserialize_with = "super::run_typography::present"
        )]
        width_mm: Option<f64>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "super::run_typography::present"
        )]
        layout: Option<Box<PictureLayout>>,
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

impl DocBlock {
    pub(crate) fn has_field_refs(&self) -> bool {
        let marker = |r: &TextRun| r.field_ref.is_some();
        match self {
            Self::Paragraph { runs, .. } => runs.iter().any(marker),
            Self::Heading { runs, .. } => runs.iter().flatten().any(marker),
            Self::List { items, .. } => items.iter().flatten().any(marker),
            Self::Table {
                header_runs,
                row_runs,
                grid,
                ..
            } => {
                // Repeated values refer to a pattern's typed fields, even on
                // malformed input with the visible markers stripped.
                grid.as_ref().is_some_and(|g| !g.repeat_rows.is_empty())
                    || header_runs.iter().flatten().flatten().any(marker)
                    || row_runs.iter().flatten().flatten().flatten().any(marker)
            }
            Self::Title { .. }
            | Self::Subtitle { .. }
            | Self::Quote { .. }
            | Self::CodeBlock { .. }
            | Self::Divider { .. }
            | Self::Image { .. }
            | Self::PageBreak { .. }
            | Self::SectionBreak { .. }
            | Self::Toc { .. } => false,
        }
    }
}

impl Serialize for DocBlock {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.check_heading_runs()
            .map_err(serde::ser::Error::custom)?;
        self.check_picture_width()
            .map_err(serde::ser::Error::custom)?;
        validate_paragraph_artwork(std::slice::from_ref(self))
            .map_err(serde::ser::Error::custom)?;
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for DocBlock {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let block = Self::deserialize(deserializer)?;
        block
            .check_heading_runs()
            .map_err(serde::de::Error::custom)?;
        block
            .validate_table_grid()
            .map_err(serde::de::Error::custom)?;
        block
            .check_picture_width()
            .map_err(serde::de::Error::custom)?;
        validate_paragraph_artwork(std::slice::from_ref(&block))
            .map_err(serde::de::Error::custom)?;
        Ok(block)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocDocument {
    pub id: String,
    pub title: String,
    pub style_profile_id: String,
    #[serde(deserialize_with = "super::heading_runs::deserialize_blocks")]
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

pub(crate) fn validate_paragraph_artwork(blocks: &[DocBlock]) -> Result<(), String> {
    for block in blocks {
        if let DocBlock::Paragraph {
            artwork: Some(art),
            runs,
            ..
        } = block
        {
            if matches!(art.as_ref(), ParagraphArtwork::Inline { .. })
                && runs.iter().any(|r| !r.text.is_empty() || r.math.is_some())
            {
                return Err("行内静态绘图需要单独的空段落".into());
            }
        }
    }
    super::artwork::validate_artwork_budget(blocks.iter().filter_map(|block| {
        if let DocBlock::Paragraph { artwork, .. } = block {
            artwork.as_deref()
        } else {
            None
        }
    }))
}
