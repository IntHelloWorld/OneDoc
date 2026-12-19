use super::*;
use crate::models::DocDocument;
use crate::od_format::{OdTemplateDotxWrite, OdWriteOptions};
use serde_json::json;

#[test]
fn heading_layout_detached_odtpl_and_document_keep_own_named_layouts() {
    let dir = TempTestDir::new("studio_heading_layout");
    let library = dir.path().join("templates");
    fs::create_dir_all(&library).unwrap();
    let raw = build_rich_three_section_dotx(false, false, false, false);
    let shell = template_pkg::sanitize_dotx_bytes(&raw).unwrap();
    let base = preset_modern_report();
    let mut draft = base.clone();
    draft.heading_layouts = Some(
        serde_json::from_value(json!([
            {"id":"chapter","name":"Chapter opening","level":1,"beforeTwips":219,"leftTwips":0}
        ]))
        .unwrap(),
    );
    let mut req = default_save_req(None, None, "Manual", draft.clone());
    req.base_profile = Some(base);
    req.heading_numbering_mode = Some("native".into());
    req.zone_selection = Some(crate::models::StudioZoneSelection::AutoCompat);
    let result = save_studio_template_with_override_inner(&library, req, Some(shell)).unwrap();
    let installed = result.entry;
    let package = dir.path().join("detached.odtpl");
    export_odtpl_template_inner(
        &library,
        &installed.id,
        package.to_str().unwrap(),
        installed.template_revision.as_deref(),
        None,
        Some(true),
        Some("native"),
    )
    .unwrap();
    let bytes = fs::read(&package).unwrap();
    let (_, entry) = template_pkg::validate_managed_odtpl_bytes(&bytes).unwrap();
    assert_eq!(entry.profile.heading_layouts, draft.heading_layouts);
    assert_eq!(entry.role_map, DotxRoleMap::default());

    let mut doc = DocDocument {
        id: "new".into(),
        title: "New".into(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-19T00:00:00Z".into(),
        blocks: Vec::new(),
    };
    let path = dir.path().join("new.od");
    od_format::write_od_file_with_template(
        &path,
        &doc,
        &entry.profile,
        &Default::default(),
        &OdWriteOptions::default(),
        OdTemplateDotxWrite::Embed(&bytes),
    )
    .unwrap();
    doc.blocks = od_format::od_xml_to_blocks(
        r#"<od-doc><h1>Default</h1><h1 layoutRef="chapter">Selected</h1></od-doc>"#,
    )
    .unwrap()
    .0;
    od_format::write_od_file(&path, &doc, &entry.profile, &Default::default(), None).unwrap();
    let opened = od_format::read_od_file(&path).unwrap();
    assert_eq!(opened.document.blocks, doc.blocks);
    assert_eq!(
        opened.template_snapshot.heading_layouts,
        draft.heading_layouts
    );
    assert_eq!(
        opened.native_template.unwrap().profile.heading_layouts,
        draft.heading_layouts
    );

    // Upgrading the active document must catch a dangling reference before
    // touching the template library or rewriting the document.
    let original = template_pkg::load_dotx_bytes(&library, &installed.id).unwrap();
    let original_doc = fs::read(&path).unwrap();
    let mut deleted = installed.profile;
    deleted.heading_layouts = Some(Vec::new());
    let mut req = default_save_req(
        Some(installed.id.clone()),
        installed.template_revision,
        "Existing",
        deleted,
    );
    req.upgrade_current_document = true;
    req.active_od_path = Some(path.to_string_lossy().into_owned());
    assert!(save_studio_template_inner(&library, req)
        .unwrap_err()
        .contains("标题版式"));
    assert_eq!(
        template_pkg::load_dotx_bytes(&library, &installed.id).unwrap(),
        original
    );
    assert_eq!(fs::read(path).unwrap(), original_doc);
}

#[test]
fn table_layout_survives_detached_snippets_and_prevents_an_invalid_upgrade() {
    let dir = TempTestDir::new("studio_table_layout");
    let library = dir.path().join("templates");
    fs::create_dir_all(&library).unwrap();
    let blocks = od_format::od_xml_to_blocks(
        r#"<od-doc><table data-layout-ref="form"><tr><td colspan="2">A</td></tr></table></od-doc>"#,
    )
    .unwrap()
    .0;
    let snippet = crate::models::TemplateSnippet {
        id: "form-snippet".into(),
        title: "Blank form".into(),
        description: None,
        blocks: blocks.clone(),
    };
    let mut req = default_save_req(None, None, "Form", preset_modern_report());
    req.snippets = Some(vec![snippet.clone()]);
    assert!(save_studio_template_inner(&library, req)
        .unwrap_err()
        .contains("表格版式"));

    let mut profile = preset_modern_report();
    profile.table_layouts = Some(
        serde_json::from_value(json!([{
            "id":"form","name":"Form","columnTwips":[420,780],
            "rowDefaults":{"cell":{"fill":"none","paragraphFill":"#FF0000"}}
        }]))
        .unwrap(),
    );
    let mut req = default_save_req(None, None, "Form", profile.clone());
    req.snippets = Some(vec![snippet]);
    let installed = save_studio_template_inner(&library, req).unwrap().entry;
    let package = dir.path().join("form.odtpl");
    export_odtpl_template_inner(
        &library,
        &installed.id,
        package.to_str().unwrap(),
        installed.template_revision.as_deref(),
        None,
        Some(true),
        None,
    )
    .unwrap();
    let bytes = fs::read(&package).unwrap();
    let (_, entry) = template_pkg::validate_managed_odtpl_bytes(&bytes).unwrap();
    assert_eq!(entry.profile.table_layouts, profile.table_layouts);
    assert_eq!(entry.snippets.unwrap()[0].blocks, blocks);
    let path = dir.path().join("form.od");
    let doc = DocDocument {
        id: "form".into(),
        title: "Form".into(),
        style_profile_id: entry.id.clone(),
        fields: None,
        updated_at: "2026-12-19T00:00:00Z".into(),
        blocks,
    };
    od_format::write_od_file_with_template(
        &path,
        &doc,
        &entry.profile,
        &Default::default(),
        &OdWriteOptions::default(),
        OdTemplateDotxWrite::Embed(&bytes),
    )
    .unwrap();
    let opened = od_format::read_od_file(&path).unwrap();
    assert_eq!(opened.document.blocks, doc.blocks);
    assert_eq!(
        opened.native_template.unwrap().profile.table_layouts,
        profile.table_layouts
    );

    let original = template_pkg::load_dotx_bytes(&library, &installed.id).unwrap();
    let original_doc = fs::read(&path).unwrap();
    let mut req = default_save_req(
        Some(installed.id.clone()),
        installed.template_revision,
        "Revised",
        installed.profile,
    );
    req.upgrade_current_document = true;
    req.active_od_path = Some(path.to_string_lossy().into_owned());
    req.next_doc_overrides = Some(std::collections::BTreeMap::from([(
        "/tableLayouts".into(),
        json!([]),
    )]));
    assert!(save_studio_template_inner(&library, req)
        .unwrap_err()
        .contains("表格版式"));
    assert_eq!(
        template_pkg::load_dotx_bytes(&library, &installed.id).unwrap(),
        original
    );
    assert_eq!(fs::read(path).unwrap(), original_doc);
}
