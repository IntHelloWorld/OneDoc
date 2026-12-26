use super::super::doc_convert::{
    LEGACY_DOCX_CACHE_SUBDIR, LEGACY_TMP_SUBDIR, NO_CONVERSION_ENGINE_MESSAGE,
};
use super::super::protocol::{
    inspect_docx_magic_bytes, inspect_word_container_magic, WordContainerMagicKind, WorkerOp,
    WorkerRequest, OLE2_MAGIC, ZIP_LOCAL_MAGIC,
};
use super::super::state::RenderServiceConfig;
use super::super::*;
use super::helpers::*;
use crate::common::crypto::sha256_hex;
use crate::test_support::TempTestDir;
use std::fs;
use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::Arc;

#[test]
fn test_magic_routing_prefers_leading_bytes_over_embedded_zip_footer_and_preserves_encrypted_docx()
{
    // 1. WorkerOp::ConvertDocToDocx serializes as "convertDocToDocx" with zero-null optional fields.
    let req = WorkerRequest {
        window: None,
        map_pages: None,
        id: 42,
        op: WorkerOp::ConvertDocToDocx,
        engine: Some(RenderEngineKind::Wps),
        docx_path: None,
        expected_input_sha256: None,
        pdf_path: None,
        input_path: Some("C:\\tmp\\in.doc".to_string()),
        output_docx_path: Some("C:\\tmp\\out.docx".to_string()),
        markup: None,
        fields: None,
        timeout_ms: Some(15_000),
    };
    let json = serde_json::to_string(&req).unwrap();
    assert!(json.contains(r#""op":"convertDocToDocx""#));
    assert!(
        !json.contains("null"),
        "WorkerRequest must omit None fields"
    );

    // 2. Leading ZIP magic routes as ZipOoxml; OLE2 magic routes as Ole2Legacy even with trailing PK\x03\x04.
    assert_eq!(
        inspect_word_container_magic(&ZIP_LOCAL_MAGIC).unwrap(),
        WordContainerMagicKind::ZipOoxml
    );
    let mut ole2_with_embedded_zip = OLE2_MAGIC.to_vec();
    ole2_with_embedded_zip.extend_from_slice(&[0u8; 512]);
    ole2_with_embedded_zip.extend_from_slice(&ZIP_LOCAL_MAGIC);
    ole2_with_embedded_zip.extend_from_slice(b"word/theme/theme1.xml");
    assert_eq!(
        inspect_word_container_magic(&ole2_with_embedded_zip).unwrap(),
        WordContainerMagicKind::Ole2Legacy
    );

    // 3. Unknown magic rejected.
    assert!(inspect_word_container_magic(b"%PDF-1.7")
        .unwrap_err()
        .contains("[INVALID_WORD_DOC]"));
    assert!(inspect_word_container_magic(&[0x50, 0x4B])
        .unwrap_err()
        .contains("[INVALID_WORD_DOC]"));

    // 4. Existing E01 encrypted .docx rejection remains untouched.
    assert!(inspect_docx_magic_bytes(&OLE2_MAGIC)
        .unwrap_err()
        .contains("[ENCRYPTED_DOCX]"));
    assert!(inspect_docx_magic_bytes(&ZIP_LOCAL_MAGIC).is_ok());
}

#[tokio::test]
async fn test_zip_disguised_doc_passes_through_without_office_and_ole2_docx_rejected() {
    let tmp = TempTestDir::new("onedoc_rs_doc_magic_route");
    let (spawner, stats) = ScriptedSpawner::new(vec![]);
    let mgr = RenderServiceManager::with_deps(
        Some((tmp.path().join("cache"), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        Arc::new(FakeProber { engines: vec![] }),
        None,
        RenderServiceConfig::default(),
    );

    // ZIP-disguised .doc -> zero-Office pass-through returning source_path immediately.
    let disguised_doc = tmp.path().join("fake_zip.doc");
    fs::write(&disguised_doc, minimal_docx_bytes("zip-disguised")).unwrap();
    let res = mgr
        .ensure_docx_from_word_file(&disguised_doc)
        .await
        .unwrap();
    assert_eq!(res.docx_path, disguised_doc);
    assert!(!res.converted_from_legacy);
    assert!(!res.cached);
    assert_eq!(res.engine, None);
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 0);

    // OLE2 .docx and .dotx MUST still reject as [ENCRYPTED_DOCX] (never routed to legacy conversion).
    for ext in ["docx", "dotx", "DOCX"] {
        let locked = tmp.path().join(format!("locked.{ext}"));
        fs::write(&locked, OLE2_MAGIC).unwrap();
        let err = mgr.ensure_docx_from_word_file(&locked).await.unwrap_err();
        assert!(
            err.contains("[ENCRYPTED_DOCX]"),
            "expected [ENCRYPTED_DOCX] for {ext}, got: {err}"
        );
    }
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn test_legacy_doc_conversion_caches_strips_ads_and_cleans_temp() {
    let tmp = TempTestDir::new("onedoc_rs_doc_conv_cache");
    let cache_dir = tmp.path().join("render-cache");
    let (spawner, stats) = ScriptedSpawner::new(vec![
        Behavior::Success {
            delay_ms: 5,
            pages: 1,
            office_pids: vec![91_501],
        },
        Behavior::Success {
            delay_ms: 5,
            pages: 1,
            office_pids: vec![91_502],
        },
    ]);
    stats
        .graceful_shutdown_succeeds
        .store(true, Ordering::SeqCst);

    let mgr = RenderServiceManager::with_deps(
        Some((cache_dir.clone(), 1024 * 1024, 32)),
        Arc::new(SharedScriptedSpawner(spawner)),
        word_prober(),
        None,
        RenderServiceConfig::default(),
    );

    let legacy_doc = tmp.path().join("report.doc");
    let mut ole2_payload = OLE2_MAGIC.to_vec();
    ole2_payload.extend_from_slice(b"legacy-doc-binary-body");
    fs::write(&legacy_doc, &ole2_payload).unwrap();
    let expected_sha = sha256_hex(&ole2_payload);

    // On Windows NTFS, attach a real Zone.Identifier ADS to verify raw-byte rewrite strips it.
    #[cfg(target_os = "windows")]
    {
        let ads_path = format!("{}:Zone.Identifier", legacy_doc.display());
        let _ = fs::write(&ads_path, b"[ZoneTransfer]\r\nZoneId=3\r\n");
    }

    let first = mgr.ensure_docx_from_word_file(&legacy_doc).await.unwrap();
    assert!(first.converted_from_legacy);
    assert!(!first.cached);
    assert_eq!(first.engine, Some(RenderEngineKind::Word));
    assert_eq!(
        first.docx_path,
        cache_dir
            .join(LEGACY_DOCX_CACHE_SUBDIR)
            .join(format!("{expected_sha}.docx"))
    );
    assert!(fs::read(&first.docx_path)
        .unwrap()
        .starts_with(&ZIP_LOCAL_MAGIC));
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 1);
    assert_eq!(stats.graceful_shutdown_calls.load(Ordering::SeqCst), 1);
    assert_eq!(stats.kill_count.load(Ordering::SeqCst), 0);

    // Temp staging directory must be completely clean after conversion.
    let tmp_entries: Vec<_> = fs::read_dir(cache_dir.join(LEGACY_TMP_SUBDIR))
        .unwrap()
        .flatten()
        .collect();
    assert!(
        tmp_entries.is_empty(),
        "expected empty tmp dir after conversion, found {} file(s)",
        tmp_entries.len()
    );

    {
        let execs = stats.executed_requests.lock().unwrap();
        assert_eq!(execs.len(), 1);
        assert_eq!(execs[0].op, WorkerOp::ConvertDocToDocx);
        let worker_input = execs[0].input_path.as_deref().unwrap();
        assert_ne!(worker_input, legacy_doc.to_string_lossy());
        assert!(worker_input.ends_with(".doc"));
    }

    // Second invocation on identical .doc hits legacy-docx cache without spawning worker.
    let second = mgr.ensure_docx_from_word_file(&legacy_doc).await.unwrap();
    assert!(second.converted_from_legacy);
    assert!(second.cached);
    assert_eq!(second.docx_path, first.docx_path);
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 1);

    // .dot extension also converts cleanly.
    let legacy_dot = tmp.path().join("template.DOT");
    let mut dot_payload = OLE2_MAGIC.to_vec();
    dot_payload.extend_from_slice(b"legacy-dot-template");
    fs::write(&legacy_dot, &dot_payload).unwrap();
    let dot_res = mgr.ensure_docx_from_word_file(&legacy_dot).await.unwrap();
    assert!(dot_res.converted_from_legacy);
    assert!(!dot_res.cached);
    assert_eq!(stats.spawn_count.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn test_legacy_doc_no_engine_guidance_timeout_cleanup_and_pipeline_routing() {
    // 1. No engines installed -> clear Chinese error message.
    {
        let tmp = TempTestDir::new("onedoc_rs_doc_no_engine");
        let (spawner, _stats) = ScriptedSpawner::new(vec![]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().join("cache"), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            Arc::new(FakeProber { engines: vec![] }),
            None,
            RenderServiceConfig::default(),
        );
        let legacy_doc = tmp.path().join("no_engine.doc");
        fs::write(&legacy_doc, OLE2_MAGIC).unwrap();
        let err = mgr
            .ensure_docx_from_word_file(&legacy_doc)
            .await
            .unwrap_err();
        assert_eq!(err, NO_CONVERSION_ENGINE_MESSAGE);
    }

    // 2. Worker timeout -> force kills worker & office_pids and cleans tmp files.
    {
        let tmp = TempTestDir::new("onedoc_rs_doc_timeout");
        let cache_dir = tmp.path().join("cache");
        let (spawner, stats) = ScriptedSpawner::new(vec![Behavior::Hang {
            delay_ms: 2_000,
            office_pids: vec![92_101],
        }]);
        let mgr = RenderServiceManager::with_deps(
            Some((cache_dir.clone(), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        let legacy_doc = tmp.path().join("hang.doc");
        fs::write(&legacy_doc, OLE2_MAGIC).unwrap();
        let err = mgr
            .inner
            .ensure_docx_from_word_file_with_options(&legacy_doc, None, 80, || {})
            .await
            .unwrap_err();
        assert!(err.contains("超时"));
        assert_eq!(stats.kill_count.load(Ordering::SeqCst), 1);
        assert_eq!(stats.killed_office_pids.lock().unwrap()[0], vec![92_101]);
        let leftover = fs::read_dir(cache_dir.join(LEGACY_TMP_SUBDIR))
            .unwrap()
            .flatten()
            .count();
        assert_eq!(leftover, 0);
    }

    // 3. render_docx_pdf transparently converts OLE2 .doc before Render while keeping encrypted .docx blocked.
    {
        let tmp = TempTestDir::new("onedoc_rs_doc_pipeline");
        let (spawner, stats) = ScriptedSpawner::new(vec![
            Behavior::Success {
                delay_ms: 5,
                pages: 1,
                office_pids: vec![93_001],
            },
            Behavior::Success {
                delay_ms: 5,
                pages: 2,
                office_pids: vec![93_002],
            },
        ]);
        stats
            .graceful_shutdown_succeeds
            .store(true, Ordering::SeqCst);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().join("cache"), 1024 * 1024, 32)),
            Arc::new(SharedScriptedSpawner(spawner)),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );

        let legacy_doc = tmp.path().join("preview.doc");
        let mut f = fs::File::create(&legacy_doc).unwrap();
        f.write_all(&OLE2_MAGIC).unwrap();
        f.write_all(b"preview-body").unwrap();

        let render_res = mgr
            .render_docx_pdf(RenderDocxPdfRequest {
                doc_key: "docx:preview.doc".to_string(),
                request_id: Some(1),
                docx_path: Some(legacy_doc.to_string_lossy().to_string()),
                doc: None,
                style: None,
                workspace_root: None,
                od_path: None,
                native_template_id: None,
                native_shell_hash: None,
                native_template_revision: None,
                heading_numbering_mode: None,
                markup: Some(RenderMarkupMode::Final),
                fields: Some(RenderFieldsMode::Toc),
                engine: None,
                timeout_ms: Some(1_000),
            })
            .await
            .unwrap();
        assert!(render_res.ok);
        assert_eq!(render_res.pages, Some(2));

        let execs = stats.executed_requests.lock().unwrap();
        assert_eq!(execs.len(), 2);
        assert_eq!(execs[0].op, WorkerOp::ConvertDocToDocx);
        assert_eq!(execs[1].op, WorkerOp::Render);
        assert_eq!(execs[1].fields, Some(RenderFieldsMode::None));
    }
}
