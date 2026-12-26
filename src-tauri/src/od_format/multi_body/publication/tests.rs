use super::*;
use crate::test_support::TempTestDir;
use std::sync::Barrier;
use Target::{Create, ReplaceSource};

const ORIGINAL: &[u8] = b"checked source";
const OUTPUT: &[u8] = b"complete candidate";
const OTHER: &[u8] = b"external writer";

fn pin(path: &Path) -> String {
    fingerprint(&mut File::open(path).unwrap()).unwrap()
}

fn capture(path: &Path) -> Binding {
    Binding::capture(path, &File::open(path).unwrap()).unwrap()
}

fn assert_count(dir: &Path, count: usize) {
    let files: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|f| f.unwrap().file_name())
        .collect();
    assert_eq!(files.len(), count, "unexpected files: {files:?}");
}

#[test]
fn only_the_exact_source_path_and_revision_authorize_replacement() {
    let dir = TempTestDir::new("multi-body-publish");
    let file = dir.path().join("source.od");
    let copy = dir.path().join("copy.od");
    let binding = publish(Create(&file), ORIGINAL, None).unwrap();
    assert_eq!(binding, capture(&file));
    let rev = pin(&file);
    assert!(publish(Create(&file), OTHER, None)
        .unwrap_err()
        .starts_with("[ALREADY_EXISTS]"));
    assert!(publish(ReplaceSource, OTHER, Some((&binding, ""))).is_err());
    let copied = publish(Create(&copy), OUTPUT, Some((&binding, &rev))).unwrap();
    assert_eq!(copied, capture(&copy));
    assert_ne!(copied, binding);
    assert!(publish(Create(&copy), OTHER, Some((&binding, &rev))).is_err());
    assert_eq!(fs::read(&copy).unwrap(), OUTPUT);
    assert_eq!(fs::read(&file).unwrap(), ORIGINAL);
    let saved = publish(ReplaceSource, OTHER, Some((&binding, &rev))).unwrap();
    assert_eq!(saved, capture(&file));
    assert_ne!(saved, binding);
    assert!(publish(ReplaceSource, OUTPUT, Some((&binding, &rev))).is_err());
    let fresh = dir.path().join("fresh.od");
    assert!(publish(Create(&fresh), OUTPUT, Some((&binding, &rev))).is_err());
    assert!(publish(Create(&fresh), OUTPUT, Some((&saved, &rev))).is_err());
    assert_eq!(fs::read(&file).unwrap(), OTHER);
    assert_count(dir.path(), 2);
}

#[test]
fn unchanged_save_keeps_the_file_object_and_still_refuses_an_identical_replacement() {
    let dir = TempTestDir::new("multi-body-no-op");
    let target = dir.path().join("source.od");
    let copy = dir.path().join("copy.od");
    let binding = publish(Create(&target), ORIGINAL, None).unwrap();
    let rev = pin(&target);
    for _ in 0..2 {
        let saved = publish_with(ReplaceSource, ORIGINAL, Some((&binding, &rev)), |_| {
            panic!("unchanged content must not stage or replace anything")
        })
        .unwrap();
        assert_eq!(saved, binding);
        assert_eq!(saved, capture(&target));
    }
    let changed = publish(ReplaceSource, OUTPUT, Some((&binding, &rev))).unwrap();
    let updated = pin(&target);
    fs::copy(&target, &copy).unwrap();
    assert!(Binding::capture(&target, &File::open(&copy).unwrap()).is_err());
    assert!(publish(Create(&copy), OTHER, Some((&changed, &updated))).is_err());
    fs::rename(&target, dir.path().join("other.od")).unwrap();
    fs::rename(&copy, &target).unwrap();
    assert_eq!(pin(&target), updated);
    assert_ne!(capture(&target), changed);
    for bytes in [OUTPUT, OTHER] {
        assert!(publish(ReplaceSource, bytes, Some((&changed, &updated))).is_err());
        assert!(publish(Create(&copy), bytes, Some((&changed, &updated))).is_err());
    }
    assert_eq!(fs::read(&target).unwrap(), OUTPUT);
    assert_count(dir.path(), 2);
}

#[test]
fn stale_or_replaced_sources_during_staging_cannot_authorize_either_write() {
    for save_as in [false, true] {
        for replace_object in [false, true] {
            let dir = TempTestDir::new("multi-body-replaced");
            let source = dir.path().join("source.od");
            let copy = dir.path().join("copy.od");
            let target = if save_as {
                Create(&copy)
            } else {
                ReplaceSource
            };
            fs::write(&source, ORIGINAL).unwrap();
            let rev = pin(&source);
            let binding = capture(&source);
            let result = publish_with(target, OUTPUT, Some((&binding, &rev)), |stage| {
                stage.write_all(OUTPUT)?;
                if replace_object {
                    // The disk revision alone cannot detect replacement by an
                    // identical file while the candidate is being prepared.
                    fs::rename(&source, dir.path().join("old.od")).unwrap();
                    fs::write(&source, ORIGINAL).unwrap();
                } else {
                    fs::write(&source, OTHER).unwrap();
                }
                Ok(())
            });
            assert!(result.unwrap_err().starts_with("[OD_REVISION_CONFLICT]"));
            assert_eq!(
                fs::read(&source).unwrap(),
                if replace_object { ORIGINAL } else { OTHER }
            );
            assert!(!copy.exists());
            assert_count(dir.path(), 1 + usize::from(replace_object));
        }
    }
}

#[test]
fn destination_created_after_review_is_preserved_byte_for_byte() {
    let dir = TempTestDir::new("multi-body-destination");
    let source = dir.path().join("source.od");
    let target = dir.path().join("copy.od");
    fs::write(&source, ORIGINAL).unwrap();
    let rev = pin(&source);
    let binding = capture(&source);
    let result = publish_with(Create(&target), OUTPUT, Some((&binding, &rev)), |stage| {
        stage.write_all(OUTPUT)?;
        fs::write(&target, OTHER)
    });
    assert!(result.unwrap_err().starts_with("[ALREADY_EXISTS]"));
    assert_eq!(fs::read(&target).unwrap(), OTHER);
    assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
    assert_count(dir.path(), 2);
}

#[test]
fn simultaneous_creators_publish_one_complete_winner() {
    let dir = TempTestDir::new("multi-body-concurrent");
    let target = dir.path().join("winner.od");
    let barrier = Barrier::new(4);
    let results = std::thread::scope(|scope| {
        let workers: Vec<_> = (1..=4u8)
            .map(|byte| {
                let (target, barrier) = (&target, &barrier);
                scope.spawn(move || {
                    let bytes = vec![byte; 64 * 1024 + 7];
                    barrier.wait();
                    let result = publish(Create(target), &bytes, None);
                    (bytes, result)
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|w| w.join().unwrap())
            .collect::<Vec<_>>()
    });
    let mut wins = 0;
    for (bytes, result) in results {
        match result {
            Ok(winner) => {
                assert_eq!(winner, capture(&target));
                assert_eq!(fs::read(&target).unwrap(), bytes);
                wins += 1;
            }
            Err(e) => assert!(e.starts_with("[ALREADY_EXISTS]"), "{e}"),
        }
    }
    assert_eq!(wins, 1);
    assert_count(dir.path(), 1);
}

#[test]
fn partial_or_corrupted_staging_never_changes_a_destination() {
    let dir = TempTestDir::new("multi-body-staging");
    let source = dir.path().join("source.od");
    let copy = dir.path().join("copy.od");
    fs::write(&source, ORIGINAL).unwrap();
    let rev = pin(&source);
    let binding = capture(&source);
    for target in [ReplaceSource, Create(&copy)] {
        for error in [true, false] {
            let result = publish_with(target, OUTPUT, Some((&binding, &rev)), |stage| {
                if error {
                    stage.write_all(&OUTPUT[..3])?;
                    return Err(io::Error::other("disk full"));
                }
                let mut corrupt = OUTPUT.to_owned();
                corrupt[0] ^= 1;
                stage.write_all(&corrupt)
            });
            assert!(result.is_err());
            assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
            assert!(!copy.exists());
            assert_count(dir.path(), 1);
        }
    }
}

#[test]
fn hard_link_aliases_are_refused_even_with_the_right_revision() {
    let dir = TempTestDir::new("multi-body-hard-link");
    let source = dir.path().join("source.od");
    let alias = dir.path().join("alias.od");
    fs::write(&source, ORIGINAL).unwrap();
    let rev = pin(&source);
    let binding = capture(&source);
    fs::hard_link(&source, &alias).unwrap();
    assert!(publish(ReplaceSource, OUTPUT, Some((&binding, &rev))).is_err());
    assert!(publish(Create(&alias), OUTPUT, Some((&binding, &rev))).is_err());
    assert!(Binding::capture(&alias, &File::open(&alias).unwrap()).is_err());
    assert!(publish(
        Create(&dir.path().join("new.od")),
        OUTPUT,
        Some((&binding, &rev))
    )
    .is_err());
    assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
    assert_eq!(fs::read(&alias).unwrap(), ORIGINAL);
    assert_count(dir.path(), 2);
}

#[cfg(windows)]
#[test]
fn blocked_atomic_rename_discards_only_the_exclusive_stage() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let dir = TempTestDir::new("multi-body-sharing");
    let source = dir.path().join("source.od");
    fs::write(&source, ORIGINAL).unwrap();
    let rev = pin(&source);
    let binding = capture(&source);
    let held = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(&source)
        .unwrap();
    let err = publish(ReplaceSource, OUTPUT, Some((&binding, &rev))).unwrap_err();
    assert!(err.contains("原子发布"), "{err}");
    drop(held);
    assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
    assert!(publish(
        Create(&dir.path().join("source.od:alternate")),
        OUTPUT,
        None
    )
    .is_err());
    assert_count(dir.path(), 1);
}

#[cfg(unix)]
#[test]
fn symlink_and_foreign_stage_are_never_followed_or_removed() {
    use std::os::unix::fs::symlink;
    let dir = TempTestDir::new("multi-body-alias");
    let source = dir.path().join("source.od");
    let alias = dir.path().join("alias.od");
    fs::write(&source, ORIGINAL).unwrap();
    symlink(&source, &alias).unwrap();
    assert!(Binding::capture(&alias, &File::open(&alias).unwrap()).is_err());
    assert!(publish(
        Create(&alias),
        OUTPUT,
        Some((&capture(&source), &pin(&source)))
    )
    .is_err());
    assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
    let stage = File::create(dir.path().join("stage")).unwrap();
    assert!(platform::discard(&stage, &source).is_err());
    assert_eq!(fs::read(&source).unwrap(), ORIGINAL);
}
