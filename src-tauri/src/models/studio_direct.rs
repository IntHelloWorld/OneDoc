//! Session-local editing protocol. The native baseline itself is output only.
use super::{DocBlock, StudioFieldDefinition, StudioFieldForm, StudioFieldOccurrence};
use serde::{de::Error, Deserialize, Deserializer, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioPageSettings {
    pub page: super::PageSetup,
    pub header_footer: super::HeaderFooterConfig,
    pub header_footer_lock: super::TemplateHeaderFooterLockInfo,
    /// Private review rows, keyed by the current draft TOC identity.
    pub prior_contents: std::collections::BTreeMap<String, Vec<String>>,
    pub printed_labels: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub native_levels: Vec<u8>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub native_prefixes: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioDirectContent {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub native_fixed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owners: Option<Vec<StudioRangeOwner>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_layouts: Option<Vec<super::TableLayout>>,
    pub settings: StudioPageSettings,
    pub base_hash: String,
    pub blocks: Vec<DocBlock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub example_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form: Option<StudioFieldForm>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<StudioDirectProtection>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioRangeOwner {
    pub id: String,
    pub fixed: bool,
    pub block_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioDirectProtection {
    pub prefix_ids: Vec<String>,
    pub suffix_ids: Vec<String>,
    pub editable_field_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioDirectChanges {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_range: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_region_count: Option<usize>,
    pub base_hash: String,
    pub operations: Vec<StudioDirectOperation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StudioHeadingMigration {
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum StudioDirectOperation {
    ApplyRange {
        receipt: String,
    },
    SetPage {
        page: Box<super::PageSetup>,
        #[serde(rename = "headerFooter")]
        header_footer: Box<super::HeaderFooterConfig>,
    },
    Layout {
        index: usize,
        id: String,
        insert: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        block: Option<Box<DocBlock>>,
    },
    NumberHeading {
        index: usize,
        id: String,
        enabled: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        migration: Option<StudioHeadingMigration>,
    },
    AssignRole {
        index: usize,
        id: String,
        role: StudioBlockRole,
    },
    PlacePicture {
        index: usize,
        id: String,
        placement: Box<super::PicturePlacementStyle>,
    },
    Update {
        index: usize,
        id: String,
        block: Box<DocBlock>,
    },
    SetRepeatRow {
        index: usize,
        id: String,
        #[serde(rename = "patternRow")]
        pattern_row: usize,
        #[serde(rename = "beforeRow")]
        before_row: usize,
        #[serde(rename = "occurrenceIds")]
        occurrence_ids: Vec<String>,
    },
    ClearRepeatRow {
        index: usize,
        id: String,
    },
    Bind {
        index: usize,
        id: String,
        occurrence: StudioFieldOccurrence,
        expected: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        definition: Option<StudioFieldDefinition>,
    },
    EditField {
        index: usize,
        id: String,
        #[serde(rename = "occurrenceId")]
        occurrence_id: String,
        definition: StudioFieldDefinition,
    },
    Unbind {
        index: usize,
        id: String,
        #[serde(rename = "occurrenceId")]
        occurrence_id: String,
    },
    Remove {
        #[serde(rename = "unbindIds", default, skip_serializing_if = "Option::is_none")]
        unbind_ids: Option<Vec<String>>,
        index: usize,
        id: String,
    },
    Insert {
        index: usize,
        id: String,
        side: StudioInsertSide,
        block: Box<DocBlock>,
    },
    First {
        block: Box<DocBlock>,
    },
    SetExamples(StudioExampleChange),
    SetFixed {
        edge: StudioFixedEdge,
        index: usize,
        id: String,
        ids: Vec<String>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioBlockRole {
    Body,
    H1,
    H2,
    H3,
    H4,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioFixedEdge {
    Prefix,
    Suffix,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioInsertSide {
    Before,
    After,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioExampleChange {
    pub index: usize,
    pub id: String,
    pub ids: Vec<String>,
    pub action: StudioExampleAction,
    pub unlock_ids: Vec<String>,
    pub unbind_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioExampleAction {
    Mark,
    Restore,
    Neutral,
    Remove,
}

pub(crate) fn whole_unit(block: &DocBlock) -> bool {
    use super::{PictureHorizontal, PictureVertical};
    match block {
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::PageBreak { .. } => true,
        DocBlock::Paragraph { artwork, runs, .. } => {
            artwork.is_none() && runs.iter().all(|r| r.math.is_none())
        }
        DocBlock::Table { caption, grid, .. } => caption.is_none() && grid.is_some(),
        DocBlock::Image {
            caption, layout, ..
        } => {
            caption.is_none()
                && layout.as_ref().is_none_or(|layout| {
                    layout.text.is_none()
                        && layout.legacy_vml != Some(true)
                        && layout.anchor.is_none_or(|anchor| {
                            anchor.horizontal != PictureHorizontal::Margin
                                && anchor.vertical != PictureVertical::Margin
                        })
                })
        }
        DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => false,
    }
}

// Normal document readers accept historical spellings and ignore unknown
// properties. At the edit boundary only the exact native wire shape is legal,
// including nested runs. JavaScript serializes integral widths without ".0".
fn canonical(wire: &Value, decoded: &Value) -> bool {
    match (wire, decoded) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| canonical(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(k, v)| b.get(k).is_some_and(|item| canonical(v, item)))
        }
        _ => wire == decoded,
    }
}

pub(super) fn direct_changes<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<StudioDirectChanges>, D::Error> {
    let wire = Value::deserialize(d)?;
    if wire["operations"].as_array().is_none_or(|ops| {
        ops.len() > 256
            || (ops.is_empty() && wire["sourceRange"].as_str().is_none_or(str::is_empty))
    }) || serde_json::to_vec(&wire).map_err(D::Error::custom)?.len() > 16 * 1024 * 1024
    {
        return Err(D::Error::custom(
            "模板编辑记录为空或超出上限，请先保存现有修改",
        ));
    }
    let changes = StudioDirectChanges::deserialize(&wire).map_err(D::Error::custom)?;
    if !canonical(
        &wire,
        &serde_json::to_value(&changes).map_err(D::Error::custom)?,
    ) {
        return Err(D::Error::custom("模板内容修改包含未知字段或无效值"));
    }
    Ok(Some(changes))
}
