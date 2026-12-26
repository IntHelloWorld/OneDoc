use super::*;
use crate::models::StudioDirectDraft;
use crate::render_service::studio_authoring::{compile, CompiledMaster};
use package::writing::Protection;
use serde_json::{json, Value};

#[path = "template_studio_capture_tests.rs"]
mod capture_tests;
#[path = "template_studio_example_tests.rs"]
mod example_tests;
#[path = "template_studio_fixed_range_tests.rs"]
mod fixed_range_tests;
#[path = "template_studio_inline_tests.rs"]
mod inline_tests;
#[path = "template_studio_page_settings_tests.rs"]
mod page_settings_tests;
#[path = "template_studio_proof_tests.rs"]
mod proof_tests;

const P: &str = "b-11111111111111111111111111111111";
const T: &str = "b-22222222222222222222222222222222";
const I: &str = "b-33333333333333333333333333333333";
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn open(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
    blocks: Vec<DocBlock>,
    fixed: Option<Protection>,
) -> StudioTemplateSaveRequest {
    let bytes = package::encode(&writing_fixture(), blocks, fixed, None).unwrap();
    let entry = authoring::import(dir, &bytes, None).unwrap();
    open_library(dir, manager, &entry)
}

fn print(
    manager: &TemplateStudioSessionManager,
    req: &StudioTemplateSaveRequest,
) -> Result<CompiledMaster, String> {
    proof(manager, req, crate::models::StudioPageMode::Authoring)
}

fn proof(
    manager: &TemplateStudioSessionManager,
    req: &StudioTemplateSaveRequest,
    mode: crate::models::StudioPageMode,
) -> Result<CompiledMaster, String> {
    manager.with_fields(req.session_id.as_ref().unwrap(), 0, |fields| {
        compile(
            fields,
            StudioDirectDraft {
                effective_profile: req.effective_profile.clone(),
                heading_numbering_mode: req.heading_numbering_mode.clone(),
                changes: req.direct_changes.clone(),
            },
            mode,
            None,
        )
    })
}

fn submit(
    req: &StudioTemplateSaveRequest,
    hash: &str,
    operations: Value,
) -> StudioTemplateSaveRequest {
    let mut wire = serde_json::to_value(req).unwrap();
    wire["directChanges"] = json!({"baseHash":hash, "operations":operations});
    serde_json::from_value(wire).unwrap()
}

#[test]
fn insert_edit_remove_replay_and_detached_creation_share_one_master() {
    let tmp = TempTestDir::new("direct-edit");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let req = open(dir, &manager, vec![], None);
    let initial = print(&manager, &req).unwrap();
    assert!(initial.doc.blocks.is_empty() && initial.protection.is_none());
    let hash = initial.base_hash;
    let first = make_paragraph(P, "");
    let second = make_paragraph(P, "重复  重复");
    let table = json!({"type":"table","id":T,"grid":{},"headers":[], "rows":[["",""],["",""]]});
    let mut changed = table.clone();
    changed["rows"][1][0] = json!("真实内容");
    let image = json!({"type":"image","id":I,"src":PNG});
    let mut picture = Vec::new();
    {
        let mut writer = png::Encoder::new(&mut picture, 2, 2)
            .write_header()
            .unwrap();
        writer.write_image_data(&[255, 0, 0, 255]).unwrap();
        writer.finish().unwrap();
    }
    let new_picture =
        json!({"type":"image","id":I,"src":asset_bytes_to_data_uri("x.png", &picture)});
    let ops = vec![
        json!({"type":"first","block":first}),
        json!({"type":"update","index":0,"id":P,"block":second}),
        json!({"type":"insert","index":0,"id":P,"side":"before","block":table}),
        json!({"type":"update","index":0,"id":T,"block":changed}),
        json!({"type":"insert","index":1,"id":P,"side":"after","block":image}),
        json!({"type":"update","index":2,"id":I,"block":new_picture}),
        json!({"type":"remove","index":1,"id":P}),
    ];
    let preview = |n: usize| print(&manager, &submit(&req, &hash, json!(&ops[..n]))).unwrap();
    let before = preview(6);
    let reduced = preview(7);
    assert_eq!(preview(6).doc.blocks, before.doc.blocks);
    assert_eq!(preview(7).doc.blocks, reduced.doc.blocks);
    assert_eq!(reduced.base_hash, hash);
    assert_eq!(
        serde_json::to_value(&reduced.doc.blocks).unwrap(),
        json!([changed, new_picture])
    );
    assert!(print(&manager, &req).unwrap().doc.blocks.is_empty());

    let mut stale = submit(&req, &hash, json!(ops));
    stale.direct_changes.as_mut().unwrap().base_hash = "0".repeat(64);
    assert!(save_studio_request(dir, &manager, stale)
        .unwrap_err()
        .contains("STUDIO_PAGE_STALE"));
    let mut legacy = submit(&req, &hash, json!(ops));
    legacy.direct_authoring = None;
    legacy.session_id = None;
    legacy.expected_field_revision = None;
    assert!(save_studio_request(dir, &manager, legacy).is_err());
    let mut save = submit(&req, &hash, json!(ops));
    save.name = "Edited".into();
    let saved = save_studio_request(dir, &manager, save).unwrap().entry;
    let reopened = open_library(dir, &manager, &saved);
    let after = print(&manager, &reopened).unwrap();
    assert_eq!(after.doc.blocks, reduced.doc.blocks);
    assert_ne!(after.base_hash, hash);
    assert_eq!(
        parts(&after.bytes)["word/document.xml"],
        parts(&reduced.bytes)["word/document.xml"]
    );
    assert!(parts(&after.bytes).values().any(|v| *v == picture));
    let path = dir.join("instance.od");
    let created = create(dir, &path, &saved).unwrap();
    assert_eq!(created.assets.len(), 1);
    assert!(created.doc_xml.contains("真实内容") && !created.doc_xml.contains("重复"));
    let doc = od_format::read_od_file(&path).unwrap().document;
    assert_ne!(doc.blocks[0].id(), T);
    assert!(
        matches!(&doc.blocks[0], DocBlock::Table { grid:Some(_), rows, .. } if rows[1][0] == "真实内容")
    );
    assert!(matches!(&doc.blocks[1], DocBlock::Image { src, .. } if src.starts_with("assets/")));
}

#[tokio::test]
async fn unmarked_word_save_as_keeps_preview_ids_even_after_profile_rename() {
    let tmp = TempTestDir::new("direct-edit-fresh");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let source = dir.join("fresh.docx");
    let profile = preset_modern_report();
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Old</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#;
    fs::write(&source, build_zip_bytes(&[
        ("word/document.xml",xml.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])).unwrap();
    let opened = manager
        .open_session(
            dir,
            &render,
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    let mut req = default_save_req(None, None, "Renamed", profile);
    req.session_id = Some(opened.session_id);
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    let base = print(&manager, &req).unwrap();
    let mut updated = serde_json::to_value(&base.doc.blocks[0]).unwrap();
    updated["runs"][0]["text"] = json!("新的文字");
    let mut edited = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"update","index":0,"id":updated["id"],"block":updated}
        ]),
    );
    edited.effective_profile.name = "New name".into();
    let preview = print(&manager, &edited).unwrap();
    assert_eq!(preview.base_hash, base.base_hash);
    let entry = save_studio_request(dir, &manager, edited).unwrap().entry;
    assert_ne!(preview.doc.style_profile_id, entry.id);
    let reopened = open_library(dir, &manager, &entry);
    let projected = print(&manager, &reopened).unwrap();
    assert_eq!(projected.doc.blocks, preview.doc.blocks);
    assert_eq!(
        serde_json::to_value(&projected.doc.blocks[0]).unwrap(),
        updated
    );
    assert!(
        String::from_utf8_lossy(&parts(&projected.bytes)["word/document.xml"]).contains("新的文字")
    );
}

#[test]
fn preserve_fixed_edges_per_operation_allow_author_text_and_validate_the_save() {
    let tmp = TempTestDir::new("direct-protection");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let protection = Protection {
        prefix_ids: vec!["a".into()],
        suffix_ids: vec!["z".into()],
        editable_field_keys: vec!["name".into()],
    };
    let blocks = vec![
        make_paragraph("a", "甲"),
        make_paragraph("m", "乙"),
        make_paragraph("z", "丙"),
    ];
    let req = open(dir, &manager, blocks, Some(protection));
    let result = print(&manager, &req).unwrap();
    let hash = result.base_hash;
    let fixed = result.protection.unwrap();
    assert_eq!(fixed.editable_field_keys, ["name"]);
    let p = make_paragraph(P, "新行");
    for op in [
        json!({"type":"remove","index":0,"id":"a"}),
        json!({"type":"remove","index":1,"id":"m"}),
        json!({"type":"remove","index":2,"id":"z"}),
        json!({"type":"insert","index":0,"id":"a","side":"before","block":p}),
        json!({"type":"insert","index":2,"id":"z","side":"after","block":p}),
    ] {
        let invalid = submit(&req, &hash, json!([op]));
        assert!(print(&manager, &invalid)
            .err()
            .unwrap()
            .contains("OD_PROTECTED"));
        assert!(save_studio_request(dir, &manager, invalid)
            .unwrap_err()
            .contains("OD_PROTECTED"));
    }
    let edit = submit(
        &req,
        &hash,
        json!([
            {"type":"update","index":0,"id":"a","block":make_paragraph("a","修订封面")},
            {"type":"insert","index":0,"id":"a","side":"after","block":p}
        ]),
    );
    assert_eq!(print(&manager, &edit).unwrap().protection, Some(fixed));
    let entry = save_studio_request(dir, &manager, edit).unwrap().entry;
    let path = dir.join("fixed.od");
    create(dir, &path, &entry).unwrap();
    let opened = od_format::read_od_file(&path).unwrap();
    let policy = opened.native_template.unwrap().writing_policy.unwrap();
    assert_eq!(policy.prefix_ids, [opened.document.blocks[0].id()]);
    assert_eq!(policy.suffix_ids, [opened.document.blocks[3].id()]);
    assert_eq!(policy.editable_field_keys, ["name"]);
}
