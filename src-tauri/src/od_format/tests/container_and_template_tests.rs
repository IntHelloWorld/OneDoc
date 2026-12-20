use super::super::*;
use super::helpers::{simple_para_doc, write_raw_od_zip, TINY_GIF_B64, TINY_PNG_B64};
use crate::models::{DocBlock, DocDocument, OdManifest, OdSaveResult, TextRun};
use crate::style_store::compute_style_hash;
use crate::style_store::presets::{preset_gov_gbt9704, preset_gov_gbt9704 as sample_gbt9704_style};
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fs::{self, File};
use zip::{CompressionMethod, ZipArchive};

#[test]
fn test_od_zip_assets_dedup_gc_deterministic_and_in_memory_docx_preview() {
    let tmp_dir = TempTestDir::new("onedoc_od_pkg");
    let dir = tmp_dir.path().to_path_buf();
    let od_path = dir.join("sample.od");
    let style = sample_gbt9704_style();

    let png_uri = format!("data:image/png;base64,{TINY_PNG_B64}");
    let gif_uri = format!("data:image/gif;base64,{TINY_GIF_B64}");

    let doc = DocDocument {
        id: "doc-od-1".to_string(),
        title: "内嵌资源测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "插图章节".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            // Two identical PNGs -> must deduplicate to 1 asset!
            DocBlock::Image {
                id: "i1".to_string(),
                src: png_uri.clone(),
                alt: Some("图A".to_string()),
                caption: Some("图1 架构图".to_string()),
                width_mm: Some(80.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "i2".to_string(),
                src: png_uri,
                alt: Some("图A副本".to_string()),
                caption: None,
                width_mm: Some(80.0),
                layout: None,
                align: Some("center".to_string()),
            },
            // Second distinct image (GIF)
            DocBlock::Image {
                id: "i3".to_string(),
                src: gif_uri,
                alt: Some("图B".to_string()),
                caption: None,
                width_mm: Some(60.0),
                layout: None,
                align: Some("left".to_string()),
            },
        ],
    };

    let mut overrides = BTreeMap::new();
    overrides.insert(
        "/headerFooter/headerText".to_string(),
        serde_json::json!("单文档定制页眉"),
    );

    let save1 = write_od_file(&od_path, &doc, &style, &overrides, Some(&dir))
        .expect("write_od_file 1 failed");
    assert_eq!(save1.assets_written, 2); // 3 image blocks -> 2 deduped assets
    assert_eq!(save1.assets_removed, 0);

    // Verify pure-source ZIP: NO word/* entries, sorted entry names, Stored text entries
    {
        let f = File::open(&od_path).unwrap();
        let mut zip = ZipArchive::new(f).unwrap();
        let mut names = Vec::new();
        for i in 0..zip.len() {
            let entry = zip.by_index(i).unwrap();
            let name = entry.name().to_string();
            assert!(!name.starts_with("word/"), "must not persist word/* in .od");
            if matches!(
                name.as_str(),
                "doc.xml" | "manifest.json" | "style.json" | "overrides.json"
            ) {
                assert_eq!(entry.compression(), CompressionMethod::Stored);
            }
            names.push(name);
        }
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(
            names, sorted,
            "ZIP entries must be deterministically sorted"
        );
    }

    // Read back & compile in-memory DOCX preview with embedded assets/... images!
    let loaded = read_od_file(&od_path).expect("read_od_file failed");
    assert_eq!(loaded.assets.len(), 2);
    assert_eq!(loaded.document.blocks.len(), 4);
    assert_eq!(
        loaded.doc_overrides.get("/headerFooter/headerText"),
        Some(&serde_json::json!("单文档定制页眉"))
    );

    // GC test: remove i3 (the GIF), re-save -> GIF asset must be garbage-collected!
    let mut doc2 = loaded.document.clone();
    doc2.blocks.pop();
    let save2 = write_od_file(&od_path, &doc2, &style, &overrides, Some(&dir))
        .expect("write_od_file 2 failed");
    assert_eq!(save2.assets_written, 1);
    assert_eq!(save2.assets_removed, 1);

    let loaded2 = read_od_file(&od_path).expect("read_od_file 2 failed");
    assert_eq!(loaded2.assets.len(), 1);

    // Plain lines extraction
    let lines = extract_od_plain_lines(&od_path).expect("extract_od_plain_lines failed");
    assert!(lines.iter().any(|l| l.contains("一、插图章节")));
    assert!(lines.iter().any(|l| l.contains("图1 架构图")));
}

#[test]
fn test_od_save_as_asset_inheritance_and_unclosed_xml_rejection() {
    let tmp_dir = TempTestDir::new("onedoc_od_saveas");
    let dir = tmp_dir.path().to_path_buf();
    let style = sample_gbt9704_style();

    let doc = DocDocument {
        id: "doc-saveas-1".to_string(),
        title: "另存为测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "概述".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("logo".to_string()),
                caption: None,
                width_mm: Some(40.0),
                layout: None,
                align: None,
            },
        ],
    };

    let target_od = dir.join("source.od");
    write_od_file(&target_od, &doc, &style, &BTreeMap::new(), Some(&dir))
        .expect("write_od_file failed");
    let loaded = read_od_file(&target_od).expect("read source .od failed");
    assert_eq!(loaded.assets.len(), 1);
    assert!(loaded.document.blocks.iter().any(|b| matches!(
        b,
        DocBlock::Image { src, .. } if src.starts_with("assets/") && src.ends_with(".png")
    )));

    // Save As to a new path must carry over assets from source_od_path
    let copy_od = dir.join("copy.od");
    let save_as = write_od_file_with_source(
        &copy_od,
        &loaded.document,
        &loaded.template_snapshot,
        &BTreeMap::new(),
        Some(&dir),
        Some(&target_od),
        None,
    )
    .expect("save as failed");
    assert_eq!(save_as.assets_written, 1);
    assert!(save_as.warnings.is_empty());

    // Unclosed XML must be rejected; &nbsp; and <th> without <thead> must parse cleanly
    assert!(od_xml_to_blocks("<od-doc version=\"1\"><p id=\"p1\">unclosed").is_err());
    let (tbl_blocks, _) = od_xml_to_blocks(
            "<od-doc version=\"1\"><p id=\"p1\">A&nbsp;B</p><table id=\"t1\"><tr><th>列1</th></tr><tr><td>值1</td></tr></table></od-doc>",
        )
        .expect("nbsp and thead-less table should parse");
    assert_eq!(tbl_blocks.len(), 2);
    match &tbl_blocks[1] {
        DocBlock::Table { headers, rows, .. } => {
            assert_eq!(headers, &vec!["列1".to_string()]);
            assert_eq!(rows, &vec![vec!["值1".to_string()]]);
        }
        _ => panic!("expected table"),
    }
}

#[test]
fn test_od_recovery_save_after_external_delete_with_fallback_assets_preserves_bytes() {
    let tmp_dir = TempTestDir::new("onedoc_od_recover_ok");
    let dir = tmp_dir.path();
    let od_path = dir.join("recover_me.od");
    let style = sample_gbt9704_style();

    let original_png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
    let original_gif_bytes = STANDARD.decode(TINY_GIF_B64).unwrap();

    let doc = DocDocument {
        id: "doc-recover-1".to_string(),
        title: "外删恢复保存测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("初始正文")],
                indent: None,
                align: None,
            },
            DocBlock::Image {
                id: "img-png".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("png".to_string()),
                caption: None,
                width_mm: Some(50.0),
                layout: None,
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img-gif".to_string(),
                src: format!("data:image/gif;base64,{TINY_GIF_B64}"),
                alt: Some("gif".to_string()),
                caption: None,
                width_mm: Some(40.0),
                layout: None,
                align: Some("left".to_string()),
            },
        ],
    };

    write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("initial write_od_file failed");
    let original_raw_assets = load_od_assets_map(&od_path).expect("load original assets");
    assert_eq!(original_raw_assets.len(), 2);

    let loaded = read_od_file(&od_path).expect("read_od_file before delete failed");
    assert_eq!(loaded.assets.len(), 2);

    // Simulate external deletion on disk
    fs::remove_file(&od_path).expect("delete .od on disk");
    assert!(!od_path.exists());

    // Edit prose in memory while image blocks still reference assets/...
    let mut edited_doc = loaded.document.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut edited_doc.blocks[0] {
        *runs = vec![TextRun::plain("外删后继续编辑的正文")];
    }

    // Recover save using cached data-URI fallback assets (odAssets from frontend)
    let recovered_save = write_od_file_with_source(
        &od_path,
        &edited_doc,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&loaded.assets),
    )
    .expect("recovery save with cached data URI assets should succeed");
    assert_eq!(recovered_save.assets_written, 2);
    assert!(recovered_save.warnings.is_empty());
    assert!(od_path.is_file());

    // Re-open and compare every embedded asset byte-for-byte
    let reopened = read_od_file(&od_path).expect("reopen recovered .od failed");
    assert_eq!(reopened.assets.len(), 2);
    assert_eq!(reopened.assets, loaded.assets);

    let recovered_raw_assets = load_od_assets_map(&od_path).expect("load recovered raw assets");
    assert_eq!(recovered_raw_assets, original_raw_assets);
    assert!(recovered_raw_assets
        .values()
        .any(|bytes| bytes == &original_png_bytes));
    assert!(recovered_raw_assets
        .values()
        .any(|bytes| bytes == &original_gif_bytes));

    // Also verify raw base64 (non-data-URI) fallback assets work identically
    fs::remove_file(&od_path).expect("delete .od for raw base64 test");
    assert!(!od_path.exists());
    let raw_b64_fallback: BTreeMap<String, String> = original_raw_assets
        .iter()
        .map(|(k, v)| (k.clone(), STANDARD.encode(v)))
        .collect();
    let raw_b64_save = write_od_file_with_source(
        &od_path,
        &edited_doc,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&raw_b64_fallback),
    )
    .expect("recovery save with raw base64 fallback assets should succeed");
    assert_eq!(raw_b64_save.assets_written, 2);
    let raw_b64_assets = load_od_assets_map(&od_path).expect("load raw b64 recovered assets");
    assert_eq!(raw_b64_assets, original_raw_assets);
}

#[test]
fn test_od_recovery_save_rejects_missing_or_invalid_fallback_assets_without_writing() {
    let tmp_dir = TempTestDir::new("onedoc_od_recover_err");
    let dir = tmp_dir.path();
    let od_path = dir.join("missing_assets.od");
    let style = sample_gbt9704_style();

    let doc = DocDocument {
        id: "doc-recover-err".to_string(),
        title: "缺失资源拒写测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Image {
            id: "img1".to_string(),
            src: format!("data:image/png;base64,{TINY_PNG_B64}"),
            alt: Some("logo".to_string()),
            caption: None,
            width_mm: Some(50.0),
            layout: None,
            align: None,
        }],
    };

    write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("initial write_od_file failed");
    let loaded = read_od_file(&od_path).expect("read_od_file failed");
    let asset_key = loaded
        .assets
        .keys()
        .next()
        .expect("must contain asset key")
        .clone();

    // Externally delete the file
    fs::remove_file(&od_path).expect("delete .od on disk");
    assert!(!od_path.exists());

    // 1. Without fallback assets -> MUST fail and MUST NOT write a broken ZIP
    let err_none = write_od_file_with_source(
        &od_path,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        None,
    )
    .expect_err("saving without cached assets after disk deletion must fail");
    assert!(err_none.contains(&asset_key));
    assert!(
        !od_path.exists(),
        "failed save must not write a broken .od ZIP to disk"
    );

    // 2. With corrupt / non-raster fallback asset -> MUST fail and MUST NOT write a broken ZIP
    let mut corrupt_fallback = BTreeMap::new();
    corrupt_fallback.insert(
        asset_key.clone(),
        "data:image/png;base64,bm90LWEtcmVhbC1wbmc=".to_string(),
    );
    let err_corrupt = write_od_file_with_source(
        &od_path,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&corrupt_fallback),
    )
    .expect_err("saving with corrupt fallback asset must fail");
    assert!(err_corrupt.contains(&asset_key));
    assert!(
        !od_path.exists(),
        "corrupt fallback asset must not write a broken .od ZIP to disk"
    );
}

#[test]
fn test_write_od_file_create_new_is_exclusive_and_never_overwrites() {
    let tmp_dir = TempTestDir::new("onedoc_od_create_new");
    let dir = tmp_dir.path();
    let style = sample_gbt9704_style();
    let doc_a = simple_para_doc(
        "doc-orig",
        "原始文档",
        &style.id,
        "2026-11-29T00:00:00Z",
        "原始内容不可被新建覆盖",
    );
    let doc_b = simple_para_doc(
        "doc-new",
        "同名新建",
        &style.id,
        "2026-11-29T00:01:00Z",
        "绝不能覆盖已有文件",
    );

    let od_path = dir.join("exclusive.od");
    let create_opts = OdWriteOptions {
        existing_or_workspace_root: Some(dir),
        source_od_path: None,
        fallback_assets: None,
        create_new: true,
    };

    // 1. Fresh exclusive creation succeeds
    let saved =
        write_od_file_with_options(&od_path, &doc_a, &style, &BTreeMap::new(), &create_opts)
            .expect("fresh create_new .od should succeed");
    assert_eq!(saved.manifest.doc_id, "doc-orig");
    let original_bytes = fs::read(&od_path).unwrap();

    // 2. Second exclusive creation on same path MUST fail with [ALREADY_EXISTS]
    //    and leave existing .od bytes untouched
    let err = write_od_file_with_options(&od_path, &doc_b, &style, &BTreeMap::new(), &create_opts)
        .expect_err("create_new must reject existing .od file");
    assert!(
        err.starts_with("[ALREADY_EXISTS]"),
        "expected [ALREADY_EXISTS], got: {err}"
    );
    assert_eq!(
        fs::read(&od_path).unwrap(),
        original_bytes,
        "rejected create_new must leave existing .od bytes untouched"
    );
    let reloaded = read_od_file(&od_path).expect("original .od must remain valid");
    assert_eq!(reloaded.manifest.doc_id, "doc-orig");

    // 3. Concurrent exclusive creations: exactly 1 succeeds, others get [ALREADY_EXISTS]
    let race_path = dir.join("race.od");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
    let mut handles = Vec::new();
    for idx in 0..4 {
        let p = race_path.clone();
        let d = dir.to_path_buf();
        let s = style.clone();
        let b = std::sync::Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            let doc = simple_para_doc(
                &format!("race-{idx}"),
                &format!("Race {idx}"),
                &s.id,
                "2026-11-29T00:02:00Z",
                &format!("winner-{idx}"),
            );
            let opts = OdWriteOptions {
                existing_or_workspace_root: Some(d.as_path()),
                source_od_path: None,
                fallback_assets: None,
                create_new: true,
            };
            b.wait();
            write_od_file_with_options(&p, &doc, &s, &BTreeMap::new(), &opts)
        }));
    }
    let results: Vec<Result<OdSaveResult, String>> =
        handles.into_iter().map(|h| h.join().unwrap()).collect();
    let ok_count = results.iter().filter(|r| r.is_ok()).count();
    let exists_count = results
        .iter()
        .filter(|r| matches!(r, Err(e) if e.starts_with("[ALREADY_EXISTS]")))
        .count();
    assert_eq!(
        ok_count, 1,
        "exactly one thread may win exclusive .od creation"
    );
    assert_eq!(exists_count, 3, "losing threads must get [ALREADY_EXISTS]");
    assert!(
        read_od_file(&race_path).is_ok(),
        "winning .od must be valid"
    );
    let leftover_tmp = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(leftover_tmp, 0, "no temporary staging files may remain");
}

#[test]
fn test_b1_b6_b9_read_wide_write_strict_and_legacy_asset_migration() {
    let tmp_dir = TempTestDir::new("onedoc_b6_legacy_asset");
    let dir = tmp_dir.path();
    let legacy_od = dir.join("legacy_multiseg.od");
    let png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
    let style = sample_gbt9704_style();

    // Build a legacy .od package containing a safe multi-segment asset path `assets/sub/photo.png`
    let manifest = OdManifest {
        required_capabilities: None,
        format: OD_FORMAT.to_string(),
        schema_version: 1,
        doc_id: "legacy-img-doc".to_string(),
        title: "存量多段资产测试".to_string(),
        template_id: style.id.clone(),
        template_name: style.name.clone(),
        template_hash: compute_style_hash(&style),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
    };
    let legacy_doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <h1 numbered="true">摘要</h1>
  <figure><img src="assets/sub/photo.png" alt="存量图" /></figure>
  <od-section-break break-type="nextPage" header-text="" footer-text="" />
</od-doc>
"#;
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap();
    let style_bytes = serde_json::to_vec_pretty(&style).unwrap();
    write_raw_od_zip(
        &legacy_od,
        CompressionMethod::Stored,
        &[
            ("assets/sub/photo.png", &png_bytes),
            ("doc.xml", legacy_doc_xml.as_bytes()),
            ("manifest.json", &manifest_bytes),
            ("style.json", &style_bytes),
        ],
    );

    // Read side: preserves legacy multi-segment asset src & emits explicit warning (no silent loss!)
    let loaded = read_od_file(&legacy_od).expect("legacy multi-segment .od must open cleanly");
    assert!(loaded.error.is_none());
    assert!(loaded.assets.contains_key("assets/sub/photo.png"));
    assert!(
        loaded
            .warnings
            .iter()
            .any(|w| w.contains("assets/sub/photo.png")),
        "expected legacy multi-segment warning, got: {:?}",
        loaded.warnings
    );
    assert!(matches!(
        &loaded.document.blocks[0],
        DocBlock::Heading {
            numbered: Some(true),
            ..
        }
    ));
    assert!(matches!(
        &loaded.document.blocks[1],
        DocBlock::Image { src, .. } if src == "assets/sub/photo.png"
    ));
    assert!(matches!(
        &loaded.document.blocks[2],
        DocBlock::SectionBreak { header_text: Some(h), footer_text: Some(f), .. }
            if h.is_empty() && f.is_empty()
    ));

    // Write side: migrating save rewrites legacy multi-segment asset to strict single-segment key
    let saved = write_od_file(
        &legacy_od,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
    )
    .expect("saving legacy .od should migrate multi-segment asset cleanly");
    assert_eq!(saved.assets_written, 1);
    assert!(
        saved
            .warnings
            .iter()
            .any(|w| w.contains("迁移为规范单段路径")),
        "expected migration warning, got: {:?}",
        saved.warnings
    );
    let migrated_src = match &saved.document.blocks[1] {
        DocBlock::Image { src, .. } => src.clone(),
        other => panic!("expected Image, got {other:?}"),
    };
    assert!(
        is_strict_single_segment_asset_path(&migrated_src),
        "migrated src must be strict single-segment, got: {migrated_src}"
    );
    assert!(saved.doc_xml.contains("<h1 numbered=\"true\">摘要</h1>"));
    assert!(saved.doc_xml.contains("header-text=\"\" footer-text=\"\""));

    // Reopen after migration -> 0 warnings and intact image
    let reopened = read_od_file(&legacy_od).expect("reopen migrated .od failed");
    assert!(
        reopened.warnings.is_empty(),
        "warnings: {:?}",
        reopened.warnings
    );
    assert_eq!(reopened.assets.len(), 1);
    assert!(reopened.assets.contains_key(&migrated_src));
}

#[test]
fn test_e02_t06_od_template_dotx_roundtrip_inherit_clear_and_unembedded_parity() {
    let tmp_dir = TempTestDir::new("onedoc_od_dotx");
    let dir = tmp_dir.path();
    let style = preset_gov_gbt9704();
    let doc = simple_para_doc(
        "doc-dotx-rt",
        "母版打包往返测试",
        &style.id,
        "2026-12-05T00:00:00Z",
        "跨机器母版测试段落",
    );

    // 1. Writing without template.dotx creates classic .od cleanly with native_template = None
    let plain_path = dir.join("plain.od");
    write_od_file(&plain_path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let plain_read = read_od_file(&plain_path).unwrap();
    assert!(plain_read.native_template.is_none());
    assert!(load_od_template_dotx(&plain_path).unwrap().is_none());

    // 2. Build a real .dotx for `style` via docx_compiler::compile_builtin_dotx_bytes
    let dotx_bytes =
        crate::docx_compiler::compile_builtin_dotx_bytes(&style, "external_dotx").unwrap();
    let emb_path = dir.join("embedded.od");
    let opts = OdWriteOptions::default();
    write_od_file_with_template(
        &emb_path,
        &doc,
        &style,
        &BTreeMap::new(),
        &opts,
        OdTemplateDotxWrite::Embed(&dotx_bytes),
    )
    .unwrap();

    let first_bytes = fs::read(&emb_path).unwrap();
    let opened = read_od_file(&emb_path).unwrap();
    let native = opened
        .native_template
        .expect("read_od_file should decode embedded template.dotx metadata");
    assert_eq!(native.id, style.id);
    assert_eq!(native.source_kind, "external_dotx");
    assert_eq!(
        load_od_template_dotx(&emb_path).unwrap().as_deref(),
        Some(dotx_bytes.as_slice())
    );

    // 3. Re-saving via plain write_od_file (InheritExisting) preserves template.dotx bytes deterministically!
    write_od_file(&emb_path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let second_bytes = fs::read(&emb_path).unwrap();
    assert_eq!(
        first_bytes, second_bytes,
        "resave via InheritExisting must preserve identical .od + template.dotx bytes"
    );

    // 4. Switching style or explicit Clear drops template.dotx cleanly
    write_od_file_with_template(
        &emb_path,
        &doc,
        &style,
        &BTreeMap::new(),
        &opts,
        OdTemplateDotxWrite::Clear,
    )
    .unwrap();
    let cleared = read_od_file(&emb_path).unwrap();
    assert!(cleared.native_template.is_none());
    assert!(load_od_template_dotx(&emb_path).unwrap().is_none());
}
