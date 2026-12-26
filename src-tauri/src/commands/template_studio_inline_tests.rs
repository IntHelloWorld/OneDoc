use super::*;
use crate::models::OdPackagePayload;

#[path = "template_studio_form_cells_tests.rs"]
mod form_cells_tests;

const FIRST: &str = "f_0123456789abcdef0123456789abcdef";
const SECOND: &str = "f_0123456789abcdef0123456789abcdea";
const O1: &str = "o_00000000000000000000000000000001";
const O2: &str = "o_00000000000000000000000000000002";
const O3: &str = "o_00000000000000000000000000000003";

fn bind() -> Value {
    json!({"type":"bind","index":0,"id":"p","definition":{"key":FIRST,"label":"姓名"},
        "occurrence":{"key":FIRST,"occurrenceId":O1,"blockId":"p","start":2,"end":10},"expected":"SAMPLE_A"})
}

fn example() -> Vec<DocBlock> {
    vec![
        serde_json::from_value(json!({"id":"p","type":"paragraph","runs":[
            {"text":"致 "},{"text":"SAM","bold":true},{"text":"PLE_A","italic":true},{"text":" ，{{room}}"}]})).unwrap(),
        serde_json::from_value(json!({"id":"t","type":"table","grid":{},"headers":["姓名","地点"],
            "rows":[["SAMPLE_B","room"]]})).unwrap(),
        make_paragraph("b","签名：。"),
    ]
}

fn save(
    path: &Path,
    payload: &OdPackagePayload,
    doc: &DocDocument,
) -> Result<crate::models::OdSaveResult, String> {
    od_format::write_reviewed_od(
        path,
        doc,
        &payload.template_snapshot,
        &Default::default(),
        &OdWriteOptions {
            source_od_path: Some(path),
            ..Default::default()
        },
        OdTemplateDotxWrite::InheritExisting,
        Some(&payload.disk_revision),
    )
}

fn project(
    path: &Path,
    payload: &OdPackagePayload,
    docs: &mut [&mut DocDocument],
) -> Result<Vec<u8>, String> {
    let entry = payload.native_template.as_ref().unwrap();
    od_format::resolve_native_shell_for_export(
        None,
        docs,
        &payload.template_snapshot,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        None,
        Some(path),
    )
    .map(Option::unwrap)
}

fn no_proof(archive: &[u8]) {
    for (_, bytes) in parts(archive) {
        if bytes.starts_with(b"PK\x03\x04") {
            no_proof(&bytes);
        } else {
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains("SAMPLE_") && !text.contains("PLE_A"));
        }
    }
}

fn save_fixture(name: &str, path: &Path) {
    if let Some(dir) = std::env::var_os("ONEDOC_INLINE_FIXTURES") {
        let dir = Path::new(&dir).canonicalize().unwrap();
        assert!(
            dir.ends_with("workspace")
                && dir
                    .ancestors()
                    .nth(2)
                    .unwrap()
                    .ends_with(".agent-acceptance")
        );
        crate::common::fs_io::write_exclusive_new_file(&dir.join(name), &fs::read(path).unwrap())
            .unwrap();
    }
}

#[test]
fn fixed_and_independent_values_keep_proof_only_in_the_master() {
    let tmp = TempTestDir::new("inline-values");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let req = open(dir, &manager, example(), None);
    let baseline = print(&manager, &req).unwrap();
    let plan = json!([bind(),
        {"type":"bind","index":1,"id":"t","expected":"SAMPLE_B",
            "occurrence":{"key":FIRST,"occurrenceId":O2,"blockId":"t","cell":{"row":1,"col":0},"start":0,"end":8}},
        {"type":"bind","index":2,"id":"b","expected":"","definition":{"key":SECOND,"label":"姓名","initial":"独立"},
            "occurrence":{"key":SECOND,"occurrenceId":O3,"blockId":"b","start":3,"end":3}},
        {"type":"setFixed","edge":"prefix","index":1,"id":"t","ids":["p","t"]}]);
    let edited = submit(&req, &baseline.base_hash, plan);
    let preview = print(&manager, &edited).unwrap();
    assert_eq!(preview.doc.blocks, baseline.doc.blocks);
    assert_eq!(preview.form.as_ref().unwrap().definitions.len(), 2);
    let entry = save_studio_request(dir, &manager, edited).unwrap().entry;
    let reopened = open_library(dir, &manager, &entry);
    let read = print(&manager, &reopened).unwrap();
    assert_eq!(read.form, preview.form);
    assert_eq!(read.protection, preview.protection);
    assert_ne!(read.base_hash, baseline.base_hash);
    assert!(print(
        &manager,
        &submit(&reopened, &baseline.base_hash, json!([bind()]))
    )
    .is_err());

    let path = dir.join("issued.od");
    create(dir, &path, &entry).unwrap();
    save_fixture("both.od", &path);
    let original = od_format::read_od_file(&path).unwrap();
    let disk = fs::read(&path).unwrap();
    no_proof(&disk);
    assert_eq!(
        original.manifest.required_capabilities.as_ref().unwrap(),
        &["fixed-edges-v1", "inline-fields-v1"]
    );
    assert_eq!(
        original.document.fields.as_ref().unwrap(),
        &BTreeMap::from([(SECOND.into(), "独立".into())])
    );
    let mut filled = original.document.clone();
    filled
        .fields
        .as_mut()
        .unwrap()
        .insert(FIRST.into(), "长姓名".into());
    let mut modified = filled.clone();
    assert!(project(
        &path,
        &original,
        &mut [&mut original.document.clone(), &mut modified]
    )
    .unwrap_err()
    .contains("红线"));
    let DocBlock::Paragraph { runs, .. } = &mut modified.blocks[0] else {
        panic!()
    };
    runs[0].text.push('X');
    assert!(save(&path, &original, &modified).is_err());
    assert_eq!(fs::read(&path).unwrap(), disk);
    save(&path, &original, &filled).unwrap();
    let payload = od_format::read_od_file(&path).unwrap();
    let mut result = payload.document.clone();
    let shell = project(&path, &payload, &mut [&mut result]).unwrap();
    assert!(result.blocks.iter().all(|b| !b.has_field_refs()));
    let (bytes, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &result,
        &payload.template_snapshot,
        &shell,
        None,
        None,
        None,
        CompressionMethod::Deflated,
    )
    .unwrap();
    let entries = parts(&bytes);
    let xml = std::str::from_utf8(&entries["word/document.xml"]).unwrap();
    assert_eq!(xml.matches("长姓名").count(), 2);
    assert_eq!(xml.matches("独立").count(), 1);
    assert!(xml.contains("{{room}}") && xml.contains("签名") && xml.contains("room"));
    assert!(!xml.contains('\u{fffc}') && !xml.contains("SAMPLE_"));
}

#[test]
fn inline_only_writing_revision_tracks_values_as_separate_documents() {
    let tmp = TempTestDir::new("inline-redline");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let req = open(
        dir,
        &manager,
        vec![make_paragraph("p", "ToSAMPLE_A.")],
        None,
    );
    let hash = print(&manager, &req).unwrap().base_hash;
    let mut op = bind();
    op["definition"]["initial"] = json!("Alan");
    let entry = save_studio_request(dir, &manager, submit(&req, &hash, json!([op])))
        .unwrap()
        .entry;
    let path = dir.join("standalone.od");
    create(dir, &path, &entry).unwrap();
    save_fixture("inline.od", &path);
    let payload = od_format::read_od_file(&path).unwrap();
    assert_eq!(
        payload.manifest.required_capabilities.as_ref().unwrap(),
        &["inline-fields-v1"]
    );
    let mut before = payload.document.clone();
    let mut after = payload.document.clone();
    after
        .fields
        .as_mut()
        .unwrap()
        .insert(FIRST.into(), "Robin".into());
    let shell = project(&path, &payload, &mut [&mut before, &mut after]).unwrap();
    let output = dir.join("review.docx");
    crate::docx_patcher::export_docx_redline_with_shell(
        &before,
        &after,
        &payload.template_snapshot,
        &output.to_string_lossy(),
        None,
        Some(path.to_string_lossy().to_string()),
        Some(&shell),
        None,
    )
    .unwrap();
    let zip = parts(&fs::read(output).unwrap());
    let xml = std::str::from_utf8(&zip["word/document.xml"]).unwrap();
    assert!(
        xml.contains("Alan")
            && xml.contains("Robin")
            && xml.contains("w:delText")
            && xml.contains("w:ins")
    );
    assert!(!xml.contains('\u{fffc}') && !xml.contains("SAMPLE_A"));
    no_proof(&fs::read(path).unwrap());
}

#[test]
fn invalid_links_stale_proofs_and_silent_removals_are_rejected() {
    let tmp = TempTestDir::new("inline-review");
    let manager = TemplateStudioSessionManager::default();
    let req = open(tmp.path(), &manager, example(), None);
    let hash = print(&manager, &req).unwrap().base_hash;
    let replay = |ops| print(&manager, &submit(&req, &hash, ops));
    let mut wrong = bind();
    wrong["expected"] = json!("SAMPLE_B");
    assert!(replay(json!([wrong])).is_err());
    let mut later = bind();
    later["occurrence"]["occurrenceId"] = json!(O2);
    later.as_object_mut().unwrap().remove("definition");
    assert!(replay(json!([later])).is_err());
    let remove = json!({"type":"remove","index":0,"id":"p"});
    let unbind = json!({"type":"unbind","index":0,"id":"p","occurrenceId":O1});
    for op in [
        later,
        bind(),
        remove,
        json!({"type":"remove","index":0,"id":"p","unbindIds":[O2]}),
        json!({"type":"update","index":0,"id":"p","block":make_paragraph("p","replacement")}),
        json!({"type":"editField","index":0,"id":"p","occurrenceId":O1,
            "definition":{"key":SECOND,"label":"unrelated"}}),
        json!({"type":"unbind","index":2,"id":"b","occurrenceId":O1}),
    ] {
        assert!(replay(json!([bind(), op])).is_err());
    }
    let confirm = json!({"type":"remove","index":0,"id":"p","unbindIds":[O1]});
    let removed = replay(json!([bind(), confirm])).unwrap();
    assert!(removed.form.is_none());
    assert_eq!(removed.doc.blocks, example()[1..]);
    let changed = replay(
        json!([bind(),{"type":"editField","index":0,"id":"p","occurrenceId":O1,
        "definition":{"key":FIRST,"label":"新名称","initial":"init"}}]),
    )
    .unwrap();
    let d = changed.form.unwrap().definitions.remove(0);
    assert_eq!(d.label, "新名称");
    assert_eq!(d.initial.as_deref(), Some("init"));
    assert!(replay(json!([bind(), unbind])).unwrap().form.is_none());
    assert!(replay(json!([bind(), unbind, bind()])).is_err());
    let cell = json!({"type":"bind","index":1,"id":"t","expected":"SAMPLE_B",
        "occurrence":{"key":FIRST,"occurrenceId":O2,"blockId":"t","cell":{"row":1,"col":0},"start":0,"end":8}});
    for col in [0, 1] {
        let mut block = serde_json::to_value(&example()[1]).unwrap();
        block["rows"][0][col] = json!("replacement");
        let result =
            replay(json!([bind(),cell,{"type":"update","index":1,"id":"t","block":block}]));
        assert_eq!(result.is_ok(), col == 1);
    }
    assert!(print(&manager, &req).unwrap().form.is_none());
}

#[test]
fn malformed_master_geometry_and_definitions_fail_at_the_package_boundary() {
    let mut op = bind();
    let paragraph = make_paragraph("p", "🐾a\u{301}Z\tY");
    for (start, end, ok) in [
        (0, 2, true),
        (1, 2, false),
        (2, 3, false),
        (2, 4, true),
        (4, 4, true),
        (5, 7, false),
        (7, 8, false),
    ] {
        op["occurrence"]["start"] = json!(start);
        op["occurrence"]["end"] = json!(end);
        let graph: crate::models::StudioFieldForm = serde_json::from_value(json!({
            "definitions":[op["definition"]],"occurrences":[op["occurrence"]]}))
        .unwrap();
        assert_eq!(
            graph
                .validate(std::slice::from_ref(&paragraph), &[])
                .is_ok(),
            ok
        );
    }
    let mut form: crate::models::StudioFieldForm = serde_json::from_value(json!({
        "definitions":[bind()["definition"]],"occurrences":[bind()["occurrence"]]}))
    .unwrap();
    let bytes = package::encode(&writing_fixture(), example(), None, Some(form.clone())).unwrap();
    let mut tampered = parts(&bytes);
    let item = tampered.get_mut("customXml/item1.xml").unwrap();
    let xml = String::from_utf8(item.clone()).unwrap();
    *item = xml.replace(O1, "unknown").into_bytes();
    assert!(package::open(&pack(tampered)).is_err());
    assert!(form.validate(&example(), &[FIRST.into()]).is_err());
    let mut other = form.occurrences[0].clone();
    other.occurrence_id = O2.into();
    other.start = 10;
    other.end = 10;
    form.occurrences.push(other);
    assert!(form.validate(&example(), &[]).is_err());
    form.occurrences[1].end = 11;
    form.validate(&example(), &[]).unwrap();
    for name in ["", " leading", "line\nbreak", &"🐾".repeat(41)] {
        form.definitions[0].label = name.into();
        assert!(form.validate(&example(), &[]).is_err());
    }
    form.definitions[0].label = "姓名".into();
    form.definitions[0].initial = Some("🐾".repeat(2049));
    assert!(form.validate(&example(), &[]).is_err());
    form.definitions[0].initial = None;
    form.occurrences.truncate(1);
    let occ = &mut form.occurrences[0];
    occ.start = 0;
    occ.end = 0;
    occ.cell = Some(crate::models::StudioFieldCell { row: 0, col: 1 });
    let grid = serde_json::from_value(
        json!({"id":"p","type":"table","headers":[],"rows":[["A",""]],
        "grid":{"cells":[{"row":0,"col":0,"colSpan":2}]}}),
    )
    .unwrap();
    assert!(form.validate(std::slice::from_ref(&grid), &[]).is_err());
    form.occurrences[0].cell.as_mut().unwrap().col = 0;
    form.validate(&[grid], &[]).unwrap();
}

#[test]
fn dense_unordered_spans_use_one_host_and_stop_at_the_limit() {
    let mut graph: crate::models::StudioFieldForm = serde_json::from_value(json!({
        "definitions":[bind()["definition"]],"occurrences":[bind()["occurrence"]]}))
    .unwrap();
    let block = make_paragraph("p", &"x".repeat(1_000_000));
    graph.occurrences = (0..1024)
        .rev()
        .map(|i| crate::models::StudioFieldOccurrence {
            occurrence_id: format!("o_{i:032x}"),
            key: FIRST.into(),
            block_id: "p".into(),
            cell: None,
            start: 998_976 + i,
            end: 998_977 + i,
        })
        .collect();
    graph.validate(std::slice::from_ref(&block), &[]).unwrap();
    let mut extra = graph.occurrences.last().unwrap().clone();
    extra.start -= 1;
    extra.end -= 1;
    extra.occurrence_id = format!("o_{:032x}", 1024);
    graph.occurrences.push(extra);
    assert!(graph.validate(&[block], &[]).is_err());
}

#[test]
fn standalone_inline_fields_require_a_continuous_writable_body() {
    let mut blocks = example();
    blocks.push(serde_json::from_value(json!({"type":"section_break","id":"section"})).unwrap());
    let graph = serde_json::from_value(json!({
        "definitions":[bind()["definition"]],"occurrences":[bind()["occurrence"]]}))
    .unwrap();
    assert!(
        package::encode(&writing_fixture(), blocks, None, Some(graph))
            .unwrap_err()
            .contains("分节符")
    );
}
