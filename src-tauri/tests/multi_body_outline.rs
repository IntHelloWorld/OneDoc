//! Paired with tests/contracts/multiBodyOutline.golden.test.ts.
use onedoc_lib::models::{DocBlock, DocDocument, HeadingNumbering, MultiBodyPolicy};
use onedoc_lib::numbering::{
    compute_heading_numbers, find_references_between_number_maps, multi_body_outline,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    policy: MultiBodyPolicy,
    document: DocDocument,
    numbering: HeadingNumbering,
    expected: Vec<String>,
}

fn case() -> Case {
    serde_json::from_str(include_str!("fixtures/odxml/multi-body/outline.json")).unwrap()
}

#[test]
fn numbering_uses_one_flat_stream_and_follows_instance_ids_through_a_move() {
    let Case {
        mut document,
        policy,
        numbering,
        expected,
    } = case();
    let before = multi_body_outline(&policy, &document, &numbering).unwrap();
    let old = compute_heading_numbers(&document.blocks, &numbering);
    assert_eq!(
        before.iter().map(|h| &h.prefix).collect::<Vec<_>>(),
        expected.iter().collect::<Vec<_>>()
    );
    assert!(before.iter().all(|h| h.text == "Plan"));
    // The unnumbered parent is writable. Its child starts a fixed run.
    assert_eq!(before[2].owner_id, policy.owners[0].id());
    assert_eq!(before[3].owner_id, policy.owners[1].id());
    // A printed page restart starts neither a new owner nor a new chapter counter.
    assert_eq!(before[4].owner_id, policy.owners[2].id());
    assert_eq!(before[6].owner_id, policy.owners[2].id());
    let prompt = document.blocks[4].clone();
    document.blocks.swap(6, 7);
    let after = multi_body_outline(&policy, &document, &numbering).unwrap();
    assert_eq!(after[4].block_id, before[5].block_id);
    assert_eq!(after[5].block_id, before[4].block_id);
    assert_eq!(after[5].prefix, expected[5]);
    let next = compute_heading_numbers(&document.blocks, &numbering);
    let hits = find_references_between_number_maps(&document.blocks, &old, &next);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].heading_block_id, before[4].block_id);
    let DocBlock::Paragraph { id, .. } = &document.blocks[10] else {
        panic!("expected the cross-reference paragraph");
    };
    assert_eq!(&hits[0].block_id, id);
    assert_eq!(document.blocks[4], prompt);
    document.blocks.swap(1, 3);
    assert!(multi_body_outline(&policy, &document, &numbering).is_err());
}
