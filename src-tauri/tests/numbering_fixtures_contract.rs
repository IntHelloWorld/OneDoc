use onedoc_lib::models::{DocBlock, HeadingNumbering};
use serde::Deserialize;
use std::collections::BTreeMap;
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
struct ExpectedDisplayEntry {
    prefix: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadingPlanCase {
    id: String,
    numbering: HeadingNumbering,
    blocks: Vec<DocBlock>,
    expected_display: BTreeMap<String, ExpectedDisplayEntry>,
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
    expected_display: BTreeMap<String, ExpectedDisplayEntry>,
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

#[test]
fn test_numbering_cross_language_fixtures_deserialize_into_rust_models() {
    // 1. chinese_numerals.json covers 1..=21 (一..二十一) plus edge cases
    let zh: ChineseNumeralsFixture = read_json("chinese_numerals.json");
    assert_eq!(zh.schema_version, 1);
    for n in 1..=21 {
        assert!(
            zh.to_chinese_numeral.iter().any(|c| c.input == n),
            "chinese_numerals.json missing input {n}"
        );
    }
    assert_eq!(
        zh.to_chinese_numeral
            .iter()
            .find(|c| c.input == 21)
            .map(|c| c.expected.as_str()),
        Some("二十一")
    );
    assert!(zh
        .parse_chinese_numeral
        .iter()
        .any(|c| c.input == "二十一" && c.expected == Some(21)));
    assert!(zh
        .parse_chinese_numeral
        .iter()
        .any(|c| c.input == "甲" && c.expected.is_none()));

    // 2. preset_templates.json covers all 4 builtin presets + unmanaged levels
    let presets: HeadingPlanFixture = read_json("preset_templates.json");
    assert_eq!(presets.schema_version, 1);
    assert_eq!(presets.cases.len(), 5);
    for expected_id in [
        "modern-report-disabled",
        "gov-gbt9704-chinese-1-to-21",
        "academic-thesis-with-unnumbered-sections",
        "bid-proposal-chapter-hierarchy",
        "custom-unmanaged-h3-h4",
    ] {
        let case = presets
            .cases
            .iter()
            .find(|c| c.id == expected_id)
            .unwrap_or_else(|| panic!("missing preset case {expected_id}"));
        assert!(!case.blocks.is_empty());
        assert!(!case.numbering.h1_pattern.is_empty());
    }
    let modern = presets
        .cases
        .iter()
        .find(|c| c.id == "modern-report-disabled")
        .unwrap();
    assert!(modern.expected_display.is_empty());
    assert!(modern.expected_numbers.is_empty());
    assert_eq!(
        modern
            .expected_force_renumber_prefixes
            .as_ref()
            .unwrap()
            .get("h4")
            .map(String::as_str),
        Some("1.1.1.1 ")
    );
    let gov = presets
        .cases
        .iter()
        .find(|c| c.id == "gov-gbt9704-chinese-1-to-21")
        .unwrap();
    assert_eq!(
        gov.expected_numbers.get("h1-21").map(String::as_str),
        Some("二十一、")
    );
    assert_eq!(gov.expected_display["h1-21"].text, "第21项议题");

    // 3. unnumbered_and_overrides.json
    let unnum: HeadingPlanFixture = read_json("unnumbered_and_overrides.json");
    assert_eq!(unnum.schema_version, 1);
    assert_eq!(unnum.cases.len(), 4);
    let overrides_case = unnum
        .cases
        .iter()
        .find(|c| c.id == "explicit-numbered-true-and-false-overrides")
        .unwrap();
    assert_eq!(
        overrides_case
            .expected_numbers
            .get("ov1")
            .map(String::as_str),
        Some("一、")
    );
    assert!(!overrides_case.expected_numbers.contains_key("ov2"));
    assert_eq!(
        overrides_case
            .expected_numbers
            .get("ov3")
            .map(String::as_str),
        Some("二、")
    );

    // 4. suffix_and_prefix_stripping.json
    let sp: SuffixAndPrefixFixture = read_json("suffix_and_prefix_stripping.json");
    assert_eq!(sp.schema_version, 1);
    assert!(sp.format_heading_number_by_pattern.iter().all(|c| {
        !c.id.is_empty()
            && (1..=4).contains(&c.level)
            && c.counters.len() == 4
            && c.numbering.enabled
    }));
    assert!(sp
        .format_heading_number_by_pattern
        .iter()
        .any(|c| c.id == "suffix-space-appends-single-space" && c.expected == "二十一、 "));
    assert!(sp
        .strip_auto_numbering_prefix
        .iter()
        .all(|c| { !c.id.is_empty() && !c.text.is_empty() && (1..=4).contains(&c.level) }));
    assert!(sp.strip_auto_numbering_prefix.iter().any(|c| {
        c.id == "gov-h1-match"
            && c.expected.stripped
            && c.expected.prefix.as_deref() == Some("一、")
            && c.expected.text == "总体要求"
            && !c.allow_generic_safe
            && c.numbering.enabled
    }));
    assert!(sp.split_heading_num_prefix.iter().any(|c| {
        c.id == "split-ambiguous-zh-space"
            && !c.raw_text.is_empty()
            && c.level == 1
            && !c.expected.matched
            && c.expected.num_prefix.is_empty()
            && c.expected.text == "一 总体思路"
            && c.expected.ambiguous == Some(true)
            && c.expected.warning.is_some()
            && c.numbering.enabled
    }));
    assert!(sp.residual_prefix_display_cleanup.numbering.enabled);
    assert_eq!(sp.residual_prefix_display_cleanup.blocks.len(), 4);
    assert_eq!(
        sp.residual_prefix_display_cleanup.expected_display["r1"].text,
        "总则"
    );
    assert_eq!(
        sp.residual_prefix_display_cleanup.expected_display["r2"].prefix,
        "（一）"
    );
    assert_eq!(
        sp.residual_prefix_display_cleanup.expected_display["r3"].text,
        "残留手写二级标题"
    );

    // 5. cross_references.json
    let xref: CrossReferencesFixture = read_json("cross_references.json");
    assert_eq!(xref.schema_version, 1);
    assert_eq!(xref.compliance_cases.len(), 2);
    let auto_case = &xref.compliance_cases[0];
    assert_eq!(auto_case.id, "auto-mode-manual-prefix-and-stale-refs");
    assert!(auto_case.numbering.enabled);
    assert!(!auto_case.blocks.is_empty());
    assert!(!auto_case.expected_expected_prefixes.is_empty());
    assert!(auto_case
        .expected_valid_heading_numbers
        .contains(&"1.1".to_string()));
    assert!(auto_case.expected_issues.iter().any(|i| {
        i.kind == "heading-manual-prefix"
            && i.severity == "warning"
            && i.block_id == "h2"
            && i.auto_fixable
            && i.expected_prefix.as_deref() == Some("第二章 ")
            && i.actual_prefix.as_deref() == Some("一、")
    }));
    assert!(auto_case.expected_issues.iter().any(|i| {
        i.kind == "stale-cross-reference"
            && i.block_id == "p-stale"
            && !i.auto_fixable
            && i.reference_text.as_deref() == Some("参见第三章")
    }));
    assert!(
        !auto_case
            .expected_issues
            .iter()
            .any(|i| i.block_id == "p-valid"),
        "external law citation and numeric units in p-valid must not trigger stale-cross-reference"
    );

    assert_eq!(xref.changed_number_reference_cases.len(), 1);
    let shift = &xref.changed_number_reference_cases[0];
    assert_eq!(shift.id, "insert-leading-chapter-shifts-refs");
    assert!(shift.numbering.enabled);
    assert!(!shift.before_blocks.is_empty());
    assert!(!shift.after_blocks.is_empty());
    assert_eq!(
        shift.expected_prev_numbers.get("h-a").map(String::as_str),
        Some("第一章 ")
    );
    assert_eq!(
        shift.expected_next_numbers.get("h-a").map(String::as_str),
        Some("第二章 ")
    );
    assert_eq!(shift.expected_hits.len(), 4);
    assert!(shift.expected_hits.iter().any(|h| {
        h.block_id == "p-ref"
            && h.reference_text == "详见 1.1 节"
            && h.heading_block_id == "h-a1"
            && h.heading_text == "原第一节"
            && h.old_prefix == "1.1 "
            && h.new_prefix == "2.1 "
    }));
}
