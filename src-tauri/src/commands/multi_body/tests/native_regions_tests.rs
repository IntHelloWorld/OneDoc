use super::*;
use crate::commands::{authoring, multi_body_fixture};
use crate::docx_compiler::SharedStyleConflictStrategy;
use crate::docx_inspector::{self, ReviewSource};
use crate::render_service::{multi_body, studio_bake::bake_sanitized_shell_to_dotx};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::authoring::{regions, CheckedNativeSpans, WRITING};
use std::io::{Cursor, Write};

fn native_document(dir: &Path, target: &Path, fields: bool) {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, xml) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        (
            "word/document.xml",
            concat!(
                r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
                "<w:p><w:r><w:t>same</w:t></w:r></w:p>",
                "<w:p><w:r><w:rPr><w:strike/></w:rPr><w:t>Instruction</w:t></w:r></w:p>",
                "<w:p><w:r><w:t>same</w:t></w:r></w:p>",
                r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#,
            ),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        let with_cell;
        let content = if fields && name == "word/document.xml" {
            with_cell = xml.replace(
                "<w:sectPr>",
                concat!(
                    r#"<w:tbl><w:tblGrid><w:gridCol w:w="3200"/></w:tblGrid>"#,
                    "<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:sectPr>",
                ),
            );
            &with_cell
        } else {
            xml
        };
        zip.write_all(content.as_bytes()).unwrap();
    }
    let source = zip.finish().unwrap().into_inner();
    let checked = CheckedNativeSpans::new(&source, vec![0..1, 2..3]).unwrap();
    let shell = regions::layout(&checked).unwrap();
    let mut profile = preset_modern_report();
    profile.id = "tpl-checked-regions".into();
    profile.name = "Native regions".into();
    docx_inspector::direct_page(&shell, &mut profile);
    let groups = docx_inspector::convert_for_review(
        ReviewSource::Selected(&checked),
        &mut profile,
        &mut Default::default(),
        None,
    )
    .unwrap();
    let mut body = regions::partition(&checked, &shell, groups, "draft").unwrap();
    if fields {
        body.form = Some(serde_json::from_value(json!({
            "definitions":[{"key":format!("f_{:032x}",1),"label":"Name"},{"key":format!("f_{:032x}",2),"label":"Cell"}],
            "occurrences":[
                {"occurrenceId":format!("o_{:032x}",1),"key":format!("f_{:032x}",1),
                 "blockId":body.owners[1].blocks[0].id(),"start":2,"end":6},
                {"occurrenceId":format!("o_{:032x}",2),"key":format!("f_{:032x}",2),
                 "blockId":body.owners[3].blocks[0].id(),"cell":{"row":0,"col":0},"start":0,"end":0}
            ]
        })).unwrap());
    }
    let (writing, _, _) = bake_sanitized_shell_to_dotx(
        shell,
        &profile.id,
        &profile,
        Some(&profile),
        None,
        None,
        None,
        true,
        None,
        true,
        true,
        Some(WRITING),
        SharedStyleConflictStrategy::Reject,
    )
    .unwrap();
    let master = multi_body::build_master(&writing, &body).unwrap();
    let library = dir.join("library");
    fs::create_dir(&library).unwrap();
    let entry = authoring::import(&library, &master, None).unwrap();
    multi_body_fixture::create(&library, target, &entry).unwrap();
}

#[test]
fn native_regions_check_agent_and_history_targets_across_detached_recovery() {
    let temp = TempTestDir::new("regions-recovery");
    let dir = temp.path();
    let path = dir.join("detached.od");
    native_document(dir, &path, false);
    let original = fs::read(&path).unwrap();
    let reg = Sessions::default();
    let v = open(&reg, dir, &path);
    assert_eq!(v["manifest"]["schemaVersion"], 2);
    assert_eq!(
        v["manifest"]["requiredCapabilities"],
        json!(["multi-body-v1", "native-regions-v1"])
    );
    assert_eq!(block(&v, 0)["runs"], block(&v, 2)["runs"]);
    let mut crossed = replace(&v, 2, "Other owner");
    crossed["ownerId"] = owner(&v, 0);
    for bad in [crossed, replace(&v, 1, "Wrong")] {
        let ops = vec![replace(&v, 0, "Valid"), bad];
        refuse(&reg, dir, &v, edit(&v, ops.clone()));
        refuse(&reg, dir, &v, propose(&v, ops));
    }
    let pending = call(
        &reg,
        dir,
        propose(&v, vec![replace(&v, 0, "First"), replace(&v, 2, "Last")]),
    )
    .unwrap();
    assert_eq!(pending["document"], v["document"]);
    let accept = decide(&pending, &[0, 1], true);
    let applied = call(&reg, dir, accept.clone()).unwrap();
    assert_eq!(block(&applied, 0)["runs"][0]["text"], "First");
    assert_eq!(block(&applied, 2)["runs"][0]["text"], "Last");
    assert_eq!(block(&applied, 1), block(&v, 1));
    refuse(&reg, dir, &applied, accept);
    let undone = call(&reg, dir, action(&applied, "undo")).unwrap();
    assert_eq!(undone["document"], v["document"]);
    refuse(&reg, dir, &undone, action(&applied, "undo"));
    let redone = call(&reg, dir, action(&undone, "redo")).unwrap();
    assert_eq!(redone["document"], applied["document"]);
    call(
        &reg,
        dir,
        json!({"action":"checkpoint","key":key(&redone),"changes":[]}),
    )
    .unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
    drop(reg);
    let reg = Sessions::default();
    let offered = open(&reg, dir, &path);
    assert_ne!(key(&offered)["sessionId"], key(&v)["sessionId"]);
    let restored = call(&reg, dir, restore_request(&offered)).unwrap();
    assert_eq!(restored["document"], applied["document"]);
    refuse(&reg, dir, &restored, action(&redone, "save"));
    let saved = call(&reg, dir, action(&restored, "save")).unwrap();
    assert_eq!(key(&saved)["writingRevision"], key(&v)["writingRevision"]);
    assert_ne!(key(&saved)["diskRevision"], key(&v)["diskRevision"]);
    let reopened = open(&reg, dir, &path);
    assert_eq!(reopened["document"], saved["document"]);
    assert_eq!(block(&reopened, 1), block(&v, 1));
}

#[test]
fn native_fields_authorize_the_same_keys_for_human_and_agent_across_recovery() {
    let temp = TempTestDir::new("regions-fields");
    let dir = temp.path();
    let path = dir.join("detached.od");
    native_document(dir, &path, true);
    let original = fs::read(&path).unwrap();
    let reg = Sessions::default();
    let v = open(&reg, dir, &path);
    let name = format!("f_{:032x}", 1);
    let cell = format!("f_{:032x}", 2);
    let write = |key: &str, text: &str| json!({"kind":"field","fieldKey":key,"after":text});
    let manual = call(&reg, dir, edit(&v, vec![write(&name, "First")])).unwrap();
    assert_eq!(manual["document"]["fields"][&name], "First");
    assert_eq!(v["document"]["blocks"], manual["document"]["blocks"]);
    let fill = write(&cell, "Second");
    for bad in [
        write(&format!("f_{:032x}", 3), "Other"),
        write(&name, "Stale"),
        replace(&manual, 1, "Rewrite fixed"),
    ] {
        let ops = vec![fill.clone(), bad];
        refuse(&reg, dir, &manual, edit(&manual, ops.clone()));
        refuse(&reg, dir, &manual, propose(&manual, ops));
    }
    let pending = call(&reg, dir, propose(&manual, vec![fill])).unwrap();
    assert_eq!(pending["document"], manual["document"]);
    assert_eq!(
        pending["multiBody"]["pending"]["units"][0]["blockIds"],
        json!([block(&manual, 3)["id"]])
    );
    let accept = decide(&pending, &[0], true);
    let applied = call(&reg, dir, accept.clone()).unwrap();
    refuse(&reg, dir, &applied, accept);
    assert_eq!(applied["document"]["fields"][&cell], "Second");
    let undone = call(&reg, dir, action(&applied, "undo")).unwrap();
    assert_eq!(undone["document"], manual["document"]);
    let redone = call(&reg, dir, action(&undone, "redo")).unwrap();
    assert_eq!(redone["document"], applied["document"]);
    call(
        &reg,
        dir,
        json!({"action":"checkpoint","key":key(&redone),"changes":[]}),
    )
    .unwrap();
    drop(reg);
    assert_eq!(fs::read(&path).unwrap(), original);
    let fresh = Sessions::default();
    let offered = open(&fresh, dir, &path);
    let restored = call(&fresh, dir, restore_request(&offered)).unwrap();
    assert_eq!(restored["document"], redone["document"]);
    call(&fresh, dir, action(&restored, "save")).unwrap();
    let reopened = open(&fresh, dir, &path);
    assert_eq!(
        reopened["document"]["fields"],
        applied["document"]["fields"]
    );
    assert_eq!(reopened["document"]["blocks"], v["document"]["blocks"]);
}
