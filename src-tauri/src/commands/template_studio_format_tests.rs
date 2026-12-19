use super::*;
use crate::commands::template_studio_fields::{
    apply_fixed_zone_field_rewrites_inner, inspect_fixed_zone_text_view_inner,
};
use crate::models::{
    ApplyFixedZoneFieldRewritesRequest, BodyChildRange, DocDocument, FixedZoneAnchorConfidence,
    FixedZoneFieldRewriteOp, FixedZoneTextViewRequest, OpenStudioDraftSessionRequest,
    OpenStudioLibrarySessionRequest, StudioZoneSelection,
};
use serde_json::{json, Value};
use std::io::Read;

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

fn manual_form() -> Vec<u8> {
    let types = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
    </Types>"#;
    let relationships = |kind: &str, target: &str| {
        format!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{target}"/>
        </Relationships>"#
        )
    };
    let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
      <w:style w:type="paragraph" w:styleId="BaseNote"><w:name w:val="Base note"/>
        <w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="37"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>
        <w:basedOn w:val="BaseNote"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr>
      </w:style>
    </w:styles>"#;
    // The first table belongs to the sample. Only the second table should survive.
    let table = r#"<w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>
      <w:tr><w:tc><w:p><w:r><w:t>Pending</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Pending</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#;
    let document = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>Harbor log</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>SampleHeading</w:t></w:r>
          <w:r><w:rPr><w:b w:val="0"/><w:sz w:val="25"/></w:rPr><w:t>SampleOverride</w:t></w:r>
        </w:p>
        <w:p><w:r><w:t>SampleNarrative</w:t></w:r></w:p>
        {table}{table}
        <w:p><w:r><w:t>Clearance stamp</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
      </w:body>
    </w:document>"#
    );
    build_zip_bytes(&[
        ("[Content_Types].xml", types.as_bytes()),
        (
            "_rels/.rels",
            relationships("officeDocument", "word/document.xml").as_bytes(),
        ),
        (
            "word/_rels/document.xml.rels",
            relationships("styles", "styles.xml").as_bytes(),
        ),
        ("word/document.xml", document.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ])
}

const SAMPLE_TEXT: &[&str] = &[
    "SampleHeading",
    "SampleOverride",
    "SampleNarrative",
    "PrivateSource",
];

fn document_xml_without(bytes: &[u8], forbidden: &[&str]) -> String {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut document = None;
    for i in 0..zip.len() {
        let mut part = zip.by_index(i).unwrap();
        let mut xml = String::new();
        part.read_to_string(&mut xml).unwrap();
        for &sample in forbidden {
            assert!(!xml.contains(sample), "leak in {}: {sample}", part.name());
        }
        if part.name() == "word/document.xml" {
            document = Some(xml);
        }
    }
    document.unwrap()
}

fn check_detached_replay(package: &[u8], entry: &DotxTemplateEntry) {
    // Supply semantic content independently of the source runs and the imported draft.
    let compile = |body: &str, port: &str, forbidden: &[&str]| {
        let doc = DocDocument {
            id: "register".into(),
            title: "Register".into(),
            style_profile_id: entry.id.clone(),
            blocks: od_format::od_xml_to_blocks(&format!("<od-doc>{body}</od-doc>"))
                .unwrap()
                .0,
            fields: Some(std::collections::BTreeMap::from([(
                "port".into(),
                port.into(),
            )])),
            updated_at: "2026-12-19T00:00:00Z".into(),
        };
        let export = crate::docx_compiler::compile_docx_bytes_with_native_shell(
            &doc,
            &entry.profile,
            package,
            None,
            None,
            None,
        )
        .unwrap();
        // Read actual exported child positions, independently of the compiler's ledger.
        let tree = template_pkg::inspect_docx_body_structure_bytes(&export).unwrap();
        let tail = tree.children.last().unwrap();
        assert_eq!(tail.preview_text, "Clearance stamp");
        let xml = document_xml_without(&export, forbidden);
        assert_eq!(xml.matches("Clearance stamp").count(), 1);
        assert_eq!(xml.matches("Harbor log").count(), 1);
        assert_eq!(xml.matches("<w:tbl>").count(), 2);
        (xml, tail.child_idx)
    };
    let (replay, original_end) = compile(
        r#"<h1 numbered="false">SampleHeadingSampleOverride</h1><p>SampleNarrative</p>
           <table><tr><td>Pending</td><td>Pending</td></tr></table>"#,
        "Pending",
        &["PrivateSource"],
    );
    assert_eq!(replay.matches("SampleHeadingSampleOverride").count(), 1);
    assert_eq!(replay.matches("SampleNarrative").count(), 1);
    assert_eq!(replay.matches("Pending").count(), 4);
    let extra = "<p>Additional sailing instruction</p>".repeat(48);
    let (expanded, new_end) = compile(
        &format!(
            r#"<h1 numbered="false">Second voyage</h1><p>New route</p>{extra}
           <table><tr><td>Starboard</td><td>Port</td></tr></table>"#
        ),
        "West quay",
        SAMPLE_TEXT,
    );
    assert_eq!(new_end, original_end + 48);
    assert_eq!(
        expanded.matches("Additional sailing instruction").count(),
        48
    );
    let mut rest = expanded.as_str();
    for text in [
        "Harbor log",
        "Second voyage",
        "New route",
        "Starboard",
        "Pending",
        "West quay",
        "Clearance stamp",
    ] {
        assert_eq!(expanded.matches(text).count(), 1, "{text}");
        rest = rest.split_once(text).unwrap().1;
    }
    let paragraph = |xml: &str, text: &str| {
        let p = xml.split("</w:p>").find(|p| p.contains(text)).unwrap();
        p.rsplit_once("<w:p>").unwrap().1.replace(text, "[content]")
    };
    assert_eq!(
        paragraph(&replay, "SampleNarrative"),
        paragraph(&expanded, "New route")
    );
    assert_eq!(
        paragraph(&replay, "Clearance stamp"),
        paragraph(&expanded, "Clearance stamp")
    );
}

#[tokio::test]
async fn manual_form_inspection_rezoning_and_detached_reuse_keep_the_selected_cell() {
    let dir = TempTestDir::new("manual_form");
    let library = dir.path().join("templates");
    fs::create_dir(&library).unwrap();
    let source = dir.path().join("PrivateSource.docx");
    let bytes = manual_form();
    fs::write(&source, &bytes).unwrap();
    let render = RenderServiceManager::default();
    let studio = TemplateStudioSessionManager::default();
    let profile = preset_modern_report();
    let opened = studio
        .open_session(
            dir.path(),
            &render,
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: source.to_str().unwrap().into(),
                base_profile: profile.clone(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    let sid = &opened.session_id;
    assert!(opened.slot_meta.is_none());
    assert_eq!(opened.role_map, DotxRoleMap::default());
    assert_eq!(json!(opened.profile), json!(profile));
    let tree =
        template_pkg::inspect_docx_body_structure_file(Path::new(&opened.source_render_path))
            .unwrap();
    assert_eq!(tree.children.len(), 6);
    let heading = &tree.children[1];
    assert!(heading.preview_text.contains("SampleHeading"));
    let inspect = |session: &str, run: usize| {
        let request = source_request(json!({
            "sessionId": session, "target": {"kind":"body", "childIdx": heading.child_idx},
            "runIndex": run,
        }));
        source_format_in_session(&studio, &request).map(|report| json!(report))
    };
    let inherited = inspect(sid, 0).unwrap();
    let direct = inspect(sid, 1).unwrap();
    assert_eq!(property(&inherited, "sizePt")["origin"], "paragraphStyle");
    assert_eq!(property(&inherited, "sizePt")["styleId"], "BaseNote");
    assert_eq!(property(&inherited, "sizePt")["raw"], "37");
    assert_eq!(property(&inherited, "bold")["raw"], "true");
    assert_eq!(property(&direct, "sizePt")["origin"], "run");
    assert_eq!(property(&direct, "sizePt")["raw"], "25");
    assert_eq!(property(&direct, "bold")["raw"], "false");

    let zone = |end, excluded_ranges| StudioZoneSelection::UserTopLevelRange {
        start_child_idx: heading.child_idx,
        end_child_idx_exclusive: end,
        excluded_ranges,
    };
    let body = zone(4, vec![]);
    let smaller = zone(3, vec![]);
    let save = |revision, selection| {
        let mut request = default_save_req(None, None, "Harbor register", opened.profile.clone());
        request.session_id = Some(sid.clone());
        request.expected_field_revision = Some(revision);
        request.zone_selection = selection;
        request.base_profile = Some(opened.profile.clone());
        save_studio_request(&library, &studio, request)
    };
    assert!(save(0, None).unwrap_err().contains("STUDIO_ZONE_REQUIRED"));
    let gap = BodyChildRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 3,
    };
    assert!(save(0, Some(zone(4, vec![gap])))
        .unwrap_err()
        .contains("单一连续正文区"));
    let view = |session: &str, revision, selection| {
        inspect_fixed_zone_text_view_inner(
            &library,
            Some(&studio),
            FixedZoneTextViewRequest {
                session_id: Some(session.into()),
                expected_field_revision: Some(revision),
                zone_selection: selection,
                ..Default::default()
            },
        )
        .unwrap()
    };
    let fixed = view(sid, 0, Some(body.clone()));
    let cells: Vec<_> = fixed
        .paragraphs
        .iter()
        .filter(|p| p.in_table_cell)
        .collect();
    assert_eq!(cells.len(), 2);
    assert!(cells.iter().all(|p| p.text == "Pending"
        && p.source_child_idx == Some(4)
        && p.anchor_confidence == Some(FixedZoneAnchorConfidence::TableFallback)));
    let selected = cells[1];
    let mark = |revision, selection| {
        apply_fixed_zone_field_rewrites_inner(
            &studio,
            ApplyFixedZoneFieldRewritesRequest {
                session_id: sid.clone(),
                expected_field_revision: revision,
                zone_selection: Some(selection),
                labels: vec![],
                ops: vec![FixedZoneFieldRewriteOp {
                    part: selected.part.clone(),
                    para_index: selected.para_index,
                    source_child_idx: selected.source_child_idx,
                    action: None,
                    replacement_text: None,
                    char_start: 0,
                    char_end: 7,
                    occurrence_index: 0,
                    expected_selected_text: selected.text.clone(),
                    field_key: "port".into(),
                }],
            },
        )
    };
    let marked = mark(0, body.clone()).unwrap();
    assert_eq!(marked.view.field_revision, Some(1));
    assert_eq!(marked.rewritten_count, 1);
    // A different table now occupies the exact same local paragraph and text offsets.
    let shifted = view(sid, 1, Some(smaller.clone()));
    let other = shifted
        .paragraphs
        .iter()
        .find(|p| p.part == selected.part && p.para_index == selected.para_index)
        .unwrap();
    assert_eq!(other.text, selected.text);
    assert_eq!(other.source_child_idx, Some(3));
    assert!(mark(1, smaller.clone())
        .unwrap_err()
        .contains("原文位置已改变"));
    assert!(save(1, Some(smaller))
        .unwrap_err()
        .contains("STUDIO_FIELD_ZONE_CONFLICT"));
    assert!(save(0, Some(body.clone()))
        .unwrap_err()
        .contains("STUDIO_FIELD_REVISION_CONFLICT"));
    let stale = studio
        .render_draft_pdf(
            &render,
            RenderStudioDraftPdfRequest {
                expected_field_revision: 0,
                session_id: sid.clone(),
                revision: 0,
                effective_profile: opened.profile.clone(),
                role_map: None,
                heading_numbering_mode: None,
                doc: opened.imported_doc.clone(),
                zone_selection: Some(body.clone()),
                engine: None,
                timeout_ms: None,
            },
        )
        .await
        .unwrap_err();
    assert!(stale.contains("STUDIO_FIELD_REVISION_CONFLICT"));
    assert_eq!(inspect(sid, 1).unwrap(), direct);
    assert_eq!(view(sid, 1, Some(body.clone())), marked.view);
    assert_eq!(fs::read_dir(&library).unwrap().count(), 0);

    let saved = save(1, Some(body.clone())).unwrap().entry;
    assert!(studio.close_session(&render, sid).unwrap());
    assert!(!Path::new(&opened.source_render_path).exists());
    assert!(inspect(sid, 0).is_err());
    assert_eq!(fs::read(&source).unwrap(), bytes);
    let archive = dir.path().join("unavailable.docx");
    fs::rename(&source, &archive).unwrap();
    let reopened = studio
        .open_library_session(
            library.clone(),
            OpenStudioLibrarySessionRequest {
                template_id: saved.id.clone(),
                expected_revision: saved.template_revision.unwrap(),
                expected_shell_hash: saved.shell_hash,
            },
        )
        .unwrap();
    assert!(inspect(&reopened.session_id, 0).is_err());
    let detached = view(&reopened.session_id, 0, None);
    assert_eq!(
        detached
            .paragraphs
            .iter()
            .filter(|p| p.in_table_cell)
            .map(|p| p.text.as_str())
            .collect::<Vec<_>>(),
        ["Pending", "{{port}}"]
    );
    assert!(studio.close_session(&render, &reopened.session_id).unwrap());

    let package = template_pkg::load_dotx_bytes(&library, &saved.id)
        .unwrap()
        .unwrap();
    let master = document_xml_without(&package, SAMPLE_TEXT);
    assert_eq!(master.matches("<w:tbl>").count(), 1);
    assert_eq!(master.matches("{{port}}").count(), 1);
    let (_, entry) = template_pkg::validate_managed_odtpl_bytes(&package).unwrap();
    assert_eq!(entry.role_map, DotxRoleMap::default());
    assert_eq!(
        entry.slot_meta.as_ref().unwrap().source_selection,
        Some(body)
    );
    assert!(entry.skeleton.is_none() && entry.snippets.is_none());
    assert_eq!(json!(entry.profile.typography), json!(profile.typography));
    check_detached_replay(&package, &entry);
    assert_eq!(
        template_pkg::load_dotx_bytes(&library, &saved.id)
            .unwrap()
            .unwrap(),
        package
    );
    assert!(!source.exists());
    assert_eq!(fs::read(&archive).unwrap(), bytes);
}
