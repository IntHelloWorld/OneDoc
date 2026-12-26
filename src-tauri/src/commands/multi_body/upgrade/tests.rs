use super::*;
use crate::commands::multi_body_fixture::*;
use crate::od_format::open_multi_body;
use crate::template_pkg::{compute_template_revision, delete_dotx_template};
use crate::test_support::TempTestDir;
use serde_json::{json, Value};
use std::fs;

fn request(reg: &Sessions, root: &Path, value: Value) -> Result<Review, String> {
    reg.upgrade(root, &root.join("library"), Request::parse(value)?)
}

fn install(root: &Path, bytes: &[u8]) -> String {
    let library = root.join("library");
    let live = library.join(format!("{ID}.dotx"));
    if live.exists() {
        let old = compute_template_revision(&fs::read(live).unwrap());
        delete_dotx_template(&library, ID, &old).unwrap();
    }
    authoring::import(&library, bytes, None).unwrap();
    compute_template_revision(bytes)
}

fn setup(root: &Path) -> (Sessions, Value, String) {
    let dir = root.join("library");
    let path = root.join("original.od");
    let entry = authoring::import(&dir, &master(ID, NAME), None).unwrap();
    create(&dir, &path, &entry).unwrap();
    let reg = Sessions::default();
    let view = reg.open(root, path.to_str().unwrap().into()).unwrap();
    let next = install(root, &master(ID, "New display name"));
    (reg, json!(view), next)
}

fn review(view: &Value, revision: &str) -> Value {
    json!({"action":"review","key":view["multiBody"]["key"],"masterRevision":revision})
}

fn apply(ticket: &Review, path: &Path) -> Value {
    json!({"action":"apply","key":ticket.key,"reviewId":ticket.review_id,"target":path})
}

fn edit(reg: &Sessions, root: &Path, view: &Value) -> Value {
    let mut after = view["document"]["blocks"][3].clone();
    after["runs"] = json!([{"text":"Written after creation"}]);
    let op = json!({"kind":"replace","ownerId":view["multiBody"]["policy"]["owners"][2]["id"],
        "before":view["document"]["blocks"][3],"after":after});
    let field = json!({"kind":"field","fieldKey":FIELD,"before":"Robin","after":"Taylor"});
    let request = json!({"action":"edit","key":view["multiBody"]["key"],"operations":[op,field],
        "selection":[],"typing":false});
    json!(reg
        .execute(root, super::super::Request::parse(request).unwrap())
        .unwrap())
}

#[test]
fn reviewed_copy_preserves_written_text_linked_values_and_assets_and_leaves_rollback_usable() {
    let temp = TempTestDir::new("reviewed-rename");
    let root = temp.path();
    let (reg, view, next) = setup(root);
    let stale = request(&reg, root, review(&view, &next)).unwrap();
    let edited = edit(&reg, root, &view);
    let copy = root.join("reviewed.od");
    assert!(request(&reg, root, apply(&stale, &copy)).is_err());
    assert!(request(&reg, root, review(&edited, &next)).is_err());
    let save = json!({"action":"save","key":edited["multiBody"]["key"]});
    let saved = json!(reg
        .execute(root, super::super::Request::parse(save).unwrap())
        .unwrap());
    let original = root.join("original.od");
    let prior = fs::read(&original).unwrap();
    let old = open_multi_body(&original).unwrap();
    let check = review(&saved, &next);
    let ticket = request(&reg, root, check.clone()).unwrap();
    assert_eq!(ticket.previous_name, NAME);
    assert_eq!(ticket.next_name, "New display name");
    assert_eq!(
        (
            ticket.writable_count,
            ticket.fixed_count,
            ticket.field_count
        ),
        (2, 1, 1)
    );
    let cancel = json!({"action":"cancel","key":ticket.key,"reviewId":ticket.review_id});
    request(&reg, root, cancel.clone()).unwrap();
    assert!(request(&reg, root, apply(&ticket, &copy)).is_err());
    assert!(!copy.exists());
    let ticket = request(&reg, root, check).unwrap();
    assert!(request(&reg, root, cancel).is_err());
    assert!(request(&reg, root, review(&saved, "stale")).is_err());
    request(&reg, root, apply(&ticket, &copy)).unwrap();
    assert!(request(&reg, root, apply(&ticket, &root.join("again.od"))).is_err());
    let new = open_multi_body(&copy).unwrap();
    assert_ne!(new.doc().id, old.doc().id);
    assert_ne!(new.policy().owners, old.policy().owners);
    assert_ne!(new.writing_revision(), old.writing_revision());
    assert_eq!(new.profile().name, "New display name");
    assert_eq!(new.doc().fields.as_ref().unwrap()[FIELD], "Taylor");
    assert_eq!(new.assets(), old.assets());
    assert_eq!(new.plain_lines().unwrap(), old.plain_lines().unwrap());
    let visible = new.plain_lines().unwrap().join("\n");
    assert!(visible.contains("Written after creation") && visible.contains("Signed: Taylor"));
    assert_eq!(fs::read(&original).unwrap(), prior);
    assert_eq!(open_multi_body(&original).unwrap().profile().name, NAME);
}

#[test]
fn reject_revision_changes_lost_pin_conflicting_ranges_and_overwrite_before_publication() {
    let temp = TempTestDir::new("upgrade-refusal");
    let root = temp.path();
    let (reg, view, next) = setup(root);
    let original = root.join("original.od");
    let prior = fs::read(&original).unwrap();
    let check = review(&view, &next);
    let copy = root.join("copy.od");
    let ticket = request(&reg, root, check.clone()).unwrap();
    fs::write(&copy, b"keep").unwrap();
    assert!(request(&reg, root, apply(&ticket, &copy)).is_err());
    assert_eq!(fs::read(&copy).unwrap(), b"keep");
    let missing = root.join("unpublished.od");
    let ticket = request(&reg, root, check.clone()).unwrap();
    let pin = root
        .join("library/_authoring")
        .join(ID)
        .join(format!("{next}.odtpl"));
    let unavailable = pin.with_extension("offline");
    fs::rename(&pin, &unavailable).unwrap();
    assert!(request(&reg, root, apply(&ticket, &missing)).is_err());
    fs::rename(&unavailable, &pin).unwrap();
    let ticket = request(&reg, root, check.clone()).unwrap();
    let changed = configured(ID, NAME, |body| {
        body.owners[1].blocks.push(
            serde_json::from_value(json!({
                "type":"paragraph","id":"added","runs":[{"text":"Intruding prompt"}]
            }))
            .unwrap(),
        );
    });
    let conflict = install(root, &changed);
    assert!(request(&reg, root, apply(&ticket, &missing)).is_err());
    assert!(request(&reg, root, check).is_err());
    assert!(request(&reg, root, review(&view, &conflict)).is_err());
    let changed = configured(ID, NAME, |body| body.owners.swap(0, 2));
    let conflict = install(root, &changed);
    assert!(request(&reg, root, review(&view, &conflict)).is_err());
    let changed = configured(ID, NAME, |body| {
        body.form.as_mut().unwrap().definitions[0].label = "Changed".into()
    });
    let conflict = install(root, &changed);
    assert!(request(&reg, root, review(&view, &conflict)).is_err());
    assert_eq!(fs::read(&original).unwrap(), prior);
    assert!(!missing.exists());
}
