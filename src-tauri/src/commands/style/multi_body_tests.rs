//! Exercise the actual import/list/create/export/delete paths without Office,
//! external assets, Studio gestures or a test-only document seed.
use super::*;
use crate::commands::multi_body_fixture::*;
use crate::commands::{authoring, template_studio_export::export_odtpl_template_inner};
use crate::common::image::asset_bytes_to_data_uri;
use crate::common::zip_guard::{read_archive_entries_safely, ZipLimits};
use crate::models::OpenStudioLibrarySessionRequest;
use crate::render_service::{multi_body, TemplateStudioSessionManager};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{authoring as package, compute_template_revision, delete_dotx_template};
use crate::test_support::TempTestDir;
use serde_json::json;
use std::collections::BTreeMap;
use std::io::Cursor;

fn parts(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut reader = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    read_archive_entries_safely(&mut reader, "fixture", ZipLimits::default_archive(), |_| {
        true
    })
    .unwrap()
}

fn import(dir: &Path, bytes: &[u8]) -> DotxTemplateEntry {
    let file = dir.parent().unwrap().join("portable.odtpl");
    fs::write(&file, bytes).unwrap();
    let imported = import_managed_odtpl_file(dir, &file, bytes.len() as u64, None).unwrap();
    assert_eq!(fs::read(&file).unwrap(), bytes);
    fs::remove_file(file).unwrap();
    imported
}

fn export(dir: &Path, path: &Path, revision: Option<&str>) -> Result<String, String> {
    export_odtpl_template_inner(dir, ID, path.to_str().unwrap(), revision, None, None, None)
}

fn pin(dir: &Path, revision: &str) -> PathBuf {
    dir.join("_authoring")
        .join(ID)
        .join(format!("{revision}.odtpl"))
}

#[tokio::test]
async fn field_free_master_requires_explicit_portable_import_and_issues_no_form() {
    let temp = TempTestDir::new("multi-body-field-free");
    let dir = temp.path().join("library");
    let mut profile = preset_modern_report();
    profile.id = ID.into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell = template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, None).unwrap();
    let owner = |i: usize, text: &str| {
        json!({
            "id":format!("r_{i:032x}"), "lineageKey":format!("l_{i:032x}"), "fixed":i == 2,
            "blocks":[{"id":format!("p{i}"),"type":"paragraph","runs":[{"text":text}]}],
        })
    };
    let body = serde_json::from_value(json!({
        "owners":[owner(1,"Before"),owner(2,"Instructions"),owner(3,"After")],
        "exampleIds":[]
    }))
    .unwrap();
    let bytes = multi_body::build_master(&shell, &body).unwrap();
    let manager = crate::render_service::RenderServiceManager::default();
    let path = temp.path().join("wrong.dotx");
    fs::write(&path, &bytes).unwrap();
    assert!(
        import_dotx_template_inner(&manager, &dir, path.to_str().unwrap(), None)
            .await
            .is_err()
    );
    assert!(!dir.exists());
    let right = path.with_extension("odtpl");
    fs::rename(&path, &right).unwrap();
    let entry = import_dotx_template_inner(&manager, &dir, right.to_str().unwrap(), None)
        .await
        .unwrap();
    let target = temp.path().join("no-form.od");
    let saved = create(&dir, &target, &entry).unwrap();
    assert!(saved.document.fields.is_none());
    assert_eq!(
        saved.manifest.required_capabilities.unwrap(),
        vec!["multi-body-v1"]
    );
    let checked = od_format::open_multi_body(&target).unwrap();
    assert!(checked.policy().form.is_none());
    assert_eq!(
        checked.plain_lines().unwrap(),
        vec!["Before", "Instructions", "After"]
    );
    let writing = temp.path().join("wrong-purpose.odtpl");
    fs::write(&writing, checked.snapshot()).unwrap();
    assert!(
        import_dotx_template_inner(&manager, &dir, writing.to_str().unwrap(), None)
            .await
            .is_err()
    );
    assert_eq!(fs::read(&right).unwrap(), bytes);
}

#[test]
fn studio_reopens_the_full_master_and_only_publishes_an_independently_pinned_copy() {
    let temp = TempTestDir::new("studio-multi-body");
    let dir = temp.path().join("library");
    let bytes = master(ID, NAME);
    let original = import(&dir, &bytes);
    let rev = original.template_revision.as_deref().unwrap();
    let studio = TemplateStudioSessionManager::default();
    let session = studio
        .open_library_session(
            dir.clone(),
            OpenStudioLibrarySessionRequest {
                template_id: ID.into(),
                expected_revision: rev.into(),
                expected_shell_hash: original.shell_hash.clone(),
            },
        )
        .unwrap();
    let publish = |overwrite: bool| {
        let mut request = json!({
            "directAuthoring":true, "name":"Copy", "category":"Normal", "effectiveProfile":original.profile,
            "applyToLibrary":true, "upgradeCurrentDocument":false
        });
        if overwrite {
            request["templateId"] = json!(ID);
            request["expectedRevision"] = json!(rev);
        }
        studio.with_fields(&session.session_id, 0, |fields| {
            authoring::save(&dir, fields, serde_json::from_value(request).unwrap())
        })
    };
    assert!(publish(true).unwrap_err().contains("OD_PROTECTED"));
    let copy = publish(false).unwrap().entry;
    assert_ne!(copy.id, ID);
    assert_eq!(copy.name, "Copy");
    assert_eq!(copy.source_kind, "multibody_master");
    let duplicate =
        authoring::checked_multi_body(&dir, &copy.id, copy.template_revision.as_deref().unwrap())
            .unwrap();
    assert_eq!(
        duplicate.body(),
        multi_body::open_master(&bytes, rev).unwrap().body()
    );
    let file = temp.path().join("duplicate.od");
    let saved = create(&dir, &file, &copy).unwrap();
    assert_eq!(saved.doc_xml.matches("<od-owner ").count(), 3);
    assert_eq!(saved.doc_xml.matches("<od-ref ").count(), 2);
    assert_eq!(fs::read(pin(&dir, rev)).unwrap(), bytes);
    assert_eq!(fs::read(dir.join(format!("{ID}.dotx"))).unwrap(), bytes);
}

#[test]
fn independent_creations_reopen_without_the_library_and_exclude_proofs_and_examples() {
    let temp = TempTestDir::new("multi-body-library");
    let dir = temp.path().join("library");
    let bytes = master(ID, NAME);
    let revision = compute_template_revision(&bytes);
    let entry = import(&dir, &bytes);
    assert_eq!(entry.source_kind, "multibody_master");
    assert_eq!(entry.template_revision.as_ref(), Some(&revision));
    assert_eq!(entry.id, ID);
    assert_eq!(entry.name, NAME);
    assert!(!dir.join("_pinned").exists());
    let listed = list_dotx_templates_inner(&dir).unwrap();
    assert_eq!(serde_json::to_value(&listed).unwrap(), json!([entry]));
    let first = temp.path().join("first.od");
    let second = temp.path().join("second.od");
    let a = create(&dir, &first, &listed[0]).unwrap();
    let b = create(&dir, &second, &listed[0]).unwrap();
    assert_ne!(a.document.id, "untrusted-placeholder");
    assert_ne!(a.document.id, b.document.id);
    assert_ne!(a.disk_revision, b.disk_revision);
    assert!(a
        .document
        .blocks
        .iter()
        .zip(&b.document.blocks)
        .all(|(x, y)| x.id() != y.id()));
    assert_eq!(a.document.fields.as_ref().unwrap()[FIELD], "Robin");
    assert_eq!(a.assets_written, 1);
    assert_eq!(a.assets_removed, 0);
    assert_eq!(a.assets, b.assets);
    assert_eq!(
        a.assets.values().next().unwrap(),
        &asset_bytes_to_data_uri("logo.png", &image(1))
    );
    assert_eq!(a.manifest.format, "onedoc-multibody-document");
    assert_eq!(a.manifest.doc_id, a.document.id);
    assert_eq!(a.doc_xml.matches("<od-owner ").count(), 3);
    assert_eq!(a.doc_xml.matches("<od-ref ").count(), 2);
    assert!(a.doc_xml.contains("Signed: "));
    assert!(a.doc_xml.contains("align=\"center\"></p>"));
    let writing = a.writing_template.as_ref().unwrap();
    assert_eq!(writing.source_kind, "multibody_writing");
    assert_eq!(writing.shell_hash, entry.shell_hash);
    assert_ne!(writing.template_revision, entry.template_revision);
    assert_ne!(
        writing.template_revision,
        b.writing_template.unwrap().template_revision
    );
    let first_bytes = fs::read(&first).unwrap();
    let second_bytes = fs::read(&second).unwrap();
    assert!(create(&dir, &first, &entry)
        .unwrap_err()
        .contains("ALREADY_EXISTS"));
    assert_eq!(fs::read(&first).unwrap(), first_bytes);
    let outer = parts(&first_bytes);
    assert_eq!(outer.len(), 6);
    let inner = parts(&outer["template.dotx"]);
    assert!(!inner.keys().any(|p| p.starts_with("customXml/media/")));
    for part in outer.values().chain(inner.values()) {
        let text = String::from_utf8_lossy(part);
        for private in ["PRIVATE", "EXAMPLE", "masterJson", "multibody_master"] {
            assert!(!text.contains(private));
        }
        assert_ne!(part, &image(2));
    }
    assert!(authoring::import(&dir, &outer["template.dotx"], None).is_err());
    assert_eq!(fs::read(dir.join(format!("{ID}.dotx"))).unwrap(), bytes);
    assert_eq!(fs::read(pin(&dir, &revision)).unwrap(), bytes);
    let offline = temp.path().join("offline");
    fs::rename(&dir, &offline).unwrap();
    let opened = od_format::open_multi_body(&first).unwrap();
    assert_eq!(opened.disk_revision(), a.disk_revision);
    assert_eq!(
        Some(opened.writing_revision()),
        writing.template_revision.as_deref()
    );
    assert_eq!(opened.doc().blocks, a.document.blocks);
    assert_eq!(opened.policy().owners.len(), 3);
    let mut doc = opened.doc().clone();
    doc.fields
        .as_mut()
        .unwrap()
        .insert(FIELD.into(), "Taylor".into());
    let scope = crate::models::MultiBodyScope {
        field_keys: vec![FIELD.into()],
        ..Default::default()
    };
    let changed = opened
        .save(&first, &first, &doc, opened.assets(), &scope)
        .unwrap();
    assert!(changed
        .plain_lines()
        .unwrap()
        .join("\n")
        .contains("Signed: Taylor"));
    assert_eq!(fs::read(&second).unwrap(), second_bytes);
    assert_eq!(fs::read(offline.join(format!("{ID}.dotx"))).unwrap(), bytes);
    assert_eq!(fs::read(pin(&offline, &revision)).unwrap(), bytes);
}

#[test]
fn portable_export_and_reviewed_removal_preserve_all_prior_revisions() {
    let temp = TempTestDir::new("multi-body-library-versions");
    let dir = temp.path().join("library");
    let bytes = master(ID, NAME);
    let replacement = master(ID, "New display name");
    let original = compute_template_revision(&bytes);
    let next = compute_template_revision(&replacement);
    assert!(authoring::import(&dir, &bytes, Some("New name")).is_err());
    assert!(authoring::import(&dir, &master("modern-report", NAME), None).is_err());
    assert!(!dir.exists());
    let entry = import(&dir, &bytes);
    authoring::import(&dir, &bytes, Some(NAME)).unwrap();
    assert!(authoring::import(&dir, &replacement, None).is_err());
    assert!(!pin(&dir, &next).exists());
    let output = temp.path().join("portable-copy.odtpl");
    assert!(export(&dir, &output, None).is_err());
    assert!(export(&dir, &output, Some(&next)).is_err());
    assert!(export(&dir, &output.with_extension("dotx"), Some(&original)).is_err());
    assert!(export_odtpl_template_inner(
        &dir,
        ID,
        output.to_str().unwrap(),
        Some(&original),
        None,
        Some(true),
        None
    )
    .is_err());
    assert!(!output.exists());
    export(&dir, &output, Some(&original)).unwrap();
    assert_eq!(fs::read(&output).unwrap(), bytes);
    assert!(export(&dir, &output, Some(&original)).is_err());
    assert!(delete_dotx_template(&dir, ID, &next).is_err());
    delete_dotx_template(&dir, ID, &original).unwrap();
    assert!(list_dotx_templates_inner(&dir).unwrap().is_empty());
    assert!(create(&dir, &temp.path().join("removed.od"), &entry).is_err());
    let revised = import(&dir, &replacement);
    assert_eq!(revised.shell_hash, entry.shell_hash);
    assert!(create(&dir, &temp.path().join("stale.od"), &entry).is_err());
    assert!(delete_dotx_template(&dir, ID, &original).is_err());
    assert_eq!(fs::read(pin(&dir, &original)).unwrap(), bytes);
    assert_eq!(fs::read(pin(&dir, &next)).unwrap(), replacement);
    assert_eq!(fs::read(&output).unwrap(), bytes);
    let other = temp.path().join("restored-library");
    let restored = import_managed_odtpl_file(&other, &output, bytes.len() as u64, None).unwrap();
    assert_eq!(restored.template_revision, entry.template_revision);
    create(&other, &temp.path().join("restored.od"), &restored).unwrap();
}

#[test]
fn mismatched_profiles_missing_or_modified_pins_and_legacy_paths_fail_closed() {
    let temp = TempTestDir::new("multi-body-library-checks");
    let dir = temp.path().join("library");
    let bytes = master(ID, NAME);
    let entry = import(&dir, &bytes);
    let rev = entry.template_revision.as_deref().unwrap();
    let target = temp.path().join("refused.od");
    assert!(create(&dir, Path::new("relative.od"), &entry).is_err());
    let recovery = temp.path().join("recovery");
    fs::create_dir(&recovery).unwrap();
    let orphan = temp.path().join("orphan.od");
    let slot = crate::recovery::multi_body::Slot::new(&recovery, orphan.to_str().unwrap());
    slot.publish(b"orphan", None).unwrap();
    assert!(create(&dir, &orphan, &entry).is_err());
    assert_eq!(slot.read().unwrap().unwrap(), b"orphan");
    assert!(!orphan.exists());
    for protected in [pin(&dir, rev), dir.join(format!("{ID}.dotx"))] {
        assert!(export_odtpl_template_inner(
            &dir,
            "gov-gbt9704",
            protected.to_str().unwrap(),
            None,
            None,
            None,
            None
        )
        .is_err());
        assert_eq!(fs::read(protected).unwrap(), bytes);
    }
    assert!(resolve_od_dotx_write_mode(
        Some(&dir),
        ID,
        Some(""),
        None,
        None,
        None,
        Some(&target),
        None,
        false
    )
    .is_err());
    let mut forged = entry.clone();
    forged.profile.name = "Different".into();
    assert!(create(&dir, &target, &forged).is_err());
    forged = entry.clone();
    forged.shell_hash.push('0');
    assert!(create(&dir, &target, &forged).is_err());
    forged = entry.clone();
    forged.template_revision = Some(rev.to_ascii_uppercase());
    assert!(create(&dir, &target, &forged).is_err());
    for native_id in [Some(ID), None, Some("")] {
        assert!(resolve_od_dotx_write_mode(
            Some(&dir),
            ID,
            native_id,
            None,
            None,
            None,
            None,
            None,
            true
        )
        .is_err());
    }
    let studio = TemplateStudioSessionManager::default();
    let open = || {
        studio.open_library_session(
            dir.clone(),
            OpenStudioLibrarySessionRequest {
                template_id: ID.into(),
                expected_revision: rev.into(),
                expected_shell_hash: entry.shell_hash.clone(),
            },
        )
    };
    let session = open().unwrap();
    assert_eq!(session.ordinary_blocks.unwrap().len(), 5);
    let history = pin(&dir, rev);
    fs::remove_file(&history).unwrap();
    assert!(open().is_err());
    assert!(studio
        .with_fields(&session.session_id, 0, |_| Ok(()))
        .is_err());
    assert!(create(&dir, &target, &entry).is_err());
    assert!(list_dotx_templates_inner(&dir).unwrap().is_empty());
    assert!(!history.exists());
    fs::write(&history, b"unexpected").unwrap();
    assert!(create(&dir, &target, &entry).is_err());
    assert!(delete_dotx_template(&dir, ID, rev).is_err());
    assert!(authoring::import(&dir, &bytes, None).is_err());
    assert_eq!(fs::read(&history).unwrap(), b"unexpected");
    assert_eq!(fs::read(dir.join(format!("{ID}.dotx"))).unwrap(), bytes);
    assert!(!target.exists());
}
