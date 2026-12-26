use super::super::engines::{
    build_detected_engines_list, build_engines_status, classify_docx_progid,
    extract_exe_path_from_command_line, resolve_effective_docx_progid, DocxHostPreference,
    EngineProbeInputs,
};
use super::super::protocol::{
    inspect_docx_magic_bytes, parse_worker_outbound_line, WorkerOutboundFrame, WorkerPidsEvent,
    WorkerRequest, WorkerResponse, OLE2_MAGIC, REJECT_PASSWORD_SENTINEL, ZIP_LOCAL_MAGIC,
};
use super::super::state::RenderServiceConfig;
use super::super::transport::{
    BoxFuture, EngineProber, ShutdownHandler, WorkerSession, WorkerSpawner,
};
use super::super::*;
use super::helpers::*;
use crate::models::{DocBlock, DocDocument};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[test]
fn test_engine_priority_hkcr_progid_protocol_guards_and_wps_pid_safety() {
    let wps_pref = build_detected_engines_list(&EngineProbeInputs {
        docx_progid: Some("KWps.Document.12".to_string()),
        word_installed: true,
        word_version: Some("16".to_string()),
        wps_installed: true,
        wps_version: Some("12.1".to_string()),
        libreoffice_path: Some(Path::new("/usr/bin/soffice").to_path_buf()),
        libreoffice_version: Some("24.8".to_string()),
    });
    assert_eq!(wps_pref[0].kind, RenderEngineKind::Wps);
    assert!(wps_pref[0].is_default_docx_host);
    assert!(wps_pref[0].is_truth_grade);
    assert!(!wps_pref[2].is_truth_grade);

    let lo_pref = build_detected_engines_list(&EngineProbeInputs {
        docx_progid: Some("LibreOffice.Docx".to_string()),
        word_installed: true,
        word_version: Some("16".to_string()),
        wps_installed: true,
        wps_version: Some("12.1".to_string()),
        libreoffice_path: Some(Path::new("/usr/bin/soffice").to_path_buf()),
        libreoffice_version: Some("24.8".to_string()),
    });
    assert_eq!(lo_pref[0].kind, RenderEngineKind::LibreOffice);
    assert!(lo_pref[0].is_default_docx_host);
    assert!(!lo_pref[0].is_truth_grade);

    assert_eq!(
        resolve_effective_docx_progid(None, Some("Word.Document.12"), Some("WPS.Docx.6"))
            .as_deref(),
        Some("Word.Document.12")
    );
    assert_eq!(
        resolve_effective_docx_progid(
            Some("KWps.Document.12"),
            Some("Word.Document.12"),
            Some("WPS.Docx.6")
        )
        .as_deref(),
        Some("KWps.Document.12")
    );
    assert_eq!(
        resolve_effective_docx_progid(Some("  "), Some(""), Some("Word.Document.12")).as_deref(),
        Some("Word.Document.12")
    );
    assert_eq!(
        classify_docx_progid(Some("Applications\\WINWORD.EXE")),
        DocxHostPreference::Word
    );
    assert_eq!(
        classify_docx_progid(Some("soffice.StarWriterDocument.6")),
        DocxHostPreference::LibreOffice
    );

    assert_eq!(
        extract_exe_path_from_command_line(
            r#""C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE" /n "%1""#
        )
        .as_deref(),
        Some(Path::new(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE"
        ))
    );
    assert_eq!(
        extract_exe_path_from_command_line(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE /Automation"
        )
        .as_deref(),
        Some(Path::new(
            r"C:\Program Files\Microsoft Office\Root\Office16\WINWORD.EXE"
        ))
    );
    assert_eq!(
        extract_exe_path_from_command_line(r"C:\wps\wps.exe").as_deref(),
        Some(Path::new(r"C:\wps\wps.exe"))
    );
    assert_eq!(extract_exe_path_from_command_line("   "), None);

    let none_status = build_engines_status(Vec::new(), false, None);
    assert!(!none_status.available);
    assert!(!none_status.truth_preview_supported);
    assert!(none_status.fallback_hint.is_some());

    assert_ne!(REJECT_PASSWORD_SENTINEL, "");
    assert!(inspect_docx_magic_bytes(&OLE2_MAGIC)
        .unwrap_err()
        .contains("[ENCRYPTED_DOCX]"));
    assert!(inspect_docx_magic_bytes(&ZIP_LOCAL_MAGIC).is_ok());

    let pid_line =
        r#"{"id":7,"event":"worker_pids","engine":"wps","wordPid":40100,"pids":[40100,40101]}"#;
    match parse_worker_outbound_line(pid_line).unwrap() {
        WorkerOutboundFrame::Pids(ev) => {
            assert_eq!(ev.engine, RenderEngineKind::Wps);
            assert_eq!(ev.pids, vec![40100, 40101]);
        }
        _ => panic!("expected WorkerOutboundFrame::Pids"),
    }

    #[cfg(target_os = "windows")]
    {
        use super::super::com_win::{select_newly_spawned_pids_for_image, ProcessSnapEntry};
        let pre = vec![ProcessSnapEntry {
            pid: 35_508,
            parent_pid: 1_000,
            exe_lower: "wps.exe".to_string(),
        }];
        let post = vec![
            pre[0].clone(),
            ProcessSnapEntry {
                pid: 40_100,
                parent_pid: 2_000,
                exe_lower: "wps.exe".to_string(),
            },
            ProcessSnapEntry {
                pid: 40_101,
                parent_pid: 40_100,
                exe_lower: "wps.exe".to_string(),
            },
        ];
        assert_eq!(
            select_newly_spawned_pids_for_image(&pre, &post, &["wps.exe"]),
            vec![40_100, 40_101]
        );
    }
}

#[tokio::test]
async fn test_od_compiled_render_uses_bound_dotx_native_shell_and_misses_cache_on_numbering_mode() {
    use std::io::{Cursor, Read};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipArchive, ZipWriter};

    let tmp = TempTestDir::new("onedoc_rs_dotx_native_shell");
    let cache_dir = tmp.path().join("render-cache");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    // Build minimal external .dotx with corporate header & native Heading1 numbering.
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr></w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCountingThousand"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum>
  <w:num w:numId="5"><w:abstractNumId w:val="5"/></w:num>
</w:numbering>"#
        .as_bytes();
    let hdr_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>CORP-DOTX-HEADER</w:t></w:r></w:p></w:hdr>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;
    let doc_xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>"#;

    let mut dotx_cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut dotx_cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in [
            ("word/document.xml", doc_xml.as_slice()),
            ("word/styles.xml", styles_xml.as_slice()),
            ("word/numbering.xml", numbering_xml),
            ("word/header1.xml", hdr_xml.as_slice()),
            ("word/_rels/document.xml.rels", doc_rels.as_slice()),
        ] {
            zip.start_file(name, opts).unwrap();
            std::io::Write::write_all(&mut zip, data).unwrap();
        }
        zip.finish().unwrap();
    }
    let base_profile = preset_modern_report();
    let (clean_dotx, entry) = crate::docx_inspector::import_or_refresh_dotx_package(
        &dotx_cursor.into_inner(),
        &base_profile,
        "CorpRender",
        None,
        None,
        None,
    )
    .unwrap();
    crate::template_pkg::save_dotx_template(&templates_dir, &entry.id, &clean_dotx).unwrap();

    // Capturing spawner snapshots the compiled temp .docx passed to the worker before cleanup.
    let captured_doc_xmls: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    struct CapturingSession {
        captured: Arc<Mutex<Vec<(String, String)>>>,
    }
    impl WorkerSession for CapturingSession {
        fn worker_pid(&self) -> Option<u32> {
            Some(55_100)
        }
        fn shutdown_handler(&self) -> Option<ShutdownHandler> {
            None
        }
        fn run_render<'a>(
            &'a mut self,
            req: WorkerRequest,
            _on_pids: &'a mut (dyn FnMut(WorkerPidsEvent) + Send),
        ) -> BoxFuture<'a, Result<WorkerResponse, String>> {
            Box::pin(async move {
                let bytes = fs::read(req.docx_path.as_deref().unwrap()).unwrap();
                let mut arc = ZipArchive::new(Cursor::new(bytes)).unwrap();
                let mut doc_s = String::new();
                arc.by_name("word/document.xml")
                    .unwrap()
                    .read_to_string(&mut doc_s)
                    .unwrap();
                let mut hdr_s = String::new();
                arc.by_name("word/header1.xml")
                    .unwrap()
                    .read_to_string(&mut hdr_s)
                    .unwrap();
                self.captured.lock().unwrap().push((doc_s, hdr_s));
                fs::write(req.pdf_path.as_deref().unwrap(), minimal_pdf_bytes("ok")).unwrap();
                Ok(WorkerResponse {
                    window_pdf_sha256: None,
                    layout: None,
                    environment_sha256: None,
                    id: req.id,
                    ok: true,
                    pages: Some(1),
                    ms: 5,
                    engine: RenderEngineKind::Word,
                    engine_version: Some("16.0".to_string()),
                    word_pid: Some(55_101),
                    error: None,
                })
            })
        }
        fn kill_session(&mut self, _tracked: &[u32]) {}
    }
    struct CapturingSpawner(Arc<Mutex<Vec<(String, String)>>>);
    impl WorkerSpawner for CapturingSpawner {
        fn spawn(&self) -> Result<Box<dyn WorkerSession>, String> {
            Ok(Box::new(CapturingSession {
                captured: self.0.clone(),
            }))
        }
    }

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir, 1024 * 1024, 32)),
        Arc::new(CapturingSpawner(captured_doc_xmls.clone())),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );
    mgr.set_templates_dir(templates_dir);

    let mut eff = entry.profile.clone();
    eff.numbering.enabled = true;
    eff.numbering.h1_pattern = "{zh1}、".to_string();
    let doc = DocDocument {
        id: "doc-render-dotx".to_string(),
        title: "Render Dotx".to_string(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总则".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(true),
        }],
    };

    let res1 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:dotx-render".to_string(),
            request_id: Some(1),
            docx_path: None,
            doc: Some(doc.clone()),
            style: Some(eff.clone()),
            workspace_root: None,
            od_path: None,
            native_template_id: Some(entry.id.clone()),
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: Some("native".to_string()),
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res1.ok && !res1.cached);

    // Switching heading_numbering_mode -> suppress must change compiled .docx bytes and miss cache.
    let res2 = mgr
        .render_docx_pdf(RenderDocxPdfRequest {
            doc_key: "od:dotx-render".to_string(),
            request_id: Some(2),
            docx_path: None,
            doc: Some(doc),
            style: Some(eff),
            workspace_root: None,
            od_path: None,
            native_template_id: Some(entry.id),
            native_shell_hash: None,
            native_template_revision: None,
            heading_numbering_mode: Some("suppress".to_string()),
            markup: None,
            fields: None,
            engine: None,
            timeout_ms: Some(2_000),
        })
        .await
        .unwrap();
    assert!(res2.ok && !res2.cached);

    let snaps = captured_doc_xmls.lock().unwrap();
    assert_eq!(snaps.len(), 2);
    assert!(snaps[0].1.contains("CORP-DOTX-HEADER"));
    assert!(!snaps[0].0.contains("一、总则"));
    assert!(snaps[1].1.contains("CORP-DOTX-HEADER"));
    assert!(snaps[1].0.contains("一、总则"));
}

#[tokio::test]
async fn test_explicit_engine_override_and_per_engine_circuit_isolation() {
    let all_engines_prober: Arc<dyn EngineProber> = Arc::new(FakeProber {
        engines: vec![
            DetectedRenderEngine {
                kind: RenderEngineKind::Word,
                display_name: "Microsoft Word".to_string(),
                version: Some("16.0".to_string()),
                is_truth_grade: true,
                is_default_docx_host: true,
            },
            DetectedRenderEngine {
                kind: RenderEngineKind::Wps,
                display_name: "WPS Office".to_string(),
                version: Some("12.1".to_string()),
                is_truth_grade: true,
                is_default_docx_host: false,
            },
            DetectedRenderEngine {
                kind: RenderEngineKind::LibreOffice,
                display_name: "LibreOffice".to_string(),
                version: Some("24.8".to_string()),
                is_truth_grade: false,
                is_default_docx_host: false,
            },
        ],
    });

    // 1. Explicit engine override selects Wps & LibreOffice and isolates cache keys + office_pids.
    {
        let tmp = TempTestDir::new("onedoc_rs_engine_override");
        let (spawner, stats) = ScriptedSpawner::new(vec![
            Behavior::Success {
                delay_ms: 5,
                pages: 1,
                office_pids: vec![71_001],
            },
            Behavior::Success {
                delay_ms: 5,
                pages: 2,
                office_pids: vec![71_002],
            },
            Behavior::Success {
                delay_ms: 5,
                pages: 3,
                office_pids: Vec::new(),
            },
        ]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            all_engines_prober.clone(),
            None,
            RenderServiceConfig::default(),
        );
        let style = preset_modern_report();
        let doc = sample_doc("d-eng", "override");

        let r_default = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(doc.clone()),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_default.ok && !r_default.cached);
        assert_eq!(r_default.engine, Some(RenderEngineKind::Word));
        assert_eq!(mgr.tracked_office_pids(), vec![71_001]);

        let r_wps = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(2),
                docx_path: None,
                doc: Some(doc.clone()),
                style: Some(style.clone()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Wps),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_wps.ok && !r_wps.cached);
        assert_eq!(r_wps.engine, Some(RenderEngineKind::Wps));
        assert_ne!(r_default.pdf_path, r_wps.pdf_path);
        assert_eq!(mgr.tracked_office_pids(), vec![71_002]);

        let r_lo = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:eng".to_string(),
                request_id: Some(3),
                docx_path: None,
                doc: Some(doc),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::LibreOffice),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_lo.ok && !r_lo.cached);
        assert_eq!(r_lo.engine, Some(RenderEngineKind::LibreOffice));
        assert!(
            mgr.tracked_office_pids().is_empty(),
            "switching to LibreOffice should clear stale COM office_pids"
        );

        let execs = stats.executed_requests.lock().unwrap();
        assert_eq!(execs.len(), 3);
        assert_eq!(execs[0].engine, Some(RenderEngineKind::Word));
        assert_eq!(execs[1].engine, Some(RenderEngineKind::Wps));
        assert_eq!(execs[2].engine, Some(RenderEngineKind::LibreOffice));
    }

    // 2. Unavailable explicit engine fails cleanly without silently falling back to Word.
    {
        let tmp = TempTestDir::new("onedoc_rs_missing_explicit");
        let (spawner, stats) = ScriptedSpawner::new(vec![]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        let res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:missing-wps".to_string(),
                request_id: Some(1),
                docx_path: None,
                doc: Some(sample_doc("d-mw", "missing-wps")),
                style: Some(preset_modern_report()),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Wps),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(!res.ok);
        assert_eq!(res.degraded_to_approx, Some(true));
        assert_eq!(res.engine, Some(RenderEngineKind::Wps));
        assert!(res.error.as_deref().unwrap().contains("WPS Office"));
        assert!(stats.executed_requests.lock().unwrap().is_empty());
    }

    // 3. Per-engine circuit breaker isolation: tripping Wps never blocks Word.
    {
        let tmp = TempTestDir::new("onedoc_rs_circuit_isolation");
        let (spawner, _stats) = ScriptedSpawner::new(vec![
            Behavior::Fail("wps err 1".to_string()),
            Behavior::Fail("wps err 2".to_string()),
            Behavior::Success {
                delay_ms: 5,
                pages: 2,
                office_pids: vec![72_001],
            },
        ]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().to_path_buf(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            all_engines_prober,
            None,
            RenderServiceConfig {
                max_consecutive_failures: 2,
            },
        );
        let style = preset_modern_report();
        for idx in 1..=2u64 {
            let r = mgr
                .render_docx_pdf(RenderDocxPdfRequest {
                    doc_key: format!("od:wps-fail-{idx}"),
                    request_id: Some(idx),
                    docx_path: None,
                    doc: Some(sample_doc("d-wf", &format!("wf-{idx}"))),
                    style: Some(style.clone()),
                    workspace_root: None,
                    od_path: None,
                    native_template_id: None,
                    native_shell_hash: None,
                    native_template_revision: None,
                    heading_numbering_mode: None,
                    markup: None,
                    fields: None,
                    engine: Some(RenderEngineKind::Wps),
                    timeout_ms: Some(1_000),
                })
                .await
                .unwrap();
            assert!(!r.ok);
            if idx == 2 {
                assert_eq!(r.needs_user_open_in_word, Some(true));
            }
        }

        // Default Word engine must still report available & render cleanly.
        assert!(!mgr.get_render_engines().circuit_broken);
        let r_word = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "od:word-healthy".to_string(),
                request_id: Some(3),
                docx_path: None,
                doc: Some(sample_doc("d-wh", "wh")),
                style: Some(style),
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: None,
                fields: None,
                engine: Some(RenderEngineKind::Word),
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(r_word.ok);
        assert_eq!(r_word.engine, Some(RenderEngineKind::Word));
    }
}
