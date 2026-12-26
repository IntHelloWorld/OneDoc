use super::fs_ops::build_tree_with_metadata;
use super::search::MAX_PLAIN_TEXT_SEARCH_BYTES;
use super::*;
use crate::docx_compiler::compile_docx_to_file;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document as PdfDoc, Object, Stream};
use std::fs;
use std::io::Read;
use zip::ZipArchive;

#[test]
fn test_sample_workspace_smoke_and_docx_zip() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_smoke");
    let tmp = tmp_dir.path();
    let dir_str = tmp.to_string_lossy().to_string();

    create_sample_workspace(&dir_str).expect("create_sample_workspace failed");
    let tree = scan_workspace(&dir_str).expect("scan_workspace failed");
    assert_eq!(tree.len(), 4);
    assert!(tree
        .iter()
        .any(|n| n.name == "01_项目建设方案.od" && n.kind == "od"));

    let od_path = tmp.join("01_项目建设方案.od");
    assert!(od_path.is_file());
    let od_meta = read_workspace_file(&od_path.to_string_lossy()).expect("read od meta");
    assert_eq!(od_meta.kind, "od");
    assert!(od_meta.content.is_empty());
    let od_pkg = crate::od_format::read_od_file(&od_path).expect("read_od_file failed");
    assert!(!od_pkg.template_snapshot.numbering.enabled);
    assert!(od_pkg.document.blocks.iter().any(|b| matches!(
        b,
        DocBlock::Heading { num_prefix: Some(p), .. } if p == "1. "
    )));

    let docx_path = tmp.join("02_公文排版范文_GBT9704.docx");
    assert!(docx_path.exists());
    let file = fs::File::open(&docx_path).expect("open docx");
    let mut zip = ZipArchive::new(file).expect("valid zip");
    for entry in [
        "[Content_Types].xml",
        "word/document.xml",
        "word/styles.xml",
        "word/numbering.xml",
        "word/header1.xml",
        "word/footer1.xml",
    ] {
        let mut zf = zip.by_name(entry).expect(entry);
        let mut xml = String::new();
        zf.read_to_string(&mut xml).expect("read xml");
        assert!(!xml.is_empty());
    }
}

#[test]
fn workspace_references_exclude_studio_proofs_from_direct_reads_and_search() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let app = config["identifier"].as_str().unwrap();
    assert!(rules::should_ignore(app));
    let dir = TempTestDir::new("onedoc_reference_visibility");
    let root = dir.path();
    let marker = "PrivateProofSentinel";
    let ordinary = root.join("render-cache").join("ordinary.txt");
    fs::create_dir_all(ordinary.parent().unwrap()).unwrap();
    fs::write(&ordinary, "PublicReference").unwrap();
    assert_eq!(
        fs::read_to_string(reference_path(ordinary.to_str().unwrap()).unwrap()).unwrap(),
        "PublicReference"
    );
    for name in [
        "private.odtpl",
        "library.dotx",
        "com.onedoc.desktop/studio-sessions/id/normalized-source.docx",
        "COM.ONEDOC.DESKTOP/render-cache/page.meta.json",
        "com.onedoc.desktop/render-cache/tmp/onedoc_rs_in_123.docx",
        "com.onedoc.desktop/render-cache/legacy-docx/private.docx",
        "com.onedoc.desktop/template-edits/source.docx",
        "onedoc_render_cache/print.pdf",
        "onedoc_rs_out_123.pdf",
        "onedoc_rw_doc_123/print.docx",
        "onedoc_rw_lo_123/source.docx",
        "onedoc_rw_conv_123/legacy.doc",
        "onedoc_word_pdf_123/source.docx",
        "onedoc_lo_123/export_source.docx",
        "onedoc_browser_pdf_123/profile/history.json",
    ] {
        let file = root.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, marker).unwrap();
        assert!(reference_path(file.to_str().unwrap()).is_err(), "{name}");
    }
    let source = root.join(app).join("studio-sessions/id");
    let disguised_root = source.to_str().unwrap();
    assert!(scan_workspace(disguised_root).is_err());
    assert!(search_workspace(disguised_root, marker, None, None).is_err());
    let root = root.to_str().unwrap();
    let tree = scan_workspace(root).unwrap();
    assert_eq!(tree.len(), 1);
    assert_eq!(tree[0].children.as_ref().unwrap()[0].name, "ordinary.txt");
    assert!(search_workspace(root, marker, None, None)
        .unwrap()
        .is_empty());
    assert_eq!(
        search_workspace(root, "PublicReference", None, None)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn isolated_desktop_identifier_does_not_expose_generated_references() {
    let dir = TempTestDir::new("onedoc_isolated_desktop");
    let root = dir.path().join("alternate.application");
    let key = "a".repeat(64);
    for path in [
        format!("render-cache/{key}.pdf"),
        format!("render-cache/{key}.meta.json"),
        "render-cache/tmp/staging.docx".into(),
        "render-cache/legacy-docx/legacy.docx".into(),
        "template-edits/tpl-edit-abc123.docx".into(),
        "studio-sessions/custom-id/normalized-source.docx".into(),
    ] {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "PrivateProofSentinel").unwrap();
        assert!(reference_path(file.to_str().unwrap()).is_err());
    }
    let folder = root.join("render-cache");
    let alias = folder.join("other").join("..").join(format!("{key}.pdf"));
    fs::create_dir(folder.join("other")).unwrap();
    assert!(!rules::private_path(&alias));
    assert!(reference_path(alias.to_str().unwrap()).is_err());
    fs::write(folder.join("notes.txt"), "public").unwrap();
    let files = scan_workspace(folder.to_str().unwrap()).unwrap();
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].name, "other");
    assert_eq!(files[1].name, "notes.txt");
    assert!(
        search_workspace(root.to_str().unwrap(), "PrivateProofSentinel", None, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn test_json_treated_as_txt_and_lockfiles_ignored() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_json_txt_test");
    let tmp = tmp_dir.path();

    fs::write(tmp.join("legacy.onedoc.json"), r#"{"title":"旧格式"}"#).unwrap();
    fs::write(tmp.join("config.json"), r#"{"ok":true}"#).unwrap();
    fs::write(tmp.join("package-lock.json"), "{}").unwrap();
    fs::write(tmp.join("pnpm-lock.yaml"), "lockfileVersion: 9").unwrap();
    fs::write(tmp.join("yarn.lock"), "# yarn").unwrap();

    let tree = scan_workspace(&tmp.to_string_lossy()).expect("scan_workspace failed");
    let names: Vec<(&str, &str)> = tree
        .iter()
        .map(|n| (n.name.as_str(), n.kind.as_str()))
        .collect();
    assert_eq!(
        names,
        vec![("config.json", "txt"), ("legacy.onedoc.json", "txt")]
    );

    let file = read_workspace_file(&tmp.join("legacy.onedoc.json").to_string_lossy())
        .expect("read_workspace_file failed");
    assert_eq!(file.kind, "txt");
    assert_eq!(file.content, r#"{"title":"旧格式"}"#);
}

#[test]
fn test_read_workspace_file_rejects_missing_docx_and_od() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_missing_file_test");
    let tmp = tmp_dir.path();

    let missing_docx = tmp.join("missing.docx");
    let missing_od = tmp.join("missing.od");

    assert!(read_workspace_file(&missing_docx.to_string_lossy()).is_err());
    assert!(read_workspace_file(&missing_od.to_string_lossy()).is_err());
}

#[test]
fn test_scan_workspace_classifies_missing_root_and_non_dir() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_err_kind_test");
    let missing = tmp_dir.path().join("does_not_exist");
    let missing_err = scan_workspace(&missing.to_string_lossy()).unwrap_err();
    assert!(
        missing_err.starts_with("[WORKSPACE_NOT_FOUND]"),
        "expected [WORKSPACE_NOT_FOUND], got: {missing_err}"
    );

    let file_path = tmp_dir.path().join("plain.txt");
    fs::write(&file_path, "hello").unwrap();
    let file_err = scan_workspace(&file_path.to_string_lossy()).unwrap_err();
    assert!(
        file_err.starts_with("[NOT_A_DIRECTORY]"),
        "expected [NOT_A_DIRECTORY] for non-dir, got: {file_err}"
    );
}

#[test]
fn test_build_tree_propagates_non_not_found_metadata_errors_and_skips_vanished_entries() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_meta_err_test");
    let root = tmp_dir.path();
    let ok_file = root.join("keep.md");
    let target_file = root.join("trouble.md");
    fs::write(&ok_file, "# ok").unwrap();
    fs::write(&target_file, "# trouble").unwrap();

    // 1. Concurrent deletion (NotFound) of a child entry is safely skipped
    let tree_after_vanish = build_tree_with_metadata(root, root, 0, &|p| {
        if p == target_file {
            Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "vanished during scan",
            ))
        } else {
            fs::metadata(p)
        }
    })
    .expect("vanished child entry must not fail whole scan");
    assert_eq!(tree_after_vanish.len(), 1);
    assert_eq!(tree_after_vanish[0].name, "keep.md");

    // 2. PermissionDenied on child entry MUST fail scan instead of returning partial snapshot
    let perm_err = build_tree_with_metadata(root, root, 0, &|p| {
        if p == target_file {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "access denied",
            ))
        } else {
            fs::metadata(p)
        }
    })
    .expect_err("permission denied during metadata read must fail scan");
    assert!(
        perm_err.starts_with("[PERMISSION_DENIED]"),
        "expected [PERMISSION_DENIED], got: {perm_err}"
    );

    // 3. Generic IO error on child entry MUST fail scan with [IO_ERROR]
    let io_err = build_tree_with_metadata(root, root, 0, &|p| {
        if p == target_file {
            Err(std::io::Error::other("sharing violation (os error 32)"))
        } else {
            fs::metadata(p)
        }
    })
    .expect_err("generic IO error during metadata read must fail scan");
    assert!(
        io_err.starts_with("[IO_ERROR]"),
        "expected [IO_ERROR], got: {io_err}"
    );
}

#[test]
fn test_write_text_file_create_new_is_exclusive_and_never_overwrites() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_create_new_test");
    let target = tmp_dir.path().join("exclusive.md");
    let target_str = target.to_string_lossy().to_string();

    // 1. Fresh exclusive creation succeeds
    write_text_file_with_options(&target_str, "# Original Content", true)
        .expect("fresh create_new text write should succeed");
    assert_eq!(fs::read_to_string(&target).unwrap(), "# Original Content");

    // 2. Second exclusive creation on the same path MUST fail with [ALREADY_EXISTS]
    //    and leave existing bytes untouched
    let err = write_text_file_with_options(&target_str, "# Overwritten!", true)
        .expect_err("create_new must reject existing file");
    assert!(
        err.starts_with("[ALREADY_EXISTS]"),
        "expected [ALREADY_EXISTS], got: {err}"
    );
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "# Original Content",
        "rejected create_new must not alter existing file"
    );

    // 3. Normal overwrite (create_new = false) still works
    write_text_file_with_options(&target_str, "# Updated Content", false)
        .expect("overwrite write should succeed");
    assert_eq!(fs::read_to_string(&target).unwrap(), "# Updated Content");

    // 4. Concurrent exclusive creations on a brand-new file: exactly 1 succeeds, others get [ALREADY_EXISTS]
    let race_path = tmp_dir
        .path()
        .join("race.txt")
        .to_string_lossy()
        .to_string();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
    let mut handles = Vec::new();
    for idx in 0..4 {
        let p = race_path.clone();
        let b = std::sync::Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            b.wait();
            write_text_file_with_options(&p, &format!("winner-{idx}"), true)
        }));
    }
    let results: Vec<Result<(), String>> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let ok_count = results.iter().filter(|r| r.is_ok()).count();
    let exists_count = results
        .iter()
        .filter(|r| matches!(r, Err(e) if e.starts_with("[ALREADY_EXISTS]")))
        .count();
    assert_eq!(ok_count, 1, "exactly one thread may win exclusive creation");
    assert_eq!(
        exists_count, 3,
        "other threads must receive [ALREADY_EXISTS]"
    );
    let leftover_tmp = fs::read_dir(tmp_dir.path())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(
        leftover_tmp, 0,
        "atomic exclusive text create must leave zero temporary staging files"
    );
}

#[test]
fn test_g7_build_tree_truncates_beyond_depth_6() {
    let tmp_dir = TempTestDir::new("onedoc_g7_depth_test");
    let root = tmp_dir.path();

    // Build chain: root (depth 0) / d0 (1) / d1 (2) / d2 (3) / d3 (4) / d4 (5) / d5 (6) / d6 (7 -> truncated) / d7 (8)
    let mut cur = root.to_path_buf();
    fs::write(cur.join("f0.md"), "# d0").unwrap();
    for level in 0..8 {
        cur = cur.join(format!("d{level}"));
        fs::create_dir_all(&cur).unwrap();
        fs::write(cur.join(format!("f{}.md", level + 1)), "# file").unwrap();
    }

    let tree = scan_workspace(&root.to_string_lossy()).expect("scan_workspace failed");
    let mut nodes = tree.as_slice();
    for level in 0..7 {
        let expected_file = format!("f{level}.md");
        assert!(
            nodes.iter().any(|n| !n.is_dir && n.name == expected_file),
            "depth {level} must include {expected_file}"
        );
        let dir_name = format!("d{level}");
        let dir_node = nodes
            .iter()
            .find(|n| n.is_dir && n.name == dir_name)
            .unwrap_or_else(|| panic!("depth {level} must include directory {dir_name}"));
        nodes = dir_node
            .children
            .as_deref()
            .expect("dir node must have children vec");
    }

    // At depth 7 (children of d6), build_tree returns Ok(Vec::new()) because depth > 6
    assert!(
        nodes.is_empty(),
        "build_tree must truncate entries beyond depth 6, found: {:?}",
        nodes.iter().map(|n| &n.name).collect::<Vec<_>>()
    );
}

#[test]
fn test_search_workspace_across_supported_types_and_ignores_excluded() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_search_test");
    let dir = tmp_dir.path();
    fs::create_dir_all(dir.join(".git")).unwrap();
    fs::create_dir_all(dir.join("node_modules")).unwrap();
    fs::create_dir_all(dir.join("docs")).unwrap();

    // Ignored & excluded files that contain the keyword
    fs::write(dir.join(".git/config"), "QuantumTarget ignored").unwrap();
    fs::write(dir.join("node_modules/pkg.txt"), "QuantumTarget ignored").unwrap();
    fs::write(dir.join("package-lock.json"), "QuantumTarget ignored").unwrap();
    fs::write(dir.join("budget.xlsx"), "QuantumTarget excluded").unwrap();
    fs::write(dir.join("table.csv"), "QuantumTarget excluded").unwrap();

    // Oversized > 2MB .json/.txt files must be skipped
    let mut oversized = "QuantumTarget ".to_string();
    oversized.push_str(&"x".repeat((MAX_PLAIN_TEXT_SEARCH_BYTES as usize) + 1024));
    fs::write(dir.join("huge.json"), &oversized).unwrap();

    // Supported .md, .txt, and .json (including legacy .onedoc.json as plain txt)
    fs::write(
        dir.join("notes.md"),
        "# 调研记录\n这里包含 QuantumTarget 与 quantumtarget 两次命中\n",
    )
    .unwrap();
    fs::write(
        dir.join("docs/ref.txt"),
        "第二行参考资料\nQuantumTarget 指标说明\n",
    )
    .unwrap();

    // .onedoc.json and .json indexed as plain text (kind == "txt")
    let onedoc = DocDocument {
        id: "d1".to_string(),
        title: "技术方案".to_string(),
        style_profile_id: "gov-gbt9704".to_string(),
        fields: None,
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("核心模块实现了 QuantumTarget 调度器。")],
            indent: None,
            align: None,
        }],
    };
    fs::write(
        dir.join("plan.onedoc.json"),
        serde_json::to_string_pretty(&onedoc).unwrap(),
    )
    .unwrap();
    fs::write(dir.join("config.json"), "{\"target\":\"QuantumTarget\"}\n").unwrap();

    // Supported .docx & .od
    let style = sample_gbt9704_style();
    crate::od_format::write_od_file(
        &dir.join("proposal.od"),
        &onedoc,
        &style,
        &std::collections::BTreeMap::new(),
        Some(dir),
    )
    .unwrap();
    compile_docx_to_file(&onedoc, &style, &dir.join("spec.docx").to_string_lossy()).unwrap();

    // Supported .pdf
    let mut pdf = PdfDoc::with_version("1.5");
    let pages_id = pdf.new_object_id();
    let font_id = pdf.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Courier",
    });
    let resources_id = pdf.add_object(dictionary! {
        "Font" => dictionary! { "F1" => font_id },
    });
    let content = Content {
        operations: vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), 12.into()]),
            Operation::new("Td", vec![50.into(), 700.into()]),
            Operation::new(
                "Tj",
                vec![Object::string_literal("PDF QuantumTarget reference")],
            ),
            Operation::new("ET", vec![]),
        ],
    };
    let content_id = pdf.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
    let page_id = pdf.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "Contents" => content_id,
    });
    pdf.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        }),
    );
    let catalog_id = pdf.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    pdf.trailer.set("Root", catalog_id);
    pdf.save(dir.join("report.pdf")).unwrap();

    let dir_str = dir.to_string_lossy().to_string();
    let hits = search_workspace(&dir_str, "QuantumTarget", None, Some(false)).unwrap();
    let kinds: Vec<&str> = hits.iter().map(|h| h.kind.as_str()).collect();
    assert!(kinds.contains(&"md"));
    assert!(kinds.contains(&"txt"));
    assert!(kinds.contains(&"od"));
    assert!(!kinds.contains(&"onedoc"));
    assert!(kinds.contains(&"docx"));
    assert!(kinds.contains(&"pdf"));
    let json_hit = hits
        .iter()
        .find(|h| h.name == "plan.onedoc.json")
        .expect("legacy .onedoc.json should still be searchable as txt");
    assert_eq!(json_hit.kind, "txt");
    let cfg_hit = hits
        .iter()
        .find(|h| h.name == "config.json")
        .expect("regular .json should be searchable as txt");
    assert_eq!(cfg_hit.kind, "txt");
    assert!(hits.iter().all(|h| {
        !h.relative_path.contains(".git")
            && !h.relative_path.contains("node_modules")
            && h.name != "package-lock.json"
            && h.name != "huge.json"
            && !h.relative_path.ends_with(".xlsx")
            && !h.relative_path.ends_with(".csv")
    }));

    let md_hit = hits.iter().find(|h| h.kind == "md").unwrap();
    assert_eq!(md_hit.line_number, 2);
    assert_eq!(md_hit.match_count, 2);

    let cs_hits = search_workspace(&dir_str, "QuantumTarget", None, Some(true)).unwrap();
    let cs_md = cs_hits.iter().find(|h| h.kind == "md").unwrap();
    assert_eq!(cs_md.match_count, 1);
}

#[test]
fn test_legacy_doc_recognized_as_docx_kind_and_searchable_when_zip_disguised() {
    let tmp_dir = TempTestDir::new("onedoc_workspace_doc_ext");
    let dir = tmp_dir.path();
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "d-doc".to_string(),
        title: "历史文档测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("LegacyDocSearchToken in disguised doc.")],
            indent: None,
            align: None,
        }],
    };
    let zip_doc = dir.join("zip_disguised.DOC");
    compile_docx_to_file(&doc, &style, &zip_doc.to_string_lossy()).unwrap();
    let ole2_doc = dir.join("legacy_binary.doc");
    fs::write(&ole2_doc, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).unwrap();

    let tree = scan_workspace(&dir.to_string_lossy()).expect("scan_workspace failed");
    assert_eq!(tree.len(), 2);
    assert!(tree.iter().all(|n| !n.is_dir && n.kind == "docx"));

    let meta = read_workspace_file(&ole2_doc.to_string_lossy()).expect("read_workspace_file .doc");
    assert_eq!(meta.kind, "docx");
    assert!(meta.content.is_empty());

    let hits = search_workspace(&dir.to_string_lossy(), "LegacyDocSearchToken", None, None)
        .expect("search_workspace with .doc files should not fail");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].name, "zip_disguised.DOC");
    assert_eq!(hits[0].kind, "docx");
}
