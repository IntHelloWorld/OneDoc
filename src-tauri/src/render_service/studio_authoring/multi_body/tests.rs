use super::*;
use crate::common::fs_io::write_exclusive_new_file;
use crate::common::image::asset_bytes_to_data_uri;
use crate::common::zip_guard::{read_archive_entries_safely, ZipLimits};
use crate::models::{DoubleNumberingReport, MultiBodyOwner};
use crate::style_store::presets::preset_modern_report;
use crate::template_pkg::{self, authoring};
use serde_json::{json, Value};
use std::io::{Cursor, Write};
use std::path::PathBuf;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

mod persistence_tests;
mod word_tests;

const PROOF: &str = "PRIVATE_PROOF";
const EXAMPLE: &str = "PRIVATE_EXAMPLE";
const REPORT: &str = "PRIVATE_DIAGNOSTIC";
const FIELD: &str = "f_12345678123456781234567812345678";

fn shell() -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = "tpl-multi-body-test".into();
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let report = DoubleNumberingReport {
        recommended_choice: "suppress".into(),
        summary: REPORT.into(),
        sample_expected_heading: Some(REPORT.into()),
        ..Default::default()
    };
    template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, Some(report)).unwrap()
}

fn owner(i: usize, fixed: bool, blocks: Value) -> MasterOwner {
    MasterOwner {
        id: format!("r_{i:032x}"),
        lineage_key: format!("l_{i:032x}"),
        fixed,
        blocks: serde_json::from_value(blocks).unwrap(),
    }
}

fn png(pixel: u8) -> Vec<u8> {
    let mut data = Vec::new();
    let mut writer = png::Encoder::new(&mut data, 1, 1).write_header().unwrap();
    writer.write_image_data(&[pixel]).unwrap();
    writer.finish().unwrap();
    data
}

// Stable author IDs keep the master bytes reproducible across runs. The
// detached writing IDs below must change on every initialization.
fn synthetic(fields: bool) -> MasterBody {
    if !fields {
        return MasterBody {
            owners: vec![
                owner(
                    1,
                    false,
                    json!([{"type":"paragraph","id":"above","runs":[]}]),
                ),
                owner(
                    2,
                    true,
                    json!([{"type":"paragraph","id":"fixed","runs":[{"text":"2. Describe each package."}]}]),
                ),
                owner(
                    3,
                    false,
                    json!([{"type":"paragraph","id":"below","runs":[]}]),
                ),
            ],
            form: None,
            example_ids: vec![],
        };
    }
    let live = asset_bytes_to_data_uri("chart.png", &png(17));
    let private = asset_bytes_to_data_uri("example.png", &png(190));
    MasterBody {
        owners: vec![
            owner(1,true,json!([{"type":"paragraph","id":"cover","runs":[{"text":"Cover"}]}])),
            owner(2,false,json!([
                {"type":"paragraph","id":"answer","runs":[{"text":PROOF,"bold":true}]},
                {"type":"image","id":"chart","src":live,"alt":"Chart"}
            ])),
            owner(3,true,json!([
                {"type":"paragraph","id":"prompt","runs":[{"text":"Read the instructions."}]},
                {"type":"image","id":"logo","src":live,"alt":"Logo",
                    "layout":{"widthEmu":400,"heightEmu":300,"anchor":{"xEmu":1,"yEmu":2,
                        "horizontal":"page","vertical":"page","wrap":"none","zIndex":5}}}
            ])),
            owner(4,false,json!([
                {"type":"paragraph","id":"example","align":"center","runs":[{"text":EXAMPLE}]},
                {"type":"image","id":"draft-only","src":private}
            ])),
            owner(5,true,json!([
                {"type":"paragraph","id":"again","runs":[{"text":"Read the instructions."}]},
                {"type":"table","id":"report","headers":["Name","Data"],"rows":[[PROOF,""]],
                   "grid":{"cells":[{"row":1,"col":0,"colSpan":2}]}}
            ])),
            owner(6,false,json!([{"type":"paragraph","id":"last","runs":[{"text":"Plan"}]}])),
            owner(7,true,json!([{"type":"paragraph","id":"end","runs":[{"text":"End"}]}]))
        ],
        form: Some(serde_json::from_value(json!({
            "definitions":[{"key":FIELD,"label":"Name","initial":"Alex"}],
            "occurrences":[
                {"occurrenceId":format!("o_{:032x}",1),"key":FIELD,"blockId":"answer","start":0,"end":PROOF.len()},
                {"occurrenceId":format!("o_{:032x}",2),"key":FIELD,"blockId":"report","cell":{"row":1,"col":0},"start":0,"end":PROOF.len()}
            ]
        })).unwrap()),
        example_ids:vec!["example".into(),"draft-only".into()]
    }
}

type Parts = BTreeMap<String, Vec<u8>>;

fn parts(data: &[u8]) -> Parts {
    let mut zip = ZipArchive::new(Cursor::new(data)).unwrap();
    read_archive_entries_safely(&mut zip, "fixture", ZipLimits::default_archive(), |_| true)
        .unwrap()
}

fn repack(parts: &Parts) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in parts {
        let method = if name.starts_with("customXml/media/") {
            zip::CompressionMethod::Stored
        } else {
            zip::CompressionMethod::Deflated
        };
        let opts = SimpleFileOptions::default()
            .compression_method(method)
            .last_modified_time(zip::DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap());
        writer.start_file(name, opts).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn assert_refused(data: &[u8], instance: &WritingInstance) {
    let revision = compute_template_revision(data);
    assert!(open_master(data, &revision).is_err());
    assert!(verify_writing(
        data,
        &revision,
        &instance.initial.doc,
        &instance.initial.assets
    )
    .is_err());
}

#[test]
fn reproducible_masters_create_independent_checked_snapshots_without_private_content() {
    let layout = shell();
    for fields in [false, true] {
        let body = synthetic(fields);
        let bytes = build_master(&layout, &body).unwrap();
        assert_eq!(bytes, build_master(&shell(), &body).unwrap());
        let pin = compute_template_revision(&bytes);
        assert!(open_master(&bytes, &compute_template_revision(&layout)).is_err());
        let master = open_master(&bytes, &pin).unwrap();
        assert_eq!(master.body(), &body);
        assert_eq!(
            bytes,
            build_master(&master.0.shell_bytes, master.body()).unwrap()
        );
        let a = master
            .initialize_writing("Project", "2026-12-01T00:00:00Z")
            .unwrap();
        let b = master
            .initialize_writing("Project", "2026-12-01T00:00:00Z")
            .unwrap();
        assert_ne!(a.initial.doc.id, b.initial.doc.id);
        assert_ne!(a.revision, b.revision);
        assert_eq!(
            a.snapshot,
            package::seal(&master.0.shell_bytes, &a.initial).unwrap()
        );
        assert!(
            verify_writing(&a.snapshot, &b.revision, &a.initial.doc, &a.initial.assets).is_err()
        );
        assert!(
            verify_writing(&a.snapshot, &a.revision, &b.initial.doc, &b.initial.assets).is_err()
        );
        assert!(verify_writing(&bytes, &pin, &a.initial.doc, &a.initial.assets).is_err());
        assert!(open_master(&a.snapshot, &a.revision).is_err());
        for incompatible in [&bytes, &a.snapshot] {
            assert!(authoring::open(incompatible).is_err());
            assert!(authoring::library_entry(incompatible).is_err());
            assert!(authoring::writing::open(incompatible).is_err());
        }
        let xml = od_format::multi_body_to_xml(&a.initial.policy, &a.initial.doc).unwrap();
        let decoded =
            od_format::multi_body_from_xml(&a.initial.policy, &a.initial.doc, &xml).unwrap();
        let checked =
            verify_writing(&a.snapshot, &a.revision, &decoded, &a.initial.assets).unwrap();
        assert_eq!(checked.policy().owners.len(), if fields { 7 } else { 3 });
        assert_eq!(checked.policy().form.is_some(), fields);
        assert_eq!(checked.shell_bytes(), master.0.shell_bytes);
        let entry = template_pkg::read_dotx_entry_from_bytes(checked.shell_bytes()).unwrap();
        let report = entry.double_numbering.unwrap();
        assert!(report.summary.is_empty());
        assert_eq!(report.recommended_choice, "suppress");
        let master_parts = parts(&bytes);
        let writing_parts = parts(&a.snapshot);
        assert_eq!(
            master_parts
                .keys()
                .filter(|k| k.starts_with("customXml/media/"))
                .count(),
            if fields { 2 } else { 0 }
        );
        assert!(!writing_parts
            .keys()
            .any(|k| k.starts_with("customXml/media/")));
        for secret in [
            PROOF,
            EXAMPLE,
            REPORT,
            "draft-only",
            "masterJson",
            "multibody_master",
        ] {
            assert!(!xml.contains(secret));
            assert!(!writing_parts
                .values()
                .any(|v| String::from_utf8_lossy(v).contains(secret)));
        }
        if fields {
            assert_eq!(a.initial.assets.len(), 1);
            assert_eq!(a.initial.assets.values().next().unwrap(), &png(17));
            assert_eq!(a.initial.doc.fields.as_ref().unwrap()[FIELD], "Alex");
            assert!(
                matches!(&a.initial.doc.blocks[5],DocBlock::Paragraph{runs,align:Some(align),..} if runs.is_empty() && align=="center")
            );
            assert_eq!(xml.matches("Read the instructions.").count(), 2);
            let mut changed = a.initial.doc.clone();
            let DocBlock::Paragraph { runs, .. } = &mut changed.blocks[3] else {
                panic!()
            };
            runs[0].italic = Some(true);
            assert!(verify_writing(&a.snapshot, &a.revision, &changed, &a.initial.assets).is_err());
        } else {
            assert!(a.initial.assets.is_empty());
            assert!(matches!(
                checked.policy().owners[1],
                MultiBodyOwner::Fixed { .. }
            ));
            assert_eq!(xml.matches("2. Describe each package.").count(), 1);
        }
        // Opt in only for a disposable, ignored compatibility run.
        if let Some(path) = std::env::var_os("ONEDOC_MULTIBODY_FIXTURES") {
            let path = PathBuf::from(path);
            assert!(path.is_absolute());
            let path = path.canonicalize().unwrap();
            assert!(
                path.ends_with("workspace")
                    && path
                        .ancestors()
                        .nth(2)
                        .is_some_and(|p| p.ends_with(".agent-acceptance"))
            );
            let name = if fields {
                "master-with-fields.odtpl"
            } else {
                "master.odtpl"
            };
            write_exclusive_new_file(&path.join(name), &bytes).unwrap();
        }
    }
}

#[test]
fn recheck_the_envelope_inventory_bindings_and_relationships_even_with_a_fresh_pin() {
    let bytes = build_master(&shell(), &synthetic(true)).unwrap();
    let master = open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let a = master.initialize_writing("Project", "now").unwrap();
    for data in [&bytes, &a.snapshot] {
        let base = parts(data);
        assert_eq!(&repack(&base), data);
        for (path, from, to) in [
            ("customXml/item1.xml", "multi-body-v1", "multi-body-v2"),
            ("customXml/item1.xml", "inline-fields-v1", "other"),
            (
                "customXml/item1.xml",
                "metaVersion=\"4\"",
                "metaVersion=\"3\"",
            ),
            ("customXml/item1.xml", "purpose=", "bogus="),
            ("customXml/item1.xml", "multibody_", "direct_"),
            ("customXml/item1.xml", "tpl-multi-body-test", "tpl-other"),
            (
                "customXml/itemProps1.xml",
                "urn:onedoc:template:v4",
                "urn:onedoc:template:v2",
            ),
            (
                "customXml/_rels/item1.xml.rels",
                "itemProps1.xml",
                "invalid.xml",
            ),
            ("docProps/custom.xml", "tpl-multi-body-test", "wrong"),
            ("word/_rels/document.xml.rels", "styles.xml", "missing.xml"),
        ] {
            let mut edited = base.clone();
            let part = edited.get_mut(path).unwrap();
            let raw = std::str::from_utf8(part).unwrap();
            assert!(raw.contains(from), "{path} {from}");
            *part = raw.replacen(from, to, 1).into_bytes();
            assert_refused(&repack(&edited), &a);
        }
        let mut extra = base;
        extra.insert("customXml/original.docx".into(), b"private".to_vec());
        assert_refused(&repack(&extra), &a);
        let mut trailing = data.clone();
        trailing.extend_from_slice(b"private");
        assert_refused(&trailing, &a);
    }
    let mut missing = parts(&bytes);
    let media = missing
        .keys()
        .find(|k| k.starts_with("customXml/media/"))
        .unwrap()
        .clone();
    missing.remove(&media);
    assert_refused(&repack(&missing), &a);
    missing.insert(media, png(99));
    assert_refused(&repack(&missing), &a);
}

#[test]
fn a_changed_layout_or_truncated_editable_picture_cannot_pass_with_matching_names() {
    let bytes = build_master(&shell(), &synthetic(true)).unwrap();
    let master = open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let a = master.initialize_writing("Draft", "now").unwrap();
    let mut altered = parts(&a.snapshot);
    let item = altered.get_mut("customXml/item1.xml").unwrap();
    let raw = std::str::from_utf8(item).unwrap();
    assert!(raw.contains("suppress"));
    *item = raw.replacen("suppress", "native", 1).into_bytes();
    assert_refused(&repack(&altered), &a);

    let mut doc = a.initial.doc.clone();
    let mut assets = a.initial.assets.clone();
    let DocBlock::Image { src, .. } = &mut doc.blocks[2] else {
        panic!()
    };
    let bad = png(99)[..8].to_vec();
    *src = format!(
        "assets/{}.png",
        &crate::common::crypto::sha256_hex(&bad)[..16]
    );
    assets.insert(src.clone(), bad);
    assert!(verify_writing(&a.snapshot, &a.revision, &doc, &assets).is_err());
    doc.blocks.remove(2);
    verify_writing(&a.snapshot, &a.revision, &doc, &a.initial.assets).unwrap();
}

#[test]
fn examples_cannot_remove_a_section_or_a_linked_host() {
    let layout = shell();
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([
            {"type":"paragraph","id":"example","runs":[{"text":EXAMPLE}]},
            {"type":"section_break","id":"carrier","orientation":"landscape"},
            {"type":"paragraph","id":"live","runs":[]}
        ]),
    );
    build_master(&layout, &body).unwrap();
    body.example_ids.push("example".into());
    assert!(build_master(&layout, &body).unwrap_err().contains("分节"));
    let mut body = synthetic(true);
    for id in ["answer", "report", "draft-only", "unknown"] {
        body.example_ids.push(id.into());
        assert!(build_master(&layout, &body).is_err(), "{id}");
        body.example_ids.pop();
    }
    let mut body = synthetic(false);
    body.example_ids.push("fixed".into());
    assert!(build_master(&layout, &body).is_err());
}

#[test]
fn deny_missing_owners_unsafe_objects_and_excessive_packages_before_publication() {
    let layout = shell();
    let mut body = synthetic(false);
    body.owners[2].id = body.owners[0].id.clone();
    assert!(build_master(&layout, &body).is_err());
    let mut body = synthetic(true);
    for source in [
        "https://example.invalid/image.png",
        "assets/other.png",
        "data:image/png;base64,iVBORw0KGgo=",
    ] {
        let DocBlock::Image { src, .. } = &mut body.owners[3].blocks[1] else {
            panic!()
        };
        *src = source.into();
        assert!(build_master(&layout, &body).is_err());
    }
    let mut oversized = synthetic(false);
    let DocBlock::Paragraph { runs, .. } = &mut oversized.owners[1].blocks[0] else {
        panic!()
    };
    runs[0].text = "x".repeat(template_pkg::MAX_CUSTOM_XML_EXTENSION_BYTES);
    assert!(build_master(&layout, &oversized).is_err());
    let mut oversized = synthetic(false);
    for n in 0..64 {
        let src = asset_bytes_to_data_uri("chart.png", &png(n));
        oversized.owners[1].blocks.push(
            serde_json::from_value(json!({
                "type":"image","id":format!("chart-{n}"),"src":src
            }))
            .unwrap(),
        );
    }
    assert!(build_master(&layout, &oversized).is_err());
    let oversized = vec![0; template_pkg::MAX_DOTX_ARCHIVE_BYTES as usize + 1];
    assert!(open_master(&oversized, &compute_template_revision(&oversized)).is_err());
}

#[test]
fn ordinary_and_edge_masters_reencode_unchanged_and_cannot_impersonate_v4() {
    let layout = shell();
    let blocks = synthetic(false)
        .owners
        .into_iter()
        .flat_map(|o| o.blocks)
        .collect::<Vec<_>>();
    let edge = authoring::writing::Protection {
        prefix_ids: vec!["above".into()],
        suffix_ids: vec![],
        editable_field_keys: vec![],
    };
    for protection in [None, Some(edge)] {
        let bytes = authoring::encode(&layout, blocks.clone(), protection, None).unwrap();
        let old = authoring::open(&bytes).unwrap();
        assert_eq!(
            bytes,
            authoring::encode(&old.writing_bytes, old.blocks, old.protection, old.form).unwrap()
        );
        assert!(open_master(&bytes, &compute_template_revision(&bytes)).is_err());
    }
    for kind in [package::MASTER, package::WRITING] {
        let mut fake = parts(&layout);
        let item = fake.get_mut("customXml/item1.xml").unwrap();
        *item = std::str::from_utf8(item)
            .unwrap()
            .replace(authoring::WRITING, kind)
            .into_bytes();
        assert!(template_pkg::validate_managed_odtpl_bytes(&repack(&fake)).is_err());
    }
}
