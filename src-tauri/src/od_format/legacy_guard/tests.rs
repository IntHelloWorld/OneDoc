use super::*;
use crate::models::{DocDocument, TextRun};
use crate::od_format::{
    extract_od_plain_lines, extract_od_text, load_od_assets_map, load_od_template_dotx,
    read_od_file, resolve_native_shell_for_export, with_recovery_guard, write_od_file,
    write_reviewed_od, OdTemplateDotxWrite, OdWriteOptions, OD_FORMAT,
};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::test_support::TempTestDir;
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use zip::{write::SimpleFileOptions, ZipWriter};

fn legacy() -> Value {
    let profile = preset_gov_gbt9704();
    json!({
        "format": OD_FORMAT, "schemaVersion": 1, "docId": "d1", "title": "Ordinary",
        "templateId":profile.id, "templateName":profile.name, "templateHash":"0".repeat(64),
        "updatedAt":"2026-12-26T10:00:00Z"
    })
}

fn archive(path: &Path, metadata: Option<Value>, xml: &str) {
    let mut zip = ZipWriter::new(File::create(path).unwrap());
    let mut add = |name: &str, bytes: &[u8]| {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    };
    if let Some(metadata) = metadata {
        add("manifest.json", &serde_json::to_vec(&metadata).unwrap());
    }
    add(
        "style.json",
        &serde_json::to_vec(&preset_gov_gbt9704()).unwrap(),
    );
    add("doc.xml", xml.as_bytes());
    add("assets/example.bin", b"private");
    zip.finish().unwrap();
}

fn document(id: &str) -> DocDocument {
    DocDocument {
        id: "d1".into(),
        title: "Ordinary".into(),
        updated_at: "2026-12-26T10:00:00Z".into(),
        style_profile_id: preset_gov_gbt9704().id,
        fields: None,
        blocks: vec![DocBlock::Paragraph {
            id: id.into(),
            runs: vec![TextRun::plain("Replacement")],
            indent: None,
            align: None,
            layout_ref: None,
            artwork: None,
        }],
    }
}

fn refused(path: &Path) {
    let before = fs::read(path).unwrap();
    assert!(read_od_file(path).is_err());
    assert!(load_od_template_dotx(path).is_err());
    assert!(load_od_assets_map(path).is_err());
    assert!(extract_od_plain_lines(path).is_err());
    assert!(extract_od_text(path).is_err());
    assert!(
        with_recovery_guard(path, "d1", None, "<od-doc/>", || -> Result<(), String> {
            panic!("recovery must not be published")
        })
        .is_err()
    );
    assert!(write_od_file(
        path,
        &document("p"),
        &preset_gov_gbt9704(),
        &BTreeMap::new(),
        None
    )
    .is_err());
    assert_eq!(before, fs::read(path).unwrap());
}

#[test]
fn a_stripped_template_and_relabelled_manifest_cannot_enable_source_repair_or_overwrite() {
    let tmp = TempTestDir::new("od-guard");
    let path = tmp.path().join("source.od");
    let id = format!("b_{:032x}_{:032x}", 1, 2);
    for xml in [
        r#"<od-multibody version="1"><od-owner/></od-multibody>"#,
        "<od-multibody",
        "<od-doc><od-owner><p>private</p></od-owner></od-doc>",
        "<od-doc><x:od-owner/></od-doc>",
        r#"<od-doc><table data-repeat-rows="[]"/></od-doc>"#,
        r#"<od-doc><table data-repeat-rows="["#,
        &format!(r#"<od-doc><p id="{id}">private</p></od-doc>"#),
        &format!(
            r#"<od-doc><p id="{}"/></od-doc>"#,
            id.replace("b_", "&#98;_")
        ),
    ] {
        archive(&path, Some(legacy()), xml);
        refused(&path);
        archive(&path, None, xml);
        refused(&path);
    }
}

#[test]
fn legacy_manifests_reject_any_reserved_key_even_when_empty() {
    let tmp = TempTestDir::new("od-manifest");
    let path = tmp.path().join("source.od");
    for key in ["writingRevision", "documentHash", "assetHashes"] {
        let mut metadata = legacy();
        metadata[key] = Value::Null;
        archive(&path, Some(metadata), "<od-doc><p>private</p></od-doc>");
        refused(&path);
    }
    let raw = legacy().to_string();
    let extra = |key: &str| raw.replacen('{', &format!(r#"{{"{key}":0,"#), 1);
    assert!(manifest(extra(r"writingRevis\u0069on").as_bytes()).is_err());
    assert!(manifest(extra("schemaVersion").as_bytes()).is_err());
    assert!(manifest(extra("legacyExtension").as_bytes()).is_ok());
}

#[test]
fn genuine_legacy_code_samples_and_ordinary_repairs_remain_available() {
    let tmp = TempTestDir::new("od-literals");
    let path = tmp.path().join("control.od");
    let xml = r#"<od-doc><!-- <od-owner/> --><p>&lt;od-multibody&gt;</p><pre><code><![CDATA[<od-owner/>]]></code></pre></od-doc>"#;
    check_legacy_xml(xml, false).unwrap();
    check_legacy_xml(
        r#"<od-doc><!-- <table data-repeat-rows="[]"/> --></od-doc>"#,
        false,
    )
    .unwrap();
    archive(&path, None, xml);
    assert!(load_od_assets_map(&path)
        .unwrap()
        .contains_key("assets/example.bin"));
    assert!(load_od_template_dotx(&path).unwrap().is_none());
    assert!(extract_od_text(&path).unwrap().contains("<od-multibody>"));
    let broken = "<od-doc><p id=\"p1\">unclosed paragraph";
    archive(&path, Some(legacy()), broken);
    let source = read_od_file(&path).unwrap();
    assert!(source.error.is_some());
    assert_eq!(source.doc_xml, broken);
    assert!(extract_od_text(&path).is_err());
    assert!(
        with_recovery_guard(&path, "d1", None, "<od-doc><od-owner/></od-doc>", || Ok(())).is_err()
    );
    assert!(with_recovery_guard(&path, "d1", None, broken, || Ok(())).is_ok());
}

#[test]
fn a_legacy_proposal_cannot_strip_owned_ids_by_omitting_the_source() {
    let tmp = TempTestDir::new("od-ownership");
    let path = tmp.path().join("new.od");
    let profile = preset_gov_gbt9704();
    let mut doc = document(&format!("b_{:032x}_{:032x}", 1, 2));
    assert!(write_reviewed_od(
        &path,
        &doc,
        &profile,
        &Default::default(),
        &OdWriteOptions::default(),
        OdTemplateDotxWrite::Clear,
        None
    )
    .is_err());
    assert!(resolve_native_shell_for_export(
        None,
        &mut [&mut doc],
        &profile,
        None,
        None,
        None,
        None,
        None
    )
    .is_err());
    assert!(!path.exists());
    *doc.blocks[0].id_mut() = "b_ordinary_block".into();
    write_od_file(&path, &doc, &profile, &Default::default(), None).unwrap();
    assert_eq!(extract_od_text(&path).unwrap(), "Replacement");
}
