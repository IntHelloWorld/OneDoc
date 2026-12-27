use super::*;
use crate::commands::{authoring, style};
use crate::common::image::asset_bytes_to_data_uri;
use crate::common::zip_guard::{read_archive_entries_safely, ZipLimits};
use crate::models::{
    DocBlock, DocDocument, OpenStudioDraftSessionRequest, OpenStudioLibrarySessionRequest, TextRun,
};
use crate::od_format::{OdTemplateDotxWrite, OdWriteOptions};
use crate::template_pkg::authoring as package;
use std::collections::BTreeMap;
use zip::ZipArchive;

fn parts(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut reader = ZipArchive::new(Cursor::new(bytes)).unwrap();
    read_archive_entries_safely(&mut reader, "test", ZipLimits::default_archive(), |_| true)
        .unwrap()
}

fn pack(entries: BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    build_zip_bytes(
        &entries
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_slice()))
            .collect::<Vec<_>>(),
    )
}

fn empty_doc(entry: &DotxTemplateEntry) -> DocDocument {
    DocDocument {
        id: Uuid::new_v4().to_string(),
        title: "Fresh".into(),
        style_profile_id: entry.id.clone(),
        fields: None,
        blocks: Vec::new(),
        updated_at: "now".into(),
    }
}

fn make_paragraph(id: &str, text: &str) -> DocBlock {
    DocBlock::Paragraph {
        id: id.into(),
        runs: vec![TextRun::plain(text)],
        artwork: None,
        layout_ref: None,
        indent: None,
        align: None,
    }
}

fn rich_blocks() -> Vec<DocBlock> {
    vec![
        DocBlock::Heading {
            id: "head".into(),
            level: 1,
            text: "Keep this heading".into(),
            runs: None,
            num_prefix: None,
            layout_ref: None,
            numbered: None,
        },
        make_paragraph("blank", ""),
        DocBlock::Table {
            id: "table".into(),
            headers: vec!["Name".into()],
            rows: vec![vec!["OneDoc".into()]],
            caption: None,
            grid: None,
            col_widths: None,
            col_aligns: None,
            header_runs: None,
            row_runs: None,
        },
        DocBlock::Image {
            id: "picture".into(),
            src: asset_bytes_to_data_uri("image.png", MINIMAL_2X2_PNG),
            alt: None,
            caption: None,
            align: None,
            layout: None,
            width_mm: None,
        },
    ]
}

fn writing_fixture() -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = "tpl-ordinary".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, None).unwrap()
}

fn create(
    dir: &Path,
    path: &Path,
    entry: &DotxTemplateEntry,
) -> Result<crate::models::OdSaveResult, String> {
    authoring::create(
        dir,
        path,
        empty_doc(entry),
        &entry.profile,
        &entry.id,
        &entry.shell_hash,
        entry.template_revision.as_deref().unwrap(),
    )
}

fn open_library(
    dir: &Path,
    manager: &TemplateStudioSessionManager,
    entry: &DotxTemplateEntry,
) -> StudioTemplateSaveRequest {
    let info = manager
        .open_library_session(
            dir.into(),
            OpenStudioLibrarySessionRequest {
                template_id: entry.id.clone(),
                expected_revision: entry.template_revision.clone().unwrap(),
                expected_shell_hash: entry.shell_hash.clone(),
            },
        )
        .unwrap();
    assert!(info.ordinary_blocks.is_some());
    let mut req = default_save_req(
        Some(entry.id.clone()),
        entry.template_revision.clone(),
        "Renamed",
        entry.profile.clone(),
    );
    req.direct_authoring = Some(true);
    req.session_id = Some(info.session_id);
    req.expected_field_revision = Some(0);
    req
}

#[test]
fn prior_reader_rejects_master_but_accepts_projected_shell_with_no_author_content() {
    let writing = writing_fixture();
    let blocks = rich_blocks();
    let bytes = package::encode(&writing, blocks.clone(), None, None).unwrap();
    let decoded = package::open(&bytes).unwrap();
    assert_eq!(decoded.blocks, blocks);
    assert_eq!(decoded.entry.source_kind, package::MASTER);
    let old = template_pkg::read_dotx_entry_from_bytes(&bytes).unwrap_err();
    assert!(old.contains("urn:onedoc:template:v3"), "{old}");
    let entry = template_pkg::read_dotx_entry_from_bytes(&decoded.writing_bytes).unwrap();
    assert_eq!(entry.source_kind, package::WRITING);
    assert_eq!(entry.shell_hash, decoded.entry.shell_hash);
    assert_ne!(entry.template_revision, decoded.entry.template_revision);
    let projection = parts(&decoded.writing_bytes);
    assert!(!projection.keys().any(|k| k.starts_with("customXml/media/")));
    for value in projection.values() {
        let text = String::from_utf8_lossy(value);
        assert!(!text.contains("Keep this heading") && !text.contains("urn:onedoc:template:v3"));
    }
    let archive = parts(&bytes);
    assert_eq!(
        archive
            .values()
            .filter(|v| v.as_slice() == MINIMAL_2X2_PNG)
            .count(),
        1
    );
    for (path, from, to) in [
        (
            "customXml/item1.xml",
            "purpose=\"authoring\"",
            "purpose=\"writing\"",
        ),
        ("customXml/item1.xml", "purpose=\"authoring\"", ""),
        (
            "customXml/item1.xml",
            "metaVersion=\"3\"",
            "metaVersion=\"2\"",
        ),
        ("docProps/custom.xml", "<vt:i4>3", "<vt:i4>2"),
        ("customXml/item1.xml", "\"id\":\"blank\"", "\"id\":\"head\""),
        ("customXml/item1.xml", "\"level\":1", "\"level\":9"),
        ("customXml/item1.xml", "media/", "http://"),
        (
            "customXml/item1.xml",
            "\"ordinaryBlocks\"",
            "\"unknown\":true,\"ordinaryBlocks\"",
        ),
        (
            "customXml/_rels/item1.xml.rels",
            "Target=\"media/",
            "Target=\"other/",
        ),
    ] {
        let mut changed = archive.clone();
        let old = std::str::from_utf8(&archive[path]).unwrap();
        assert!(old.contains(from));
        changed.insert(path.into(), old.replace(from, to).into_bytes());
        assert!(package::open(&pack(changed)).is_err(), "{path} {from}");
    }
    for extra in [
        "customXml/item2.xml",
        "customXml/media/extra.png",
        "word/vbaProject.bin",
    ] {
        let mut changed = archive.clone();
        changed.insert(extra.into(), archive["customXml/item1.xml"].clone());
        assert!(package::open(&pack(changed)).is_err());
    }
    let bad_toc = vec![DocBlock::Toc {
        id: "contents".into(),
        title: None,
        max_level: Some(0),
    }];
    assert!(package::encode(&writing, bad_toc, None, None).is_err());
    let invalid = vec![DocBlock::Image {
        id: "img".into(),
        src: String::new(),
        width_mm: None,
        layout: None,
        caption: None,
        align: None,
        alt: None,
    }];
    assert!(package::encode(&writing, invalid, None, None).is_err());
    let too_large = vec![make_paragraph("large", &"A".repeat(2 * 1024 * 1024))];
    assert!(package::encode(&writing, too_large, None, None).is_err());
}

#[test]
fn projection_is_editable_independent_and_contains_exact_render_snapshot() {
    let tmp = TempTestDir::new("authoring-projection");
    let dir = tmp.path();
    let bytes = package::encode(&writing_fixture(), rich_blocks(), None, None).unwrap();
    let entry = authoring::import(dir, &bytes, None).unwrap();
    let master = dir.join(format!("{}.dotx", entry.id));
    let one = dir.join("one.od");
    let two = dir.join("two.od");
    let first = create(dir, &one, &entry).unwrap();
    let second = create(dir, &two, &entry).unwrap();
    let sibling = fs::read(&two).unwrap();
    assert_ne!(first.document.id, second.document.id);
    assert_ne!(first.document.blocks, second.document.blocks);
    assert_eq!(first.doc_xml, second.doc_xml);
    assert_eq!(first.assets_written, 1);
    assert_eq!(first.assets, second.assets);
    assert!(first.doc_xml.contains("Keep this heading"));
    let mut opened = od_format::read_od_file(&one).unwrap();
    assert_eq!(opened.document.blocks.len(), 4);
    let expected = first.writing_template.unwrap();
    assert_eq!(
        opened.native_template.as_ref().unwrap().template_revision,
        expected.template_revision
    );
    assert!(create(dir, &one, &entry).is_err());
    let resolve = |revision: Option<&str>| {
        od_format::resolve_native_shell_for_export(
            Some(dir),
            &mut [&mut opened.document.clone()],
            &opened.template_snapshot,
            Some(&entry.id),
            Some(&entry.shell_hash),
            revision,
            None,
            Some(&one),
        )
    };
    assert!(resolve(None).is_err());
    assert!(resolve(entry.template_revision.as_deref()).is_err());
    let projection = resolve(expected.template_revision.as_deref())
        .unwrap()
        .unwrap();
    assert_eq!(
        Some(template_pkg::compute_template_revision(&projection)),
        expected.template_revision
    );

    opened.document.blocks[1] = make_paragraph("edited", "Changed only in first document");
    od_format::write_reviewed_od(
        &one,
        &opened.document,
        &entry.profile,
        &BTreeMap::new(),
        &OdWriteOptions::default(),
        OdTemplateDotxWrite::InheritExisting,
        Some(&opened.disk_revision),
    )
    .unwrap();
    assert_eq!(fs::read(&two).unwrap(), sibling);
    assert_eq!(fs::read(&master).unwrap(), bytes);
    assert!(od_format::read_od_file(&one)
        .unwrap()
        .doc_xml
        .contains("Changed only in first"));
    assert!(!od_format::read_od_file(&two)
        .unwrap()
        .doc_xml
        .contains("Changed only in first"));

    // Same template ID and shellHash cannot make a private package embeddable,
    // including through source recovery, reimport, or an existing destination.
    let mut substituted = parts(&sibling);
    substituted.insert("template.dotx".into(), bytes.clone());
    substituted.insert("doc.xml".into(), b"<broken>".to_vec());
    let bad = pack(substituted);
    fs::write(&two, &bad).unwrap();
    assert!(od_format::read_od_file(&two).is_err());
    assert!(od_format::load_od_template_dotx(&two).is_err());
    assert!(od_format::load_od_assets_map(&two).is_err());
    assert!(od_format::extract_od_text(&two).is_err());
    let other = dir.join("copy.od");
    assert!(od_format::write_od_file_with_source(
        &other,
        &opened.document,
        &entry.profile,
        &BTreeMap::new(),
        None,
        Some(&two),
        None
    )
    .is_err());
    assert!(!other.exists());
    assert!(od_format::write_od_file_with_template(
        &one,
        &opened.document,
        &entry.profile,
        &BTreeMap::new(),
        &OdWriteOptions::default(),
        OdTemplateDotxWrite::Embed(&bytes)
    )
    .is_err());
    assert_eq!(fs::read(&two).unwrap(), bad);
    assert!(template_pkg::save_dotx_template(dir, &entry.id, &projection).is_err());
    assert_eq!(fs::read(&master).unwrap(), bytes);
}

#[test]
fn detached_writing_cannot_authorize_creation_from_pins_or_a_library_file() {
    let tmp = TempTestDir::new("authoring-private-pins");
    let dir = tmp.path();
    let writing = writing_fixture();
    let entry = template_pkg::read_dotx_entry_from_bytes(&writing).unwrap();
    let id = entry.id.as_str();
    let revision = entry.template_revision.as_deref().unwrap();
    let resolve = |hash| {
        template_pkg::resolve_native_shell_bytes_by_revision(
            Some(dir),
            id,
            Some(id),
            hash,
            Some(revision),
            || Ok(None),
        )
    };
    let pins = dir.join("_pinned");
    fs::create_dir_all(pins.join("rev")).unwrap();
    for location in [
        dir.join(format!("{id}.dotx")),
        pins.join(format!("{id}__{}.dotx", &entry.shell_hash[..16])),
        pins.join("rev")
            .join(format!("{id}__{}.dotx", &revision[..16])),
    ] {
        fs::write(&location, &writing).unwrap();
        assert!(resolve(Some(&entry.shell_hash)).is_err());
        assert!(resolve(None).is_err());
        fs::remove_file(location).unwrap();
    }
}

#[test]
fn empty_start_and_atomic_replacement_check_full_revision_and_pin_prior_master() {
    let tmp = TempTestDir::new("authoring-cas");
    let dir = tmp.path();
    let writing = writing_fixture();
    let original = package::encode(&writing, vec![], None, None).unwrap();
    let entry = authoring::import(dir, &original, None).unwrap();
    let path = dir.join(format!("{}.dotx", entry.id));
    let first = create(dir, &dir.join("empty.od"), &entry).unwrap();
    assert!(matches!(
        &first.document.blocks[..],
        [DocBlock::Paragraph { .. }]
    ));
    let manager = TemplateStudioSessionManager::default();
    let req = open_library(dir, &manager, &entry);
    let mut legacy = req.clone();
    legacy.direct_authoring = None;
    assert!(save_studio_request(dir, &manager, legacy).is_err());
    let mut copy = req.clone();
    copy.template_id = None;
    copy.expected_revision = None;
    let new = save_studio_request(dir, &manager, copy).unwrap();
    assert_ne!(new.entry.id, entry.id);
    assert_eq!(fs::read(&path).unwrap(), original);

    let revision = entry.template_revision.as_deref().unwrap();
    let pin = dir
        .join("_authoring")
        .join(&entry.id)
        .join(format!("{revision}.odtpl"));
    fs::write(dir.join("_authoring"), b"pin unavailable").unwrap();
    assert!(save_studio_request(dir, &manager, req.clone()).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    fs::remove_file(dir.join("_authoring")).unwrap();
    let updated = save_studio_request(dir, &manager, req.clone()).unwrap();
    assert_eq!(updated.entry.name, "Renamed");
    assert_eq!(fs::read(&pin).unwrap(), original);
    let changed =
        package::encode(&writing, vec![make_paragraph("p", "External")], None, None).unwrap();
    fs::write(&path, &changed).unwrap();
    assert_eq!(
        package::open(&changed).unwrap().entry.shell_hash,
        entry.shell_hash
    );
    let stale = dir.join("stale.od");
    assert!(create(dir, &stale, &entry).is_err());
    let mut blank = entry.clone();
    blank.template_revision = Some("  ".to_owned());
    assert!(create(dir, &stale, &blank).is_err());
    assert!(!stale.exists());
    assert!(save_studio_request(dir, &manager, req).is_err());
    assert!(authoring::import(dir, &original, None).is_err());
    assert_eq!(fs::read(&path).unwrap(), changed);
}

#[tokio::test]
async fn pinned_unassigned_letter_requires_explicit_direct_mode_and_reopens_without_its_source() {
    let tmp = TempTestDir::new("authoring-letter");
    let dir = tmp.path();
    let source = dir.join("letter.docx");
    let profile = preset_modern_report();
    let doc_xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">  Dear {{name}},  </w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Regards</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="10800" w:h="15840"/></w:sectPr></w:body></w:document>"#;
    let bytes = build_zip_bytes(&[
        ("word/document.xml", doc_xml.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ]);
    fs::write(&source, &bytes).unwrap();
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
    let mut req = default_save_req(None, None, "Letter", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    let old = save_studio_request(dir, &manager, req.clone()).unwrap_err();
    assert!(old.contains("STUDIO_ZONE_REQUIRED"), "{old}");
    let moved = dir.join("moved.docx");
    fs::rename(&source, &moved).unwrap();
    req.direct_authoring = Some(true);
    let entry = save_studio_request(dir, &manager, req).unwrap().entry;
    assert!(entry.fields.is_none());
    assert_eq!(fs::read(moved).unwrap(), bytes);
    manager.close_session(&render, &info.session_id).unwrap();
    open_library(dir, &manager, &entry);
    let path = dir.join("letter.od");
    let saved = create(dir, &path, &entry).unwrap();
    assert_eq!(saved.document.blocks.len(), 3);
    assert!(
        saved.doc_xml.contains("  Dear {{name}},  "),
        "{}",
        saved.doc_xml
    );
    assert!(saved.doc_xml.contains("Regards"));
    let shell = od_format::load_od_template_dotx(&path).unwrap().unwrap();
    let story = &parts(&shell)["word/document.xml"];
    assert!(String::from_utf8_lossy(story).contains("10800"));
    let changed = style::with_document_numbering(shell, "suppress").unwrap();
    template_pkg::validate_managed_odtpl_bytes(&changed).unwrap();
    let before = fs::read(&path).unwrap();
    assert!(export_odtpl_template_inner(
        dir,
        &entry.id,
        path.to_str().unwrap(),
        entry.template_revision.as_deref(),
        None,
        None,
        None
    )
    .is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    let out = dir.join("letter.odtpl");
    export_odtpl_template_inner(
        dir,
        &entry.id,
        out.to_str().unwrap(),
        entry.template_revision.as_deref(),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        fs::read(out).unwrap(),
        template_pkg::load_dotx_bytes(dir, &entry.id)
            .unwrap()
            .unwrap()
    );
}

fn draft_pages(
    manager: &TemplateStudioSessionManager,
    req: &StudioTemplateSaveRequest,
) -> (Vec<u8>, DocDocument) {
    let draft = crate::models::StudioDirectDraft {
        effective_profile: req.effective_profile.clone(),
        heading_numbering_mode: req.heading_numbering_mode.clone(),
        changes: req.direct_changes.clone(),
    };
    let pages = manager
        .with_fields(req.session_id.as_ref().unwrap(), 0, |fields| {
            crate::render_service::studio_authoring::compile(
                fields,
                draft,
                crate::models::StudioPageMode::Authoring,
                None,
            )
        })
        .unwrap();
    crate::render_service::check_print_source(&pages.bytes).unwrap();
    (pages.bytes, pages.doc)
}

#[tokio::test]
async fn native_contents_heading_table_and_picture_survive_the_complete_word_save_path() {
    let tmp = TempTestDir::new("authoring-objects");
    let dir = tmp.path();
    let source = dir.join("objects.docx");
    let profile = preset_modern_report();
    let doc_xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>
    <w:p><w:r><w:t>old-number</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Chapter</w:t></w:r></w:p>
    <w:tbl><w:tblGrid><w:gridCol w:w="1234"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">  name  </w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:drawing><wp:inline><wp:extent cx="360000" cy="720000"/><a:blip r:embed="r1"/></wp:inline></w:drawing></w:r></w:p>
    <w:sectPr><w:pgSz w:w="10800" w:h="15840"/></w:sectPr></w:body></w:document>"#;
    let bytes = build_zip_bytes(&[
        ("word/document.xml",doc_xml.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
        ("word/_rels/document.xml.rels",br#"<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/sample.png"/></Relationships>"#),
        ("word/media/sample.png",MINIMAL_2X2_PNG),
        ("word/media/unused.png",MINIMAL_2X2_PNG),
    ]);
    fs::write(&source, &bytes).unwrap();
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
    let mut req = default_save_req(None, None, "Objects", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    fs::rename(source, dir.join("gone.docx")).unwrap();
    let (preview, draft) = draft_pages(&manager, &req);
    assert_eq!(draft.id, info.draft_doc_key);
    assert!(
        !String::from_utf8_lossy(&parts(&preview)["word/settings.xml"]).contains("updateFields")
    );
    let mut active = parts(&preview);
    active.insert(
        "word/settings.xml".into(),
        br#"<w:settings><w:updateFields w:val="true"/></w:settings>"#.to_vec(),
    );
    assert!(crate::render_service::check_print_source(&pack(active)).is_err());
    assert_eq!(draft.blocks, draft_pages(&manager, &req).1.blocks);
    let entry = save_studio_request(dir, &manager, req).unwrap().entry;
    manager.close_session(&render, &info.session_id).unwrap();
    let saved = template_pkg::load_dotx_bytes(dir, &entry.id)
        .unwrap()
        .unwrap();
    assert_eq!(package::open(&saved).unwrap().blocks, draft.blocks);
    let mut reopened = open_library(dir, &manager, &entry);
    let (again, current) = draft_pages(&manager, &reopened);
    assert_eq!(current.blocks, draft.blocks);
    assert_eq!(
        parts(&preview)["word/document.xml"],
        parts(&again)["word/document.xml"]
    );
    assert_eq!(
        template_pkg::load_dotx_bytes(dir, &entry.id)
            .unwrap()
            .unwrap(),
        saved
    );
    reopened.effective_profile.page.margin_bottom_mm += 1.0;
    let (_, edited) = draft_pages(&manager, &reopened);
    let entry = save_studio_request(dir, &manager, reopened).unwrap().entry;
    assert_eq!(edited.blocks, draft.blocks);
    let updated = template_pkg::load_dotx_bytes(dir, &entry.id)
        .unwrap()
        .unwrap();
    assert_eq!(package::open(&updated).unwrap().blocks, edited.blocks);
    let path = dir.join("objects.od");
    let doc = create(dir, &path, &entry).unwrap();
    assert_eq!(doc.assets.len(), 1);
    assert!(!doc.doc_xml.contains("old-number"));
    assert!(doc.doc_xml.contains("  name  "));
    let opened = od_format::read_od_file(&path).unwrap();
    assert!(matches!(
        opened.document.blocks.as_slice(),
        [
            DocBlock::Toc {
                max_level: Some(3),
                ..
            },
            DocBlock::Heading { level: 1, .. },
            DocBlock::Table { grid: Some(_), .. },
            DocBlock::Image {
                layout: Some(_),
                ..
            }
        ]
    ));
    let shell = od_format::load_od_template_dotx(&path).unwrap().unwrap();
    assert!(!parts(&shell).keys().any(|p| p.contains("/media/")));
    let assets = od_format::load_od_assets_map(&path).unwrap();
    let (output, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &opened.document,
        &opened.template_snapshot,
        &shell,
        None,
        None,
        Some(&assets),
        CompressionMethod::Deflated,
    )
    .unwrap();
    let entries = parts(&output);
    assert!(entries.values().any(|v| v.as_slice() == MINIMAL_2X2_PNG));
    assert!(String::from_utf8_lossy(&entries["word/settings.xml"]).contains("updateFields"));
    let xml = String::from_utf8_lossy(&entries["word/document.xml"]);
    assert!(xml.contains("Chapter") && xml.contains("TOC") && xml.contains("  name  "));
}

#[test]
fn only_live_stories_and_their_resources_survive_in_the_master_or_writing_snapshot() {
    let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>"#;
    let rels = r#"<Relationships><Relationship Id="h" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="u" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer9.xml"/></Relationships>"#;
    let keep = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:r><w:t>Retained</w:t><w:drawing><a:blip r:embed="p"/></w:drawing></w:r></w:p></w:hdr>"#;
    let unused = keep
        .replace("Retained", "Unused Secret")
        .replace("w:hdr", "w:ftr");
    let image = r#"<Relationships><Relationship Id="p" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/kept.png"/></Relationships>"#;
    let old_image = image.replace("kept.png", "old.png");
    let archive = parts(&build_zip_bytes(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/header1.xml", keep.as_bytes()),
        ("word/_rels/header1.xml.rels", image.as_bytes()),
        ("word/footer9.xml", unused.as_bytes()),
        ("word/_rels/footer9.xml.rels", old_image.as_bytes()),
        ("word/header999.xml", b"<w:hdr><w:p><w:r><w:t>Unused Secret</w:t></w:r></w:p></w:hdr>"),
        ("word/media/old.png", MINIMAL_2X2_PNG),
        ("word/media/kept.png", MINIMAL_2X2_PNG),
        ("word/theme/unused.xml", b"<theme>Unused Secret</theme>"),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ]));
    let prepare = |entries| -> Result<template_pkg::SanitizedDotxShell, String> {
        let bytes = pack(entries);
        let mut shell = template_pkg::sanitize_source_word_bytes_with_mode(
            &bytes,
            template_pkg::SlotExtractionRequest::StyleOnly,
        )?;
        package::prepare_source_stories(&bytes, &mut shell)?;
        Ok(shell)
    };
    for bad in [
        "word/embeddings/object.bin",
        "word/vbaProject.bin",
        "word/activeX/ctrl.xml",
    ] {
        let mut active = archive.clone();
        active.insert(bad.into(), b"<control/>".to_vec());
        assert!(prepare(active).is_err(), "active part {bad}");
    }
    let shell = prepare(archive.clone()).unwrap();
    let profile = preset_modern_report();
    let (writing, _, _) = crate::render_service::studio_bake::bake_sanitized_shell_to_dotx(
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
        Some(package::WRITING),
        crate::docx_compiler::SharedStyleConflictStrategy::Reject,
    )
    .unwrap();
    let master = package::encode(&writing, vec![], None, None).unwrap();
    let reopened = package::open(&master).unwrap();
    for bytes in [master, reopened.writing_bytes] {
        let clean = parts(&bytes);
        assert!(clean.contains_key("word/header1.xml"));
        assert!(clean.contains_key("word/media/kept.png"));
        assert!(!clean.contains_key("word/media/old.png"));
        assert!(!clean.contains_key("word/_rels/footer9.xml.rels"));
        assert!(clean
            .values()
            .all(|b| !String::from_utf8_lossy(b).contains("Unused Secret")));
        let mut extra = clean;
        extra.insert(
            "word/header999.xml".into(),
            archive["word/header999.xml"].clone(),
        );
        let bad = pack(extra);
        assert!(package::library_entry(&bad).is_err());
    }
    for bad in [
        "word/header1.xml",
        "word/media/kept.png",
        "word/_rels/document.xml.rels",
    ] {
        let mut broken = archive.clone();
        broken.remove(bad);
        assert!(prepare(broken).is_err(), "missing {bad}");
    }
    for bad in [
        rels.replace("/header", "/footer"),
        rels.replace("Id=\"u\"", "Id=\"h\""),
    ] {
        let mut broken = archive.clone();
        broken.insert("word/_rels/document.xml.rels".into(), bad.into_bytes());
        assert!(prepare(broken).is_err());
    }
}

#[tokio::test]
async fn active_input_is_refused_before_publishing_an_unmarked_reference() {
    let tmp = TempTestDir::new("authoring-preflight");
    let dir = tmp.path();
    let source = dir.join("active.docx");
    let bytes = build_zip_bytes(&[
        ("word/document.xml", br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr/></w:body></w:document>"#),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
        ("word/settings.xml", br#"<w:settings><w:mailMerge/></w:settings>"#),
    ]);
    fs::write(&source, &bytes).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let err = manager
        .open_session(
            dir,
            &RenderServiceManager::default(),
            OpenStudioDraftSessionRequest {
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: preset_modern_report(),
                role_map: None,
                session_id: Some("ss-active".into()),
                zone_selection: None,
            },
        )
        .await
        .unwrap_err();
    assert!(err.contains("word/settings.xml"), "{err}");
    assert_eq!(fs::read(&source).unwrap(), bytes);
    assert!(!dir.join("studio-sessions/ss-active").exists());
}

#[path = "template_studio_direct_edit_tests.rs"]
mod direct_edit_tests;
#[path = "template_studio_input_tests.rs"]
mod input_tests;
#[path = "template_studio_protection_tests.rs"]
mod protection_tests;
