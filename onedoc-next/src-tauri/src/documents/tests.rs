use super::*;
use crate::document::{DocBlock, DocumentFormat};
use crate::templates;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::path::PathBuf;
use tempfile::tempdir;

const ID_A: &str = "doc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ID_B: &str = "doc_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ID_C: &str = "doc_cccccccccccccccccccccccccccccccc";

fn draft(id: &str, name: &str) -> Document {
    Document {
        format: DocumentFormat::Native,
        version: 1,
        id: id.to_owned(),
        name: name.to_owned(),
        template: validation::decode(include_bytes!("../../../resources/report.json")).unwrap(),
        blocks: vec![],
    }
}

fn images() -> Vec<DocBlock> {
    let mut response: Value =
        validation::decode(include_bytes!("../../../tests/contracts/images.json")).unwrap();
    serde_json::from_value(response["blocks"].take()).unwrap()
}

fn path(root: &Path, id: &str) -> PathBuf {
    root.join("documents").join(format!("{id}.odn"))
}

fn save(root: &Path, document: &Document, revision: Option<&str>) -> Result<Summary, String> {
    storage::save(root, &serde_json::to_string(document).unwrap(), revision)
}

#[test]
fn a_saved_document_owns_its_images_and_its_exact_template_until_reapplied() {
    let app = tempdir().unwrap();
    let root = app.path();
    let originals = tempdir().unwrap();

    let mut document = draft(ID_A, "监测结果");
    document.template.id = "tpl_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into();
    document.template.name = "月报格式".into();
    document.template.groups.body.line_spacing = 1.1818181818181819;
    let style = storage::save::<templates::Entry>(
        root,
        &serde_json::to_string(&document.template).unwrap(),
        None,
    )
    .unwrap();
    document.blocks = vec![
        DocBlock::Heading {
            id: "h1".into(),
            level: 1,
            text: "河道情况".into(),
        },
        DocBlock::Paragraph {
            id: "intro".into(),
            text: "第一行\n第二行\tA & B".into(),
        },
        DocBlock::List {
            id: "list".into(),
            ordered: true,
            items: vec!["甲".into(), "乙".into()],
        },
        DocBlock::Table {
            id: "measurements".into(),
            rows: vec![
                vec!["监测点".into(), "DO".into()],
                vec!["A".into(), "8.4".into()],
            ],
            caption: "采样读数".into(),
        },
    ];
    for mut block in images() {
        let DocBlock::Image {
            id,
            mime,
            data,
            caption,
        } = &mut block
        else {
            panic!("expected an image fixture")
        };
        let source = originals.path().join(format!("local.{id}"));
        fs::write(&source, STANDARD.decode(&*data).unwrap()).unwrap();
        *data = STANDARD.encode(fs::read(&source).unwrap());
        *caption = format!("采样照片 {id}");
        let size = inspect_image(ImageRequest {
            mime: *mime,
            data: data.clone(),
        })
        .unwrap();
        assert_eq!(
            serde_json::to_value(size).unwrap(),
            json!({"width":1, "height":1})
        );
        document.blocks.push(block);
    }

    let output = crate::docx::compile(&document).unwrap();
    let created = save(root, &document, None).unwrap();
    let file = fs::read(path(root, ID_A)).unwrap();
    let digest = storage::revision(&file);
    assert_eq!(created.revision, digest);
    assert_eq!(validation::decode::<Document>(&file).unwrap(), document);
    assert!(!String::from_utf8(file).unwrap().contains("local."));
    originals.close().unwrap();

    let mut new_style = document.template.clone();
    new_style.page.left_mm = 40;
    new_style.groups.heading1.font.size_pt = 23.5;
    storage::save::<templates::Entry>(
        root,
        &serde_json::to_string(&new_style).unwrap(),
        Some(style.revision()),
    )
    .unwrap();

    let library = storage::list::<Summary>(root).unwrap();
    assert_eq!(
        serde_json::to_value(&library).unwrap(),
        json!({"entries":[{"id":ID_A, "name":"监测结果", "revision":digest}], "issues":[]})
    );
    let mut opened = open(root, ID_A).unwrap();
    assert_eq!(opened.revision, created.revision);
    assert_eq!(opened.document, document);
    assert_eq!(crate::docx::compile(&opened.document).unwrap(), output);
    opened.document.template = new_style;
    let saved = save(root, &opened.document, Some(&opened.revision)).unwrap();
    assert_ne!(saved.revision, created.revision);
    let revised = open(root, ID_A).unwrap();
    assert_eq!(revised.document, opened.document);
    assert_eq!(revised.document.blocks, document.blocks);
    assert_ne!(crate::docx::compile(&revised.document).unwrap(), output);
}

#[test]
fn insert_requires_real_decodable_png_or_jpeg_and_never_a_path() {
    for invalid in [
        json!({"mime":"image/svg+xml","data":"PHN2Zz4="}),
        json!({"mime":"image/png","data":"AQI=","path":"local.png"}),
        json!({"mime":"image/jpeg","path":"local.jpg"}),
    ] {
        assert!(ImageRequest::deserialize(&invalid).is_err());
    }
    for block in images() {
        let DocBlock::Image { mime, data, .. } = block else {
            panic!("expected an image fixture")
        };
        let mut bytes = STANDARD.decode(&data).unwrap();
        let other = match mime {
            ImageMime::Png => {
                // Corrupt the pixel stream without losing the signature,
                // dimensions or terminal IEND chunk.
                let idat = bytes.windows(4).position(|piece| piece == b"IDAT").unwrap();
                bytes[idat + 5] ^= 0xff;
                ImageMime::Jpeg
            }
            ImageMime::Jpeg => {
                bytes.drain(4..bytes.len() - 2);
                ImageMime::Png
            }
        };
        assert!(inspect_image(ImageRequest { mime: other, data }).is_err());
        for invalid in [
            String::new(),
            "file:///local".into(),
            STANDARD.encode(&bytes),
        ] {
            assert!(inspect_image(ImageRequest {
                mime,
                data: invalid
            })
            .is_err());
        }
    }
    assert!(inspect_image(ImageRequest {
        mime: ImageMime::Png,
        data: "A".repeat(12 * 1024 * 1024),
    })
    .unwrap_err()
    .contains("8 MiB"));
}

#[test]
fn document_commands_accept_only_named_fields_and_generated_storage_ids() {
    let app = tempdir().unwrap();
    let root = app.path();
    for bad in [
        json!({"documentJson":"{}", "expectedRevision":null}),
        json!({"documentJson":"{}", "path":"../test.odn"}),
        json!({"documentJson":{}}),
    ] {
        assert!(SaveRequest::deserialize(&bad).is_err());
    }
    assert!(OpenRequest::deserialize(&json!({"id": ID_A, "path":"test.odn"})).is_err());
    for id in [
        "",
        "draft",
        "../a",
        "water",
        "doc_1",
        "tpl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "doc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "doc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.odn",
    ] {
        assert!(open(root, id).is_err());
        assert!(save(root, &draft(id, "文档"), None).is_err());
    }
    assert!(!root.join("documents").exists());
    let one = save(root, &draft(ID_A, "Beta"), None).unwrap();
    save(root, &draft(ID_B, "alpha"), None).unwrap();
    assert!(save(root, &draft(ID_C, "ALPHA"), None).is_err());
    assert!(save(root, &draft(ID_A, "ALPHA"), Some(&one.revision)).is_err());
    let library = storage::list::<Summary>(root).unwrap();
    assert_eq!(library.entries[0].id, ID_B);
    assert_eq!(library.entries[1].id, ID_A);
    assert!(library.issues.is_empty());
}

#[test]
fn corrupt_foreign_unsupported_and_oversized_files_are_reported_and_preserved() {
    let app = tempdir().unwrap();
    let root = app.path();
    save(root, &draft(ID_A, "正常"), None).unwrap();
    let target = path(root, ID_B);
    let replacement = draft(ID_B, "改写");
    let mut future = replacement.clone();
    future.version = 2;
    let mut broken_image = replacement.clone();
    broken_image.blocks.push(DocBlock::Image {
        id: "picture".into(),
        caption: "".into(),
        mime: ImageMime::Png,
        data: "AA==".into(),
    });
    for data in [
        serde_json::to_string(&future).unwrap(),
        serde_json::to_string(&draft(ID_C, "其他")).unwrap(),
        serde_json::to_string(&broken_image).unwrap(),
        serde_json::to_string(&replacement.template).unwrap(),
        serde_json::to_string(&replacement).unwrap().replacen(
            "\"version\":1",
            "\"version\":2,\"version\":1",
            1,
        ),
        serde_json::to_string(&replacement)
            .unwrap()
            .replace("onedoc-next.document", &"x".repeat(8192)),
        "unreadable".into(),
    ] {
        fs::write(&target, &data).unwrap();
        assert!(open(root, ID_B).is_err());
        assert!(save(root, &replacement, None).is_err());
        let digest = storage::revision(data.as_bytes());
        assert!(save(root, &replacement, Some(&digest)).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), data);
        let library = storage::list::<Summary>(root).unwrap();
        assert_eq!(library.entries.len(), 1);
        assert_eq!(library.entries[0].id, ID_A);
        assert_eq!(library.issues.len(), 1);
        assert!(library.issues[0].contains(ID_B));
        assert!(library.issues[0].len() < 1024);
    }
    fs::File::create(&target)
        .unwrap()
        .set_len(Summary::MAX_BYTES + 1)
        .unwrap();
    assert!(open(root, ID_B).is_err());
    assert!(save(root, &replacement, None).is_err());
    assert_eq!(fs::metadata(target).unwrap().len(), Summary::MAX_BYTES + 1);
}

#[test]
fn concurrent_and_out_of_date_saves_do_not_replace_the_last_complete_document() {
    let app = tempdir().unwrap();
    let root = app.path();
    let before = draft(ID_A, "版本一");
    let mut after = before.clone();
    after.name = "版本二".into();
    let first = save(root, &before, None).unwrap();
    let dir = root.join("documents");
    let lock = storage::writer(&dir).unwrap();
    assert!(save(root, &after, Some(&first.revision)).is_err());
    drop(lock);
    assert!(save(root, &after, None).is_err());
    let second = save(root, &after, Some(&first.revision)).unwrap();
    assert!(save(root, &before, Some(&first.revision)).is_err());
    assert_eq!(open(root, ID_A).unwrap().document, after);
    let target = path(root, ID_A);
    let bytes = fs::read_to_string(&target).unwrap() + "\n";
    fs::write(&target, &bytes).unwrap();
    assert!(save(root, &before, Some(&second.revision)).is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), bytes);
    fs::rename(&target, root.join("moved.odn")).unwrap();
    assert!(save(root, &before, Some(&storage::revision(bytes.as_bytes()))).is_err());
    assert!(!target.exists());
}

#[test]
fn aliases_and_non_files_cannot_impersonate_a_saved_document() {
    let app = tempdir().unwrap();
    let root = app.path();
    let dir = root.join("documents");
    let first = draft(ID_A, "原件");
    fs::create_dir(&dir).unwrap();
    let alias = dir.join(format!("{ID_A}.ODN"));
    let bytes = serde_json::to_vec(&first).unwrap();
    fs::write(&alias, &bytes).unwrap();
    fs::create_dir(path(root, ID_B)).unwrap();
    fs::write(dir.join("ignore.odnt"), "unrelated").unwrap();
    let library = storage::list::<Summary>(root).unwrap();
    assert!(library.entries.is_empty());
    assert_eq!(library.issues.len(), 2);
    assert!(open(root, ID_A).is_err());
    assert!(open(root, ID_B).is_err());
    assert!(save(root, &first, Some(&storage::revision(&bytes))).is_err());
    assert!(save(root, &draft(ID_B, "替换"), None).is_err());
    assert_eq!(fs::read(alias).unwrap(), bytes);
    assert!(path(root, ID_B).is_dir());
}

#[cfg(windows)]
#[test]
fn failed_atomic_publication_leaves_the_document_and_no_staged_copy() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let app = tempdir().unwrap();
    let root = app.path();
    let original = draft(ID_A, "原始版本");
    let saved = save(root, &original, None).unwrap();
    let file = path(root, ID_A);
    let _held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&file)
        .unwrap();
    let error = save(root, &draft(ID_A, "新版本"), Some(&saved.revision))
        .err()
        .unwrap();
    assert!(error.contains("无法更新文档"));
    assert_eq!(open(root, ID_A).unwrap().document, original);
    assert_eq!(fs::read_dir(root.join("documents")).unwrap().count(), 2);
}
