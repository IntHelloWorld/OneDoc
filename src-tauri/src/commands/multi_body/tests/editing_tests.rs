use super::*;

#[path = "native_regions_tests.rs"]
mod native_regions;

#[test]
fn a_complete_new_drawing_is_reversible_across_save_and_recovery_but_not_detachable() {
    let temp = TempTestDir::new("edit-anchor");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    let mut data = vec![];
    let mut writer = png::Encoder::new(&mut data, 1, 1).write_header().unwrap();
    writer.write_image_data(&[27]).unwrap();
    writer.finish().unwrap();
    let uri = crate::common::image::asset_bytes_to_data_uri("plot.png", &data);
    let img = json!({"id":"","type":"image","src":uri,"layout":{"widthEmu":400,"heightEmu":300,
        "anchor":{"xEmu":1,"yEmu":2,"horizontal":"page","vertical":"page","wrap":"none","zIndex":5}}});
    for invalid in [format!("{uri} "), uri.replace("base64,", "base64,\u{c}")] {
        let mut bad = img.clone();
        bad["src"] = json!(invalid);
        refuse(&reg, dir, &v, edit(&v, vec![insert(&v, bad)]));
    }
    let a = call(&reg, dir, edit(&v, vec![insert(&v, img)])).unwrap();
    let b = call(&reg, dir, action(&a, "undo")).unwrap();
    assert_eq!(b["assets"], json!({}));
    let c = call(&reg, dir, action(&b, "redo")).unwrap();
    assert_eq!(c["document"], a["document"]);
    let d = call(&reg, dir, action(&c, "save")).unwrap();
    let remove = json!({"kind":"remove","ownerId":owner(&v,0),"before":block(&d,1)});
    refuse(&reg, dir, &d, edit(&d, vec![remove]));
    let e = call(&reg, dir, action(&d, "undo")).unwrap();
    assert_eq!(e["document"]["blocks"], v["document"]["blocks"]);
    assert_eq!(e["assets"], v["assets"]);
    call(
        &reg,
        dir,
        json!({"action":"checkpoint","key":key(&e),"changes":[]}),
    )
    .unwrap();
    let reg = Sessions::default();
    let path = Path::new(v["path"].as_str().unwrap());
    let offered = open(&reg, dir, path);
    let f = call(&reg, dir, restore_request(&offered)).unwrap();
    assert_eq!(f["document"], e["document"]);
    let g = call(&reg, dir, action(&f, "undo")).unwrap();
    assert_eq!(g["document"], d["document"]);
    assert_eq!(g["assets"], a["assets"]);
    let h = call(&reg, dir, action(&g, "redo")).unwrap();
    let i = call(&reg, dir, action(&h, "save")).unwrap();
    assert_eq!(i["assets"], json!({}));
    assert_eq!(
        open(&reg, dir, path)["document"]["blocks"],
        v["document"]["blocks"]
    );
}

#[test]
fn linked_fields_are_one_decision_and_only_committed_changes_enter_the_draft() {
    let temp = TempTestDir::new("edit-fields");
    let dir = temp.path();
    let path = dir.join("form.od");
    let field = "f_12345678123456781234567812345678";
    crate::commands::seed_custom_body(&path, |body| {
        for n in 1..=2 {
            body.owners[n - 1].blocks = serde_json::from_value(json!([{
                "type":"paragraph","id":format!("p{n}"),"runs":[{"text":"User","bold":true}]
            }]))
            .unwrap();
        }
        body.form=Some(serde_json::from_value(json!({
            "definitions":[{"key":field,"label":"Name","initial":"Alex"}],
            "occurrences":[
                {"occurrenceId":format!("o_{:032x}",1),"key":field,"blockId":"p1","start":0,"end":4},
                {"occurrenceId":format!("o_{:032x}",2),"key":field,"blockId":"p2","start":0,"end":4}
            ]
        })).unwrap());
    });
    let reg = Sessions::default();
    let v = open(&reg, dir, &path);
    let title = json!({"kind":"title","before":"Draft","after":"New"});
    let update = json!({"kind":"field","fieldKey":field,"before":"Alex","after":"Robin"});
    let mut rebind = replace(&v, 0, "Bad");
    rebind["after"]["runs"] = block(&v, 1)["runs"].clone();
    refuse(
        &reg,
        dir,
        &v,
        edit(&v, vec![title.clone(), update.clone(), rebind]),
    );
    let a = call(&reg, dir, propose(&v, vec![title, update])).unwrap();
    assert_eq!(
        a["multiBody"]["pending"]["units"][1]["blockIds"],
        json!([block(&v, 0)["id"], block(&v, 1)["id"]])
    );
    let mut split = decide(&a, &[1], true);
    split["blockIds"] = json!([block(&v, 0)["id"]]);
    refuse(&reg, dir, &a, split);
    let b = call(&reg, dir, decide(&a, &[1], true)).unwrap();
    assert_eq!(b["document"]["fields"][field], "Robin");
    assert_eq!(b["document"]["title"], "Draft");
    assert_eq!(b["document"]["blocks"], v["document"]["blocks"]);
    call(
        &reg,
        dir,
        json!({"action":"checkpoint","changes":[],"key":key(&b)}),
    )
    .unwrap();
    let reg = Sessions::default();
    let offered = open(&reg, dir, &path);
    let c = call(&reg, dir, restore_request(&offered)).unwrap();
    assert_eq!(c["document"], b["document"]);
    assert!(!c["multiBody"].as_object().unwrap().contains_key("pending"));
    let d = call(&reg, dir, action(&c, "undo")).unwrap();
    assert_eq!(d["document"], v["document"]);
    assert!(Slot::new(dir, path.to_str().unwrap())
        .read()
        .unwrap()
        .is_none());
    let e = call(&reg, dir, action(&d, "redo")).unwrap();
    assert_eq!(e["document"], b["document"]);
}

#[test]
fn source_review_cannot_smuggle_a_rejected_predecessor() {
    let temp = TempTestDir::new("edit-source-parent");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    let pending = call(&reg, dir, propose(&v, vec![replace(&v, 0, "First")])).unwrap();
    let policy = serde_json::from_value(v["multiBody"]["policy"].clone()).unwrap();
    let doc = serde_json::from_value(pending["multiBody"]["pending"]["document"].clone()).unwrap();
    let xml = crate::od_format::multi_body_to_xml(&policy, &doc)
        .unwrap()
        .replace("First", "First and second");
    let mut req = propose(
        &pending,
        vec![json!({"kind":"source","ownerId":owner(&v,0),"xml":xml})],
    );
    req["parentToken"] = pending["multiBody"]["pending"]["token"].clone();
    let child = call(&reg, dir, req).unwrap();
    refuse(&reg, dir, &child, decide(&child, &[0], false));
    refuse(&reg, dir, &child, decide(&child, &[1], true));
    let all = call(&reg, dir, decide(&child, &[0, 1], true)).unwrap();
    assert_eq!(block(&all, 0)["runs"][0]["text"], "First and second");
}

fn block(v: &Value, i: usize) -> &Value {
    &v["document"]["blocks"][i]
}
fn owner(v: &Value, i: usize) -> Value {
    v["multiBody"]["policy"]["owners"][i]["id"].clone()
}
fn key(v: &Value) -> &Value {
    &v["multiBody"]["key"]
}

fn replace(v: &Value, i: usize, text: &str) -> Value {
    let mut after = block(v, i).clone();
    after["runs"] = json!([{"text":text}]);
    json!({"kind":"replace","ownerId":owner(v,i),"before":block(v,i),"after":after})
}
fn edit(v: &Value, ops: Vec<Value>) -> Value {
    json!({"action":"edit","key":key(v),"operations":ops,"typing":false,"selection":v["multiBody"]["selection"]})
}
fn action(v: &Value, kind: &str) -> Value {
    json!({"action":kind,"key":key(v)})
}
fn propose(v: &Value, ops: Vec<Value>) -> Value {
    json!({"action":"propose","key":key(v),"summary":"Review","operations":ops})
}
fn decide(v: &Value, indices: &[usize], accept: bool) -> Value {
    let p = &v["multiBody"]["pending"];
    let ids: Vec<_> = indices.iter().map(|i| &p["units"][*i]["id"]).collect();
    json!({"action":"decide","key":key(v),"token":p["token"],"accept":accept,"unitIds":ids})
}
fn insert(v: &Value, body: Value) -> Value {
    json!({"kind":"insert","ownerId":owner(v,0),"anchorId":block(v,0)["id"],"side":"after","block":body})
}

fn refuse(reg: &Sessions, dir: &Path, v: &Value, req: Value) {
    let path = v["path"].as_str().unwrap();
    let before = fs::read(path).unwrap();
    let slot = Slot::new(dir, path);
    let backup = slot.read().unwrap();
    assert!(
        call(reg, dir, req.clone()).is_err(),
        "unexpected success {req}"
    );
    let entries = reg.entries.lock().unwrap();
    let session = &entries[key(v)["sessionId"].as_str().unwrap()];
    assert_eq!(
        serde_json::to_value(session.response().unwrap()).unwrap(),
        *v
    );
    assert_eq!(slot.read().unwrap(), backup);
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
fn typing_coalesces_locally_undo_restores_the_selection_and_save_keeps_history() {
    let temp = TempTestDir::new("edit-coalesce");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    // Disk revision checks can wait behind unrelated test writers. Only the
    // interval between keystrokes should determine this editor's undo groups.
    let start = std::time::Instant::now();
    let type_text = |v: &Value, i, text: &str, ms| {
        reg.entries
            .lock()
            .unwrap()
            .get_mut(key(v)["sessionId"].as_str().unwrap())
            .unwrap()
            .editor
            .test_commit_time = Some(start + std::time::Duration::from_millis(ms));
        let mut req = edit(v, vec![replace(v, i, text)]);
        req["typing"] = json!(true);
        req["selection"] = json!([block(v, i)["id"]]);
        call(&reg, dir, req).unwrap()
    };
    let a = type_text(&v, 0, "P", 0);
    let b = type_text(&a, 0, "Plan", 799);
    let c = type_text(&b, 2, "Plan", 800);
    let stale = action(&c, "undo");
    let d = call(&reg, dir, stale.clone()).unwrap();
    assert_eq!(d["document"], b["document"]);
    assert_eq!(d["multiBody"]["selection"], json!([block(&v, 2)["id"]]));
    let e = call(&reg, dir, action(&d, "undo")).unwrap();
    assert_eq!(e["multiBody"]["dirty"], false);
    assert_eq!(e["document"], v["document"]);
    let f = call(&reg, dir, action(&e, "redo")).unwrap();
    let g = call(&reg, dir, action(&f, "redo")).unwrap();
    assert_eq!(g["document"], c["document"]);
    refuse(&reg, dir, &g, stale);
    let h = call(&reg, dir, action(&g, "save")).unwrap();
    let i = call(&reg, dir, action(&h, "undo")).unwrap();
    assert_eq!(i["document"]["blocks"], b["document"]["blocks"]);
    assert_eq!(i["document"]["updatedAt"], h["document"]["updatedAt"]);
    assert_eq!(i["multiBody"]["dirty"], true);
    let j = call(&reg, dir, action(&i, "redo")).unwrap();
    assert_eq!(j["multiBody"]["dirty"], false);
    let reopened = open(&reg, dir, Path::new(v["path"].as_str().unwrap()));
    assert_eq!(reopened["document"], j["document"]);

    let first = type_text(&reopened, 0, "Plans", 1_000);
    let next = type_text(&first, 0, "Plans today", 1_800);
    let undone = call(&reg, dir, action(&next, "undo")).unwrap();
    assert_eq!(undone["document"], first["document"]);
}

#[test]
fn raw_intent_and_canonical_source_never_cross_the_lock_even_on_a_reverted_batch() {
    let temp = TempTestDir::new("edit-source");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    let mut op = replace(&v, 0, "Same");
    op["after"]["align"] = json!("left");
    let a = call(&reg, dir, edit(&v, vec![op, replace(&v, 2, "Same")])).unwrap();
    let xml = a["docXml"].as_str().unwrap();
    let source = |text: &str| json!({"kind":"source","ownerId":owner(&a,0),"xml":text});
    let mut style = replace(&a, 1, "Fixed");
    style["after"]["align"] = json!("right");
    let mut swap = replace(&a, 0, "Moved");
    swap["after"]["id"] = block(&a, 2)["id"].clone();
    let mov = json!({"kind":"move","ownerId":owner(&a,0),"before":block(&a,0),"anchorId":block(&a,2)["id"],"side":"before"});
    let mut bad = replace(&a, 0, "Expected");
    bad["after"]["unknown"] = json!(true);
    for operations in [
        vec![replace(&a, 0, "OK"), style],
        vec![swap],
        vec![mov],
        vec![bad],
        vec![insert(&a, block(&a, 2).clone())],
        vec![source("invalid")],
        vec![source(&xml.replace("Same", "Both"))],
        vec![insert(
            &a,
            json!({"type":"image","id":"","src":"assets/removed.png"}),
        )],
        vec![insert(
            &a,
            json!({"type":"image","id":"","src":"https://example.org/x.png"}),
        )],
    ] {
        refuse(&reg, dir, &a, edit(&a, operations.clone()));
        refuse(&reg, dir, &a, propose(&a, operations));
    }
    let b = call(
        &reg,
        dir,
        edit(&a, vec![source(&xml.replacen("Same", "One", 1))]),
    )
    .unwrap();
    assert_eq!(block(&b, 0)["runs"][0]["text"], "One");
    assert_eq!(block(&b, 2), block(&a, 2));
    let op = json!({"kind":"remove","before":block(&b,0),"ownerId":owner(&b,0)});
    let c = call(&reg, dir, edit(&b, vec![op])).unwrap();
    assert_ne!(block(&c, 0)["id"], block(&b, 0)["id"]);
    assert_eq!(block(&c, 0)["align"], "left");
    assert_eq!(block(&c, 0)["runs"], json!([]));
    let d = call(&reg, dir, action(&c, "undo")).unwrap();
    assert_eq!(d["document"], b["document"]);
}

#[test]
fn copies_moves_live_images_and_new_ids_survive_checkpoint_and_reopen() {
    let temp = TempTestDir::new("edit-media");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    let mut png = vec![];
    let mut writer = png::Encoder::new(&mut png, 1, 1).write_header().unwrap();
    writer.write_image_data(&[21]).unwrap();
    writer.finish().unwrap();
    let uri = crate::common::image::asset_bytes_to_data_uri("plot.png", &png);
    let op = insert(&v, json!({"id":"","type":"image","src":uri,"widthMm":45}));
    let a = call(&reg, dir, edit(&v, vec![op])).unwrap();
    let mut copy = block(&a, 1).clone();
    copy["id"] = json!("");
    let b = call(&reg, dir, edit(&a, vec![insert(&a, copy)])).unwrap();
    assert_ne!(block(&b, 1)["id"], block(&b, 2)["id"]);
    assert_eq!(b["assets"].as_object().unwrap().len(), 1);
    let mov = json!({"kind":"move","ownerId":owner(&b,0),"before":block(&b,2),"anchorId":block(&b,0)["id"],"side":"before"});
    let c = call(&reg, dir, edit(&b, vec![mov])).unwrap();
    assert_eq!(block(&c, 0), block(&b, 2));
    let del = |i: usize| json!({"kind":"remove","ownerId":owner(&c,0),"before":block(&c,i)});
    let d = call(&reg, dir, edit(&c, vec![del(0), del(2)])).unwrap();
    assert_eq!(d["assets"], json!({}));
    let e = call(&reg, dir, action(&d, "undo")).unwrap();
    assert_eq!(e["assets"], a["assets"]);
    assert_eq!(e["document"], c["document"]);
    let checkpoint = json!({"action":"checkpoint","key":key(&e),"changes":[]});
    call(&reg, dir, checkpoint).unwrap();
    let path = Path::new(v["path"].as_str().unwrap());
    let fresh = Sessions::default();
    let offered = open(&fresh, dir, path);
    let restored = call(&fresh, dir, restore_request(&offered)).unwrap();
    assert_ne!(block(&restored, 0)["id"], block(&c, 0)["id"]);
    assert_eq!(block(&restored, 0)["src"], block(&c, 0)["src"]);
    assert_eq!(block(&restored, 1), block(&v, 0));
    assert_eq!(
        restored["multiBody"]["selection"],
        json!([block(&restored, 0)["id"]])
    );
    assert_eq!(restored["assets"], a["assets"]);
    let saved = call(&fresh, dir, action(&restored, "save")).unwrap();
    let disk = open(&fresh, dir, path);
    assert_eq!(disk["document"], saved["document"]);
    assert_eq!(disk["assets"], saved["assets"]);
}

#[test]
fn partial_review_and_stale_decisions_use_the_exact_parent_and_never_publish_a_failed_subset() {
    let temp = TempTestDir::new("edit-review");
    let dir = temp.path();
    let (reg, v) = seed(dir);
    let proposal = |v: &Value| propose(v, vec![replace(v, 0, "First"), replace(v, 2, "Last")]);
    let a = call(&reg, dir, proposal(&v)).unwrap();
    assert_eq!(a["document"], v["document"]);
    let old = decide(&a, &[0], true);
    for req in [
        action(&a, "undo"),
        action(&a, "save"),
        proposal(&a),
        decide(&a, &[0, 0], false),
    ] {
        refuse(&reg, dir, &a, req);
    }
    let b = call(&reg, dir, old.clone()).unwrap();
    assert_eq!(block(&b, 2), block(&v, 2));
    assert_eq!(block(&b, 0)["runs"][0]["text"], "First");
    let c = call(&reg, dir, decide(&b, &[0], false)).unwrap();
    let d = call(&reg, dir, action(&c, "undo")).unwrap();
    assert_eq!(d["document"], v["document"]);
    let e = call(&reg, dir, proposal(&d)).unwrap();
    refuse(&reg, dir, &e, old);
    let mut projected = e.clone();
    projected["document"] = e["multiBody"]["pending"]["document"].clone();
    let mut child = propose(&e, vec![replace(&projected, 0, "Revised")]);
    child["parentToken"] = e["multiBody"]["pending"]["token"].clone();
    let f = call(&reg, dir, child).unwrap();
    for request in [decide(&f, &[0], false), decide(&f, &[2], true)] {
        refuse(&reg, dir, &f, request)
    }
    let g = call(&reg, dir, decide(&f, &[0, 1, 2], true)).unwrap();
    assert_eq!(block(&g, 0)["runs"][0]["text"], "Revised");
    let h = call(&reg, dir, action(&g, "undo")).unwrap();
    assert_eq!(h["document"], v["document"]);
    let i = call(&reg, dir, proposal(&h)).unwrap();
    let j = call(&reg, dir, decide(&i, &[0, 1], false)).unwrap();
    assert_eq!(j["document"], v["document"]);
    let k = call(&reg, dir, proposal(&j)).unwrap();
    let path = Path::new(v["path"].as_str().unwrap());
    fs::rename(path, dir.join("orig.od")).unwrap();
    fs::copy(dir.join("orig.od"), path).unwrap();
    refuse(&reg, dir, &k, decide(&k, &[0, 1], true));
}
