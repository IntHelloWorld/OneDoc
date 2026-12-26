use super::*;
use crate::commands::seed_multi_body;
use crate::test_support::TempTestDir;
use serde_json::{json, Value};
use std::fs;

mod editing_tests;

fn open(reg: &Sessions, dir: &Path, path: &Path) -> Value {
    let result = reg.open(dir, path.to_str().unwrap().into()).unwrap();
    serde_json::to_value(result).unwrap()
}

fn call(reg: &Sessions, dir: &Path, request: Value) -> Result<Value, String> {
    let result = reg.execute(dir, Request::parse(request)?)?;
    Ok(serde_json::to_value(result).unwrap())
}

fn seed(dir: &Path) -> (Sessions, Value) {
    let target = dir.join("源文档.od");
    seed_multi_body(&target);
    let reg = Sessions::default();
    let view = open(&reg, dir, &target);
    assert_eq!(
        view["multiBody"]["key"]["writingRevision"],
        view["nativeTemplate"]["templateRevision"]
    );
    assert_eq!(view["nativeTemplate"]["sourceKind"], "multibody_writing");
    assert_eq!(view["document"]["id"], view["multiBody"]["policy"]["docId"]);
    assert_eq!(view["multiBody"]["key"]["generation"], 0);
    assert_eq!(view["multiBody"]["dirty"], false);
    assert!(!view["multiBody"]
        .as_object()
        .unwrap()
        .contains_key("recovery"));
    assert!(view["docXml"].as_str().unwrap().contains("<od-multibody"));
    (reg, view)
}

fn checkpoint(view: &Value) -> Value {
    let mut changes = Vec::new();
    for (i, text) in [(0, "First"), (2, "Last")] {
        let block = &view["document"]["blocks"][i];
        changes.push(
            json!({"ownerId":view["multiBody"]["policy"]["owners"][i]["id"],
            "blockId":block["id"],"before":block["runs"],"after":[{"text":text}]}),
        );
    }
    json!({"action":"checkpoint","key":view["multiBody"]["key"],"changes":changes})
}

fn restore_request(view: &Value) -> Value {
    json!({"action":"restore","key":view["multiBody"]["key"],"revision":view["multiBody"]["recovery"]["revision"]})
}

#[test]
fn replay_after_restart_updates_both_sides_and_separates_a_fork() {
    let temp = TempTestDir::new("multi-restart");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let path = Path::new(view["path"].as_str().unwrap());
    let bytes = fs::read(path).unwrap();
    let pending = call(&reg, dir, checkpoint(&view)).unwrap();
    assert_eq!(pending["document"], view["document"]);
    let old_key = &view["multiBody"]["key"];
    assert!(call(&reg, dir, json!({"action":"save","key":old_key})).is_err());
    drop(reg);
    let reg = Sessions::default();
    let new = open(&reg, dir, path);
    assert_ne!(new["multiBody"]["key"]["sessionId"], old_key["sessionId"]);
    assert!(call(&reg, dir, restore_request(&pending)).is_err());
    let restored = call(&reg, dir, restore_request(&new)).unwrap();
    assert!(call(&reg, dir, restore_request(&new)).is_err());
    let key = &restored["multiBody"]["key"];
    assert_eq!(key["generation"], 1);
    assert_eq!(restored["multiBody"]["dirty"], true);
    let blocks = &restored["document"]["blocks"];
    assert_eq!(blocks[0]["runs"][0]["text"], "First");
    assert_eq!(blocks[1], view["document"]["blocks"][1]);
    assert_eq!(blocks[2]["runs"][0]["text"], "Last");
    let slot = Slot::new(dir, path.to_str().unwrap());
    let before = slot.read().unwrap();
    let mut replacement = checkpoint(&restored);
    replacement["changes"][0]["after"] = json!([{"text":"Other"}]);
    replacement["changes"][1]["after"] = json!([{"text":"Another"}]);
    assert!(call(&reg, dir, replacement).is_err());
    assert_eq!(slot.read().unwrap(), before);
    let flushed = call(
        &reg,
        dir,
        json!({"action":"checkpoint","key":key,"changes":[]}),
    )
    .unwrap();
    assert_eq!(flushed["multiBody"]["key"], *key);
    let target = dir.join("副本.od");
    let save_as = json!({"action":"saveAs","key":key,"target":target});
    let copy = call(&reg, dir, save_as.clone()).unwrap();
    let copied = fs::read(&target).unwrap();
    assert!(call(&reg, dir, save_as).is_err());
    assert!(call(
        &reg,
        dir,
        json!({"action":"saveAs","key":key,"target":path})
    )
    .is_err());
    assert_eq!(fs::read(&target).unwrap(), copied);
    assert_eq!(fs::read(path).unwrap(), bytes);
    let fresh = &copy["multiBody"]["key"];
    for name in ["docId", "sessionId", "diskRevision", "writingRevision"] {
        assert_ne!(fresh[name], key[name], "{name}");
    }
    for i in 0..3 {
        assert_ne!(copy["document"]["blocks"][i]["id"], blocks[i]["id"]);
        assert_eq!(copy["document"]["blocks"][i]["runs"], blocks[i]["runs"]);
    }
    let saved = call(&reg, dir, json!({"action":"save","key":key})).unwrap();
    assert_eq!(saved["multiBody"]["dirty"], false);
    assert_eq!(saved["multiBody"]["key"]["generation"], 2);
    assert_ne!(saved["diskRevision"], key["diskRevision"]);
    assert_eq!(
        saved["multiBody"]["key"]["writingRevision"],
        key["writingRevision"]
    );
    assert!(Slot::new(dir, path.to_str().unwrap())
        .read()
        .unwrap()
        .is_none());
    assert_eq!(open(&reg, dir, path)["document"], saved["document"]);
    assert_eq!(open(&reg, dir, &target)["document"], copy["document"]);
}

#[test]
fn malformed_pins_wrong_owner_fixed_content_and_late_writes_leave_everything_intact() {
    let temp = TempTestDir::new("multi-invalid");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let path = Path::new(view["path"].as_str().unwrap());
    let bytes = fs::read(path).unwrap();
    for name in [
        "sessionId",
        "path",
        "docId",
        "writingRevision",
        "generation",
        "diskRevision",
    ] {
        let mut bad = checkpoint(&view);
        bad["key"][name] = if name == "generation" {
            json!(2)
        } else {
            json!("other")
        };
        assert!(call(&reg, dir, bad.clone()).is_err());
        bad["key"].as_object_mut().unwrap().remove(name);
        assert!(call(&reg, dir, bad).is_err());
    }
    for mode in 0..8 {
        let mut bad = checkpoint(&view);
        let edit = &mut bad["changes"][1];
        match mode {
            0 => edit["before"] = json!([{"text":"fake"}]),
            1 => edit["ownerId"] = view["multiBody"]["policy"]["owners"][0]["id"].clone(),
            2 => {
                edit["ownerId"] = view["multiBody"]["policy"]["owners"][1]["id"].clone();
                edit["blockId"] = view["document"]["blocks"][1]["id"].clone();
            }
            3 => bad["policy"] = view["multiBody"]["policy"].clone(),
            4 => bad["key"]["policy"] = Value::Null,
            5 => edit["after"][0]["bold"] = Value::Null,
            6 => edit["after"][0]["unexpected"] = json!(true),
            _ => bad["changes"][1] = bad["changes"][0].clone(),
        }
        assert!(call(&reg, dir, bad).is_err(), "{mode}");
    }
    assert!(Slot::new(dir, path.to_str().unwrap())
        .read()
        .unwrap()
        .is_none());
    let pending = call(&reg, dir, checkpoint(&view)).unwrap();
    let close = json!({"action":"close","key":view["multiBody"]["key"]});
    assert!(call(&reg, dir, close.clone()).unwrap().is_null());
    assert!(call(&reg, dir, close).unwrap().is_null());
    assert!(call(&reg, dir, restore_request(&pending)).is_err());
    assert!(call(&reg, dir, checkpoint(&view)).is_err());
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn replacement_on_disk_rejects_save_restore_and_discard_and_retains_the_last_good_record() {
    let temp = TempTestDir::new("multi-stale");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let path = Path::new(view["path"].as_str().unwrap());
    let competing = open(&reg, dir, path);
    let pending = call(&reg, dir, checkpoint(&view)).unwrap();
    let slot = Slot::new(dir, path.to_str().unwrap());
    let draft = slot.read().unwrap().unwrap();
    assert!(call(&reg, dir, checkpoint(&competing)).is_err());
    let other = open(&reg, dir, path);
    let restored = call(&reg, dir, restore_request(&other)).unwrap();
    let key = &restored["multiBody"]["key"];
    let original = dir.join("previous.od");
    fs::rename(path, &original).unwrap();
    fs::copy(&original, path).unwrap();
    let mut discard = restore_request(&pending);
    discard["action"] = json!("discard");
    for request in [
        json!({"action":"save","key":key}),
        json!({"action":"saveAs","key":key,"target":dir.join("stale.od")}),
        json!({"action":"checkpoint","key":key,"changes":[]}),
        restore_request(&pending),
        discard.clone(),
    ] {
        assert!(call(&reg, dir, request).is_err());
    }
    let replaced = open(&reg, dir, path);
    assert!(replaced["multiBody"]["recoveryIssue"].is_string());
    assert!(!dir.join("stale.od").exists());
    assert_eq!(fs::read(path).unwrap(), fs::read(&original).unwrap());
    assert_eq!(slot.read().unwrap().unwrap(), draft);
    fs::rename(path, dir.join("copy.od")).unwrap();
    fs::rename(&original, path).unwrap();
    assert!(call(&reg, dir, discard).is_ok());
    assert!(slot.read().unwrap().is_none());
}

#[test]
fn replays_the_actual_stored_record_and_rejects_a_forged_title_or_source() {
    let temp = TempTestDir::new("multi-corrupt");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let path = Path::new(view["path"].as_str().unwrap());
    let pending = call(&reg, dir, checkpoint(&view)).unwrap();
    let slot = Slot::new(dir, path.to_str().unwrap());
    let good = String::from_utf8(slot.read().unwrap().unwrap()).unwrap();
    let mut rev = pending["multiBody"]["recovery"]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    for (old, new) in [
        ("First", "Forged"),
        ("Draft", "Changed"),
        ("onedoc-multibody-recovery", "ordinary"),
    ] {
        let bad = good.replacen(old, new, 1);
        assert_ne!(bad, good);
        slot.publish(bad.as_bytes(), Some(&rev)).unwrap();
        rev = crate::common::crypto::sha256_hex(bad.as_bytes());
        assert!(call(&reg, dir, restore_request(&pending)).is_err());
        let current = open(&reg, dir, path);
        assert!(current["multiBody"]["recoveryIssue"].is_string());
        assert_eq!(current["document"], view["document"]);
        assert!(call(&reg, dir, checkpoint(&current)).is_err());
        assert_eq!(slot.read().unwrap().unwrap(), bad.as_bytes());
    }
}

#[test]
fn equivalent_source_spellings_share_one_checked_pending_draft() {
    let temp = TempTestDir::new("multi-alias");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let pending = call(&reg, dir, checkpoint(&view)).unwrap();
    let path = dir.join(".").join("源文档.od");
    let alias = open(&reg, dir, &path);
    assert_eq!(
        alias["multiBody"]["recovery"],
        pending["multiBody"]["recovery"]
    );
    assert!(call(&reg, dir, checkpoint(&alias)).is_err());
    let slot = Slot::new(dir, path.to_str().unwrap());
    let before = slot.read().unwrap();
    let oversized = vec![0; 24 * 1024 * 1024 + 1];
    assert!(slot
        .publish(
            &oversized,
            pending["multiBody"]["recovery"]["revision"].as_str()
        )
        .is_err());
    assert_eq!(slot.read().unwrap(), before);
    let restored = call(&reg, dir, restore_request(&alias)).unwrap();
    assert_eq!(restored["multiBody"]["dirty"], true);
}

#[test]
fn a_full_registry_refuses_a_fork_before_writing_the_destination() {
    let temp = TempTestDir::new("multi-full");
    let dir = temp.path();
    let (reg, view) = seed(dir);
    let path = Path::new(view["path"].as_str().unwrap());
    for _ in 1..MAX_OPEN {
        open(&reg, dir, path);
    }
    let target = dir.join("blocked.od");
    let request = json!({"action":"saveAs","key":view["multiBody"]["key"],"target":target});
    assert!(call(&reg, dir, request).is_err());
    assert!(!target.exists());
}
