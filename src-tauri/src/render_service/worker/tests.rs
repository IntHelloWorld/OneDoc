use super::*;
use crate::common::crypto::sha256_hex;
use crate::test_support::TempTestDir;

#[test]
fn switching_to_libreoffice_reports_release_before_rendering() {
    use super::super::protocol::{parse_worker_outbound_line, WorkerOutboundFrame};
    let mut session = WorkerComSession::new();
    let mut out = Vec::new();
    session.release_host(RenderEngineKind::LibreOffice, 81, &mut out);
    let line = std::str::from_utf8(&out).unwrap();
    let WorkerOutboundFrame::Pids(event) = parse_worker_outbound_line(line).unwrap() else {
        panic!("expected a PID release");
    };
    assert_eq!(event.id, 81);
    assert_eq!(event.engine, RenderEngineKind::LibreOffice);
    assert!(event.word_pid.is_none() && event.pids.is_empty());
}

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
