use super::*;
use tempfile::tempdir;

#[test]
fn temporary_reader_releases_the_file_or_a_changed_revision_stops_the_retry() {
    let folder = tempdir().unwrap();
    let path = folder.path().join("checked.odn");
    for changed in [false, true] {
        let original = b"initial content";
        fs::write(&path, original).unwrap();
        let mut held = Some(
            OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ)
                .open(&path)
                .unwrap(),
        );
        let mut stage = NamedTempFile::new_in(folder.path()).unwrap();
        stage.write_all(b"our changes").unwrap();
        stage.as_file().sync_all().unwrap();
        let mut attempts = 0;
        let result = replace(stage, &path, &revision(original), 128, "文档", |_| {
            attempts += 1;
            if let Some(lock) = held.take() {
                drop(lock);
                if changed {
                    fs::write(&path, b"someone else's edit").unwrap();
                }
            }
        });
        assert!((1..=3).contains(&attempts));
        if changed {
            assert!(result.unwrap_err().contains("已被修改"));
            assert_eq!(fs::read(&path).unwrap(), b"someone else's edit");
        } else {
            result.unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"our changes");
        }
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}
