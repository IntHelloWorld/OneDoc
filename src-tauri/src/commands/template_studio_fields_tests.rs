use super::*;
use crate::commands::template_studio::save_studio_request;
use crate::commands::template_studio_budget::estimate_studio_net_budget_inner;
use crate::commands::template_studio_export::audit_studio_request;
use crate::models::{
    DocBlock, DocDocument, FixedZoneAltBranch, FixedZoneFieldLabel, FixedZoneFieldRewriteOp,
    OdtplNetBudgetRequest, OpenStudioDraftSessionRequest, OpenStudioLibrarySessionRequest,
    StudioTemplateSaveRequest, TemplateLeakAuditRequest, TextRun,
};
use crate::render_service::RenderServiceManager;
use crate::style_store::presets::preset_gov_gbt9704;
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Write};
use std::path::PathBuf;
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "onedoc_fields_cmd_{tag}_{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

fn build_source_word_with_alt_and_blank() -> Vec<u8> {
    let ct = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;
    let pkg_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;
    let styles = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let header = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml">"#,
        r#"<mc:AlternateContent>"#,
        r#"<mc:Choice Requires="wps"><wps:txbx><w:txbxContent><w:p><w:r><w:t>文件号：____</w:t></w:r></w:p></w:txbxContent></wps:txbx></mc:Choice>"#,
        r#"<mc:Fallback><v:textbox><w:txbxContent><w:p><w:r><w:t>文件号：____</w:t></w:r></w:p></w:txbxContent></v:textbox></mc:Fallback>"#,
        r#"</mc:AlternateContent>"#,
        r#"</w:hdr>"#
    );
    let doc = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        r#"<w:body>"#,
        r#"<w:p><w:r><w:t>甲方：____ 乙方：____</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
        r#"<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>"#,
        r#"</w:body></w:document>"#
    );
    build_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", pkg_rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
    ])
}

fn save_req() -> StudioTemplateSaveRequest {
    StudioTemplateSaveRequest {
        direct_authoring: None,
        direct_changes: None,
        template_id: None,
        expected_revision: None,
        name: "会话补标保存模板".to_string(),
        description: None,
        category: "custom".to_string(),
        base_profile: None,
        effective_profile: preset_gov_gbt9704(),
        role_map: None,
        heading_numbering_mode: None,
        skeleton: None,
        clear_skeleton: None,
        snippets: None,
        clear_snippets: None,
        shared_style_conflict_strategy: None,
        apply_to_library: true,
        expected_disk_revision: None,
        upgrade_current_document: false,
        active_od_path: None,
        source_native_template_id: None,
        source_native_shell_hash: None,
        source_file_path: None,
        session_id: None,
        expected_field_revision: None,
        zone_selection: None,
        next_doc_overrides: None,
    }
}

#[test]
fn session_rewrites_isolate_templates_dir_until_save_and_propagate_to_audit_and_save() {
    let dir = TempDirGuard::new("session_flow");
    let templates_dir = dir.path().join("templates");
    let app_data = dir.path().join("app_data");
    fs::create_dir_all(&templates_dir).unwrap();
    fs::create_dir_all(&app_data).unwrap();

    let src_docx = dir.path().join("source.docx");
    fs::write(&src_docx, build_source_word_with_alt_and_blank()).unwrap();

    let rt = tokio::runtime::Runtime::new().unwrap();
    let render_mgr = RenderServiceManager::default();
    let studio_mgr = TemplateStudioSessionManager::default();
    let session_info = rt
        .block_on(studio_mgr.open_session(
            &app_data,
            &render_mgr,
            OpenStudioDraftSessionRequest {
                session_id: Some("sess-fields-1".to_string()),
                source_file_path: src_docx.to_string_lossy().to_string(),
                zone_selection: Some(StudioZoneSelection::AutoCompat),
                base_profile: preset_gov_gbt9704(),
                role_map: None,
            },
        ))
        .unwrap();

    let view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        Some(&studio_mgr),
        FixedZoneTextViewRequest {
            session_id: Some(session_info.session_id.clone()),
            expected_field_revision: Some(0),
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(view.can_edit);
    assert_eq!(view.target_kind, "studio_session");
    assert!(serde_json::to_value(&view)
        .unwrap()
        .get("candidates")
        .is_none());
    let prefix = view.paragraphs.iter().find(|p| p.part == "prefix").unwrap();
    let header = view
        .paragraphs
        .iter()
        .find(|p| p.part == "word/header1.xml" && p.alt_branch == Some(FixedZoneAltBranch::Choice))
        .unwrap();
    let mark_party = FixedZoneFieldRewriteOp {
        action: None,
        replacement_text: None,
        source_child_idx: prefix.source_child_idx,
        part: prefix.part.clone(),
        para_index: prefix.para_index,
        char_start: 11,
        char_end: 15,
        occurrence_index: 1,
        expected_selected_text: "____".to_string(),
        field_key: "party_b".to_string(),
    };
    let mark_header = FixedZoneFieldRewriteOp {
        action: None,
        replacement_text: None,
        source_child_idx: header.source_child_idx,
        part: header.part.clone(),
        para_index: header.para_index,
        char_start: 4,
        char_end: 8,
        occurrence_index: 0,
        expected_selected_text: "____".to_string(),
        field_key: "doc_no".to_string(),
    };
    let sid = &session_info.session_id;
    let apply = |rev, ops, zone_selection| {
        apply_fixed_zone_field_rewrites_inner(
            &studio_mgr,
            ApplyFixedZoneFieldRewritesRequest {
                session_id: sid.clone(),
                expected_field_revision: rev,
                zone_selection,
                ops,
                labels: vec![],
            },
        )
    };
    let zone = Some(StudioZoneSelection::AutoCompat);
    let ops = vec![mark_party.clone(), mark_header.clone()];
    let report = apply(0, ops.clone(), zone.clone()).unwrap();
    assert_eq!(report.target_kind, "studio_session");
    assert_eq!(report.view.field_revision, Some(1));
    assert_eq!(
        report.view.source_paragraphs.as_ref(),
        Some(&view.paragraphs)
    );
    assert_eq!(report.rewritten_count, 3);
    assert!(report.fields.iter().any(|f| f.key == "party_b"));
    assert!(report
        .fields
        .iter()
        .any(|f| f.key == "doc_no" && f.has_fallback_coverage == Some(true)));
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);
    assert!(apply(0, vec![], zone.clone())
        .unwrap_err()
        .contains("STUDIO_FIELD_REVISION_CONFLICT"));

    let inspect = |rev, zone_selection| {
        inspect_fixed_zone_text_view_inner(
            &templates_dir,
            Some(&studio_mgr),
            FixedZoneTextViewRequest {
                session_id: Some(sid.clone()),
                expected_field_revision: Some(rev),
                zone_selection,
                ..Default::default()
            },
        )
    };
    let alternate = Some(StudioZoneSelection::StyleOnly);
    let alt = inspect(1, alternate.clone()).unwrap();
    assert!(alt.source_paragraphs.is_none());
    assert!(alt.paragraphs.iter().all(|p| p.part != "prefix"));
    assert!(studio_mgr
        .with_fields(sid, 1, |f| f.current(alternate.as_ref()))
        .unwrap_err()
        .contains("ZONE_CONFLICT"));
    assert!(apply(1, ops.clone(), alternate).is_err());
    assert_eq!(inspect(1, zone.clone()).unwrap(), report.view);

    // Re-projecting onto a new range must not infer a location from equal text.
    let mut wrong = mark_party.clone();
    wrong.source_child_idx = Some(1);
    assert!(apply(1, vec![wrong], zone.clone()).is_err());
    assert!(apply(
        1,
        vec![mark_party.clone(), mark_party.clone()],
        zone.clone()
    )
    .is_err());
    assert!(apply(1, vec![mark_header.clone()], None)
        .unwrap_err()
        .contains("STUDIO_ZONE_REQUIRED"));
    assert_eq!(inspect(1, zone.clone()).unwrap(), report.view);
    let excluded = Some(StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 2,
        excluded_ranges: vec![crate::models::BodyChildRange {
            start_child_idx: 0,
            end_child_idx_exclusive: 1,
        }],
    });
    assert!(apply(1, ops.clone(), excluded.clone()).is_err());
    let moved = apply(1, vec![mark_header], excluded.clone()).unwrap();
    assert_eq!(moved.view, inspect(2, excluded).unwrap());
    assert!(moved.view.paragraphs.iter().all(|p| p.part != "prefix"));
    assert!(moved.fields.iter().any(|f| f.key == "doc_no"));
    assert!(!moved.fields.iter().any(|f| f.key == "party_b"));
    let restored = apply(2, ops.clone(), zone.clone()).unwrap();
    assert_eq!(restored.view.paragraphs, report.view.paragraphs);
    let cleared = apply(3, vec![], zone.clone()).unwrap();
    assert_eq!(cleared.view.paragraphs, view.paragraphs);
    assert_eq!(cleared.view.shell_hash, view.shell_hash);
    assert!(cleared.view.source_paragraphs.is_none());

    // Replacing the source file on disk cannot affect the draft, audit or save.
    let original = fs::read(&src_docx).unwrap();
    fs::write(&src_docx, b"changed after session opened").unwrap();
    let empty = apply(4, vec![], None).unwrap();
    assert_eq!(empty.view.field_revision, Some(5));
    assert!(empty.view.paragraphs.is_empty());
    let replayed = apply(5, ops, zone.clone()).unwrap();
    assert_eq!(replayed.view.paragraphs, report.view.paragraphs);
    let audit_req = TemplateLeakAuditRequest {
        session_id: Some(sid.clone()),
        expected_field_revision: Some(6),
        zone_selection: zone.clone(),
        ..Default::default()
    };
    let audit_report =
        audit_studio_request(&templates_dir, &studio_mgr, audit_req.clone()).unwrap();
    assert_eq!(
        audit_report.template_revision,
        Some(template_pkg::compute_template_revision(&original))
    );
    assert_eq!(
        audit_report.shell_hash.as_deref(),
        Some(report.shell_hash.as_str())
    );
    assert!(audit_studio_request(
        &templates_dir,
        &studio_mgr,
        TemplateLeakAuditRequest {
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            ..audit_req
        }
    )
    .is_err());
    let save_request = StudioTemplateSaveRequest {
        session_id: Some(sid.clone()),
        expected_field_revision: Some(6),
        zone_selection: zone.clone(),
        ..save_req()
    };
    assert!(save_studio_request(
        &templates_dir,
        &studio_mgr,
        StudioTemplateSaveRequest {
            expected_field_revision: Some(3),
            ..save_request.clone()
        }
    )
    .is_err());
    assert_eq!(fs::read_dir(&templates_dir).unwrap().count(), 0);
    let saved = save_studio_request(&templates_dir, &studio_mgr, save_request).unwrap();

    assert!(saved
        .entry
        .fields
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .any(|f| f.key == "party_b"));
    assert!(saved
        .entry
        .fields
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .any(|f| f.key == "doc_no"));
    let persisted_view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        None,
        FixedZoneTextViewRequest {
            template_id: Some(saved.entry.id.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        persisted_view.paragraphs[0].text,
        "甲方：____ 乙方：{{party_b}}"
    );
}

#[test]
fn library_cas_locking_builtin_guard_u3_od_readonly_and_zero_null_wire() {
    let dir = TempDirGuard::new("lib_cas_u3");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();
    let src_docx = dir.path().join("src.docx");
    fs::write(&src_docx, build_source_word_with_alt_and_blank()).unwrap();

    let studio_mgr = TemplateStudioSessionManager::default();
    let saved = save_studio_request(
        &templates_dir,
        &studio_mgr,
        StudioTemplateSaveRequest {
            source_file_path: Some(src_docx.to_string_lossy().to_string()),
            zone_selection: Some(StudioZoneSelection::AutoCompat),
            skeleton: Some(crate::models::TemplateSkeleton {
                version: 1,
                blocks: vec![DocBlock::Heading {
                    id: "section".into(),
                    text: "Part A".into(),
                    level: 1,
                    num_prefix: None,
                    runs: None,
                    layout_ref: None,
                    numbered: None,
                }],
            }),
            ..save_req()
        },
    )
    .unwrap();
    let open_req = OpenStudioLibrarySessionRequest {
        template_id: saved.entry.id.clone(),
        expected_revision: saved.entry.template_revision.clone().unwrap(),
        expected_shell_hash: saved.entry.shell_hash.clone(),
    };
    let read = || {
        template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
            .unwrap()
            .unwrap()
    };
    let original = read();
    let open = |req| studio_mgr.open_library_session(templates_dir.clone(), req);
    assert!(open(OpenStudioLibrarySessionRequest {
        expected_revision: "".into(),
        ..open_req.clone()
    })
    .is_err());
    assert!(open(OpenStudioLibrarySessionRequest {
        expected_shell_hash: "wrong".into(),
        ..open_req.clone()
    })
    .is_err());
    assert!(open(OpenStudioLibrarySessionRequest {
        template_id: "gov-gbt9704".into(),
        ..open_req.clone()
    })
    .unwrap_err()
    .contains("BUILTIN_READONLY"));
    let session = open(open_req.clone()).unwrap();
    let second = open(open_req.clone()).unwrap();
    assert_ne!(session.session_id, second.session_id);
    let inspect = |id: &str, rev| {
        inspect_fixed_zone_text_view_inner(
            &templates_dir,
            Some(&studio_mgr),
            FixedZoneTextViewRequest {
                session_id: Some(id.into()),
                expected_field_revision: Some(rev),
                ..Default::default()
            },
        )
    };
    let view = inspect(&session.session_id, 0).unwrap();
    assert!(view.can_edit);
    let prefix = view.paragraphs.iter().find(|p| p.part == "prefix").unwrap();
    let op = FixedZoneFieldRewriteOp {
        action: None,
        replacement_text: None,
        source_child_idx: None,
        part: prefix.part.clone(),
        para_index: prefix.para_index,
        char_start: 3,
        char_end: 7,
        occurrence_index: 0,
        expected_selected_text: "____".into(),
        field_key: "party_a".into(),
    };
    let plan = |id: &str| ApplyFixedZoneFieldRewritesRequest {
        session_id: id.into(),
        expected_field_revision: 0,
        zone_selection: None,
        ops: vec![op.clone()],
        labels: vec![FixedZoneFieldLabel {
            field_key: "party_a".into(),
            label: "甲方".into(),
        }],
    };
    // A racing stale full plan must never overwrite the winner.
    let results = std::thread::scope(|scope| {
        let execute =
            || apply_fixed_zone_field_rewrites_inner(&studio_mgr, plan(&session.session_id));
        let other = scope.spawn(execute);
        [execute(), other.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(results.iter().any(|result| result
        .as_ref()
        .is_err_and(|e| e.contains("FIELD_REVISION_CONFLICT"))));
    let updated = results.into_iter().find_map(Result::ok).unwrap();
    assert_eq!(updated.view.field_revision, Some(1));
    assert_eq!(updated.template_revision, saved.entry.template_revision);
    assert_eq!(updated.view, inspect(&session.session_id, 1).unwrap());
    assert_eq!(updated.view.fields[0].label, "甲方");
    assert_eq!(
        inspect(&second.session_id, 0).unwrap().paragraphs,
        view.paragraphs
    );
    assert_eq!(read(), original);
    assert!(studio_mgr
        .close_session(&RenderServiceManager::default(), &session.session_id)
        .unwrap());
    assert!(inspect(&session.session_id, 1).is_err());
    assert_eq!(read(), original);

    let id = &second.session_id;
    let projected = apply_fixed_zone_field_rewrites_inner(&studio_mgr, plan(id)).unwrap();
    let budget = |rev| {
        estimate_studio_net_budget_inner(
            &templates_dir,
            Some(&studio_mgr),
            OdtplNetBudgetRequest {
                session_id: Some(id.clone()),
                expected_field_revision: Some(rev),
                ..Default::default()
            },
        )
    };
    assert!(budget(0).is_err());
    assert!(budget(1).is_ok());
    let audit = || {
        audit_studio_request(
            &templates_dir,
            &studio_mgr,
            TemplateLeakAuditRequest {
                session_id: Some(id.clone()),
                expected_field_revision: Some(1),
                ..Default::default()
            },
        )
    };
    assert_eq!(audit().unwrap().shell_hash, Some(projected.shell_hash));
    let copy_req = StudioTemplateSaveRequest {
        session_id: Some(id.clone()),
        expected_field_revision: Some(1),
        ..save_req()
    };
    let copy = save_studio_request(&templates_dir, &studio_mgr, copy_req.clone()).unwrap();
    assert_ne!(copy.entry.id, saved.entry.id);
    assert!(copy.entry.skeleton.is_some());
    assert_eq!(copy.entry.fields.unwrap()[0].label, "甲方");
    assert_eq!(read(), original);
    let stored = open(OpenStudioLibrarySessionRequest {
        template_id: copy.entry.id.clone(),
        expected_revision: copy.entry.template_revision.clone().unwrap(),
        expected_shell_hash: copy.entry.shell_hash.clone(),
    })
    .unwrap();
    let stored_view = inspect(&stored.session_id, 0).unwrap();
    assert_eq!(stored_view.fields[0].label, "甲方");
    let first = stored_view
        .paragraphs
        .iter()
        .find(|p| p.part == "prefix")
        .unwrap();
    let token = &first.existing_tokens[0];
    let remove = |literal| {
        apply_fixed_zone_field_rewrites_inner(
            &studio_mgr,
            ApplyFixedZoneFieldRewritesRequest {
                session_id: stored.session_id.clone(),
                expected_field_revision: 0,
                ops: vec![FixedZoneFieldRewriteOp {
                    action: Some(crate::models::FixedZoneFieldAction::Replace),
                    replacement_text: literal,
                    char_start: token.char_start,
                    char_end: token.char_end,
                    expected_selected_text: token.raw_token.clone(),
                    ..op.clone()
                }],
                ..Default::default()
            },
        )
    };
    assert!(remove(None).is_err());
    let removed = remove(Some("确认替换".into())).unwrap();
    assert!(removed.fields.is_empty());
    assert!(removed.view.paragraphs[0].text.contains("确认替换"));
    let reset = apply_fixed_zone_field_rewrites_inner(
        &studio_mgr,
        ApplyFixedZoneFieldRewritesRequest {
            session_id: stored.session_id.clone(),
            expected_field_revision: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(reset.view.paragraphs, stored_view.paragraphs);
    assert_eq!(reset.fields, stored_view.fields);
    let relabel = apply_fixed_zone_field_rewrites_inner(
        &studio_mgr,
        ApplyFixedZoneFieldRewritesRequest {
            session_id: stored.session_id.clone(),
            expected_field_revision: 2,
            labels: vec![FixedZoneFieldLabel {
                field_key: "party_a".into(),
                label: "签署单位".into(),
            }],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(relabel.fields[0].label, "签署单位");
    assert!(relabel.view.source_paragraphs.is_none());
    assert_eq!(relabel.view.paragraphs, stored_view.paragraphs);

    let other_session = open(open_req.clone()).unwrap();
    let overwrite = StudioTemplateSaveRequest {
        clear_skeleton: Some(true),
        template_id: Some(saved.entry.id.clone()),
        expected_revision: saved.entry.template_revision.clone(),
        ..copy_req.clone()
    };
    assert!(save_studio_request(
        &templates_dir,
        &studio_mgr,
        StudioTemplateSaveRequest {
            direct_authoring: None,
            template_id: Some(copy.entry.id.clone()),
            ..overwrite.clone()
        }
    )
    .is_err());
    let new_entry = save_studio_request(&templates_dir, &studio_mgr, overwrite)
        .unwrap()
        .entry;
    assert!(new_entry.skeleton.is_none());
    assert_ne!(read(), original);
    assert!(inspect(&other_session.session_id, 0)
        .unwrap_err()
        .contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));
    assert!(
        apply_fixed_zone_field_rewrites_inner(&studio_mgr, plan(&other_session.session_id))
            .is_err()
    );
    assert!(audit().is_err());
    assert!(budget(1).is_err());
    assert!(save_studio_request(&templates_dir, &studio_mgr, copy_req).is_err());

    // U3 Option A: .od with unowned embedded snapshot is read-only & refuses fork shell
    let unowned_od = dir.path().join("unowned.od");
    let dotx_bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
        .unwrap()
        .unwrap();
    let doc = DocDocument {
        id: "doc-u3".to_string(),
        title: "无主文档".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "b1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("正文")],
            indent: None,
            align: None,
        }],
        style_profile_id: "unowned-remote-tpl".to_string(),
        fields: None,
        updated_at: "2026-12-07T00:00:00Z".to_string(),
    };
    let mut prof = saved.entry.profile.clone();
    prof.id = "unowned-remote-tpl".to_string();
    od_format::write_od_file_with_template(
        &unowned_od,
        &doc,
        &prof,
        &BTreeMap::new(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        od_format::OdTemplateDotxWrite::Embed(&dotx_bytes),
    )
    .unwrap();

    let od_view = inspect_fixed_zone_text_view_inner(
        &templates_dir,
        None,
        FixedZoneTextViewRequest {
            source_od_path: Some(unowned_od.to_string_lossy().to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(od_view.target_kind, "od_readonly");
    assert!(!od_view.can_edit);
    assert!(od_view
        .read_only_reason
        .as_deref()
        .unwrap_or("")
        .contains("在 Word 中微调固定区"));

    assert!(open(OpenStudioLibrarySessionRequest {
        template_id: "unowned-remote-tpl".into(),
        ..open_req
    })
    .is_err());

    // Zero-null DTO serialization check
    let zero_null_cases = [
        serde_json::to_string(&FixedZoneTextView::default()).unwrap(),
        serde_json::to_string(&FixedZoneTextViewRequest::default()).unwrap(),
        serde_json::to_string(&ApplyFixedZoneFieldRewritesRequest::default()).unwrap(),
        serde_json::to_string(&updated).unwrap(),
    ];
    for raw_json in zero_null_cases {
        assert!(
            !raw_json.contains("null"),
            "found null in DTO JSON: {raw_json}"
        );
    }
}

#[test]
fn studio_wire_rejects_legacy_write_through_mixed_identity_and_unversioned_plans() {
    use crate::models::OpenStudioSessionRequest;
    use serde_json::json;
    let library = json!({"templateId":"tpl","expectedRevision":"a","expectedShellHash":"b"});
    let mut word = json!({"sourceFilePath":"base.docx","baseProfile":preset_gov_gbt9704()});
    let parse = |v| serde_json::from_value::<OpenStudioSessionRequest>(v);
    assert!(matches!(
        parse(library.clone()),
        Ok(OpenStudioSessionRequest::Library(_))
    ));
    assert!(matches!(
        parse(word.clone()),
        Ok(OpenStudioSessionRequest::Word(_))
    ));
    word.as_object_mut()
        .unwrap()
        .extend(library.as_object().unwrap().clone());
    assert!(parse(word).is_err());
    let plan = json!({"sessionId":"id","expectedFieldRevision":0,"ops":[],"labels":[]});
    let parse_plan = |v| serde_json::from_value::<ApplyFixedZoneFieldRewritesRequest>(v);
    assert!(parse_plan(plan.clone()).is_ok());
    for extra in ["templateId", "sourceFilePath", "expectedRevision", "replay"] {
        let mut mixed = plan.clone();
        mixed[extra] = json!("unexpected");
        assert!(parse_plan(mixed).is_err());
    }
    for required in ["sessionId", "expectedFieldRevision", "ops", "labels"] {
        let mut missing = plan.clone();
        missing.as_object_mut().unwrap().remove(required);
        assert!(parse_plan(missing).is_err());
    }
    assert!(session_target(Some("id"), None, false).is_err());
    assert!(session_target(None, Some(0), false).is_err());
    assert!(session_target(Some("id"), Some(0), true).is_err());
}
