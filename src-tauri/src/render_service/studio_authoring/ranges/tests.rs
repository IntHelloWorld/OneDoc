use super::*;
use crate::template_pkg::compute_template_revision;
use serde_json::json;

fn owner(n: u32, fixed: bool, ids: &[&str]) -> MasterOwner {
    MasterOwner {
        id: format!("r_{n:032x}"),
        lineage_key: format!("l_{n:032x}"),
        fixed,
        blocks: ids
            .iter()
            .map(|id| {
                serde_json::from_value(json!({
                    "type": "paragraph", "id": id, "runs": [{"text": "Plan"}]
                }))
                .unwrap()
            })
            .collect(),
    }
}

fn plain() -> MasterBody {
    MasterBody {
        owners: vec![owner(1, false, &["a", "p", "q", "b", "c"])],
        form: None,
        example_ids: vec![],
    }
}

fn revision() -> RangeRevision {
    RangeRevision {
        master_revision: compute_template_revision(b"master"),
        generation: 7,
    }
}

fn edit(body: &MasterBody, action: RangeAction, selected: Range<usize>) -> RangeEdit {
    RangeEdit {
        revision: revision(),
        action,
        blocks: body
            .owners
            .iter()
            .flat_map(|o| &o.blocks)
            .skip(selected.start)
            .take(selected.len())
            .cloned()
            .collect(),
    }
}

fn confirm(body: &MasterBody, action: RangeAction, selected: Range<usize>) -> MasterBody {
    let review = review_range(body, &revision(), edit(body, action, selected)).unwrap();
    let approval = review.impact().clone();
    review.confirm(body, &revision(), &approval).unwrap()
}

fn resize(lock: &MasterOwner) -> RangeAction {
    RangeAction::Resize {
        owner_id: lock.id.clone(),
    }
}

fn release(lock: &MasterOwner) -> RangeAction {
    RangeAction::Release {
        owner_id: lock.id.clone(),
    }
}

fn ids(body: &MasterBody) -> Vec<Vec<&str>> {
    body.owners
        .iter()
        .map(|o| o.blocks.iter().map(DocBlock::id).collect())
        .collect()
}

fn identities(body: &MasterBody) -> Vec<(&str, &str)> {
    body.owners
        .iter()
        .map(|o| (o.id.as_str(), o.lineage_key.as_str()))
        .collect()
}

#[test]
fn a_split_retains_the_left_identity_and_release_restores_ordinary_content() {
    let start = plain();
    let locked = confirm(&start, RangeAction::Fix, 1..2);
    assert_eq!(ids(&locked), [vec!["a"], vec!["p"], vec!["q", "b", "c"]]);
    assert_eq!(identities(&locked)[0], identities(&start)[0]);
    assert!(locked.owners[1].fixed);
    locked.validate().unwrap();

    let extended = confirm(&locked, resize(&locked.owners[1]), 1..3);
    assert_eq!(ids(&extended), [vec!["a"], vec!["p", "q"], vec!["b", "c"]]);
    let shrunk = confirm(&extended, resize(&extended.owners[1]), 2..3);
    assert_eq!(ids(&shrunk), [vec!["a", "p"], vec!["q"], vec!["b", "c"]]);
    assert_eq!(identities(&locked), identities(&extended));
    assert_eq!(identities(&locked), identities(&shrunk));
    let review = review_range(
        &shrunk,
        &revision(),
        edit(&shrunk, release(&shrunk.owners[1]), 2..3),
    )
    .unwrap();
    let impact = review.impact().clone();
    assert!(impact.single_writable_span);
    assert_eq!(
        impact.retired_owner_ids,
        [shrunk.owners[1].id.clone(), shrunk.owners[2].id.clone()]
    );
    let restored = review.confirm(&shrunk, &revision(), &impact).unwrap();
    assert_eq!(restored, start);
    assert!(restored.validate().is_err());
    shrunk.validate().unwrap();
}

#[test]
fn merging_two_locks_requires_approval_for_the_consumed_span_and_retired_lock() {
    let mut body = plain();
    body.owners.insert(0, owner(2, true, &["cover"]));
    body.owners.push(owner(3, true, &["end"]));
    let one = confirm(&body, RangeAction::Fix, 2..3);
    let two = confirm(&one, RangeAction::Fix, 4..5);
    assert_eq!(two.owners.len(), 7);
    let combine =
        || review_range(&two, &revision(), edit(&two, resize(&two.owners[4]), 3..5)).unwrap();
    let mut partial = combine().impact().clone();
    assert_eq!(
        partial.retired_owner_ids,
        [two.owners[3].id.clone(), two.owners[4].id.clone()]
    );
    partial.retired_owner_ids.pop();
    assert!(combine().confirm(&two, &revision(), &partial).is_err());

    let joined = confirm(&two, resize(&two.owners[4]), 3..5);
    assert_eq!(
        ids(&joined),
        [
            vec!["cover"],
            vec!["a"],
            vec!["p", "q", "b"],
            vec!["c"],
            vec!["end"]
        ]
    );
    assert_eq!(identities(&joined)[2], identities(&two)[2]);
    assert_eq!(identities(&joined)[3], identities(&two)[5]);
    let released = confirm(&joined, release(&joined.owners[2]), 2..5);
    assert_eq!(released, body);
}

#[test]
fn stale_selection_and_confirmation_never_publish_an_earlier_decision() {
    let body = plain();
    let mut old = revision();
    old.master_revision = compute_template_revision(b"other");
    let mut undone = revision();
    undone.generation += 1;
    let mut malformed = revision();
    malformed.master_revision.clear();
    let choose = || edit(&body, RangeAction::Fix, 1..2);
    let malformed_edit = RangeEdit {
        revision: malformed.clone(),
        ..choose()
    };
    assert!(review_range(&body, &malformed, malformed_edit).is_err());
    for wrong in [old, undone] {
        assert!(review_range(&body, &wrong, choose()).is_err());
        let review = review_range(&body, &revision(), choose()).unwrap();
        let approval = review.impact().clone();
        assert!(review.confirm(&body, &wrong, &approval).is_err());
    }
    let review = review_range(&body, &revision(), choose()).unwrap();
    let mut changed = body.clone();
    changed.owners[0].blocks.swap(3, 4);
    let approval = review.impact().clone();
    assert!(review.confirm(&changed, &revision(), &approval).is_err());
    assert_eq!(body, plain());
}

#[test]
fn reject_gaps_outer_edges_crossings_partial_release_and_disjoint_resize() {
    let body = plain();
    let mut gap = edit(&body, RangeAction::Fix, 1..4);
    gap.blocks.remove(1);
    assert!(review_range(&body, &revision(), gap).is_err());
    for selected in [0..0, 0..2, 2..5, 0..5] {
        assert!(review_range(&body, &revision(), edit(&body, RangeAction::Fix, selected)).is_err());
    }
    let locked = confirm(&body, RangeAction::Fix, 1..3);
    let lock = &locked.owners[1];
    for (action, selected) in [
        (RangeAction::Fix, 1..4),
        (release(lock), 1..2),
        (resize(lock), 3..4),
        (resize(lock), 1..3),
        (resize(lock), 0..5),
        (release(&locked.owners[0]), 1..3),
    ] {
        assert!(review_range(&locked, &revision(), edit(&locked, action, selected)).is_err());
    }
}

fn bound_objects() -> MasterBody {
    let mut body = plain();
    let blocks = &mut body.owners[0].blocks;
    blocks[1] = serde_json::from_value(json!({
        "type":"table","id":"p","headers":["Plan"],"rows":[["Body"]],"grid":{}
    }))
    .unwrap();
    blocks[2] = serde_json::from_value(json!({
        "type":"paragraph","id":"q","runs":[{"text":"Plan"}],
        "artwork":{"kind":"wrap","shapes":[{"xEmu":1,"yEmu":2,"widthEmu":50,"heightEmu":50,"zIndex":1}]}
    })).unwrap();
    blocks[3] = serde_json::from_value(json!({
        "type":"section_break","id":"b","pageNumberStart":3,"orientation":"landscape"
    }))
    .unwrap();
    let key = format!("f_{:032x}", 1);
    body.form = Some(serde_json::from_value(json!({
        "definitions":[{"key":key,"label":"Plan"}],
        "occurrences":[
            {"occurrenceId": format!("o_{:032x}",1), "key":key,"blockId":"a","start":0,"end":4},
            {"occurrenceId": format!("o_{:032x}",2), "key":key,"blockId":"p","cell":{"row":0,"col":0},"start":0,"end":4}
        ]
    })).unwrap());
    body
}

#[test]
fn affected_objects_and_linked_hosts_are_indivisible() {
    let body = bound_objects();
    let choose = || edit(&body, RangeAction::Fix, 1..4);
    let review = review_range(&body, &revision(), choose()).unwrap();
    let approval = review.impact().clone();
    assert_eq!(approval.anchor_ids, ["q"]);
    assert_eq!(approval.table_ids, ["p"]);
    assert_eq!(approval.section_ids, ["b"]);
    assert_eq!(
        approval.occurrence_ids,
        [format!("o_{:032x}", 1), format!("o_{:032x}", 2)]
    );
    assert_eq!(
        approval
            .moves
            .iter()
            .map(|m| m.block_id.as_str())
            .collect::<Vec<_>>(),
        ["p", "q", "b", "c"]
    );
    let mut partial = approval;
    partial.occurrence_ids.remove(0);
    assert!(review.confirm(&body, &revision(), &partial).is_err());
    let locked = confirm(&body, RangeAction::Fix, 1..4);
    assert_eq!(locked.form, body.form);
    assert_eq!(locked.owners[1].blocks, body.owners[0].blocks[1..4]);

    let mut table = choose();
    let DocBlock::Table { rows, .. } = &mut table.blocks[0] else {
        panic!()
    };
    rows.clear();
    assert!(review_range(&body, &revision(), table).is_err());
    let mut detached = choose();
    let DocBlock::Paragraph { artwork, .. } = &mut detached.blocks[1] else {
        panic!()
    };
    *artwork = None;
    assert!(review_range(&body, &revision(), detached).is_err());
    let mut dangling = body.clone();
    dangling.form.as_mut().unwrap().occurrences[1].block_id = "unknown".into();
    assert!(review_range(&dangling, &revision(), choose()).is_err());
}
