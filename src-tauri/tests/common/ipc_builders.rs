use onedoc_lib::docx_inspector::{DocxStyleAnalysis, InferredRoleCluster};
use onedoc_lib::font_checker::{FontCheckResult, FontMatchStatus};
use onedoc_lib::models::{
    ColorPalette, DocBlock, DocDocument, HeaderFooterConfig, HeadingNumbering, OdManifest,
    OdPackagePayload, PageSetup, StyleProfile, TableStyleSpec, TextRun, TextStyleSpec,
    TypographySet,
};
use onedoc_lib::pdf_exporter::PdfExportResult;
use onedoc_lib::pi_sidecar::PiSidecarStatus;
use onedoc_lib::workspace::search::WorkspaceSearchHit;
use onedoc_lib::workspace::watcher::WorkspaceWatchStatus;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

fn ipc_fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("ipc")
}

fn normalize_lf(s: &str) -> String {
    s.replace("\r\n", "\n")
}

fn sample_text_spec(
    font_zh: &str,
    size_pt: f64,
    bold: bool,
    align: &str,
    line_spacing_rule: &str,
    line_spacing_value: f64,
    first_line_indent_chars: f64,
) -> TextStyleSpec {
    TextStyleSpec {
        font_zh: font_zh.to_string(),
        font_en: "Times New Roman".to_string(),
        size_pt,
        bold,
        italic: false,
        color: "#000000".to_string(),
        align: align.to_string(),
        line_spacing_rule: line_spacing_rule.to_string(),
        line_spacing_value,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    }
}

fn with_keep_with_next(mut spec: TextStyleSpec) -> TextStyleSpec {
    spec.keep_with_next = Some(true);
    spec
}

fn with_background_color(mut spec: TextStyleSpec, bg: &str) -> TextStyleSpec {
    spec.background_color = Some(bg.to_string());
    spec
}

pub fn golden_style_profile() -> StyleProfile {
    StyleProfile {
        heading_layouts: None,
        table_layouts: None,
        paragraph_layouts: None,
        picture_placement: None,
        id: "gov-gbt9704".to_string(),
        name: "党政机关公文 (GB/T 9704)".to_string(),
        description: "国标公文排版规范".to_string(),
        category: "gov".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 37.0,
            margin_bottom_mm: 35.0,
            margin_left_mm: 28.0,
            margin_right_mm: 26.0,
            doc_grid_type: None,
            doc_grid_line_pitch_pt: None,
            doc_grid_char_space_pt: None,
            header_distance_mm: None,
            footer_distance_mm: None,
            gutter_mm: None,
        },
        header_footer: HeaderFooterConfig {
            show_header: false,
            header_text: String::new(),
            header_border_bottom: false,
            show_footer: true,
            footer_text: String::new(),
            show_page_number: true,
            page_number_format: "dash".to_string(),
            page_number_align: "center".to_string(),
            different_first_page: Some(false),
            different_odd_even: None,
            even_header_text: None,
            even_footer_align: None,
            even_page_number_align: None,
            first_page_header_text: None,
            first_page_footer_text: None,
            page_number_size_pt: None,
            page_number_font: None,
        },
        colors: ColorPalette {
            primary: "#CC0000".to_string(),
            accent: "#CC0000".to_string(),
            text: "#000000".to_string(),
            muted: "#475569".to_string(),
            border: "#000000".to_string(),
            table_header_bg: "transparent".to_string(),
            table_zebra_bg: "transparent".to_string(),
            callout_bg: "#FEF2F2".to_string(),
        },
        typography: TypographySet {
            title: sample_text_spec("方正小标宋简体", 22.0, false, "center", "exact", 30.0, 0.0),
            subtitle: sample_text_spec("仿宋_GB2312", 16.0, false, "center", "exact", 28.0, 0.0),
            h1: with_keep_with_next(sample_text_spec(
                "黑体", 16.0, false, "left", "exact", 28.0, 2.0,
            )),
            h2: with_keep_with_next(sample_text_spec(
                "楷体_GB2312",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            )),
            h3: with_keep_with_next(sample_text_spec(
                "仿宋_GB2312",
                16.0,
                true,
                "left",
                "exact",
                28.0,
                2.0,
            )),
            h4: with_keep_with_next(sample_text_spec(
                "仿宋_GB2312",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            )),
            body: sample_text_spec("仿宋_GB2312", 16.0, false, "justify", "exact", 28.0, 2.0),
            quote: with_background_color(
                sample_text_spec("楷体_GB2312", 14.0, false, "justify", "exact", 24.0, 0.0),
                "#FEF2F2",
            ),
            caption: sample_text_spec("黑体", 10.5, true, "center", "multiple", 1.25, 0.0),
            table_header: sample_text_spec("黑体", 10.5, true, "center", "multiple", 1.15, 0.0),
            table_cell: sample_text_spec("仿宋_GB2312", 10.5, false, "left", "multiple", 1.15, 0.0),
        },
        numbering: HeadingNumbering {
            enabled: true,
            h1_pattern: "{zh1}、".to_string(),
            h2_pattern: "（{zh2}）".to_string(),
            h3_pattern: "{n3}.".to_string(),
            h4_pattern: "（{n4}）".to_string(),
            scheme_id: Some("gov".to_string()),
            suffix: Some("none".to_string()),
            unnumbered_titles: Some(vec![
                "摘要".to_string(),
                "目录".to_string(),
                "参考文献".to_string(),
                "致谢".to_string(),
                "附录".to_string(),
            ]),
            export_mode: Some("text".to_string()),
        },
        table: TableStyleSpec {
            style: "three_line".to_string(),
            border_color: "#000000".to_string(),
            header_bg: "transparent".to_string(),
            header_text_color: "#000000".to_string(),
            zebra_bg: "transparent".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.0,
        },
    }
}

pub fn golden_doc_document() -> DocDocument {
    DocDocument {
        id: "doc-ipc-golden-01".to_string(),
        title: "OneDoc IPC 黄金契约样张".to_string(),
        style_profile_id: "gov-gbt9704".to_string(),
        fields: None,
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "OneDoc IPC 黄金契约样张".to_string(),
            },
            DocBlock::Subtitle {
                id: "sub1".to_string(),
                text: "覆盖全 13 种 DocBlock 变体".to_string(),
            },
            DocBlock::Divider {
                id: "hr1".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目 录".to_string()),
                max_level: Some(3),
            },
            DocBlock::Heading {
                id: "s1".to_string(),
                level: 1,
                text: "总体要求".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![
                    TextRun::plain("普通文本与"),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "重点强调".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
                        superscript: None,
                        typography: None,
                        code: Some(false),
                        color: Some("#CC0000".to_string()),
                    },
                ],
                indent: Some(true),
                align: Some("justify".to_string()),
            },
            DocBlock::List {
                id: "l1".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("第一项")],
                    vec![TextRun::plain("第二项")],
                ],
            },
            DocBlock::Quote {
                id: "q1".to_string(),
                title: Some("架构提示".to_string()),
                text: "所有跨端契约由黄金 JSON 锁定。".to_string(),
                variant: Some("note".to_string()),
            },
            DocBlock::CodeBlock {
                id: "c1".to_string(),
                language: Some("rust".to_string()),
                code: "fn main() { println!(\"ok\"); }".to_string(),
            },
            DocBlock::Table {
                id: "t1".to_string(),
                caption: Some("表1 指标对比".to_string()),
                headers: vec!["指标".to_string(), "数值".to_string()],
                rows: vec![vec!["一致性".to_string(), "100%".to_string()]],
                col_widths: Some(vec![2.0, 1.0]),
                col_aligns: Some(vec!["left".to_string(), "right".to_string()]),
                header_runs: Some(vec![
                    vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "指标".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: None,
                    }],
                    vec![TextRun::plain("数值")],
                ]),
                grid: None,
                row_runs: Some(vec![vec![
                    vec![TextRun::plain("一致性")],
                    vec![TextRun {
                        field_ref: None,
                        math: None,
                        text: "100%".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
                        code: None,
                        color: Some("#1D4ED8".to_string()),
                    }],
                ]]),
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: "assets/0123456789abcdef.png".to_string(),
                alt: Some("系统架构图".to_string()),
                caption: Some("图1 系统架构".to_string()),
                width_mm: Some(120.5),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
                layout_ref: None,
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(true),
                header_text: Some("附录页眉".to_string()),
                footer_text: Some("附录页脚".to_string()),
                label: Some("横向宽表节".to_string()),
            },
        ],
    }
}

pub fn golden_od_package_payload() -> OdPackagePayload {
    let style = golden_style_profile();
    let doc = golden_doc_document();
    let mut doc_overrides = BTreeMap::new();
    doc_overrides.insert(
        "/headerFooter/headerText".to_string(),
        serde_json::json!("自定义页眉"),
    );
    let mut assets = BTreeMap::new();
    assets.insert(
        "assets/0123456789abcdef.png".to_string(),
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".to_string(),
    );
    OdPackagePayload {
        disk_revision: "a".repeat(64),
        path: "/workspace/demo/report.od".to_string(),
        manifest: OdManifest {
        required_capabilities: None,
            format: "onedoc-document".to_string(),
            schema_version: 1,
            doc_id: doc.id.clone(),
            title: doc.title.clone(),
            template_id: style.id.clone(),
            template_name: style.name.clone(),
            template_hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                .to_string(),
            updated_at: "2026-11-28T12:00:00Z".to_string(),
        },
        document: doc,
        doc_xml: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<od-doc version=\"1\">\n  <od-title>OneDoc IPC 黄金契约样张</od-title>\n</od-doc>\n".to_string(),
        template_snapshot: style,
        doc_overrides,
        assets,
        native_template: None,
        warnings: vec!["示例告警：已忽略未知属性".to_string()],
        error: None,
    }
}

pub fn golden_docx_style_analysis() -> DocxStyleAnalysis {
    let style = golden_style_profile();
    DocxStyleAnalysis {
        summary: vec![
            "纸张：A4 (210×297mm)".to_string(),
            "正文：仿宋_GB2312 16pt".to_string(),
        ],
        clusters: vec![
            InferredRoleCluster {
                cluster_id: "cluster-1".to_string(),
                suggested_role: "h1".to_string(),
                confidence: 0.95,
                paragraph_count: 3,
                sample_texts: vec!["一、总体要求".to_string(), "二、重点任务".to_string()],
                spec: style.typography.h1.clone(),
                detected_numbering_pattern: Some("{zh1}、".to_string()),
            },
            InferredRoleCluster {
                cluster_id: "cluster-2".to_string(),
                suggested_role: "body".to_string(),
                confidence: 0.92,
                paragraph_count: 12,
                sample_texts: vec!["正文示例段落。".to_string()],
                spec: style.typography.body.clone(),
                detected_numbering_pattern: None,
            },
        ],
        warnings: vec![],
        profile: style,
        double_numbering: None,
    }
}

pub fn golden_pdf_export_result() -> PdfExportResult {
    PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    }
}

pub fn golden_font_check_results() -> Vec<FontCheckResult> {
    vec![
        FontCheckResult {
            font: "仿宋_GB2312".to_string(),
            installed: true,
            status: FontMatchStatus::Alias,
            resolved_family: Some("仿宋".to_string()),
            matched_file: Some("C:\\Windows\\Fonts\\simfang.ttf".to_string()),
        },
        FontCheckResult {
            font: "NonExistentFontXYZ".to_string(),
            installed: false,
            status: FontMatchStatus::Missing,
            resolved_family: None,
            matched_file: None,
        },
        FontCheckResult {
            font: "Arial".to_string(),
            installed: true,
            status: FontMatchStatus::Exact,
            resolved_family: Some("Arial".to_string()),
            matched_file: Some("C:\\Windows\\Fonts\\arial.ttf".to_string()),
        },
    ]
}

pub fn golden_workspace_search_hits() -> Vec<WorkspaceSearchHit> {
    vec![
        WorkspaceSearchHit {
            path: "/workspace/demo/01_方案.od".to_string(),
            relative_path: "01_方案.od".to_string(),
            name: "01_方案.od".to_string(),
            kind: "od".to_string(),
            line_number: 4,
            snippet: "……通过确定性样式编译器保障排版一致……".to_string(),
            match_count: 2,
        },
        WorkspaceSearchHit {
            path: "/workspace/demo/notes/meeting.md".to_string(),
            relative_path: "notes/meeting.md".to_string(),
            name: "meeting.md".to_string(),
            kind: "md".to_string(),
            line_number: 12,
            snippet: "- 确认编译器黄金测试基线".to_string(),
            match_count: 1,
        },
    ]
}

pub fn golden_pi_sidecar_status() -> PiSidecarStatus {
    PiSidecarStatus {
        running: true,
        instance_id: 2,
        entry_path: Some("/app/agent-sidecar/dist/server.js".to_string()),
        last_error: None,
    }
}

pub fn golden_workspace_watch_status() -> WorkspaceWatchStatus {
    WorkspaceWatchStatus {
        watch_id: 1,
        active: true,
        state: "active".to_string(),
        root_path: Some("/workspace/demo".to_string()),
        reason: None,
    }
}

fn assert_no_null_values(val: &Value, context: &str) {
    match val {
        Value::Null => panic!("unexpected explicit JSON null in {context}"),
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                assert_no_null_values(item, &format!("{context}[{idx}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_no_null_values(v, &format!("{context}.{k}"));
            }
        }
        _ => {}
    }
}

pub fn assert_golden_serialize_and_roundtrip<T>(fixture_name: &str, value: &T) -> Value
where
    T: Serialize + DeserializeOwned,
{
    let path = ipc_fixture_dir().join(fixture_name);
    let expected = normalize_lf(
        &fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("missing IPC golden fixture {}: {e}", path.display())),
    );
    let actual = format!(
        "{}\n",
        serde_json::to_string_pretty(value).expect("serialize IPC DTO failed")
    );
    assert_eq!(
        actual, expected,
        "IPC golden mismatch for {fixture_name}!\n--- ACTUAL ---\n{actual}\n--- EXPECTED ---\n{expected}"
    );

    let roundtripped: T = serde_json::from_str(&expected)
        .unwrap_or_else(|e| panic!("failed to deserialize {fixture_name}: {e}"));
    let reserialized = format!(
        "{}\n",
        serde_json::to_string_pretty(&roundtripped).expect("re-serialize IPC DTO failed")
    );
    assert_eq!(
        reserialized, expected,
        "IPC golden round-trip mismatch for {fixture_name}"
    );

    let parsed: Value = serde_json::from_str(&expected).expect("parse golden as JSON Value");
    assert_no_null_values(&parsed, fixture_name);
    parsed
}

pub fn assert_golden_serialize_only<T: Serialize>(fixture_name: &str, value: &T) -> Value {
    let path = ipc_fixture_dir().join(fixture_name);
    let expected = normalize_lf(
        &fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("missing IPC golden fixture {}: {e}", path.display())),
    );
    let actual = format!(
        "{}\n",
        serde_json::to_string_pretty(value).expect("serialize IPC DTO failed")
    );
    assert_eq!(
        actual, expected,
        "IPC golden mismatch for {fixture_name}!\n--- ACTUAL ---\n{actual}\n--- EXPECTED ---\n{expected}"
    );
    let parsed: Value = serde_json::from_str(&expected).expect("parse golden as JSON Value");
    assert_no_null_values(&parsed, fixture_name);
    parsed
}
