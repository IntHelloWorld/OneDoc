use super::super::engines::{
    classify_docx_progid, fallback_print_result, libreoffice_profile_dir, load_optional_od_assets,
    normalize_registry_exe_path, parse_tasklist_pids, path_to_file_url, run_pdf_engines_in_order,
    select_newly_spawned_pids, wait_child_with_timeout, ChildWaitOutcome, DocxProgIdKind,
    PdfEngineKind, WordRegistryProbe, ENGINE_PRIORITY, WORD_COM_PS_SCRIPT,
};
use super::super::*;
use super::helpers::*;
use crate::docx_compiler::compile_docx_to_file_with_assets;
use crate::models::DocBlock;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

#[test]
fn picture_layout_pdf_rejects_invalid_dimensions_or_sources_before_fallback() {
    let dir = crate::test_support::TempTestDir::new("picture_pdf");
    let path = dir.path().join("result.pdf");
    let style = sample_gbt9704_style();
    let image = serde_json::from_value(serde_json::json!({
        "id":"fig","type":"image","src":"assets/missing.png",
        "layout":{"widthEmu":1,"heightEmu":2}
    }))
    .unwrap();
    let mut doc = sample_pdf_doc(
        "pdf",
        "Picture",
        &style,
        "2026-12-19T00:00:00Z",
        vec![image],
    );
    let export = |doc| {
        export_pdf_with_shell(
            doc,
            &style,
            &path.to_string_lossy(),
            PdfExportOptions {
                html_content: Some("<p>fallback</p>"),
                ..Default::default()
            },
        )
    };
    assert!(export(doc.clone()).unwrap_err().contains("missing.png"));
    if let DocBlock::Image {
        layout: Some(layout),
        ..
    } = &mut doc.blocks[0]
    {
        layout.width_emu = 0;
    }
    assert!(export(doc).unwrap_err().contains("EMU"));
    assert!(!path.exists());
}

#[test]
fn pdf_export_rejects_unavailable_pinned_revision_before_engine_fallback() {
    let dir = crate::test_support::TempTestDir::new("pinned_pdf");
    let path = dir.path().join("result.pdf");
    let style = sample_gbt9704_style();
    let doc = sample_pdf_doc("pdf", "Pinned", &style, "2026-12-19T00:00:00Z", vec![]);
    let err = export_pdf_with_shell(
        doc,
        &style,
        &path.to_string_lossy(),
        PdfExportOptions {
            templates_dir: Some(dir.path()),
            native_template_id: Some(&style.id),
            native_template_revision: Some(&"a".repeat(64)),
            html_content: Some("<p>fallback</p>"),
            ..Default::default()
        },
    )
    .expect_err("a pinned revision must never fall back to an untemplated PDF");
    assert_eq!(err, crate::template_pkg::PINNED_HASH_MISMATCH_ERR);
    assert!(!path.exists());
}

#[test]
fn test_pdf_export_result_serde_camel_case() {
    let res = PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    };
    let json = serde_json::to_string(&res).unwrap();
    assert!(json.contains("\"fallbackPrint\":true"));
    assert!(!json.contains("outputPath"));
    assert!(!json.contains("engine"));
}

#[test]
fn test_od3b_pdf_export_resolves_od_assets_in_html_and_docx_engines() {
    const TINY_BMP_B64: &str =
        "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAATCwAAEwsAAAAAAAAAAAAA////AA==";

    let tmp_dir = crate::test_support::TempTestDir::new("onedoc_pdf_od_assets");
    let dir = tmp_dir.path();
    let od_path = dir.join("report_with_imgs.od");
    let style = sample_gbt9704_style();

    let doc = sample_pdf_doc(
        "doc-pdf-od",
        "PDF带图测试",
        &style,
        "2026-11-29T00:00:00Z",
        vec![
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("PNG图".to_string()),
                caption: Some("图1 PNG".to_string()),
                width_mm: Some(60.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: format!("data:image/bmp;base64,{TINY_BMP_B64}"),
                alt: Some("BMP图".to_string()),
                caption: Some("图2 BMP".to_string()),
                width_mm: Some(50.0),
                layout: None,
                align: Some("left".to_string()),
            },
        ],
    );

    crate::od_format::write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("write .od failed");
    let loaded = crate::od_format::read_od_file(&od_path).expect("read .od failed");

    // 1. HTML engine path (headless browser / print fallback): assets/* resolved to data URIs
    let loaded_assets = load_optional_od_assets(Some(&od_path))
        .expect("load_optional_od_assets failed")
        .expect("must load assets from existing .od");
    assert_eq!(loaded_assets.len(), 2);

    let html_with = render_document_html_with_assets(
        &loaded.document,
        &loaded.template_snapshot,
        None,
        Some(&loaded_assets),
    );
    assert!(html_with.contains(&format!("src=\"data:image/png;base64,{TINY_PNG_B64}\"")));
    assert!(html_with.contains(&format!("src=\"data:image/bmp;base64,{TINY_BMP_B64}\"")));

    let html_without = render_document_html(&loaded.document, &loaded.template_snapshot, None);
    assert!(html_without.contains("src=\"\" alt=\"PNG图\""));

    // 2. DOCX engine path (LibreOffice / Word COM): compiled source DOCX embeds both images
    let tmp_docx = dir.join("pdf_source.docx");
    compile_docx_to_file_with_assets(
        &loaded.document,
        &loaded.template_snapshot,
        &tmp_docx.to_string_lossy(),
        None,
        Some(&loaded_assets),
    )
    .expect("compile pdf source docx failed");
    let mut zip = zip::ZipArchive::new(fs::File::open(&tmp_docx).unwrap()).unwrap();
    assert!(zip.by_name("word/media/image1.png").is_ok());
    assert!(zip.by_name("word/media/image2.bmp").is_ok());
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert!(doc_xml.contains("<w:drawing>"));
    assert!(!doc_xml.contains("[图片占位"));

    // 3. A corrupt package must fail before engine selection.
    let corrupt_od = dir.join("corrupt.od");
    fs::write(&corrupt_od, b"not-a-zip").unwrap();
    let path = dir.join("out.pdf");
    let err = export_pdf_with_shell(
        loaded.document,
        &loaded.template_snapshot,
        &path.to_string_lossy(),
        PdfExportOptions {
            od_path: Some(&corrupt_od.to_string_lossy()),
            ..Default::default()
        },
    )
    .expect_err("corrupt od_path must return error");
    assert!(err.contains("无效的 .od 压缩包"), "got: {err}");
    assert!(!path.exists());
}

#[test]
fn test_export_pdf_engine_priority_is_word_then_libreoffice_then_browser() {
    assert_eq!(
        ENGINE_PRIORITY,
        [
            PdfEngineKind::WordCom,
            PdfEngineKind::LibreOffice,
            PdfEngineKind::HeadlessBrowser,
        ]
    );

    let ok_result = |engine: &str| PdfExportResult {
        ok: true,
        output_path: Some("out.pdf".to_string()),
        engine: Some(engine.to_string()),
        fallback_print: None,
        message: "ok".to_string(),
    };

    // 1. Word COM wins first without invoking LibreOffice or browser
    let mut visited = Vec::new();
    let res = run_pdf_engines_in_order(|engine| {
        visited.push(engine);
        match engine {
            PdfEngineKind::WordCom => Some(ok_result("word")),
            PdfEngineKind::LibreOffice => Some(ok_result("libreoffice")),
            PdfEngineKind::HeadlessBrowser => Some(ok_result("edge")),
        }
    })
    .expect("word engine should succeed");
    assert_eq!(res.engine.as_deref(), Some("word"));
    assert_eq!(visited, vec![PdfEngineKind::WordCom]);

    // 2. LibreOffice runs next when Word COM is unavailable
    visited.clear();
    let res = run_pdf_engines_in_order(|engine| {
        visited.push(engine);
        match engine {
            PdfEngineKind::WordCom => None,
            PdfEngineKind::LibreOffice => Some(ok_result("libreoffice")),
            PdfEngineKind::HeadlessBrowser => Some(ok_result("edge")),
        }
    })
    .expect("libreoffice should succeed");
    assert_eq!(res.engine.as_deref(), Some("libreoffice"));
    assert_eq!(
        visited,
        vec![PdfEngineKind::WordCom, PdfEngineKind::LibreOffice]
    );

    // 3. Headless browser runs last when Word COM and LibreOffice both fail
    visited.clear();
    let res = run_pdf_engines_in_order(|engine| {
        visited.push(engine);
        match engine {
            PdfEngineKind::HeadlessBrowser => Some(ok_result("edge")),
            _ => None,
        }
    })
    .expect("browser should succeed");
    assert_eq!(res.engine.as_deref(), Some("edge"));
    assert_eq!(
        visited,
        vec![
            PdfEngineKind::WordCom,
            PdfEngineKind::LibreOffice,
            PdfEngineKind::HeadlessBrowser,
        ]
    );

    // 4. All engines failing yields the zero-null fallback print DTO
    let empty = run_pdf_engines_in_order(|_| None);
    assert!(empty.is_none());
    let fallback = fallback_print_result();
    assert!(!fallback.ok);
    assert_eq!(fallback.fallback_print, Some(true));
    let json = serde_json::to_string(&fallback).unwrap();
    assert!(!json.contains("null"));
}

#[test]
fn test_wait_child_with_timeout_exits_and_kills_isolated_dummy_process() {
    #[cfg(target_os = "windows")]
    fn spawn_dummy(kind: &str) -> std::process::Child {
        let mut cmd = crate::common::fs_io::hidden_program("cmd");
        match kind {
            "ok" => cmd.args(["/C", "exit 0"]),
            "fail" => cmd.args(["/C", "exit 7"]),
            "sleep" => cmd.args(["/C", "ping -n 10 127.0.0.1 >nul"]),
            _ => unreachable!(),
        };
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn dummy cmd process")
    }

    #[cfg(not(target_os = "windows"))]
    fn spawn_dummy(kind: &str) -> std::process::Child {
        let mut cmd = std::process::Command::new("sh");
        match kind {
            "ok" => cmd.args(["-c", "exit 0"]),
            "fail" => cmd.args(["-c", "exit 7"]),
            "sleep" => cmd.args(["-c", "sleep 10"]),
            _ => unreachable!(),
        };
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn dummy sh process")
    }

    let mut ok_child = spawn_dummy("ok");
    let ok_outcome = wait_child_with_timeout(
        &mut ok_child,
        Duration::from_secs(5),
        Duration::from_millis(10),
    )
    .expect("wait ok child");
    assert!(matches!(ok_outcome, ChildWaitOutcome::Exited(s) if s.success()));

    let mut fail_child = spawn_dummy("fail");
    let fail_outcome = wait_child_with_timeout(
        &mut fail_child,
        Duration::from_secs(5),
        Duration::from_millis(10),
    )
    .expect("wait fail child");
    assert!(matches!(fail_outcome, ChildWaitOutcome::Exited(s) if s.code() == Some(7)));

    let start = Instant::now();
    let mut slow_child = spawn_dummy("sleep");
    let slow_outcome = wait_child_with_timeout(
        &mut slow_child,
        Duration::from_millis(150),
        Duration::from_millis(15),
    )
    .expect("wait slow dummy child");
    assert_eq!(slow_outcome, ChildWaitOutcome::TimedOut);
    assert!(
        start.elapsed() < Duration::from_secs(3),
        "timeout watchdog should return promptly"
    );
    assert!(
        matches!(slow_child.try_wait(), Ok(Some(_))),
        "timed-out dummy child must be killed and reaped"
    );
}

#[test]
fn test_tasklist_pid_parsing_and_preexisting_pid_protection() {
    let sample = concat!(
        "\"wps.exe\",\"35508\",\"Console\",\"1\",\"56,424 K\"\r\n",
        "\"WINWORD.EXE\",\"31680\",\"Console\",\"1\",\"332,540 K\"\r\n",
        "\"winword.exe\",\"44120\",\"Console\",\"1\",\"90,100 K\"\r\n",
        "\"WINWORD.EXE\",\"0\",\"Console\",\"1\",\"0 K\"\r\n",
        "INFO: No tasks are running which match the specified criteria.\r\n"
    );
    let parsed = parse_tasklist_pids(sample, "WINWORD.EXE");
    assert_eq!(parsed, HashSet::from([31680, 44120]));

    let pre = HashSet::from([31680_u32]);
    let post = HashSet::from([31680_u32, 44120_u32, 44200_u32]);

    // Newly reported PID not in pre is targeted; pre-existing PID is untouched
    assert_eq!(
        select_newly_spawned_pids(Some(&pre), Some(44120), Some(&post)),
        vec![44120]
    );

    // Pre-existing PID must NEVER be selected even if erroneously reported
    assert_eq!(
        select_newly_spawned_pids(Some(&pre), Some(31680), Some(&HashSet::from([31680]))),
        Vec::<u32>::new()
    );

    // When reported PID is unavailable, only post \ pre difference is targeted
    assert_eq!(
        select_newly_spawned_pids(Some(&pre), None, Some(&post)),
        vec![44120, 44200]
    );

    // Fail-closed: if pre-snapshot failed and reported PID is absent, kill nothing
    assert_eq!(
        select_newly_spawned_pids(None, None, Some(&post)),
        Vec::<u32>::new()
    );

    // If pre-snapshot failed, only an explicit script-reported new PID is eligible
    assert_eq!(
        select_newly_spawned_pids(None, Some(44120), None),
        vec![44120]
    );
}

#[test]
fn test_registry_probe_helpers_and_classification() {
    assert_eq!(
        classify_docx_progid(Some("Word.Document.12")),
        DocxProgIdKind::Word
    );
    assert_eq!(
        classify_docx_progid(Some("  word.document.8  ")),
        DocxProgIdKind::Word
    );
    assert_eq!(
        classify_docx_progid(Some("WPS.Docx.6")),
        DocxProgIdKind::Wps
    );
    assert_eq!(
        classify_docx_progid(Some("LibreOffice.Docx")),
        DocxProgIdKind::Other
    );
    assert_eq!(classify_docx_progid(Some("   ")), DocxProgIdKind::Unset);
    assert_eq!(classify_docx_progid(None), DocxProgIdKind::Unset);

    // Word.Application registered even when WPS owns .docx file association
    let word_with_wps_default = WordRegistryProbe::from_parts(true, Some("WPS.Docx.6".to_string()));
    assert_eq!(
        word_with_wps_default.docx_progid_kind(),
        DocxProgIdKind::Wps
    );
    assert!(word_with_wps_default.supports_word_com());

    // Neither Word.Application nor Word .docx ProgID -> skip Word COM cleanly
    let wps_only = WordRegistryProbe::from_parts(false, Some("WPS.Docx.6".to_string()));
    assert!(!wps_only.supports_word_com());

    let empty_probe = WordRegistryProbe::from_parts(false, None);
    assert!(!empty_probe.supports_word_com());

    assert_eq!(
        normalize_registry_exe_path(r#"  "C:\Program Files\Edge\msedge.exe"  "#),
        Some(PathBuf::from(r"C:\Program Files\Edge\msedge.exe"))
    );
    assert_eq!(normalize_registry_exe_path("  \"\" "), None);

    #[cfg(target_os = "windows")]
    {
        let live_probe = super::super::engines::probe_word_registry();
        // Should read HKCR cleanly via winreg without panicking or spawning reg.exe
        if let Some(ref progid) = live_probe.docx_default_progid {
            assert!(!progid.trim().is_empty());
        }
    }
}

#[test]
fn test_libreoffice_persistent_profile_dir_and_file_url() {
    let first = libreoffice_profile_dir();
    let second = libreoffice_profile_dir();
    assert_eq!(first, second);
    assert_eq!(
        first.file_name().and_then(|n| n.to_str()),
        Some("onedoc_lo_profile")
    );

    assert_eq!(
        path_to_file_url(Path::new(r"\\?\C:\Temp\onedoc_lo_profile")),
        "file:///C:/Temp/onedoc_lo_profile"
    );
}

#[test]
fn test_word_com_powershell_script_safety_guardrails() {
    let pre_idx = WORD_COM_PS_SCRIPT
        .find("Get-Process -Name WINWORD")
        .expect("must snapshot pre-existing WINWORD processes");
    let com_idx = WORD_COM_PS_SCRIPT
        .find("New-Object -ComObject Word.Application")
        .expect("must create Word.Application COM object");
    let reused_guard_idx = WORD_COM_PS_SCRIPT
        .find("$newPids.Count -eq 0")
        .expect("must reject reused pre-existing Word instance");
    let doc_count_guard_idx = WORD_COM_PS_SCRIPT
        .find("$word.Documents.Count -gt 0")
        .expect("must abort when shared instance already has documents");
    let owns_idx = WORD_COM_PS_SCRIPT
        .find("$ownsWord = $true")
        .expect("must mark ownership only after guards pass");
    let visible_idx = WORD_COM_PS_SCRIPT
        .find("$word.Visible = $false")
        .expect("must hide Word only after ownership check");
    let macro_idx = WORD_COM_PS_SCRIPT
        .find("$word.AutomationSecurity = 3")
        .expect("must set msoAutomationSecurityForceDisable (3)");
    let alerts_idx = WORD_COM_PS_SCRIPT
        .find("$word.DisplayAlerts = 0")
        .expect("must suppress Word alerts");
    let open_idx = WORD_COM_PS_SCRIPT
        .find("$word.Documents.Open($env:ONEDOC_DOCX, $false, $true, $false, \"\", \"\")")
        .expect("must open read-only with AddToRecentFiles=false and empty PasswordDocument");

    assert!(pre_idx < com_idx, "pre-snapshot must precede New-Object");
    assert!(
        com_idx < reused_guard_idx && reused_guard_idx < doc_count_guard_idx,
        "shared-instance guards must execute immediately after New-Object"
    );
    assert!(
        doc_count_guard_idx < owns_idx && owns_idx < visible_idx,
        "must never mutate Visible on unowned/shared Word instance"
    );
    assert!(
        macro_idx < open_idx && alerts_idx < open_idx,
        "AutomationSecurity=3 and DisplayAlerts=0 must precede Documents.Open"
    );
    assert!(WORD_COM_PS_SCRIPT.contains("$env:ONEDOC_WORD_PID_FILE"));
    let cleanup = &WORD_COM_PS_SCRIPT[open_idx..];
    assert!(cleanup.contains("$noSave = 0"));
    let close = cleanup.find("$doc.Close([ref]$noSave)").unwrap();
    let owned = cleanup
        .find("if ($ownsWord -and ($null -ne $word))")
        .unwrap();
    let unused = cleanup.find("$word.Documents.Count -ne 0").unwrap();
    let quit = cleanup
        .find("$word.Quit([ref]$noSave)")
        .expect("PowerShell requires a reference for Word.Application.Quit");
    assert!(close < owned && owned < unused && unused < quit);
    assert!(!cleanup.contains("catch {}"));
}
