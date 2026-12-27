use super::*;

#[test]
fn adjacent_text_requires_matching_attributes_and_no_semantic_object() {
    let plain = TextRun::plain("x");
    assert!(plain.can_join_text(&TextRun::plain(" \t ")));
    for property in [
        r#""bold":false"#,
        r#""italic":false"#,
        r#""underline":true"#,
        r#""superscript":true"#,
        r#""code":true"#,
        r#""color":"123456""#,
        r#""typography":{"snapToGrid":false}"#,
    ] {
        let json = format!(r#"{{"text":"x",{property}}}"#);
        let marked: TextRun = serde_json::from_str(&json).unwrap();
        assert!(marked.can_join_text(&marked));
        assert!(!plain.can_join_text(&marked));
        assert!(!marked.can_join_text(&plain));
    }
    let reference = TextRun {
        field_ref: Some("o_0123456789abcdef0123456789abcdef".into()),
        ..TextRun::plain("\u{fffc}")
    };
    for object in [reference, TextRun::equation("x".into()).unwrap()] {
        let literal = TextRun::plain(&object.text);
        assert!(!object.can_join_text(&object));
        assert!(!literal.can_join_text(&object));
        assert!(!object.can_join_text(&literal));
    }
}

#[test]
fn test_docblock_serde_camel_case_and_snake_case_aliases() {
    // Deserialize camelCase (frontend -> Rust)
    let camel_json = r#"[
        {"type":"table","id":"t1","headers":["A"],"rows":[["1"]],"colWidths":[1.5],"colAligns":["center"],"headerRuns":[[{"text":"A","bold":true}]],"rowRuns":[ [[{"text":"1"}]] ]},
        {"type":"image","id":"img1","src":"data:image/png;base64,AA==","widthMm":120.0,"align":"center"},
        {"type":"toc","id":"toc1","title":"目录","maxLevel":3},
        {"type":"section_break","id":"sb1","breakType":"nextPage","orientation":"landscape","pageNumberStyle":"lowerRoman","pageNumberStart":1,"differentFirstPage":true,"headerText":"H","footerText":"F","label":"S1"}
    ]"#;
    let blocks: Vec<DocBlock> = serde_json::from_str(camel_json).expect("camelCase parse failed");
    assert_eq!(blocks.len(), 4);

    // Serialize back -> must emit camelCase keys
    let serialized = serde_json::to_string(&blocks).expect("serialize failed");
    assert!(serialized.contains("\"colWidths\""));
    assert!(serialized.contains("\"colAligns\""));
    assert!(serialized.contains("\"headerRuns\""));
    assert!(serialized.contains("\"rowRuns\""));
    assert!(serialized.contains("\"widthMm\""));
    assert!(serialized.contains("\"maxLevel\""));
    assert!(serialized.contains("\"breakType\""));
    assert!(serialized.contains("\"pageNumberStyle\""));
    assert!(serialized.contains("\"pageNumberStart\""));
    assert!(serialized.contains("\"differentFirstPage\""));
    assert!(serialized.contains("\"headerText\""));
    assert!(serialized.contains("\"footerText\""));

    // Deserialize snake_case (LLM -> Rust)
    let snake_json = r#"[
        {"type":"table","id":"t2","headers":["A"],"rows":[["1"]],"col_widths":[2.0],"col_aligns":["right"],"header_runs":[[{"text":"A"}]],"row_runs":[ [[{"text":"1"}]] ]},
        {"type":"image","id":"img2","src":"a.png","width_mm":80.0},
        {"type":"toc","id":"toc2","max_level":2},
        {"type":"section_break","id":"sb2","break_type":"continuous","page_number_style":"decimal","page_number_start":3,"different_first_page":false,"header_text":"H2","footer_text":"F2"}
    ]"#;
    let snake_blocks: Vec<DocBlock> =
        serde_json::from_str(snake_json).expect("snake_case parse failed");
    assert_eq!(snake_blocks.len(), 4);
}

#[test]
fn test_heading_num_prefix_and_numbered_backwards_compat() {
    // Legacy heading without numPrefix/numbered still parses cleanly
    let legacy: DocBlock =
        serde_json::from_str(r#"{"type":"heading","id":"h1","level":1,"text":"总则"}"#)
            .expect("legacy heading parse failed");
    match &legacy {
        DocBlock::Heading {
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(*num_prefix, None);
            assert_eq!(*numbered, None);
        }
        _ => panic!("expected Heading"),
    }
    let legacy_ser = serde_json::to_string(&legacy).unwrap();
    assert!(!legacy_ser.contains("numPrefix"));
    assert!(!legacy_ser.contains("numbered"));

    // New camelCase and snake_case alias deserialization
    let camel: DocBlock = serde_json::from_str(
        r#"{"type":"heading","id":"h2","level":1,"text":"总体要求","numPrefix":"一、","numbered":true}"#,
    )
    .expect("camelCase heading parse failed");
    let camel_ser = serde_json::to_string(&camel).unwrap();
    assert!(camel_ser.contains("\"numPrefix\":\"一、\""));
    assert!(camel_ser.contains("\"numbered\":true"));

    let snake: DocBlock = serde_json::from_str(
        r#"{"type":"heading","id":"h3","level":1,"text":"摘要","num_prefix":"","numbered":false}"#,
    )
    .expect("snake_case heading parse failed");
    match snake {
        DocBlock::Heading {
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(num_prefix.as_deref(), Some(""));
            assert_eq!(numbered, Some(false));
        }
        _ => panic!("expected Heading"),
    }
}

#[test]
fn test_heading_numbering_new_optional_fields_and_unknown_tolerance() {
    // Legacy JSON without new optional fields parses and omits None on re-serialize
    let legacy_json = r#"{
        "enabled": true,
        "h1Pattern": "{zh1}、",
        "h2Pattern": "（{zh2}）",
        "h3Pattern": "{n3}.",
        "h4Pattern": "（{n4}）"
    }"#;
    let legacy: HeadingNumbering = serde_json::from_str(legacy_json).expect("legacy numbering");
    assert_eq!(legacy.scheme_id, None);
    assert_eq!(legacy.suffix, None);
    assert_eq!(legacy.unnumbered_titles, None);
    assert_eq!(legacy.export_mode, None);
    let legacy_ser = serde_json::to_string(&legacy).unwrap();
    assert!(!legacy_ser.contains("schemeId"));
    assert!(!legacy_ser.contains("suffix"));
    assert!(!legacy_ser.contains("unnumberedTitles"));
    assert!(!legacy_ser.contains("exportMode"));

    // New TS fields + unknown future field deserialize cleanly and preserve known fields
    let extended_json = r#"{
        "enabled": true,
        "h1Pattern": "{n1}. ",
        "h2Pattern": "{n1}.{n2} ",
        "h3Pattern": "{n1}.{n2}.{n3} ",
        "h4Pattern": "({n4}) ",
        "schemeId": "academic",
        "suffix": "space",
        "unnumberedTitles": ["摘要", "参考文献"],
        "exportMode": "text",
        "futureUnknownField": 42
    }"#;
    let ext: HeadingNumbering = serde_json::from_str(extended_json).expect("extended numbering");
    assert_eq!(ext.scheme_id.as_deref(), Some("academic"));
    assert_eq!(ext.suffix.as_deref(), Some("space"));
    assert_eq!(
        ext.unnumbered_titles.as_deref(),
        Some(&["摘要".to_string(), "参考文献".to_string()][..])
    );
    assert_eq!(ext.export_mode.as_deref(), Some("text"));
    let ext_ser = serde_json::to_string(&ext).unwrap();
    assert!(ext_ser.contains("\"schemeId\":\"academic\""));
    assert!(ext_ser.contains("\"unnumberedTitles\":[\"摘要\",\"参考文献\"]"));
}

#[test]
fn heading_wire_requires_consistent_styled_text_separate_from_the_number() {
    use serde_json::json;

    let mut value = json!({
        "type": "heading", "id": "h1", "level": 1, "text": "引言18 pt",
        "numPrefix": "1. ", "layoutRef": "intro",
        "runs": [{"text":"引言"}, {"text":"18 pt","italic":true}]
    });
    let mut heading: DocBlock = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(&heading).unwrap(), value);
    for bad in [
        json!(null),
        json!([]),
        json!([{"text":"引言18","italic":true}]),
        json!([{"text":"引言18 pt"}, {"text":"","bold":true}]),
        json!([{"text":"1. 引言18 pt","italic":true}]),
        json!([{"text":"引言18 pt!"}]),
        json!([{"text":"引言"}, {"math":"omml","text":"18"}, {"text":" pt"}]),
    ] {
        value["runs"] = bad;
        assert!(
            serde_json::from_value::<DocBlock>(value.clone()).is_err(),
            "{value}"
        );
    }
    value["runs"] = json!([{"text": "引言"}, {"text": "18 pt"}]);
    let plain = serde_json::from_value::<DocBlock>(value).unwrap();
    assert!(serde_json::to_value(plain).unwrap().get("runs").is_none());
    let DocBlock::Heading { text, .. } = &mut heading else {
        panic!()
    };
    *text = "Changed".into();
    assert!(serde_json::to_value(heading).is_err());
}

#[test]
fn heading_slice_keeps_unicode_boundaries_and_discards_removed_styles() {
    let mut styled = TextRun::plain("一、💡示例");
    styled.italic = Some(true);
    let runs = [styled, TextRun::plain(" 18 pt")];
    let start = "一、".len();
    let end = "一、💡示例 18".len();
    let sliced = slice_heading_runs(&runs, start..end).unwrap();
    assert_eq!(sliced[0].text, "💡示例");
    assert_eq!(sliced[0].italic, Some(true));
    assert_eq!(sliced[1], TextRun::plain(" 18"));
    assert!(slice_heading_runs(&runs, runs[0].text.len()..end).is_none());
}

#[test]
fn heading_ids_are_unique_at_structured_document_boundaries() {
    use serde_json::json;
    let blocks = json!([
        {"id":"dup","level":1,"type":"heading","text":"甲","runs":[{"text":"甲","italic":true}]},
        {"id":"dup","level":1,"type":"heading","text":"ab"}
    ]);
    let doc = json!({"id":"d","title":"Title","styleProfileId":"style","blocks":blocks,"updatedAt":"now"});
    for err in [
        serde_json::from_value::<DocDocument>(doc).unwrap_err(),
        serde_json::from_value::<TemplateSkeleton>(json!({"version":1,"blocks":blocks}))
            .unwrap_err(),
        serde_json::from_value::<TemplateSnippet>(json!({"id":"s","title":"s","blocks":blocks}))
            .unwrap_err(),
    ] {
        assert!(err.to_string().contains("标题标识重复"), "{err}");
    }
}
