use crate::common::xml::{attr_val, local_name_bytes};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use zip::ZipArchive;

pub(super) fn assert_valid_xml(xml: &str, label: &str) {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => panic!("Invalid XML in {label}: {e}\n{xml}"),
        }
    }
}

pub(super) fn assert_redline_part_references_closed(
    zip: &mut ZipArchive<File>,
    label: &str,
) -> Vec<String> {
    let read_entry_str = |z: &mut ZipArchive<File>, name: &str| -> String {
        let mut f = z
            .by_name(name)
            .unwrap_or_else(|e| panic!("{label}: missing ZIP entry {name}: {e}"));
        let mut s = String::new();
        f.read_to_string(&mut s).expect("read entry utf8");
        assert_valid_xml(&s, &format!("{label}:{name}"));
        s
    };

    let doc_xml = read_entry_str(zip, "word/document.xml");
    let rels_xml = read_entry_str(zip, "word/_rels/document.xml.rels");
    let ct_xml = read_entry_str(zip, "[Content_Types].xml");

    let mut rels_map: HashMap<String, String> = HashMap::new();
    let mut rdr = Reader::from_str(&rels_xml);
    loop {
        match rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Relationship" {
                    let id = attr_val(e, "Id").expect("Relationship missing Id");
                    let target = attr_val(e, "Target").expect("Relationship missing Target");
                    assert!(
                        rels_map.insert(id.clone(), target).is_none(),
                        "{label}: duplicate Relationship Id {id} in document.xml.rels"
                    );
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: rels XML error: {e}"),
            _ => {}
        }
    }

    let mut overrides: HashSet<String> = HashSet::new();
    let mut ct_rdr = Reader::from_str(&ct_xml);
    loop {
        match ct_rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Override" {
                    if let Some(pn) = attr_val(e, "PartName") {
                        overrides.insert(pn);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: Content_Types XML error: {e}"),
            _ => {}
        }
    }

    let mut referenced_rids: Vec<String> = Vec::new();
    let mut doc_rdr = Reader::from_str(&doc_xml);
    loop {
        match doc_rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"headerReference" || local == b"footerReference" {
                    if let Some(rid) = attr_val(e, "r:id") {
                        referenced_rids.push(rid);
                    }
                } else if local == b"blip" {
                    if let Some(rid) = attr_val(e, "r:embed") {
                        referenced_rids.push(rid);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: document.xml error: {e}"),
            _ => {}
        }
    }

    assert!(
        !referenced_rids.is_empty(),
        "{label}: expected at least one header/footer/blip rId reference"
    );

    let mut resolved_targets = Vec::new();
    for rid in referenced_rids {
        let target = rels_map.get(&rid).unwrap_or_else(|| {
            panic!("{label}: orphan rId `{rid}` missing from word/_rels/document.xml.rels")
        });
        let zip_path = format!("word/{}", target.trim_start_matches('/'));
        let mut entry = zip.by_name(&zip_path).unwrap_or_else(|_| {
            panic!("{label}: target `{zip_path}` for `{rid}` missing from ZIP archive")
        });
        if zip_path.ends_with(".xml") {
            let mut xml = String::new();
            entry.read_to_string(&mut xml).unwrap();
            assert_valid_xml(&xml, &format!("{label}:{zip_path}"));
            let part_name = format!("/{zip_path}");
            assert!(
                overrides.contains(&part_name),
                "{label}: Content_Types missing Override for `{part_name}`"
            );
            resolved_targets.push(xml);
        }
    }
    resolved_targets
}
