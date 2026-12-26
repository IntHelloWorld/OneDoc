use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::document::DocBlock;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSetup {
    pub size: String,
    pub width_mm: f64,
    pub height_mm: f64,
    pub margin_top_mm: f64,
    pub margin_bottom_mm: f64,
    pub margin_left_mm: f64,
    pub margin_right_mm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_grid_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_grid_line_pitch_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_grid_char_space_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_distance_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer_distance_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gutter_mm: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderFooterConfig {
    pub show_header: bool,
    pub header_text: String,
    pub header_border_bottom: bool,
    pub show_footer: bool,
    pub footer_text: String,
    pub show_page_number: bool,
    pub page_number_format: String,
    pub page_number_align: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub different_first_page: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub different_odd_even: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_header_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_page_header_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_page_footer_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_footer_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_page_number_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_size_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_font: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorPalette {
    pub primary: String,
    pub accent: String,
    pub text: String,
    pub muted: String,
    pub border: String,
    pub table_header_bg: String,
    pub table_zebra_bg: String,
    pub callout_bg: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextStyleSpec {
    pub font_zh: String,
    pub font_en: String,
    pub size_pt: f64,
    pub bold: bool,
    pub italic: bool,
    pub color: String,
    pub align: String,
    pub line_spacing_rule: String,
    pub line_spacing_value: f64,
    pub space_before_pt: f64,
    pub space_after_pt: f64,
    pub first_line_indent_chars: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_with_next: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_bottom: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypographySet {
    pub title: TextStyleSpec,
    pub subtitle: TextStyleSpec,
    pub h1: TextStyleSpec,
    pub h2: TextStyleSpec,
    pub h3: TextStyleSpec,
    pub h4: TextStyleSpec,
    pub body: TextStyleSpec,
    pub quote: TextStyleSpec,
    pub caption: TextStyleSpec,
    pub table_header: TextStyleSpec,
    pub table_cell: TextStyleSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadingNumbering {
    /// 编号规范管理开关（供 Rust 原生编号引擎、前端实时预览、AI 参考与 Lint 校验共享）
    pub enabled: bool,
    pub h1_pattern: String,
    pub h2_pattern: String,
    pub h3_pattern: String,
    pub h4_pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheme_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unnumbered_titles: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableStyleSpec {
    pub style: String,
    pub border_color: String,
    pub header_bg: String,
    pub header_text_color: String,
    pub zebra_bg: String,
    pub repeat_header: bool,
    pub cell_padding_pt: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct StyleProfile {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::heading_layout::deserialize_layouts"
    )]
    pub heading_layouts: Option<Vec<super::HeadingLayout>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::table_layout::deserialize_layouts"
    )]
    pub table_layouts: Option<Vec<super::TableLayout>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::paragraph_layout::deserialize_paragraph_layouts"
    )]
    pub paragraph_layouts: Option<Vec<super::ParagraphLayout>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub picture_placement: Option<super::PicturePlacementStyle>,
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
    pub page: PageSetup,
    pub header_footer: HeaderFooterConfig,
    pub colors: ColorPalette,
    pub typography: TypographySet,
    pub numbering: HeadingNumbering,
    pub table: TableStyleSpec,
}

impl Serialize for StyleProfile {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for StyleProfile {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let profile = Self::deserialize(d)?;
        if let Some(placement) = &profile.picture_placement {
            placement
                .validate(&profile)
                .map_err(serde::de::Error::custom)?;
        }
        Ok(profile)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DotxRoleMap {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h1: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h2: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h3: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h4: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_aliases: Option<BTreeMap<String, Vec<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_content_owners: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DoubleNumberingStyleHit {
    pub role: String,
    pub style_id: String,
    pub style_name: String,
    /// Persist an authored positive-to-zero change across template saves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explicit_zero_indent: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ilvl: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via_based_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_heading: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_combined_preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DoubleNumberingReport {
    pub has_native_heading_numbering: bool,
    pub affected_roles: Vec<DoubleNumberingStyleHit>,
    pub recommended_choice: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_expected_heading: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_actual_combined_preview: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplateSlotFlowMode {
    IndependentPage,
    InlineFlow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplateSlotKind {
    BodyTag,
    BodyPlaceholder,
    UserSelectedRange,
    StyleOnly,
}

/// Layout only. All entries, anchors and page references come from live headings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeTocLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_max_level: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hyperlink_style: Option<String>,
    pub levels: Vec<NativeTocLevel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeTocLevel {
    pub level: u8,
    pub numbered: bool,
    pub style_id: String,
    pub tabs: Vec<NativeTocTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spacing: Option<NativeTocSpacing>,
}

/// Direct automatic line spacing and optional paragraph gaps from a TOC row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeTocSpacing {
    pub line: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeTocTab {
    pub alignment: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader: Option<String>,
    /// Position in twips.
    pub position: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSlotMeta {
    pub kind: TemplateSlotKind,
    /// Input ordinals only. Never apply these to a newly attached source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_selection: Option<super::StudioZoneSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_toc: Option<NativeTocLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_flow: Option<TemplateSlotFlowMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix_flow: Option<TemplateSlotFlowMode>,
    pub has_prefix: bool,
    pub has_suffix: bool,
    pub slot_section_index: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplateFieldLocation {
    PrefixBody,
    PrefixTable,
    SuffixBody,
    SuffixTable,
    Header,
    Footer,
    TextboxChoice,
    TextboxFallback,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateFieldDef {
    pub key: String,
    pub label: String,
    pub source_kind: String,
    pub locations: Vec<TemplateFieldLocation>,
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_fallback_coverage: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateFieldDiagnostic {
    pub severity: String,
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DotxMetadata {
    pub template_id: String,
    pub shell_hash: String,
    pub meta_version: u32,
    pub source_kind: String,
    pub profile: StyleProfile,
    pub role_map: DotxRoleMap,
    pub fonts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub double_numbering: Option<DoubleNumberingReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_meta: Option<TemplateSlotMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<TemplateFieldDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<Vec<TemplateFieldDiagnostic>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_xml_item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<TemplateSkeleton>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippets: Option<Vec<TemplateSnippet>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSkeleton {
    pub version: u32,
    #[serde(deserialize_with = "super::heading_runs::deserialize_blocks")]
    pub blocks: Vec<DocBlock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSnippet {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(deserialize_with = "super::heading_runs::deserialize_blocks")]
    pub blocks: Vec<DocBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DotxTemplateEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub writing_policy: Option<super::WritingPolicy>,
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub shell_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_revision: Option<String>,
    pub source_kind: String,
    pub profile: StyleProfile,
    pub role_map: DotxRoleMap,
    pub fonts: Vec<String>,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub double_numbering: Option<DoubleNumberingReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_refreshed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_meta: Option<TemplateSlotMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<TemplateFieldDef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<Vec<TemplateFieldDiagnostic>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<TemplateSkeleton>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippets: Option<Vec<TemplateSnippet>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateEditCopySessionInfo {
    pub session_id: String,
    pub template_id: String,
    pub template_name: String,
    pub base_shell_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_template_revision: Option<String>,
    pub edit_copy_path: String,
    pub initial_file_sha256: String,
    pub initial_mtime_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateFieldModification {
    pub key: String,
    pub before: TemplateFieldDef,
    pub after: TemplateFieldDef,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateFieldSchemaDiff {
    pub added: Vec<TemplateFieldDef>,
    pub removed: Vec<TemplateFieldDef>,
    pub modified: Vec<TemplateFieldModification>,
    pub affected_filled_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateReloadDiff {
    pub session_id: String,
    pub candidate_token: String,
    pub template_id: String,
    pub base_shell_hash: String,
    pub candidate_shell_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_template_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_template_revision: Option<String>,
    pub prefix_changed: bool,
    pub suffix_changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_kind_before: Option<TemplateSlotKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_kind_after: Option<TemplateSlotKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_flow_before: Option<TemplateSlotFlowMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_flow_after: Option<TemplateSlotFlowMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix_flow_before: Option<TemplateSlotFlowMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix_flow_after: Option<TemplateSlotFlowMode>,
    pub style_changed: bool,
    pub style_diff_summary: Vec<String>,
    pub field_diff: TemplateFieldSchemaDiff,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed_zone_field_diff: Option<super::FixedZoneReloadFieldDiffReport>,
    pub skeleton_changed: bool,
    pub snippets_changed: bool,
    pub warnings: Vec<String>,
    pub candidate_entry: DotxTemplateEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAsTemplateRequest {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub category: String,
    pub style_profile: StyleProfile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_od_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_native_template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_native_shell_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_skeleton_blocks: Option<Vec<DocBlock>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_snippets: Option<Vec<TemplateSnippet>>,
}
