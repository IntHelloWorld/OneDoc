use super::*;
use crate::models::RepeatInstance;

async fn form(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
    totals: bool,
) -> (StudioTemplateSaveRequest, String, Value) {
    let footer = if totals {
        r#"<w:tr><w:trPr><w:trHeight w:val="680" w:hRule="exact"/></w:trPr>
          <w:tc><w:tcPr><w:gridSpan w:val="3"/></w:tcPr><w:p><w:r><w:t>Subtotal</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Protected</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:trPr><w:trHeight w:val="720" w:hRule="exact"/></w:trPr>
          <w:tc><w:tcPr><w:gridSpan w:val="3"/></w:tcPr><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Protected</w:t></w:r></w:p></w:tc></w:tr>"#
    } else {
        r#"<w:tr><w:trPr><w:trHeight w:val="720" w:hRule="exact"/></w:trPr>
          <w:tc><w:tcPr><w:gridSpan w:val="4"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Summary</w:t></w:r></w:p></w:tc></w:tr>"#
    };
    let source = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="1510"/><w:gridCol w:w="1700"/><w:gridCol w:w="2020"/><w:gridCol w:w="2100"/></w:tblGrid>
    <w:tr><w:trPr><w:tblHeader/></w:trPr>
      <w:tc><w:p><w:r><w:t>Locked</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Role</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr><w:trPr><w:trHeight w:val="460" w:hRule="atLeast"/></w:trPr>
      <w:tc><w:p><w:r><w:t>Fixed label</w:t></w:r></w:p></w:tc>
      <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcBorders><w:bottom w:val="single" w:sz="12" w:color="123456"/></w:tcBorders></w:tcPr>
        <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>SAMPLE_A</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Label:</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>SAMPLE_B</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="4"/></w:tcPr><w:p><w:r><w:t>Last fixed data</w:t></w:r></w:p></w:tc></w:tr>
    {footer}</w:tbl><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#
    );
    let req = open_word_form(dir, manager, &source).await;
    let base = print(manager, &req).unwrap();
    let id = base.doc.blocks[0].id();
    let plan = json!([
        {"type":"setFixed","edge":"prefix","index":0,"id":id,"ids":[id]},
        {"type":"bind","index":0,"id":id,"expected":"SAMPLE_B",
            "definition":{"key":SECOND,"label":"Value"},
            "occurrence":{"key":SECOND,"occurrenceId":O2,"blockId":id,"cell":{"row":1,"col":3},"start":8,"end":16}},
        {"type":"bind","index":0,"id":id,"expected":"SAMPLE_A",
            "definition":{"key":FIRST,"label":"Value","initial":"Default"},
            "occurrence":{"key":FIRST,"occurrenceId":O1,"blockId":id,"cell":{"row":1,"col":1},"start":0,"end":8}},
        {"type":"setRepeatRow","index":0,"id":id,"patternRow":1,"beforeRow":3,"occurrenceIds":[O1,O2]}
    ]);
    (req, base.base_hash, plan)
}

fn instances(doc: &mut DocDocument) -> &mut Vec<RepeatInstance> {
    let DocBlock::Table {
        grid: Some(grid), ..
    } = &mut doc.blocks[0]
    else {
        panic!()
    };
    &mut grid.repeat_rows
}

fn row(n: usize) -> RepeatInstance {
    RepeatInstance {
        id: format!("r_{n:032x}"),
        values: BTreeMap::new(),
    }
}

fn physical_rows(xml: &str) -> Vec<&str> {
    xml.split("<w:tr>")
        .skip(1)
        .map(|s| s.split_once("</w:tr>").unwrap().0)
        .collect()
}

#[tokio::test]
async fn detached_rows_copy_the_pattern_before_a_merged_summary_or_both_totals() {
    for totals in [false, true] {
        let tmp = TempTestDir::new("repeat-form");
        let dir = tmp.path();
        let manager = TemplateStudioSessionManager::default();
        let (req, hash, plan) = form(dir, &manager, totals).await;
        let request = submit(&req, &hash, plan);
        let before = print(&manager, &request).unwrap();
        let complete = xml(&proof(&manager, &request, Complete).unwrap().bytes);
        let clean =
            xml(&strip_od_bookmarks(&proof(&manager, &request, Starting).unwrap().bytes).unwrap());
        assert!(complete.contains("SAMPLE_A") && complete.contains("SAMPLE_B"));
        assert!(clean.contains("Default") && !clean.contains("SAMPLE_"));
        let entry = save_studio_request(dir, &manager, request).unwrap().entry;
        let published = dir.join(format!("{}.dotx", entry.id));
        let pinned = fs::read(&published).unwrap();
        let reopened = open_library(dir, &manager, &entry);
        let stable = print(&manager, &reopened).unwrap();
        assert_eq!(stable.form, before.form);
        assert_eq!(stable.doc.blocks, before.doc.blocks);
        let path = dir.join("data.od");
        create(dir, &path, &entry).unwrap();
        let original = od_format::read_od_file(&path).unwrap();
        assert_eq!(
            original.manifest.required_capabilities.as_ref().unwrap(),
            &["fixed-edges-v1", "inline-fields-v1", "repeat-rows-v1"]
        );
        assert_eq!(exported(&path, &original), clean);
        assert_eq!(fs::read(&published).unwrap(), pinned);
        fs::remove_file(published).unwrap();
        let mut doc = original.document.clone();
        doc.fields
            .as_mut()
            .unwrap()
            .insert(FIRST.into(), "Entered".into());
        instances(&mut doc).extend((1..=64).map(row));
        for (i, instance) in instances(&mut doc).iter_mut().enumerate().skip(1) {
            instance.values.insert(FIRST.into(), format!("item-{i}<&"));
            instance
                .values
                .insert(SECOND.into(), format!("amount-{i}'\""));
        }
        save(&path, &original, &doc).unwrap();
        let edited = od_format::read_od_file(&path).unwrap();
        assert_eq!(edited.document.blocks[0], doc.blocks[0]);
        assert!(edited.doc_xml.contains("data-repeat-rows="));
        assert!(!edited.doc_xml.contains("SAMPLE_"));
        assert_eq!(edited.doc_xml.matches("<od-ref ").count(), 2);
        let printed = exported(&path, &edited);
        let orig_rows = physical_rows(&clean);
        let filled = physical_rows(&printed);
        assert_eq!(filled.len(), orig_rows.len() + 64);
        assert_eq!(filled[0], orig_rows[0]);
        assert!(filled[0].contains("<w:tblHeader"));
        assert!(filled[1].contains("Entered"));
        assert_eq!(filled[2], orig_rows[2]);
        assert_eq!(filled[67..], orig_rows[3..]);
        assert!(filled.last().unwrap().contains(r#"w:val="720""#));
        assert!(filled.last().unwrap().contains(r#"w:val="center""#));
        for (i, printed) in filled[3..67].iter().enumerate() {
            for token in [
                "Fixed label",
                "Label:",
                r#"w:val="460""#,
                r#"w:color="123456""#,
                r#"<w:jc w:val="right""#,
                r#"<w:gridSpan w:val="2""#,
                r#"w:w="3720""#,
            ] {
                assert!(printed.contains(token), "{token}");
            }
            assert!(
                !printed.contains("Entered")
                    && !printed.contains("Default")
                    && !printed.contains("SAMPLE_")
            );
            if i == 0 {
                assert!(!printed.contains("item-") && !printed.contains("amount-"));
            } else {
                assert!(printed.contains(&format!("item-{i}&lt;&amp;")));
                assert!(printed.contains(&format!("amount-{i}")));
            }
        }
        let mut undo = edited.document.clone();
        instances(&mut undo).truncate(7);
        save(&path, &edited, &undo).unwrap();
        let restored = od_format::read_od_file(&path).unwrap();
        assert_eq!(instances(&mut restored.document.clone()).len(), 7);
        save(&path, &restored, &doc).unwrap();
        let redone = od_format::read_od_file(&path).unwrap();
        assert_eq!(exported(&path, &redone), printed);
        assert_eq!(redone.doc_xml, edited.doc_xml);
        no_proof(&fs::read(&path).unwrap());
    }
}

#[tokio::test]
async fn changing_the_insert_point_requires_current_complete_field_evidence() {
    let tmp = TempTestDir::new("repeat-targets");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let (req, hash, plan) = form(dir, &manager, true).await;
    let replay = |ops| print(&manager, &submit(&req, &hash, ops));
    let id = plan[3]["id"].as_str().unwrap();
    for (prop, value) in [
        ("index", json!(1)),
        ("id", json!("old")),
        ("patternRow", json!(0)),
        ("patternRow", json!(2)),
        ("patternRow", json!(3)),
        ("beforeRow", json!(1)),
        ("beforeRow", json!(6)),
        ("beforeRow", json!(0)),
        ("occurrenceIds", json!([])),
        ("occurrenceIds", json!([O1])),
        ("occurrenceIds", json!([O1, O1])),
        ("occurrenceIds", json!([O2, O1])),
        ("occurrenceIds", json!([O1, O3])),
    ] {
        let mut bad = plan.clone();
        bad[3][prop] = value;
        assert!(replay(bad).is_err(), "{prop}");
    }
    let mut unlocked = plan.clone();
    unlocked.as_array_mut().unwrap().remove(0);
    assert!(replay(unlocked).is_err());
    let mut ops = plan.as_array().unwrap().clone();
    for bad in [
        json!({"type":"setFixed","edge":"prefix","index":0,"id":id,"ids":[]}),
        json!({"type":"unbind","index":0,"id":id,"occurrenceId":O1}),
        json!({"type":"remove","index":0,"id":id,"unbindIds":[O2,O1]}),
        json!({"type":"setExamples","action":"mark","index":0,"id":id,"ids":[id],"unlockIds":[id],"unbindIds":[O2,O1]}),
        json!({"type":"bind","index":0,"id":id,"expected":"",
            "occurrence":{"key":FIRST,"occurrenceId":O3,"blockId":id,"cell":{"row":1,"col":0},"start":0,"end":0}}),
    ] {
        ops.push(bad);
        assert!(replay(json!(ops)).is_err());
        ops.pop();
    }
    let mut moved = plan[3].clone();
    moved["beforeRow"] = json!(2);
    ops.push(moved);
    let current = replay(json!(ops)).unwrap().form.unwrap();
    assert_eq!(current.repeat_rows.len(), 1);
    assert_eq!(current.repeat_rows[0].before_row, 2);
    ops.push(json!({"type":"clearRepeatRow","index":0,"id":id}));
    let cleared = replay(json!(ops)).unwrap().form.unwrap();
    assert!(cleared.repeat_rows.is_empty());
    assert_eq!(cleared.occurrences, current.occurrences);
    assert!(serde_json::to_value(cleared)
        .unwrap()
        .get("repeatRows")
        .is_none());
    assert!(print(&manager, &req).unwrap().form.is_none());
}

#[test]
fn no_vertical_merge_can_touch_the_pattern_or_cross_the_insertion_boundary() {
    let tmp = TempTestDir::new("repeat-merges");
    let manager = TemplateStudioSessionManager::default();
    let table = serde_json::from_value(json!({"type":"table","id":"t","headers":["A","B"],
        "rows":[["",""],["merged",""],["",""],["footer",""]],
        "grid":{"cells":[{"row":2,"col":0,"rowSpan":2}]}}))
    .unwrap();
    let req = open(
        tmp.path(),
        &manager,
        vec![table, make_paragraph("b", "Body")],
        None,
    );
    let hash = print(&manager, &req).unwrap().base_hash;
    for (pattern, before, allowed) in [
        (1, 2, true),
        (1, 3, false),
        (1, 4, true),
        (2, 4, false),
        (3, 4, false),
    ] {
        let draft = submit(
            &req,
            &hash,
            json!([
                {"type":"setFixed","edge":"prefix","index":0,"id":"t","ids":["t"]},
                {"type":"bind","index":0,"id":"t","expected":"","definition":{"key":FIRST,"label":"Value"},
                    "occurrence":{"key":FIRST,"occurrenceId":O1,"blockId":"t","cell":{"row":pattern,"col":1},"start":0,"end":0}},
                {"type":"setRepeatRow","index":0,"id":"t","patternRow":pattern,"beforeRow":before,"occurrenceIds":[O1]}
            ]),
        );
        assert_eq!(
            print(&manager, &draft).is_ok(),
            allowed,
            "{pattern} {before}"
        );
    }
}

#[tokio::test]
async fn repeat_policy_rejects_reordering_unknown_values_and_footer_edits_atomically() {
    let tmp = TempTestDir::new("repeat-attacks");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let (req, hash, plan) = form(dir, &manager, true).await;
    let entry = save_studio_request(dir, &manager, submit(&req, &hash, plan))
        .unwrap()
        .entry;
    let path = dir.join("locked.od");
    create(dir, &path, &entry).unwrap();
    let original = od_format::read_od_file(&path).unwrap();
    let mut doc = original.document.clone();
    instances(&mut doc).extend((1..=3).map(row));
    save(&path, &original, &doc).unwrap();
    let baseline = od_format::read_od_file(&path).unwrap();
    let bytes = fs::read(&path).unwrap();
    let reject = |change: fn(&mut DocDocument)| {
        let mut bad = baseline.document.clone();
        instances(&mut bad)[0]
            .values
            .insert(FIRST.into(), "would change".into());
        change(&mut bad);
        let mut old = baseline.document.clone();
        assert!(project(&path, &baseline, &mut [&mut old, &mut bad]).is_err());
        assert_eq!(old.blocks, baseline.document.blocks);
        assert!(save(&path, &baseline, &bad).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    };
    reject(|d| instances(d).swap(0, 2));
    reject(|d| instances(d).insert(1, row(42)));
    reject(|d| instances(d)[1] = row(42)); // Retains an old ID after the first mismatch.
    reject(|d| instances(d).push(row(1)));
    reject(|d| instances(d)[1].id = "r_malformed".into());
    reject(|d| {
        instances(d).remove(1);
    });
    reject(|d| {
        instances(d)[1].values.insert(FIRST.into(), "a\tb".into());
    });
    reject(|d| {
        instances(d)[1].values.insert(SECOND.into(), "".into());
    });
    reject(|d| {
        instances(d)[1]
            .values
            .insert(SECOND.into(), "📝".repeat(2049));
    });
    reject(|d| {
        instances(d)[1].values.insert(
            "f_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
            "foreign".into(),
        );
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
        rows.last_mut().unwrap()[0] = "New total".into();
        rich.last_mut().unwrap()[0] = vec![TextRun::plain("New total")];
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
        rows.push(vec![String::new(); 4]);
        rich.push(vec![vec![]; 4]);
    });
    reject(|d| instances(d).extend((4..=4096).map(row)));
    reject(|d| {
        instances(d).extend((4..=760).map(|i| {
            let mut added = row(i);
            added.values.insert(FIRST.into(), "长".repeat(4096));
            added
        }));
    });
    let mut without = baseline
        .native_template
        .as_ref()
        .unwrap()
        .writing_policy
        .clone()
        .unwrap();
    without.form.as_mut().unwrap().repeat_rows.clear();
    assert!(without.validate_document(&baseline.document).is_err());
    let mut parts = parts(&bytes);
    // Guard the XML-only recovery path independently of undo/redo through
    // the structured editor. Only the checked, unchanged row state may pass.
    let recovery = |xml: &str| {
        let table = format!("<table id=\"{}\"", baseline.document.blocks[0].id());
        let with_ids = xml.replacen("<table", &table, 1);
        od_format::with_recovery_guard(
            &path,
            &baseline.document.id,
            Some(&baseline.disk_revision),
            &with_ids,
            || Ok(()),
        )
    };
    recovery(&baseline.doc_xml).unwrap();
    assert!(recovery(&original.doc_xml).is_err());
    let mut truncated = baseline.document.clone();
    instances(&mut truncated).pop();
    let stale = od_format::document_to_od_xml(&truncated.blocks, truncated.fields.as_ref());
    assert!(recovery(&stale).is_err());
    let mut switched = parts.clone();
    switched.insert("doc.xml".into(), stale.into_bytes());
    let damaged = dir.join("truncated.od");
    fs::write(&damaged, pack(switched)).unwrap();
    assert!(od_format::read_od_file(&damaged).is_err());
    let mut manifest: Value = serde_json::from_slice(&parts["manifest.json"]).unwrap();
    let digest = manifest
        .as_object_mut()
        .unwrap()
        .remove("repeatRowsHash")
        .unwrap();
    assert_eq!(digest.as_str().unwrap().len(), 64);
    let mut missing = parts.clone();
    missing.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    fs::write(&damaged, pack(missing)).unwrap();
    assert!(od_format::read_od_file(&damaged).is_err());
    manifest["repeatRowsHash"] = digest;
    manifest["requiredCapabilities"] = json!(["fixed-edges-v1", "inline-fields-v1"]);
    parts.insert(
        "manifest.json".into(),
        serde_json::to_vec(&manifest).unwrap(),
    );
    let downgraded = dir.join("downgraded.od");
    fs::write(&downgraded, pack(parts)).unwrap();
    assert!(od_format::read_od_file(&downgraded).is_err());

    // Undo two appends and branch with fresh rows before the next save.
    let mut branch = baseline.document.clone();
    instances(&mut branch).truncate(1);
    instances(&mut branch).extend([row(42), row(43)]);
    let xml = od_format::document_to_od_xml(&branch.blocks, branch.fields.as_ref());
    assert!(recovery(&xml).is_err());
    project(&path, &baseline, &mut [&mut branch.clone()]).unwrap();
    save(&path, &baseline, &branch).unwrap();
    assert_eq!(
        od_format::read_od_file(&path).unwrap().document.blocks,
        branch.blocks
    );
}

#[test]
fn repeat_rows_require_a_canonical_authorized_host_on_every_path() {
    let tmp = TempTestDir::new("repeat-legacy");
    let id = row(1).id;
    let key = FIRST;
    for wire in [
        json!(null),
        json!([]),
        json!([[id, {}]]),
        json!([{"id":id}]),
        json!([{"id":id,"values":{},"foreign":true}]),
        json!([{"id":id,"values":{key:""}}]),
        json!([{"id":id,"values":{}},{"id":id,"values":{}}]),
    ] {
        assert!(
            serde_json::from_value::<crate::models::TableGrid>(json!({"repeatRows":wire})).is_err()
        );
    }
    assert!(
        serde_json::from_value::<crate::models::TableGrid>(json!({"sourceRows":[1,[0]]})).is_err()
    );
    let metadata = serde_json::to_string(&vec![row(1)]).unwrap();
    let attr = crate::common::xml::escape_xml_attr(&metadata);
    for markup in [
        format!(r#"<p data-repeat-rows="{attr}">X</p>"#),
        format!(r#"<table data-repeat-rows="{attr}"><tr><td>A</td></tr></table>"#),
        format!(
            r#"<table data-grid="true" data-repeat-rows=" {attr}"><tr><td>A</td></tr></table>"#
        ),
        format!(
            r#"<table data-grid="true" data-repeat-rows="{attr}" data-repeat-rows="{attr}"><tr><td>A</td></tr></table>"#
        ),
        r#"<table data-grid="true" data-repeat-rows="[]"><tr><td>A</td></tr></table>"#.into(),
    ] {
        assert!(od_format::od_xml_to_document(&format!("<od-doc>{markup}</od-doc>")).is_err());
    }
    let style = preset_modern_report();
    let doc:DocDocument = serde_json::from_value(json!({
        "id":"doc","title":"Legacy","styleProfileId":style.id,"updatedAt":"now",
        "blocks":[{"id":"t","type":"table","headers":["H"],"rows":[["A"]],"grid":{"repeatRows":[row(1)]}}]
    })).unwrap();
    let forged = tmp.path().join("forged.od");
    assert!(od_format::write_od_file(&forged, &doc, &style, &BTreeMap::new(), None).is_err());
    assert!(!forged.exists());
    assert!(package::encode(&writing_fixture(), doc.blocks.clone(), None, None).is_err());
    assert!(crate::docx_compiler::compile_docx_with_ledger(&doc, &style, None, None).is_err());
}
