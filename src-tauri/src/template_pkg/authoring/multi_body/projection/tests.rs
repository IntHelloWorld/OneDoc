use super::*;
use crate::common::image::asset_bytes_to_data_uri;
use crate::models::{MultiBodyScope, TextRun};
use serde_json::{json, Value};

const KEY: &str = "f_12345678123456781234567812345678";
const FIRST: &str = "o_11111111111111111111111111111111";
const SECOND: &str = "o_22222222222222222222222222222222";

fn png(pixel: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut writer = png::Encoder::new(&mut bytes, 1, 1).write_header().unwrap();
    writer.write_image_data(&[pixel]).unwrap();
    writer.finish().unwrap();
    bytes
}

fn owner(i: usize, blocks: Value) -> MasterOwner {
    MasterOwner {
        id: format!("r_{i:032x}"),
        lineage_key: format!("l_{i:032x}"),
        fixed: i % 2 == 1,
        blocks: serde_json::from_value(blocks).unwrap(),
    }
}

fn fixture() -> MasterBody {
    let live = asset_bytes_to_data_uri("live.png", &png(21));
    let private = asset_bytes_to_data_uri("example.png", &png(42));
    MasterBody {
        owners: vec![
            owner(0, json!([
                {"type":"paragraph","id":"proof-host","runs":[{"text":"Name: "},{"text":"PROOF","bold":true}]},
                {"type":"image","id":"shared","src":live},
                {"type":"image","id":"private","src":private}
            ])),
            owner(1, json!([
                {"type":"table","id":"origin","headers":["Name","Value"],"rows":[["PROOF",""]],
                 "grid":{"cells":[{"row":1,"col":0,"colSpan":2}]}},
                {"type":"image","id":"fixed","src":live,"caption":"Stamp"}
            ])),
            owner(2, json!([
                {"type":"paragraph","id":"sample","layoutRef":"base","align":"center","indent":true,
                  "runs":[{"text":"SECRET"}]},
                {"type":"section_break","id":"carrier","orientation":"landscape"}
            ])),
        ],
        form: Some(serde_json::from_value(json!({
            "definitions":[{"key":KEY,"label":"Name","initial":"Alex"}],
            "occurrences":[
                {"occurrenceId":SECOND,"key":KEY,"blockId":"origin","cell":{"row":1,"col":0},"start":0,"end":5},
                {"occurrenceId":FIRST,"key":KEY,"blockId":"proof-host","start":6,"end":11}
            ]
        })).unwrap()),
        example_ids: vec!["private".into(),"sample".into()],
    }
}

fn make(body: &MasterBody) -> Projection {
    project(body, "profile", "Proposal", "2026-12-01T00:00:00Z", false).unwrap()
}

#[test]
fn two_instances_rekey_every_occurrence_and_keep_only_live_media_and_styled_starts() {
    let body = fixture();
    let a = make(&body);
    let b = make(&body);
    let a_form = a.policy.form.as_ref().unwrap();
    let b_form = b.policy.form.as_ref().unwrap();
    assert_ne!(a.doc.id, b.doc.id);
    assert_eq!(a.doc.blocks.len(), 6);
    assert_eq!(a.assets.len(), 1);
    assert_eq!(a.assets.values().next().unwrap(), &png(21));
    assert_eq!(a.assets, b.assets);
    for (old, (x, y)) in body
        .owners
        .iter()
        .zip(a.policy.owners.iter().zip(&b.policy.owners))
    {
        assert_ne!(x.id(), y.id());
        assert_ne!(old.id, x.id());
        assert_eq!(
            serde_json::to_value(x).unwrap()["lineageKey"],
            old.lineage_key
        );
        assert_eq!(
            serde_json::to_value(y).unwrap()["lineageKey"],
            old.lineage_key
        );
    }
    let a_wire = serde_json::to_string(&(&a.doc, &a.policy)).unwrap();
    for private in [
        FIRST,
        SECOND,
        "PROOF",
        "SECRET",
        "proof-host",
        "private",
        "data:image",
    ] {
        assert!(!a_wire.contains(private), "{private}");
    }
    for block in &b.doc.blocks {
        assert!(!a_wire.contains(block.id()));
    }
    for marker in b_form.checked_runs(&b.doc.blocks).unwrap() {
        assert!(!a_wire.contains(marker.field_ref.as_ref().unwrap()));
    }
    let wire = serde_json::to_value(a_form).unwrap();
    assert_eq!(wire["occurrences"][0]["blockId"], a.doc.blocks[0].id());
    assert_eq!(wire["occurrences"][1]["blockId"], a.doc.blocks[2].id());
    assert_eq!(wire["occurrences"][1]["cell"], json!({"row":1, "col":0}));
    assert!(matches!(&a.doc.blocks[4], DocBlock::Paragraph {
        runs, layout_ref: Some(layout), align: Some(align), indent: Some(true), artwork: None, ..
    } if runs.is_empty() && layout == "base" && align == "center"));
    assert!(matches!(&a.doc.blocks[5], DocBlock::SectionBreak { .. }));
    let mut print_copy = a.doc.clone();
    a_form.project(&mut print_copy).unwrap();
    let DocBlock::Paragraph { runs, .. } = &print_copy.blocks[0] else {
        panic!()
    };
    assert_eq!(runs[1].bold, Some(true));
    assert_eq!(runs[1].text, "Alex");
    let DocBlock::Table { rows, .. } = &print_copy.blocks[2] else {
        panic!()
    };
    assert_eq!(rows[0], ["Alex", ""]);
}

#[test]
fn bad_hosts_and_hidden_section_carriers_fail_before_projection() {
    let mut body = fixture();
    body.example_ids.push("proof-host".into());
    assert!(project(&body, "profile", "", "", false).is_err());
    let mut body = fixture();
    body.example_ids.push("carrier".into());
    assert!(project(&body, "profile", "", "", false).is_err());
    let mut body = fixture();
    let occurrence = &mut body.form.as_mut().unwrap().occurrences[0];
    occurrence.cell.as_mut().unwrap().col = 1;
    occurrence.end = 0;
    assert!(project(&body, "profile", "", "", false).is_err());
}

#[test]
fn fixed_blocks_sections_and_markers_stay_bound_while_text_values_and_membership_change() {
    let Projection {
        doc,
        policy,
        assets,
    } = make(&fixture());
    let frozen = bindings(&policy, &doc, &assets).unwrap();
    assert_eq!(frozen.asset_hashes.len(), 1);
    assert_eq!(frozen, bindings(&policy, &doc, &assets).unwrap());
    let mut edited = doc.clone();
    edited.blocks.remove(1);
    edited
        .fields
        .as_mut()
        .unwrap()
        .insert(KEY.into(), "Sam".into());
    let DocBlock::Paragraph { runs, .. } = &mut edited.blocks[0] else {
        panic!()
    };
    runs[0] = TextRun::plain("Writer: ");
    frozen.verify(&policy, &edited, &assets).unwrap();

    let mut tampered = doc.clone();
    let DocBlock::Paragraph { runs, .. } = &mut tampered.blocks[0] else {
        panic!()
    };
    runs[1].bold = None;
    assert!(frozen.verify(&policy, &tampered, &assets).is_err());
    let mut tampered = doc.clone();
    let DocBlock::Image { caption, .. } = &mut tampered.blocks[3] else {
        panic!()
    };
    *caption = None;
    assert!(frozen.verify(&policy, &tampered, &assets).is_err());
    let mut tampered = doc.clone();
    tampered.blocks.pop();
    assert!(frozen.verify(&policy, &tampered, &assets).is_err());
    let mut tampered_policy = policy.clone();
    tampered_policy.version = 1;
    assert!(frozen.verify(&tampered_policy, &doc, &assets).is_err());

    assert!(frozen.verify(&policy, &doc, &Assets::new()).is_err());
    let mut replaced = assets.clone();
    *replaced.values_mut().next().unwrap() = png(42);
    assert!(frozen.verify(&policy, &doc, &replaced).is_err());
    let mut extra = assets;
    extra.insert(asset_path(&sha256_hex(&png(42)), "png"), png(42));
    assert!(frozen.verify(&policy, &doc, &extra).is_err());
    let mut bad = frozen.clone();
    bad.asset_hashes.values_mut().next().unwrap().truncate(16);
    assert!(bad.validate().is_err());
    let mut wire = serde_json::to_value(&frozen).unwrap();
    wire["spare"] = json!(true);
    assert!(serde_json::from_value::<Bindings>(wire).is_err());
}

#[test]
fn original_writable_anchors_cannot_be_removed_or_rebound_but_new_anchors_are_legal() {
    let live = asset_bytes_to_data_uri("live.png", &png(21));
    let body = MasterBody {
        owners: vec![
            owner(
                0,
                json!([
                    {"type":"paragraph","id":"with-art","runs":[],"artwork":{"kind":"wrap",
                        "shapes":[{"xEmu":1,"yEmu":2,"widthEmu":20,"heightEmu":20,"zIndex":0}]}},
                    {"type":"image","id":"with-anchor","src":live,
                        "layout":{"widthEmu":50,"heightEmu":80,"anchor":{"xEmu":1,"yEmu":2,
                        "horizontal":"column","vertical":"paragraph","wrap":"none","zIndex":1}}},
                    {"type":"section_break","id":"boundary"},
                    {"type":"paragraph","id":"empty","runs":[]}
                ]),
            ),
            owner(
                1,
                json!([{"type":"paragraph","id":"instruction","runs":[{"text":"Plan"}]}]),
            ),
            owner(2, json!([{"type":"paragraph","id":"start","runs":[]}])),
        ],
        form: None,
        example_ids: vec![],
    };
    let Projection {
        doc,
        policy,
        assets,
    } = make(&body);
    let frozen = bindings(&policy, &doc, &assets).unwrap();
    assert_eq!(frozen.anchor_hashes.len(), 2);
    let mut moved = doc.clone();
    moved.blocks.swap(0, 1);
    frozen.verify(&policy, &moved, &assets).unwrap();
    moved.blocks.swap(0, 3);
    assert!(frozen.verify(&policy, &moved, &assets).is_err());
    let mut removed = doc.clone();
    removed.blocks.remove(0);
    assert!(frozen.verify(&policy, &removed, &assets).is_err());
    let mut changed = doc.clone();
    let DocBlock::Image {
        layout: Some(layout),
        ..
    } = &mut changed.blocks[1]
    else {
        panic!()
    };
    layout.anchor.as_mut().unwrap().x_emu += 1;
    assert!(frozen.verify(&policy, &changed, &assets).is_err());
    let mut stripped = frozen.clone();
    stripped.anchor_hashes.clear();
    assert!(stripped.verify(&policy, &doc, &assets).is_err());
    let mut added = doc.clone();
    let mut new_anchor = doc.blocks[0].clone();
    let owner_id = policy.owners[0].id();
    let fresh = format!("b_{}_{:032x}", &owner_id[2..], 3);
    *new_anchor.id_mut() = fresh.clone();
    added.blocks.push(new_anchor);
    let scope = MultiBodyScope {
        owner_ids: vec![owner_id.into()],
        fresh_ids: vec![fresh],
        ..Default::default()
    };
    assert!(policy.validate_change(&doc, &added, &scope).is_err());
    assert!(frozen.verify(&policy, &added, &assets).is_err());
    let new_anchor = added.blocks.pop().unwrap();
    added.blocks.insert(0, new_anchor);
    policy.validate_change(&doc, &added, &scope).unwrap();
    frozen.verify(&policy, &added, &assets).unwrap();
    let hosts = doc
        .blocks
        .iter()
        .map(|b| (b.id().to_owned(), b.id().to_owned()))
        .collect();
    let mut copy = Projection {
        doc: added,
        policy,
        assets,
    };
    let rebound = frozen.fork(&copy, &hosts).unwrap();
    assert_eq!(rebound.anchor_hashes, frozen.anchor_hashes);
    assert_eq!(rebound.anchor_hashes.len(), 2);
    copy.doc.blocks.remove(0);
    rebound
        .verify(&copy.policy, &copy.doc, &copy.assets)
        .unwrap();
    copy.doc.blocks.remove(0);
    assert!(rebound
        .verify(&copy.policy, &copy.doc, &copy.assets)
        .is_err());
}
