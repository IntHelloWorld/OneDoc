use super::*;
use crate::test_support::TempTestDir;

#[test]
fn test_g9_atomic_write_creates_overwrites_and_leaves_no_tmp() {
    let tmp = TempTestDir::new("onedoc_g9_fs_io");
    let target = tmp.path().join("nested").join("draft.json");

    atomic_write(&target, b"{\"v\":1}").expect("initial atomic_write failed");
    assert_eq!(fs::read(&target).unwrap(), b"{\"v\":1}");

    atomic_write(&target, b"{\"v\":2,\"ok\":true}").expect("overwrite atomic_write failed");
    assert_eq!(fs::read(&target).unwrap(), b"{\"v\":2,\"ok\":true}");

    let leftover_tmp = fs::read_dir(target.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(leftover_tmp, 0);
}

#[test]
fn test_g9_windows_reserved_names_and_verbatim_paths() {
    for reserved in [
        "CON", "con", "Prn", "AUX", "NUL", "COM1", "COM9", "LPT1", "LPT9",
    ] {
        assert!(
            is_windows_reserved_name(reserved),
            "{reserved} must be flagged as Windows reserved"
        );
    }
    for safe in ["CON1", "COM0", "LPT0", "modern-report", "draft_01"] {
        assert!(
            !is_windows_reserved_name(safe),
            "{safe} must not be flagged as reserved"
        );
    }

    let abs = to_abs_no_verbatim("relative_check.txt").expect("to_abs_no_verbatim failed");
    assert!(abs.is_absolute());
    assert!(!abs.to_string_lossy().starts_with(r"\\?\"));

    #[cfg(target_os = "windows")]
    {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\C:\Users\Demo\doc.od")),
            PathBuf::from(r"C:\Users\Demo\doc.od")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\doc.od")),
            PathBuf::from(r"\\server\share\doc.od")
        );
        assert_eq!(
            to_abs_no_verbatim(r"\\?\UNC\server\share\doc.od").unwrap(),
            PathBuf::from(r"\\server\share\doc.od")
        );
    }
}

#[test]
fn test_write_exclusive_new_file_preserves_external_replacement_and_gates_fallback() {
    let count_tmp_files = |dir: &Path| -> usize {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count()
    };

    // (a1) Staging write/sync failure: private UUID temp file is cleaned up,
    // and any external file created at `target` in the meantime stays completely intact.
    {
        let tmp_dir = TempTestDir::new("onedoc_excl_stage_fail");
        let dir = tmp_dir.path();
        let target = dir.join("stage_target.od");
        let mut hard_link_called = false;
        let mut fallback_called = false;

        let err = write_exclusive_new_file_with_ops(
            &target,
            b"new-staged-payload",
            |f, data| {
                f.write_all(&data[..4])?;
                // External actor creates `target` concurrently before staging fails
                fs::write(&target, b"EXTERNAL_STAGE_REPLACEMENT")?;
                Err(std::io::Error::other("injected stage sync failure"))
            },
            |_tmp, _dst| {
                hard_link_called = true;
                Ok(())
            },
            |_f, _data| {
                fallback_called = true;
                Ok(())
            },
        )
        .expect_err("staging write/sync failure must return Err");

        assert!(err.contains("injected stage sync failure"), "got: {err}");
        assert!(!hard_link_called);
        assert!(!fallback_called);
        assert_eq!(
            count_tmp_files(dir),
            0,
            "private staging .tmp must be removed"
        );
        assert_eq!(
            fs::read(&target).unwrap(),
            b"EXTERNAL_STAGE_REPLACEMENT",
            "external file at target must NEVER be deleted on staging failure"
        );
    }

    // (a2) Fallback (Unsupported hard_link) write/sync failure when external actor replaces `target`:
    // failure cleanup MUST NOT unconditionally unlink `target` by path!
    {
        let tmp_dir = TempTestDir::new("onedoc_excl_fallback_replace");
        let dir = tmp_dir.path();
        let target = dir.join("fallback_target.md");
        let moved_aside = dir.join("moved_aside_original.md");
        let mut fallback_called = false;

        let err = write_exclusive_new_file_with_ops(
            &target,
            b"new-fallback-payload",
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
            |_tmp, _dst| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    "simulated FAT32 hard_link unsupported",
                ))
            },
            |f, data| {
                fallback_called = true;
                f.write_all(&data[..4])?;
                // External actor replaces `target` path with a brand new file while our handle is open
                fs::rename(&target, &moved_aside)?;
                fs::write(&target, b"EXTERNAL_FALLBACK_REPLACEMENT")?;
                Err(std::io::Error::other("injected fallback sync failure"))
            },
        )
        .expect_err("fallback write/sync failure must return Err");

        assert!(err.contains("injected fallback sync failure"), "got: {err}");
        assert!(fallback_called);
        assert_eq!(count_tmp_files(dir), 0, "staging .tmp must be removed");
        assert!(
            target.exists(),
            "external replacement file at target MUST NOT be deleted after fallback failure"
        );
        assert_eq!(
            fs::read(&target).unwrap(),
            b"EXTERNAL_FALLBACK_REPLACEMENT",
            "external replacement bytes must remain completely intact"
        );
    }

    // (b) Non-Unsupported hard_link errors (PermissionDenied, generic IO) MUST fail directly
    // without entering destructive direct-write fallback.
    {
        let tmp_dir = TempTestDir::new("onedoc_excl_no_blind_fallback");
        let dir = tmp_dir.path();
        let target_perm = dir.join("perm_denied.od");
        let mut fallback_called = false;

        let perm_err = write_exclusive_new_file_with_ops(
            &target_perm,
            b"payload-perm",
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
            |_tmp, _dst| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "injected link permission denied",
                ))
            },
            |_f, _data| {
                fallback_called = true;
                Ok(())
            },
        )
        .expect_err("PermissionDenied from hard_link must fail directly");

        assert!(
            !perm_err.starts_with("[ALREADY_EXISTS]"),
            "unexpected ALREADY_EXISTS: {perm_err}"
        );
        assert!(
            perm_err.contains("injected link permission denied"),
            "got: {perm_err}"
        );
        assert!(
            !fallback_called,
            "PermissionDenied must NEVER fall back to direct create_new write"
        );
        assert!(
            !target_perm.exists(),
            "target must NOT be created when hard_link fails with PermissionDenied"
        );
        assert_eq!(count_tmp_files(dir), 0);

        let target_other = dir.join("other_err.od");
        let other_err = write_exclusive_new_file_with_ops(
            &target_other,
            b"payload-other",
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
            |_tmp, _dst| Err(std::io::Error::other("injected transient link error")),
            |_f, _data| {
                fallback_called = true;
                Ok(())
            },
        )
        .expect_err("generic IO error from hard_link must fail directly");

        assert!(
            other_err.contains("injected transient link error"),
            "got: {other_err}"
        );
        assert!(
            !fallback_called,
            "generic IO error must NEVER fall back to direct create_new write"
        );
        assert!(!target_other.exists());
        assert_eq!(count_tmp_files(dir), 0);
    }

    // (c) Explicit Unsupported hard_link errors DO fall back safely, remain exclusive,
    // and clean up staging .tmp files.
    {
        let tmp_dir = TempTestDir::new("onedoc_excl_unsupported_fallback");
        let dir = tmp_dir.path();
        let target = dir.join("unsupported_ok.md");

        let mut unsupported_errors: Vec<std::io::Error> = vec![std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "unsupported kind",
        )];
        #[cfg(windows)]
        {
            unsupported_errors.push(std::io::Error::from_raw_os_error(1)); // ERROR_INVALID_FUNCTION
            unsupported_errors.push(std::io::Error::from_raw_os_error(50)); // ERROR_NOT_SUPPORTED
        }
        for err in &unsupported_errors {
            assert!(
                is_hard_link_unsupported_error(err),
                "expected unsupported classification for {err:?}"
            );
        }
        assert!(!is_hard_link_unsupported_error(&std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "denied"
        )));
        #[cfg(windows)]
        assert!(!is_hard_link_unsupported_error(
            &std::io::Error::from_raw_os_error(5)
        ));

        // 1. Fresh fallback succeeds
        write_exclusive_new_file_with_ops(
            &target,
            b"fallback-success-bytes",
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
            |_tmp, _dst| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    "no hard links",
                ))
            },
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
        )
        .expect("explicit Unsupported hard_link should succeed via create_new fallback");
        assert_eq!(fs::read(&target).unwrap(), b"fallback-success-bytes");
        assert_eq!(count_tmp_files(dir), 0);

        // 2. Fallback on already-existing target still returns [ALREADY_EXISTS] without overwriting
        let exists_err = write_exclusive_new_file_with_ops(
            &target,
            b"must-not-overwrite",
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
            |_tmp, _dst| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    "no hard links",
                ))
            },
            |f, data| {
                f.write_all(data)?;
                f.sync_all()
            },
        )
        .expect_err("fallback create_new must reject existing file");
        assert!(
            exists_err.starts_with("[ALREADY_EXISTS]"),
            "expected [ALREADY_EXISTS], got: {exists_err}"
        );
        assert_eq!(fs::read(&target).unwrap(), b"fallback-success-bytes");
        assert_eq!(count_tmp_files(dir), 0);
    }
}
