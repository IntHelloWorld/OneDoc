use super::super::*;
use super::helpers::{simple_para_doc, write_raw_od_zip, TINY_PNG_B64};
use crate::models::{DocBlock, DocDocument, OdManifest, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[test]
fn test_od_zip_slip_and_zip_bomb_protection() {
    let tmp_dir = TempTestDir::new("onedoc_od_sec");
    let dir = tmp_dir.path().to_path_buf();

    // 1. Zip-slip with ../evil.txt
    let slip_path = dir.join("slip.od");
    write_raw_od_zip(
        &slip_path,
        CompressionMethod::Deflated,
        &[("../evil.txt", b"pwned")],
    );
    let err = read_od_file(&slip_path).unwrap_err();
    assert!(err.contains("安全拦截"));

    // 2. Zip-slip with backslash or absolute path
    assert!(validate_zip_entry_path("assets\\..\\foo.png").is_err());
    assert!(validate_zip_entry_path("/etc/passwd").is_err());
    assert!(validate_zip_entry_path("C:/Windows/win.ini").is_err());

    // 3. Zip-bomb: single entry > 20MB (highly compressible zeros)
    let bomb_path = dir.join("bomb.od");
    {
        let f = File::create(&bomb_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("doc.xml", opts).unwrap();
        let chunk = vec![b'A'; 1024 * 1024];
        for _ in 0..21 {
            zw.write_all(&chunk).unwrap();
        }
        zw.finish().unwrap();
    }
    let bomb_err = read_od_file(&bomb_path).unwrap_err();
    assert!(bomb_err.contains("20MB"));

    // 4. Zip-bomb: 4 entries x 17MB = 68MB > 64MB total limit
    let total_bomb_path = dir.join("total_bomb.od");
    {
        let f = File::create(&total_bomb_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let chunk = vec![b'B'; 1024 * 1024];
        for idx in 0..4 {
            zw.start_file(format!("assets/blob{idx}.bin"), opts)
                .unwrap();
            for _ in 0..17 {
                zw.write_all(&chunk).unwrap();
            }
        }
        zw.finish().unwrap();
    }
    let total_err = read_od_file(&total_bomb_path).unwrap_err();
    assert!(total_err.contains("64MB"));

    // Dangerous img src (javascript:, data:image/svg+xml, assets/../) must be stripped with warning
    let (xss_blocks, xss_warnings) = od_xml_to_blocks(
            "<od-doc version=\"1\"><figure id=\"f1\"><img src=\"javascript:alert(1)\" /></figure><figure id=\"f2\"><img src=\"data:image/svg+xml;base64,PHN2Zz4=\" /></figure><figure id=\"f3\"><img src=\"assets/../secret.png\" /></figure></od-doc>",
        )
        .expect("xss xml should sanitize cleanly");
    assert_eq!(xss_blocks.len(), 3);
    assert_eq!(xss_warnings.len(), 3);
    for b in &xss_blocks {
        assert!(matches!(b, DocBlock::Image { src, .. } if src.is_empty()));
    }
}

#[test]
fn test_non_blocking_save_invalid_style_and_read_broken_xml_and_local_img_security() {
    let tmp_dir = TempTestDir::new("onedoc_od_resilience");
    let dir = tmp_dir.path().to_path_buf();

    // 1. Invalid style/overrides MUST NOT block saving user prose; warnings recorded instead
    let mut bad_style = sample_gbt9704_style();
    bad_style.page.margin_left_mm = 150.0;
    bad_style.page.margin_right_mm = 100.0; // 250 >= 210mm invalid printable area!
    let mut bad_overrides = BTreeMap::new();
    bad_overrides.insert(
        "/typography/body/sizePt".to_string(),
        serde_json::json!(-5.0),
    );

    // Also include dangerous/local/UNC img src -> must NEVER fs::read, strip to "" + warn
    let secret_png = dir.join("secret.png");
    fs::write(&secret_png, STANDARD.decode(TINY_PNG_B64).unwrap()).unwrap();
    let doc = DocDocument {
        id: "doc-resil".to_string(),
        title: "容错保存测试".to_string(),
        style_profile_id: bad_style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("重要正文绝不能因为样式报错而丢失。")],
                indent: None,
                align: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: secret_png.to_string_lossy().to_string(),
                alt: Some("绝对路径".to_string()),
                caption: None,
                width_mm: None,
                layout: None,
                align: None,
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: r"\\evil-smb\share\ntlm.png".to_string(),
                alt: Some("UNC路径".to_string()),
                caption: None,
                width_mm: None,
                layout: None,
                align: None,
            },
            DocBlock::Image {
                id: "img3".to_string(),
                src: "https://example.com/public.png".to_string(),
                alt: Some("外链".to_string()),
                caption: None,
                width_mm: None,
                layout: None,
                align: None,
            },
        ],
    };

    let od_path = dir.join("resil.od");
    let saved = write_od_file(&od_path, &doc, &bad_style, &bad_overrides, Some(&dir))
        .expect("invalid style must NOT block saving .od");
    assert!(od_path.is_file());
    assert_eq!(
        saved.assets_written, 0,
        "local/UNC images must NEVER be ingested silently"
    );
    assert!(saved
        .warnings
        .iter()
        .any(|w| w.contains("模板样式校验告警")));
    assert!(saved
        .warnings
        .iter()
        .any(|w| w.contains("文档样式覆写校验告警")));
    assert!(saved.warnings.iter().any(|w| w.contains("安全拦截")));
    match &saved.document.blocks[1] {
        DocBlock::Image { src, .. } => assert!(src.is_empty()),
        _ => panic!("expected image"),
    }
    match &saved.document.blocks[2] {
        DocBlock::Image { src, .. } => assert!(src.is_empty()),
        _ => panic!("expected image"),
    }
    match &saved.document.blocks[3] {
        DocBlock::Image { src, .. } => assert_eq!(src, "https://example.com/public.png"),
        _ => panic!("expected image"),
    }

    // 2. Broken doc.xml inside .od MUST return Ok(payload) with raw docXml + error for source repair
    let broken_od = dir.join("broken_xml.od");
    let manifest = OdManifest {
        required_capabilities: None,
        format: OD_FORMAT.to_string(),
        schema_version: 1,
        doc_id: "broken-1".to_string(),
        title: "损坏文档".to_string(),
        template_id: "gov-gbt9704".to_string(),
        template_name: "公文".to_string(),
        template_hash: "0".repeat(64),
        updated_at: "2026-11-28T00:00:00Z".to_string(),
    };
    let manifest_bytes = serde_json::to_vec(&manifest).unwrap();
    let style_bytes = serde_json::to_vec(&sample_gbt9704_style()).unwrap();
    write_raw_od_zip(
        &broken_od,
        CompressionMethod::Stored,
        &[
            ("manifest.json", &manifest_bytes),
            ("style.json", &style_bytes),
            (
                "doc.xml",
                b"<od-doc version=\"1\"><p id=\"p1\">unclosed tag",
            ),
        ],
    );
    let recovered =
        read_od_file(&broken_od).expect("broken doc.xml should open in source recovery mode");
    assert!(recovered.error.is_some());
    assert!(recovered.document.blocks.is_empty());
    assert_eq!(
        recovered.doc_xml,
        "<od-doc version=\"1\"><p id=\"p1\">unclosed tag"
    );

    // 3. Explicit user-initiated local image ingestion helper
    let ok_uri = read_local_image_data_uri(&secret_png, Some(&dir))
        .expect("valid PNG inside workspace should succeed");
    assert!(ok_uri.starts_with("data:image/png;base64,"));
    // Reject UNC
    assert!(read_local_image_data_uri(Path::new(r"\\host\share\x.png"), Some(&dir)).is_err());
    // Reject non-image text renamed to .png
    let fake_png = dir.join("fake.png");
    fs::write(&fake_png, b"not actually a png").unwrap();
    assert!(read_local_image_data_uri(&fake_png, Some(&dir)).is_err());
    // Reject workspace escape
    let sub_ws = dir.join("subws");
    fs::create_dir_all(&sub_ws).unwrap();
    assert!(read_local_image_data_uri(&secret_png, Some(&sub_ws)).is_err());
}

#[test]
fn test_od_write_enforces_read_side_total_single_and_entry_count_limits_without_modifying_disk() {
    let tmp_dir = TempTestDir::new("onedoc_od_write_limits");
    let dir = tmp_dir.path();
    let style = sample_gbt9704_style();

    // 1. Near-64MiB valid .od package: adding prose pushes total (assets + doc.xml + json) > 64 MiB
    //    MUST fail write AND leave original disk bytes untouched!
    let od_total_path = dir.join("near_64m.od");
    let asset_size = (16 * 1024 * 1024) - (64 * 1024); // 4 * (16 MiB - 64 KiB) = 64 MiB - 256 KiB
    let mut fallback_near_limit: BTreeMap<String, String> = BTreeMap::new();
    let mut near_blocks = vec![DocBlock::Paragraph {
        artwork: None,
        id: "p1".to_string(),
        layout_ref: None,
        runs: vec![TextRun::plain("初始短正文")],
        indent: None,
        align: None,
    }];
    for idx in 0..4u8 {
        let mut png_bytes = vec![0u8; asset_size];
        png_bytes[0..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png_bytes[8] = idx;
        let key = format!("assets/near_{idx}.png");
        fallback_near_limit.insert(key.clone(), STANDARD.encode(&png_bytes));
        near_blocks.push(DocBlock::Image {
            id: format!("img-{idx}"),
            src: key,
            alt: None,
            caption: None,
            width_mm: Some(50.0),
            layout: None,
            align: None,
        });
    }
    let near_doc = DocDocument {
        id: "doc-near-64m".to_string(),
        title: "接近 64MB 上限测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: near_blocks,
    };
    write_od_file_with_source(
        &od_total_path,
        &near_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        None,
        Some(&fallback_near_limit),
    )
    .expect("package slightly below 64 MiB total must write cleanly");
    let _reopened_ok =
        read_od_file(&od_total_path).expect("package slightly below 64 MiB must reopen cleanly");
    let original_total_bytes = fs::read(&od_total_path).unwrap();

    // Add 300 KiB of prose: assets alone stay < 64 MiB, but total zip_entries > 64 MiB
    let mut overflow_doc = near_doc.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut overflow_doc.blocks[0] {
        *runs = vec![TextRun::plain("A".repeat(300 * 1024))];
    }
    let err_total = write_od_file_with_source(
        &od_total_path,
        &overflow_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_total_path),
        None,
    )
    .expect_err("write exceeding 64 MiB total uncompressed size must fail");
    assert!(
        err_total.contains("64MB"),
        "expected 64MB limit error, got: {err_total}"
    );
    assert_eq!(
        fs::read(&od_total_path).unwrap(),
        original_total_bytes,
        "failed total-size write must leave existing .od bytes untouched"
    );

    // Also test external-delete + fallback_assets + prose overflow does NOT create an unreadable file
    fs::remove_file(&od_total_path).unwrap();
    let err_recover_overflow = write_od_file_with_source(
        &od_total_path,
        &overflow_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_total_path),
        Some(&fallback_near_limit),
    )
    .expect_err("recovery write exceeding 64 MiB total must fail");
    assert!(err_recover_overflow.contains("64MB"));
    assert!(
        !od_total_path.exists(),
        "failed recovery write must not create unreadable .od on disk"
    );

    // 2. Single entry > 20 MiB (doc.xml > 20 MiB) -> MUST fail & leave existing file untouched
    let od_single_path = dir.join("single_20m.od");
    let small_doc = simple_para_doc(
        "doc-single-limit",
        "单条目限制",
        &style.id,
        "2026-11-29T00:00:00Z",
        "原始内容",
    );
    write_od_file(
        &od_single_path,
        &small_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect("initial write for single-entry test");
    let original_single_bytes = fs::read(&od_single_path).unwrap();

    let mut huge_xml_doc = small_doc.clone();
    huge_xml_doc.blocks = vec![DocBlock::Paragraph {
        artwork: None,
        id: "p-huge".to_string(),
        layout_ref: None,
        runs: vec![TextRun::plain("X".repeat((20 * 1024 * 1024) + 1024))],
        indent: None,
        align: None,
    }];
    let err_single = write_od_file(
        &od_single_path,
        &huge_xml_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect_err("single doc.xml entry > 20 MiB must be rejected");
    assert!(
        err_single.contains("20MB"),
        "expected 20MB limit error, got: {err_single}"
    );
    assert_eq!(
        fs::read(&od_single_path).unwrap(),
        original_single_bytes,
        "failed 20MB write must leave existing .od bytes untouched"
    );

    // 3. Entry count > 1024 (1021 assets + 4 core entries = 1025) -> MUST fail & leave existing file untouched
    let od_count_path = dir.join("entries_1024.od");
    write_od_file(
        &od_count_path,
        &small_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect("initial write for entry-count test");
    let original_count_bytes = fs::read(&od_count_path).unwrap();

    let mut many_fallback: BTreeMap<String, String> = BTreeMap::new();
    let mut many_blocks = Vec::with_capacity(1021);
    for idx in 0..1021usize {
        let key = format!("assets/item_{idx:04}.png");
        many_fallback.insert(key.clone(), TINY_PNG_B64.to_string());
        many_blocks.push(DocBlock::Image {
            id: format!("img-{idx}"),
            src: key,
            alt: None,
            caption: None,
            width_mm: Some(20.0),
            layout: None,
            align: None,
        });
    }
    let many_entries_doc = DocDocument {
        id: "doc-count-limit".to_string(),
        title: "条目数量限制".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: many_blocks,
    };
    let err_count = write_od_file_with_source(
        &od_count_path,
        &many_entries_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_count_path),
        Some(&many_fallback),
    )
    .expect_err("archive exceeding 1024 entries must be rejected");
    assert!(
        err_count.contains("1024"),
        "expected 1024 entry limit error, got: {err_count}"
    );
    assert_eq!(
        fs::read(&od_count_path).unwrap(),
        original_count_bytes,
        "failed entry-count write must leave existing .od bytes untouched"
    );
}
