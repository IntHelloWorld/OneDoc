use super::*;
use crate::test_support::TempTestDir;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Object, Stream};
use std::fs;

fn build_text_pdf_bytes(page_texts: &[&str]) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Courier",
    });
    let resources_id = doc.add_object(dictionary! {
        "Font" => dictionary! {
            "F1" => font_id,
        },
    });

    let mut kids: Vec<Object> = Vec::new();
    for text in page_texts {
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 14.into()]),
                Operation::new("Td", vec![72.into(), 720.into()]),
                Operation::new("Tj", vec![Object::string_literal(*text)]),
                Operation::new("ET", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
        });
        kids.push(page_id.into());
    }

    let pages = dictionary! {
        "Type" => "Pages",
        "Kids" => kids,
        "Count" => page_texts.len() as i64,
        "Resources" => resources_id,
        "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
    };
    doc.objects.insert(pages_id, Object::Dictionary(pages));
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let mut out = Vec::new();
    doc.save_to(&mut out).expect("save_to failed");
    out
}

#[test]
fn test_extract_pdf_round_trip() {
    let tmp_dir = TempTestDir::new("onedoc_pdf_reader_test");
    let dir = tmp_dir.path();

    let pdf_path = dir.join("sample.pdf");
    let bytes = build_text_pdf_bytes(&["OneDoc Page One", "Second Page Content"]);
    fs::write(&pdf_path, bytes).unwrap();

    let pages = extract_pdf_pages(&pdf_path.to_string_lossy()).expect("extract_pdf_pages");
    assert_eq!(pages.len(), 2);
    assert_eq!(pages[0].0, 1);
    assert!(pages[0].1.contains("OneDoc Page One"));
    assert_eq!(pages[1].0, 2);
    assert!(pages[1].1.contains("Second Page Content"));

    let full = extract_pdf_text(&pdf_path.to_string_lossy()).expect("extract_pdf_text");
    assert!(full.contains("--- 第 1 页 ---\nOneDoc Page One"));
    assert!(full.contains("--- 第 2 页 ---\nSecond Page Content"));
}

#[test]
fn test_scanned_and_encrypted_pdf_errors() {
    let tmp_dir = TempTestDir::new("onedoc_pdf_err_test");
    let dir = tmp_dir.path();

    // Scanned / image-only PDF (no text operators, only an Image XObject)
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let img_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => 10,
            "Height" => 10,
            "ColorSpace" => "DeviceGray",
            "BitsPerComponent" => 8,
        },
        vec![0u8; 100],
    ));
    let resources_id = doc.add_object(dictionary! {
        "XObject" => dictionary! { "Im1" => img_id },
    });
    let content = Content {
        operations: vec![Operation::new("Do", vec!["Im1".into()])],
    };
    let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "Contents" => content_id,
    });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    let scanned_path = dir.join("scanned.pdf");
    doc.save(&scanned_path).unwrap();

    let err = extract_pdf_text(&scanned_path.to_string_lossy()).unwrap_err();
    assert!(err.contains("扫描件") || err.contains("图片"));

    // Encrypted PDF marker
    let mut enc_doc = Document::load_mem(&build_text_pdf_bytes(&["Secret"])).unwrap();
    let enc_dict_id = enc_doc.add_object(dictionary! {
        "Filter" => "Standard",
        "V" => 2,
        "R" => 3,
        "Length" => 128,
        "P" => -3904,
        "O" => Object::string_literal("owner_hash_placeholder_32_bytes_"),
        "U" => Object::string_literal("user_hash_placeholder_32_bytes__"),
    });
    enc_doc.trailer.set("Encrypt", enc_dict_id);
    let enc_path = dir.join("encrypted.pdf");
    enc_doc.save(&enc_path).unwrap();

    let enc_err = extract_pdf_text(&enc_path.to_string_lossy()).unwrap_err();
    assert!(enc_err.contains("加密"));
}

fn utf16be_pdf_string(text: &str) -> Object {
    let mut bytes = vec![0xFE, 0xFF];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_be_bytes());
    }
    Object::String(bytes, lopdf::StringFormat::Hexadecimal)
}

fn build_blank_pages_pdf(page_count: usize) -> (Document, Vec<ObjectId>, ObjectId) {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut kids = Vec::with_capacity(page_count);
    let mut page_ids = Vec::with_capacity(page_count);
    for _ in 0..page_count {
        let content_id = doc.add_object(Stream::new(dictionary! {}, Vec::new()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
        });
        kids.push(page_id.into());
        page_ids.push(page_id);
    }
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => page_count as i64,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    (doc, page_ids, catalog_id)
}

#[test]
fn test_extract_pdf_bookmark_pages_outlines_utf16be_actions_and_filter() {
    let (mut doc, page_ids, catalog_id) = build_blank_pages_pdf(4);

    let child_id = doc.add_object(dictionary! {
        "Title" => utf16be_pdf_string("odchild3"),
        "A" => dictionary! {
            "S" => "GoTo",
            "D" => vec![page_ids[3].into(), "Fit".into()],
        },
    });
    let uri_ignored_id = doc.add_object(dictionary! {
        "Title" => Object::string_literal("odexternal"),
        "A" => dictionary! {
            "S" => "URI",
            "URI" => Object::string_literal("https://example.com"),
        },
    });
    let skipped_toc_id = doc.add_object(dictionary! {
        "Title" => Object::string_literal("_Toc123456"),
        "Dest" => vec![page_ids[0].into(), "Fit".into()],
        "Next" => uri_ignored_id,
    });
    let item2_id = doc.add_object(dictionary! {
        "Title" => Object::string_literal("odsecond2"),
        "A" => dictionary! {
            "S" => "GoTo",
            "D" => vec![page_ids[2].into(), "XYZ".into(), 0.into(), 700.into(), 0.into()],
        },
        "First" => child_id,
        "Next" => skipped_toc_id,
    });
    let item1_id = doc.add_object(dictionary! {
        "Title" => utf16be_pdf_string("odfirst1"),
        "Dest" => vec![page_ids[0].into(), "XYZ".into(), 0.into(), 800.into(), 0.into()],
        "Next" => item2_id,
    });
    let outlines_id = doc.add_object(dictionary! {
        "First" => item1_id,
    });
    doc.get_dictionary_mut(catalog_id)
        .unwrap()
        .set("Outlines", outlines_id);

    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();

    let (pages, total) = extract_pdf_bookmark_pages(&bytes).expect("extract bookmarks");
    assert_eq!(total, 4);
    assert_eq!(pages.get("odfirst1"), Some(&1));
    assert_eq!(pages.get("odsecond2"), Some(&3));
    assert_eq!(pages.get("odchild3"), Some(&4));
    assert!(!pages.contains_key("_Toc123456"));
    assert!(!pages.contains_key("odexternal"));
}

#[test]
fn test_extract_pdf_bookmark_pages_dests_dict_and_name_tree_kids_fallback() {
    let (mut doc, page_ids, catalog_id) = build_blank_pages_pdf(3);

    let leaf_a = doc.add_object(dictionary! {
        "Names" => vec![
            Object::string_literal("odtree1"),
            vec![page_ids[0].into(), "Fit".into()].into(),
            Object::string_literal("NonOdIgnored"),
            vec![page_ids[1].into(), "Fit".into()].into(),
        ],
    });
    let indirect_dest = doc.add_object(dictionary! {
        "D" => vec![page_ids[2].into(), "XYZ".into(), 0.into(), 600.into(), 0.into()],
    });
    let leaf_b = doc.add_object(dictionary! {
        "Names" => vec![
            utf16be_pdf_string("odtree3"),
            indirect_dest.into(),
        ],
    });
    let dest_tree_root = doc.add_object(dictionary! {
        "Kids" => vec![leaf_a.into(), leaf_b.into()],
    });
    let names_dict = doc.add_object(dictionary! {
        "Dests" => dest_tree_root,
    });
    let cat_dests = doc.add_object(dictionary! {
        "odcat2" => vec![page_ids[1].into(), "Fit".into()],
        "odviaoutline" => vec![page_ids[2].into(), "Fit".into()],
    });
    let outline_named = doc.add_object(dictionary! {
        "Title" => Object::string_literal("odoutlinebyref"),
        "Dest" => Object::string_literal("odcat2"),
    });
    let outline_goto_named = doc.add_object(dictionary! {
        "Title" => Object::string_literal("Readable Heading"),
        "A" => dictionary! {
            "S" => "GoTo",
            "D" => Object::string_literal("odviaoutline"),
        },
        "Next" => outline_named,
    });
    let outlines_id = doc.add_object(dictionary! {
        "First" => outline_goto_named,
    });

    let cat = doc.get_dictionary_mut(catalog_id).unwrap();
    cat.set("Names", names_dict);
    cat.set("Dests", cat_dests);
    cat.set("Outlines", outlines_id);

    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();

    let (pages, total) = extract_pdf_bookmark_pages(&bytes).expect("extract named dests");
    assert_eq!(total, 3);
    assert_eq!(pages.get("odtree1"), Some(&1));
    assert_eq!(pages.get("odcat2"), Some(&2));
    assert_eq!(pages.get("odoutlinebyref"), Some(&2));
    assert_eq!(pages.get("odtree3"), Some(&3));
    assert_eq!(pages.get("odviaoutline"), Some(&3));
    assert!(!pages.contains_key("NonOdIgnored"));
    assert!(!pages.contains_key("Readable Heading"));
}

#[test]
fn test_extract_pdf_bookmark_pages_cycle_guards_and_error_cases() {
    let (mut doc, page_ids, catalog_id) = build_blank_pages_pdf(2);

    let item1_id = doc.new_object_id();
    let item2_id = doc.new_object_id();
    doc.objects.insert(
        item1_id,
        Object::Dictionary(dictionary! {
            "Title" => Object::string_literal("odloop1"),
            "Dest" => vec![page_ids[0].into(), "Fit".into()],
            "First" => item2_id,
            "Next" => item2_id,
        }),
    );
    doc.objects.insert(
        item2_id,
        Object::Dictionary(dictionary! {
            "Title" => Object::string_literal("odloop2"),
            "Dest" => vec![page_ids[1].into(), "Fit".into()],
            "First" => item1_id,
            "Next" => item1_id,
        }),
    );
    let outlines_id = doc.add_object(dictionary! { "First" => item1_id });

    let kid_loop = doc.new_object_id();
    doc.objects.insert(
        kid_loop,
        Object::Dictionary(dictionary! {
            "Kids" => vec![kid_loop.into()],
            "Names" => vec![
                Object::string_literal("odnamecycle"),
                vec![page_ids[1].into(), "Fit".into()].into(),
            ],
        }),
    );
    let names_dict = doc.add_object(dictionary! { "Dests" => kid_loop });

    let cat = doc.get_dictionary_mut(catalog_id).unwrap();
    cat.set("Outlines", outlines_id);
    cat.set("Names", names_dict);

    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let (pages, total) = extract_pdf_bookmark_pages(&bytes).expect("cycle guard must terminate");
    assert_eq!(total, 2);
    assert_eq!(pages.get("odloop1"), Some(&1));
    assert_eq!(pages.get("odloop2"), Some(&2));
    assert_eq!(pages.get("odnamecycle"), Some(&2));

    assert!(extract_pdf_bookmark_pages(b"not a pdf").is_err());

    let (mut empty_doc, _, _) = build_blank_pages_pdf(0);
    let mut empty_bytes = Vec::new();
    empty_doc.save_to(&mut empty_bytes).unwrap();
    assert!(extract_pdf_bookmark_pages(&empty_bytes).is_err());
}
