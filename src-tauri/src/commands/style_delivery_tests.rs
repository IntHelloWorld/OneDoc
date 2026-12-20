use super::*;
use crate::commands::template_studio::save_studio_template_inner;
use crate::commands::template_studio_attach::align_attached_exemplar_inner;
use crate::commands::template_studio_export::{
    audit_dotx_template_leak_inner, export_odtpl_template_inner,
};
use crate::docx_compiler;
use crate::models::{
    AttachExemplarAlignRequest, BodyChildRange, DocBlock, DocDocument, StudioTemplateSaveRequest,
    StudioZoneSelection, TemplateLeakAuditRequest, TextRun,
};
use crate::test_support::TempTestDir;
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const LOGO: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xB6, 0x0D,
    0x24, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

fn source() -> Vec<u8> {
    let types = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Default Extension="png" ContentType="image/png"/>
        <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
        <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
        <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
        </Types>"#;
    let root = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
        </Relationships>"#;
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>
        </Relationships>"#;
    let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;
    let header = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Report {{client}}</w:t></w:r></w:p></w:hdr>"#;
    let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <w:body>
        <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Logo"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId3"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:hyperlink w:anchor="_Toc810"><w:r><w:t>Appendix</w:t></w:r></w:hyperlink></w:p>
        <w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>{{client}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        <w:p><w:r><w:t>PRIVATE_EXCLUDED</w:t></w:r></w:p>
        <w:p><w:r><w:t>PRIVATE_ORIGINAL_BODY</w:t></w:r></w:p>
        <w:p><w:pPr><w:spacing w:line="560" w:lineRule="exact"/></w:pPr><w:bookmarkStart w:name="_Toc810" w:id="7"/><w:r><w:t>Fixed signature</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>
        <w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1470" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>
        </w:body></w:document>"#;
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for (part, bytes) in [
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", root.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
        ("word/media/logo.png", LOGO),
    ] {
        out.start_file(part, SimpleFileOptions::default()).unwrap();
        out.write_all(bytes).unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn selection() -> StudioZoneSelection {
    StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 3,
        end_child_idx_exclusive: 4,
        excluded_ranges: vec![BodyChildRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 3,
        }],
    }
}

fn save_source(dir: &Path, src: &Path) -> DotxTemplateEntry {
    fs::write(src, source()).unwrap();
    let profile = preset_gov_gbt9704();
    let request: StudioTemplateSaveRequest = serde_json::from_value(serde_json::json!({
        "name": "Reusable report",
        "category": "custom",
        "effectiveProfile": profile,
        "roleMap": { "body": "Normal" },
        "headingNumberingMode": "suppress",
        "applyToLibrary": true,
        "upgradeCurrentDocument": false,
        "sourceFilePath": src,
        "zoneSelection": selection()
    }))
    .unwrap();
    save_studio_template_inner(dir, request).unwrap().entry
}

fn read_part(bytes: &[u8], part: &str) -> Vec<u8> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut buf = vec![];
    zip.by_name(part).unwrap().read_to_end(&mut buf).unwrap();
    buf
}

fn part_text(bytes: &[u8], part: &str) -> String {
    String::from_utf8(read_part(bytes, part)).unwrap()
}

#[test]
fn managed_import_preserves_the_current_library_on_conflict() {
    let tmp = TempTestDir::new("delivery_collision");
    let dir = tmp.path().join("library");
    let src = tmp.path().join("source.docx");
    let entry = save_source(&dir, &src);
    let original = template_pkg::load_dotx_bytes(&dir, &entry.id)
        .unwrap()
        .unwrap();
    let path = tmp.path().join("copy.odtpl");
    fs::write(&path, &original).unwrap();
    let len = original.len() as u64;
    let same = import_managed_odtpl_file(&dir, &path, len, None).unwrap();
    assert_eq!(same.template_revision, entry.template_revision);
    let updated = update_dotx_heading_numbering_mode_inner(
        &dir,
        &entry.id,
        "native",
        entry.template_revision.as_deref(),
    )
    .unwrap();
    assert_eq!(updated.shell_hash, entry.shell_hash);
    let live = template_pkg::load_dotx_bytes(&dir, &entry.id)
        .unwrap()
        .unwrap();
    let copy = import_managed_odtpl_file(&dir, &path, len, None).unwrap();
    assert_ne!(copy.id, entry.id);
    assert_eq!(copy.profile.id, copy.id);
    assert!(copy
        .warnings
        .iter()
        .any(|w| w.starts_with("[ODTPL_IMPORTED_COPY]")));
    assert_eq!(copy.fields, entry.fields);
    assert_eq!(copy.double_numbering, entry.double_numbering);
    assert_eq!(copy.slot_meta, entry.slot_meta);
    assert_eq!(
        template_pkg::load_dotx_bytes(&dir, &entry.id)
            .unwrap()
            .unwrap(),
        live
    );
    assert_eq!(
        template_pkg::load_pinned_dotx_snapshot(&dir, &entry.id, &entry.shell_hash)
            .unwrap()
            .unwrap(),
        live
    );
}

#[test]
fn deletion_requires_the_confirmed_whole_package_revision() {
    let tmp = TempTestDir::new("delete_changed_template");
    let dir = tmp.path().join("library");
    let confirmed = save_source(&dir, &tmp.path().join("source.docx"));
    let path = dir.join(format!("{}.dotx", confirmed.id));
    let delete = |revision: &str| template_pkg::delete_dotx_template(&dir, &confirmed.id, revision);

    // An external edit changes only metadata, so shellHash alone cannot protect the delete.
    let bytes = fs::read(&path).unwrap();
    let shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    let mut meta = shell.existing_meta.clone().unwrap();
    meta.profile.name = "Changed elsewhere".into();
    let changed = template_pkg::write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    fs::write(&path, &changed).unwrap();
    let current = template_pkg::read_dotx_entry_from_bytes(&changed).unwrap();
    assert_eq!(current.shell_hash, confirmed.shell_hash);

    for revision in ["  ", confirmed.template_revision.as_deref().unwrap()] {
        assert_eq!(
            delete(revision).unwrap_err(),
            template_pkg::TEMPLATE_CAS_CONFLICT_MSG
        );
        assert_eq!(fs::read(&path).unwrap(), changed);
    }
    let fresh_revision = current.template_revision.as_deref().unwrap();
    assert!(delete(fresh_revision).unwrap());
    assert!(!path.exists());
    assert_eq!(
        delete(fresh_revision).unwrap_err(),
        template_pkg::TEMPLATE_CAS_CONFLICT_MSG
    );
}

fn archive_for_delivery(tmp: &Path) -> (PathBuf, DotxTemplateEntry) {
    let author = TempTestDir::new("template_author");
    let dir = author.path().join("library");
    let src = author.path().join("private_source.docx");
    let entry = save_source(&dir, &src);
    assert_eq!(
        entry.slot_meta.as_ref().unwrap().source_selection,
        Some(selection())
    );
    assert_eq!(entry.fields.as_ref().unwrap()[0].key, "client");
    let audit = audit_dotx_template_leak_inner(
        &dir,
        TemplateLeakAuditRequest {
            template_id: Some(entry.id.clone()),
            expected_revision: entry.template_revision.clone(),
            profile_override: Some(entry.profile.clone()),
            net_package: Some(true),
            strip_metadata: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let path = tmp.join("detached.odtpl");
    export_odtpl_template_inner(
        &dir,
        &entry.id,
        path.to_str().unwrap(),
        entry.template_revision.as_deref(),
        Some(&entry.profile),
        Some(true),
        None,
    )
    .unwrap();
    let exported = fs::read(&path).unwrap();
    assert_eq!(
        audit.template_revision,
        Some(template_pkg::compute_template_revision(&exported))
    );
    let mut zip = ZipArchive::new(Cursor::new(exported)).unwrap();
    for i in 0..zip.len() {
        let mut part = zip.by_index(i).unwrap();
        assert!(!part.name().ends_with(".docx"));
        let mut bytes = vec![];
        part.read_to_end(&mut bytes).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("PRIVATE_") && !text.contains("private_source.docx"));
    }
    // The author's source, library, and snapshot cache disappear together.
    drop(author);
    assert!(!src.exists() && !dir.exists());
    (path, entry)
}

fn write_document(dir: &Path, entry: &DotxTemplateEntry, path: &Path, client: &str, count: usize) {
    let mut blocks = vec![
        DocBlock::Toc {
            id: "contents".into(),
            title: Some("Contents".into()),
            max_level: Some(2),
        },
        DocBlock::Heading {
            id: "heading".into(),
            text: "Report section".into(),
            level: 1,
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: Some(false),
        },
    ];
    blocks.extend((0..count).map(|i| DocBlock::Paragraph {
        artwork: None,
        id: format!("p{i}"),
        layout_ref: None,
        runs: vec![TextRun::plain(format!("Edited line {i}"))],
        indent: Some(false),
        align: None,
    }));
    let doc = DocDocument {
        id: format!("doc-{client}"),
        title: "Report".into(),
        style_profile_id: entry.id.clone(),
        blocks,
        fields: Some(BTreeMap::from([("client".into(), client.into())])),
        updated_at: "2026-12-19T00:00:00Z".into(),
    };
    let embed = resolve_od_dotx_write_mode(
        Some(dir),
        &entry.id,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        Some("suppress"),
        Some(path),
        None,
        true,
    )
    .unwrap();
    od_format::write_od_file_with_template(
        path,
        &doc,
        &entry.profile,
        &BTreeMap::new(),
        &od_format::OdWriteOptions {
            existing_or_workspace_root: None,
            source_od_path: None,
            fallback_assets: None,
            create_new: true,
        },
        embed.as_borrow(),
    )
    .unwrap();
}

fn check_docx(path: &Path, entry: &DotxTemplateEntry, client: &str, other: &str, count: usize) {
    let reopened = od_format::read_od_file(path).unwrap();
    let native = reopened.native_template.as_ref().unwrap();
    assert_eq!(native.fields, entry.fields);
    assert_eq!(native.slot_meta, entry.slot_meta);
    assert_eq!(native.role_map, entry.role_map);
    assert_eq!(native.double_numbering, entry.double_numbering);
    let dotx = od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut reopened.document.clone()],
        &reopened.template_snapshot,
        Some(&entry.id),
        Some(&entry.shell_hash),
        None,
        None,
        Some(path),
    )
    .unwrap()
    .unwrap();
    let bytes = docx_compiler::compile_docx_with_native_shell_and_options(
        &reopened.document,
        &reopened.template_snapshot,
        &dotx,
        None,
        None,
        &docx_compiler::NativeShellCompileOptions {
            field_values: reopened.document.fields.as_ref(),
            ..Default::default()
        },
    )
    .unwrap();
    let xml = part_text(&bytes, "word/document.xml");
    let rels = part_text(&bytes, "word/_rels/document.xml.rels");
    assert_eq!(read_part(&bytes, "word/media/logo.png"), LOGO);
    assert!(rels.contains("media/logo.png") && xml.contains(r#"r:embed="rId3""#));
    assert!(xml.contains(r#"<w:gridSpan w:val="2""#) && xml.contains(r#"w:line="560""#));
    assert!(xml.contains(r#"w:top="1470""#) && xml.contains("w:headerReference"));
    assert!(xml.contains(r#"TOC \o "1-2" \h \z \u"#));
    assert!(xml.contains(r#"<w:hyperlink w:anchor="_Toc810""#));
    assert!(xml.contains(r#"w:name="_Toc810""#));
    assert_eq!(xml.matches("Report section").count(), 2);
    assert_eq!(xml.matches("Edited line ").count(), count);
    let header = part_text(&bytes, "word/header1.xml");
    assert!(rels.contains("header1.xml"));
    for story in [xml, header] {
        assert!(story.contains("DOCPROPERTY"));
        assert_eq!(story.matches(client).count(), 1);
        assert!(!story.contains(other));
        assert!(!story.contains("PRIVATE_"));
    }
}

#[test]
fn detached_import_keeps_layout_and_independent_fields_after_library_removal() {
    let tmp = TempTestDir::new("delivery_reopen");
    let (path, original) = archive_for_delivery(tmp.path());
    let library = TempTestDir::new("fresh_install");
    let imported = import_managed_odtpl_file(
        library.path(),
        &path,
        fs::metadata(&path).unwrap().len(),
        None,
    )
    .unwrap();
    assert_eq!(imported.role_map, original.role_map);
    assert_eq!(imported.fields, original.fields);
    assert_eq!(imported.slot_meta, original.slot_meta);
    let first = tmp.path().join("one.od");
    let second = tmp.path().join("two.od");
    write_document(library.path(), &imported, &first, "North", 1);
    write_document(library.path(), &imported, &second, "South", 90);
    drop(library);
    check_docx(&first, &imported, "North", "South", 1);
    check_docx(&second, &imported, "South", "North", 90);
}

#[test]
fn range_difference_needs_review_even_when_the_same_stories_survive() {
    let tmp = TempTestDir::new("delivery_attach");
    let dir = tmp.path().join("library");
    let src = tmp.path().join("source.docx");
    let entry = save_source(&dir, &src);
    // A rename rebakes the stored body tag, which must not lose its original range.
    let rename: StudioTemplateSaveRequest = serde_json::from_value(serde_json::json!({
        "name": "Renamed report",
        "category": "custom",
        "effectiveProfile": entry.profile,
        "templateId": entry.id,
        "expectedRevision": entry.template_revision,
        "applyToLibrary": true,
        "upgradeCurrentDocument": false,
    }))
    .unwrap();
    let renamed = save_studio_template_inner(&dir, rename).unwrap().entry;
    assert_eq!(renamed.slot_meta, entry.slot_meta);
    let report = align_attached_exemplar_inner(
        &dir,
        AttachExemplarAlignRequest {
            source_file_path: src.to_string_lossy().into_owned(),
            template_id: Some(entry.id),
            expected_shell_hash: Some(renamed.shell_hash),
            zone_selection: Some(StudioZoneSelection::UserTopLevelRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 4,
                excluded_ranges: vec![],
            }),
            ..Default::default()
        },
    )
    .unwrap();
    assert_ne!(report.status, "aligned");
    assert!(report
        .review_items
        .iter()
        .any(|v| v.kind == "zone_boundary_diff" && v.label.contains("排除项")));
}

#[test]
fn managed_import_rejects_invalid_range_metadata_and_foreign_profile_ids() {
    let tmp = TempTestDir::new("delivery_metadata");
    let (path, original) = archive_for_delivery(tmp.path());
    let bytes = fs::read(&path).unwrap();
    let shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    let mut meta = shell.existing_meta.clone().unwrap();
    let library = tmp.path().join("library");
    let import = |meta: &crate::models::DotxMetadata| {
        let package = template_pkg::write_sanitized_dotx_bytes(&shell, meta).unwrap();
        fs::write(&path, &package).unwrap();
        import_managed_odtpl_file(&library, &path, package.len() as u64, None)
    };
    for invalid in [
        StudioZoneSelection::AutoCompat,
        StudioZoneSelection::UserTopLevelRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 2,
            excluded_ranges: vec![],
        },
        StudioZoneSelection::UserTopLevelRange {
            start_child_idx: 1,
            end_child_idx_exclusive: 4,
            excluded_ranges: vec![BodyChildRange {
                start_child_idx: 3,
                end_child_idx_exclusive: 5,
            }],
        },
    ] {
        meta.slot_meta.as_mut().unwrap().source_selection = Some(invalid);
        assert!(import(&meta).unwrap_err().contains("来源选区"));
    }
    meta.slot_meta.as_mut().unwrap().source_selection = None;
    meta.profile.id = "other-template".into();
    assert!(import(&meta).unwrap_err().contains("样式标识"));
    assert!(!library.exists());
    // Legacy managed packages have no source coordinates.
    meta.profile.id = original.id.clone();
    let legacy = import(&meta).unwrap();
    assert_eq!(legacy.id, original.id);
    assert_eq!(legacy.slot_meta.unwrap().source_selection, None);
}
