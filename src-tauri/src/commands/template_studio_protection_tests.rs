use super::*;
use crate::models::{OdPackagePayload, OdSaveResult, WritingPolicy};
use package::writing::Protection;

#[path = "template_studio_field_guard_tests.rs"]
mod field_guard_tests;

fn fixture_doc() -> (DocDocument, StyleProfile, Vec<u8>, WritingPolicy) {
    let shell = writing_fixture();
    let entry = template_pkg::read_dotx_entry_from_bytes(&shell).unwrap();
    let mut doc = empty_doc(&entry);
    doc.id = "write-guard-demo".into();
    doc.title = "项目简报".into();
    doc.updated_at = "2026-12-20T00:00:00Z".into();
    doc.blocks = vec![
        make_paragraph("fixed-start", "固定区域 · 项目简报"),
        make_paragraph("fixed-duplicate", "今日进度"),
        make_paragraph("body-start", "今日进度"),
        make_paragraph("body-end", "正文可编辑"),
        make_paragraph("fixed-end", "固定区域 · 请保留"),
    ];
    let policy = WritingPolicy {
        form: None,
        version: 1,
        doc_id: doc.id.clone(),
        prefix_ids: vec!["fixed-start".into(), "fixed-duplicate".into()],
        suffix_ids: vec!["fixed-end".into()],
        editable_field_keys: vec!["client".into()],
    };
    (doc, entry.profile, shell, policy)
}

fn fixture(path: &Path, protected: bool) -> OdPackagePayload {
    let (mut doc, style, shell, policy) = fixture_doc();
    let mode = if protected {
        OdTemplateDotxWrite::Protect(&shell, &policy)
    } else {
        doc.id = "ordinary-demo".into();
        doc.title = "普通文档".into();
        OdTemplateDotxWrite::Embed(&shell)
    };
    od_format::write_od_file_with_template(
        path,
        &doc,
        &style,
        &Default::default(),
        &OdWriteOptions {
            create_new: true,
            ..Default::default()
        },
        mode,
    )
    .unwrap();
    od_format::read_od_file(path).unwrap()
}

#[test]
fn generate_protection_fixtures() {
    let tmp = TempTestDir::new("writing-fixtures");
    let dir = if let Some(selected) = std::env::var_os("ONEDOC_PROTECTION_FIXTURES") {
        let selected = std::path::PathBuf::from(selected);
        assert!(selected.is_absolute());
        let selected = selected.canonicalize().unwrap();
        assert!(
            selected.ends_with("workspace")
                && selected
                    .ancestors()
                    .nth(2)
                    .is_some_and(|p| p.ends_with(".agent-acceptance"))
        );
        selected
    } else {
        tmp.path().to_path_buf()
    };
    let protected = fixture(&dir.join("protected.od"), true);
    let ordinary = fixture(&dir.join("ordinary.od"), false);
    assert_eq!(protected.manifest.format, "onedoc-protected-document");
    let entry = protected.native_template.unwrap();
    assert_eq!(entry.source_kind, "protected_writing");
    assert_eq!(entry.writing_policy.unwrap(), fixture_doc().3);
    assert_eq!(protected.document.blocks[0].id(), "fixed-start");
    assert_eq!(protected.document.blocks[4].id(), "fixed-end");
    assert!(ordinary.native_template.unwrap().writing_policy.is_none());
    assert_eq!(ordinary.manifest.format, od_format::OD_FORMAT);
}

fn save(
    original: &OdPackagePayload,
    doc: &DocDocument,
    target: &Path,
) -> Result<OdSaveResult, String> {
    od_format::write_reviewed_od(
        target,
        doc,
        &original.template_snapshot,
        &Default::default(),
        &OdWriteOptions {
            source_od_path: Some(Path::new(&original.path)),
            ..Default::default()
        },
        OdTemplateDotxWrite::InheritExisting,
        Some(&original.disk_revision),
    )
}

#[test]
fn legal_boundaries_values_and_save_as_preserve_the_snapshot() {
    let tmp = TempTestDir::new("protected-positive");
    let path = tmp.path().join("original.od");
    let copy = tmp.path().join("copy.od");
    let original = fixture(&path, true);
    let mut doc = original.document.clone();
    doc.blocks.insert(2, make_paragraph("left", "插入开头"));
    doc.blocks.insert(5, make_paragraph("right", "插入结尾"));
    doc.title = "New title".into();
    doc.fields = Some(BTreeMap::from([("client".into(), "😀".repeat(2048))]));
    let before = fs::read(&path).unwrap();
    let saved = save(&original, &doc, &copy).unwrap();
    assert!(save(&original, &doc, &copy).is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(
        od_format::load_od_template_dotx(&path).unwrap(),
        od_format::load_od_template_dotx(&copy).unwrap()
    );
    assert_eq!(saved.document.blocks, doc.blocks);
    assert_eq!(
        saved.writing_template.unwrap().writing_policy,
        original.native_template.unwrap().writing_policy
    );
    let reopened = od_format::read_od_file(&copy).unwrap();
    assert_eq!(reopened.document.fields, doc.fields);
    assert_eq!(reopened.document.title, "New title");
    assert_eq!(reopened.document.blocks.last().unwrap().id(), "fixed-end");
    let mut next = reopened.document.clone();
    next.fields = Some(BTreeMap::from([("client".into(), "".into())]));
    next.blocks.drain(2..5);
    save(&reopened, &next, &copy).unwrap();
    assert_eq!(
        od_format::read_od_file(&copy).unwrap().document.fields,
        next.fields
    );
}

#[test]
fn crossing_merging_and_reformatting_are_atomic_even_when_text_is_identical() {
    let tmp = TempTestDir::new("protected-edge");
    let path = tmp.path().join("file.od");
    let original = fixture(&path, true);
    let before = fs::read(&path).unwrap();
    let check = |edit: fn(&mut DocDocument)| {
        let mut doc = original.document.clone();
        edit(&mut doc);
        assert!(save(&original, &doc, &path)
            .unwrap_err()
            .starts_with("[OD_PROTECTED]"));
        assert_eq!(fs::read(&path).unwrap(), before);
    };
    check(|doc| doc.blocks.swap(1, 2));
    check(|doc| {
        doc.blocks.drain(1..3);
    });
    check(|doc| {
        doc.blocks.drain(2..4);
    });
    check(|doc| {
        doc.blocks.pop();
    });
    check(|doc| {
        *doc.blocks[2].id_mut() = "fixed-end".into();
    });
    check(|doc| {
        *doc.blocks[2].id_mut() = doc.blocks[3].id().to_string();
    });
    check(|doc| {
        doc.blocks[2] = make_paragraph("body", "Legal");
        if let DocBlock::Paragraph { align, .. } = &mut doc.blocks[1] {
            *align = Some("right".into());
        }
    });
    check(|doc| {
        doc.blocks[2] =
            serde_json::from_str(r#"{"type":"section_break","id":"s","orientation":"landscape"}"#)
                .unwrap()
    });
    check(|doc| doc.style_profile_id = "rebound".into());
    check(|doc| doc.fields = Some(BTreeMap::from([("unauthorized".into(), "yes".into())])));
    check(|doc| doc.fields = Some(BTreeMap::from([(" client ".into(), "yes".into())])));
    check(|doc| doc.fields = Some(BTreeMap::from([("client".into(), "a\nb".into())])));
    check(|doc| doc.fields = Some(BTreeMap::from([("client".into(), "😀".repeat(2049))])));
    let mut style = original.template_snapshot.clone();
    style.name = "renamed".into();
    assert!(od_format::write_reviewed_od(
        &path,
        &original.document,
        &style,
        &Default::default(),
        &Default::default(),
        OdTemplateDotxWrite::InheritExisting,
        Some(&original.disk_revision)
    )
    .is_err());
    let overrides = BTreeMap::from([("/name".into(), "rename".into())]);
    assert!(od_format::write_reviewed_od(
        &path,
        &original.document,
        &original.template_snapshot,
        &overrides,
        &Default::default(),
        OdTemplateDotxWrite::InheritExisting,
        Some(&original.disk_revision)
    )
    .is_err());
    for mode in [
        OdTemplateDotxWrite::Clear,
        OdTemplateDotxWrite::Embed(&writing_fixture()),
    ] {
        assert!(od_format::write_reviewed_od(
            &path,
            &original.document,
            &original.template_snapshot,
            &Default::default(),
            &Default::default(),
            mode,
            Some(&original.disk_revision)
        )
        .is_err());
        assert!(od_format::write_od_file_with_template(
            &path,
            &original.document,
            &original.template_snapshot,
            &Default::default(),
            &Default::default(),
            mode
        )
        .is_err());
    }
    assert!(od_format::write_od_file(
        &path,
        &original.document,
        &original.template_snapshot,
        &Default::default(),
        None
    )
    .is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn autosave_recovery_and_save_as_cannot_overwrite_external_replacement() {
    let tmp = TempTestDir::new("protected-revision");
    let path = tmp.path().join("original.od");
    let copy = tmp.path().join("copy.od");
    let source = fixture(&path, true);
    let xml = source
        .doc_xml
        .replacen("<p>", r#"<p id="fixed-start">"#, 1)
        .replacen("<p>", r#"<p id="fixed-duplicate">"#, 1)
        .replace(
            "<p>固定区域 · 请保留",
            r#"<p id="fixed-end">固定区域 · 请保留"#,
        );
    let check = |xml: &str| {
        od_format::with_recovery_guard(
            &path,
            &source.document.id,
            Some(&source.disk_revision),
            xml,
            || Ok(()),
        )
    };
    check(&xml.replace("正文可编辑", "新正文")).unwrap();
    assert!(check(&source.doc_xml).is_err());
    assert!(check(&xml.replace("今日进度", "换掉")).is_err());
    let mut other = source.document.clone();
    other
        .blocks
        .insert(2, make_paragraph("other", "External replacement"));
    save(&source, &other, &path).unwrap();
    let before = fs::read(&path).unwrap();
    assert!(check(&xml).is_err());
    let recovery = tmp.path().join("draft.json");
    fs::write(&recovery, b"existing draft").unwrap();
    assert!(od_format::with_recovery_guard(
        &path,
        &source.document.id,
        Some(&source.disk_revision),
        &xml,
        || fs::write(&recovery, &xml).map_err(|e| e.to_string())
    )
    .is_err());
    assert_eq!(fs::read(&recovery).unwrap(), b"existing draft");
    for target in [&path, &copy] {
        assert!(save(&source, &source.document, target)
            .unwrap_err()
            .contains("OD_REVISION_CONFLICT"));
    }
    assert!(!copy.exists());
    assert_eq!(fs::read(&path).unwrap(), before);
    let current = od_format::read_od_file(&path).unwrap();
    fixture(&copy, false);
    let destination = fs::read(&copy).unwrap();
    assert!(save(&current, &current.document, &copy).is_err());
    assert_eq!(fs::read(&copy).unwrap(), destination);
    fs::write(&path, &destination).unwrap();
    assert!(save(&current, &current.document, &path).is_err());
    assert_eq!(fs::read(&path).unwrap(), destination);
}

#[test]
fn master_rebinds_table_and_raster_once_and_rejects_modified_content() {
    let tmp = TempTestDir::new("protected-master");
    let path = tmp.path().join("doc.od");
    let mut blocks = rich_blocks();
    blocks.push(make_paragraph("body", "Writable"));
    let mut plan = Protection {
        prefix_ids: vec![
            "head".into(),
            "blank".into(),
            "table".into(),
            "picture".into(),
        ],
        suffix_ids: vec![],
        editable_field_keys: vec!["client".into()],
    };
    let shell = writing_fixture();
    let bytes = package::encode(&shell, blocks.clone(), Some(plan.clone()), None).unwrap();
    plan.prefix_ids.remove(1);
    assert!(package::encode(&shell, blocks, Some(plan), None).is_err());
    let entry = authoring::import(tmp.path(), &bytes, None).unwrap();
    let saved = create(tmp.path(), &path, &entry).unwrap();
    let embedded = od_format::load_od_template_dotx(&path).unwrap().unwrap();
    assert!(package::open(&embedded).is_err());
    assert!(template_pkg::read_dotx_entry_from_bytes(&embedded).is_err());
    let parts_v3 = parts(&embedded);
    assert!(!parts_v3.keys().any(|k| k.starts_with("customXml/media/")));
    let item = std::str::from_utf8(&parts_v3["customXml/item1.xml"]).unwrap();
    assert!(item.contains(r#"purpose="writing""#));
    assert!(
        !item.contains("Writable")
            && !item.contains("Keep this heading")
            && !item.contains("ordinaryBlocks")
    );
    let original = od_format::read_od_file(&path).unwrap();
    let ids = &original
        .native_template
        .as_ref()
        .unwrap()
        .writing_policy
        .as_ref()
        .unwrap()
        .prefix_ids;
    assert_ne!(ids[2], "table");
    assert_eq!(ids[3], saved.document.blocks[3].id());
    let before = fs::read(&path).unwrap();
    let mut bad = original.document.clone();
    bad.blocks.remove(2);
    assert!(save(&original, &bad, &path).is_err());
    let mut bad = original.document.clone();
    if let DocBlock::Image { width_mm, .. } = &mut bad.blocks[3] {
        *width_mm = Some(12.0);
    }
    assert!(save(&original, &bad, &path).is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let mut zip = parts(&before);
    zip.get_mut(original.assets.keys().next().unwrap()).unwrap()[20] ^= 1;
    fs::write(&path, pack(zip)).unwrap();
    assert!(od_format::read_od_file(&path).is_err());
    assert!(od_format::load_od_assets_map(&path).is_err());
}

#[test]
fn v3_is_never_accepted_as_a_legacy_shell_or_repaired_as_corrupt_source() {
    let tmp = TempTestDir::new("protected-format");
    let path = tmp.path().join("checked.od");
    let original = fixture(&path, true);
    let valid = parts(&fs::read(&path).unwrap());
    let reject = |changed: BTreeMap<String, Vec<u8>>| {
        let bytes = pack(changed);
        fs::write(&path, &bytes).unwrap();
        assert!(od_format::read_od_file(&path).is_err());
        assert!(od_format::load_od_template_dotx(&path).is_err());
        assert!(od_format::load_od_assets_map(&path).is_err());
        assert!(od_format::extract_od_text(&path).is_err());
        assert!(save(&original, &original.document, &path).is_err());
        assert!(od_format::write_od_file(
            &path,
            &original.document,
            &original.template_snapshot,
            &Default::default(),
            None
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    };
    for (key, value) in [
        ("format", serde_json::json!(od_format::OD_FORMAT)),
        ("schemaVersion", serde_json::json!(2)),
        ("docId", serde_json::json!("other")),
        (
            "requiredCapabilities",
            serde_json::json!(["fixed-edges-v1", "more"]),
        ),
        ("requiredCapabilities", serde_json::json!([])),
        ("templateHash", serde_json::json!("fake")),
    ] {
        let mut zip = valid.clone();
        let mut m: serde_json::Value = serde_json::from_slice(&zip["manifest.json"]).unwrap();
        m[key] = value;
        zip.insert("manifest.json".into(), serde_json::to_vec(&m).unwrap());
        reject(zip);
    }
    let mut legacy = valid.clone();
    let mut manifest = original.manifest.clone();
    manifest.format = od_format::OD_FORMAT.into();
    manifest.required_capabilities = None;
    legacy.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    reject(legacy);
    for (part, content) in [
        ("template.dotx", None),
        ("template.dotx", Some(writing_fixture())),
        (
            "template.dotx",
            Some(package::encode(&writing_fixture(), vec![], None, None).unwrap()),
        ),
        ("doc.xml", Some(b"<od-doc><p>".to_vec())),
        (
            "doc.xml",
            Some(
                original
                    .doc_xml
                    .replacen("今日进度", "changed", 1)
                    .into_bytes(),
            ),
        ),
        ("overrides.json", Some(br#"{"/name":"changed"}"#.to_vec())),
    ] {
        let mut zip = valid.clone();
        if let Some(bytes) = content {
            zip.insert(part.into(), bytes);
        } else {
            zip.remove(part);
        }
        reject(zip);
    }
    for (from, to) in [
        (r#"purpose="writing""#, ""),
        (r#"purpose="writing""#, r#"purpose="authoring""#),
        ("protected_writing", "direct_writing"),
        ("fixed-start", "moved-fixed-id"),
        ("client", "new_client"),
        ("prefixHash", "missingHash"),
        ("editableFieldKeys", "wrongFieldKeys"),
    ] {
        let mut zip = valid.clone();
        let mut shell = parts(&zip["template.dotx"]);
        let item = shell.get_mut("customXml/item1.xml").unwrap();
        let text = std::str::from_utf8(item).unwrap();
        assert!(text.contains(from));
        *item = text.replace(from, to).into_bytes();
        zip.insert("template.dotx".into(), pack(shell));
        reject(zip);
    }
}

#[test]
fn every_protected_native_export_and_write_must_retain_the_binding() {
    let tmp = TempTestDir::new("protected-compile");
    let path = tmp.path().join("file.od");
    let original = fixture(&path, true);
    let before = fs::read(&path).unwrap();
    let entry = original.native_template.as_ref().unwrap();
    let id = Some(entry.id.as_str());
    let hash = Some(entry.shell_hash.as_str());
    let rev = entry.template_revision.as_deref();
    let pins = [
        (id, hash, rev, None),
        (None, hash, rev, None),
        (Some(""), hash, rev, None),
        (Some("other"), hash, rev, None),
        (id, None, rev, None),
        (id, hash, None, None),
        (id, hash, Some(" "), None),
        (id, hash, rev, Some("native")),
    ];
    for (index, (id, hash, rev, mode)) in pins.into_iter().enumerate() {
        let shell = od_format::resolve_native_shell_for_export(
            None,
            &mut [&mut original.document.clone()],
            &original.template_snapshot,
            id,
            hash,
            rev,
            mode,
            Some(&path),
        );
        let write = style::resolve_od_dotx_write_mode(
            None,
            &entry.id,
            id,
            hash,
            rev,
            mode,
            Some(&path),
            None,
            false,
        );
        if index == 0 {
            let shell = shell.unwrap().unwrap();
            assert_eq!(
                template_pkg::read_dotx_entry_from_bytes(&shell)
                    .unwrap()
                    .source_kind,
                "direct_writing"
            );
            assert!(matches!(
                write,
                Ok(style::OwnedOdDotxWrite::InheritExisting)
            ));
        } else {
            assert!(shell.is_err() && write.is_err());
        }
    }
    let mut proposed = original.document.clone();
    proposed.blocks[0] = make_paragraph("fixed-start", "changed");
    for docs in [
        [&original.document, &proposed],
        [&proposed, &original.document],
    ] {
        assert!(od_format::resolve_native_shell_for_export(
            None,
            &mut [&mut docs[0].clone(), &mut docs[1].clone()],
            &original.template_snapshot,
            id,
            hash,
            rev,
            None,
            Some(&path)
        )
        .is_err());
    }
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn legacy_entry_points_cannot_rebind_existing_ordinary_documents_or_overwrite_on_save_as() {
    let tmp = TempTestDir::new("legacy-identity");
    let path = tmp.path().join("ordinary.od");
    let second = tmp.path().join("other.od");
    let source = fixture(&path, false);
    fixture(&second, false);
    let before = fs::read(&path).unwrap();
    let mut changed = source.document.clone();
    changed.id = "unrelated".into();
    assert!(od_format::write_od_file(
        &path,
        &changed,
        &source.template_snapshot,
        &Default::default(),
        None
    )
    .is_err());
    assert!(od_format::write_od_file_with_source(
        &path,
        &source.document,
        &source.template_snapshot,
        &Default::default(),
        None,
        Some(&second),
        None
    )
    .is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    // Ordinary free writing still permits the same edits blocked on fixed edges.
    changed.id.clone_from(&source.document.id);
    changed.blocks.remove(0);
    od_format::write_od_file(
        &path,
        &changed,
        &source.template_snapshot,
        &Default::default(),
        None,
    )
    .unwrap();
    assert_eq!(
        od_format::read_od_file(&path)
            .unwrap()
            .document
            .blocks
            .len(),
        4
    );
}
