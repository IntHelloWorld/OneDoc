use super::*;
use crate::common::image::sniff_image_ext_and_mime;
use crate::models::DotxMetadata;
use crate::ooxml::spec::{A_NS, PKG_RELS_NS, REL_FOOTER, REL_HEADER, R_NS, WP_NS, W_NS};
use crate::template_pkg::{
    compute_shell_hash, load_pinned_dotx_snapshot, pin_dotx_snapshot,
    sanitize_source_word_bytes_with_mode, scan_odtpl_bytes_leak_audit,
    validate_managed_odtpl_bytes, write_sanitized_dotx_bytes, SlotExtractionRequest,
    ONEDOC_META_VERSION,
};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn halves(values: &[u16]) -> Vec<u8> {
    values.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn words(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn modify(file: &[u8], offset: usize, value: u32) -> Vec<u8> {
    let mut changed = file.to_vec();
    changed[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    changed
}

fn image(records: &[&[u8]]) -> Vec<u8> {
    let mut out = words(&[
        1,
        108,
        0,
        0,
        99,
        49,
        0,
        0,
        1000,
        500,
        0x464d_4520,
        0x10000,
        0,
        records.len() as u32 + 2,
        1,
        0,
        0,
        0,
        800,
        600,
        320,
        240,
        0,
        0,
        0,
        320000,
        240000,
    ]);
    for r in records {
        out.extend_from_slice(r);
    }
    out.extend(words(&[14, 20, 0, 16, 20]));
    modify(&out, 48, out.len() as u32)
}

fn checksum(file: &[u8]) -> Vec<u8> {
    let zero = modify(file, 132, 0);
    let checksum = zero.chunks_exact(4).fold(0u32, |sum, val| {
        sum.wrapping_sub(u32::from_le_bytes(val.try_into().unwrap()))
    });
    modify(&zero, 132, checksum)
}

fn with_bitmap(fallback: bool) -> Vec<u8> {
    let dib = words(&[
        40, 4, 2, 0x180001, 0, 0, 2835, 2835, 0, 0, 0x00ff00, 0xff, 0xff0000, 0, 0, 0,
    ]);
    let mut wmf = halves(&[
        1, 9, 0x300, 72, 0, 0, 46, 0, 0, 4, 0, 0x0103, 8, 5, 0, 0x020b, 0, 0, 5, 0, 0x020c, 2, 4,
        46, 0, 0x0f43, 0x20, 0xcc, 0, 2, 4, 0, 0, 2, 4, 0, 0,
    ]);
    wmf.extend(&dib);
    wmf.extend(halves(&[3, 0, 0]));
    let mut comment = words(&[70, 180, 168, 0x4349_4447, 0x8000_0001, 0x300, 0, 0, 144]);
    comment.extend(wmf);
    let mut stretch = words(&[
        81, 144, 0, 0, 99, 49, 0, 0, 0, 0, 4, 2, 80, 40, 120, 24, 0, 0xcc0020, 4, 2,
    ]);
    stretch.extend(dib);
    let records = [
        comment,
        words(&[17, 12, 8]),
        words(&[11, 16, 100, 50]),
        words(&[9, 16, 100, 50]),
        words(&[10, 16, 0, 0]),
        words(&[9, 16, 4, 2]),
        stretch,
        words(&[37, 12, 0x80000007]),
        words(&[37, 12, 0x80000000]),
        words(&[48, 12, 0x8000000f]),
        words(&[75, 16, 0, 5]),
    ];
    let all: Vec<_> = records.iter().map(Vec::as_slice).collect();
    if fallback {
        checksum(&image(&all))
    } else {
        image(&all[1..])
    }
}

fn wmf_line() -> Vec<u8> {
    halves(&[
        1, 9, 0x300, 36, 0, 0, 5, 0, 0, 4, 0, 0x0103, 8, 5, 0, 0x020b, 0, 0, 5, 0, 0x020c, 96, 192,
        5, 0, 0x0214, 0, 0, 5, 0, 0x0213, 96, 192, 3, 0, 0,
    ])
}

#[test]
fn removes_only_the_verified_duplicate_and_rebuilds_the_emf_header() {
    let raw = with_bitmap(true);
    let primary = with_bitmap(false);
    assert_eq!(emf::sanitize(&raw).unwrap(), primary);
    assert_eq!(emf::sanitize(&primary).unwrap(), primary);
    assert_eq!(emf::dimensions(&primary), Some((100, 50)));
    assert!(emf::sanitize(&modify(&raw, 132, 0)).is_err());
    for (offset, replacement) in [
        (116, 4),
        (120, 0),
        (124, 1),
        (128, 0x10300),
        (136, 1),
        (140, 128),
        (144, 2),
        (190, 40),
        (194, 0x0626),
        (258, 0x123456),
    ] {
        assert!(
            emf::sanitize(&checksum(&modify(&raw, offset, replacement))).is_err(),
            "{offset}"
        );
    }
    let stretch_offset = 108 + 12 + 16 * 4;
    for (field, value) in [
        (4, 140),
        (32, 1),
        (40, u32::MAX),
        (44, 0),
        (48, 76),
        (52, 44),
        (56, 116),
        (60, 20),
        (64, 1),
        (68, 0),
        (72, u32::MAX),
        (80, 124),
        (84, 5),
        (88, u32::MAX),
        (92, 0x200001),
        (96, 1),
        (100, 4),
        (112, 1),
    ] {
        assert!(
            emf::sanitize(&modify(&primary, stretch_offset + field, value)).is_err(),
            "{field}"
        );
    }
}

#[test]
fn bounded_primitive_records_require_an_exact_header_and_terminal_eof() {
    let rect = words(&[43, 24, 0, 0, 99, 49]);
    let valid = image(&[&rect]);
    for input in [
        valid.clone(),
        image(&[&words(&[27, 16, 0, 0]), &words(&[54, 16, 99, 49])]),
        image(&[&words(&[4, 44, 0, 0, 99, 49, 2, 0, 0, 99, 49])]),
        image(&[&words(&[42, 24, 0, 0, 99, 49])]),
    ] {
        assert_eq!(emf::sanitize(&input).unwrap(), input);
        for n in 0..input.len() {
            assert!(emf::sanitize(&input[..n]).is_err());
        }
    }
    for (offset, replacement) in [
        (0, 2),
        (4, 104),
        (8, i32::MIN as u32),
        (16, 8192),
        (24, i32::MAX as u32),
        (40, 1),
        (44, 0),
        (48, 0),
        (52, 4),
        (52, 4097),
        (56, 2),
        (60, 1),
        (68, 1),
        (72, 0),
        (96, 1),
        (100, 0),
        (108, 70),
        (108, 105),
        (108, 106),
        (112, 0),
        (112, u32::MAX),
        (132, 43),
        (148, 4),
    ] {
        assert!(
            emf::sanitize(&modify(&valid, offset, replacement)).is_err(),
            "{offset}"
        );
    }
    let huge = words(&[43, 24, 0, 0, 8191, 8191]);
    for invalid in [
        image(&[]),
        image(&[&huge, &huge]),
        image(&[&words(&[37, 12, 1]), &rect]),
        image(&[&words(&[27, 16, 0, 0]), &words(&[54, 16, 17000, 49])]),
        image(&[&words(&[4, 44, 0, 0, 99, 49, u32::MAX, 0, 0, 99, 49])]),
        image(&[
            &words(&[17, 12, 8]),
            &words(&[11, 16, 8192, 8192]),
            &words(&[9, 16, 1, 1]),
            &rect,
        ]),
    ] {
        assert!(emf::sanitize(&invalid).is_err());
    }
}

fn wrap_story(story: &str, content: &str) -> String {
    format!(
        r#"<w:{story} xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:a="{A_NS}" xmlns:wp="{WP_NS}" xmlns:v="urn:schemas-microsoft-com:vml">{content}</w:{story}>"#
    )
}

fn picture(id: &str) -> String {
    format!(
        r#"<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><a:graphic><a:graphicData><a:blip r:embed="{id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#
    )
}

fn rels(rows: &str) -> String {
    format!(r#"<Relationships xmlns="{PKG_RELS_NS}">{rows}</Relationships>"#)
}

const COVER: &str = "word/media/cover.emf";
const LOGO: &str = "word/media/logo.wmf";
const DOC_RELS: &str = "word/_rels/document.xml.rels";
const TYPES: &str = "[Content_Types].xml";

fn parts() -> HashMap<&'static str, Vec<u8>> {
    let types = format!(
        r#"<Types xmlns="{PKG_CONTENT_TYPES_NS}"><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/{LOGO}" ContentType="image/x-wmf"/></Types>"#
    );
    let body = format!(
        r#"<w:body>{}{}{}<w:sectPr><w:headerReference w:type="default" r:id="head"/><w:footerReference w:type="default" r:id="foot"/></w:sectPr></w:body>"#,
        picture("fixed"),
        picture("removed"),
        picture("fixed")
    );
    let doc = wrap_story("document", &body);
    let header = wrap_story("hdr", &picture("logo"));
    let footer = wrap_story(
        "ftr",
        r#"<w:p><w:r><w:pict><v:shape><v:imagedata r:id="logo"/></v:shape></w:pict></w:r></w:p>"#,
    );
    let doc_rels = rels(&format!(
        r#"
        <Relationship Id="fixed" Type="{REL_IMAGE}" Target="media/cover.emf"/>
        <Relationship Id="removed" Type="{REL_IMAGE}" Target="media/body.emf"/>
        <Relationship Id="head" Type="{REL_HEADER}" Target="header1.xml"/>
        <Relationship Id="foot" Type="{REL_FOOTER}" Target="footer1.xml"/>
        <Relationship Id="ole" Type="{R_NS}/oleObject" Target="embeddings/ole.bin"/>"#
    ));
    let hf_rels = rels(&format!(
        r#"<Relationship Id="logo" Type="{REL_IMAGE}" Target="media/logo.wmf"/>"#
    ));
    HashMap::from([
        (TYPES, types.into_bytes()),
        ("word/document.xml", doc.into_bytes()),
        (DOC_RELS, doc_rels.into_bytes()),
        ("word/header1.xml", header.into_bytes()),
        ("word/footer1.xml", footer.into_bytes()),
        ("word/_rels/header1.xml.rels", hf_rels.clone().into_bytes()),
        ("word/_rels/footer1.xml.rels", hf_rels.into_bytes()),
        (COVER, with_bitmap(true)),
        (
            "word/media/body.emf",
            image(&[&words(&[42, 24, 1, 1, 90, 40])]),
        ),
        (LOGO, wmf_line()),
        ("word/embeddings/ole.bin", vec![1, 2, 3]),
    ])
}

fn extract(files: HashMap<&str, Vec<u8>>) -> Result<SanitizedDotxShell, String> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, data) in files {
        zip.start_file(path, SimpleFileOptions::default()).unwrap();
        zip.write_all(&data).unwrap();
    }
    sanitize_source_word_bytes_with_mode(
        &zip.finish().unwrap().into_inner(),
        SlotExtractionRequest::user_range(1, 2),
    )
}

fn metadata(shell: &SanitizedDotxShell) -> DotxMetadata {
    DotxMetadata {
        template_id: "fixed-art".to_string(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: serde_json::from_str(include_str!(
            "../../../tests/fixtures/ipc/style_profile.json"
        ))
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
    }
}

#[test]
fn fixed_vectors_survive_reimport_snapshot_and_audit_without_the_writable_body() {
    let shell = extract(parts()).unwrap();
    assert_eq!(shell.media.len(), 2);
    assert_eq!(shell.media[COVER], with_bitmap(false));
    assert_eq!(shell.media[LOGO], wmf_line());
    assert!(shell
        .doc_rels
        .iter()
        .all(|r| !matches!(r.id.as_str(), "removed" | "ole")));
    assert!(shell.warnings.iter().any(|w| w.contains("WMF")));
    assert!(shell.warnings.iter().any(|w| w.contains("OLE")));
    for (path, data) in &shell.media {
        assert!(sniff_image_ext_and_mime(data, Some(path)).is_none());
    }

    let meta = metadata(&shell);
    let package = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let (reopened, entry) = validate_managed_odtpl_bytes(&package).unwrap();
    assert_eq!(entry.shell_hash, meta.shell_hash);
    assert_eq!(reopened.media, shell.media);
    assert_eq!(reopened.media_exts["emf"], "image/x-emf");
    assert_eq!(reopened.media_exts["wmf"], "image/x-wmf");
    for xml in [&reopened.prefix_xml, &reopened.suffix_xml] {
        assert!(xml.contains(r#"cx="952500" cy="476250""#));
        assert!(xml.contains(r#"r:embed="fixed""#));
    }
    let report = scan_odtpl_bytes_leak_audit(&package, None).unwrap();
    let [cover, logo] = report.embedded_images.as_slice() else {
        panic!("unexpected image inventory")
    };
    assert_eq!(
        (cover.format.as_str(), cover.width_px, cover.height_px),
        ("emf", 100, 50)
    );
    assert_eq!(cover.referenced_parts, ["prefix", "suffix"]);
    assert_eq!(
        (logo.format.as_str(), logo.width_px, logo.height_px),
        ("wmf", 192, 96)
    );
    assert_eq!(
        logo.referenced_parts,
        ["word/footer1.xml", "word/header1.xml"]
    );

    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    pin_dotx_snapshot(&dir, &entry.id, &entry.shell_hash, &package).unwrap();
    let pinned = load_pinned_dotx_snapshot(&dir, &entry.id, &entry.shell_hash)
        .unwrap()
        .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
    assert_eq!(pinned, package);

    let mut dirty = reopened.clone();
    dirty.media.insert(COVER.to_string(), with_bitmap(true));
    let raw = write_sanitized_dotx_bytes(&dirty, &meta).unwrap();
    assert!(validate_managed_odtpl_bytes(&raw).is_err());
    let mut hidden = reopened;
    hidden
        .media
        .insert("word/embeddings/hidden.wmf".into(), wmf_line());
    let raw = write_sanitized_dotx_bytes(&hidden, &meta).unwrap();
    assert!(validate_managed_odtpl_bytes(&raw).is_err());
}

fn changed(part: &str, from: &str, to: &str) -> Result<SanitizedDotxShell, String> {
    let mut files = parts();
    let raw = files.get_mut(part).unwrap();
    let text = std::str::from_utf8(raw).unwrap();
    assert!(text.contains(from));
    *raw = text.replace(from, to).into_bytes();
    extract(files)
}

#[test]
fn rejects_bad_types_aliases_external_links_and_non_image_references() {
    for (part, from, to) in [
        (TYPES, "image/x-emf", "image/png"),
        (TYPES, "Extension=\"emf\"", "Extension=\"svg\""),
        (DOC_RELS, "media/cover.emf", "media/../media/cover.emf"),
        (DOC_RELS, "media/cover.emf", "/word/media/cover.emf"),
        (DOC_RELS, "media/cover.emf", "media\\cover.emf"),
        (
            DOC_RELS,
            "media/cover.emf",
            "media/cover.emf\" TargetMode=\"External",
        ),
        (
            DOC_RELS,
            "media/cover.emf",
            "media/cover.emf\" TargetMode=\"odd",
        ),
        (
            DOC_RELS,
            "media/cover.emf",
            "https://invalid.example/image.emf\" TargetMode=\"External",
        ),
        (DOC_RELS, REL_IMAGE, "urn:other/image"),
    ] {
        let shell = changed(part, from, to).unwrap();
        assert!(!shell.media.contains_key(COVER), "{to}");
        assert!(!shell.doc_rels.iter().any(|r| r.id == "fixed"));
        assert!(!shell.prefix_xml.contains("r:embed=\"fixed\""));
        assert!(!shell.warnings.is_empty());
    }
    for (part, from, to) in [
        (
            TYPES,
            "</Types>",
            r#"<Default Extension="EMF" ContentType="image/x-emf"/></Types>"#,
        ),
        (TYPES, PKG_CONTENT_TYPES_NS, "urn:other"),
        (
            TYPES,
            "Extension=\"emf\"",
            "Extension=\"/word/media/cover.emf\"",
        ),
        (DOC_RELS, "Id=\"removed\"", "Id=\"fixed\""),
        (
            DOC_RELS,
            "</Relationships>",
            &format!(
                r#"<Relationship Id="second" Type="{REL_HEADER}" Target="header1.xml"/></Relationships>"#
            ),
        ),
        (DOC_RELS, PKG_RELS_NS, "urn:other"),
        ("word/document.xml", "r:embed", "r:link"),
        ("word/document.xml", "a:blip", "w:blip"),
        (
            "word/footer1.xml",
            "v:imagedata",
            "v:imagedata src=\"file:///outside\"",
        ),
        ("word/header1.xml", "a:blip", "a:blip r:link=\"other\""),
        ("word/header1.xml", "xmlns:r=", "xmlns:unused="),
        ("word/document.xml", "r:id=\"head\"", "r:id=\"missing\""),
    ] {
        assert!(changed(part, from, to).is_err(), "{to}");
    }
    let mut files = parts();
    files.insert("word/media/COVER.EMF", with_bitmap(true));
    assert!(extract(files).is_err());
    for bytes in [wmf_line(), vec![0; MAX_BYTES + 1], b"GIF89a".to_vec()] {
        let mut files = parts();
        files.insert(COVER, bytes);
        let shell = extract(files).unwrap();
        assert!(!shell.media.contains_key(COVER));
    }
}
