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
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总体要求".to_string(),
            num_prefix: Some("一、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h2".to_string(),
            level: 1,
            text: "三、残留手写编号标题".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h3".to_string(),
            level: 2,
            text: "未注前缀二级标题".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        },
    ];

    let display_map = compute_heading_display(&blocks, &numbering);
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h0",
            1,
            "摘要",
            None,
            &numbering,
            Some(&display_map)
        ),
        "摘要"
    );
    // Transitional caller already supplied matching num_prefix: 100% idempotent, zero double prefix
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h1",
            1,
            "总体要求",
            Some("一、"),
            &numbering,
            Some(&display_map)
        ),
        "一、总体要求"
    );
    // Residual handwritten prefix in text is stripped before native prefix injection
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h2",
            1,
            "三、残留手写编号标题",
            None,
            &numbering,
            Some(&display_map)
        ),
        "二、残留手写编号标题"
    );
    // Unprefixed managed heading receives Rust-computed prefix natively
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h3",
            2,
            "未注前缀二级标题",
            None,
            &numbering,
            Some(&display_map)
        ),
        "（一）未注前缀二级标题"
    );
    // When numbering is disabled (display_map == None), explicit prefix only
    assert_eq!(
        resolve_heading_display_text_for_export(
            "h3",
            2,
            "未注前缀二级标题",
            None,
            &numbering,
            None
        ),
        "未注前缀二级标题"
    );
}

#[test]
fn test_resolve_heading_display_stale_prefix_unnumbered_leftover_and_unmanaged_level() {
    let mut numbering = gov_numbering();
    numbering.h4_pattern = String::new(); // H4 is unmanaged

    let blocks = vec![
        // 1. Unnumbered H1 ("摘要") with leftover stale num_prefix -> MUST NOT emit prefix
        DocBlock::Heading {
            id: "u-abs".to_string(),
            level: 1,
            text: "摘要".to_string(),
            num_prefix: Some("一、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        // 2. Explicit numbered=false H1 with leftover num_prefix -> MUST NOT emit prefix
        DocBlock::Heading {
            id: "u-off".to_string(),
            level: 1,
            text: "免编号说明".to_string(),
            num_prefix: Some("二、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
        // 3. Managed H1 carrying stale imported prefix "99. " -> MUST emit active template "一、"
        DocBlock::Heading {
            id: "m-stale".to_string(),
            level: 1,
            text: "总体要求".to_string(),
            num_prefix: Some("99. ".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        },
        // 4. Unmanaged H4 (h4_pattern == "") with explicit prefix -> MUST preserve verbatim
        DocBlock::Heading {
            id: "u-h4".to_string(),
            level: 4,
            text: "四级标题".to_string(),
            num_prefix: Some("（1）".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        },
    ];

    let display_map = compute_heading_display(&blocks, &numbering);

    assert_eq!(
        resolve_heading_display_text_for_export(
            "u-abs",
            1,
            "摘要",
            Some("一、"),
            &numbering,
            Some(&display_map)
        ),
        "摘要"
    );
    assert_eq!(
        resolve_heading_display_text_for_export(
            "u-off",
            1,
            "免编号说明",
            Some("二、"),
            &numbering,
            Some(&display_map)
        ),
        "免编号说明"
    );
    assert_eq!(
        resolve_heading_display_text_for_export(
            "m-stale",
            1,
            "总体要求",
            Some("99. "),
            &numbering,
            Some(&display_map)
        ),
        "一、总体要求"
    );
    assert_eq!(
        resolve_heading_display_text_for_export(
            "u-h4",
            4,
            "四级标题",
            Some("（1）"),
            &numbering,
            Some(&display_map)
        ),
        "（1）四级标题"
    );
}

#[test]
fn heading_runs_follow_residual_label_cleanup_and_renumbering() {
    use crate::models::TextRun;
    let numbering = gov_numbering();
    let mut highlighted = TextRun::plain("三、起");
    highlighted.italic = Some(true);
    let blocks = [DocBlock::Heading {
        id: "a".into(),
        level: 1,
        text: "三、起步 18".into(),
        runs: Some(vec![highlighted, TextRun::plain("步 18")]),
        num_prefix: None,
        numbered: Some(true),
        layout_ref: None,
    }];
    let display = compute_heading_display(&blocks, &numbering);
    for block in [
        &blocks[0],
        &renumber_document_headings(&blocks, &numbering, false).0[0],
    ] {
        let DocBlock::Heading {
            id,
            level,
            text,
            runs: Some(runs),
            num_prefix,
            ..
        } = block
        else {
            panic!("expected rich title")
        };
        crate::models::validate_heading_runs(text, runs).unwrap();
        let out = plan::heading_display_runs(
            id,
            *level,
            text,
            Some(runs),
            num_prefix.as_deref(),
            &numbering,
            Some(&display),
        );
        assert_eq!(
            out.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
            ["一、", "起", "步 18"]
        );
        assert_eq!(out[0].italic, None);
        assert_eq!(out[1].italic, Some(true));
        assert_eq!(out[2].italic, None);
    }
}
