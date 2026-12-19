use super::*;
use crate::docx_compiler;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn make_test_zip(entries: &[(&str, &[u8])], method: CompressionMethod) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(method);
        for (name, bytes) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn test_list_dotx_templates_ignores_legacy_ods_without_deleting() {
    let tmp = TempTestDir::new("onedoc_cmd_dotx_no_ods");
    let styles_dir = tmp.path().join("styles");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&styles_dir).unwrap();
    fs::create_dir_all(&templates_dir).unwrap();

    let ods_file = styles_dir.join("custom-ods-1.ods");
    let ods_payload =
        br#"{"format":"onedoc-style","schemaVersion":1,"profile":{"id":"custom-ods-1"}}"#;
    fs::write(&ods_file, ods_payload).unwrap();

    let listed = list_dotx_templates_inner(&templates_dir).unwrap();
    assert!(listed.is_empty());
    assert!(!templates_dir.join("custom-ods-1.dotx").exists());
    // Strictly never delete or modify pre-existing .ods files on disk
    assert!(ods_file.is_file());
    assert_eq!(fs::read(&ods_file).unwrap(), ods_payload);
}

#[tokio::test]
async fn test_import_dotx_template_odtpl_strict_guards_and_builtin_remap() {
    let tmp = TempTestDir::new("onedoc_cmd_import_odtpl");
    let templates_dir = tmp.path().join("templates");
    let manager = crate::render_service::RenderServiceManager::default();

    // 1. Oversized .odtpl (> 8 MiB) rejected
    let huge_odtpl = tmp.path().join("huge.odtpl");
    let mut huge_bytes = vec![0x50, 0x4B, 0x03, 0x04];
    huge_bytes.resize((template_pkg::MAX_DOTX_ARCHIVE_BYTES as usize) + 64, b'A');
    fs::write(&huge_odtpl, &huge_bytes).unwrap();
    let huge_err = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &huge_odtpl.to_string_lossy(),
        None,
    )
    .await
    .unwrap_err();
    assert!(huge_err.contains("8 MiB"));

    // 2. Encrypted OLE2 renamed to .odtpl -> [ENCRYPTED_DOCX]
    let enc_odtpl = tmp.path().join("locked.odtpl");
    fs::write(&enc_odtpl, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).unwrap();
    let enc_err =
        import_dotx_template_inner(&manager, &templates_dir, &enc_odtpl.to_string_lossy(), None)
            .await
            .unwrap_err();
    assert!(enc_err.contains("[ENCRYPTED_DOCX]"));

    // 3. Non-ZIP file (e.g. .ods JSON renamed to .odtpl) -> invalid .odtpl
    let json_odtpl = tmp.path().join("legacy.odtpl");
    fs::write(&json_odtpl, br#"{"format":"onedoc-style"}"#).unwrap();
    assert!(import_dotx_template_inner(
        &manager,
        &templates_dir,
        &json_odtpl.to_string_lossy(),
        None,
    )
    .await
    .is_err());

    // 4. Plain .docx renamed to .odtpl rejected with guidance to Word template creation
    let doc = crate::models::DocDocument {
        id: "doc-plain".to_string(),
        title: "Plain".to_string(),
        style_profile_id: preset_gov_gbt9704().id,
        fields: None,
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: Vec::new(),
    };
    let plain_docx_bytes = docx_compiler::compile_docx_bytes(&doc, &preset_gov_gbt9704()).unwrap();
    let disguised_odtpl = tmp.path().join("plain.odtpl");
    fs::write(&disguised_odtpl, &plain_docx_bytes).unwrap();
    let plain_err = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &disguised_odtpl.to_string_lossy(),
        None,
    )
    .await
    .unwrap_err();
    assert!(plain_err.contains("从 Word 制作模板"));

    // 5. Hash-drifted .odtpl rejected with [ODTPL_HASH_DRIFT] without silent install
    let seed = docx_compiler::build_builtin_shell_seed(&preset_gov_gbt9704()).unwrap();
    let builtin_odtpl =
        template_pkg::build_builtin_dotx_from_parts(seed, "builtin_preset", None).unwrap();
    let mut arc = ZipArchive::new(Cursor::new(&builtin_odtpl)).unwrap();
    let mut drifted_items: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..arc.len() {
        let mut f = arc.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        if name == "word/styles.xml" {
            buf = String::from_utf8(buf)
                .unwrap()
                .replace("Normal", "NormalTampered")
                .into_bytes();
        }
        drifted_items.push((name, buf));
    }
    let drifted_refs: Vec<(&str, &[u8])> = drifted_items
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let drifted_path = tmp.path().join("drifted.odtpl");
    fs::write(
        &drifted_path,
        make_test_zip(&drifted_refs, CompressionMethod::Deflated),
    )
    .unwrap();
    let drift_err = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &drifted_path.to_string_lossy(),
        None,
    )
    .await
    .unwrap_err();
    assert!(drift_err.contains("[ODTPL_HASH_DRIFT]"));
    assert!(!templates_dir.join("gov-gbt9704.dotx").exists());

    // 6. Valid built-in .odtpl imports cleanly and remaps built-in ID to fresh tpl-<8hex>
    let valid_builtin_path = tmp.path().join("gov-preset.odtpl");
    fs::write(&valid_builtin_path, &builtin_odtpl).unwrap();
    let imported = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &valid_builtin_path.to_string_lossy(),
        None,
    )
    .await
    .expect("valid built-in .odtpl should import with remapped ID");
    assert!(imported.id.starts_with("tpl-"));
    assert_eq!(imported.profile.id, imported.id);
    assert_ne!(imported.id, "gov-gbt9704");
    assert!(!templates_dir.join("gov-gbt9704.dotx").exists());
    assert!(templates_dir
        .join(format!("{}.dotx", imported.id))
        .is_file());
    assert!(template_pkg::load_pinned_dotx_snapshot(
        &templates_dir,
        &imported.id,
        &imported.shell_hash
    )
    .unwrap()
    .is_some());

    // 7. Valid custom .odtpl keeps its custom ID, and list_dotx_templates_inner lists both
    let mut custom_profile = preset_gov_gbt9704();
    custom_profile.id = "tpl-custom-keep".to_string();
    custom_profile.name = "自定义规范模板".to_string();
    let custom_seed = docx_compiler::build_builtin_shell_seed(&custom_profile).unwrap();
    let custom_odtpl =
        template_pkg::build_builtin_dotx_from_parts(custom_seed, "external_dotx", None).unwrap();
    let custom_path = tmp.path().join("custom.odtpl");
    fs::write(&custom_path, &custom_odtpl).unwrap();
    let imported_custom = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &custom_path.to_string_lossy(),
        None,
    )
    .await
    .expect("valid custom .odtpl should import cleanly");
    assert_eq!(imported_custom.id, "tpl-custom-keep");
    assert_eq!(list_dotx_templates_inner(&templates_dir).unwrap().len(), 2);

    // 8. Invalid StyleProfile inside .odtpl (e.g. body size_pt = 0) rejected
    let mut bad_profile = preset_gov_gbt9704();
    bad_profile.id = "tpl-bad-prof".to_string();
    bad_profile.typography.body.size_pt = 0.0;
    let bad_seed = docx_compiler::build_builtin_shell_seed(&bad_profile).unwrap();
    let bad_odtpl =
        template_pkg::build_builtin_dotx_from_parts(bad_seed, "external_dotx", None).unwrap();
    let bad_path = tmp.path().join("bad_profile.odtpl");
    fs::write(&bad_path, &bad_odtpl).unwrap();
    assert!(import_dotx_template_inner(
        &manager,
        &templates_dir,
        &bad_path.to_string_lossy(),
        None,
    )
    .await
    .is_err());

    // 9. Small-on-disk .odtpl ZIP bomb (> 8 MiB uncompressed) rejected
    let bomb_odtpl_path = tmp.path().join("bomb.odtpl");
    let bomb_zeros = vec![0u8; 9 * 1024 * 1024];
    fs::write(
        &bomb_odtpl_path,
        make_test_zip(
            &[("word/media/bomb.bin", &bomb_zeros)],
            CompressionMethod::Deflated,
        ),
    )
    .unwrap();
    assert!(import_dotx_template_inner(
        &manager,
        &templates_dir,
        &bomb_odtpl_path.to_string_lossy(),
        None,
    )
    .await
    .is_err());
}

#[tokio::test]
async fn test_import_dotx_template_word_source_budgets_zip_doc_and_heavy_body_media() {
    let tmp = TempTestDir::new("onedoc_cmd_import_doc");
    let templates_dir = tmp.path().join("templates");
    let manager = crate::render_service::RenderServiceManager::default();

    // 1. Oversized raw .docx (> 32 MiB) must be blocked before reading/converting.
    let huge_docx = tmp.path().join("huge.docx");
    let mut huge_bytes = vec![0x50, 0x4B, 0x03, 0x04];
    huge_bytes.resize(
        (template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES as usize) + 64,
        b'A',
    );
    fs::write(&huge_docx, &huge_bytes).unwrap();
    let huge_err =
        import_dotx_template_inner(&manager, &templates_dir, &huge_docx.to_string_lossy(), None)
            .await
            .unwrap_err();
    assert!(huge_err.contains("32 MiB"));

    // 2. Small-on-disk ZIP bombs (> 64 MiB uncompressed and > 512 entries) rejected
    let chunk_17mib = vec![0u8; 17 * 1024 * 1024];
    let bomb_docx = tmp.path().join("bomb_size.docx");
    let min_doc = br#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr/></w:body></w:document>"#;
    let min_styles = br#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;
    fs::write(
        &bomb_docx,
        make_test_zip(
            &[
                ("word/document.xml", min_doc),
                ("word/styles.xml", min_styles),
                ("word/media/z1.bin", &chunk_17mib),
                ("word/media/z2.bin", &chunk_17mib),
                ("word/media/z3.bin", &chunk_17mib),
                ("word/media/z4.bin", &chunk_17mib),
            ],
            CompressionMethod::Deflated,
        ),
    )
    .unwrap();
    assert!(import_dotx_template_inner(
        &manager,
        &templates_dir,
        &bomb_docx.to_string_lossy(),
        None,
    )
    .await
    .is_err());

    let mut many_entries: Vec<(String, Vec<u8>)> = vec![
        ("word/document.xml".to_string(), min_doc.to_vec()),
        ("word/styles.xml".to_string(), min_styles.to_vec()),
    ];
    for i in 0..template_pkg::MAX_TEMPLATE_SOURCE_ENTRIES {
        many_entries.push((format!("word/extra_{i}.xml"), b"<x/>".to_vec()));
    }
    let many_refs: Vec<(&str, &[u8])> = many_entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let bomb_count_docx = tmp.path().join("bomb_count.docx");
    fs::write(
        &bomb_count_docx,
        make_test_zip(&many_refs, CompressionMethod::Deflated),
    )
    .unwrap();
    assert!(import_dotx_template_inner(
        &manager,
        &templates_dir,
        &bomb_count_docx.to_string_lossy(),
        None,
    )
    .await
    .is_err());

    // 3. Encrypted .docx (OLE2 magic) must still fail fast as [ENCRYPTED_DOCX].
    let enc_docx = tmp.path().join("locked.docx");
    fs::write(&enc_docx, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).unwrap();
    let enc_err =
        import_dotx_template_inner(&manager, &templates_dir, &enc_docx.to_string_lossy(), None)
            .await
            .unwrap_err();
    assert!(enc_err.contains("[ENCRYPTED_DOCX]"));

    // 4. ZIP-disguised .doc passes through zero-Office, preserves original stem, and saves .dotx.
    let zip_doc = tmp.path().join("高校报告模板.doc");
    let doc = crate::models::DocDocument {
        id: "doc-zip-tpl".to_string(),
        title: "高校模板".to_string(),
        style_profile_id: preset_gov_gbt9704().id,
        fields: None,
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: vec![crate::models::DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![crate::models::TextRun::plain("模板正文")],
            align: None,
            indent: None,
        }],
    };
    let compiled = docx_compiler::compile_docx_bytes(&doc, &preset_gov_gbt9704()).unwrap();
    fs::write(&zip_doc, compiled).unwrap();

    let entry =
        import_dotx_template_inner(&manager, &templates_dir, &zip_doc.to_string_lossy(), None)
            .await
            .expect("ZIP-disguised .doc template import should succeed");
    assert_eq!(entry.name, "高校报告模板");
    assert!(templates_dir.join(format!("{}.dotx", entry.id)).is_file());
    assert!(
        template_pkg::load_pinned_dotx_snapshot(&templates_dir, &entry.id, &entry.shell_hash)
            .unwrap()
            .is_some()
    );

    // 5. 16 MiB raw .docx with unreferenced body media strips down to <= 8 MiB and imports cleanly
    let mut png_8mib =
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"
            .to_vec();
    png_8mib.resize(8 * 1024 * 1024, 0x5Au8);
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body1.png"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body2.png"/></Relationships>"#;
    let heavy_docx = tmp.path().join("重图源文件.docx");
    fs::write(
        &heavy_docx,
        make_test_zip(
            &[
                ("word/document.xml", min_doc),
                ("word/styles.xml", min_styles),
                ("word/_rels/document.xml.rels", rels),
                ("word/media/body1.png", &png_8mib),
                ("word/media/body2.png", &png_8mib),
            ],
            CompressionMethod::Stored,
        ),
    )
    .unwrap();
    let heavy_entry = import_dotx_template_inner(
        &manager,
        &templates_dir,
        &heavy_docx.to_string_lossy(),
        None,
    )
    .await
    .expect("16 MiB raw .docx with strippable body media should import cleanly");
    let saved_len = fs::metadata(templates_dir.join(format!("{}.dotx", heavy_entry.id)))
        .unwrap()
        .len();
    assert!(saved_len <= template_pkg::MAX_DOTX_ARCHIVE_BYTES);
}

#[test]
fn test_list_dotx_is_read_only_and_write_mode_respects_pinning() {
    let tmp = TempTestDir::new("onedoc_cmd_style_pin_ro");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let p1 = preset_gov_gbt9704();
    let seed = docx_compiler::build_builtin_shell_seed(&p1).unwrap();
    let bytes_v1 =
        template_pkg::build_builtin_dotx_from_parts(seed, "external_dotx", None).unwrap();
    let entry_v1 = template_pkg::read_dotx_entry_from_bytes(&bytes_v1).unwrap();
    let dotx_path = templates_dir.join(format!("{}.dotx", entry_v1.id));
    fs::write(&dotx_path, &bytes_v1).unwrap();

    let mut p2 = p1.clone();
    p2.typography.body.size_pt = 18.0;
    let seed2 = docx_compiler::build_builtin_shell_seed(&p2).unwrap();
    let bytes_v2 =
        template_pkg::build_builtin_dotx_from_parts(seed2, "external_dotx", None).unwrap();
    let entry_v2 = template_pkg::read_dotx_entry_from_bytes(&bytes_v2).unwrap();
    assert_ne!(entry_v1.shell_hash, entry_v2.shell_hash);

    let od_path = tmp.path().join("doc.od");
    let doc = crate::models::DocDocument {
        id: "doc-ro".to_string(),
        title: "T".to_string(),
        style_profile_id: entry_v1.id.clone(),
        blocks: Vec::new(),
        fields: None,
        updated_at: "2026-12-06T00:00:00Z".to_string(),
    };
    od_format::write_od_file_with_template(
        &od_path,
        &doc,
        &p1,
        &Default::default(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&bytes_v1),
    )
    .unwrap();

    fs::write(&dotx_path, &bytes_v2).unwrap();
    let before_disk = fs::read(&dotx_path).unwrap();
    let listed = list_dotx_templates_inner(&templates_dir).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(fs::read(&dotx_path).unwrap(), before_disk);

    let mode_keep = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        &entry_v1.id,
        Some(&entry_v1.id),
        Some(&entry_v1.shell_hash),
        None,
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(mode_keep, OwnedOdDotxWrite::InheritExisting));

    let mode_upgrade = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        &entry_v1.id,
        Some(&entry_v1.id),
        Some(&entry_v2.shell_hash),
        None,
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(mode_upgrade, OwnedOdDotxWrite::Embed(ref b) if b == &bytes_v2));

    let mode_clear = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        "classic",
        Some(""),
        None,
        None,
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(mode_clear, OwnedOdDotxWrite::Clear));
}

#[test]
fn test_pure_role_map_upgrade_embeds_and_numbering_mode_enforces_cas() {
    let tmp = TempTestDir::new("onedoc_cmd_rolemap_rev_cas");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let mut p1 = preset_gov_gbt9704();
    p1.id = "tpl-role-cas".to_string();
    let seed = docx_compiler::build_builtin_shell_seed(&p1).unwrap();
    let bytes_v1 = template_pkg::build_builtin_dotx_from_parts(
        seed,
        "external_dotx",
        Some(crate::models::DoubleNumberingReport {
            has_native_heading_numbering: true,
            affected_roles: Vec::new(),
            recommended_choice: "suppress".to_string(),
            summary: "test".to_string(),
            ..Default::default()
        }),
    )
    .unwrap();
    let entry_v1 = template_pkg::read_dotx_entry_from_bytes(&bytes_v1).unwrap();
    let rev_v1 = entry_v1.template_revision.clone().unwrap();

    // Pure role_map change: shell_hash stays identical, template_revision changes!
    let shell = template_pkg::sanitize_dotx_bytes(&bytes_v1).unwrap();
    let mut meta_v2 = shell.existing_meta.clone().unwrap();
    meta_v2.role_map.quote = Some("QuoteRoleCustom".to_string());
    let bytes_v2 = template_pkg::write_sanitized_dotx_bytes(&shell, &meta_v2).unwrap();
    let entry_v2 = template_pkg::read_dotx_entry_from_bytes(&bytes_v2).unwrap();
    let rev_v2 = entry_v2.template_revision.clone().unwrap();
    assert_eq!(entry_v1.shell_hash, entry_v2.shell_hash);
    assert_ne!(rev_v1, rev_v2);

    // Embed V1 into doc.od and put V2 into library.
    let od_path = tmp.path().join("doc.od");
    let doc = crate::models::DocDocument {
        id: "doc-role".to_string(),
        title: "RoleMap".to_string(),
        style_profile_id: entry_v1.id.clone(),
        blocks: Vec::new(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
    };
    od_format::write_od_file_with_template(
        &od_path,
        &doc,
        &p1,
        &Default::default(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&bytes_v1),
    )
    .unwrap();

    template_pkg::save_dotx_template(&templates_dir, &entry_v2.id, &bytes_v2).unwrap();

    // Matching V1 revision inherits existing embedded template.
    let keep = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        &entry_v1.id,
        Some(&entry_v1.id),
        Some(&entry_v1.shell_hash),
        Some(&rev_v1),
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(keep, OwnedOdDotxWrite::InheritExisting));

    // Upgraded V2 revision (with identical shell_hash!) MUST embed V2 from library.
    let embed_lib = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        &entry_v1.id,
        Some(&entry_v1.id),
        Some(&entry_v2.shell_hash),
        Some(&rev_v2),
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(embed_lib, OwnedOdDotxWrite::Embed(ref b) if b == &bytes_v2));

    // Also resolves V2 when V2 exists ONLY in _pinned/rev/ (while library holds V1).
    template_pkg::pin_dotx_snapshot(
        &templates_dir,
        &entry_v2.id,
        &entry_v2.shell_hash,
        &bytes_v2,
    )
    .unwrap();
    template_pkg::save_dotx_template(&templates_dir, &entry_v1.id, &bytes_v1).unwrap();
    let embed_pinned_rev = resolve_od_dotx_write_mode(
        Some(&templates_dir),
        &entry_v1.id,
        Some(&entry_v1.id),
        Some(&entry_v2.shell_hash),
        Some(&rev_v2),
        None,
        Some(&od_path),
        None,
        false,
    )
    .unwrap();
    assert!(matches!(embed_pinned_rev, OwnedOdDotxWrite::Embed(ref b) if b == &bytes_v2));

    // update_dotx_heading_numbering_mode_inner updates mode and rejects stale revision CAS.
    let updated_mode = update_dotx_heading_numbering_mode_inner(
        &templates_dir,
        &entry_v1.id,
        "native",
        Some(&rev_v1),
    )
    .unwrap();
    assert_eq!(updated_mode.shell_hash, entry_v1.shell_hash);
    assert_ne!(
        updated_mode.template_revision.as_deref(),
        Some(rev_v1.as_str())
    );
    let disk_after_mode = template_pkg::load_dotx_bytes(&templates_dir, &entry_v1.id)
        .unwrap()
        .unwrap();

    let cas_err = update_dotx_heading_numbering_mode_inner(
        &templates_dir,
        &entry_v1.id,
        "none",
        Some(&rev_v1),
    )
    .unwrap_err();
    assert!(cas_err.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &entry_v1.id)
            .unwrap()
            .unwrap(),
        disk_after_mode
    );
}

#[test]
fn document_numbering_changes_only_the_embedded_snapshot_and_preserves_matching_bytes() {
    let tmp = TempTestDir::new("od_local_heading_numbering");
    let templates_dir = tmp.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();
    let mut profile = preset_gov_gbt9704();
    profile.id = "tpl-document-mode".to_string();
    let seed = docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let bytes = template_pkg::build_builtin_dotx_from_parts(
        seed,
        "external_dotx",
        Some(crate::models::DoubleNumberingReport {
            has_native_heading_numbering: true,
            recommended_choice: "native".to_string(),
            ..Default::default()
        }),
    )
    .unwrap();
    let entry = template_pkg::read_dotx_entry_from_bytes(&bytes).unwrap();
    let revision = entry.template_revision.as_deref();
    template_pkg::save_dotx_template(&templates_dir, &entry.id, &bytes).unwrap();
    let path = tmp.path().join("current.od");
    let doc = crate::models::DocDocument {
        id: "local-numbering".into(),
        title: "Local".into(),
        style_profile_id: entry.id.clone(),
        blocks: vec![],
        fields: None,
        updated_at: "2026-12-18T00:00:00Z".into(),
    };
    let resolve = |create: bool, rev: Option<&str>, mode: &str| {
        resolve_od_dotx_write_mode(
            Some(&templates_dir),
            &entry.id,
            Some(&entry.id),
            Some(&entry.shell_hash),
            rev,
            Some(mode),
            Some(&path),
            None,
            create,
        )
    };
    let write = |create, resolved: OwnedOdDotxWrite| {
        od_format::write_od_file_with_template(
            &path,
            &doc,
            &profile,
            &Default::default(),
            &od_format::OdWriteOptions {
                existing_or_workspace_root: None,
                source_od_path: None,
                fallback_assets: None,
                create_new: create,
            },
            resolved.as_borrow(),
        )
        .unwrap();
        od_format::load_od_template_dotx(&path).unwrap().unwrap()
    };

    // The initial write resolves the library snapshot by exact revision.
    let created = write(true, resolve(true, revision, "native").unwrap());
    assert_eq!(created, bytes);
    assert!(resolve(false, Some(&"f".repeat(64)), "suppress").is_err());
    for invalid in ["", "none", "other", " native "] {
        assert!(resolve(false, revision, invalid).is_err());
    }

    // A later library edit with the same shell hash must not replace the
    // document's role map while its local numbering choice is applied.
    let shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    let mut changed = shell.existing_meta.clone().unwrap();
    changed.role_map.quote = Some("DifferentRole".into());
    let library = template_pkg::write_sanitized_dotx_bytes(&shell, &changed).unwrap();
    template_pkg::save_dotx_template(&templates_dir, &entry.id, &library).unwrap();
    let updated = write(false, resolve(false, revision, "suppress").unwrap());
    assert_ne!(updated, bytes);
    let embedded = template_pkg::read_dotx_entry_from_bytes(&updated).unwrap();
    assert_eq!(embedded.shell_hash, entry.shell_hash);
    assert_eq!(embedded.role_map.quote, entry.role_map.quote);
    assert_eq!(
        embedded
            .double_numbering
            .as_ref()
            .unwrap()
            .recommended_choice,
        "suppress"
    );
    let keep = resolve(false, None, "suppress").unwrap();
    assert!(matches!(keep, OwnedOdDotxWrite::InheritExisting));
    assert_eq!(write(false, keep), updated);
    assert_eq!(
        template_pkg::load_dotx_bytes(&templates_dir, &entry.id)
            .unwrap()
            .unwrap(),
        library
    );
    assert!(!templates_dir.join(template_pkg::PINNED_DIR_NAME).exists());
}
