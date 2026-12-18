use super::*;
use serde_json::{json, Value};

fn source_request(value: Value) -> SourceFormatRequest {
    serde_json::from_value(value).expect("source format request")
}

fn sample() -> Vec<u8> {
    let document = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:spacing w:lineRule="exact" w:line="881"/><w:jc w:val="center"/></w:pPr>
          <w:r><w:rPr><w:b w:val="0"/><w:sz w:val="45"/></w:rPr><w:t>Title</w:t></w:r>
          <w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>Body</w:t></w:r>
        </w:p>
        <w:sectPr><w:docGrid w:linePitch="360"/></w:sectPr>
      </w:body>
    </w:document>"#;
    let types = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      </Types>"#;
    build_zip_bytes(&[
        ("[Content_Types].xml", types.as_bytes()),
        ("word/document.xml", document.as_bytes()),
    ])
}

fn property<'a>(report: &'a Value, key: &str) -> &'a Value {
    report["properties"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["key"] == key)
        .unwrap_or_else(|| panic!("missing property {key}"))
}

#[test]
fn source_request_rejects_unknown_identity_and_path_injection() {
    for target in [
        json!({"kind":"body","childIdx":-1}),
        json!({"kind":"body","childIdx":1,"part":"word/document.xml"}),
        json!({"kind":"headerFooter","sectionIndex":1}),
        json!({"kind":"page","page":1}),
    ] {
        assert!(serde_json::from_value::<SourceFormatRequest>(json!({
            "sessionId":"s", "target":target
        }))
        .is_err());
    }
    assert!(serde_json::from_value::<SourceFormatRequest>(json!({
        "sessionId":"s", "target":{"kind":"body","childIdx":0}, "sourceFilePath":"other.docx"
    }))
    .is_err());
}

#[test]
fn source_request_preserves_run_identity_and_raw_units_without_nulls() {
    let bytes = sample();
    let mut request = source_request(json!({
        "sessionId":"s", "target":{"kind":"body","childIdx":0}
    }));
    let read = |req: &SourceFormatRequest| {
        serde_json::to_value(source_format_from_bytes(&bytes, req).unwrap()).unwrap()
    };
    let all = read(&request);
    assert_eq!(all["part"], "word/document.xml");
    assert_eq!(all["childIdx"], 0);
    assert_eq!(all["runs"].as_array().unwrap().len(), 2);
    assert!(all.get("runIndex").is_none());
    assert_eq!(property(&all, "sizePt")["status"], "mixed");
    assert_eq!(property(&all, "lineSpacingValue")["raw"], "881");
    assert_eq!(property(&all, "lineSpacingValue")["unit"], "twip");

    request.run_index = Some(0);
    let title = read(&request);
    assert_eq!(title["runIndex"], 0);
    assert_eq!(property(&title, "sizePt")["raw"], "45");
    assert_eq!(property(&title, "bold")["raw"], "false");
    assert_eq!(property(&title, "bold")["origin"], "run");
    assert!(!serde_json::to_string(&title).unwrap().contains(":null"));

    request.run_index = Some(2);
    assert!(source_format_from_bytes(&bytes, &request).is_err());
}

#[test]
fn source_inspection_requires_a_valid_live_session() {
    let manager = TemplateStudioSessionManager::default();
    for session in ["", "unopened", "../not-a-session"] {
        let request = source_request(json!({
            "sessionId": session, "target": {"kind":"body", "childIdx":0}
        }));
        assert!(source_format_in_session(&manager, &request).is_err());
    }
}
