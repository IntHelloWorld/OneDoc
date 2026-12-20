use super::*;
use crate::models::{TemplateSkeleton, WritingFieldForm};
use serde_json::json;

const KEY: &str = "f_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const REF: &str = "o_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn inline_fixture(path: &Path, fixed: bool) -> OdPackagePayload {
    let (mut doc, style, shell, mut policy) = fixture_doc();
    doc.blocks = vec![
        make_paragraph("front", "封面"),
        make_paragraph("host", "签名："),
        make_paragraph("body", "正文"),
    ];
    doc.fields = Some(BTreeMap::from([(KEY.to_owned(), "示例填入".to_owned())]));
    let DocBlock::Paragraph { runs, .. } = &mut doc.blocks[1] else {
        panic!()
    };
    runs.push(TextRun {
        field_ref: Some(REF.into()),
        underline: Some(true),
        ..TextRun::plain("\u{fffc}")
    });
    runs.push(TextRun::plain("{{literal}}"));
    policy.prefix_ids = if fixed { vec!["front".into()] } else { vec![] };
    policy.suffix_ids.clear();
    policy.editable_field_keys = vec![KEY.into()];
    policy.form = Some(
        serde_json::from_value::<WritingFieldForm>(json!({
            "definitions":[{"key":KEY,"label":"客户"}],
            "occurrences":[{"occurrenceId":REF,"key":KEY,"blockId":"host"}]
        }))
        .unwrap(),
    );
    od_format::write_od_file_with_template(
        path,
        &doc,
        &style,
        &Default::default(),
        &OdWriteOptions {
            create_new: true,
            ..Default::default()
        },
        OdTemplateDotxWrite::Protect(&shell, &policy),
    )
    .unwrap();
    let opened = od_format::read_od_file(path).unwrap();
    assert_eq!(
        opened
            .native_template
            .as_ref()
            .unwrap()
            .writing_policy
            .as_ref(),
        Some(&policy)
    );
    assert_eq!(opened.document.blocks[1].id(), "host");
    opened
}

#[test]
fn writable_prose_around_a_field_survives_insertion_save_as_and_recovery() {
    let tmp = TempTestDir::new("field-guard");
    let path = tmp.path().join("original.od");
    let copy = tmp.path().join("copy.od");
    let original = inline_fixture(&path, false);
    assert_eq!(
        original
            .manifest
            .required_capabilities
            .as_ref()
            .unwrap()
            .as_slice(),
        ["inline-fields-v1"]
    );
    assert!(od_format::extract_od_text(&path)
        .unwrap()
        .contains("签名：示例填入{{literal}}"));
    let xml = original
        .doc_xml
        .replace("<p>签名：", r#"<p id="host">签名："#);
    let recover = |xml: &str| {
        od_format::with_recovery_guard(
            &path,
            &original.document.id,
            Some(&original.disk_revision),
            xml,
            || Ok(()),
        )
    };
    recover(&xml).unwrap();
    assert!(recover(&xml.replace("<u>", "").replace("</u>", "")).is_err());
    assert!(recover(&xml.replace(REF, "o_11111111111111111111111111111111")).is_err());
    let mut next = original.document.clone();
    next.fields = None;
    let DocBlock::Paragraph { runs, .. } = &mut next.blocks[1] else {
        panic!()
    };
    runs[0].text = "客户姓名：".into();
    next.blocks.insert(1, make_paragraph("inserted", "签名："));
    save(&original, &next, &copy).unwrap();
    let opened = od_format::read_od_file(&copy).unwrap();
    assert_eq!(opened.document.blocks[2].id(), "host");
    assert!(od_format::extract_od_text(&copy)
        .unwrap()
        .contains("客户姓名：{{literal}}"));
    let before = fs::read(&copy).unwrap();
    for mutate in 0..5 {
        let mut edited = opened.document.clone();
        let DocBlock::Paragraph { runs, .. } = &mut edited.blocks[2] else {
            panic!()
        };
        match mutate {
            0 => runs[1].underline = None,
            1 => runs[1].field_ref = None,
            2 => runs.push(runs[1].clone()),
            3 => *edited.blocks[2].id_mut() = "replacement".into(),
            4 => edited.fields = Some(BTreeMap::from([("outside".into(), "x".into())])),
            _ => unreachable!(),
        }
        assert!(save(&opened, &edited, &copy).is_err());
        assert_eq!(before, fs::read(&copy).unwrap());
    }
}

#[test]
fn mismatched_capabilities_and_snapshot_or_marker_tampering_are_refused() {
    let tmp = TempTestDir::new("field-tampering");
    let path = tmp.path().join("guarded.od");
    let original = inline_fixture(&path, true);
    assert_eq!(
        original
            .manifest
            .required_capabilities
            .as_ref()
            .unwrap()
            .as_slice(),
        ["fixed-edges-v1", "inline-fields-v1"]
    );
    let archive = parts(&fs::read(&path).unwrap());
    let reject = |zip: BTreeMap<String, Vec<u8>>| {
        fs::write(&path, pack(zip)).unwrap();
        assert!(od_format::read_od_file(&path).is_err());
        assert!(od_format::extract_od_text(&path).is_err());
        assert!(od_format::load_od_assets_map(&path).is_err());
    };
    for required in [
        json!(["fixed-edges-v1"]),
        json!(["inline-fields-v1"]),
        json!(["inline-fields-v1", "fixed-edges-v1"]),
        json!(["inline-fields-v1", "inline-fields-v1"]),
    ] {
        let mut zip = archive.clone();
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&zip["manifest.json"]).unwrap();
        manifest["requiredCapabilities"] = required;
        zip.insert(
            "manifest.json".into(),
            serde_json::to_vec(&manifest).unwrap(),
        );
        reject(zip);
    }
    for xml in [
        original
            .doc_xml
            .replace("<u>", "<b>")
            .replace("</u>", "</b>"),
        original
            .doc_xml
            .replace(REF, "o_11111111111111111111111111111111"),
        original
            .doc_xml
            .replace(&format!(r#"<u><od-ref id="{REF}"/></u>"#), ""),
    ] {
        let mut zip = archive.clone();
        zip.insert("doc.xml".into(), xml.into_bytes());
        reject(zip);
    }
    let mut zip = archive.clone();
    let mut shell = parts(&zip["template.dotx"]);
    let item = "customXml/item1.xml";
    let text = std::str::from_utf8(&shell[item])
        .unwrap()
        .replace("客户", "改名");
    shell.insert(item.into(), text.into_bytes());
    zip.insert("template.dotx".into(), pack(shell));
    reject(zip);
}

#[test]
fn marker_requires_policy_even_for_unprotected_print_and_legacy_content() {
    let tmp = TempTestDir::new("field-no-policy");
    let path = tmp.path().join("file.od");
    let source = inline_fixture(&path, false);
    let doc = &source.document;
    let style = &source.template_snapshot;
    assert!(od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut doc.clone()],
        style,
        None,
        None,
        None,
        None,
        None
    )
    .is_err());
    assert!(crate::docx_compiler::compile_docx_bytes(doc, style)
        .unwrap_err()
        .contains("OD_PROTECTED"));
    assert!(od_format::write_od_file(
        &tmp.path().join("ordinary.od"),
        doc,
        style,
        &Default::default(),
        None
    )
    .is_err());
    assert!(template_pkg::validate_blocks_pure_text_table(&doc.blocks, "snippet").is_err());
    let heading: DocBlock =
        serde_json::from_value(json!({"type":"heading","id":"heading","level":1,
        "text":"\u{fffc}","runs":[{"fieldRef":REF,"text":"\u{fffc}","bold":true}]}))
        .unwrap();
    assert!(template_pkg::validate_template_skeleton(&TemplateSkeleton {
        version: 1,
        blocks: vec![heading]
    })
    .is_err());
}
