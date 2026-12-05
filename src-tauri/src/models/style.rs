use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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
#[serde(rename_all = "camelCase")]
pub struct StyleProfile {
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdStyleFile {
    pub format: String,
    pub schema_version: u32,
    pub profile: StyleProfile,
}
