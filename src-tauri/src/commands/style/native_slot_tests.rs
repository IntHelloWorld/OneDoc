//! Writing snapshots are the only source after the master and original go away.
use super::*;
use crate::models::{
    DocBlock, DocDocument, DoubleNumberingReport, TemplateSlotFlowMode, TemplateSlotKind,
};
use crate::od_format::{resolve_native_shell_for_export, write_reviewed_od, OdWriteOptions};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::authoring::WRITING;
use crate::test_support::TempTestDir;
use serde_json::json;

fn seed(path: &Path, source_kind: &str, native: bool) -> crate::models::OdSaveResult {
    let mut style = preset_modern_report();
    style.id = "tpl-slot".into();
    style.header_footer.show_header = false;
    style.header_footer.show_footer = false;
    style.header_footer.show_page_number = false;
    let mut parts = crate::docx_compiler::build_builtin_shell_seed(&style).unwrap();
    parts.sect_pr_xml = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#.into();
    parts.headers.clear();
    parts.footers.clear();
    parts.doc_rels.clear();
    let numbering = DoubleNumberingReport {
        recommended_choice: "suppress".into(),
        ..Default::default()
    };
    let mut bytes =
        template_pkg::build_builtin_dotx_from_parts(parts, source_kind, Some(numbering)).unwrap();
    if native {
        let mut shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
        shell.prefix_xml = "<w:p><w:r><w:t>Before</w:t></w:r></w:p>".into();
        shell.suffix_xml = "<w:p><w:r><w:t>After</w:t></w:r></w:p>".into();
        shell.slot_meta.kind = TemplateSlotKind::BodyTag;
        shell.slot_meta.has_prefix = true;
        shell.slot_meta.has_suffix = true;
        shell.slot_meta.prefix_flow = Some(TemplateSlotFlowMode::InlineFlow);
        shell.slot_meta.suffix_flow = Some(TemplateSlotFlowMode::InlineFlow);
        let mut meta = shell.existing_meta.take().unwrap();
        // A reviewed native master never inherits the seed's built-in
        // role map. Its selected output styles were checked at conversion.
        if source_kind == WRITING {
            meta.role_map = Default::default();
        }
        meta.slot_meta = Some(shell.slot_meta.clone());
        meta.shell_hash = template_pkg::compute_shell_hash(&shell);
        bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    }
    let doc = DocDocument {
        id: "doc".into(),
        title: "Draft".into(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-27T12:00:00Z".into(),
        fields: None,
        blocks: vec![paragraph("Original")],
    };
    od_format::write_od_file_with_template(
        path,
        &doc,
        &style,
        &Default::default(),
        &OdWriteOptions {
            create_new: true,
            ..Default::default()
        },
        OdTemplateDotxWrite::Embed(&bytes),
    )
    .unwrap()
}

fn paragraph(text: &str) -> DocBlock {
    serde_json::from_value(json!({"type":"paragraph","id":"p","runs":[{"text":text}]})).unwrap()
}

#[test]
fn only_the_native_direct_writing_combination_forbids_removal() {
    let dir = TempTestDir::new("slot-compat");
    let path = dir.path().join("draft.od");
    for (kind, native, locked) in [
        ("external_dotx", true, false),
        (WRITING, false, false),
        (WRITING, true, true),
    ] {
        let file = path.with_file_name(format!("{kind}-{native}.od"));
        seed(&file, kind, native);
        let result = resolve_od_dotx_write_mode(
            None,
            "tpl-slot",
            Some(""),
            None,
            None,
            None,
            Some(&file),
            None,
            false,
        );
        if locked {
            assert!(result.err().unwrap().contains("OD_PROTECTED"));
        } else {
            assert!(matches!(result, Ok(OwnedOdDotxWrite::Clear)));
        }
    }
}

#[test]
fn detached_native_slot_pins_survive_writing_recovery_and_save_as() {
    let dir = TempTestDir::new("slot-guard");
    let path = dir.path().join("draft.od");
    let target = dir.path().join("copy.od");
    let saved = seed(&path, WRITING, true);
    let original = fs::read(&path).unwrap();
    let bytes = od_format::load_od_template_dotx(&path).unwrap().unwrap();
    let entry = saved.writing_template.unwrap();
    let style = &entry.profile;
    let pins = |id, hash, rev, mode| {
        resolve_od_dotx_write_mode(
            None,
            &style.id,
            id,
            hash,
            rev,
            mode,
            Some(&target),
            Some(&path),
            false,
        )
    };
    let id = Some(entry.id.as_str());
    let hash = Some(entry.shell_hash.as_str());
    let rev = entry.template_revision.as_deref();
    for result in [
        pins(Some("other"), hash, rev, None),
        pins(None, hash, rev, None),
        pins(id, Some("wrong"), rev, None),
        pins(id, hash, None, None),
        pins(id, hash, rev, Some("native")),
    ] {
        assert!(result.err().unwrap().contains("OD_PROTECTED"));
    }
    let inherit = pins(id, hash, rev, Some("suppress")).unwrap();
    let mut doc = saved.document;
    doc.blocks[0] = paragraph("Edited");
    let save = |out: &Path, doc: &DocDocument, mode, style: &crate::models::StyleProfile| {
        write_reviewed_od(
            out,
            doc,
            style,
            &Default::default(),
            &OdWriteOptions {
                source_od_path: Some(&path),
                ..Default::default()
            },
            mode,
            Some(&saved.disk_revision),
        )
    };
    let mut other = style.clone();
    other.typography.body.bold = !style.typography.body.bold;
    assert!(save(&path, &doc, OdTemplateDotxWrite::Clear, style).is_err());
    assert!(save(&target, &doc, OdTemplateDotxWrite::Embed(&bytes), style).is_err());
    assert!(save(&target, &doc, inherit.as_borrow(), &other).is_err());
    let mut invalid = doc.clone();
    invalid
        .blocks
        .push(serde_json::from_value(json!({"type":"section_break","id":"s"})).unwrap());
    assert!(save(&path, &invalid, inherit.as_borrow(), style).is_err());
    let checked = od_format::read_checked(&path).unwrap();
    let recover = |doc: &DocDocument, rev: Option<&str>| {
        checked.validate_recovery(
            &doc.id,
            rev,
            &od_format::document_to_od_xml(&doc.blocks, None),
        )
    };
    assert!(recover(&invalid, Some(&saved.disk_revision)).is_err());
    assert!(recover(&doc, None).is_err());
    recover(&doc, Some(&saved.disk_revision)).unwrap();
    let export = |doc: &mut DocDocument, id, style: &crate::models::StyleProfile| {
        resolve_native_shell_for_export(None, &mut [doc], style, id, hash, rev, None, Some(&path))
    };
    assert!(export(&mut invalid, id, style).is_err());
    assert!(export(&mut doc, Some(""), style).is_err());
    assert!(export(&mut doc, id, &other).is_err());
    assert_eq!(export(&mut doc, id, style).unwrap().unwrap(), bytes);
    assert!(!target.exists());
    assert_eq!(fs::read(&path).unwrap(), original);
    for file in [&target, &path] {
        let updated = save(file, &doc, inherit.as_borrow(), style).unwrap();
        assert_eq!(updated.manifest.format, "onedoc-protected-document");
        assert_eq!(
            updated.manifest.required_capabilities.unwrap(),
            ["native-slot-v1"]
        );
        assert_eq!(
            updated.writing_template.unwrap().template_revision,
            entry.template_revision
        );
        assert_eq!(
            od_format::load_od_template_dotx(file).unwrap().unwrap(),
            bytes
        );
        let reopened = od_format::read_od_file(file).unwrap();
        assert!(reopened.doc_xml.contains("Edited"));
        assert!(!reopened.doc_xml.contains("Before") && !reopened.doc_xml.contains("After"));
    }
}

#[test]
fn native_slot_requires_matching_manifest_snapshot_and_revision_even_for_partial_reads() {
    use crate::common::zip_guard::{read_archive_entries_safely, ZipLimits};
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

    let dir = TempTestDir::new("slot-manifest");
    let path = dir.path().join("draft.od");
    let saved = seed(&path, WRITING, true);
    let mut reader = ZipArchive::new(Cursor::new(fs::read(&path).unwrap())).unwrap();
    let parts =
        read_archive_entries_safely(&mut reader, ".od", ZipLimits::default_archive(), |_| true)
            .unwrap();
    let manifest: serde_json::Value = serde_json::from_slice(&parts["manifest.json"]).unwrap();
    assert_eq!(
        manifest["nativeSlotRevision"],
        saved.writing_template.unwrap().template_revision.unwrap()
    );
    let reject = |stamp: &serde_json::Value, template: Option<&[u8]>| {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let serialized = serde_json::to_vec(stamp).unwrap();
        for (name, bytes) in &parts {
            let data: &[u8] = match name.as_str() {
                "template.dotx" => match template {
                    Some(bytes) => bytes,
                    None => continue,
                },
                "manifest.json" => &serialized,
                _ => bytes,
            };
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        let broken = dir.path().join("broken.od");
        fs::write(&broken, zip.finish().unwrap().into_inner()).unwrap();
        assert!(od_format::read_od_file(&broken).is_err());
        assert!(od_format::load_od_template_dotx(&broken).is_err());
        assert!(od_format::load_od_assets_map(&broken).is_err());
        assert!(od_format::extract_od_text(&broken).is_err());
    };
    let original = &parts["template.dotx"];
    reject(&manifest, None);
    let ordinary = dir.path().join("ordinary.od");
    seed(&ordinary, WRITING, false);
    let unrelated = od_format::load_od_template_dotx(&ordinary)
        .unwrap()
        .unwrap();
    reject(&manifest, Some(&unrelated));
    let changed = with_document_numbering(original.clone(), "native").unwrap();
    template_pkg::validate_managed_odtpl_bytes(&changed).unwrap();
    reject(&manifest, Some(&changed));
    let mut missing = manifest.clone();
    missing
        .as_object_mut()
        .unwrap()
        .remove("nativeSlotRevision");
    reject(&missing, Some(original));
    missing["format"] = json!(od_format::OD_FORMAT);
    missing
        .as_object_mut()
        .unwrap()
        .remove("requiredCapabilities");
    reject(&missing, Some(original));
    let mut mixed = manifest.clone();
    mixed["requiredCapabilities"] = json!(["native-slot-v1", "fixed-edges-v1"]);
    reject(&mixed, Some(original));
    let mut unknown = manifest;
    unknown["requiredCapabilities"] = json!(["native-slot-v2"]);
    reject(&unknown, Some(original));
}
