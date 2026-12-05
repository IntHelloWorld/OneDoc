use onedoc_lib::docx_inspector::{DocxStyleAnalysis, InferredRoleCluster};
use onedoc_lib::docx_patcher::{DocxParagraphInfo, DocxPatchOperation, DocxPatchResult};
use onedoc_lib::font_checker::{FontCheckResult, FontMatchStatus};
use onedoc_lib::models::{
    ColorPalette, DocBlock, DocDocument, ExtractedStyleResult, FileTreeNode, HeaderFooterConfig,
    HeadingNumbering, OdManifest, OdPackagePayload, OdSaveResult, PageSetup, StyleProfile,
    TableStyleSpec, TextRun, TextStyleSpec, TypographySet, WorkspaceFileContent,
};
use onedoc_lib::pdf_exporter::PdfExportResult;
use onedoc_lib::pi_sidecar::{PiSidecarExitEvent, PiSidecarStatus};
use onedoc_lib::recovery::RecoveryDraft;
use onedoc_lib::render_service::{
    CancelRenderResult, DetectedRenderEngine, RenderDocxPdfResult, RenderEngineKind,
    RenderEnginesStatus, RenderProgressEvent, RenderStage,
};
use onedoc_lib::workspace::search::WorkspaceSearchHit;
use onedoc_lib::workspace::watcher::{
    WorkspaceChangedPayload, WorkspaceWatchErrorPayload, WorkspaceWatchStatus,
};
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

fn golden_style_profile() -> StyleProfile {
    StyleProfile {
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

fn golden_doc_document() -> DocDocument {
    DocDocument {
        id: "doc-ipc-golden-01".to_string(),
        title: "OneDoc IPC 黄金契约样张".to_string(),
        style_profile_id: "gov-gbt9704".to_string(),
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
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![
                    TextRun::plain("普通文本与"),
                    TextRun {
                        text: "重点强调".to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: Some(true),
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
                        text: "指标".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    }],
                    vec![TextRun::plain("数值")],
                ]),
                row_runs: Some(vec![vec![
                    vec![TextRun::plain("一致性")],
                    vec![TextRun {
                        text: "100%".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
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
                align: Some("center".to_string()),
            },
            DocBlock::PageBreak {
                id: "pb1".to_string(),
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

fn golden_od_package_payload() -> OdPackagePayload {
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
        path: "/workspace/demo/report.od".to_string(),
        manifest: OdManifest {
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

fn golden_docx_style_analysis() -> DocxStyleAnalysis {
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
    }
}

fn golden_docx_paragraph_infos() -> Vec<DocxParagraphInfo> {
    vec![
        DocxParagraphInfo {
            index: 0,
            text: "关于开展数字化专项工作的通知".to_string(),
            style_id: Some("OneDocTitle".to_string()),
            in_table: false,
            has_drawing: false,
        },
        DocxParagraphInfo {
            index: 1,
            text: "单元格内带图段落".to_string(),
            style_id: None,
            in_table: true,
            has_drawing: true,
        },
    ]
}

fn golden_docx_patch_operations() -> Vec<DocxPatchOperation> {
    vec![
        DocxPatchOperation::ReplaceParagraph {
            paragraph_index: 1,
            new_text: "修订后的段落内容。".to_string(),
            as_track_change: Some(true),
        },
        DocxPatchOperation::FindReplace {
            find: "甲方".to_string(),
            replace: "采购方".to_string(),
            occurrence: Some(1),
            as_track_change: None,
        },
        DocxPatchOperation::InsertAfter {
            paragraph_index: 2,
            text: "补充条款说明。".to_string(),
            style_id: None,
            as_track_change: Some(true),
        },
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 3,
            as_track_change: Some(false),
        },
        DocxPatchOperation::AddComment {
            paragraph_index: 0,
            target_text: Some("数字化".to_string()),
            comment: "请核对文号规范".to_string(),
            author: None,
        },
    ]
}

fn golden_docx_patch_result() -> DocxPatchResult {
    DocxPatchResult {
        output_path: "/workspace/demo/patched.docx".to_string(),
        applied_count: 5,
        track_changes_count: 3,
        comments_added: 1,
        warnings: vec!["find_replace: 仅替换第 1 处匹配".to_string()],
    }
}

fn golden_pdf_export_result() -> PdfExportResult {
    PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    }
}

fn golden_font_check_results() -> Vec<FontCheckResult> {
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

fn golden_workspace_search_hits() -> Vec<WorkspaceSearchHit> {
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

fn golden_pi_sidecar_status() -> PiSidecarStatus {
    PiSidecarStatus {
        running: true,
        instance_id: 2,
        entry_path: Some("/app/agent-sidecar/dist/server.js".to_string()),
        last_error: None,
    }
}

fn golden_workspace_watch_status() -> WorkspaceWatchStatus {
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

fn assert_golden_serialize_and_roundtrip<T>(fixture_name: &str, value: &T) -> Value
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

fn assert_golden_serialize_only<T: Serialize>(fixture_name: &str, value: &T) -> Value {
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

#[test]
fn test_g1_all_core_ipc_dto_golden_json_contracts() {
    // 1. DocDocument (all 13 DocBlock variants, camelCase output, None omitted)
    let doc_val =
        assert_golden_serialize_and_roundtrip("doc_document.json", &golden_doc_document());
    let blocks = doc_val["blocks"].as_array().unwrap();
    assert_eq!(
        blocks.len(),
        13,
        "doc_document.json must cover all 13 DocBlock variants"
    );

    // 2. StyleProfile (nested camelCase + skip_serializing_if = Option::is_none)
    let style_val =
        assert_golden_serialize_and_roundtrip("style_profile.json", &golden_style_profile());
    assert!(style_val["headerFooter"].get("differentOddEven").is_none());
    assert!(style_val["typography"]["body"]
        .get("keepWithNext")
        .is_none());

    // 3. OdPackagePayload (error omitted when None)
    let od_val = assert_golden_serialize_and_roundtrip(
        "od_package_payload.json",
        &golden_od_package_payload(),
    );
    assert!(
        od_val.get("error").is_none(),
        "OdPackagePayload.error must be omitted when None"
    );

    // 4. DocxStyleAnalysis + InferredRoleCluster (OD-3 B: None omitted, no explicit null)
    let analysis_val = assert_golden_serialize_and_roundtrip(
        "docx_style_analysis.json",
        &golden_docx_style_analysis(),
    );
    assert_eq!(
        analysis_val["clusters"][0]["detectedNumberingPattern"],
        Value::String("{zh1}、".to_string())
    );
    assert!(
        analysis_val["clusters"][1]
            .get("detectedNumberingPattern")
            .is_none(),
        "InferredRoleCluster.detectedNumberingPattern must be omitted when None"
    );

    // 5. DocxParagraphInfo (OD-3 B: styleId omitted when None)
    let para_val = assert_golden_serialize_and_roundtrip(
        "docx_paragraph_info.json",
        &golden_docx_paragraph_infos(),
    );
    assert_eq!(
        para_val[0]["styleId"],
        Value::String("OneDocTitle".to_string())
    );
    assert!(
        para_val[1].get("styleId").is_none(),
        "DocxParagraphInfo.styleId must be omitted when None"
    );

    // 6. DocxPatchOperation (all 5 variants; OD-3 B: None optional fields omitted)
    let ops_val = assert_golden_serialize_and_roundtrip(
        "docx_patch_operation.json",
        &golden_docx_patch_operations(),
    );
    assert_eq!(ops_val.as_array().unwrap().len(), 5);
    assert!(ops_val[1].get("asTrackChange").is_none());
    assert!(ops_val[2].get("styleId").is_none());
    assert!(ops_val[4].get("author").is_none());

    // 7. DocxPatchResult
    let patch_res_val = assert_golden_serialize_and_roundtrip(
        "docx_patch_result.json",
        &golden_docx_patch_result(),
    );
    assert_eq!(patch_res_val["appliedCount"], 5);

    // 8. PdfExportResult (OD-3 B: outputPath & engine omitted when None)
    let pdf_val = assert_golden_serialize_and_roundtrip(
        "pdf_export_result.json",
        &golden_pdf_export_result(),
    );
    assert!(pdf_val.get("outputPath").is_none());
    assert!(pdf_val.get("engine").is_none());
    assert_eq!(pdf_val["fallbackPrint"], Value::Bool(true));

    // 9. FontCheckResult (OD-3 B: resolvedFamily & matchedFile omitted when None)
    let font_val = assert_golden_serialize_and_roundtrip(
        "font_check_result.json",
        &golden_font_check_results(),
    );
    assert_eq!(font_val[0]["status"], "alias");
    assert_eq!(font_val[0]["resolvedFamily"], "仿宋");
    assert_eq!(font_val[1]["status"], "missing");
    assert!(font_val[1].get("resolvedFamily").is_none());
    assert!(font_val[1].get("matchedFile").is_none());
    assert_eq!(font_val[2]["status"], "exact");
    assert_eq!(font_val[2]["resolvedFamily"], "Arial");

    // 10. WorkspaceSearchHit
    let search_val = assert_golden_serialize_and_roundtrip(
        "workspace_search_hit.json",
        &golden_workspace_search_hits(),
    );
    assert_eq!(search_val.as_array().unwrap().len(), 2);

    // 11. PiSidecarStatus (Serialize-only; OD-3 B: lastError omitted when None)
    let sidecar_val =
        assert_golden_serialize_only("pi_sidecar_status.json", &golden_pi_sidecar_status());
    assert_eq!(sidecar_val["instanceId"], 2);
    assert!(sidecar_val.get("lastError").is_none());

    // 12. WorkspaceWatchStatus (Serialize-only; OD-3 B: reason omitted when None)
    let watch_val = assert_golden_serialize_only(
        "workspace_watch_status.json",
        &golden_workspace_watch_status(),
    );
    assert_eq!(watch_val["watchId"], 1);
    assert!(watch_val.get("reason").is_none());

    // 13. RecoveryDraft (OD-4 B + OD-3 B: None optional fields omitted, zero null)
    let recovery_drafts = vec![
        RecoveryDraft {
            path: Some("/workspace/demo/report.od".to_string()),
            doc_id: "doc-ipc-golden-01".to_string(),
            xml: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<od-doc version=\"1\">\n  <od-title>未保存恢复草稿</od-title>\n</od-doc>\n".to_string(),
            saved_at: "2026-11-29T16:00:00Z".to_string(),
            base_updated_at: Some("2026-11-29T15:55:00Z".to_string()),
            edit_revision: Some(12),
        },
        RecoveryDraft {
            path: None,
            doc_id: "doc-unsaved-draft-02".to_string(),
            xml: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<od-doc version=\"1\">\n  <p>尚未落盘的新建文档草稿</p>\n</od-doc>\n".to_string(),
            saved_at: "2026-11-29T16:05:00Z".to_string(),
            base_updated_at: None,
            edit_revision: None,
        },
    ];
    let recovery_val =
        assert_golden_serialize_and_roundtrip("recovery_draft.json", &recovery_drafts);
    assert_eq!(recovery_val[0]["editRevision"], 12);
    assert!(recovery_val[1].get("path").is_none());
    assert!(recovery_val[1].get("baseUpdatedAt").is_none());
    assert!(recovery_val[1].get("editRevision").is_none());
}

#[test]
fn test_g1_dual_case_deserialization_and_auxiliary_ipc_dtos() {
    // DocxPatchOperation accepts BOTH snake_case (LLM) and camelCase (TS) for all 5 variants
    let snake_ops_json = r#"[
        {"op":"replace_paragraph","paragraph_index":0,"new_text":"改写后","as_track_change":true},
        {"op":"find_replace","find":"旧词","replace":"新词","occurrence":2,"as_track_change":false},
        {"op":"insert_after","paragraph_index":1,"text":"新段","style_id":"Normal","as_track_change":true},
        {"op":"delete_paragraph","paragraph_index":2,"as_track_change":false},
        {"op":"add_comment","paragraph_index":0,"target_text":"锚点","comment":"批注内容","author":"审校"}
    ]"#;
    let snake_ops: Vec<DocxPatchOperation> =
        serde_json::from_str(snake_ops_json).expect("snake_case DocxPatchOperation parse");
    let re_ser = serde_json::to_string(&snake_ops).unwrap();
    assert!(re_ser.contains("\"paragraphIndex\":0"));
    assert!(re_ser.contains("\"newText\":\"改写后\""));
    assert!(re_ser.contains("\"asTrackChange\":true"));
    assert!(re_ser.contains("\"styleId\":\"Normal\""));
    assert!(re_ser.contains("\"targetText\":\"锚点\""));

    // DocBlock dual-case deserialization for all multi-word fields
    let snake_blocks_json = r#"[
        {"type":"heading","id":"h1","level":1,"text":"总则","num_prefix":"一、","numbered":true},
        {"type":"table","id":"t1","headers":["A"],"rows":[["1"]],"col_widths":[1.5],"col_aligns":["center"],"header_runs":[[{"text":"A"}]],"row_runs":[[[{"text":"1"}]]]},
        {"type":"image","id":"img1","src":"assets/a.png","width_mm":88.5},
        {"type":"toc","id":"toc1","max_level":2},
        {"type":"section_break","id":"sb1","break_type":"continuous","page_number_style":"decimal","page_number_start":2,"different_first_page":false,"header_text":"","footer_text":""}
    ]"#;
    let blocks: Vec<DocBlock> =
        serde_json::from_str(snake_blocks_json).expect("snake_case DocBlock parse");
    assert_eq!(blocks.len(), 5);
    let blocks_ser = serde_json::to_string(&blocks).unwrap();
    for key in [
        "\"numPrefix\"",
        "\"colWidths\"",
        "\"colAligns\"",
        "\"headerRuns\"",
        "\"rowRuns\"",
        "\"widthMm\"",
        "\"maxLevel\"",
        "\"breakType\"",
        "\"pageNumberStyle\"",
        "\"pageNumberStart\"",
        "\"differentFirstPage\"",
        "\"headerText\"",
        "\"footerText\"",
    ] {
        assert!(blocks_ser.contains(key), "missing camelCase key {key}");
    }

    // Auxiliary IPC DTOs & Tauri event payloads wire contract checks
    let file_node = FileTreeNode {
        name: "demo.od".to_string(),
        path: "/ws/demo.od".to_string(),
        relative_path: "demo.od".to_string(),
        is_dir: false,
        kind: "od".to_string(),
        size: Some(2048),
        children: None,
    };
    let node_val = serde_json::to_value(&file_node).unwrap();
    assert_eq!(node_val["relativePath"], "demo.od");
    assert_eq!(node_val["isDir"], false);
    assert!(
        node_val.get("children").is_none(),
        "FileTreeNode.children must be omitted when None"
    );

    let ws_content = WorkspaceFileContent {
        path: "/ws/a.md".to_string(),
        name: "a.md".to_string(),
        kind: "md".to_string(),
        content: "# Hi".to_string(),
    };
    let ws_val = serde_json::to_value(&ws_content).unwrap();
    assert_eq!(ws_val["kind"], "md");

    let save_res = OdSaveResult {
        path: "/ws/demo.od".to_string(),
        manifest: golden_od_package_payload().manifest,
        doc_xml: "<od-doc version=\"1\"/>".to_string(),
        document: golden_doc_document(),
        assets: BTreeMap::new(),
        assets_written: 1,
        assets_removed: 0,
        warnings: vec![],
    };
    let save_val = serde_json::to_value(&save_res).unwrap();
    assert_eq!(save_val["assetsWritten"], 1);
    assert_eq!(save_val["assetsRemoved"], 0);

    let extracted = ExtractedStyleResult {
        profile: golden_style_profile(),
        summary: vec!["ok".to_string()],
    };
    assert_eq!(
        serde_json::to_value(&extracted).unwrap()["summary"][0],
        "ok"
    );

    let exit_ev = PiSidecarExitEvent {
        instance_id: 3,
        reason: "process_exited".to_string(),
        last_error: None,
    };
    let exit_val = serde_json::to_value(&exit_ev).unwrap();
    assert_eq!(exit_val["instanceId"], 3);
    assert!(
        exit_val.get("lastError").is_none(),
        "PiSidecarExitEvent.lastError must be omitted when None"
    );

    let changed_ev = WorkspaceChangedPayload {
        root_path: "/ws".to_string(),
        watch_id: 7,
    };
    let changed_val = serde_json::to_value(&changed_ev).unwrap();
    assert_eq!(changed_val["rootPath"], "/ws");
    assert_eq!(changed_val["watchId"], 7);

    let watch_err_ev = WorkspaceWatchErrorPayload {
        root_path: "/ws".to_string(),
        watch_id: 7,
        kind: "watcher_error".to_string(),
        message: "io error".to_string(),
    };
    let watch_err_val = serde_json::to_value(&watch_err_ev).unwrap();
    assert_eq!(watch_err_val["watchId"], 7);
    assert_eq!(watch_err_val["kind"], "watcher_error");

    // G1 zero-null & dual-case round-trip check for docGrid, pgMar distances, and even footer options
    let mut extended_style = golden_style_profile();
    let baseline_json = serde_json::to_string(&extended_style).unwrap();
    for omitted in [
        "docGridType",
        "docGridLinePitchPt",
        "docGridCharSpacePt",
        "headerDistanceMm",
        "footerDistanceMm",
        "gutterMm",
        "evenFooterAlign",
        "evenPageNumberAlign",
        "pageNumberSizePt",
        "pageNumberFont",
    ] {
        assert!(
            !baseline_json.contains(omitted),
            "omitted optional key {omitted} must not serialize when None"
        );
    }
    extended_style.page.doc_grid_type = Some("linesAndChars".to_string());
    extended_style.page.doc_grid_line_pitch_pt = Some(15.6);
    extended_style.page.doc_grid_char_space_pt = Some(1.25);
    extended_style.page.header_distance_mm = Some(15.0);
    extended_style.page.footer_distance_mm = Some(17.5);
    extended_style.page.gutter_mm = Some(5.0);
    extended_style.header_footer.even_footer_align = Some("left".to_string());
    extended_style.header_footer.even_page_number_align = Some("left".to_string());
    extended_style.header_footer.page_number_size_pt = Some(14.0);
    extended_style.header_footer.page_number_font = Some("宋体".to_string());
    let ext_val = serde_json::to_value(&extended_style).unwrap();
    assert_eq!(ext_val["page"]["docGridType"], "linesAndChars");
    assert_eq!(ext_val["page"]["docGridLinePitchPt"], 15.6);
    assert_eq!(ext_val["page"]["docGridCharSpacePt"], 1.25);
    assert_eq!(ext_val["page"]["headerDistanceMm"], 15.0);
    assert_eq!(ext_val["page"]["footerDistanceMm"], 17.5);
    assert_eq!(ext_val["page"]["gutterMm"], 5.0);
    assert_eq!(ext_val["headerFooter"]["evenFooterAlign"], "left");
    assert_eq!(ext_val["headerFooter"]["evenPageNumberAlign"], "left");
    assert_eq!(ext_val["headerFooter"]["pageNumberSizePt"], 14.0);
    assert_eq!(ext_val["headerFooter"]["pageNumberFont"], "宋体");
    let ext_rt: StyleProfile =
        serde_json::from_value(ext_val.clone()).expect("round-trip extended StyleProfile");
    assert_eq!(serde_json::to_value(&ext_rt).unwrap(), ext_val);
    assert_eq!(ext_rt.page.doc_grid_type.as_deref(), Some("linesAndChars"));
    assert_eq!(ext_rt.page.doc_grid_line_pitch_pt, Some(15.6));
    assert_eq!(ext_rt.page.doc_grid_char_space_pt, Some(1.25));
    assert_eq!(ext_rt.page.header_distance_mm, Some(15.0));
    assert_eq!(ext_rt.page.footer_distance_mm, Some(17.5));
    assert_eq!(ext_rt.page.gutter_mm, Some(5.0));
    assert_eq!(
        ext_rt.header_footer.even_footer_align.as_deref(),
        Some("left")
    );
    assert_eq!(
        ext_rt.header_footer.even_page_number_align.as_deref(),
        Some("left")
    );
    assert_eq!(ext_rt.header_footer.page_number_size_pt, Some(14.0));
    assert_eq!(
        ext_rt.header_footer.page_number_font.as_deref(),
        Some("宋体")
    );

    // E01-T04 render_service DTO zero-null contract checks
    let render_ok = RenderDocxPdfResult {
        ok: true,
        pdf_path: Some("C:/cache/abc.pdf".to_string()),
        cached: true,
        engine: Some(RenderEngineKind::Word),
        engine_version: Some("16.0".to_string()),
        pages: Some(3),
        duration_ms: 12,
        cancelled: None,
        superseded: None,
        degraded_to_approx: None,
        needs_user_open_in_word: None,
        request_id: Some(9),
        error: None,
    };
    let render_val = serde_json::to_value(&render_ok).unwrap();
    assert!(render_val.get("cancelled").is_none());
    assert!(render_val.get("error").is_none());
    assert_eq!(render_val["cached"], true);
    let engines_status = RenderEnginesStatus {
        available: true,
        active_engine: Some(DetectedRenderEngine {
            kind: RenderEngineKind::LibreOffice,
            display_name: "LibreOffice".to_string(),
            version: None,
            is_truth_grade: false,
            is_default_docx_host: false,
        }),
        engines: vec![],
        truth_preview_supported: false,
        circuit_broken: false,
        circuit_reason: None,
        fallback_hint: Some("fallback".to_string()),
    };
    let eng_val = serde_json::to_value(&engines_status).unwrap();
    assert!(eng_val["activeEngine"].get("version").is_none());
    assert!(eng_val.get("circuitReason").is_none());

    let cancel_res = CancelRenderResult {
        doc_key: "od:1".to_string(),
        cancelled_queued: true,
        cancelled_active: false,
        request_id: None,
    };
    assert!(serde_json::to_value(&cancel_res)
        .unwrap()
        .get("requestId")
        .is_none());

    let progress_ev = RenderProgressEvent {
        doc_key: "od:1".to_string(),
        request_id: Some(1),
        instance_id: 2,
        stage: RenderStage::Rendering,
        engine: Some(RenderEngineKind::Wps),
        cached: None,
        duration_ms: None,
        message: None,
    };
    let prog_val = serde_json::to_value(&progress_ev).unwrap();
    assert!(prog_val.get("cached").is_none());
    assert!(prog_val.get("message").is_none());
    assert_eq!(prog_val["engine"], "wps");
}
