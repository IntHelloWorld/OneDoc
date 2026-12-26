use super::*;
use crate::common::crypto::sha256_hex;
use crate::models::DoubleNumberingReport;

const KEY: &str = "f_0123456789abcdef0123456789abcdef";
const AT: &str = "o_00000000000000000000000000000001";
const OTHER: &str = "o_00000000000000000000000000000002";

fn picture(value: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut writer = png::Encoder::new(&mut bytes, 2, 2).write_header().unwrap();
    writer.write_image_data(&[value; 4]).unwrap();
    writer.finish().unwrap();
    bytes
}

fn content() -> Vec<DocBlock> {
    let shared = asset_bytes_to_data_uri("x.png", &picture(11));
    let private = asset_bytes_to_data_uri("z.png", &picture(227));
    serde_json::from_value(json!([
        {"type":"paragraph","id":"cover","runs":[{"text":"Cover"}]},
        {"type":"toc","id":"contents","maxLevel":3},
        {"type":"heading","id":"live","level":1,"text":"Live chapter"},
        {"type":"heading","id":"h","level":2,"text":"PRIVATE_TITLE"},
        {"type":"paragraph","id":"p","runs":[{"text":"PRIVATE_NAME","italic":true}]},
        {"type":"image","id":"i","src":private,"alt":"PRIVATE_ALT","widthMm":42},
        {"type":"paragraph","id":"c","runs":[{"text":"PRIVATE_CAPTION"}]},
        {"type":"table","id":"t","headers":["Item","Amount"],"rows":[["PRIVATE_VALUE","1"]],
            "rowRuns":[[[{"text":"PRIVATE_VALUE","bold":true}],[{"text":"1"}]]],"grid":{}},
        {"type":"image","id":"s","src":shared},
        {"type":"image","id":"j","src":shared},
        {"type":"paragraph","id":"last","runs":[{"text":"PRIVATE_LIVE_PROOF"}]}
    ]))
    .unwrap()
}

fn change(action: &str, index: usize, ids: &[&str]) -> Value {
    json!({"type":"setExamples","action":action,"index":index,"id":ids[0],"ids":ids,
        "unbindIds":[],"unlockIds":[]})
}

fn plan() -> Value {
    let mut mark = change("mark", 3, &["h", "p", "i", "c", "t", "s"]);
    mark["unbindIds"] = json!([AT]);
    json!([
        {"type":"setFixed","edge":"prefix","index":0,"id":"cover","ids":["cover"]},
        {"type":"bind","index":4,"id":"p","definition":{"key":KEY,"label":"Name","initial":"PRIVATE_INITIAL"},
            "occurrence":{"key":KEY,"occurrenceId":AT,"blockId":"p","start":0,"end":12},"expected":"PRIVATE_NAME"},
        {"type":"bind","index":10,"id":"last",
            "occurrence":{"key":KEY,"occurrenceId":OTHER,"blockId":"last","start":0,"end":18},"expected":"PRIVATE_LIVE_PROOF"},
        mark
    ])
}

fn assert_clean(bytes: &[u8]) {
    let private = picture(227);
    let hash = sha256_hex(&private);
    for (name, data) in parts(bytes) {
        assert!(!name.contains(&hash[..16]));
        if data.starts_with(b"PK\x03\x04") {
            assert_clean(&data);
        } else {
            assert_ne!(data, private, "{name}");
            let text = String::from_utf8_lossy(&data);
            for term in ["PRIVATE_", "exampleIds", "ordinaryBlocks", &hash[..16]] {
                assert!(!text.contains(term), "{name} retained {term}");
            }
        }
    }
}

#[test]
fn detached_document_and_compiled_output_have_only_live_hosts_and_shared_image() {
    let tmp = TempTestDir::new("example-projection");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let req = open(dir, &manager, content(), None);
    let baseline = print(&manager, &req).unwrap();
    let edited = submit(&req, &baseline.base_hash, plan());
    let entry = save_studio_request(dir, &manager, edited).unwrap().entry;
    assert_eq!(entry.example_count, Some(6));
    let library = dir.join(format!("{}.dotx", entry.id));
    let before = fs::read(&library).unwrap();
    let reopened = open_library(dir, &manager, &entry);
    let starting = proof(&manager, &reopened, crate::models::StudioPageMode::Starting).unwrap();
    assert_clean(&starting.bytes);
    assert_eq!(starting.doc.blocks.len(), 5);
    assert!(parts(&starting.bytes).values().any(|v| v == &picture(11)));
    assert!(
        starting.form.is_none() && starting.protection.is_none() && starting.example_ids.is_empty()
    );
    let complete = proof(&manager, &reopened, crate::models::StudioPageMode::Complete).unwrap();
    assert!(
        complete.form.is_none() && complete.protection.is_none() && complete.example_ids.is_empty()
    );
    assert_eq!(complete.doc.blocks, baseline.doc.blocks);
    let proof = print(&manager, &reopened).unwrap();
    assert_eq!(proof.doc.blocks, baseline.doc.blocks);
    assert_eq!(proof.example_ids, ["h", "p", "i", "c", "t", "s"]);
    let graph = proof.form.unwrap();
    assert_eq!(graph.occurrences.len(), 1);
    assert_eq!(graph.definitions[0].initial, None);
    let printed = parts(&proof.bytes);
    assert_eq!(parts(&complete.bytes), printed);
    let xml = String::from_utf8_lossy(&printed["word/document.xml"]);
    for value in [
        "PRIVATE_TITLE",
        "PRIVATE_NAME",
        "PRIVATE_VALUE",
        "PRIVATE_CAPTION",
        "PRIVATE_LIVE_PROOF",
    ] {
        assert!(xml.contains(value), "{value}");
    }
    assert!(printed.values().any(|v| v == &picture(227)));
    let path = dir.join("issued.od");
    let created = create(dir, &path, &entry).unwrap();
    assert_eq!(created.assets.len(), 1);
    assert_eq!(created.document.blocks.len(), 5);
    assert!(!serde_json::to_string(&created)
        .unwrap()
        .contains("PRIVATE_"));
    assert!(created.writing_template.unwrap().example_count.is_none());
    assert_eq!(fs::read(&library).unwrap(), before);
    fs::remove_file(&library).unwrap();
    assert_clean(&fs::read(&path).unwrap());
    let payload = od_format::read_od_file(&path).unwrap();
    let mut doc = payload.document.clone();
    let live = payload.native_template.unwrap();
    let assets = od_format::load_od_assets_map(&path).unwrap();
    assert_eq!(assets.values().next().unwrap(), &picture(11));
    let shell = od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut doc],
        &payload.template_snapshot,
        Some(&live.id),
        Some(&live.shell_hash),
        live.template_revision.as_deref(),
        None,
        Some(&path),
    )
    .unwrap()
    .unwrap();
    let (export, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &doc,
        &payload.template_snapshot,
        &shell,
        None,
        None,
        Some(&assets),
        CompressionMethod::Deflated,
    )
    .unwrap();
    assert_clean(&export);
    assert!(String::from_utf8_lossy(&parts(&export)["word/document.xml"]).contains("Live chapter"));
}

#[test]
fn reviewed_changes_are_atomic_and_neutral_substitution_removes_private_assets() {
    let tmp = TempTestDir::new("example-replay");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let req = open(dir, &manager, content(), None);
    let hash = print(&manager, &req).unwrap().base_hash;
    let replay = |ops| print(&manager, &submit(&req, &hash, ops));
    for (key, value) in [
        ("unbindIds", json!([])),
        ("unlockIds", json!(["cover"])),
        ("id", json!("live")),
        ("ids", json!(["h", "i"])),
    ] {
        let mut invalid = plan();
        invalid[3][key] = value;
        assert!(replay(invalid).is_err());
    }
    let mut op = plan();
    op.as_array_mut()
        .unwrap()
        .push(json!({"type":"update","index":3,"id":"h",
        "block":{"type":"heading","id":"h","level":2,"text":"PRIVATE_EDITED"}}));
    assert!(
        matches!(&replay(op.clone()).unwrap().doc.blocks[3], DocBlock::Heading { text, .. } if text == "PRIVATE_EDITED")
    );
    let mut restore = op.clone();
    restore
        .as_array_mut()
        .unwrap()
        .push(change("restore", 3, &["h", "p"]));
    assert_eq!(replay(restore).unwrap().example_ids, ["i", "c", "t", "s"]);
    let mut remove = op.clone();
    remove
        .as_array_mut()
        .unwrap()
        .push(change("remove", 3, &["h", "p", "i", "c", "t", "s"]));
    let removed = replay(remove).unwrap();
    assert!(removed.example_ids.is_empty());
    assert_eq!(removed.doc.blocks.len(), 5);
    op.as_array_mut()
        .unwrap()
        .push(change("neutral", 3, &["h", "p", "i", "c", "t", "s"]));
    let shared = save_studio_request(dir, &manager, submit(&req, &hash, op))
        .unwrap()
        .entry;
    let bytes = fs::read(dir.join(format!("{}.dotx", shared.id))).unwrap();
    let projected = package::open(&bytes).unwrap();
    assert_eq!(projected.example_ids.len(), 6);
    let sample = serde_json::to_string(&projected.blocks[3..9]).unwrap();
    assert!(sample.contains("图 1") && sample.contains("示例标题"));
    assert!(!sample.contains("PRIVATE_"));
    for (key, bytes) in parts(&bytes) {
        assert_ne!(bytes, picture(227));
        assert!(!key.contains(&sha256_hex(&picture(227))));
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("PRIVATE_INITIAL") && !text.contains("PRIVATE_EDITED"));
    }
}

#[test]
fn fixed_conflict_requires_exact_review_and_a_sample_only_middle_keeps_its_style() {
    let tmp = TempTestDir::new("example-start");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(json!([
        {"type":"paragraph","id":"first","runs":[{"text":"First"}]},
        {"type":"heading","id":"chapter","level":2,"text":"PRIVATE_CHAPTER"},
        {"type":"paragraph","id":"body","indent":false,"align":"right","runs":[{"text":"PRIVATE_BODY"}]},
        {"type":"paragraph","id":"sign","runs":[{"text":"Last"}]}
    ])).unwrap();
    let req = open(
        dir,
        &manager,
        blocks,
        Some(Protection {
            prefix_ids: vec!["first".into(), "chapter".into()],
            suffix_ids: vec!["sign".into()],
            editable_field_keys: vec![],
        }),
    );
    let hash = print(&manager, &req).unwrap().base_hash;
    let mut op = change("mark", 1, &["chapter", "body"]);
    assert!(print(&manager, &submit(&req, &hash, json!([op]))).is_err());
    op["unlockIds"] = json!(["chapter"]);
    let entry = save_studio_request(dir, &manager, submit(&req, &hash, json!([op])))
        .unwrap()
        .entry;
    let path = dir.join("empty.od");
    create(dir, &path, &entry).unwrap();
    assert_clean(&fs::read(&path).unwrap());
    let payload = od_format::read_od_file(&path).unwrap();
    assert_eq!(payload.document.blocks.len(), 3);
    assert!(matches!(&payload.document.blocks[1], DocBlock::Paragraph {
        indent:Some(false), align:Some(align), runs, ..
    } if align == "right" && runs.iter().all(|r| r.text.is_empty())));
    let policy = payload.native_template.unwrap().writing_policy.unwrap();
    assert_eq!(policy.prefix_ids, [payload.document.blocks[0].id()]);
    assert_eq!(policy.suffix_ids, [payload.document.blocks[2].id()]);
}

#[test]
fn private_numbering_samples_and_invalid_example_references_do_not_escape() {
    let mut profile = preset_modern_report();
    profile.id = "tpl-neutral".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let report: DoubleNumberingReport = serde_json::from_value(json!({
        "recommendedChoice":"native","summary":"PRIVATE_DIAGNOSTICS",
        "sampleExpectedHeading":"PRIVATE_SAMPLED","sampleActualCombinedPreview":"PRIVATE_COMPARE",
        "hasNativeHeadingNumbering":true,"affectedRoles":[{
            "role":"heading1","styleId":"a","styleName":"A","expectedHeading":"PRIVATE_EXPECTED",
            "actualCombinedPreview":"PRIVATE_ACTUAL","sampleFormat":"PRIVATE_SHAPE","explicitZeroIndent":true
        }]
    })).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, Some(report)).unwrap();
    let blocks = vec![
        make_paragraph("a", "PRIVATE_NAME"),
        make_paragraph("b", "Live"),
    ];
    let encode = |ids: &[&str]| {
        package::encode_master(
            &shell,
            blocks.clone(),
            None,
            None,
            ids.iter().map(|s| (*s).into()).collect(),
        )
    };
    for invalid in [&["unknown"][..], &["a", "a"], &["b", "a"]] {
        assert!(encode(invalid).is_err());
    }
    let master = package::open(&encode(&["a"]).unwrap()).unwrap();
    assert_clean(&master.writing_bytes);
    let report = master.entry.double_numbering.unwrap();
    assert_eq!(report.recommended_choice, "native");
    assert_eq!(report.affected_roles[0].explicit_zero_indent, Some(true));
    assert!(!serde_json::to_string(&report).unwrap().contains("PRIVATE_"));
}
