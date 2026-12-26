use super::*;
use crate::commands::seed_multi_body;
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs;

fn draft(path: Option<&Path>) -> RecoveryDraft {
    RecoveryDraft {
        doc_id: "ordinary".into(),
        path: path.map(|p| p.to_string_lossy().into_owned()),
        xml: "<od-doc><p>unfinished".into(),
        disk_revision: None,
        saved_at: "2026-12-26T10:00:00Z".into(),
        base_updated_at: None,
        edit_revision: None,
    }
}

#[test]
fn a_replaced_target_blocks_an_ordinary_draft_without_erasing_it() {
    let tmp = TempTestDir::new("recovery-replaced");
    let dir = tmp.path().join("drafts");
    let path = tmp.path().join("target.od");
    let record = draft(Some(&path));
    let load = || load_checked_draft(&dir, record.path.as_deref(), Some(&record.doc_id));
    save_checked_draft(&dir, &record).unwrap();
    assert_eq!(load().unwrap().as_ref(), Some(&record));
    seed_multi_body(&path);
    assert!(load().is_err());
    assert!(save_checked_draft(&dir, &record).is_err());
    assert_eq!(
        recovery::load_recovery_draft_in_dir(&dir, record.path.as_deref(), None).unwrap(),
        Some(record)
    );
}

#[test]
fn id_fallback_checks_the_requested_path_and_any_path_in_the_record() {
    let tmp = TempTestDir::new("recovery-ids");
    let dir = tmp.path().join("drafts");
    let path = tmp.path().join("target.od");
    seed_multi_body(&path);
    let mut record = draft(None);
    save_checked_draft(&dir, &record).unwrap();
    assert!(load_checked_draft(&dir, path.to_str(), Some("ordinary")).is_err());
    assert_eq!(
        load_checked_draft(&dir, None, Some("ordinary"))
            .unwrap()
            .as_ref(),
        Some(&record)
    );
    let item = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    record.path = Some(path.to_string_lossy().into_owned());
    fs::write(&item, serde_json::to_vec(&record).unwrap()).unwrap();
    assert!(load_checked_draft(&dir, None, Some("ordinary")).is_err());
    assert!(load_checked_draft(
        &dir,
        tmp.path().join("missing.od").to_str(),
        Some("ordinary")
    )
    .is_err());
}

#[test]
fn unbound_drafts_cannot_smuggle_ownership_through_save_or_load() {
    let tmp = TempTestDir::new("recovery-xml");
    let mut record = draft(None);
    record.xml = "<od-multibody><od-owner/></od-multibody>".into();
    assert!(save_checked_draft(tmp.path(), &record).is_err());
    assert!(load_checked_draft(tmp.path(), None, Some("ordinary"))
        .unwrap()
        .is_none());
    recovery::save_recovery_draft_in_dir(tmp.path(), &record).unwrap();
    assert!(load_checked_draft(tmp.path(), None, Some("ordinary")).is_err());
}

#[test]
fn repeat_rows_require_a_checked_document_on_both_draft_paths() {
    let tmp = TempTestDir::new("recovery-rows");
    let mut record = draft(None);
    record.xml = r#"<od-doc><table data-repeat-rows="[]"/></od-doc>"#.into();
    assert!(save_checked_draft(tmp.path(), &record).is_err());
    recovery::save_recovery_draft_in_dir(tmp.path(), &record).unwrap();
    assert!(load_checked_draft(tmp.path(), None, Some("ordinary")).is_err());
}

#[test]
fn malformed_source_for_an_ordinary_document_survives_a_stale_revision_for_review() {
    let tmp = TempTestDir::new("recovery-ordinary");
    let dir = tmp.path().join("drafts");
    let path = tmp.path().join("target.od");
    let mut record = draft(Some(&path));
    let style = preset_modern_report();
    let mut doc = DocDocument {
        id: record.doc_id.clone(),
        title: "First".into(),
        style_profile_id: style.id.clone(),
        blocks: vec![],
        fields: None,
        updated_at: record.saved_at.clone(),
    };
    let first = od_format::write_od_file(&path, &doc, &style, &Default::default(), None).unwrap();
    record.disk_revision = Some(first.disk_revision);
    save_checked_draft(&dir, &record).unwrap();
    doc.title = "Second".into();
    od_format::write_od_file(&path, &doc, &style, &Default::default(), None).unwrap();
    assert_eq!(
        load_checked_draft(&dir, path.to_str(), None).unwrap(),
        Some(record)
    );
}
