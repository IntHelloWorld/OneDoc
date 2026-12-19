use super::*;
use crate::models::DotxMetadata;
use crate::ooxml::spec::{PKG_RELS_NS, R_NS, W_NS};
use crate::template_pkg::{
    build_editable_docx_from_dotx, compute_shell_hash, compute_template_revision,
    load_pinned_dotx_snapshot, pin_dotx_snapshot, read_dotx_entry_from_bytes,
    resolve_native_shell_bytes_by_revision, resolve_native_shell_bytes_pinned,
    sanitize_source_word_bytes, sanitize_source_word_bytes_with_mode, save_dotx_template,
    validate_managed_odtpl_bytes, validate_template_dotx_bytes, write_sanitized_dotx_bytes,
    SanitizedDotxShell, SlotExtractionRequest, ONEDOC_META_VERSION,
};
use crate::test_support::TempTestDir;
use std::fs;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const ID: &str = "inline-object-guard";
const DOC: &str = "word/document.xml";
const RELS: &str = "word/_rels/document.xml.rels";
const NATIVE: &str = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>"#;

fn zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for &(path, data) in parts {
        writer
            .start_file(path, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn source() -> Vec<u8> {
    let ns = format!(
        r#"xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:foreign""#
    );
    let paragraph = format!(
        r#"<w:p><w:r><w:t>before</w:t></w:r>
        <w:r><o:OLEObject Type="Link" r:id="external"><o:LockedField>secret</o:LockedField></o:OLEObject></w:r>
        <w:r><x:OLEObject r:id="absent"/></w:r>
        <w:r><x:ObJeCt><w:t>secret</w:t></x:ObJeCt></w:r>
        <w:r><w:object><w:objectEmbed r:id="package"/></w:object></w:r>
        <w:r><x:OBJECTEMBED r:id="package"/><w:objectLink r:id="absent"/></w:r>
        {NATIVE}<w:r><w:t>after (1)</w:t></w:r></w:p>"#
    );
    let doc = format!(
        r#"<w:document {ns}><w:body>{paragraph}<w:p><w:r><w:t>replace</w:t></w:r></w:p>{paragraph}<w:sectPr>
        <w:headerReference w:type="default" r:id="head"/>
        <w:footerReference w:type="default" r:id="foot"/>
        </w:sectPr></w:body></w:document>"#
    );
    let header = format!("<w:hdr {ns}>{paragraph}</w:hdr>");
    let footer = format!("<w:ftr {ns}>{paragraph}</w:ftr>");
    let rels = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}">
        <Relationship Id="head" Type="{R_NS}/header" Target="header1.xml"/>
        <Relationship Id="foot" Type="{R_NS}/footer" Target="footer1.xml"/>
        <Relationship Id="external" Type="{R_NS}/oleObject" Target="https://invalid.example/link" TargetMode="External"/>
        <Relationship Id="package" Type="{R_NS}/package" Target="embeddings/data.bin"/>
        </Relationships>"#
    );
    let fonts = format!(
        r#"<w:fonts {ns}><w:font w:name="Test"/><o:OLEObject><w:t>secret</w:t></o:OLEObject><x:OLEObject/></w:fonts>"#
    );
    zip(&[
        (DOC, doc.as_bytes()),
        (RELS, rels.as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/footer1.xml", footer.as_bytes()),
        ("word/fontTable.xml", fonts.as_bytes()),
        ("word/embeddings/data.bin", b"inert"),
    ])
}

fn save(shell: &SanitizedDotxShell) -> Vec<u8> {
    let meta = DotxMetadata {
        template_id: ID.into(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json"))
            .unwrap(),
        role_map: Default::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    write_sanitized_dotx_bytes(shell, &meta).unwrap()
}

fn clean() -> Vec<u8> {
    let shell =
        sanitize_source_word_bytes_with_mode(&source(), SlotExtractionRequest::user_range(1, 2))
            .unwrap();
    save(&shell)
}

fn modified(package: &[u8], path: &str, change: impl FnOnce(String) -> Vec<u8>) -> Vec<u8> {
    let mut files = ZipArchive::new(Cursor::new(package)).unwrap();
    let mut entries = Vec::new();
    let mut previous = String::new();
    for i in 0..files.len() {
        let mut f = files.by_index(i).unwrap();
        if f.name() == path {
            f.read_to_string(&mut previous).unwrap();
        } else {
            let mut data = vec![];
            f.read_to_end(&mut data).unwrap();
            entries.push((f.name().to_owned(), data));
        }
    }
    entries.push((path.into(), change(previous)));
    zip(&entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect::<Vec<_>>())
}

#[test]
fn source_strips_unbound_linked_and_standalone_objects_in_all_retained_stories() {
    let package = clean();
    let (shell, entry) = validate_managed_odtpl_bytes(&package).unwrap();
    for story in [
        &shell.prefix_xml,
        &shell.suffix_xml,
        &shell.headers["word/header1.xml"],
        &shell.footers["word/footer1.xml"],
    ] {
        assert!(story.contains("before") && story.contains("after (1)"));
        assert!(story.contains("<m:oMath") && story.contains("<m:t>x</m:t>"));
        assert!(!story.to_ascii_lowercase().contains("object"));
        assert!(!story.contains("secret") && !story.contains("replace"));
    }
    let fonts = shell.font_table_xml.unwrap();
    assert!(fonts.contains("Test") && !fonts.contains("secret") && !fonts.contains("OLEObject"));
    assert!(shell
        .doc_rels
        .iter()
        .all(|r| !is_object_relation(&r.rel_type)));
    assert_eq!(entry.id, ID);
    let mut archive = ZipArchive::new(Cursor::new(&package)).unwrap();
    for i in 0..archive.len() {
        let mut part = archive.by_index(i).unwrap();
        assert!(!is_embedding_path(part.name()));
        let mut xml = String::new();
        part.read_to_string(&mut xml).unwrap();
        assert!(!xml.contains("invalid.example"));
    }
    build_editable_docx_from_dotx(&package).unwrap();
}

#[test]
fn managed_rejects_orphans_before_store_pin_edit_copy_and_reuse() {
    let dir = TempTestDir::new("od_embedded_guard");
    let package = clean();
    let entry = read_dotx_entry_from_bytes(&package).unwrap();
    let dirty = modified(&package, "word/embeddings/orphan.bin", |_| {
        b"inert".to_vec()
    });
    assert!(validate_managed_odtpl_bytes(&dirty)
        .unwrap_err()
        .contains("嵌入对象"));
    assert!(validate_template_dotx_bytes(&dirty).is_err());
    assert!(read_dotx_entry_from_bytes(&dirty).is_err());
    assert!(save_dotx_template(dir.path(), ID, &dirty).is_err());
    assert!(pin_dotx_snapshot(dir.path(), ID, &entry.shell_hash, &dirty).is_err());
    assert!(build_editable_docx_from_dotx(&dirty).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    let path = pin_dotx_snapshot(dir.path(), ID, &entry.shell_hash, &package).unwrap();
    // A clean cached shell must not mask a dirty document snapshot.
    let error = resolve_native_shell_bytes_pinned(
        Some(dir.path()),
        ID,
        Some(ID),
        Some(&entry.shell_hash),
        || Ok(Some(dirty.clone())),
    )
    .unwrap_err();
    assert!(error.contains("嵌入对象"));
    let revision = compute_template_revision(&dirty);
    let error = resolve_native_shell_bytes_by_revision(
        Some(dir.path()),
        ID,
        Some(ID),
        Some(&entry.shell_hash),
        Some(&revision),
        || Ok(Some(dirty.clone())),
    )
    .unwrap_err();
    assert!(error.contains("嵌入对象"));
    fs::write(path, &dirty).unwrap();
    assert!(load_pinned_dotx_snapshot(dir.path(), ID, &entry.shell_hash).is_err());
    fs::write(dir.path().join(format!("{ID}.dotx")), &dirty).unwrap();
    assert!(
        resolve_native_shell_bytes_pinned(Some(dir.path()), ID, Some(ID), None, || Ok(None))
            .is_err()
    );

    // Explicit source mode rebuilds the archive, even when the Word file
    // happens to contain a OneDoc metadata part.
    let source = sanitize_source_word_bytes(&dirty).unwrap();
    let rebuilt = save(&source);
    validate_managed_odtpl_bytes(&rebuilt).unwrap();
    assert!(!ZipArchive::new(Cursor::new(rebuilt))
        .unwrap()
        .file_names()
        .any(is_embedding_path));
}

#[test]
fn managed_checks_binary_parts_and_declarations_without_relying_on_retained_ids() {
    let package = clean();
    for (name, data) in [
        ("Custom/EmBeDdInGs/hidden.dat", b"inert".as_slice()),
        ("word/media/hidden.BIN", b"inert"),
        ("word/media/hidden.png", &OLE2_MAGIC),
        ("customXml/attachment.dat", b"PK\x03\x04"),
        ("word/_rels/unused.xml.rels", br#"<Relationships><Relationship Type="urn:r/oleObj&#101;ct" TargetMode="External" Target="https://invalid.example/"/></Relationships>"#),
        ("_rels/unknown.rels", br#"<Relationships><Relationship Type="urn:r/PACKAGE"/></Relationships>"#),
        ("word/orphan.xml", br#"<z:OLEObject xmlns:z="urn:spoof" Type="Link"/>"#),
    ] {
        let dirty = modified(&package, name, |_| data.to_vec());
        assert!(validate_managed_odtpl_bytes(&dirty).unwrap_err().contains("嵌入对象"), "{name}");
    }
    for (path, end, tag) in [
        (
            "[Content_Types].xml",
            "</Types>",
            r#"<Default Extension="dat" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>"#,
        ),
        (DOC, "</w:body>", r#"<w:p><w:r><w:objectLink/></w:r></w:p>"#),
    ] {
        let dirty = modified(&package, path, |xml| {
            xml.replace(end, &format!("{tag}{end}")).into_bytes()
        });
        assert!(
            validate_managed_odtpl_bytes(&dirty)
                .unwrap_err()
                .contains("嵌入对象"),
            "{path}"
        );
    }
}
