use super::*;
use crate::models::{
    DocBlock, DotxMetadata, DotxRoleMap, DotxTemplateEntry, StyleProfile, TemplateSkeleton,
    TemplateSnippet, TextRun,
};
use crate::test_support::TempTestDir;
use std::fs;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn sample_style() -> StyleProfile {
    serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap()
}

fn make_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cur = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, bytes) in files {
            w.start_file(*name, opts).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap();
    }
    cur.into_inner()
}

fn read_zip_str(bytes: &[u8], name: &str) -> Option<String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut f = zip.by_name(name).ok()?;
    let mut out = String::new();
    f.read_to_string(&mut out).unwrap();
    Some(out)
}

fn zip_entry_names(bytes: &[u8]) -> Vec<String> {
    let zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..zip.len())
        .filter_map(|i| zip.name_for_index(i).map(str::to_string))
        .collect()
}

fn build_sample_dotx(
    template_id: &str,
    prefix_text: &str,
    skeleton: Option<TemplateSkeleton>,
    snippets: Option<Vec<TemplateSnippet>>,
) -> (Vec<u8>, DotxTemplateEntry) {
    let doc_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>{prefix_text}</w:t></w:r></w:p><w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>示例正文</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sectPr/></w:body></w:document>"
    );
    let styles_xml = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style></w:styles>";
    let raw = make_zip(&[
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/styles.xml", styles_xml),
    ]);
    let shell = sanitize_dotx_bytes(&raw).unwrap();
    let hash = compute_shell_hash(&shell);
    let mut profile = sample_style();
    profile.id = template_id.to_string();
    let meta = DotxMetadata {
        template_id: template_id.to_string(),
        shell_hash: hash,
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile,
        role_map: DotxRoleMap {
            body: Some("Normal".to_string()),
            ..Default::default()
        },
        fonts: vec!["宋体".to_string()],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: Some(shell.fields.clone()),
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton,
        snippets,
    };
    let clean = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let entry = read_dotx_entry_from_bytes(&clean).unwrap();
    (clean, entry)
}

#[test]
fn test_pin_load_and_prune_max_32_snapshots() {
    let dir = TempTestDir::new("onedoc_pin_prune");
    let tpl_dir = dir.path();
    let mut hashes = Vec::new();
    for i in 0..35 {
        let (bytes, entry) =
            build_sample_dotx("tpl-pin-prune", &format!("公文红头版本-{i}"), None, None);
        pin_dotx_snapshot(tpl_dir, &entry.id, &entry.shell_hash, &bytes).unwrap();
        hashes.push(entry.shell_hash);
        std::thread::sleep(std::time::Duration::from_millis(5));
    }

    let pinned_dir = tpl_dir.join(PINNED_DIR_NAME);
    let count = fs::read_dir(&pinned_dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("dotx"))
        .count();
    assert_eq!(count, MAX_PINNED_SNAPSHOTS);

    let newest_hash = hashes.last().unwrap();
    assert!(
        load_pinned_dotx_snapshot(tpl_dir, "tpl-pin-prune", newest_hash)
            .unwrap()
            .is_some()
    );
}

#[test]
fn test_resolve_native_shell_pinned_priority_and_fail_fast_on_mismatch() {
    let dir = TempTestDir::new("onedoc_pin_priority");
    let tpl_dir = dir.path();

    let (v1_bytes, v1_entry) = build_sample_dotx("tpl-pin-1", "旧版红头V1", None, None);
    let (v2_bytes, v2_entry) = build_sample_dotx("tpl-pin-1", "新版红头V2", None, None);
    assert_ne!(v1_entry.shell_hash, v2_entry.shell_hash);

    // Library has already been upgraded to V2 while doc is pinned to V1.
    save_dotx_template(tpl_dir, "tpl-pin-1", &v2_bytes).unwrap();

    // Priority 1: Embedded .od V1 wins over library V2!
    let resolved_od = resolve_native_shell_bytes_pinned(
        Some(tpl_dir),
        "tpl-pin-1",
        Some("tpl-pin-1"),
        Some(&v1_entry.shell_hash),
        || Ok(Some(v1_bytes.clone())),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        read_dotx_entry_from_bytes(&resolved_od).unwrap().shell_hash,
        v1_entry.shell_hash
    );

    // Without embedded .od and without _pinned V1, library V2 mismatch MUST fail fast!
    let mismatch_err = resolve_native_shell_bytes_pinned(
        Some(tpl_dir),
        "tpl-pin-1",
        Some("tpl-pin-1"),
        Some(&v1_entry.shell_hash),
        || Ok(None),
    )
    .unwrap_err();
    assert_eq!(mismatch_err, PINNED_HASH_MISMATCH_ERR);

    // Priority 2: Once V1 is pinned in _pinned/, doc without embedded .od resolves V1 safely.
    pin_dotx_snapshot(tpl_dir, "tpl-pin-1", &v1_entry.shell_hash, &v1_bytes).unwrap();
    let resolved_pinned = resolve_native_shell_bytes_pinned(
        Some(tpl_dir),
        "tpl-pin-1",
        Some("tpl-pin-1"),
        Some(&v1_entry.shell_hash),
        || Ok(None),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        read_dotx_entry_from_bytes(&resolved_pinned)
            .unwrap()
            .shell_hash,
        v1_entry.shell_hash
    );

    // Opt-out empty nativeTemplateId returns None immediately.
    let opt_out = resolve_native_shell_bytes_pinned(
        Some(tpl_dir),
        "tpl-pin-1",
        Some(""),
        Some(&v1_entry.shell_hash),
        || Ok(Some(v1_bytes)),
    )
    .unwrap();
    assert!(opt_out.is_none());
}

#[test]
fn test_single_custom_xml_skeleton_snippets_roundtrip_and_image_rejection() {
    let skeleton = TemplateSkeleton {
        version: 1,
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "请示标题".to_string(),
            },
            DocBlock::Table {
                id: "tb1".to_string(),
                caption: None,
                headers: vec!["项目".to_string(), "金额".to_string()],
                rows: vec![vec!["A".to_string(), "100".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
        ],
    };
    let snippets = vec![TemplateSnippet {
        id: "snip-sign".to_string(),
        title: "审批意见表".to_string(),
        description: Some("标准审批".to_string()),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("同意按计划实施。")],
            indent: None,
            align: None,
        }],
    }];

    let (clean, entry) = build_sample_dotx(
        "tpl-payload",
        "红头",
        Some(skeleton.clone()),
        Some(snippets.clone()),
    );
    assert_eq!(entry.skeleton.as_ref(), Some(&skeleton));
    assert_eq!(entry.snippets.as_ref(), Some(&snippets));

    // Strictly single managed customXml/item1.xml, no skeleton.xml / snippets/*.xml
    let names = zip_entry_names(&clean);
    let custom_xml_items: Vec<&String> = names
        .iter()
        .filter(|n| {
            let l = n.to_ascii_lowercase();
            l.starts_with("customxml/item") && !l.contains("itemprops") && l.ends_with(".xml")
        })
        .collect();
    assert_eq!(custom_xml_items, vec!["customXml/item1.xml"]);
    assert!(!names
        .iter()
        .any(|n| n.contains("skeleton.xml") || n.contains("snippets/")));
    let item1 = read_zip_str(&clean, "customXml/item1.xml").unwrap();
    assert!(item1.contains("<skeletonJson>"));
    assert!(item1.contains("<snippetsJson>"));

    // Image block in skeleton or snippet is rejected cleanly
    let img_block = DocBlock::Image {
        id: "img1".to_string(),
        src: "assets/logo.png".to_string(),
        alt: None,
        caption: None,
        width_mm: None,
        align: None,
    };
    let err_skel = validate_template_payload(
        Some(&TemplateSkeleton {
            version: 1,
            blocks: vec![img_block.clone()],
        }),
        None,
    )
    .unwrap_err();
    assert!(err_skel.contains("图片区块"));

    let err_snip = validate_template_payload(
        None,
        Some(&[TemplateSnippet {
            id: "s-img".to_string(),
            title: "带图片段".to_string(),
            description: None,
            blocks: vec![img_block],
        }]),
    )
    .unwrap_err();
    assert!(err_snip.contains("图片区块"));

    // Exceeding snippet count limit (65 > 64) rejected
    let many_snips: Vec<TemplateSnippet> = (0..65)
        .map(|i| TemplateSnippet {
            id: format!("s-{i}"),
            title: format!("片段 {i}"),
            description: None,
            blocks: vec![],
        })
        .collect();
    assert!(validate_template_snippets(&many_snips).is_err());

    // Single snippet > 256 KiB rejected
    let huge_snip = TemplateSnippet {
        id: "s-huge".to_string(),
        title: "超长片段".to_string(),
        description: None,
        blocks: vec![DocBlock::Paragraph {
            id: "ph".to_string(),
            runs: vec![TextRun::plain("x".repeat(270 * 1024))],
            indent: None,
            align: None,
        }],
    };
    assert!(validate_template_snippets(&[huge_snip]).is_err());
}

#[test]
fn test_edit_copy_conversion_and_office_lock_detection() {
    let dir = TempTestDir::new("onedoc_edit_copy");
    let (dotx_bytes, _) = build_sample_dotx("tpl-edit-copy", "公文前置区 {{doc_no}}", None, None);
    let docx_bytes = build_editable_docx_from_dotx(&dotx_bytes).unwrap();
    let ct = read_zip_str(&docx_bytes, "[Content_Types].xml").unwrap();
    assert!(ct.contains("wordprocessingml.document.main+xml"));
    assert!(!ct.contains("wordprocessingml.template.main+xml"));
    assert!(read_zip_str(&docx_bytes, "customXml/item1.xml").is_some());
    assert!(read_zip_str(&docx_bytes, "docProps/custom.xml").is_some());

    let copy_path = dir.path().join("corp-template.docx");
    fs::write(&copy_path, &docx_bytes).unwrap();
    let (read_bytes, sha, _) = check_office_lock_and_read_copy(&copy_path).unwrap();
    assert_eq!(read_bytes, docx_bytes);
    assert_eq!(sha.len(), 64);

    // Exact Office ~$<name> lock file blocks read
    let exact_lock = dir.path().join("~$corp-template.docx");
    fs::write(&exact_lock, b"Word lock").unwrap();
    let err_exact = check_office_lock_and_read_copy(&copy_path).unwrap_err();
    assert!(err_exact.contains("占用") || err_exact.contains("关闭"));
    fs::remove_file(&exact_lock).unwrap();

    // Word truncated ~$<tail> lock file blocks read
    let trunc_lock = dir.path().join("~$rp-template.docx");
    fs::write(&trunc_lock, b"Word trunc lock").unwrap();
    let err_trunc = check_office_lock_and_read_copy(&copy_path).unwrap_err();
    assert!(err_trunc.contains("占用") || err_trunc.contains("关闭"));
    fs::remove_file(&trunc_lock).unwrap();

    assert!(check_office_lock_and_read_copy(&copy_path).is_ok());
}

#[test]
fn test_scan_custom_xml_strict_rejects_oversized_extension_on_read() {
    use super::xml_meta::scan_custom_xml_strict;
    use crate::common::zip_guard::SafeZipEntry;

    let mut oversized =
        br#"<?xml version="1.0" encoding="UTF-8"?><onedocTemplate xmlns="urn:onedoc:template:v2">"#
            .to_vec();
    oversized.resize(2 * 1024 * 1024 + 128, b' ');
    oversized.extend_from_slice(b"</onedocTemplate>");

    let entries = vec![SafeZipEntry {
        name: "customXml/item1.xml".to_string(),
        is_dir: false,
        compression: zip::CompressionMethod::Deflated,
        bytes: oversized,
    }];
    let err = scan_custom_xml_strict(&entries).unwrap_err();
    assert!(err.contains("上限") || err.contains("customXml"));
}
