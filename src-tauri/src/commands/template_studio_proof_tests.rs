use super::*;
use crate::docx_compiler::{
    compile_docx_with_native_shell_and_ledger, strip_od_bookmarks, NativeTocOrigin,
};
use crate::models::StudioPageMode::{Complete, Starting};

fn body(bytes: &[u8]) -> String {
    String::from_utf8(parts(bytes).remove("word/document.xml").unwrap()).unwrap()
}

fn detached(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
    req: StudioTemplateSaveRequest,
) -> (DocDocument, Vec<u8>) {
    let saved = save_studio_request(dir, manager, req).unwrap().entry;
    let path = dir.join("issued.od");
    create(dir, &path, &saved).unwrap();
    fs::remove_file(dir.join(format!("{}.dotx", saved.id))).unwrap();
    let payload = od_format::read_od_file(&path).unwrap();
    let mut doc = payload.document;
    let entry = payload.native_template.unwrap();
    let shell = od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut doc],
        &payload.template_snapshot,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        None,
        Some(&path),
    )
    .unwrap()
    .unwrap();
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
    (doc, bytes)
}

#[test]
fn proof_values_are_separate_from_defaults_and_detached_word_export_matches_starting_print() {
    let tmp = TempTestDir::new("two-proof-fields");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(json!([
        {"id":"p","type":"paragraph","runs":[{"text":"To "},{"text":"AL","bold":true},{"text":"ICE","italic":true}]},
        {"id":"t","type":"table","grid":{},"headers":["Name"],"rows":[["REPLACE"]]},
        {"id":"b","type":"paragraph","runs":[{"text":"Signed: "}]},
        {"id":"e","type":"paragraph","runs":[{"text":"PRIVATE"}]}
    ])).unwrap();
    let req = open(dir, &manager, blocks, None);
    let base = print(&manager, &req).unwrap();
    let key = "f_0123456789abcdef0123456789abcdef";
    let second = "f_0123456789abcdef0123456789abcdea";
    // Bind in reverse order. Document order, not authoring order, determines
    // which original value populates both the fixed cover and grid cell.
    let changes = json!([
        {"type":"bind","index":1,"id":"t","expected":"REPLACE","definition":{"key":key,"label":"Name","initial":"DEFAULT"},
         "occurrence":{"key":key,"occurrenceId":"o_00000000000000000000000000000001","blockId":"t","cell":{"row":1,"col":0},"start":0,"end":7}},
        {"type":"bind","index":0,"id":"p","expected":"ALICE",
         "occurrence":{"key":key,"occurrenceId":"o_00000000000000000000000000000002","blockId":"p","start":3,"end":8}},
        {"type":"bind","index":2,"id":"b","expected":"","definition":{"key":second,"label":"Signature"},
         "occurrence":{"key":second,"occurrenceId":"o_00000000000000000000000000000003","blockId":"b","start":8,"end":8}},
        {"type":"setFixed","edge":"prefix","index":0,"id":"p","ids":["p"]},
        {"type":"setExamples","action":"mark","index":3,"id":"e","ids":["e"],"unlockIds":[],"unbindIds":[]}
    ]);
    let edited = submit(&req, &base.base_hash, changes);
    let before = print(&manager, &edited).unwrap();
    let full = proof(&manager, &edited, Complete).unwrap();
    let start = proof(&manager, &edited, Starting).unwrap();
    let after = print(&manager, &edited).unwrap();
    assert_eq!(before.doc.blocks, after.doc.blocks);
    assert_eq!(before.form, after.form);
    assert_eq!(before.bytes, after.bytes);
    assert_eq!(full.doc.blocks[0], before.doc.blocks[0]);
    let complete_xml = body(&full.bytes);
    for marker in ["ALICE", "Signature", "PRIVATE"] {
        assert!(complete_xml.contains(marker), "{marker}");
    }
    for marker in ["DEFAULT", "REPLACE"] {
        assert!(!complete_xml.contains(marker), "{marker}");
    }
    let clean = body(&strip_od_bookmarks(&start.bytes).unwrap());
    for marker in ["ALICE", "Signature", "PRIVATE", "REPLACE", "\u{fffc}"] {
        assert!(!clean.contains(marker), "{marker}");
    }
    assert_eq!(clean.matches("DEFAULT").count(), 2);
    let (issued, exported) = detached(dir, &manager, edited);
    assert_eq!(start.doc.fields, issued.fields);
    assert_eq!(clean, body(&exported));
}

#[test]
fn example_only_section_keeps_its_blank_start_and_live_numbering_restarts() {
    let tmp = TempTestDir::new("two-proof-sections");
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(json!([
        {"type":"toc","id":"toc","maxLevel":1},
        {"type":"heading","id":"private","level":1,"text":"Private chapter"},
        {"type":"paragraph","id":"para","align":"center","runs":[{"text":"Private text"}]},
        {"type":"section_break","id":"next","breakType":"nextPage","orientation":"landscape","pageNumberStyle":"lowerRoman","pageNumberStart":4},
        {"type":"heading","id":"live","level":1,"text":"Live chapter"}
    ])).unwrap();
    let mut req = open(tmp.path(), &manager, blocks, None);
    req.effective_profile.numbering.enabled = true;
    req.effective_profile.numbering.h1_pattern = "Part {n1} ".into();
    let base = print(&manager, &req).unwrap();
    let mut page = base.settings.page.clone();
    page.margin_top_mm = 12.7;
    let edited = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"setPage","page":page,"headerFooter":base.settings.header_footer},
            {"type":"setExamples","action":"mark","index":1,"id":"private","ids":["private","para"],"unlockIds":[],"unbindIds":[]}
        ]),
    );
    let full = proof(&manager, &edited, Complete).unwrap();
    let start = proof(&manager, &edited, Starting).unwrap();
    assert_eq!(start.effective_profile.page, page);
    assert_eq!(start.doc.blocks.len(), 4);
    assert!(
        matches!(&start.doc.blocks[1],DocBlock::Paragraph{runs,align:Some(a),..}
        if a == "center" && runs.iter().all(|r| r.text.is_empty()))
    );
    assert!(matches!(
        &start.doc.blocks[2],
        DocBlock::SectionBreak {
            page_number_start: Some(4),
            ..
        }
    ));
    let full_xml = body(&full.bytes);
    let clean = body(&start.bytes);
    assert_eq!(full_xml.matches(" PAGEREF ").count(), 2);
    assert_eq!(clean.matches(" PAGEREF ").count(), 1);
    assert!(full_xml.contains("Private chapter") && !clean.contains("Private"));
    assert!(full_xml.contains("Part 2") && clean.contains("Part 1") && !clean.contains("Part 2"));
    let NativeTocOrigin::Linked(rows) = &start.origin else {
        panic!("Missing live TOC")
    };
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].key, start.doc.blocks[3].id());
    assert_ne!(rows[0].key, "live");
    assert_eq!(rows[0].printed_label(4).unwrap(), "iv");
    let (_, exported) = detached(tmp.path(), &manager, edited);
    let xml = body(&exported);
    for token in [
        r#"w:orient="landscape""#,
        r#"w:fmt="lowerRoman""#,
        r#"w:start="4""#,
        r#"w:top="720""#,
        "Part 1",
        "Live chapter",
        " PAGEREF ",
    ] {
        assert!(clean.contains(token), "{token}");
        assert_eq!(
            clean.matches(token).count(),
            xml.matches(token).count(),
            "{token}"
        );
    }
}

#[test]
fn empty_shallow_toc_is_recomputed_when_the_only_eligible_heading_is_a_sample() {
    let tmp = TempTestDir::new("two-proof-shallow");
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(json!([
        {"type":"toc","id":"contents","maxLevel":1},
        {"type":"heading","id":"example","level":1,"text":"Sample"},
        {"type":"heading","id":"live","level":2,"text":"Live"}
    ]))
    .unwrap();
    let req = open(tmp.path(), &manager, blocks, None);
    let base = print(&manager, &req).unwrap();
    let edited = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"setExamples","action":"mark","index":1,"id":"example","ids":["example"],"unlockIds":[],"unbindIds":[]}
        ]),
    );
    let full = body(&proof(&manager, &edited, Complete).unwrap().bytes);
    let clean = body(&proof(&manager, &edited, Starting).unwrap().bytes);
    assert_eq!(full.matches(" PAGEREF ").count(), 1);
    assert_eq!(clean.matches(" TOC ").count(), 1);
    assert_eq!(clean.matches("Live").count(), 1);
    for forbidden in ["Sample", " PAGEREF ", "w:dirty", "<w:hyperlink "] {
        assert!(!clean.contains(forbidden));
    }
}

#[test]
fn complete_proof_never_duplicates_unbounded_field_text() {
    let long = "📝".repeat(2049);
    let end = long.encode_utf16().count();
    let key = "f_11111111111111111111111111111111";
    for next in ["", "Short"] {
        let tmp = TempTestDir::new("two-proof-limits");
        let manager = TemplateStudioSessionManager::default();
        let blocks = vec![make_paragraph("a", &long), make_paragraph("b", next)];
        let req = open(tmp.path(), &manager, blocks, None);
        let base = print(&manager, &req).unwrap();
        let edited = submit(
            &req,
            &base.base_hash,
            json!([
                {"type":"bind","index":0,"id":"a","expected":long,"definition":{"key":key,"label":"Name","initial":"Default"},
                    "occurrence":{"key":key,"occurrenceId":"o_00000000000000000000000000000001","blockId":"a","start":0,"end":end}},
                {"type":"bind","index":1,"id":"b","expected":next,
                    "occurrence":{"key":key,"occurrenceId":"o_00000000000000000000000000000002","blockId":"b","start":0,"end":next.len()}}
            ]),
        );
        let expected = if next.is_empty() { "Name" } else { next };
        let full = proof(&manager, &edited, Complete).unwrap();
        assert_eq!(body(&full.bytes).matches(expected).count(), 2);
        assert!(!body(&full.bytes).contains('📝'));
        let mut single = edited;
        single.direct_changes.as_mut().unwrap().operations.pop();
        let alone = proof(&manager, &single, Complete).unwrap();
        assert_eq!(alone.doc.blocks[0], base.doc.blocks[0]);
    }
}
