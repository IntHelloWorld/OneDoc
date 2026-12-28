use super::*;
use crate::template::{Outline, ReviewState};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

const ID_A: &str = "tpl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ID_B: &str = "tpl_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ID_C: &str = "tpl_cccccccccccccccccccccccccccccccc";

fn snapshot(id: &str, name: &str) -> Template {
    let mut template: Template =
        validation::decode(include_bytes!("../../../resources/report.json")).unwrap();
    template.id = id.to_owned();
    template.name = name.to_owned();
    template
}

fn encode(template: &Template) -> String {
    serde_json::to_string(template).unwrap()
}

fn path(root: &Path, id: &str) -> std::path::PathBuf {
    root.join("templates").join(format!("{id}.odnt"))
}

#[test]
fn native_library_round_trips_independent_styles_and_persists_review_progress() {
    let app = tempdir().unwrap();
    let root = app.path();
    let mut custom = snapshot(ID_A, "技术报告");
    custom.review.title = ReviewState::Confirmed;
    custom.review.table = ReviewState::Unused;
    custom.groups.body.first_line_chars = 1.5;
    // The WebView compares its numeric inputs with the exact saved values.
    custom.groups.body.line_spacing = 1.1818181818181819;
    custom.groups.heading1.font.size_pt = 21.0;
    custom.groups.table.header.bold = false;
    custom.groups.figure_caption.size_pt = 13.;
    custom.numbering.headings = Outline::Chinese;
    custom.page.right_mm = 18;
    let created = save(root, &encode(&custom), None).unwrap();
    let bytes = fs::read(path(root, ID_A)).unwrap();
    assert_eq!(storage::revision(&bytes), created.revision);
    assert_eq!(created.revision.len(), 64);
    let raw: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(raw, serde_json::to_value(&custom).unwrap());
    assert!(raw.get("blocks").is_none());
    assert!(!String::from_utf8(bytes).unwrap().contains("水质监测"));
    let mut reopened = list(root).unwrap();
    assert!(reopened.issues.is_empty());
    let stored = reopened.entries.pop().unwrap();
    assert_eq!(stored.template, custom);
    assert_eq!(stored.revision, created.revision);

    let mut changed = serde_json::to_value(custom).unwrap();
    changed["name"] = json!("按月汇总");
    for review in changed["review"].as_object_mut().unwrap().values_mut() {
        *review = json!("unused");
    }
    let updated = save(root, &changed.to_string(), Some(&stored.revision)).unwrap();
    assert_ne!(updated.revision, stored.revision);
    let reopened = list(root).unwrap();
    assert_eq!(reopened.entries.len(), 1);
    assert_eq!(
        serde_json::to_value(&reopened.entries[0].template).unwrap(),
        changed
    );
    assert!(!serde_json::to_string(&reopened).unwrap().contains(":null"));
}

#[test]
fn input_contract_accepts_omission_and_rejects_explicit_null_or_extra_paths() {
    let payload = json!({"templateJson":"{}"});
    assert!(SaveRequest::deserialize(&payload)
        .unwrap()
        .expected_revision
        .is_none());
    for invalid in [
        json!({"templateJson":"{}", "expectedRevision":null}),
        json!({"templateJson":"{}", "path":"outside.odnt"}),
        json!({"templateJson":"{}", "expectedRevision":false}),
        json!({"templateJson":{}}),
    ] {
        assert!(SaveRequest::deserialize(&invalid).is_err());
    }
}

#[test]
fn only_generated_custom_ids_and_unique_names_are_writable() {
    let app = tempdir().unwrap();
    let root = app.path();
    for id in [
        "../outside",
        "report",
        "brief",
        "tpl_123",
        "tpl_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "tpl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
    ] {
        assert!(
            save(root, &encode(&snapshot(id, "A")), None).is_err(),
            "{id}"
        );
    }
    for bytes in [
        include_bytes!("../../../resources/report.json").as_slice(),
        include_bytes!("../../../resources/brief.json").as_slice(),
    ] {
        let mut preset: Template = validation::decode(bytes).unwrap();
        preset.id = ID_A.to_owned();
        assert!(save(root, &encode(&preset), None).is_err());
    }
    assert!(list(root).unwrap().entries.is_empty());
    let first = snapshot(ID_A, "Beta");
    let second = snapshot(ID_B, "alpha");
    let entry = save(root, &encode(&first), None).unwrap();
    save(root, &encode(&second), None).unwrap();
    assert!(save(root, &encode(&snapshot(ID_C, "ALPHA")), None).is_err());
    assert!(save(
        root,
        &encode(&snapshot(ID_A, "ALPHA")),
        Some(&entry.revision)
    )
    .is_err());
    let sorted = list(root).unwrap();
    assert_eq!(sorted.entries[0].template, second);
    assert_eq!(sorted.entries[1].template, first);
}

#[test]
fn stale_or_incompatible_destinations_survive_create_and_update_requests() {
    let app = tempdir().unwrap();
    let root = app.path();
    let initial = snapshot(ID_A, "Draft");
    let entry = save(root, &encode(&initial), None).unwrap();
    let replacement = encode(&snapshot(ID_A, "Revised"));
    let destination = path(root, ID_A);
    let mut future = initial.clone();
    future.version = 2;
    for data in [
        encode(&initial) + "\n",
        encode(&future),
        encode(&snapshot(ID_B, "Different file")),
        "invalid".to_string(),
        " ".repeat(Entry::MAX_BYTES as usize + 1),
    ] {
        fs::write(&destination, &data).unwrap();
        assert!(save(root, &replacement, None).is_err());
        assert!(save(root, &replacement, Some(&entry.revision)).is_err());
        if data != encode(&initial) + "\n" {
            assert!(save(
                root,
                &replacement,
                Some(&storage::revision(data.as_bytes()))
            )
            .is_err());
        }
        assert_eq!(fs::read_to_string(&destination).unwrap(), data);
    }
    let moved = root.join("removed.odnt");
    fs::rename(&destination, &moved).unwrap();
    assert!(save(root, &replacement, Some(&entry.revision)).is_err());
    assert!(!destination.exists());
    assert!(moved.exists());
}

#[test]
fn valid_entries_remain_available_alongside_explicit_file_warnings() {
    let app = tempdir().unwrap();
    let root = app.path();
    save(root, &encode(&snapshot(ID_A, "Test")), None).unwrap();
    let mut future = snapshot(ID_B, "Future");
    future.version = 2;
    fs::write(path(root, ID_B), encode(&future)).unwrap();
    fs::write(path(root, ID_C), encode(&snapshot(ID_B, "Unrelated"))).unwrap();
    fs::write(root.join("templates/invalid.odnt"), "invalid").unwrap();
    fs::write(root.join("templates/ignore.odn"), "unrelated").unwrap();
    let library = list(root).unwrap();
    assert_eq!(library.entries.len(), 1);
    assert_eq!(library.issues.len(), 3);
    assert!(library
        .issues
        .iter()
        .any(|s| s.contains("不支持的样式模板版本 2")));
    assert!(library.issues.iter().any(|s| s.contains("不一致")));
    assert!(library.issues.iter().any(|s| s.contains("invalid.odnt")));
}

#[test]
fn concurrent_writers_cannot_both_create_the_same_name() {
    let app = tempdir().unwrap();
    let root = app.path();
    let dir = root.join("templates");
    list(root).unwrap();
    let held = storage::writer(&dir).unwrap();
    assert!(save(root, &encode(&snapshot(ID_A, "Locked")), None).is_err());
    drop(held);
    let barrier = std::sync::Barrier::new(2);
    let create = |id| {
        let payload = encode(&snapshot(id, "Concurrent"));
        barrier.wait();
        save(root, &payload, None).is_ok()
    };
    std::thread::scope(|scope| {
        let a = scope.spawn(|| create(ID_A));
        let b = scope.spawn(|| create(ID_B));
        assert_ne!(a.join().unwrap(), b.join().unwrap());
    });
    let library = list(root).unwrap();
    assert_eq!(library.entries.len(), 1);
    assert!(library.issues.is_empty());
}

#[test]
#[cfg(windows)]
fn windows_directory_and_failed_publication_preserve_the_previous_file() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let app = tempdir().unwrap();
    let root = app.path();
    let initial = snapshot(ID_A, "Existing");
    let entry = save(root, &encode(&initial), None).unwrap();
    let directory = root.join("templates");
    let _dir = storage::directory(&directory).unwrap();
    assert!(fs::rename(&directory, root.join("swapped")).is_err());
    let file = path(root, ID_A);
    let _held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&file)
        .unwrap();
    let replacement = encode(&snapshot(ID_A, "Replace"));
    assert!(save(root, &replacement, Some(&entry.revision)).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), encode(&initial));
    assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
}

#[cfg(windows)]
fn link_directory(target: &Path, link: &Path) {
    // NTFS junctions exercise reparse-point handling even without permission
    // to create symbolic links. Both paths belong to this test's temp dirs.
    use std::os::windows::process::CommandExt;
    let system = std::env::var_os("SystemRoot").unwrap();
    let powershell = Path::new(&system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let status = std::process::Command::new(powershell)
        .creation_flags(0x08000000)
        .args(["-NoLogo","-NoProfile","-NonInteractive","-Command",
          "New-Item -ItemType Junction -Path $env:TEST_LINK -Target $env:TEST_TARGET -ErrorAction Stop | Out-Null"])
        .env("TEST_TARGET",target)
        .env("TEST_LINK",link)
        .status().unwrap();
    assert!(status.success());
}

#[cfg(unix)]
fn link_directory(target: &Path, link: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn linked_files_and_directories_cannot_redirect_a_save() {
    let app = tempdir().unwrap();
    let root = app.path();
    let outside = tempdir().unwrap();
    let payload = encode(&snapshot(ID_A, "External"));
    let revision = storage::revision(payload.as_bytes());
    let file = outside.path().join("external.odnt");
    fs::write(&file, &payload).unwrap();
    list(root).unwrap();
    let link = path(root, ID_A);
    #[cfg(windows)]
    link_directory(outside.path(), &link);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&file, &link).unwrap();
    let library = list(root).unwrap();
    assert_eq!(library.issues.len(), 1);
    assert!(library.entries.is_empty());
    assert!(save(root, &payload, None).is_err());
    assert!(save(root, &payload, Some(&revision)).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), payload);
    let second = tempdir().unwrap();
    link_directory(outside.path(), &second.path().join("templates"));
    assert!(list(second.path()).is_err());
    assert!(save(second.path(), &payload, None).is_err());
    assert!(!outside.path().join(format!("{ID_A}.odnt")).exists());
}

#[cfg(windows)]
#[test]
fn temporarily_locked_template_is_reported_and_cannot_be_duplicated() {
    use std::os::windows::fs::OpenOptionsExt;
    let app = tempdir().unwrap();
    let root = app.path();
    save(root, &encode(&snapshot(ID_A, "Concurrent")), None).unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(path(root, ID_A))
        .unwrap();
    assert_eq!(list(root).unwrap().issues.len(), 1);
    assert!(save(root, &encode(&snapshot(ID_B, "Concurrent")), None).is_err());
    drop(held);
    assert_eq!(list(root).unwrap().entries.len(), 1);
    fs::write(path(root, ID_C), "broken").unwrap();
    save(root, &encode(&snapshot(ID_B, "Other")), None).unwrap();
    assert_eq!(list(root).unwrap().entries.len(), 2);
}
