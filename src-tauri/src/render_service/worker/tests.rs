use super::*;
use crate::common::crypto::sha256_hex;
use crate::test_support::TempTestDir;

#[test]
fn writing_worker_requires_the_queued_digest_even_for_another_zip() {
    let tmp = TempTestDir::new("writing-input-replacement");
    let source = tmp.path().join("queued.docx");
    let copy = tmp.path().join("uuid.docx");
    let original = b"PK\x03\x04original";
    fs::write(&source, original).unwrap();
    let digest = sha256_hex(original);
    assert!(stage_writing_input(&source, &copy, None).is_err());
    assert!(!copy.exists());

    fs::write(&source, b"PK\x03\x04replaced").unwrap();
    inspect_docx_file_header(&source).unwrap();
    let error = stage_writing_input(&source, &copy, Some(&digest)).unwrap_err();
    assert!(error.contains("[OD_REVISION_CONFLICT]"));
}

#[test]
fn writing_worker_only_shares_the_verified_copy_for_reading() {
    let tmp = TempTestDir::new("writing-input-pinned");
    let source = tmp.path().join("queued.docx");
    let copy = tmp.path().join("uuid.docx");
    let bytes = b"PK\x03\x04original";
    fs::write(&source, bytes).unwrap();
    let digest = sha256_hex(bytes);
    let pinned = stage_writing_input(&source, &copy, Some(&digest)).unwrap();
    fs::write(&source, b"PK\x03\x04replaced").unwrap();
    assert_eq!(fs::read(&copy).unwrap(), bytes);
    assert!(fs::write(&copy, b"changed").is_err());
    assert!(fs::rename(&copy, tmp.path().join("moved.docx")).is_err());
    drop(pinned);
    fs::write(&copy, b"existing").unwrap();
    assert!(stage_writing_input(&source, &copy, Some(&digest)).is_err());
    assert_eq!(fs::read(&copy).unwrap(), b"existing");
}
