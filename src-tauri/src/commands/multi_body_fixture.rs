use super::authoring;
use crate::common::image::asset_bytes_to_data_uri;
use crate::models::{DocDocument, DotxTemplateEntry, OdSaveResult};
use crate::render_service::multi_body;
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{self, authoring as package};
use serde_json::json;
use std::path::Path;
pub(super) const ID: &str = "tpl-independent";
pub(super) const NAME: &str = "Proposal";
pub(super) const FIELD: &str = "f_12345678123456781234567812345678";

pub(super) fn image(pixel: u8) -> Vec<u8> {
    let mut data = Vec::new();
    let mut writer = png::Encoder::new(&mut data, 1, 1).write_header().unwrap();
    writer.write_image_data(&[pixel]).unwrap();
    writer.finish().unwrap();
    data
}

pub(super) fn master(id: &str, name: &str) -> Vec<u8> {
    configured(id, name, |_| {})
}
pub(super) fn configured(
    id: &str,
    name: &str,
    customize: impl FnOnce(&mut multi_body::MasterBody),
) -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = id.into();
    profile.name = name.into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell = template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, None).unwrap();
    let owner = |i: usize, blocks: serde_json::Value| {
        json!({
            "id": format!("r_{i:032x}"), "lineageKey": format!("l_{i:032x}"), "fixed":i == 2, "blocks":blocks,
        })
    };
    let mut body = serde_json::from_value(json!({
        "owners":[
            owner(1, json!([
                {"type":"paragraph","id":"left","runs":[{"text":"PRIVATE"}]},
                {"type":"image","id":"logo","src":asset_bytes_to_data_uri("logo.png",&image(1))}
            ])),
            owner(2, json!([
                {"type":"paragraph","id":"lock","runs":[{"text":"Signed: PRIVATE"}]}
            ])),
            owner(3, json!([
                {"type":"paragraph","id":"right","runs":[{"text":"EXAMPLE"}],"align":"center"},
                {"type":"image","id":"sample","src":asset_bytes_to_data_uri("sample.png",&image(2))}
            ])),
        ],
        "form":{
            "definitions":[{"key":FIELD,"label":"Signatory","initial":"Robin"}],
            "occurrences":[
                {"occurrenceId":format!("o_{:032x}",1),"key":FIELD,"blockId":"left","start":0,"end":7},
                {"occurrenceId":format!("o_{:032x}",2),"key":FIELD,"blockId":"lock","start":8,"end":15}
            ]
        },
        "exampleIds":["right","sample"]
    })).unwrap();
    customize(&mut body);
    multi_body::build_master(&shell, &body).unwrap()
}

pub(super) fn create(
    dir: &Path,
    path: &Path,
    entry: &DotxTemplateEntry,
) -> Result<OdSaveResult, String> {
    let doc = DocDocument {
        id: "untrusted-placeholder".into(),
        title: "Draft".into(),
        updated_at: "2026-12-26T12:00:00Z".into(),
        style_profile_id: entry.id.clone(),
        fields: None,
        blocks: vec![],
    };
    authoring::create(
        dir,
        path,
        doc,
        &entry.profile,
        &entry.id,
        &entry.shell_hash,
        entry.template_revision.as_deref().unwrap(),
    )
}
