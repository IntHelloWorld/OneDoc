use super::*;
use crate::models::{DocBlock, HeadingNumbering};

fn gov_numbering() -> HeadingNumbering {
    HeadingNumbering {
        enabled: true,
        h1_pattern: "{zh1}、".to_string(),
        h2_pattern: "（{zh2}）".to_string(),
        h3_pattern: "{n3}.".to_string(),
        h4_pattern: "（{n4}）".to_string(),
        scheme_id: Some("gov".to_string()),
        suffix: Some("none".to_string()),
        unnumbered_titles: None,
        export_mode: Some("text".to_string()),
    }
}

#[test]
fn test_chinese_numerals_boundaries_and_invalid_inputs() {
    assert_eq!(to_chinese_numeral(-5), "零");
    assert_eq!(to_chinese_numeral(0), "零");
    assert_eq!(to_chinese_numeral(1), "一");
    assert_eq!(to_chinese_numeral(10), "十");
    assert_eq!(to_chinese_numeral(11), "十一");
    assert_eq!(to_chinese_numeral(21), "二十一");
    assert_eq!(to_chinese_numeral(105), "一百零五");
    assert_eq!(to_chinese_numeral(1000), "1000");

    assert_eq!(parse_chinese_numeral("两"), Some(2));
    assert_eq!(parse_chinese_numeral("二十一"), Some(21));
    assert_eq!(parse_chinese_numeral("一百零五"), Some(105));
    assert_eq!(parse_chinese_numeral("0"), None);
    assert_eq!(parse_chinese_numeral("百"), None);
    assert_eq!(parse_chinese_numeral("甲"), None);
}

#[test]
fn test_resolve_heading_display_text_for_export_idempotency_and_residual_cleanup() {
    let numbering = gov_numbering();
    let blocks = vec![
        DocBlock::Heading {
            id: "h0".to_string(),
            level: 1,
            text: "摘要".to_string(),
            num_prefix: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总体要求".to_string(),
            num_prefix: Some("一、".to_string()),
            numbered: None,
        },
        DocBlock::Heading {
            id: "h2".to_string(),
            level: 1,
            text: "三、残留手写编号标题".to_string(),
            num_prefix: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h3".to_string(),
            level: 2,
            text: "未注前缀二级标题".to_string(),
            num_prefix: None,
            numbered: None,
        },
    ];

    let display_map = compute_heading_display(&blocks, &numbering);
    assert_eq!(
        resolve_heading_display_text_for_export("h0", "摘要", None, Some(&display_map)),
        "摘要"
    );
    // Transitional caller already supplied num_prefix: must stay idempotent with zero double prefix
    assert_eq!(
        resolve_heading_display_text_for_export("h1", "总体要求", Some("一、"), Some(&display_map)),
        "一、总体要求"
    );
    // Residual handwritten prefix in text is stripped before native prefix injection
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h2",
            "三、残留手写编号标题",
            None,
            Some(&display_map)
        ),
        "二、残留手写编号标题"
    );
    // Unprefixed managed heading receives Rust-computed prefix natively
    assert_eq!(
        resolve_heading_display_text_for_export("h3", "未注前缀二级标题", None, Some(&display_map)),
        "（一）未注前缀二级标题"
    );
    // When numbering is disabled (display_map == None), explicit prefix only
    assert_eq!(
        resolve_heading_display_text_for_export("h3", "未注前缀二级标题", None, None),
        "未注前缀二级标题"
    );
}
