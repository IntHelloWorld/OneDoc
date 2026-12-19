use super::*;
use crate::models::TextRun;
use serde_json::json;

#[test]
fn shared_math_grammar_validates_wire_input() {
    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/odxml/inline-math.json"
    ))
    .unwrap();
    for (key, valid) in [("valid", true), ("invalid", false)] {
        for value in cases[key].as_array().unwrap() {
            let t = value.as_str().unwrap();
            assert_eq!(parse_inline_math(t).is_ok(), valid, "{t:?}");
            let wire = json!({"text": t,"math":"omml"});
            let result = serde_json::from_value::<TextRun>(wire.clone());
            assert_eq!(result.is_ok(), valid, "{t:?}");
            if let Ok(run) = result {
                assert_eq!(serde_json::to_value(run).unwrap(), wire);
            }
        }
    }
    for bad in [
        json!({"text":"x","math":"omml","bold":true}),
        json!({"text":"a","math":"xml"}),
    ] {
        assert!(serde_json::from_value::<TextRun>(bad).is_err());
    }
    let plain = TextRun::plain("x^2");
    assert_eq!(serde_json::to_value(plain).unwrap(), json!({"text":"x^2"}));
}

#[test]
fn reject_equations_in_table_hosts_before_package_write() {
    use crate::models::DocBlock;
    for (key, header) in [
        ("headerRuns", true),
        ("header_runs", true),
        ("rowRuns", false),
        ("row_runs", false),
    ] {
        let mut block = json!({"type":"table","id":"tbl","headers":["a"],"rows":[["b"]]});
        let run = json!({"text":"x","math":"omml"});
        block[key] = if header {
            json!([[run]])
        } else {
            json!([[[run]]])
        };
        assert!(serde_json::from_value::<DocBlock>(block).is_err());
    }
}
