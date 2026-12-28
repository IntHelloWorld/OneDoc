use super::*;
use crate::{document::DocBlock, storage};
use serde_json::json;
use std::fs;
use std::os::windows::fs::OpenOptionsExt;
use tempfile::tempdir;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

fn draft() -> Document {
    let mut document = crate::workspace::initial_documents().unwrap().0;
    document.name = "三月 / 监测结果".into();
    document.blocks.push(DocBlock::Paragraph {
        id: "reading".into(),
        text: "第 1 周的测量结果。".into(),
    });
    document
}

fn payload(document: &Document) -> Export {
    Export {
        document_json: serde_json::to_string(document).unwrap(),
        preview_docx: STANDARD.encode(docx::compile(document).unwrap()),
    }
}

fn no_dialog(_: &Path) -> Result<bool, String> {
    panic!("a new, unsupported or unavailable target must not prompt for replacement");
}

fn no_picker(_: &str) -> Result<Option<PathBuf>, String> {
    panic!("invalid or stale preview must fail before prompting");
}

#[test]
fn picker_suggestions_never_include_paths_devices_or_ambiguous_suffixes() {
    for (name, expected) in [
        ("三月 / 监测结果", "三月 _ 监测结果.docx"),
        ("report.DOCX", "report.docx"),
        ("a:b?c*", "a_b_c_.docx"),
        ("...", "文档.docx"),
        ("CON", "_CON.docx"),
        ("LPT1.txt", "_LPT1.txt.docx"),
        ("com¹", "_com¹.docx"),
        ("draft\u{202e}txt", "draft_txt.docx"),
    ] {
        assert_eq!(suggestion(name), expected);
    }
    for args in [
        json!({"documentJson":"{}","previewDocx":"AA==","path":"E:\\outside.docx"}),
        json!({"documentJson":"{}","previewDocx":null}),
        json!({"documentJson":{},"previewDocx":"AA=="}),
    ] {
        assert!(Export::deserialize(&args).is_err());
    }
}

#[test]
fn invalid_or_stale_preview_is_rejected_before_the_native_picker() {
    let empty = crate::workspace::initial_documents().unwrap().0;
    assert!(deliver(payload(&empty), no_picker, no_dialog)
        .unwrap_err()
        .contains("正文为空"));
    let initial = draft();
    let mut changed = initial.clone();
    changed.template.page.top_mm += 1;
    let mut request = payload(&initial);
    request.document_json = serde_json::to_string(&changed).unwrap();
    assert_eq!(deliver(request, no_picker, no_dialog).unwrap_err(), STALE);
    let mut changed_text = initial.clone();
    changed_text.blocks.push(DocBlock::Paragraph {
        id: "p2".into(),
        text: "新内容".into(),
    });
    let mut request = payload(&initial);
    request.document_json = serde_json::to_string(&changed_text).unwrap();
    assert_eq!(deliver(request, no_picker, no_dialog).unwrap_err(), STALE);
    let mut invalid = initial.clone();
    invalid.version = 2;
    let mut request = payload(&initial);
    request.document_json = serde_json::to_string(&invalid).unwrap();
    assert!(deliver(request, no_picker, no_dialog).is_err());
    let mut bytes = docx::compile(&initial).unwrap();
    bytes[52] ^= 1;
    for mismatch in [String::new(), "not-base64".into(), STANDARD.encode(&bytes)] {
        let mut request = payload(&initial);
        request.preview_docx = mismatch;
        assert_eq!(deliver(request, no_picker, no_dialog).unwrap_err(), STALE);
    }
}

#[test]
fn cancellation_and_two_confirmed_versions_deliver_exact_preview_bytes() {
    let root = tempdir().unwrap();
    let path = root.path().join("监测结果.docx");
    let document = draft();
    let cancelled = deliver(
        payload(&document),
        |name| {
            assert_eq!(name, "三月 _ 监测结果.docx");
            Ok(None)
        },
        no_dialog,
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(cancelled).unwrap(),
        json!({"status":"cancelled"})
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);

    let save = |_: &str| Ok(Some(path.clone()));
    let first = crate::workspace::initial_documents().unwrap().1;
    let exported = deliver(payload(&first), save, no_dialog).unwrap();
    assert_eq!(
        serde_json::to_value(exported).unwrap(),
        json!({"status":"saved","path":path})
    );
    let original = docx::compile(&first).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);

    let cancelled = deliver(payload(&document), save, |selected| {
        assert_eq!(selected, path);
        Ok(false)
    })
    .unwrap();
    assert_eq!(
        serde_json::to_value(cancelled).unwrap(),
        json!({"status":"cancelled"})
    );
    assert_eq!(fs::read(&path).unwrap(), original);

    let accepted = deliver(payload(&document), save, |selected| {
        assert_eq!(selected, path);
        Ok(true)
    })
    .unwrap();
    assert!(matches!(accepted, Delivery::Saved { .. }));
    assert_eq!(fs::read(&path).unwrap(), docx::compile(&document).unwrap());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn wrong_extensions_nonlocal_paths_and_links_never_reach_the_prompt() {
    let root = tempdir().unwrap();
    let invalid = [
        root.path().join("other.doc"),
        root.path().join("new.docx:stream.docx"),
        root.path().join("missing").join("output.docx"),
        root.path().join("aux.docx"),
        root.path().join("image.jpeg"),
        PathBuf::from(r"\\server\share\test.docx"),
        PathBuf::from(r"\\?\C:\output.docx"),
        PathBuf::from(r"\\.\C:\output.docx"),
        PathBuf::from(r"C:\a\..\other.docx"),
        PathBuf::from("relative.docx"),
    ];
    for path in invalid {
        assert!(
            destination::Target::inspect(&path).is_err(),
            "{}",
            path.display()
        );
    }
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    let original = root.path().join("original.docx");
    let link = root.path().join("linked.docx");
    let bytes = docx::compile(&draft()).unwrap();
    fs::write(&original, &bytes).unwrap();
    fs::hard_link(&original, &link).unwrap();
    assert!(deliver(payload(&draft()), |_| Ok(Some(link)), no_dialog).is_err());
    assert_eq!(fs::read(original).unwrap(), bytes);
}

#[test]
fn a_junction_ancestor_cannot_redirect_an_export() {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let root = tempdir().unwrap();
    let external = tempdir().unwrap();
    let link = root.path().join("linked");
    let destination = link.join("nested").join("test.docx");
    fs::create_dir(external.path().join("nested")).unwrap();
    let system = std::env::var_os("SystemRoot").unwrap();
    let powershell = Path::new(&system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let result = std::process::Command::new(powershell)
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
            "New-Item -ItemType Junction -Path $env:LINK -Target $env:TARGET -ErrorAction Stop | Out-Null"])
        .env("LINK", &link)
        .env("TARGET",external.path())
        .status().unwrap();
    assert!(result.success());
    assert!(deliver(payload(&draft()), |_| Ok(Some(destination)), no_dialog).is_err());
    assert!(!external.path().join("nested/test.docx").exists());
}

#[test]
fn edited_foreign_and_wrongly_packaged_outputs_are_preserved_even_with_a_marker() {
    let root = tempdir().unwrap();
    let path = root.path().join("output.docx");
    let source = docx::compile(&draft()).unwrap();
    let mut edited = source.clone();
    edited[46] ^= 1;
    assert!(!docx::unchanged_export(&edited));
    let unmarked = {
        let mut bytes = source.clone();
        let eocd = bytes
            .windows(4)
            .rposition(|signature| signature == b"PK\x05\x06")
            .unwrap();
        bytes.truncate(eocd + 22);
        bytes[eocd + 20..].fill(0);
        bytes
    };
    // A checksum alone is insufficient. Reject unexpected parts and inflated
    // declared sizes even after recomputing the digest of a modified archive.
    let reseal = |bytes: &mut Vec<u8>| {
        let digest = bytes.len() - 64;
        let end = bytes
            .windows(4)
            .rposition(|signature| signature == b"PK\x05\x06")
            .unwrap()
            + 22;
        let value = storage::revision(&bytes[..end]);
        bytes[digest..].copy_from_slice(value.as_bytes());
        assert!(docx::unchanged_export(bytes));
    };
    let mut foreign = source.clone();
    let styles = b"word/styles.xml";
    let parts = foreign
        .windows(styles.len())
        .enumerate()
        .filter_map(|(offset, name)| (name == styles).then_some(offset))
        .collect::<Vec<_>>();
    assert_eq!(parts.len(), 2);
    for at in parts {
        foreign[at..at + styles.len()].copy_from_slice(b"word/unsafe.xml");
    }
    reseal(&mut foreign);
    let mut inflated = source.clone();
    let offset = inflated
        .windows(4)
        .position(|s| s == b"PK\x01\x02")
        .unwrap();
    inflated[offset + 24..offset + 28].copy_from_slice(&(2u32 << 30).to_le_bytes());
    reseal(&mut inflated);
    for bytes in [
        b"unrelated file".to_vec(),
        edited,
        unmarked,
        foreign,
        inflated,
    ] {
        fs::write(&path, &bytes).unwrap();
        assert!(deliver(payload(&draft()), |_| Ok(Some(path.clone())), no_dialog).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_PACKAGE as u64 + 1)
        .unwrap();
    assert!(destination::Target::inspect(&path).is_err());
    assert_eq!(fs::metadata(path).unwrap().len(), MAX_PACKAGE as u64 + 1);
}

#[test]
fn recheck_binds_to_the_exact_confirmed_file_and_new_outputs_never_clobber() {
    let root = tempdir().unwrap();
    let path = root.path().join("output.docx");
    let first = draft();
    let bytes = docx::compile(&first).unwrap();
    let new_target = destination::Target::inspect(&path).unwrap();
    fs::write(&path, "created after selection").unwrap();
    assert!(new_target.publish(&bytes).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"created after selection");

    let choose = |_: &str| Ok(Some(path.clone()));
    fs::write(&path, &bytes).unwrap();
    assert!(deliver(payload(&first), choose, |file| {
        fs::write(file, "changed during confirmation").unwrap();
        Ok(true)
    })
    .is_err());
    assert_eq!(fs::read(&path).unwrap(), b"changed during confirmation");

    fs::write(&path, &bytes).unwrap();
    let copy = root.path().join("previous.docx");
    assert!(deliver(payload(&first), choose, |file| {
        fs::rename(file, &copy).unwrap();
        fs::write(file, &bytes).unwrap();
        Ok(true)
    })
    .is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    let moved = root.path().join("moved.docx");
    assert!(deliver(payload(&first), choose, |file| {
        fs::rename(file, &moved).unwrap();
        Ok(true)
    })
    .is_err());
    assert!(!path.exists());
    assert_eq!(fs::read(moved).unwrap(), bytes);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
}

#[test]
fn a_real_windows_rename_failure_preserves_the_previous_export_and_cleans_the_stage() {
    let root = tempdir().unwrap();
    let path = root.path().join("output.docx");
    let bytes = docx::compile(&draft()).unwrap();
    fs::write(&path, &bytes).unwrap();
    let _held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .unwrap();
    let mut changed = draft();
    changed.template.page.top_mm += 1;
    let mut confirmed = false;
    let result = deliver(
        payload(&changed),
        |_| Ok(Some(path.clone())),
        |_| {
            confirmed = true;
            Ok(true)
        },
    );
    assert!(confirmed);
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}
