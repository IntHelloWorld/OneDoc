use super::super::*;
use super::helpers::simple_para_doc;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use std::fs;

#[test]
fn editor_checks_source_and_destination_before_clear_inherit_and_save_as() {
    let dir = TempTestDir::new("reviewed-write");
    let path = dir.path().join("source.od");
    let other = dir.path().join("other.od");
    let style = preset_gov_gbt9704();
    let doc = simple_para_doc("d1", "one", &style.id, "now", "first");
    let mut next = doc.clone();
    next.title = "second".into();
    let save = |target: &std::path::Path,
                source: Option<&std::path::Path>,
                doc: &crate::models::DocDocument,
                expected: Option<&str>| {
        write_reviewed_od(
            target,
            doc,
            &style,
            &Default::default(),
            &OdWriteOptions {
                existing_or_workspace_root: None,
                source_od_path: source,
                fallback_assets: None,
                create_new: false,
            },
            OdTemplateDotxWrite::Clear,
            expected,
        )
    };
    let saved = save(&path, None, &doc, None).unwrap();
    let first = read_od_file(&path).unwrap().disk_revision;
    assert_eq!(first, saved.disk_revision);
    assert!(save(&path, None, &next, None).is_err());
    let changed = save(&path, None, &next, Some(&first))
        .unwrap()
        .disk_revision;
    assert_ne!(first, changed);
    let bytes = fs::read(&path).unwrap();
    assert!(save(&path, None, &doc, Some(&first)).is_err());
    assert!(save(&other, Some(&path), &doc, Some(&first)).is_err());
    assert!(!other.exists());
    let mut wrong = doc.clone();
    wrong.id = "d2".into();
    assert!(save(&path, None, &wrong, Some(&changed)).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    save(&other, Some(&path), &next, Some(&changed)).unwrap();
    let review = revision::Review::new(&other, Some(&path), "d1", Some(&changed));
    assert!(review.is_err());
    let review = revision::Review::new(&path, None, "d1", Some(&changed)).unwrap();
    let legacy = revision::Review::legacy(&path, &Default::default()).unwrap();
    fs::write(&path, b"replacement").unwrap();
    assert!(review.recheck("d1").is_err());
    assert!(legacy.recheck("d1").is_err());
    assert!(save(&path, None, &doc, Some(&changed)).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"replacement");
}
