//! Real direct save, independent reopen and detached DOCX compilation.
//! A private input can be exercised locally without adding it to the suite.
use super::*;

async fn round_trip(source_bytes: &[u8], analyze: bool) -> (String, Vec<u8>) {
    let tmp = TempTestDir::new("direct-input");
    let dir = tmp.path();
    let source = dir.join("input.docx");
    fs::write(&source, source_bytes).unwrap();
    let profile = if analyze {
        docx_inspector::analyze_docx_styles(source.to_str().unwrap(), preset_modern_report())
            .unwrap()
            .profile
    } else {
        let mut profile = preset_modern_report();
        profile.typography.body.bold = true;
        profile.typography.body.italic = true;
        profile
    };
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let info = manager
        .open_session(
            dir,
            &render,
            OpenStudioDraftSessionRequest {
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                session_id: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    fs::remove_file(source).unwrap();
    let mut req = default_save_req(None, None, "Example", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    let (_, before) = draft_pages(&manager, &req);
    let saved = save_studio_request(dir, &manager, req).unwrap().entry;
    manager.close_session(&render, &info.session_id).unwrap();
    let reopened = open_library(dir, &manager, &saved);
    let (_, after) = draft_pages(&manager, &reopened);
    assert!(before.blocks == after.blocks, "master changed on reopen");
    let path = dir.join("detached.od");
    create(dir, &path, &saved).unwrap();
    fs::remove_file(dir.join(format!("{}.dotx", saved.id))).unwrap();
    let payload = od_format::read_od_file(&path).unwrap();
    assert!(payload.error.is_none() && payload.warnings.is_empty());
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
    let assets = od_format::load_od_assets_map(&path).unwrap();
    let (bytes, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &doc,
        &payload.template_snapshot,
        &shell,
        None,
        None,
        Some(&assets),
        CompressionMethod::Deflated,
    )
    .unwrap();
    (payload.doc_xml, bytes)
}

fn input(body: &str) -> Vec<u8> {
    let doc = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}<w:sectPr/></w:body></w:document>"#
    );
    build_zip_bytes(&[
        ("word/document.xml",doc.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])
}

#[tokio::test]
async fn explicit_resets_survive_direct_save_reopen_and_detached_export() {
    let source = input(
        r#"<w:p><w:r><w:t>Inherit</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/></w:rPr><w:t>Reset</w:t></w:r></w:p>"#,
    );
    let (xml, bytes) = round_trip(&source, false).await;
    assert!(
        xml.contains(r#"Inherit<span bold="false" italic="false">Reset</span>"#),
        "{xml}"
    );
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let run = doc
        .split_once(">Reset</w:t>")
        .unwrap()
        .0
        .rsplit_once("<w:r>")
        .unwrap()
        .1;
    assert!(run.contains(r#"<w:b w:val="0"/>"#));
    assert!(run.contains(r#"<w:i w:val="0"/>"#));
    assert!(run.contains(r#"<w:bCs w:val="0"/>"#));
    assert!(run.contains(r#"<w:iCs w:val="0"/>"#));
}

#[test]
fn explicit_resets_reject_unsupported_or_malformed_direct_flags() {
    for flags in [
        r#"<w:b w:val="bad"/><w:b w:val="0"/>"#,
        r#"<w:i w:val="bad"/>"#,
        r#"<w:b w:val="off"/><w:bCs/>"#,
        r#"<w:iCs w:val="0"/>"#,
    ] {
        let source = input(&format!(
            "<w:p><w:r><w:rPr>{flags}</w:rPr><w:t>x</w:t></w:r></w:p>"
        ));
        assert!(
            docx_inspector::convert_ordinary_content(&source, &mut preset_modern_report()).is_err()
        );
    }
}

#[tokio::test]
async fn local_direct_replay() {
    let Some(path) = std::env::var_os("ONEDOC_DIRECT_INPUT") else {
        return;
    };
    let original = fs::read(&path).unwrap();
    let (_, bytes) = round_trip(&original, true).await;
    if let Some(target) = std::env::var_os("ONEDOC_DIRECT_EXPORT") {
        crate::common::fs_io::write_exclusive_new_file(Path::new(&target), &bytes).unwrap();
    }
    assert!(fs::read(path).unwrap() == original);
}
