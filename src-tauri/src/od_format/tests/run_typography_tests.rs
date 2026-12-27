use super::super::{blocks_to_od_xml, od_xml_to_blocks};
use crate::models::{DocBlock, TextRun};
use serde_json::json;

#[test]
fn script_emphasis_survives_nested_canonical_spans_with_strict_values() {
    let xml = r#"<od-doc><p><span bold-cs="on">A<span bold="false" bold-cs="inherit" italic-cs="off">B</span>C</span>D</p></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(
        json!(blocks)[0]["runs"],
        json!([
            {"text":"A","typography":{"boldCs":"on"}},
            {"text":"B","bold":false,"typography":{"boldCs":"inherit","italicCs":"off"}},
            {"text":"C","typography":{"boldCs":"on"}},{"text":"D"}
        ])
    );
    let normalized = blocks_to_od_xml(&blocks);
    assert!(normalized.contains(r#"<span bold="false" bold-cs="inherit" italic-cs="off">B</span>"#));
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
    for invalid in [
        r#"<p bold-cs="off"/>"#,
        r#"<p><span italic-cs="1">x</span></p>"#,
        r#"<p><span bold-cs="true">x</span></p>"#,
        r#"<p><span bold-cs="off" BOLD-CS="on"/></p>"#,
    ] {
        assert!(od_xml_to_blocks(&format!("<od-doc>{invalid}</od-doc>")).is_err());
    }
    for bad in [json!(null), json!("Off"), json!(true), json!({"on":null})] {
        assert!(
            serde_json::from_value::<TextRun>(json!({"text":"x","typography":{"boldCs":bad}}))
                .is_err()
        );
        assert!(serde_json::from_value::<crate::models::ParagraphLayout>(
            json!({"id":"p","name":"P","mark":{"italicCs":bad}})
        )
        .is_err());
    }
}

#[test]
fn explicit_resets_override_only_the_enclosing_marks_and_remain_rich() {
    let xml = r#"<od-doc><p>a<b><i>b<span bold="false" italic="false">c<b>d</b>e</span>f</i></b>g</p><h2><span bold="false">h</span></h2><table><tr><td><span italic="false">i</span></td></tr></table></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    let wire = serde_json::to_value(&blocks).unwrap();
    assert_eq!(
        wire[0]["runs"],
        json!([
            {"text":"a"}, {"text":"b","bold":true,"italic":true},
            {"text":"c","bold":false,"italic":false}, {"text":"d","bold":true,"italic":false},
            {"text":"e","bold":false,"italic":false}, {"text":"f","bold":true,"italic":true}, {"text":"g"}
        ])
    );
    assert_eq!(wire[1]["runs"][0]["bold"], false);
    assert_eq!(wire[2]["rowRuns"][0][0][0]["italic"], false);
    let canonical = blocks_to_od_xml(&blocks);
    assert!(canonical.contains(
        r#"<span bold="false" italic="false">c</span><b><span italic="false">d</span></b>"#
    ));
    assert_eq!(od_xml_to_blocks(&canonical).unwrap().0, blocks);
    for body in [
        r#"<p bold="false"/>"#,
        r#"<span italic="false"/>"#,
        r#"<p><span bold="0"/></p>"#,
        r#"<p><span bold="&#000000000102;alse">x</span></p>"#,
        r#"<p><span italic="true"/></p>"#,
        r#"<p><span bold="false" BOLD="false"/></p>"#,
    ] {
        assert!(od_xml_to_blocks(&format!("<od-doc>{body}</od-doc>")).is_err());
    }
    for key in ["bold", "italic"] {
        for malformed in ["null", "0", r#""false""#] {
            let json = format!(r#"{{"text":"a","{key}":{malformed}}}"#);
            assert!(serde_json::from_str::<TextRun>(&json).is_err());
        }
    }
}

#[test]
fn highlight_none_is_typed_nested_and_distinct_from_inheritance() {
    let xml = r#"<od-doc><p>A<span highlight="none">B<span spacing-twips="0">C</span></span>D</p><h1><span highlight="none">H</span></h1></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    let wire = json!(blocks);
    assert_eq!(
        wire[0]["runs"],
        json!([
            {"text":"A"}, {"text":"B","typography":{"highlight":"none"}},
            {"text":"C","typography":{"spacingTwips":0,"highlight":"none"}}, {"text":"D"}
        ])
    );
    let normalized = blocks_to_od_xml(&blocks);
    assert_eq!(normalized.matches(r#"highlight="none""#).count(), 3);
    assert!(normalized.contains(r#"<span spacing-twips="0" highlight="none">C</span>"#));
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
    for bad in [
        r#"<p highlight="none"/>"#,
        r#"<p><span highlight="red">x</span></p>"#,
        r#"<p><span highlight="none" HIGHLIGHT="none"/></p>"#,
    ] {
        assert!(od_xml_to_blocks(&format!("<od-doc>{bad}</od-doc>")).is_err());
    }
    for bad in [
        json!(null),
        json!(true),
        json!("yellow"),
        json!({"none":null}),
    ] {
        assert!(serde_json::from_value::<TextRun>(
            json!({"text":"x","typography":{"highlight":bad}})
        )
        .is_err());
        assert!(serde_json::from_value::<crate::models::ParagraphLayout>(
            json!({"id":"p","name":"P","breakHighlight":bad})
        )
        .is_err());
    }
}

#[test]
fn run_typography_nested_slots_restore_and_canonicalize() {
    let xml = r##"<od-doc><p><b><sup><span color="#123" font-ascii="A &amp; B" snap-to-grid="true">a<span snap-to-grid="false" spacing-twips="-7" size-half-pt="21" hint="eastAsia" font-east-asia="宋体" font-h-ansi="West">  </span>b</span></sup></b>c</p></od-doc>"##;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    let DocBlock::Paragraph { runs, .. } = &blocks[0] else {
        panic!()
    };
    assert_eq!(runs.len(), 4);
    assert_eq!(runs[0].typography, runs[2].typography);
    assert!(runs[3].typography.is_none());
    let wire = serde_json::to_value(&runs[1]).unwrap();
    assert_eq!(
        wire,
        json!({
            "text":"  ", "bold":true, "superscript":true, "color":"#123",
            "typography":{"ascii":"A & B","hAnsi":"West","eastAsia":"宋体","hint":"eastAsia",
                          "sizeHalfPt":21,"spacingTwips":-7,"snapToGrid":false}
        })
    );
    assert_eq!(serde_json::from_value::<TextRun>(wire).unwrap(), runs[1]);
    let normalized = blocks_to_od_xml(&blocks);
    assert!(normalized.contains(r##"<b><sup><span color="#123" font-ascii="A &amp; B" font-h-ansi="West" font-east-asia="宋体" hint="eastAsia" size-half-pt="21" spacing-twips="-7" snap-to-grid="false">  </span></sup></b>"##));
    assert_eq!(od_xml_to_blocks(&normalized).unwrap().0, blocks);
}

#[test]
fn run_typography_is_rich_even_on_a_single_heading_or_cell() {
    let xml = r#"<od-doc><h2><span size-half-pt="2">A</span></h2><ol><li><span spacing-twips="0">B</span></li></ol><table><thead><tr><th><span hint="default">C</span></th></tr></thead><tbody><tr><td><span snap-to-grid="false">D</span></td></tr></tbody></table></od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).unwrap();
    assert!(warnings.is_empty());
    let json = serde_json::to_value(&blocks).unwrap();
    assert_eq!(json[0]["runs"][0]["typography"]["sizeHalfPt"], 2);
    assert_eq!(json[1]["items"][0][0]["typography"]["spacingTwips"], 0);
    assert_eq!(json[2]["headerRuns"][0][0]["typography"]["hint"], "default");
    assert_eq!(
        json[2]["rowRuns"][0][0][0]["typography"]["snapToGrid"],
        false
    );
    assert_eq!(
        od_xml_to_blocks(&blocks_to_od_xml(&blocks)).unwrap().0,
        blocks
    );
}

#[test]
fn run_typography_rejects_invalid_wire_values_and_misplaced_or_malformed_attributes() {
    for bad in [
        json!({}),
        json!(null),
        json!(["A"]),
        json!({"hint":"cs"}),
        json!({"ascii":null}),
        json!({"ascii":"A","xml":"bad"}),
        json!({"ascii":"A","spacingTwips":null}),
        json!({"sizeHalfPt":401}),
        json!({"sizeHalfPt":1}),
        json!({"sizeHalfPt":12.5}),
        json!({"spacingTwips":31681}),
        json!({"spacingTwips":-31681}),
        json!({"snapToGrid":0}),
        json!({"ascii":"  "}),
        json!({"hAnsi":"a'"}),
        json!({"eastAsia":"bad\nfont"}),
        json!({"eastAsia":"🖋".repeat(64)}),
        json!({"ascii":"a;url(b)"}),
    ] {
        assert!(
            serde_json::from_value::<TextRun>(json!({"text":"x","typography":bad})).is_err(),
            "{bad}"
        );
    }
    assert!(serde_json::from_value::<TextRun>(
        json!({"text":"x","math":"omml","typography":{"spacingTwips":0}})
    )
    .is_err());
    for good in [
        json!({"ascii":"🖋".repeat(63), "sizeHalfPt":400, "spacingTwips":31680}),
        json!({"sizeHalfPt":2,"spacingTwips":-31680,"snapToGrid":false}),
    ] {
        let wire = json!({"text":"x","typography":good});
        let run = serde_json::from_value::<TextRun>(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(&run).unwrap(), wire);
    }
    for bad in [
        r#"<p hint="default">x</p>"#,
        r#"<p><span hint="eastAsia"><math>x</math></span></p>"#,
        r#"<h1><num><span spacing-twips="0">1</span></num>x</h1>"#,
        r#"<p><span size-half-pt="+2">x</span></p>"#,
        r#"<p><span size-half-pt="42.1"/></p>"#,
        r#"<p><span spacing-twips="-31681">x</span></p>"#,
        r#"<p><span snap-to-grid="0">x</span></p>"#,
        r#"<p><span hint="default" HINT="eastAsia">x</span></p>"#,
        r#"<p><span font-ascii="bad&quot;name">x</span></p>"#,
        r#"<p><span font-ascii="bad&#x41">x</span></p>"#,
        r#"<p><span font-h-ansi="bad&#xD800;">x</span></p>"#,
    ] {
        assert!(
            od_xml_to_blocks(&format!("<od-doc>{bad}</od-doc>")).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn run_typography_survives_merged_cell_paragraphs() {
    let (blocks, warnings) = od_xml_to_blocks(r#"<od-doc><table><tbody><tr><td colspan="2"><p><span font-ascii="Arial">  </span></p><p><sup><span spacing-twips="-3">2</span></sup></p></td></tr></tbody></table></od-doc>"#).unwrap();
    assert!(warnings.is_empty());
    let json = serde_json::to_value(&blocks).unwrap();
    assert_eq!(json[0]["rowRuns"][0][0][0]["typography"]["ascii"], "Arial");
    assert_eq!(
        json[0]["rowRuns"][0][0][2]["typography"]["spacingTwips"],
        -3
    );
    assert_eq!(
        od_xml_to_blocks(&blocks_to_od_xml(&blocks)).unwrap().0,
        blocks
    );
}
