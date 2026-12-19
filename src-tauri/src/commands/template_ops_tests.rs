use super::*;
use crate::models::{DocBlock, TextRun};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn write_minimal_source_dotx(templates_dir: &Path, name_override: &str) -> DotxTemplateEntry {
    let ct = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let doc = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>红头文件 {{doc_no}}</w:t></w:r></w:p><w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:sdtContent></w:sdt><w:sectPr/></w:body></w:document>";
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style></w:styles>";
    let mut cur = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (k, v) in [
            ("[Content_Types].xml", ct.as_bytes()),
            ("_rels/.rels", rels.as_bytes()),
            ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
            ("word/document.xml", doc.as_bytes()),
            ("word/styles.xml", styles.as_bytes()),
        ] {
            w.start_file(k, opts).unwrap();
            w.write_all(v).unwrap();
        }
        w.finish().unwrap();
    }
    let (clean, entry) = docx_inspector::import_or_refresh_dotx_package(
        &cur.into_inner(),
        &preset_gov_gbt9704(),
        name_override,
        Some(templates_dir),
        None,
        Some(name_override),
    )
    .unwrap();
    template_pkg::save_dotx_template(templates_dir, &entry.id, &clean).unwrap();
    template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean).unwrap();
    entry
}

fn rewrite_docx_file(path: &Path, mut transform: impl FnMut(&str, Vec<u8>) -> Option<Vec<u8>>) {
    let raw = fs::read(path).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(raw)).unwrap();
    let mut entries = Vec::new();
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        if let Some(next) = transform(&name, buf) {
            entries.push((name, next));
        }
    }
    let mut out = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut out);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, buf) in entries {
            w.start_file(name, opts).unwrap();
            w.write_all(&buf).unwrap();
        }
        w.finish().unwrap();
    }
    fs::write(path, out.into_inner()).unwrap();
}

#[test]
fn test_edit_copy_reload_cancel_and_commit_transaction() {
    let dir = TempTestDir::new("onedoc_tpl_ops_tx");
    let templates_dir = dir.path().join("templates");
    let edit_dir = dir.path().join("template-edits");
    let mgr = TemplateEditSessionManager::default();

    let base_entry = write_minimal_source_dotx(&templates_dir, "事务母版");
    let orig_lib_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();

    // 1. Export edit copy (without external launch)
    let session = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_entry.id,
        None,
        Some(&base_entry.shell_hash),
        false,
    )
    .unwrap();
    let copy_path = PathBuf::from(&session.edit_copy_path);
    assert!(copy_path.is_file());

    // 2. Reload immediately before saving changes -> fail fast
    assert!(reload_dotx_edit_copy_inner(&templates_dir, &mgr, &session.session_id, None).is_err());

    // 3.WPS stripping customXml fails fast and keeps library untouched
    rewrite_docx_file(&copy_path, |name, buf| {
        if name.to_ascii_lowercase().starts_with("customxml/") {
            None
        } else {
            Some(buf)
        }
    });
    assert!(reload_dotx_edit_copy_inner(&templates_dir, &mgr, &session.session_id, None).is_err());
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
        orig_lib_bytes
    );

    // 4. Cancel removes temp file & leaves library untouched
    assert!(cancel_dotx_edit_copy_inner(&mgr, &session.session_id).unwrap());
    assert!(!copy_path.exists());

    // 5. Full commit transaction
    let session2 = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_entry.id,
        None,
        Some(&base_entry.shell_hash),
        false,
    )
    .unwrap();
    let copy_path2 = PathBuf::from(&session2.edit_copy_path);
    rewrite_docx_file(&copy_path2, |name, buf| {
        if name == "word/document.xml" {
            Some(
                String::from_utf8(buf)
                    .unwrap()
                    .replace(
                        "红头文件 {{doc_no}}",
                        "正式升级红头 {{doc_no}} {{extra_no}}",
                    )
                    .into_bytes(),
            )
        } else {
            Some(buf)
        }
    });

    let mut doc_fields = HashMap::new();
    doc_fields.insert("doc_no".to_string(), "发字〔2026〕8号".to_string());
    let diff = reload_dotx_edit_copy_inner(
        &templates_dir,
        &mgr,
        &session2.session_id,
        Some(&doc_fields),
    )
    .unwrap();
    assert!(diff.prefix_changed);
    assert_eq!(diff.field_diff.added.len(), 1);
    // Staging only: library MUST still equal orig_lib_bytes before commit
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
        orig_lib_bytes
    );

    // Stale expected_base_shell_hash rejected
    assert!(commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &session2.session_id,
        &diff.candidate_token,
        "0000000000000000",
        None,
        true,
    )
    .is_err());

    // Wrong candidate_token rejected
    assert!(commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &session2.session_id,
        "cand-wrong",
        &session2.base_shell_hash,
        None,
        true,
    )
    .is_err());

    // Valid commit updates library + pins BOTH old and new hashes
    let committed = commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &session2.session_id,
        &diff.candidate_token,
        &session2.base_shell_hash,
        session2.base_template_revision.as_deref(),
        true,
    )
    .unwrap();
    assert!(!copy_path2.exists());
    assert_ne!(committed.shell_hash, base_entry.shell_hash);
    assert!(template_pkg::load_pinned_dotx_snapshot(
        &templates_dir,
        &base_entry.id,
        &base_entry.shell_hash
    )
    .unwrap()
    .is_some());
    assert!(template_pkg::load_pinned_dotx_snapshot(
        &templates_dir,
        &committed.id,
        &committed.shell_hash
    )
    .unwrap()
    .is_some());
}

#[test]
fn test_update_payload_and_save_document_as_dotx_template_strips_values() {
    let dir = TempTestDir::new("onedoc_tpl_payload_save_as");
    let templates_dir = dir.path().join("templates");
    let base_entry = write_minimal_source_dotx(&templates_dir, "基础模板");

    let skel = TemplateSkeleton {
        version: 1,
        blocks: vec![DocBlock::Heading {
            id: "h-skel-1".to_string(),
            level: 1,
            text: "通用汇报模板".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        }],
    };
    let snips = vec![TemplateSnippet {
        id: "sn-1".to_string(),
        title: "标准落款".to_string(),
        description: None,
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p-1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("特此报告。")],
            indent: None,
            align: None,
        }],
    }];

    let updated = update_dotx_template_payload_inner(
        &templates_dir,
        &base_entry.id,
        Some(skel.clone()),
        false,
        Some(snips.clone()),
        false,
        base_entry.template_revision.as_deref(),
    )
    .unwrap();
    assert_eq!(updated.skeleton, Some(skel));
    assert_eq!(updated.snippets, Some(snips));

    // Built-in document save-as-template mints new tpl-* and rejects images
    let mut prof = preset_gov_gbt9704();
    prof.id = "builtin_gov_official".to_string();
    let img_req = SaveAsTemplateRequest {
        name: "含图报错模板".to_string(),
        description: None,
        category: "custom".to_string(),
        style_profile: prof.clone(),
        source_od_path: None,
        source_native_template_id: None,
        source_native_shell_hash: None,
        include_skeleton_blocks: Some(vec![DocBlock::Image {
            id: "i1".to_string(),
            src: "assets/secret.png".to_string(),
            alt: None,
            caption: None,
            width_mm: None,
            layout: None,
            align: None,
        }]),
        include_snippets: None,
    };
    assert!(save_document_as_dotx_template_inner(&templates_dir, img_req).is_err());

    // Bound .od save-as-template keeps structure-only shell and strips customer field values
    let od_path = dir.path().join("client.od");
    let mut doc = crate::models::DocDocument {
        id: "doc-c1".to_string(),
        title: "机密合同".to_string(),
        style_profile_id: base_entry.id.clone(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "cp1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("绝密客户商业金额 999999 元")],
            indent: None,
            align: None,
        }],
        fields: Some({
            let mut m = std::collections::BTreeMap::new();
            m.insert("doc_no".to_string(), "绝密合同号-CLIENT-888".to_string());
            m
        }),
        updated_at: "2026-12-06T00:00:00Z".to_string(),
    };
    doc.title = "机密客户文档".to_string();
    let lib_dotx_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    od_format::write_od_file_with_template(
        &od_path,
        &doc,
        &base_entry.profile,
        &Default::default(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&lib_dotx_bytes),
    )
    .unwrap();

    let saved_tpl = save_document_as_dotx_template_inner(
        &templates_dir,
        SaveAsTemplateRequest {
            name: "另存企业红头".to_string(),
            description: Some("复用壳体".to_string()),
            category: "gov".to_string(),
            style_profile: base_entry.profile,
            source_od_path: Some(od_path.to_string_lossy().to_string()),
            source_native_template_id: Some(base_entry.id.clone()),
            source_native_shell_hash: Some(base_entry.shell_hash.clone()),
            include_skeleton_blocks: Some(vec![DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "一、总体情况".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            }]),
            include_snippets: None,
        },
    )
    .unwrap();
    assert!(saved_tpl.id.starts_with("tpl-"));
    assert_ne!(saved_tpl.id, base_entry.id);
    let saved_dotx_bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved_tpl.id)
        .unwrap()
        .unwrap();
    let mut saved_zip = ZipArchive::new(Cursor::new(&saved_dotx_bytes)).unwrap();
    for i in 0..saved_zip.len() {
        let mut f = saved_zip.by_index(i).unwrap();
        let mut text = String::new();
        let _ = f.read_to_string(&mut text);
        assert!(!text.contains("CLIENT-888"));
        assert!(!text.contains("999999"));
    }
}

#[test]
fn test_concurrent_metadata_cas_conflict_and_pin_fail_fast_protect_library() {
    let dir = TempTestDir::new("onedoc_tpl_cas_pin_guard");
    let templates_dir = dir.path().join("templates");
    let edit_dir = dir.path().join("template-edits");
    let mgr = TemplateEditSessionManager::default();

    let base_entry = write_minimal_source_dotx(&templates_dir, "并发CAS母版");
    let base_rev = base_entry.template_revision.clone().unwrap();

    // 1. Two concurrent sessions start on the exact same V1 snapshot.
    let s1 = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_entry.id,
        None,
        Some(&base_entry.shell_hash),
        false,
    )
    .unwrap();
    let s2 = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_entry.id,
        None,
        Some(&base_entry.shell_hash),
        false,
    )
    .unwrap();

    // Both perform metadata-only changes (same shellHash, different customXml payload).
    for (copy_path_str, tag) in [
        (&s1.edit_copy_path, "AlphaMeta"),
        (&s2.edit_copy_path, "BetaMeta"),
    ] {
        rewrite_docx_file(Path::new(copy_path_str), |name, buf| {
            if name == "customXml/item1.xml" {
                Some(
                    String::from_utf8(buf)
                        .unwrap()
                        .replace("并发CAS母版", &format!("并发CAS母版-{tag}"))
                        .into_bytes(),
                )
            } else {
                Some(buf)
            }
        });
    }

    let d1 = reload_dotx_edit_copy_inner(&templates_dir, &mgr, &s1.session_id, None).unwrap();
    let d2 = reload_dotx_edit_copy_inner(&templates_dir, &mgr, &s2.session_id, None).unwrap();
    assert_eq!(d1.candidate_shell_hash, base_entry.shell_hash);
    assert_eq!(d2.candidate_shell_hash, base_entry.shell_hash);
    assert_ne!(d1.candidate_template_revision, Some(base_rev.clone()));

    // First commit succeeds and updates library on disk.
    let committed1 = commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &s1.session_id,
        &d1.candidate_token,
        &s1.base_shell_hash,
        s1.base_template_revision.as_deref(),
        true,
    )
    .unwrap();
    let lib_after_s1 = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    assert_eq!(committed1.shell_hash, base_entry.shell_hash);

    // Second commit with same shellHash MUST fail with [TEMPLATE_CAS_CONFLICT] and leave disk untouched.
    let cas_err = commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &s2.session_id,
        &d2.candidate_token,
        &s2.base_shell_hash,
        s2.base_template_revision.as_deref(),
        true,
    )
    .unwrap_err();
    assert!(
        cas_err.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE),
        "expected CAS conflict, got: {cas_err}"
    );
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
        lib_after_s1
    );

    // Stale expected_revision on update_dotx_template_payload_inner is also rejected.
    let payload_cas_err = update_dotx_template_payload_inner(
        &templates_dir,
        &base_entry.id,
        Some(TemplateSkeleton {
            version: 1,
            blocks: vec![DocBlock::Heading {
                id: "h-cas".to_string(),
                level: 1,
                text: "冲突章节".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            }],
        }),
        false,
        None,
        false,
        Some(&base_rev),
    )
    .unwrap_err();
    assert!(payload_cas_err.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
            .unwrap()
            .unwrap(),
        lib_after_s1
    );

    // 2. pin_dotx_snapshot failure (regular file at templates_dir/_pinned) fails fast without
    // overwriting library <id>.dotx.
    let dir2 = TempTestDir::new("onedoc_tpl_pin_fail_fast");
    let tpl_dir2 = dir2.path().join("templates");
    let edit_dir2 = dir2.path().join("edits");
    let mgr2 = TemplateEditSessionManager::default();
    let entry2 = write_minimal_source_dotx(&tpl_dir2, "PinFailFast");
    let orig_bytes = template_pkg::load_dotx_bytes(&tpl_dir2, &entry2.id)
        .unwrap()
        .unwrap();
    let sess = export_dotx_edit_copy_inner(
        &tpl_dir2,
        &edit_dir2,
        &mgr2,
        &entry2.id,
        None,
        Some(&entry2.shell_hash),
        false,
    )
    .unwrap();
    rewrite_docx_file(Path::new(&sess.edit_copy_path), |name, buf| {
        if name == "word/document.xml" {
            Some(
                String::from_utf8(buf)
                    .unwrap()
                    .replace("红头文件 {{doc_no}}", "新红头 {{doc_no}}")
                    .into_bytes(),
            )
        } else {
            Some(buf)
        }
    });
    let diff = reload_dotx_edit_copy_inner(&tpl_dir2, &mgr2, &sess.session_id, None).unwrap();

    // Sabotage _pinned directory by replacing it with a regular file.
    fs::remove_dir_all(tpl_dir2.join(template_pkg::PINNED_DIR_NAME)).unwrap();
    fs::write(tpl_dir2.join(template_pkg::PINNED_DIR_NAME), b"blocker").unwrap();

    assert!(commit_dotx_upgrade_inner(
        &tpl_dir2,
        &mgr2,
        &sess.session_id,
        &diff.candidate_token,
        &sess.base_shell_hash,
        sess.base_template_revision.as_deref(),
        true,
    )
    .is_err());
    assert_eq!(
        template_pkg::load_dotx_bytes(&tpl_dir2, &entry2.id)
            .unwrap()
            .unwrap(),
        orig_bytes
    );
}

#[test]
fn save_document_as_dotx_template_bakes_modified_styles_and_page_setup() {
    let dir = TempTestDir::new("save_as_dotx_bakes_styles");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let base_entry = write_minimal_source_dotx(&templates_dir, "另存烘焙基底");
    let mut modified_profile = base_entry.profile.clone();
    modified_profile.typography.body.font_zh = "宋体".to_string();
    modified_profile.typography.body.size_pt = 13.0;
    modified_profile.page.margin_top_mm = 31.0;
    modified_profile.page.margin_left_mm = 34.0;

    let saved = save_document_as_dotx_template_inner(
        &templates_dir,
        SaveAsTemplateRequest {
            name: "另存含样式烘焙".to_string(),
            description: Some("验证另存烘焙持久化".to_string()),
            category: "custom".to_string(),
            style_profile: modified_profile,
            source_od_path: None,
            source_native_template_id: Some(base_entry.id.clone()),
            source_native_shell_hash: Some(base_entry.shell_hash.clone()),
            include_skeleton_blocks: None,
            include_snippets: None,
        },
    )
    .unwrap();

    let reloaded_bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved.id)
        .unwrap()
        .unwrap();
    let shell = template_pkg::sanitize_dotx_bytes(&reloaded_bytes).unwrap();
    let inspected = docx_inspector::inspect_sanitized_dotx_shell(
        &shell,
        &crate::style_store::presets::preset_modern_report(),
        "fallback",
    )
    .unwrap();

    assert_eq!(inspected.profile.typography.body.font_zh, "宋体");
    assert!((inspected.profile.typography.body.size_pt - 13.0).abs() < 0.25);
    assert!((inspected.profile.page.margin_top_mm - 31.0).abs() < 0.5);
    assert!((inspected.profile.page.margin_left_mm - 34.0).abs() < 0.5);

    let read_entry = template_pkg::read_dotx_entry_from_bytes(&reloaded_bytes).unwrap();
    assert_eq!(read_entry.shell_refreshed, None);
    let (_, refreshed) = docx_inspector::import_or_refresh_dotx_package(
        &reloaded_bytes,
        &crate::style_store::presets::preset_modern_report(),
        &saved.name,
        Some(&templates_dir),
        None,
        Some(&saved.name),
    )
    .unwrap();
    assert_eq!(refreshed.shell_refreshed, None);
}

#[test]
fn test_edit_copy_reload_three_category_field_diff_and_zero_side_effect_cancel() {
    let dir = TempTestDir::new("onedoc_tpl_ops_3cat_cancel");
    let templates_dir = dir.path().join("templates");
    let edit_dir = dir.path().join("template-edits");
    let mgr = TemplateEditSessionManager::default();

    let base_entry = write_minimal_source_dotx(&templates_dir, "三分类差分母版");
    let first_session = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_entry.id,
        None,
        Some(&base_entry.shell_hash),
        false,
    )
    .unwrap();
    rewrite_docx_file(Path::new(&first_session.edit_copy_path), |name, bytes| {
        if name == "word/document.xml" {
            let xml = String::from_utf8(bytes).unwrap();
            let next = xml.replace(
                "红头文件 {{doc_no}}",
                "红头文件 {{doc_no}}</w:t></w:r></w:p><w:p><w:r><w:t>机关：{{org}}</w:t></w:r></w:p><w:p><w:r><w:t>签发：{{signer}}",
            );
            Some(next.into_bytes())
        } else {
            Some(bytes)
        }
    });
    let base_diff =
        reload_dotx_edit_copy_inner(&templates_dir, &mgr, &first_session.session_id, None).unwrap();
    let base_multi = commit_dotx_upgrade_inner(
        &templates_dir,
        &mgr,
        &first_session.session_id,
        &base_diff.candidate_token,
        &first_session.base_shell_hash,
        first_session.base_template_revision.as_deref(),
        true,
    )
    .unwrap();
    let orig_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_multi.id)
        .unwrap()
        .unwrap();

    let edit_session = export_dotx_edit_copy_inner(
        &templates_dir,
        &edit_dir,
        &mgr,
        &base_multi.id,
        None,
        Some(&base_multi.shell_hash),
        false,
    )
    .unwrap();
    let copy_path = PathBuf::from(&edit_session.edit_copy_path);
    assert!(copy_path.is_file());

    rewrite_docx_file(&copy_path, |name, bytes| {
        if name == "word/document.xml" {
            let xml = String::from_utf8(bytes).unwrap();
            let next = xml
                .replace("机关：{{org}}", "新拟稿部门：{{org}} 专班")
                .replace(
                    "签发：{{signer}}",
                    "签发：已手填定稿</w:t></w:r></w:p><w:p><w:r><w:t>追加 {{added_note}}",
                );
            Some(next.into_bytes())
        } else {
            Some(bytes)
        }
    });

    let mut filled = std::collections::HashMap::new();
    filled.insert("signer".to_string(), "王主任".to_string());
    let diff = reload_dotx_edit_copy_inner(
        &templates_dir,
        &mgr,
        &edit_session.session_id,
        Some(&filled),
    )
    .unwrap();

    let field_diff = diff
        .fixed_zone_field_diff
        .expect("reload diff should include 3-category fixed_zone_field_diff");
    assert_eq!(
        field_diff
            .matched
            .iter()
            .map(|i| i.key.as_str())
            .collect::<Vec<_>>(),
        vec!["doc_no"]
    );
    assert_eq!(
        field_diff
            .needs_relocation
            .iter()
            .map(|i| i.key.as_str())
            .collect::<Vec<_>>(),
        vec!["org"]
    );
    assert_eq!(
        field_diff
            .invalidated
            .iter()
            .map(|i| i.key.as_str())
            .collect::<Vec<_>>(),
        vec!["signer"]
    );
    assert!(field_diff.invalidated[0].affected_filled);
    assert_eq!(field_diff.added_keys, vec!["added_note"]);

    // Reload inspection alone MUST NOT mutate on-disk saved .dotx
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_multi.id)
            .unwrap()
            .unwrap(),
        orig_bytes
    );

    // Explicit cancel MUST clean edit copy & keep disk .dotx byte-for-byte identical
    cancel_dotx_edit_copy_inner(&mgr, &edit_session.session_id).unwrap();
    assert!(!copy_path.exists());
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &base_multi.id)
            .unwrap()
            .unwrap(),
        orig_bytes
    );
}
