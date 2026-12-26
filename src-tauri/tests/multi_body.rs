//! The paired TypeScript suite uses these exact inputs and expected bytes.
use onedoc_lib::models::{DocBlock, DocDocument, MultiBodyPolicy, MultiBodyScope};
use onedoc_lib::od_format::{
    multi_body_from_xml, multi_body_to_xml, od_xml_to_document, validate_multi_body_source,
    MultiBodySource,
};
use serde::Deserialize;

const XML: &str = include_str!("fixtures/odxml/multi-body/canonical.xml");

#[derive(Deserialize)]
struct Example {
    document: DocDocument,
    policy: MultiBodyPolicy,
}

fn example() -> Example {
    serde_json::from_str(include_str!("fixtures/odxml/multi-body/document.json")).unwrap()
}

#[test]
fn canonical_bytes_survive_three_saves_without_ordinal_restoration() {
    let Example { document, policy } = example();
    assert_eq!(document.blocks.len(), 20);
    assert!(od_xml_to_document(XML).is_err());
    let mut xml = multi_body_to_xml(&policy, &document).unwrap();
    let mut empty = document.clone();
    empty.blocks.clear();
    empty.fields = None;
    for _ in 0..3 {
        assert_eq!(xml, XML);
        let current = multi_body_from_xml(&policy, &empty, &xml).unwrap();
        assert_eq!(current.blocks, document.blocks);
        assert_eq!(current.fields, document.fields);
        xml = multi_body_to_xml(&policy, &current).unwrap();
    }
}

#[test]
fn two_blank_writable_starts_without_fields_edges_or_sections() {
    let Example { document, policy } =
        serde_json::from_str(include_str!("fixtures/odxml/multi-body/plain.json")).unwrap();
    let xml = include_str!("fixtures/odxml/multi-body/plain.xml");
    assert!(od_xml_to_document(xml).is_err());
    assert_eq!(multi_body_to_xml(&policy, &document).unwrap(), xml);
    let current = multi_body_from_xml(&policy, &document, xml).unwrap();
    assert_eq!(current.blocks, document.blocks);
    assert_eq!(current.fields, None);
}

#[test]
fn malformed_or_ambiguous_structure_cannot_trigger_legacy_repair() {
    #[derive(Deserialize)]
    struct Corruption {
        name: String,
        before: String,
        after: String,
    }
    let Example { document, policy } = example();
    let cases: Vec<Corruption> =
        serde_json::from_str(include_str!("fixtures/odxml/multi-body/refused.json")).unwrap();
    for case in cases {
        assert_eq!(XML.matches(&case.before).count(), 1, "{}", case.name);
        let xml = XML.replace(&case.before, &case.after);
        assert!(
            multi_body_from_xml(&policy, &document, &xml).is_err(),
            "{}",
            case.name
        );
    }
}

#[test]
fn trusted_scope_and_source_have_distinct_structural_permissions() {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Change {
        name: String,
        start: usize,
        count: usize,
        insert: Vec<DocBlock>,
        owner_ids: Vec<String>,
        fresh_ids: Vec<String>,
        valid: bool,
        source: bool,
    }
    let Example { document, policy } = example();
    let cases: Vec<Change> =
        serde_json::from_str(include_str!("fixtures/odxml/multi-body/changes.json")).unwrap();
    for case in cases {
        let mut next = document.clone();
        next.blocks
            .splice(case.start..case.start + case.count, case.insert);
        let scope = MultiBodyScope {
            owner_ids: case.owner_ids,
            fresh_ids: case.fresh_ids,
            ..Default::default()
        };
        let change = policy.validate_change(&document, &next, &scope);
        assert_eq!(change.is_ok(), case.valid, "{}: {:?}", case.name, change);
        let source = validate_multi_body_source(
            &policy,
            &document,
            &next,
            MultiBodySource::Owner(&scope.owner_ids[0]),
        );
        assert_eq!(source.is_ok(), case.source, "{}: {:?}", case.name, source);
        if case.valid {
            let xml = multi_body_to_xml(&policy, &next).unwrap();
            let read = multi_body_from_xml(&policy, &document, &xml).unwrap();
            assert_eq!(read.blocks, next.blocks);
        }
    }
}

#[test]
fn a_field_value_changes_without_moving_any_occurrence() {
    let Example { document, policy } = example();
    let key = &policy.editable_field_keys[0];
    let mut next = document.clone();
    next.fields
        .as_mut()
        .unwrap()
        .insert(key.clone(), String::new());
    let xml = multi_body_to_xml(&policy, &next).unwrap();
    assert_eq!(xml.matches("<od-ref ").count(), 3);
    let parsed = multi_body_from_xml(&policy, &document, &xml).unwrap();
    validate_multi_body_source(&policy, &document, &parsed, MultiBodySource::Field(key)).unwrap();
    assert!(validate_multi_body_source(
        &policy,
        &document,
        &parsed,
        MultiBodySource::Owner(policy.owners[1].id())
    )
    .is_err());
    assert_eq!(parsed.blocks, document.blocks);
}
