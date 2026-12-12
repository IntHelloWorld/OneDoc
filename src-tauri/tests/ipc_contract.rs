#[path = "common/ipc_builders.rs"]
mod ipc_builders;

use ipc_builders::{
    assert_golden_serialize_and_roundtrip, assert_golden_serialize_only, golden_doc_document,
    golden_docx_style_analysis, golden_font_check_results, golden_od_package_payload,
    golden_pdf_export_result, golden_pi_sidecar_status, golden_style_profile,
    golden_workspace_search_hits, golden_workspace_watch_status,
};
use onedoc_lib::models::{
    AttachAlignFieldItem, AttachAlignReviewItem, AttachExemplarAlignmentReport, BodyChildRange,
    DocBlock, DocxBodyGroup, DocxBodyStructureReport, DocxCutBoundary, DocxFieldSummary,
    DocxTocNotice, DotxRoleMap, DoubleNumberingReport, DoubleNumberingStyleHit,
    ExemplarRoleSlotSummary, ExemplarSourceStyleCard, ExemplarStylePool, ExtractedStyleResult,
    FieldCacheHints, FileTreeNode, FixedZoneReloadFieldDiffReport, FixedZoneReloadFieldItem,
    OdSaveResult, RoleStyleClaimAssignment, StudioZoneSelection, StyleClaimApplyMode,
    StyleClaimApplyRequest, StyleClaimApplyResult, StyleClaimPlan, StyleClaimPlanRequest,
    StyleClaimRolePlanItem, StyleClaimSubmission, StyleProfile, WorkspaceFileContent,
};
use onedoc_lib::pi_sidecar::PiSidecarExitEvent;
use onedoc_lib::recovery::RecoveryDraft;
use onedoc_lib::render_service::{
    CancelRenderResult, DetectedRenderEngine, RenderDocxPdfResult, RenderEngineKind,
    RenderEnginesStatus, RenderProgressEvent, RenderStage,
};
use onedoc_lib::workspace::watcher::{WorkspaceChangedPayload, WorkspaceWatchErrorPayload};
use serde_json::Value;
use std::collections::BTreeMap;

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

    // 5. PdfExportResult (OD-3 B: outputPath & engine omitted when None)
    let pdf_val = assert_golden_serialize_and_roundtrip(
        "pdf_export_result.json",
        &golden_pdf_export_result(),
    );
    assert!(pdf_val.get("outputPath").is_none());
    assert!(pdf_val.get("engine").is_none());
    assert_eq!(pdf_val["fallbackPrint"], Value::Bool(true));

    // 6. FontCheckResult (OD-3 B: resolvedFamily & matchedFile omitted when None)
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

    // 7. WorkspaceSearchHit
    let search_val = assert_golden_serialize_and_roundtrip(
        "workspace_search_hit.json",
        &golden_workspace_search_hits(),
    );
    assert_eq!(search_val.as_array().unwrap().len(), 2);

    // 8. PiSidecarStatus (Serialize-only; OD-3 B: lastError omitted when None)
    let sidecar_val =
        assert_golden_serialize_only("pi_sidecar_status.json", &golden_pi_sidecar_status());
    assert_eq!(sidecar_val["instanceId"], 2);
    assert!(sidecar_val.get("lastError").is_none());

    // 9. WorkspaceWatchStatus (Serialize-only; OD-3 B: reason omitted when None)
    let watch_val = assert_golden_serialize_only(
        "workspace_watch_status.json",
        &golden_workspace_watch_status(),
    );
    assert_eq!(watch_val["watchId"], 1);
    assert!(watch_val.get("reason").is_none());

    // 10. RecoveryDraft (OD-4 B + OD-3 B: None optional fields omitted, zero null)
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

    // E03-T03 FieldCacheHints zero-null & camelCase round-trip checks
    let hints_without_total = FieldCacheHints {
        heading_pages: BTreeMap::from([("h1".to_string(), 2), ("h2".to_string(), 3)]),
        total_pages: None,
        converged: true,
    };
    let hints_no_total_val = serde_json::to_value(&hints_without_total).unwrap();
    assert!(
        hints_no_total_val.get("totalPages").is_none(),
        "FieldCacheHints.totalPages must be omitted when None (zero-null)"
    );
    assert_eq!(hints_no_total_val["headingPages"]["h1"], 2);
    assert_eq!(hints_no_total_val["headingPages"]["h2"], 3);
    assert_eq!(hints_no_total_val["converged"], true);
    let hints_rt_1: FieldCacheHints = serde_json::from_value(hints_no_total_val)
        .expect("round-trip FieldCacheHints without totalPages");
    assert_eq!(hints_rt_1, hints_without_total);

    let hints_with_total = FieldCacheHints {
        heading_pages: BTreeMap::from([("h1".to_string(), 1)]),
        total_pages: Some(5),
        converged: false,
    };
    let hints_with_total_val = serde_json::to_value(&hints_with_total).unwrap();
    assert_eq!(hints_with_total_val["totalPages"], 5);
    assert_eq!(hints_with_total_val["converged"], false);
    let hints_rt_2: FieldCacheHints = serde_json::from_value(hints_with_total_val)
        .expect("round-trip FieldCacheHints with totalPages");
    assert_eq!(hints_rt_2, hints_with_total);
}

fn assert_value_no_nulls(val: &Value, context: &str) {
    match val {
        Value::Null => panic!("unexpected explicit JSON null in {context}"),
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                assert_value_no_nulls(item, &format!("{context}[{idx}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_value_no_nulls(v, &format!("{context}.{k}"));
            }
        }
        _ => {}
    }
}

#[test]
fn test_g1_e10_t03_style_pool_and_claim_dtos_zero_null_roundtrip() {
    let style = golden_style_profile();
    let pool = ExemplarStylePool {
        cards: vec![
            ExemplarSourceStyleCard {
                source_style_id: "para:Heading1".to_string(),
                display_name: "标题 1".to_string(),
                source_kind: "paragraph".to_string(),
                preview_spec: style.typography.h1.clone(),
                sample_excerpt: "第一章 项目说明".to_string(),
                occurrence_count: 3,
                auto_assigned_roles: vec!["h1".to_string()],
                word_style_id: Some("Heading1".to_string()),
                detected_numbering_pattern: Some("第{zh1}章 ".to_string()),
                header_bg: None,
            },
            ExemplarSourceStyleCard {
                source_style_id: "tableHeader".to_string(),
                display_name: "表格表头".to_string(),
                source_kind: "tableHeader".to_string(),
                preview_spec: style.typography.table_header.clone(),
                sample_excerpt: "指标 | 目标值".to_string(),
                occurrence_count: 1,
                auto_assigned_roles: vec!["tableHeader".to_string()],
                word_style_id: None,
                detected_numbering_pattern: None,
                header_bg: Some("#1E3A8A".to_string()),
            },
        ],
        role_slots: vec![
            ExemplarRoleSlotSummary {
                role: "h1".to_string(),
                assigned_source_style_ids: vec!["para:Heading1".to_string()],
                primary_source_style_id: Some("para:Heading1".to_string()),
                preset_fallback: false,
                needs_confirmation: false,
            },
            ExemplarRoleSlotSummary {
                role: "caption".to_string(),
                assigned_source_style_ids: Vec::new(),
                primary_source_style_id: None,
                preset_fallback: true,
                needs_confirmation: false,
            },
        ],
        matched_role_count: 1,
        pending_confirm_count: 0,
    };
    let pool_val = serde_json::to_value(&pool).unwrap();
    assert_value_no_nulls(&pool_val, "ExemplarStylePool");
    assert!(pool_val["cards"][0].get("headerBg").is_none());
    assert!(pool_val["cards"][1].get("wordStyleId").is_none());
    assert!(pool_val["roleSlots"][1]
        .get("primarySourceStyleId")
        .is_none());
    let pool_rt: ExemplarStylePool = serde_json::from_value(pool_val).unwrap();
    assert_eq!(pool_rt.cards.len(), 2);

    let submission = StyleClaimSubmission {
        assignments: vec![
            RoleStyleClaimAssignment {
                role: "h1".to_string(),
                source_style_ids: vec!["para:Heading1".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "caption".to_string(),
                source_style_ids: Vec::new(),
                primary_source_style_id: None,
            },
        ],
        primary_content_owner_by_source: None,
        mode: StyleClaimApplyMode::PreserveManual,
    };
    let plan_req = StyleClaimPlanRequest {
        current_draft: style.clone(),
        pool: pool.clone(),
        submission: submission.clone(),
        manual_override_pointers: vec!["/typography/h1/sizePt".to_string()],
    };
    let plan_req_val = serde_json::to_value(&plan_req).unwrap();
    assert_value_no_nulls(&plan_req_val, "StyleClaimPlanRequest");
    let _: StyleClaimPlanRequest = serde_json::from_value(plan_req_val).unwrap();

    let plan = StyleClaimPlan {
        mode: StyleClaimApplyMode::PreserveManual,
        will_update_count: 1,
        will_preserve_manual_count: 1,
        updated_roles: vec!["h1".to_string()],
        preserved_manual_roles: vec!["h1".to_string()],
        role_items: vec![
            StyleClaimRolePlanItem {
                role: "h1".to_string(),
                action: "partial_preserve_manual".to_string(),
                primary_source_style_id: Some("para:Heading1".to_string()),
                merged_source_style_ids: vec!["para:Heading1".to_string()],
                is_one_to_many_derived: false,
                preset_fallback: false,
                updated_pointers: vec!["/typography/h1/color".to_string()],
                preserved_manual_pointers: vec!["/typography/h1/sizePt".to_string()],
            },
            StyleClaimRolePlanItem {
                role: "caption".to_string(),
                action: "preset_fallback".to_string(),
                primary_source_style_id: None,
                merged_source_style_ids: Vec::new(),
                is_one_to_many_derived: false,
                preset_fallback: true,
                updated_pointers: Vec::new(),
                preserved_manual_pointers: Vec::new(),
            },
        ],
        primary_content_owner_by_source: BTreeMap::new(),
    };
    let plan_val = serde_json::to_value(&plan).unwrap();
    assert_value_no_nulls(&plan_val, "StyleClaimPlan");
    assert!(plan_val["roleItems"][1]
        .get("primarySourceStyleId")
        .is_none());
    let plan_rt: StyleClaimPlan = serde_json::from_value(plan_val).unwrap();
    assert_eq!(plan_rt, plan);

    let role_map = DotxRoleMap {
        h1: Some("Heading1".to_string()),
        table_header: Some("CorpGrid".to_string()),
        table_body: Some("Normal".to_string()),
        header_footer: Some("headerFooter:default".to_string()),
        role_aliases: Some(BTreeMap::from([(
            "h2".to_string(),
            vec!["SubStyleA".to_string(), "LegacyH2".to_string()],
        )])),
        primary_content_owners: Some(BTreeMap::from([(
            "para:Normal".to_string(),
            "body".to_string(),
        )])),
        ..Default::default()
    };
    let apply_req = StyleClaimApplyRequest {
        current_draft: style.clone(),
        pool,
        submission,
        manual_override_pointers: Vec::new(),
        existing_role_map: Some(role_map.clone()),
    };
    let apply_req_val = serde_json::to_value(&apply_req).unwrap();
    assert_value_no_nulls(&apply_req_val, "StyleClaimApplyRequest");
    let _: StyleClaimApplyRequest = serde_json::from_value(apply_req_val).unwrap();

    let apply_res = StyleClaimApplyResult {
        profile: style,
        role_map: role_map.clone(),
        plan,
    };
    let apply_res_val = serde_json::to_value(&apply_res).unwrap();
    assert_value_no_nulls(&apply_res_val, "StyleClaimApplyResult");
    let apply_res_rt: StyleClaimApplyResult = serde_json::from_value(apply_res_val).unwrap();
    assert_eq!(apply_res_rt.role_map, role_map);

    let dn = DoubleNumberingReport {
        has_native_heading_numbering: true,
        affected_roles: vec![DoubleNumberingStyleHit {
            role: "h1".to_string(),
            style_id: "Heading1".to_string(),
            style_name: "heading 1".to_string(),
            num_id: Some("1".to_string()),
            ilvl: Some(0),
            via_based_on: None,
            sample_format: Some("chineseCounting (第%1章)".to_string()),
            expected_heading: Some("第一章 项目说明".to_string()),
            actual_combined_preview: Some("第一章 第一章 项目说明".to_string()),
            severity: Some("confirmed".to_string()),
        }],
        recommended_choice: "native".to_string(),
        summary: "双编号确认".to_string(),
        severity: Some("confirmed".to_string()),
        sample_expected_heading: Some("第一章 项目说明".to_string()),
        sample_actual_combined_preview: Some("第一章 第一章 项目说明".to_string()),
    };
    let dn_val = serde_json::to_value(&dn).unwrap();
    assert_value_no_nulls(&dn_val, "DoubleNumberingReport");
    assert!(dn_val["affectedRoles"][0].get("viaBasedOn").is_none());
    let dn_rt: DoubleNumberingReport = serde_json::from_value(dn_val).unwrap();
    assert_eq!(dn_rt, dn);

    // E11-T02 DocxBodyStructureReport & StudioZoneSelection zero-null roundtrip
    let report_e11 = DocxBodyStructureReport {
        total_top_level_children: 3,
        existing_slot_child_indices: vec![],
        groups: vec![DocxBodyGroup {
            group_id: "g0".to_string(),
            kind: "cover".to_string(),
            title: "封面".to_string(),
            preview_text: "封面".to_string(),
            range: BodyChildRange {
                start_child_idx: 0,
                end_child_idx_exclusive: 1,
            },
            child_count: 1,
            anchor_block_id: Some("odp0".to_string()),
            heading_level: None,
            contains_toc: false,
            has_section_break: true,
            has_page_break: false,
            section_index: Some(1),
            section_break_after: Some(true),
            page_number_format: Some("upperRoman".to_string()),
            page_number_restart: Some(1),
            header_footer_changed: None,
            section_change_summary: Some("页码重启 (1)，页码格式 upperRoman".to_string()),
        }],
        cut_boundaries: vec![
            DocxCutBoundary {
                cut_idx: 0,
                allowed: true,
                anchor_block_id: Some("odp0".to_string()),
                ..Default::default()
            },
            DocxCutBoundary {
                cut_idx: 1,
                allowed: true,
                anchor_block_id: Some("odp1".to_string()),
                disabled_reason: None,
                nearest_legal_cut_index: None,
                section_break_at_boundary: Some(true),
                section_index_after: Some(2),
                page_number_format: Some("decimal".to_string()),
                page_number_restart: Some(1),
                header_footer_changed: Some(true),
                section_change_summary: Some("页码重启 (1)，独立页眉页脚".to_string()),
            },
            DocxCutBoundary {
                cut_idx: 2,
                allowed: false,
                anchor_block_id: Some("odp2".to_string()),
                disabled_reason: Some("表格需整体保留".to_string()),
                nearest_legal_cut_index: Some(1),
                ..Default::default()
            },
        ],
        toc_notices: vec![DocxTocNotice {
            code: "StaleToc".to_string(),
            message: "检测到 TOC".to_string(),
            range: BodyChildRange {
                start_child_idx: 1,
                end_child_idx_exclusive: 2,
            },
            anchor_block_id: Some("odp1".to_string()),
            default_action: Some("convert_dynamic".to_string()),
            static_warning: Some("静态目录页码不会随新文档更新".to_string()),
        }],
        fields_summary: DocxFieldSummary::default(),
        recommended_range: Some(BodyChildRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 3,
        }),
        contains_toc: Some(true),
        warnings: vec![],
    };
    let report_val = serde_json::to_value(&report_e11).unwrap();
    assert_value_no_nulls(&report_val, "DocxBodyStructureReport(E11-T02)");
    assert!(report_val["cutBoundaries"][0]
        .get("nearestLegalCutIndex")
        .is_none());
    let report_rt: DocxBodyStructureReport = serde_json::from_value(report_val).unwrap();
    assert_eq!(report_rt, report_e11);

    let zone_sel = StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 3,
        excluded_ranges: vec![BodyChildRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 2,
        }],
    };
    let zone_val = serde_json::to_value(&zone_sel).unwrap();
    assert_value_no_nulls(&zone_val, "StudioZoneSelection(E11-T02)");
    assert_eq!(
        serde_json::from_value::<StudioZoneSelection>(zone_val).unwrap(),
        zone_sel
    );

    let align_report = AttachExemplarAlignmentReport {
        status: "partial".to_string(),
        summary: "已保留既有手调与字段，请核对差异项".to_string(),
        shell_hash_matched: false,
        saved_shell_hash: Some("hash-a".to_string()),
        aligned_shell_hash: None,
        preserved_override_count: 1,
        preserved_override_pointers: vec!["/typography/body/sizePt".to_string()],
        preserved_field_keys: vec!["doc_no".to_string()],
        unmatched_field_keys: vec![],
        field_items: vec![AttachAlignFieldItem {
            key: "doc_no".to_string(),
            label: "文号".to_string(),
            status: "matched".to_string(),
            saved_part: Some("prefix".to_string()),
            source_anchor_id: None,
            detail: "对齐".to_string(),
        }],
        review_items: vec![AttachAlignReviewItem {
            kind: "zone_boundary_diff".to_string(),
            label: "边界变化".to_string(),
            detail: "请核对".to_string(),
            anchor_block_id: None,
        }],
        suggested_zone_selection: Some(zone_sel.clone()),
        reconciled_profile: None,
        structure_report: None,
    };
    let align_val = serde_json::to_value(&align_report).unwrap();
    assert_value_no_nulls(&align_val, "AttachExemplarAlignmentReport");
    assert!(align_val.get("alignedShellHash").is_none());
    assert!(align_val.get("unmatchedFieldKeys").is_none());
    assert!(align_val.get("reconciledProfile").is_none());

    let reload_diff = FixedZoneReloadFieldDiffReport {
        matched: vec![FixedZoneReloadFieldItem {
            key: "doc_no".to_string(),
            label: "文号".to_string(),
            status: "matched".to_string(),
            part: "prefix".to_string(),
            zone: "prefix".to_string(),
            para_index: 0,
            before_context: "文号：".to_string(),
            after_context: "".to_string(),
            base_part: None,
            base_para_index: None,
            base_before_context: None,
            base_after_context: None,
            clue_summary: "位置与上下文一致".to_string(),
            hint: None,
            affected_filled: false,
        }],
        needs_relocation: vec![],
        invalidated: vec![],
        added_keys: vec![],
        summary: "已检测 1 个字段".to_string(),
    };
    let reload_val = serde_json::to_value(&reload_diff).unwrap();
    assert_value_no_nulls(&reload_val, "FixedZoneReloadFieldDiffReport");
    assert!(reload_val.get("addedKeys").is_none());
    assert!(reload_val["matched"][0].get("hint").is_none());
    let reload_rt: FixedZoneReloadFieldDiffReport = serde_json::from_value(reload_val).unwrap();
    assert_eq!(reload_rt, reload_diff);
}
