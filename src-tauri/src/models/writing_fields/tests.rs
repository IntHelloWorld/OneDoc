use super::*;
use crate::models::{StudioFieldForm, WritingPolicy};
use serde_json::{json, Value};

const KEY: &str = "f_0123456789abcdef0123456789abcdef";
const OTHER: &str = "f_11111111111111111111111111111111";
const FIRST: &str = "o_0123456789abcdef0123456789abcdef";
const SECOND: &str = "o_11111111111111111111111111111111";
const THIRD: &str = "o_22222222222222222222222222222222";

fn make() -> (DocDocument, WritingPolicy) {
    let source:StudioFieldForm=serde_json::from_value(json!({
        "definitions":[{"key":KEY,"label":"姓名","initial":"甲"},{"key":OTHER,"label":"姓名"}],
        "occurrences":[
            {"occurrenceId":THIRD,"key":OTHER,"blockId":"p","start":12,"end":12},
            {"occurrenceId":SECOND,"key":KEY,"blockId":"t","cell":{"row":1,"col":1},"start":0,"end":2},
            {"occurrenceId":FIRST,"key":KEY,"blockId":"p","start":3,"end":5}
        ]
    })).unwrap();
    let mut doc: DocDocument = serde_json::from_value(json!({
        "id":"issued","title":"交付","styleProfileId":"template","updatedAt":"now","blocks":[
            {"type":"paragraph","id":"p","runs":[
                {"text":"😀甲林","bold":true},{"text":"青 和{{x}}","italic":true}]},
            {"type":"table","id":"t","headers":["标签","姓名"],"rows":[["复核","林青"]],"grid":{}}
        ]
    }))
    .unwrap();
    source.validate(&doc.blocks, &[]).unwrap();
    let ids = doc
        .blocks
        .iter()
        .map(|b| b.id().to_owned())
        .collect::<Vec<_>>();
    for (i, b) in doc.blocks.iter_mut().enumerate() {
        *b.id_mut() = format!("instance-{i}");
    }
    let form = WritingFieldForm::initialize(source, &ids, &mut doc).unwrap();
    let policy = WritingPolicy {
        version: 1,
        doc_id: doc.id.clone(),
        prefix_ids: vec![],
        suffix_ids: vec![],
        editable_field_keys: form.keys().map(str::to_owned).collect(),
        form: Some(form),
    };
    policy.validate_document(&doc).unwrap();
    (doc, policy)
}

#[test]
fn writer_ids_labels_and_keys_must_survive_string_trimming() {
    let (_, policy) = make();
    for (prefix, suffix) in [("\u{feff}", ""), ("", "\u{feff}")] {
        for key in ["doc", "block", "label", "key"] {
            let mut raw = serde_json::to_value(&policy).unwrap();
            let item = match key {
                "doc" => &mut raw["docId"],
                "block" => &mut raw["form"]["occurrences"][0]["blockId"],
                _ => &mut raw["form"]["definitions"][0][key],
            };
            *item = json!(format!("{prefix}{}{suffix}", item.as_str().unwrap()));
            let bad: WritingPolicy = serde_json::from_value(raw).unwrap();
            assert!(bad.validate().is_err(), "{key}");
        }
    }
}

#[test]
fn proof_is_removed_before_writing_and_literal_tokens_are_ordinary_words() {
    let (doc, policy) = make();
    let writer = serde_json::to_string(&(&doc, &policy)).unwrap();
    for forbidden in ["林", "青", "initial", "\"start\"", "\"end\""] {
        assert!(!writer.contains(forbidden));
    }
    assert_eq!(doc.fields.as_ref().unwrap().len(), 1);
    let form = policy.form.as_ref().unwrap();
    assert_eq!(
        form.occurrences
            .iter()
            .map(|o| o.occurrence_id.as_str())
            .collect::<Vec<_>>(),
        [FIRST, THIRD, SECOND]
    );
    let mut changed = doc.clone();
    changed
        .fields
        .as_mut()
        .unwrap()
        .insert(KEY.into(), "新姓名".into());
    for (mut instance, value) in [(doc, "甲"), (changed, "新姓名")] {
        form.project(&mut instance).unwrap();
        assert!(!instance.blocks.iter().any(DocBlock::has_field_refs));
        let DocBlock::Paragraph { runs, .. } = &instance.blocks[0] else {
            panic!()
        };
        assert_eq!(runs[0].text, "😀甲");
        assert_eq!(runs[1].text, value);
        assert_eq!(runs[1].bold, Some(true));
        assert_eq!(runs[2].text, " 和{{x}}");
        assert_eq!(runs[2].italic, Some(true));
        assert!(runs[3].text.is_empty());
        assert_eq!(runs[3].italic, Some(true));
        let DocBlock::Table {
            headers,
            rows,
            row_runs,
            ..
        } = &instance.blocks[1]
        else {
            panic!()
        };
        assert_eq!(headers, &["标签", "姓名"]);
        assert_eq!(rows[0], ["复核", value]);
        assert!(row_runs.is_none());
    }
}

#[test]
fn only_intact_refs_at_the_declared_host_and_cell_may_be_filled() {
    let (doc, policy) = make();
    let mut valid = doc.clone();
    let DocBlock::Paragraph { runs, .. } = &mut valid.blocks[0] else {
        panic!()
    };
    runs[0].text = "周边文字可编辑".into();
    policy.validate_document(&valid).unwrap();
    assert!(policy
        .form
        .as_ref()
        .unwrap()
        .check_tracked(&doc, &valid)
        .is_err());
    let mut raw = serde_json::to_value(&doc).unwrap();
    for id in [json!(FIRST), json!("invalid"), Value::Null] {
        raw["blocks"][0]["runs"][3]["fieldRef"] = id;
        if let Ok(invalid) = serde_json::from_value(raw.clone()) {
            assert!(policy.validate_document(&invalid).is_err());
        }
    }
    let mut bad = doc.clone();
    let DocBlock::Table {
        rows,
        row_runs: Some(rr),
        ..
    } = &mut bad.blocks[1]
    else {
        panic!()
    };
    rows[0].swap(0, 1);
    rr[0].swap(0, 1);
    assert!(policy.validate_document(&bad).is_err());
    let mut shifted = doc.clone();
    let DocBlock::Paragraph { runs, .. } = &mut shifted.blocks[0] else {
        panic!()
    };
    runs.swap(1, 3);
    assert!(policy.validate_document(&shifted).is_err());
    let mut unguarded = policy.clone();
    unguarded.prefix_ids.push(doc.blocks[0].id().to_owned());
    unguarded.form = None;
    assert!(unguarded.validate_document(&doc).is_err());
    for value in ["\u{000a}", "\u{0085}", "\u{2028}", "\u{2029}", "\u{ffff}"] {
        let mut bad = doc.clone();
        bad.fields
            .as_mut()
            .unwrap()
            .insert(KEY.into(), value.into());
        assert!(policy.validate_document(&bad).is_err());
    }
}

#[test]
fn many_occurrences_share_one_large_run_without_losing_any_local_style() {
    let mut doc: DocDocument = serde_json::from_value(json!({
        "id":"issued","title":"文档","styleProfileId":"template","updatedAt":"now","blocks":[
            {"type":"paragraph","id":"host","runs":[{
                "text":"a".repeat(1024 * 1024),"bold":true,"italic":true,"code":true,"underline":true,
                "superscript":true,"color":"#123456","typography":{"sizeHalfPt":26}
            }]}
        ]
    })).unwrap();
    let source = StudioFieldForm {
        repeat_rows: vec![],
        definitions: vec![crate::models::StudioFieldDefinition {
            key: KEY.into(),
            label: "姓名".into(),
            initial: None,
        }],
        occurrences: (0..1024)
            .map(|i| {
                let start = i * 1024 + 511;
                crate::models::StudioFieldOccurrence {
                    occurrence_id: format!("o_{i:032x}"),
                    key: KEY.into(),
                    block_id: "host".into(),
                    start,
                    end: start + 1,
                    cell: None,
                }
            })
            .collect(),
    };
    let form = WritingFieldForm::initialize(source, &["host".into()], &mut doc).unwrap();
    assert_eq!(form.checked_runs(&doc.blocks).unwrap().len(), 1024);
    let DocBlock::Paragraph { runs, .. } = &doc.blocks[0] else {
        panic!()
    };
    assert_eq!(runs.len(), 2049);
    assert_eq!(
        runs.iter()
            .map(|r| r.text.encode_utf16().count())
            .sum::<usize>(),
        1024 * 1024
    );
    for (i, r) in runs.iter().enumerate() {
        if i % 2 == 0 {
            assert!(r.field_ref.is_none());
            assert_eq!(
                r.text.len(),
                match i {
                    0 => 511,
                    2048 => 512,
                    _ => 1023,
                }
            );
            assert!(r.text.bytes().all(|b| b == b'a'));
        } else {
            assert_eq!(r.text, "\u{fffc}");
            assert_eq!(r.field_ref.as_ref().unwrap(), &format!("o_{:032x}", i / 2));
        }
        assert_eq!(
            (r.bold, r.italic, r.underline, r.code, r.superscript),
            (Some(true), Some(true), Some(true), Some(true), Some(true))
        );
        assert_eq!(r.color.as_deref(), Some("#123456"));
        assert_eq!(r.typography.as_ref().unwrap().size_half_pt, Some(26));
    }
}

#[test]
fn an_empty_cell_and_empty_paragraph_create_real_bindings() {
    let source:StudioFieldForm=serde_json::from_value(json!({
        "definitions":[{"key":KEY,"label":"姓名"}],
        "occurrences":[
            {"occurrenceId":FIRST,"key":KEY,"blockId":"t","cell":{"row":0,"col":0},"start":0,"end":0},
            {"occurrenceId":SECOND,"key":KEY,"blockId":"p","start":0,"end":0}
        ]
    })).unwrap();
    let mut doc: DocDocument = serde_json::from_value(json!({
        "id":"issued","title":"文档","styleProfileId":"template","updatedAt":"now","blocks":[
            {"type":"table","id":"t","headers":[""],"rows":[["正文"]],"grid":{}},
            {"type":"paragraph","id":"p","runs":[]}
        ]
    }))
    .unwrap();
    source.validate(&doc.blocks, &[]).unwrap();
    let form = WritingFieldForm::initialize(source, &["t".into(), "p".into()], &mut doc).unwrap();
    assert_eq!(form.checked_runs(&doc.blocks).unwrap().len(), 2);
    assert!(doc.fields.is_none());
    form.project(&mut doc).unwrap();
    assert!(!doc.blocks.iter().any(DocBlock::has_field_refs));
    let DocBlock::Table { headers, .. } = &doc.blocks[0] else {
        panic!()
    };
    assert_eq!(headers, &[""]);
}
