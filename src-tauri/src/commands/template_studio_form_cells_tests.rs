use super::*;
use crate::docx_compiler::{compile_docx_with_native_shell_and_ledger, strip_od_bookmarks};
use crate::models::StudioPageMode::{Complete, Starting};

#[path = "template_studio_repeat_rows_tests.rs"]
mod repeat_rows_tests;

async fn word_form(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
) -> StudioTemplateSaveRequest {
    let source = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:tbl>
      <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="12" w:color="125599"/><w:insideV w:val="nil"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>
      <w:tblGrid><w:gridCol w:w="1420"/><w:gridCol w:w="2280"/><w:gridCol w:w="2920"/></w:tblGrid>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Applicant</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/><w:vAlign w:val="center"/></w:tcPr><w:p/></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Locked</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Review</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>
          <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Label:</w:t></w:r></w:p>
          <w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p>
          <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>SAMPLE_A</w:t></w:r></w:p>
          <w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p>
        </w:tc>
      </w:tr>
    </w:tbl><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#;
    open_word_form(dir, manager, source).await
}

async fn open_word_form(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
    source: &str,
) -> StudioTemplateSaveRequest {
    let path = dir.join("form.docx");
    fs::write(&path, build_zip_bytes(&[
        ("word/document.xml", source.as_bytes()),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])).unwrap();
    let profile = preset_modern_report();
    let info = manager
        .open_session(
            dir,
            &RenderServiceManager::default(),
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: path.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    fs::remove_file(&path).unwrap();
    let mut req = default_save_req(None, None, "Form", profile);
    req.direct_authoring = Some(true);
    req.session_id = Some(info.session_id);
    req.expected_field_revision = Some(0);
    req
}

fn permissions(id: &str) -> Value {
    json!([
        {"type":"setFixed","edge":"prefix","index":0,"id":id,"ids":[id]},
        {"type":"bind","index":0,"id":id,"expected":"",
            "definition":{"key":FIRST,"label":"Name","initial":"Alice"},
            "occurrence":{"key":FIRST,"occurrenceId":O1,"blockId":id,"cell":{"row":0,"col":1},"start":0,"end":0}},
        {"type":"bind","index":0,"id":id,"expected":"SAMPLE_A",
            "occurrence":{"key":FIRST,"occurrenceId":O2,"blockId":id,"cell":{"row":2,"col":1},"start":8,"end":16}},
        {"type":"bind","index":0,"id":id,"expected":"",
            "definition":{"key":SECOND,"label":"Details"},
            "occurrence":{"key":SECOND,"occurrenceId":O3,"blockId":id,"cell":{"row":2,"col":1},"start":7,"end":7}}
    ])
}

fn xml(bytes: &[u8]) -> String {
    String::from_utf8(parts(bytes).remove("word/document.xml").unwrap()).unwrap()
}

fn exported(path: &Path, payload: &OdPackagePayload) -> String {
    let mut doc = payload.document.clone();
    let shell = project(path, payload, &mut [&mut doc]).unwrap();
    let (bytes, _) = compile_docx_with_native_shell_and_ledger(
        &doc,
        &payload.template_snapshot,
        &shell,
        None,
        None,
        None,
        CompressionMethod::Deflated,
    )
    .unwrap();
    xml(&bytes)
}

#[tokio::test]
async fn merged_and_paragraph_values_keep_the_word_form_through_proofs_creation_edit_and_undo() {
    let tmp = TempTestDir::new("fixed-form");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let original = word_form(dir, &manager).await;
    let base = print(&manager, &original).unwrap();
    let id = base.doc.blocks[0].id();
    let request = submit(&original, &base.base_hash, permissions(id));
    let editable = print(&manager, &request).unwrap();
    assert_eq!(editable.doc.blocks, base.doc.blocks);
    let full = xml(&proof(&manager, &request, Complete).unwrap().bytes);
    let start = proof(&manager, &request, Starting).unwrap();
    let clean = xml(&strip_od_bookmarks(&start.bytes).unwrap());
    assert_eq!(full.matches("SAMPLE_A").count(), 2);
    assert!(full.contains("Details") && !full.contains("Alice"));
    assert_eq!(clean.matches("Alice").count(), 2);
    assert!(!clean.contains("Details") && !clean.contains("SAMPLE_A"));
    let entry = save_studio_request(dir, &manager, request).unwrap().entry;
    let master = dir.join(format!("{}.dotx", entry.id));
    let pinned = fs::read(&master).unwrap();
    let reopened = open_library(dir, &manager, &entry);
    let stable = print(&manager, &reopened).unwrap();
    assert_eq!(stable.form, editable.form);
    assert_eq!(stable.doc.blocks, base.doc.blocks);
    let path = dir.join("issued.od");
    create(dir, &path, &entry).unwrap();
    assert_eq!(fs::read(&master).unwrap(), pinned);
    fs::remove_file(&master).unwrap();
    no_proof(&fs::read(&path).unwrap());
    let issued = od_format::read_od_file(&path).unwrap();
    assert_eq!(exported(&path, &issued), clean);
    let long = "长内容自动换行".repeat(500);
    let mut next = issued.document.clone();
    next.fields = Some(BTreeMap::from([
        (FIRST.into(), "Drew".into()),
        (SECOND.into(), long.clone()),
    ]));
    save(&path, &issued, &next).unwrap();
    let edited = od_format::read_od_file(&path).unwrap();
    assert_eq!(edited.document.blocks[0], issued.document.blocks[0]);
    let xml_after = exported(&path, &edited);
    assert!(xml_after.contains(&long));
    assert_eq!(xml_after.matches("Drew").count(), 2);
    assert!(!xml_after.contains("Alice"));
    for token in [
        "Applicant",
        "Locked",
        "Review",
        "Label:",
        r#"w:color="125599""#,
        r#"w:w="1420""#,
        r#"w:w="2280""#,
        r#"w:w="2920""#,
        r#"<w:jc w:val="right""#,
        r#"<w:vAlign w:val="center""#,
        r#"<w:gridSpan w:val="2""#,
        "<w:vMerge",
        "<w:p>",
    ] {
        let count = clean.matches(token).count();
        assert!(count > 0, "{token}");
        assert_eq!(full.matches(token).count(), count, "{token}");
        assert_eq!(xml_after.matches(token).count(), count, "{token}");
    }
    for (xml, linked) in [(&full, "SAMPLE_A"), (&clean, "Alice"), (&xml_after, "Drew")] {
        let before = xml.rsplit_once(linked).unwrap().0;
        let style = before.rsplit_once("<w:rPr>").unwrap().1;
        assert!(style.contains("<w:b") && !style.contains("</w:r>"));
    }
    let mut undo = edited.document.clone();
    undo.fields.clone_from(&issued.document.fields);
    save(&path, &edited, &undo).unwrap();
    let restored = od_format::read_od_file(&path).unwrap();
    assert_eq!(exported(&path, &restored), clean);
    assert_eq!(restored.doc_xml, issued.doc_xml);
}

#[tokio::test]
async fn a_cell_plan_needs_a_fixed_table_and_cannot_bind_a_separator_or_continuation() {
    let tmp = TempTestDir::new("form-cell-origins");
    let manager = TemplateStudioSessionManager::default();
    let req = word_form(tmp.path(), &manager).await;
    let base = print(&manager, &req).unwrap();
    let id = base.doc.blocks[0].id();
    let ops = permissions(id);
    let replay = |plan| print(&manager, &submit(&req, &base.base_hash, plan));
    for (row, col) in [(0, 2), (1, 1), (1, 2), (2, 2), (2, 3), (3, 0)] {
        let mut invalid = ops.clone();
        invalid[1]["occurrence"]["cell"] = json!({"row":row,"col":col});
        assert!(replay(invalid).is_err());
    }
    for (start, end, expected) in [
        (6, 7, "\n"),
        (0, 7, "Label:\n"),
        (7, 16, "\nSAMPLE_A"),
        (16, 17, "\n"),
        (8, 16, "Stale"),
        (8, 18, "SAMPLE_A\n"),
    ] {
        let mut invalid = ops.clone();
        invalid.as_array_mut().unwrap().pop();
        invalid[2]["occurrence"]["start"] = json!(start);
        invalid[2]["occurrence"]["end"] = json!(end);
        invalid[2]["expected"] = json!(expected);
        assert!(replay(invalid).is_err());
    }
    let mut unfixed = ops.clone();
    unfixed.as_array_mut().unwrap().remove(0);
    assert!(matches!(replay(unfixed), Err(e) if e.contains("固定表格")));
    let mut next = ops.as_array().unwrap().clone();
    let release = json!({"type":"setFixed","edge":"prefix","index":0,"id":id,"ids":[]});
    next.push(release.clone());
    assert!(replay(json!(next)).is_err());
    next.pop();
    for occurrence in [O1, O2, O3] {
        next.push(json!({"type":"unbind","index":0,"id":id,"occurrenceId":occurrence}));
    }
    next.push(release);
    let released = replay(json!(next)).unwrap();
    assert_eq!(released.doc.blocks, base.doc.blocks);
    assert!(released.protection.is_none() && released.form.is_none());
    assert_eq!(print(&manager, &req).unwrap().bytes, base.bytes);
}

#[tokio::test]
async fn a_valid_field_change_cannot_smuggle_a_grid_label_or_marker_edit() {
    let tmp = TempTestDir::new("form-cell-attacks");
    let dir = tmp.path();
    let path = dir.join("issued.od");
    let manager = TemplateStudioSessionManager::default();
    let req = word_form(dir, &manager).await;
    let base = print(&manager, &req).unwrap();
    let plan = permissions(base.doc.blocks[0].id());
    let entry = save_studio_request(dir, &manager, submit(&req, &base.base_hash, plan))
        .unwrap()
        .entry;
    create(dir, &path, &entry).unwrap();
    let disk = fs::read(&path).unwrap();
    let issued = od_format::read_od_file(&path).unwrap();
    let mut policy = issued
        .native_template
        .as_ref()
        .unwrap()
        .writing_policy
        .clone()
        .unwrap();
    policy.prefix_ids.clear();
    assert!(policy.validate_document(&issued.document).is_err());
    let reject = |edit: fn(&mut DocDocument)| {
        let mut next = issued.document.clone();
        next.fields
            .as_mut()
            .unwrap()
            .insert(SECOND.into(), "Valid".into());
        edit(&mut next);
        let mut original = issued.document.clone();
        assert!(project(&path, &issued, &mut [&mut original, &mut next]).is_err());
        assert_eq!(original.blocks, issued.document.blocks);
        assert!(save(&path, &issued, &next).is_err());
        assert_eq!(fs::read(&path).unwrap(), disk);
    };
    reject(|d| {
        d.fields
            .as_mut()
            .unwrap()
            .insert(FIRST.into(), "Two\tcells".into());
    });
    reject(|d| {
        d.fields
            .as_mut()
            .unwrap()
            .insert(SECOND.into(), "Two\nparagraphs".into());
    });
    reject(|d| {
        d.fields
            .as_mut()
            .unwrap()
            .insert("other".into(), "forged".into());
    });
    reject(|d| {
        let DocBlock::Table { col_widths, .. } = &mut d.blocks[0] else {
            panic!()
        };
        *col_widths = Some(vec![1., 1., 1.]);
    });
    reject(|d| {
        let DocBlock::Table {
            grid: Some(grid), ..
        } = &mut d.blocks[0]
        else {
            panic!()
        };
        grid.cells[0].row_span = None;
    });
    reject(|d| {
        let DocBlock::Table {
            rows,
            row_runs: Some(rich),
            ..
        } = &mut d.blocks[0]
        else {
            panic!()
        };
        rows[0][0] = "Changed".into();
        rich[0][0] = vec![TextRun::plain("Changed")];
    });
    reject(|d| {
        let DocBlock::Table {
            rows,
            row_runs: Some(rich),
            ..
        } = &mut d.blocks[0]
        else {
            panic!()
        };
        let cell = &mut rich.last_mut().unwrap()[1];
        let label = cell.iter_mut().find(|r| r.text.contains("Label:")).unwrap();
        label.text = label.text.replace("Label:", "Altered");
        rows.last_mut().unwrap()[1] = cell.iter().map(|r| r.text.as_str()).collect();
    });
    reject(|d| {
        let DocBlock::Table {
            rows,
            row_runs: Some(rich),
            ..
        } = &mut d.blocks[0]
        else {
            panic!()
        };
        // Move a typed marker into the final empty paragraph with the same
        // order, host, occurrence and cell. Only the fixed digest witnesses it.
        let cell = &mut rich.last_mut().unwrap()[1];
        let pos = cell
            .iter()
            .position(|r| r.field_ref.as_deref() == Some(O2))
            .unwrap();
        cell.swap(pos, pos + 1);
        rows.last_mut().unwrap()[1] = cell.iter().map(|r| r.text.as_str()).collect();
    });
    reject(|d| {
        let DocBlock::Table {
            rows,
            row_runs: Some(rich),
            ..
        } = &mut d.blocks[0]
        else {
            panic!()
        };
        let cell = &mut rich.last_mut().unwrap()[1];
        cell.push(TextRun::plain("\n"));
        rows.last_mut().unwrap()[1].push('\n');
    });
}
