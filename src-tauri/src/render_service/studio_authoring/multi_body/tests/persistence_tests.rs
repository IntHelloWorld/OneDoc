//! Exercise the actual master, detached projection, new writer and every
//! existing partial reader. The desktop open command remains a negative control.
use super::*;
use crate::common::crypto::sha256_hex;
use crate::models::{MultiBodyScope, TextRun};
use crate::od_format::{self, CheckedDocument};
use crate::test_support::TempTestDir;
use std::fs;
use std::path::Path;

pub(super) fn seed(path: &Path, master_bytes: &[u8]) -> CheckedDocument {
    let master = open_master(master_bytes, &compute_template_revision(master_bytes)).unwrap();
    let a = master
        .initialize_writing("Proposal", "2026-12-01T00:00:00Z")
        .unwrap();
    let saved = od_format::seed_multi_body(path, &a.initial, &a.snapshot, &a.revision).unwrap();
    assert_eq!(saved.doc().blocks, a.initial.doc.blocks);
    assert_eq!(saved.doc().fields, a.initial.doc.fields);
    assert_eq!(saved.assets(), &a.initial.assets);
    assert_eq!(saved.snapshot(), a.snapshot);
    assert_eq!(saved.writing_revision(), a.revision);
    assert_eq!(saved.policy(), &a.initial.policy);
    saved
}

fn check_access(path: &Path, fields: bool) -> CheckedDocument {
    let checked = od_format::open_multi_body(path).unwrap();
    assert_eq!(checked.policy().form.is_some(), fields);
    assert!(od_format::read_od_file(path).is_err());
    assert!(od_format::load_od_template_dotx(path).is_err());
    assert!(od_format::load_od_assets_map(path).is_err());
    assert!(od_format::extract_od_text(path).is_err());
    assert!(od_format::extract_od_plain_lines(path).is_err());
    let text = checked.plain_lines().unwrap().join("\n");
    if fields {
        assert_eq!(text.matches("Read the instructions.").count(), 2);
        assert_eq!(text.matches("Alex").count(), 2);
    } else {
        assert_eq!(text, "2. Describe each package.");
    }
    assert!(!text.contains('\u{fffc}'));
    for data in parts(&fs::read(path).unwrap()).values() {
        let text = String::from_utf8_lossy(data);
        assert!(!text.contains(EXAMPLE) && !text.contains(PROOF));
    }
    checked
}

#[test]
fn actual_packages_round_trip_without_a_master_or_library_and_fork_on_save_as() {
    let dir = TempTestDir::new("multi-body-saves");
    for fields in [false, true] {
        let path = dir.path().join(format!("source-{fields}.od"));
        let other = dir.path().join(format!("copy-{fields}.od"));
        let created = seed(&path, &build_master(&shell(), &synthetic(fields)).unwrap());
        let original = fs::read(&path).unwrap();
        let loaded = check_access(&path, fields);
        assert_eq!(created.disk_revision(), loaded.disk_revision());
        let unchanged = loaded
            .save(
                &path,
                &path,
                loaded.doc(),
                loaded.assets(),
                &MultiBodyScope::default(),
            )
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(unchanged.disk_revision(), created.disk_revision());
        let mut doc = loaded.doc().clone();
        let mut scope = MultiBodyScope::default();
        if fields {
            doc.fields
                .as_mut()
                .unwrap()
                .insert(FIELD.into(), "Berta".into());
            scope.field_keys.push(FIELD.into());
            // The fixed logo and the editable picture share one live asset.
            doc.blocks.remove(2);
            scope.owner_ids.push(loaded.policy().owners[1].id().into());
        } else {
            for i in [0, 2] {
                let DocBlock::Paragraph { runs, .. } = &mut doc.blocks[i] else {
                    panic!()
                };
                runs.push(TextRun::plain("Both"));
                scope.owner_ids.push(loaded.policy().owners[i].id().into());
            }
        }
        assert!(loaded
            .save(
                &path,
                &path,
                &doc,
                loaded.assets(),
                &MultiBodyScope::default()
            )
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let saved = loaded
            .save(&path, &path, &doc, loaded.assets(), &scope)
            .unwrap();
        assert_eq!(saved.snapshot(), loaded.snapshot());
        assert_ne!(saved.disk_revision(), loaded.disk_revision());
        let changed = fs::read(&path).unwrap();
        assert_eq!(
            od_format::open_multi_body(&path).unwrap().doc().blocks,
            doc.blocks
        );
        assert!(loaded
            .save(&path, &other, &doc, loaded.assets(), &scope)
            .is_err());
        assert!(!other.exists());
        let copy = saved
            .save(
                &path,
                &other,
                saved.doc(),
                saved.assets(),
                &Default::default(),
            )
            .unwrap();
        assert_ne!(copy.doc().id, doc.id);
        assert_ne!(copy.writing_revision(), saved.writing_revision());
        assert_eq!(copy.assets(), saved.assets());
        assert_eq!(copy.doc().fields, saved.doc().fields);
        for (old, new) in saved.policy().owners.iter().zip(&copy.policy().owners) {
            assert_ne!(old.id(), new.id());
        }
        for (old, new) in doc.blocks.iter().zip(&copy.doc().blocks) {
            assert_ne!(old.id(), new.id());
        }
        if let Some(form) = &saved.policy().form {
            let forked = copy
                .policy()
                .form
                .as_ref()
                .unwrap()
                .checked_runs(&copy.doc().blocks)
                .unwrap();
            for (old, new) in form.checked_runs(&doc.blocks).unwrap().iter().zip(forked) {
                assert_ne!(old.field_ref, new.field_ref);
            }
        }
        let text = od_format::open_multi_body(&other)
            .unwrap()
            .plain_lines()
            .unwrap()
            .join("\n");
        assert_eq!(text, saved.plain_lines().unwrap().join("\n"));
        assert_eq!(
            text.matches(if fields { "Berta" } else { "Both" }).count(),
            2
        );
        let copy_bytes = fs::read(&other).unwrap();
        assert!(saved
            .save(
                &path,
                &other,
                saved.doc(),
                saved.assets(),
                &Default::default()
            )
            .is_err());
        assert_eq!(fs::read(&other).unwrap(), copy_bytes);
        assert_eq!(fs::read(&path).unwrap(), changed);
    }
}

#[test]
fn a_correct_pin_cannot_authorize_another_path_or_a_replaced_file() {
    let dir = TempTestDir::new("multi-body-pins");
    let source = dir.path().join("source.od");
    let copy = dir.path().join("copy.od");
    let old = dir.path().join("old.od");
    let created = seed(&source, &build_master(&shell(), &synthetic(false)).unwrap());
    let bytes = fs::read(&source).unwrap();
    fs::copy(&source, &copy).unwrap();
    let save = |path: &Path| {
        created.save(
            path,
            path,
            created.doc(),
            created.assets(),
            &Default::default(),
        )
    };
    assert!(save(&copy).is_err());
    // A distinct destination spelling still means exclusive Save As even
    // when absolute path normalization resolves it to the source.
    let alias = dir.path().join(".").join("source.od");
    assert_ne!(source.as_os_str(), alias.as_os_str());
    assert!(created
        .save(
            &source,
            &alias,
            created.doc(),
            created.assets(),
            &Default::default()
        )
        .is_err());
    assert_eq!(fs::read(&source).unwrap(), bytes);
    save(&source).unwrap();
    save(&source).unwrap();
    // A genuine current token with a fabricated ordinary proposal cannot
    // downgrade an acknowledged document through the existing editor writer.
    let mut fake = created.doc().clone();
    for (i, b) in fake.blocks.iter_mut().enumerate() {
        *b.id_mut() = format!("replacement-{i}");
    }
    fake.blocks.remove(1);
    assert!(od_format::write_reviewed_od(
        &source,
        &fake,
        created.profile(),
        &Default::default(),
        &Default::default(),
        od_format::OdTemplateDotxWrite::Clear,
        Some(created.disk_revision())
    )
    .is_err());
    fs::rename(&source, &old).unwrap();
    fs::rename(&copy, &source).unwrap();
    assert!(save(&source).is_err());
    for path in [&source, &old] {
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
}

#[test]
fn deleting_the_first_section_body_cannot_turn_a_break_into_initial_settings() {
    let dir = TempTestDir::new("multi-body-section");
    let path = dir.path().join("source.od");
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([
            {"type":"paragraph","id":"above","runs":[]},
            {"type":"section_break","id":"carrier","orientation":"landscape"},
            {"type":"paragraph","id":"live","runs":[]}
        ]),
    );
    let created = seed(&path, &build_master(&shell(), &body).unwrap());
    let bytes = fs::read(&path).unwrap();
    let mut doc = created.doc().clone();
    doc.blocks.remove(0);
    let scope = MultiBodyScope {
        owner_ids: vec![created.policy().owners[0].id().into()],
        ..Default::default()
    };
    assert!(created
        .save(&path, &path, &doc, created.assets(), &scope)
        .is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

fn assert_blocked(path: &Path, bytes: &[u8], original: &CheckedDocument) {
    fs::write(path, bytes).unwrap();
    assert!(od_format::open_multi_body(path).is_err());
    assert!(od_format::read_od_file(path).is_err());
    assert!(od_format::load_od_assets_map(path).is_err());
    assert!(od_format::load_od_template_dotx(path).is_err());
    assert!(od_format::extract_od_plain_lines(path).is_err());
    assert!(od_format::extract_od_text(path).is_err());
    let mut published = false;
    assert!(od_format::with_recovery_guard(
        path,
        &original.doc().id,
        Some(original.disk_revision()),
        "<od-doc version=\"1\"/>",
        || {
            published = true;
            Ok(())
        }
    )
    .is_err());
    assert!(!published);
    assert!(od_format::write_reviewed_od(
        path,
        original.doc(),
        original.profile(),
        &Default::default(),
        &Default::default(),
        od_format::OdTemplateDotxWrite::Clear,
        Some(original.disk_revision())
    )
    .is_err());
    assert!(od_format::write_od_file(
        path,
        original.doc(),
        original.profile(),
        &Default::default(),
        None
    )
    .is_err());
    assert_eq!(fs::read(path).unwrap(), bytes);
}

// Canonical stored members, even for negative cases. Avoid test failures
// caused solely by a different compression method or member ordering.
fn stored(entries: &Parts) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap());
    for (name, bytes) in entries {
        writer.start_file(name, options).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn update_manifest(entries: &mut Parts, update: impl FnOnce(&mut Value)) {
    use serde::Serializer;
    let raw = std::str::from_utf8(&entries["manifest.json"]).unwrap();
    let mut value: Value = serde_json::from_str(raw).unwrap();
    update(&mut value);
    let mut members = value.as_object().unwrap().iter().collect::<Vec<_>>();
    members.sort_by_key(|(key, _)| raw.find(&format!("\n  \"{key}\":")).unwrap());
    let mut changed = Vec::new();
    serde_json::Serializer::pretty(&mut changed)
        .collect_map(members)
        .unwrap();
    changed.push(b'\n');
    entries.insert("manifest.json".into(), changed);
}

#[test]
fn malformed_and_downgraded_documents_are_never_partially_exposed_or_rewritten() {
    let dir = TempTestDir::new("multi-body-protection");
    let target = dir.path().join("bad.od");
    for fields in [false, true] {
        let path = dir.path().join(format!("source-{fields}.od"));
        let master = build_master(&shell(), &synthetic(fields)).unwrap();
        let original = seed(&path, &master);
        let bytes = fs::read(&path).unwrap();
        let base = parts(&bytes);
        assert_eq!(stored(&base), bytes);
        let mut roundtrip = base.clone();
        update_manifest(&mut roundtrip, |_| {});
        assert_eq!(stored(&roundtrip), bytes);
        let invalid = |parts: &Parts| assert_blocked(&target, &stored(parts), &original);
        for (key, value) in [
            ("style.json", "{}\n"),
            ("overrides.json", "{\"/name\":\"forged\"}\n"),
        ] {
            let mut parts = base.clone();
            parts.insert(key.into(), value.as_bytes().to_vec());
            invalid(&parts);
        }
        for key in [
            "writingRevision",
            "assetHashes",
            "documentHash",
            "requiredCapabilities",
        ] {
            let mut parts = base.clone();
            update_manifest(&mut parts, |m| {
                m.as_object_mut().unwrap().remove(key);
            });
            invalid(&parts);
        }
        for caps in [
            json!([]),
            json!(["multi-body-v2"]),
            json!(["inline-fields-v1", "multi-body-v1"]),
            json!(["multi-body-v1", "multi-body-v1"]),
        ] {
            let mut parts = base.clone();
            update_manifest(&mut parts, |m| m["requiredCapabilities"] = caps);
            invalid(&parts);
        }
        for key in [
            "template.dotx",
            "doc.xml",
            "manifest.json",
            "style.json",
            "overrides.json",
        ] {
            let mut parts = base.clone();
            parts.remove(key);
            invalid(&parts);
        }
        let mut stripped = base.clone();
        stripped.remove("template.dotx");
        update_manifest(&mut stripped, |m| {
            m["format"] = json!("onedoc-document");
            for k in [
                "writingRevision",
                "documentHash",
                "assetHashes",
                "requiredCapabilities",
            ] {
                m.as_object_mut().unwrap().remove(k);
            }
        });
        invalid(&stripped);
        let mut wrong = base.clone();
        wrong.insert("template.dotx".into(), master.clone());
        update_manifest(&mut wrong, |m| {
            m["writingRevision"] = json!(compute_template_revision(&master))
        });
        invalid(&wrong);
        let raw = std::str::from_utf8(&base["doc.xml"]).unwrap();
        for (from, to) in [
            ("<od-owner", "<bad"),
            ("b_", "fake_"),
            (
                if fields {
                    "Read the instructions."
                } else {
                    "2. Describe each package."
                },
                "Rewritten",
            ),
        ] {
            assert!(raw.contains(from));
            let mut parts = base.clone();
            let changed = raw.replacen(from, to, 1);
            let hash = sha256_hex(changed.as_bytes());
            parts.insert("doc.xml".into(), changed.into_bytes());
            update_manifest(&mut parts, |m| m["documentHash"] = json!(hash));
            invalid(&parts);
        }
        if fields {
            let markers = original
                .policy()
                .form
                .as_ref()
                .unwrap()
                .checked_runs(&original.doc().blocks)
                .unwrap();
            let first = markers[0].field_ref.as_ref().unwrap();
            let second = markers[1].field_ref.as_ref().unwrap();
            let swapped = raw
                .replace(first, "SWAP")
                .replace(second, first)
                .replace("SWAP", second);
            assert_ne!(swapped, raw);
            let mut moved = base.clone();
            update_manifest(&mut moved, |m| {
                m["documentHash"] = json!(sha256_hex(swapped.as_bytes()))
            });
            moved.insert("doc.xml".into(), swapped.into_bytes());
            invalid(&moved);
            let mut parts = base.clone();
            let name = original.assets().keys().next().unwrap();
            parts.insert(name.clone(), png(12));
            update_manifest(&mut parts, |m| {
                m["assetHashes"][name] = json!(sha256_hex(&png(12)))
            });
            invalid(&parts);
            let mut wrong = original.doc().clone();
            wrong.blocks.swap(1, 8);
            let scope = MultiBodyScope {
                owner_ids: vec![
                    original.policy().owners[1].id().into(),
                    original.policy().owners[5].id().into(),
                ],
                ..Default::default()
            };
            assert!(original
                .save(&path, &path, &wrong, original.assets(), &scope)
                .is_err());
        }
        let mut extra = base.clone();
        extra.insert("authoring.zip".into(), master);
        invalid(&extra);
        let mut trailing = bytes.clone();
        trailing.extend_from_slice(b"extra");
        assert_blocked(&target, &trailing, &original);
        assert_blocked(&target, &bytes[..bytes.len() / 2], &original);
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
}

#[test]
fn emit_native_compatibility_pair_and_verify_earlier_reader_controls() {
    let Some(raw) = std::env::var_os("ONEDOC_MULTIBODY_COMPAT_FIXTURES") else {
        return;
    };
    let dir = PathBuf::from(raw);
    assert!(dir.is_absolute());
    let canonical = dir.canonicalize().unwrap();
    assert!(
        canonical.ends_with("workspace")
            && canonical
                .ancestors()
                .nth(2)
                .is_some_and(|p| p.ends_with(".agent-acceptance"))
    );
    for (suffix, fields) in [("", false), ("-with-fields", true)] {
        let master = fs::read(dir.join(format!("master{suffix}.odtpl"))).unwrap();
        assert_eq!(master, build_master(&shell(), &synthetic(fields)).unwrap());
        let path = dir.join(format!("candidate{suffix}.od"));
        seed(&path, &master);
        let checked = check_access(&path, fields);
        let xml = od_format::multi_body_to_xml(checked.policy(), checked.doc()).unwrap();
        write_exclusive_new_file(
            &dir.join(format!("candidate{suffix}.od.xml")),
            xml.as_bytes(),
        )
        .unwrap();
        println!(
            "candidate{suffix}.od {} {}",
            checked.disk_revision(),
            checked.writing_revision()
        );
    }
    for generation in ["76b6789", "771f139", "f0a6ecb"] {
        let controls = dir.join(generation);
        for (name, edges, fields) in [
            ("ordinary", false, false),
            ("protected", true, false),
            ("inline", false, true),
            ("both", true, true),
        ] {
            if (edges && generation == "76b6789") || (fields && generation != "f0a6ecb") {
                continue;
            }
            let path = controls.join(format!("{name}.od"));
            let before = fs::read(&path).unwrap();
            let payload = od_format::read_od_file(&path).unwrap();
            assert!(payload.error.is_none() && !payload.document.blocks.is_empty());
            let template = payload.native_template.unwrap();
            let original_parts = parts(&before);
            assert_eq!(
                original_parts["doc.xml"],
                od_format::document_to_od_xml(
                    &payload.document.blocks,
                    payload.document.fields.as_ref()
                )
                .as_bytes()
            );
            let snapshot = od_format::load_od_template_dotx(&path).unwrap().unwrap();
            assert_eq!(snapshot, original_parts["template.dotx"]);
            assert_eq!(
                template.template_revision,
                Some(compute_template_revision(&snapshot))
            );
            assert_eq!(template.id, payload.document.style_profile_id);
            assert_eq!(
                crate::style_store::compute_style_hash(&payload.template_snapshot),
                payload.manifest.template_hash
            );
            let policy = template.writing_policy.as_ref();
            assert_eq!(policy.is_some(), edges || fields);
            assert_eq!(policy.is_some_and(|p| p.form.is_some()), fields);
            assert_eq!(
                policy.is_some_and(|p| !p.prefix_ids.is_empty() || !p.suffix_ids.is_empty()),
                edges
            );
            assert!(!od_format::extract_od_plain_lines(&path).unwrap().is_empty());
            assert_eq!(before, fs::read(&path).unwrap());
            println!(
                "control {generation} {name} {} blocks, edges={edges}, fields={fields}",
                payload.document.blocks.len()
            );
        }
        for name in ["letter", "inline"] {
            if name == "inline" && generation != "f0a6ecb" {
                continue;
            }
            let path = controls.join(format!("{name}.odtpl"));
            let bytes = fs::read(&path).unwrap();
            let master = authoring::open(&bytes).unwrap();
            assert_eq!(master.form.is_some(), name == "inline");
            assert_eq!(bytes, fs::read(&path).unwrap());
            println!(
                "control {generation} {name}.odtpl {} blocks",
                master.blocks.len()
            );
        }
    }
}
