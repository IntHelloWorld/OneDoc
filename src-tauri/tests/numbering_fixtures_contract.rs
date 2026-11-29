use onedoc_lib::models::{DocBlock, HeadingNumbering};
use onedoc_lib::numbering::{
    check_heading_numbering_compliance, compute_heading_display, compute_heading_numbers,
    find_references_between_number_maps, format_heading_number_by_pattern, parse_chinese_numeral,
    renumber_document_headings, split_heading_num_prefix, strip_auto_numbering_prefix,
    to_chinese_numeral, ComputedHeadingDisplay,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

fn numbering_fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("numbering")
}

fn read_json<T: for<'de> Deserialize<'de>>(name: &str) -> T {
    let path = numbering_fixture_dir().join(name);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("missing numbering fixture {}: {e}", path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("invalid JSON schema in {}: {e}", path.display()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChineseNumeralCase {
    input: i32,
    expected: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseChineseNumeralCase {
    input: String,
    expected: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChineseNumeralsFixture {
    schema_version: u32,
    to_chinese_numeral: Vec<ChineseNumeralCase>,
    parse_chinese_numeral: Vec<ParseChineseNumeralCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadingPlanCase {
    id: String,
    numbering: HeadingNumbering,
    blocks: Vec<DocBlock>,
    expected_display: BTreeMap<String, ComputedHeadingDisplay>,
    expected_numbers: BTreeMap<String, String>,
    #[serde(default)]
    expected_force_renumber_prefixes: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadingPlanFixture {
    schema_version: u32,
    cases: Vec<HeadingPlanCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FormatByPatternCase {
    id: String,
    level: u8,
    counters: [u32; 4],
    numbering: HeadingNumbering,
    expected: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StripPrefixExpected {
    stripped: bool,
    #[serde(default)]
    prefix: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StripPrefixCase {
    id: String,
    text: String,
    level: u8,
    numbering: HeadingNumbering,
    allow_generic_safe: bool,
    expected: StripPrefixExpected,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SplitPrefixExpected {
    num_prefix: String,
    text: String,
    matched: bool,
    #[serde(default)]
    ambiguous: Option<bool>,
    #[serde(default)]
    warning: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SplitPrefixCase {
    id: String,
    raw_text: String,
    level: u8,
    numbering: HeadingNumbering,
    expected: SplitPrefixExpected,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResidualDisplayCleanup {
    numbering: HeadingNumbering,
    blocks: Vec<DocBlock>,
    expected_display: BTreeMap<String, ComputedHeadingDisplay>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuffixAndPrefixFixture {
    schema_version: u32,
    format_heading_number_by_pattern: Vec<FormatByPatternCase>,
    strip_auto_numbering_prefix: Vec<StripPrefixCase>,
    split_heading_num_prefix: Vec<SplitPrefixCase>,
    residual_prefix_display_cleanup: ResidualDisplayCleanup,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComplianceIssueGolden {
    kind: String,
    severity: String,
    block_id: String,
    auto_fixable: bool,
    #[serde(default)]
    expected_prefix: Option<String>,
    #[serde(default)]
    actual_prefix: Option<String>,
    #[serde(default)]
    reference_text: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComplianceCase {
    id: String,
    numbering: HeadingNumbering,
    blocks: Vec<DocBlock>,
    expected_expected_prefixes: BTreeMap<String, String>,
    expected_valid_heading_numbers: Vec<String>,
    expected_issues: Vec<ComplianceIssueGolden>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangedRefHitGolden {
    block_id: String,
    reference_text: String,
    heading_block_id: String,
    heading_text: String,
    old_prefix: String,
    new_prefix: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangedRefCase {
    id: String,
    numbering: HeadingNumbering,
    before_blocks: Vec<DocBlock>,
    after_blocks: Vec<DocBlock>,
    expected_prev_numbers: BTreeMap<String, String>,
    expected_next_numbers: BTreeMap<String, String>,
    expected_hits: Vec<ChangedRefHitGolden>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CrossReferencesFixture {
    schema_version: u32,
    compliance_cases: Vec<ComplianceCase>,
    changed_number_reference_cases: Vec<ChangedRefCase>,
}

fn assert_heading_plan_fixture(file_name: &str) {
    let fixture: HeadingPlanFixture = read_json(file_name);
    assert_eq!(fixture.schema_version, 1);
    assert!(!fixture.cases.is_empty());

    for case in &fixture.cases {
        let actual_display = compute_heading_display(&case.blocks, &case.numbering);
        assert_eq!(
            actual_display, case.expected_display,
            "[{file_name}::{}] compute_heading_display mismatch",
            case.id
        );

        let actual_numbers = compute_heading_numbers(&case.blocks, &case.numbering);
        assert_eq!(
            actual_numbers, case.expected_numbers,
            "[{file_name}::{}] compute_heading_numbers mismatch",
            case.id
        );

        if let Some(expected_force) = &case.expected_force_renumber_prefixes {
            let (renumbered, _changes) =
                renumber_document_headings(&case.blocks, &case.numbering, true);
            let mut actual_force = BTreeMap::new();
            for block in &renumbered {
                if let DocBlock::Heading {
                    id,
                    num_prefix: Some(prefix),
                    ..
                } = block
                {
                    actual_force.insert(id.clone(), prefix.clone());
                }
            }
            assert_eq!(
                &actual_force, expected_force,
                "[{file_name}::{}] force renumber prefixes mismatch",
                case.id
            );
        }
    }
}

#[test]
fn test_od1_chinese_numerals_fixture_parity() {
    let zh: ChineseNumeralsFixture = read_json("chinese_numerals.json");
    assert_eq!(zh.schema_version, 1);

    for case in &zh.to_chinese_numeral {
        assert_eq!(
            to_chinese_numeral(case.input),
            case.expected,
            "to_chinese_numeral({}) mismatch",
            case.input
        );
    }
    for case in &zh.parse_chinese_numeral {
        assert_eq!(
            parse_chinese_numeral(&case.input),
            case.expected,
            "parse_chinese_numeral({:?}) mismatch",
            case.input
        );
    }
}

#[test]
fn test_od1_preset_templates_and_unnumbered_overrides_fixture_parity() {
    assert_heading_plan_fixture("preset_templates.json");
    assert_heading_plan_fixture("unnumbered_and_overrides.json");
}

#[test]
fn test_od1_suffix_and_prefix_stripping_fixture_parity() {
    let sp: SuffixAndPrefixFixture = read_json("suffix_and_prefix_stripping.json");
    assert_eq!(sp.schema_version, 1);

    for case in &sp.format_heading_number_by_pattern {
        let actual = format_heading_number_by_pattern(case.level, case.counters, &case.numbering);
        assert_eq!(
            actual, case.expected,
            "format_heading_number_by_pattern[{}] mismatch",
            case.id
        );
    }

    for case in &sp.strip_auto_numbering_prefix {
        let actual = strip_auto_numbering_prefix(
            &case.text,
            case.level,
            &case.numbering,
            case.allow_generic_safe,
        );
        assert_eq!(
            actual.stripped, case.expected.stripped,
            "strip_auto_numbering_prefix[{}].stripped mismatch",
            case.id
        );
        assert_eq!(
            actual.prefix, case.expected.prefix,
            "strip_auto_numbering_prefix[{}].prefix mismatch",
            case.id
        );
        assert_eq!(
            actual.text, case.expected.text,
            "strip_auto_numbering_prefix[{}].text mismatch",
            case.id
        );
    }

    for case in &sp.split_heading_num_prefix {
        let actual = split_heading_num_prefix(&case.raw_text, case.level, &case.numbering);
        assert_eq!(
            actual.num_prefix, case.expected.num_prefix,
            "split_heading_num_prefix[{}].num_prefix mismatch",
            case.id
        );
        assert_eq!(
            actual.text, case.expected.text,
            "split_heading_num_prefix[{}].text mismatch",
            case.id
        );
        assert_eq!(
            actual.matched, case.expected.matched,
            "split_heading_num_prefix[{}].matched mismatch",
            case.id
        );
        assert_eq!(
            actual.ambiguous, case.expected.ambiguous,
            "split_heading_num_prefix[{}].ambiguous mismatch",
            case.id
        );
        assert_eq!(
            actual.warning, case.expected.warning,
            "split_heading_num_prefix[{}].warning mismatch",
            case.id
        );
    }

    let residual_display = compute_heading_display(
        &sp.residual_prefix_display_cleanup.blocks,
        &sp.residual_prefix_display_cleanup.numbering,
    );
    assert_eq!(
        residual_display, sp.residual_prefix_display_cleanup.expected_display,
        "residual_prefix_display_cleanup mismatch"
    );
}

#[test]
fn test_od1_cross_references_fixture_parity() {
    let xref: CrossReferencesFixture = read_json("cross_references.json");
    assert_eq!(xref.schema_version, 1);

    for case in &xref.compliance_cases {
        let result = check_heading_numbering_compliance(&case.blocks, &case.numbering);
        assert_eq!(
            result.expected_prefixes, case.expected_expected_prefixes,
            "compliance[{}].expected_prefixes mismatch",
            case.id
        );

        let expected_valid: BTreeSet<String> = case
            .expected_valid_heading_numbers
            .iter()
            .cloned()
            .collect();
        assert_eq!(
            result.valid_heading_numbers, expected_valid,
            "compliance[{}].valid_heading_numbers mismatch",
            case.id
        );

        assert_eq!(
            result.issues.len(),
            case.expected_issues.len(),
            "compliance[{}].issues length mismatch: actual={:?}",
            case.id,
            result.issues
        );

        for (idx, (actual, expected)) in result
            .issues
            .iter()
            .zip(case.expected_issues.iter())
            .enumerate()
        {
            assert_eq!(
                actual.kind.as_str(),
                expected.kind,
                "compliance[{}].issues[{idx}].kind mismatch",
                case.id
            );
            assert_eq!(
                actual.severity.as_str(),
                expected.severity,
                "compliance[{}].issues[{idx}].severity mismatch",
                case.id
            );
            assert_eq!(
                actual.block_id, expected.block_id,
                "compliance[{}].issues[{idx}].block_id mismatch",
                case.id
            );
            assert_eq!(
                actual.auto_fixable, expected.auto_fixable,
                "compliance[{}].issues[{idx}].auto_fixable mismatch",
                case.id
            );
            assert_eq!(
                actual.expected_prefix, expected.expected_prefix,
                "compliance[{}].issues[{idx}].expected_prefix mismatch",
                case.id
            );
            assert_eq!(
                actual.actual_prefix, expected.actual_prefix,
                "compliance[{}].issues[{idx}].actual_prefix mismatch",
                case.id
            );
            assert_eq!(
                actual.reference_text, expected.reference_text,
                "compliance[{}].issues[{idx}].reference_text mismatch",
                case.id
            );
        }
    }

    for case in &xref.changed_number_reference_cases {
        let prev = compute_heading_numbers(&case.before_blocks, &case.numbering);
        let next = compute_heading_numbers(&case.after_blocks, &case.numbering);
        assert_eq!(
            prev, case.expected_prev_numbers,
            "changed_refs[{}].prev mismatch",
            case.id
        );
        assert_eq!(
            next, case.expected_next_numbers,
            "changed_refs[{}].next mismatch",
            case.id
        );

        let hits = find_references_between_number_maps(&case.after_blocks, &prev, &next);
        assert_eq!(
            hits.len(),
            case.expected_hits.len(),
            "changed_refs[{}].hits length mismatch: actual={:?}",
            case.id,
            hits
        );
        for (idx, (actual, expected)) in hits.iter().zip(case.expected_hits.iter()).enumerate() {
            assert_eq!(
                actual.block_id, expected.block_id,
                "changed_refs[{}].hits[{idx}].block_id mismatch",
                case.id
            );
            assert_eq!(
                actual.reference_text, expected.reference_text,
                "changed_refs[{}].hits[{idx}].reference_text mismatch",
                case.id
            );
            assert_eq!(
                actual.heading_block_id, expected.heading_block_id,
                "changed_refs[{}].hits[{idx}].heading_block_id mismatch",
                case.id
            );
            assert_eq!(
                actual.heading_text, expected.heading_text,
                "changed_refs[{}].hits[{idx}].heading_text mismatch",
                case.id
            );
            assert_eq!(
                actual.old_prefix, expected.old_prefix,
                "changed_refs[{}].hits[{idx}].old_prefix mismatch",
                case.id
            );
            assert_eq!(
                actual.new_prefix, expected.new_prefix,
                "changed_refs[{}].hits[{idx}].new_prefix mismatch",
                case.id
            );
        }
    }
}
