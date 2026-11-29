use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    pub updated_at: String,
}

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
    /// 编号规范管理开关（供 AI 参考、Lint 校验与确定性重排使用；编译与渲染永不自动注入编号）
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OdManifest {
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdSaveResult {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_docblock_serde_camel_case_and_snake_case_aliases() {
        // Deserialize camelCase (frontend -> Rust)
        let camel_json = r#"[
            {"type":"table","id":"t1","headers":["A"],"rows":[["1"]],"colWidths":[1.5],"colAligns":["center"],"headerRuns":[[{"text":"A","bold":true}]],"rowRuns":[ [[{"text":"1"}]] ]},
            {"type":"image","id":"img1","src":"data:image/png;base64,AA==","widthMm":120.0,"align":"center"},
            {"type":"toc","id":"toc1","title":"目录","maxLevel":3},
            {"type":"section_break","id":"sb1","breakType":"nextPage","orientation":"landscape","pageNumberStyle":"lowerRoman","pageNumberStart":1,"differentFirstPage":true,"headerText":"H","footerText":"F","label":"S1"}
        ]"#;
        let blocks: Vec<DocBlock> =
            serde_json::from_str(camel_json).expect("camelCase parse failed");
        assert_eq!(blocks.len(), 4);

        // Serialize back -> must emit camelCase keys
        let serialized = serde_json::to_string(&blocks).expect("serialize failed");
        assert!(serialized.contains("\"colWidths\""));
        assert!(serialized.contains("\"colAligns\""));
        assert!(serialized.contains("\"headerRuns\""));
        assert!(serialized.contains("\"rowRuns\""));
        assert!(serialized.contains("\"widthMm\""));
        assert!(serialized.contains("\"maxLevel\""));
        assert!(serialized.contains("\"breakType\""));
        assert!(serialized.contains("\"pageNumberStyle\""));
        assert!(serialized.contains("\"pageNumberStart\""));
        assert!(serialized.contains("\"differentFirstPage\""));
        assert!(serialized.contains("\"headerText\""));
        assert!(serialized.contains("\"footerText\""));

        // Deserialize snake_case (LLM -> Rust)
        let snake_json = r#"[
            {"type":"table","id":"t2","headers":["A"],"rows":[["1"]],"col_widths":[2.0],"col_aligns":["right"],"header_runs":[[{"text":"A"}]],"row_runs":[ [[{"text":"1"}]] ]},
            {"type":"image","id":"img2","src":"a.png","width_mm":80.0},
            {"type":"toc","id":"toc2","max_level":2},
            {"type":"section_break","id":"sb2","break_type":"continuous","page_number_style":"decimal","page_number_start":3,"different_first_page":false,"header_text":"H2","footer_text":"F2"}
        ]"#;
        let snake_blocks: Vec<DocBlock> =
            serde_json::from_str(snake_json).expect("snake_case parse failed");
        assert_eq!(snake_blocks.len(), 4);
    }

    #[test]
    fn test_heading_num_prefix_and_numbered_backwards_compat() {
        // Legacy heading without numPrefix/numbered still parses cleanly
        let legacy: DocBlock =
            serde_json::from_str(r#"{"type":"heading","id":"h1","level":1,"text":"总则"}"#)
                .expect("legacy heading parse failed");
        match &legacy {
            DocBlock::Heading {
                num_prefix,
                numbered,
                ..
            } => {
                assert_eq!(*num_prefix, None);
                assert_eq!(*numbered, None);
            }
            _ => panic!("expected Heading"),
        }
        let legacy_ser = serde_json::to_string(&legacy).unwrap();
        assert!(!legacy_ser.contains("numPrefix"));
        assert!(!legacy_ser.contains("numbered"));

        // New camelCase and snake_case alias deserialization
        let camel: DocBlock = serde_json::from_str(
            r#"{"type":"heading","id":"h2","level":1,"text":"总体要求","numPrefix":"一、","numbered":true}"#,
        )
        .expect("camelCase heading parse failed");
        let camel_ser = serde_json::to_string(&camel).unwrap();
        assert!(camel_ser.contains("\"numPrefix\":\"一、\""));
        assert!(camel_ser.contains("\"numbered\":true"));

        let snake: DocBlock = serde_json::from_str(
            r#"{"type":"heading","id":"h3","level":1,"text":"摘要","num_prefix":"","numbered":false}"#,
        )
        .expect("snake_case heading parse failed");
        match snake {
            DocBlock::Heading {
                num_prefix,
                numbered,
                ..
            } => {
                assert_eq!(num_prefix.as_deref(), Some(""));
                assert_eq!(numbered, Some(false));
            }
            _ => panic!("expected Heading"),
        }
    }

    #[test]
    fn test_heading_numbering_new_optional_fields_and_unknown_tolerance() {
        // Legacy JSON without new optional fields parses and omits None on re-serialize
        let legacy_json = r#"{
            "enabled": true,
            "h1Pattern": "{zh1}、",
            "h2Pattern": "（{zh2}）",
            "h3Pattern": "{n3}.",
            "h4Pattern": "（{n4}）"
        }"#;
        let legacy: HeadingNumbering = serde_json::from_str(legacy_json).expect("legacy numbering");
        assert_eq!(legacy.scheme_id, None);
        assert_eq!(legacy.suffix, None);
        assert_eq!(legacy.unnumbered_titles, None);
        assert_eq!(legacy.export_mode, None);
        let legacy_ser = serde_json::to_string(&legacy).unwrap();
        assert!(!legacy_ser.contains("schemeId"));
        assert!(!legacy_ser.contains("suffix"));
        assert!(!legacy_ser.contains("unnumberedTitles"));
        assert!(!legacy_ser.contains("exportMode"));

        // New TS fields + unknown future field deserialize cleanly and preserve known fields
        let extended_json = r#"{
            "enabled": true,
            "h1Pattern": "{n1}. ",
            "h2Pattern": "{n1}.{n2} ",
            "h3Pattern": "{n1}.{n2}.{n3} ",
            "h4Pattern": "({n4}) ",
            "schemeId": "academic",
            "suffix": "space",
            "unnumberedTitles": ["摘要", "参考文献"],
            "exportMode": "text",
            "futureUnknownField": 42
        }"#;
        let ext: HeadingNumbering =
            serde_json::from_str(extended_json).expect("extended numbering");
        assert_eq!(ext.scheme_id.as_deref(), Some("academic"));
        assert_eq!(ext.suffix.as_deref(), Some("space"));
        assert_eq!(
            ext.unnumbered_titles.as_deref(),
            Some(&["摘要".to_string(), "参考文献".to_string()][..])
        );
        assert_eq!(ext.export_mode.as_deref(), Some("text"));
        let ext_ser = serde_json::to_string(&ext).unwrap();
        assert!(ext_ser.contains("\"schemeId\":\"academic\""));
        assert!(ext_ser.contains("\"unnumberedTitles\":[\"摘要\",\"参考文献\"]"));
    }
}
