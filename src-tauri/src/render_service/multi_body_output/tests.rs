use super::*;

#[test]
fn final_link_coverage_cannot_be_replaced_by_outline_entries() {
    let observation = |links| Observation {
        pages: 2,
        destinations: vec![("first".into(), 1), ("second".into(), 1)],
        link_counts: std::collections::HashMap::from([(1, links)]),
    };
    assert!(validate_output(observation(1), Some(observation(2))).is_err());
    assert_eq!(
        validate_output(observation(2), Some(observation(2))).unwrap(),
        2
    );
}
