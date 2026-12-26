use super::*;
use lopdf::dictionary;

fn sample(pairs: usize, aliases: usize, cycle: bool, declared: i64) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages = doc.new_object_id();
    let stream = doc.add_object(lopdf::Stream::new(
        dictionary! {},
        b"0 0 10 10 re f".to_vec(),
    ));
    let first = doc.add_object(dictionary! {"Type"=>"Page","Parent"=>pages, "Contents"=>stream});
    let last = doc.add_object(dictionary! {"Type"=>"Page","Parent"=>pages});
    doc.objects.insert(pages,Object::Dictionary(dictionary!{
        "Type"=>"Pages","Kids"=>vec![Object::Reference(first),Object::Reference(last)],"Count"=>declared,
    }));
    let mut entries = vec![];
    for i in 0..pairs {
        entries.push(Object::string_literal("odprobe"));
        let page = if i == 0 { first } else { last };
        entries.push(Object::Array(vec![
            page.into(),
            Object::Name(b"Fit".to_vec()),
        ]));
    }
    let leaf = doc.add_object(dictionary! {"Names"=>entries});
    let branch = doc.add_object(dictionary! {"Kids"=>vec![Object::Reference(leaf)]});
    let mut catalog = dictionary! {
        "Type"=>"Catalog","Pages"=>pages,"Names"=>dictionary!{"Dests"=>branch},
        "Dests"=>dictionary!{"odalt"=>vec![Object::Reference(last),Object::Name(b"Fit".to_vec())]},
    };
    let mut previous = None;
    for _ in 0..aliases {
        let id = doc.new_object_id();
        let mut item = dictionary! {
            "Title"=>Object::string_literal("ODPROBE"),
            "A"=>dictionary!{"S"=>"GoTo","D"=>Object::string_literal("odprobe")},
        };
        if let Some(other) = previous {
            item.set("Next", Object::Reference(other));
        }
        if cycle {
            item.set("Next", id);
        }
        doc.objects.insert(id, Object::Dictionary(item));
        previous = Some(id);
    }
    if let Some(first) = previous {
        catalog.set("Outlines", dictionary! {"First"=>first});
    }
    let root = doc.add_object(catalog);
    doc.trailer.set("Root", root);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn definition_and_reference_describe_one_target_but_keep_duplicate_occurrences() {
    let required = BTreeSet::from(["odprobe", "odalt"]);
    let observation = observe(&sample(1, 1, false, 2), &required).unwrap();
    assert_eq!(observation.pages, 2);
    assert_eq!(
        observation.destinations,
        [("odalt".into(), 2), ("odprobe".into(), 1)]
    );
    let repeated = observe(&sample(1, 2, false, 2), &required).unwrap();
    assert_eq!(repeated.destinations.len(), 3);
    let repeated = observe(&sample(2, 0, false, 2), &BTreeSet::from(["odprobe"])).unwrap();
    assert_eq!(
        repeated.destinations,
        [("odprobe".into(), 1), ("odprobe".into(), 2)]
    );
}

#[test]
fn unreadable_page_trees_conflicting_names_cycles_and_partial_outputs_fail() {
    let names = BTreeSet::from(["odprobe"]);
    assert!(observe(&sample(1, 1, false, 3), &names).is_err());
    assert!(observe(&sample(1, 1, true, 2), &names).is_err());
    assert!(observe(&sample(2, 1, false, 2), &names).is_err());
    assert!(observe(&sample(0, 1, false, 2), &names).is_err());
    let mut bytes = sample(1, 1, false, 2);
    bytes.truncate(bytes.len() - 5);
    assert!(observe(&bytes, &names).is_err());
}

#[test]
fn missing_page_streams_and_dangling_references_are_not_valid_output() {
    for contents in [
        None,
        Some(Object::Reference((999, 0))),
        Some(Object::Integer(3)),
        Some(Object::Array(vec![Object::Reference((999, 0))])),
    ] {
        let mut doc = Document::load_mem(&sample(1, 0, false, 2)).unwrap();
        let page = doc.get_pages()[&1];
        let page = doc.get_object_mut(page).unwrap().as_dict_mut().unwrap();
        page.remove(b"Contents");
        if let Some(value) = contents {
            page.set("Contents", value);
        }
        let mut bytes = vec![];
        doc.save_to(&mut bytes).unwrap();
        assert!(observe(&bytes, &BTreeSet::new()).is_err());
    }
}

#[test]
fn counts_live_links_to_each_page_independently_from_outline_targets() {
    let mut doc = Document::load_mem(&sample(1, 1, false, 2)).unwrap();
    let ids = doc.get_pages();
    let page = doc.get_object_mut(ids[&1]).unwrap().as_dict_mut().unwrap();
    page.set("Annots", vec![
        Object::Dictionary(dictionary!{
            "Subtype"=>"Link","A"=>dictionary!{"S"=>"GoTo","D"=>Object::string_literal("odprobe")},
        }),
        Object::Dictionary(dictionary!{
            "Subtype"=>"Link","Dest"=>vec![Object::Reference(ids[&2]),Object::Name(b"Fit".to_vec())],
        }),
    ]);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    let checked = observe(&bytes, &BTreeSet::from(["odprobe"])).unwrap();
    assert_eq!(checked.link_counts, HashMap::from([(1, 1), (2, 1)]));
}
