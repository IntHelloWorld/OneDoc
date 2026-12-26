use super::*;
use serde_json::{json, Value};

fn region(n: usize) -> String {
    format!("r_{n:032x}")
}

fn id(owner: usize, n: usize) -> String {
    format!("b_{owner:032x}_{n:032x}")
}

fn paragraph(owner: usize, n: usize, text: &str) -> DocBlock {
    serde_json::from_value(json!({
        "type":"paragraph","id":id(owner,n),"runs":[{"text":text}]
    }))
    .unwrap()
}

fn fixture() -> (MultiBodyPolicy, DocDocument) {
    let mut owners = vec![];
    let mut blocks = vec![];
    for i in 0..7 {
        let lineage_key = format!("l_{i:032x}");
        let id = region(i);
        let block = paragraph(i, 0, "Plan");
        owners.push(if i % 2 == 0 {
            MultiBodyOwner::Fixed {
                id,
                lineage_key,
                block_ids: vec![block.id().into()],
            }
        } else {
            MultiBodyOwner::Writable { id, lineage_key }
        });
        blocks.push(block);
    }
    let policy = MultiBodyPolicy {
        version: 2,
        doc_id: "instance".into(),
        owners,
        editable_field_keys: vec![],
        form: None,
    };
    let doc = DocDocument {
        id: policy.doc_id.clone(),
        title: "Plan".into(),
        style_profile_id: "template".into(),
        blocks,
        fields: None,
        updated_at: "now".into(),
    };
    policy.validate_document(&doc).unwrap();
    (policy, doc)
}

fn middle() -> MultiBodyScope {
    MultiBodyScope {
        owner_ids: vec![region(3)],
        ..Default::default()
    }
}

#[test]
fn closed_policy_rejects_legacy_keys_null_and_positional_records() {
    let (policy, _) = fixture();
    let raw = serde_json::to_value(&policy).unwrap();
    assert!(raw.get("form").is_none());
    assert_eq!(
        serde_json::from_value::<MultiBodyPolicy>(raw.clone()).unwrap(),
        policy
    );
    for key in ["form", "prefixIds", "body", "owners"] {
        let mut bad = raw.clone();
        bad[key] = Value::Null;
        assert!(
            serde_json::from_value::<MultiBodyPolicy>(bad).is_err(),
            "{key}"
        );
    }
    let mut bad = raw.clone();
    bad["owners"][1]["blockIds"] = json!([]);
    assert!(serde_json::from_value::<MultiBodyPolicy>(bad).is_err());
    let bad = json!([2, "instance", raw["owners"], []]);
    assert!(serde_json::from_value::<MultiBodyPolicy>(bad).is_err());
    let mut bad = raw;
    bad["owners"][1] = json!(["writable", region(1), format!("l_{:032x}", 1)]);
    assert!(serde_json::from_value::<MultiBodyPolicy>(bad).is_err());
}

#[test]
fn repeat_rules_and_mutable_instances_do_not_enter_multi_body_documents() {
    let (policy, mut doc) = fixture();
    let mut raw = serde_json::to_value(&policy).unwrap();
    raw["form"] = json!({"definitions":[],"occurrences":[],"repeatRows":[{
        "blockId":id(0,0), "patternRow":1, "beforeRow":2, "occurrenceIds":[format!("o_{:032x}",1)]
    }]});
    assert!(serde_json::from_value::<MultiBodyPolicy>(raw).is_err());
    doc.blocks[0] = serde_json::from_value(json!({
        "type":"table","id":id(0,0),"headers":["H"],"rows":[["V"]],
        "grid":{"repeatRows":[{"id":format!("r_{:032x}",42),"values":{}}]}
    }))
    .unwrap();
    assert!(policy.validate_document(&doc).is_err());
}

#[test]
fn multi_body_forms_require_named_records_and_explicit_cells() {
    let (policy, _) = fixture();
    let mut raw = serde_json::to_value(&policy).unwrap();
    let key = format!("f_{:032x}", 1);
    let occ = format!("o_{:032x}", 1);
    raw["editableFieldKeys"] = json!([key]);
    raw["form"] = json!({
        "definitions":[{"key":key,"label":"Name"}],
        "occurrences":[{"occurrenceId":occ,"key":key,"blockId":id(3,0),"cell":{"row":0,"col":0}}]
    });
    let decoded: MultiBodyPolicy = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(serde_json::to_value(&decoded).unwrap(), raw);
    for (path, replacement) in [
        ("/form/definitions/0", json!([key, "Name"])),
        (
            "/form/definitions/0",
            json!({"key":key,"label":"Name","unused":1}),
        ),
        ("/form/occurrences/0", json!([occ, key, id(3, 0)])),
        ("/form/occurrences/0/cell", json!([0, 0])),
        ("/form/occurrences/0/cell", Value::Null),
    ] {
        let mut bad = raw.clone();
        *bad.pointer_mut(path).unwrap() = replacement;
        assert!(
            serde_json::from_value::<MultiBodyPolicy>(bad).is_err(),
            "{path}"
        );
    }
}

#[test]
fn owner_order_lineage_fixed_membership_and_material_are_required() {
    let (policy, doc) = fixture();
    for key in ["id", "lineageKey"] {
        let mut raw = serde_json::to_value(&policy).unwrap();
        raw["owners"][1][key] = raw["owners"][3][key].clone();
        let bad: MultiBodyPolicy = serde_json::from_value(raw).unwrap();
        assert!(bad
            .validate_document(&doc)
            .unwrap_err()
            .contains("owners[3]"));
    }
    let mut bad = policy.clone();
    bad.owners.remove(2);
    let mut gap = doc.clone();
    gap.blocks.remove(2);
    assert!(bad.validate_document(&gap).is_err());
    let mut only_one = policy.clone();
    only_one.owners.truncate(3);
    let mut short = doc.clone();
    short.blocks.truncate(3);
    assert!(only_one.validate_document(&short).is_err());
    let mut wrong_id = doc.clone();
    *wrong_id.blocks[2].id_mut() = id(2, 5);
    assert!(policy
        .validate_document(&wrong_id)
        .unwrap_err()
        .contains("blockIds"));
    for i in [2, 3] {
        for kind in ["section_break", "page_break"] {
            let mut layout = doc.clone();
            layout.blocks[i] = serde_json::from_value(json!({"type":kind,"id":id(i,0)})).unwrap();
            assert!(policy.validate_document(&layout).is_err());
        }
    }
    for forged in [
        id(3, 0).to_uppercase(),
        format!("{} ", id(3, 0)),
        id(2, 4),
        String::new(),
    ] {
        let mut malformed = doc.clone();
        *malformed.blocks[3].id_mut() = forged;
        assert!(policy.validate_document(&malformed).is_err());
    }
}

#[test]
fn validate_all_owners_before_accepting_a_scoped_batch() {
    let (policy, doc) = fixture();
    let mut next = doc.clone();
    next.blocks.insert(2, paragraph(1, 1, "Left"));
    next.blocks.insert(4, paragraph(3, 1, "Right"));
    let mut scope = MultiBodyScope {
        owner_ids: vec![region(1), region(3)],
        fresh_ids: vec![id(1, 1), id(3, 1)],
        ..Default::default()
    };
    policy.validate_change(&doc, &next, &scope).unwrap();
    let mut crossed = doc.clone();
    crossed.blocks.swap(1, 3);
    assert!(policy.validate_change(&doc, &crossed, &scope).is_err());
    for index in [0, 3, 7, 8] {
        let mut bad = next.clone();
        let DocBlock::Paragraph { align, .. } = &mut bad.blocks[index] else {
            panic!()
        };
        *align = Some("left".into());
        assert!(policy.validate_change(&doc, &bad, &scope).is_err());
    }
    scope.fresh_ids.pop();
    assert!(policy.validate_change(&doc, &next, &scope).is_err());
    scope.fresh_ids.extend([id(3, 1), id(3, 2)]);
    assert!(policy.validate_change(&doc, &next, &scope).is_err());
    scope.fresh_ids.pop();
    for owner in [region(1), region(2), region(10)] {
        scope.owner_ids.push(owner);
        assert!(policy.validate_change(&doc, &next, &scope).is_err());
        scope.owner_ids.pop();
    }
    // A bad baseline cannot be repaired implicitly by a well-formed result.
    assert!(policy.validate_change(&crossed, &next, &scope).is_err());
}

#[test]
fn last_removal_keeps_an_explicit_fresh_empty_start() {
    let (policy, doc) = fixture();
    let mut empty = doc.clone();
    empty.blocks.remove(3);
    let mut scope = middle();
    assert!(policy.validate_change(&doc, &empty, &scope).is_err());
    empty.blocks.insert(
        3,
        serde_json::from_value(json!({"type":"paragraph","id":id(3,1),"runs":[]})).unwrap(),
    );
    assert!(policy.validate_change(&doc, &empty, &scope).is_err());
    scope.fresh_ids.push(id(3, 1));
    policy.validate_change(&doc, &empty, &scope).unwrap();
    scope.fresh_ids.push(id(3, 1));
    assert!(policy.validate_change(&doc, &empty, &scope).is_err());
}

#[test]
fn sections_move_with_reflow_but_never_past_surviving_blocks() {
    let (policy, mut doc) = fixture();
    doc.blocks.insert(
        4,
        serde_json::from_value(json!({
            "type":"section_break","id":id(3,1),"pageNumberStart":2
        }))
        .unwrap(),
    );
    doc.blocks.insert(5, paragraph(3, 2, "After"));
    let mut next = doc.clone();
    next.blocks.insert(3, paragraph(3, 3, "Before"));
    let mut scope = middle();
    scope.fresh_ids.push(id(3, 3));
    policy.validate_change(&doc, &next, &scope).unwrap();
    next.blocks.swap(4, 6);
    assert!(policy.validate_change(&doc, &next, &scope).is_err());
    let mut removed = doc.clone();
    removed.blocks.remove(4);
    assert!(policy.validate_change(&doc, &removed, &middle()).is_err());
    scope.fresh_ids = vec![id(3, 1)];
    assert!(policy.validate_change(&removed, &doc, &scope).is_err());
    let mut changed = doc.clone();
    let DocBlock::SectionBreak {
        page_number_start, ..
    } = &mut changed.blocks[4]
    else {
        panic!()
    };
    *page_number_start = Some(3);
    assert!(policy.validate_change(&doc, &changed, &middle()).is_err());
}

#[test]
fn keep_each_anchor_with_its_existing_artwork_or_picture() {
    let (policy, mut doc) = fixture();
    doc.blocks.insert(4,serde_json::from_value(json!({
        "type":"paragraph","id":id(3,1),"runs":[{"text":"caption"}],
        "artwork":{"kind":"wrap","shapes":[{"xEmu":1,"yEmu":2,"widthEmu":50,"heightEmu":50,"zIndex":1}]}
    })).unwrap());
    doc.blocks.insert(5,serde_json::from_value(json!({
        "type":"image","id":id(3,2),"src":"assets/figure.png",
        "layout":{"widthEmu":500,"heightEmu":500,"anchor":{
            "xEmu":1,"yEmu":2,"horizontal":"column","vertical":"paragraph","wrap":"topAndBottom","zIndex":1
        }}
    })).unwrap());
    let mut moved = doc.clone();
    moved.blocks.swap(4, 5);
    policy.validate_change(&doc, &moved, &middle()).unwrap();
    for i in [4, 5] {
        let mut removed = doc.clone();
        removed.blocks.remove(i);
        assert!(policy.validate_change(&doc, &removed, &middle()).is_err());
        let mut detached = doc.clone();
        detached.blocks[i] = paragraph(3, i - 3, "caption");
        assert!(policy.validate_change(&doc, &detached, &middle()).is_err());
    }
    let DocBlock::Image { src, .. } = &mut moved.blocks[4] else {
        panic!()
    };
    *src = "assets/other.png".into();
    assert!(policy.validate_change(&doc, &moved, &middle()).is_err());
}

#[test]
fn linked_values_have_separate_authority_from_host_text_and_styles() {
    let (mut policy, mut doc) = fixture();
    let key = format!("f_{:032x}", 1);
    let first = format!("o_{:032x}", 1);
    let second = format!("o_{:032x}", 2);
    policy.form = Some(
        serde_json::from_value(json!({
            "definitions":[{"key":key,"label":"Name"}],
            "occurrences":[{"occurrenceId":first,"key":key,"blockId":id(2,0)},
                {"occurrenceId":second,"key":key,"blockId":id(3,0),"cell":{"row":0,"col":0}}]
        }))
        .unwrap(),
    );
    policy.editable_field_keys.push(key.clone());
    doc.blocks[2] = serde_json::from_value(json!({
        "id":id(2,0),"type":"paragraph","runs":[{"text":"\u{fffc}","fieldRef":first}]
    }))
    .unwrap();
    doc.blocks[3] = serde_json::from_value(json!({
        "id":id(3,0),"type":"table","headers":["\u{fffc}","Label"],"rows":[["",""]],
        "headerRuns":[[{"text":"\u{fffc}","fieldRef":second,"bold":true}],[{"text":"Label"}]],"grid":{}
    })).unwrap();
    let mut next = doc.clone();
    next.fields = Some([(key.clone(), "Ada".into())].into());
    assert!(policy.validate_change(&doc, &next, &middle()).is_err());
    let mut scope = MultiBodyScope {
        field_keys: vec![key.clone()],
        ..Default::default()
    };
    policy.validate_change(&doc, &next, &scope).unwrap();
    scope.owner_ids = middle().owner_ids;
    let mut styled = next.clone();
    let DocBlock::Table {
        header_runs: Some(runs),
        ..
    } = &mut styled.blocks[3]
    else {
        panic!()
    };
    runs[0][0].bold = None;
    assert!(policy.validate_change(&doc, &styled, &scope).is_err());
    let mut shifted = next.clone();
    let DocBlock::Table {
        headers,
        header_runs: Some(runs),
        ..
    } = &mut shifted.blocks[3]
    else {
        panic!()
    };
    headers.swap(0, 1);
    runs.swap(0, 1);
    assert!(policy.validate_change(&doc, &shifted, &scope).is_err());
    for value in ["\n".to_owned(), "😀".repeat(2049)] {
        next.fields = Some([(key.clone(), value)].into());
        assert!(policy.validate_change(&doc, &next, &scope).is_err());
    }
    next.fields = Some(Default::default());
    assert!(policy.validate_change(&doc, &next, &scope).is_err());
    policy.editable_field_keys.push("undeclared".into());
    assert!(policy.validate_document(&doc).is_err());
}

#[test]
fn even_title_permission_preserves_fixed_content_style_and_native_metadata() {
    let (policy, doc) = fixture();
    let mut next = doc.clone();
    next.title = "Updated".into();
    assert!(policy.validate_change(&doc, &next, &middle()).is_err());
    let scope = MultiBodyScope {
        allow_title: true,
        ..Default::default()
    };
    policy.validate_change(&doc, &next, &scope).unwrap();
    let mut renamed = next.clone();
    renamed.blocks[0] = paragraph(0, 0, "Updated");
    assert!(policy.validate_change(&doc, &renamed, &scope).is_err());
    let mut restyled = next.clone();
    restyled.style_profile_id = "other".into();
    assert!(policy.validate_change(&doc, &restyled, &scope).is_err());
    next.updated_at = "later".into();
    assert!(policy.validate_change(&doc, &next, &scope).is_err());
}

#[test]
fn refuse_dimensions_and_attributes_the_other_reader_would_change_or_omit() {
    let (policy, mut doc) = fixture();
    let valid_width = |width| {
        check_block(&DocBlock::Image {
            id: id(1, 0),
            src: "assets/x.png".into(),
            width_mm: Some(width),
            alt: None,
            caption: None,
            align: None,
            layout: None,
        })
        .is_ok()
    };
    for width in [0.001, 2.675, 1.005, 12.0, 90.25, 9_007_199_254_740_991.0] {
        assert!(valid_width(width), "{width}");
    }
    for width in [
        0.0,
        -1.0,
        0.0001,
        1.0001,
        f64::INFINITY,
        f64::NAN,
        8_796_093_022_208.06,
        9_007_199_254_740_992.0,
    ] {
        assert!(!valid_width(width), "{width}");
    }
    for mut invalid in [
        json!({"type":"paragraph","align":"Left","runs":[]}),
        json!({"type":"quote","variant":"alert","text":"x"}),
        json!({"type":"image","src":"assets/x.png","align":"justify"}),
        json!({"type":"image","src":"assets/x.png","widthMm":1.0001}),
        json!({"type":"table","headers":["a"],"rows":[],"colWidths":[0]}),
        json!({"type":"table","headers":["a"],"rows":[],"colAligns":["justify"]}),
        json!({"type":"table","headers":[],"rows":[[]]}),
        json!({"type":"table","headers":["a","b"],"rows":[["x"]]}),
        json!({"type":"table","headers":["a"],"rows":[],"headerRuns":[]}),
        json!({"type":"table","headers":["a"],"rows":[["x"]],"rowRuns":[[]]}),
        json!({"type":"divider","style":"dashed"}),
        json!({"type":"section_break","pageNumberStyle":"roman"}),
        json!({"type":"section_break","orientation":"horizontal"}),
        json!({"type":"section_break","breakType":"page"}),
        json!({"type":"heading","level":5,"text":"heading"}),
        json!({"type":"toc","maxLevel":0}),
    ] {
        invalid["id"] = json!(id(3, 1));
        doc.blocks
            .insert(4, serde_json::from_value(invalid).unwrap());
        assert!(policy
            .validate_document(&doc)
            .unwrap_err()
            .contains("blocks[4]"));
        doc.blocks.remove(4);
    }
}

#[test]
fn images_require_one_safe_asset_segment_or_an_exact_supported_uri() {
    let (policy, mut doc) = fixture();
    let mut allowed = |src: &str| {
        doc.blocks[3] = serde_json::from_value(json!({
            "type":"image", "id":id(3,0), "src":src
        }))
        .unwrap();
        policy.validate_document(&doc).is_ok()
    };
    for src in [
        "assets/x-y_1.png",
        "https://host/path",
        "HTTP://host/image",
        "DATA:IMAGE/JPEG;BASE64,Y Q==",
        "data:image/webp;base64,YQ==",
    ] {
        assert!(allowed(src), "{src}");
    }
    for src in [
        "",
        " assets/x.png",
        "assets/.",
        "assets/..",
        "assets/dir/x.png",
        "assets/../x.png",
        "assets/a.png ",
        "http://",
        "https://bad host",
        "https://bad\u{85}host",
        "https://bad\u{feff}host",
        "data:image/png;base64,",
        "data:image/png;v=1;base64,YQ==",
        "data:image/svg+xml;base64,YQ==",
        "data:image/png;base64,Y\u{a0}Q==",
        "data:image/png;base64,Y%Q==",
        "file:///x.png",
    ] {
        assert!(!allowed(src), "{src}");
    }
}
