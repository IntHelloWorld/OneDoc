use super::*;

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTENT_TYPES: &[u8] = br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
type Parts = BTreeMap<String, Vec<u8>>;
type Declaration = (&'static str, &'static str);
type Section = &'static [Declaration];

fn document(body: &str) -> Vec<u8> {
    format!(r#"<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>{body}</w:body></w:document>"#)
        .into_bytes()
}

fn source(body: &str, declarations: &[&[(&str, &str)]]) -> Parts {
    let mut xml = body.to_owned();
    let mut rels = String::new();
    let mut parts = BTreeMap::new();
    let mut next = 1;
    for (section, slots) in declarations.iter().enumerate() {
        let inline = section + 1 < declarations.len();
        if inline {
            xml.push_str("<w:p><w:pPr>");
        }
        xml.push_str("<w:sectPr>");
        for &(kind, variant) in *slots {
            let root = if kind == "header" { "hdr" } else { "ftr" };
            xml.push_str(&format!(
                r#"<w:{kind}Reference w:type="{variant}" r:id="s{next}"/>"#
            ));
            rels.push_str(&format!(
                r#"<Relationship Id="s{next}" Type="{R}/{kind}" Target="{kind}{next}.xml"/>"#
            ));
            parts.insert(
                format!("word/{kind}{next}.xml"),
                format!(r#"<w:{root} xmlns:w="{W}"><w:p/></w:{root}>"#).into_bytes(),
            );
            next += 1;
        }
        xml.push_str("</w:sectPr>");
        if inline {
            xml.push_str("</w:pPr></w:p>");
        }
    }
    parts.insert("word/document.xml".into(), document(&xml));
    parts.insert(
        "word/_rels/document.xml.rels".into(),
        format!("<Relationships>{rels}</Relationships>").into_bytes(),
    );
    parts.insert("[Content_Types].xml".into(), CONTENT_TYPES.to_vec());
    parts
}

fn replace(parts: &mut Parts, key: &str, from: &str, to: &str) {
    let bytes = parts.get_mut(key).unwrap();
    let before = std::str::from_utf8(bytes).unwrap();
    assert!(before.contains(from));
    *bytes = before.replace(from, to).into_bytes();
}

const H: (&str, &str) = ("header", "default");
const F: (&str, &str) = ("footer", "default");
const FIRST: (&str, &str) = ("header", "first");
const COVER: &[(&str, &str)] = &[H, F, FIRST, ("footer", "first")];
const ALL: &[(&str, &str)] = &[H, F, FIRST, ("footer", "first"), ("footer", "even")];

#[test]
fn a_direct_paragraph_rule_requires_a_bound_word_paragraph() {
    let input = |declaration: &str| {
        let mut parts = source("", &[&[]]);
        let xml = format!(
            r#"<x:document xmlns:x="{W}"><x:body><w:p{declaration}><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="2" w:color="999999"/></w:pBdr></w:pPr></w:p><x:sectPr/></x:body></x:document>"#
        );
        parts.insert("word/document.xml".into(), xml.into_bytes());
        pack(parts)
    };
    package::DirectSource::open(&input(&format!(r#" xmlns:w="{W}""#))).unwrap();
    for invalid in ["", r#" xmlns:w="urn:foreign""#] {
        let result = package::DirectSource::open(&input(invalid));
        assert!(matches!(result, Err(e) if e.contains("命名空间")));
    }
}

#[test]
fn every_declared_story_survives_preflight_without_turning_links_into_new_parts() {
    let cases: &[(&[Section], usize, usize)] = &[
        (&[&[H, F], &[H, FIRST]], 3, 1),
        (&[ALL, &[H, F], COVER, COVER, COVER, &[], &[], ALL], 11, 13),
    ];
    for &(sections, h, f) in cases {
        let bytes = pack(source("<w:p/>", sections));
        let input = package::DirectSource::open(&bytes).unwrap();
        let shell = input.shell();
        assert_eq!(shell.headers.len(), h);
        assert_eq!(shell.footers.len(), f);
        assert!(shell.headers.contains_key("word/header1.xml"));
        assert!(shell.footers.contains_key("word/footer2.xml"));
        assert_eq!(
            shell
                .doc_rels
                .iter()
                .filter(|r| r.rel_type.ends_with("/header") || r.rel_type.ends_with("/footer"))
                .count(),
            h + f
        );
        // The generic legacy projection still owns only its chosen section.
        let legacy = template_pkg::sanitize_source_word_bytes_with_mode(
            &bytes,
            template_pkg::SlotExtractionRequest::StyleOnly,
        )
        .unwrap();
        assert!(!legacy.headers.contains_key("word/header1.xml"));
        assert_eq!(
            legacy.headers.len() + legacy.footers.len(),
            sections.last().unwrap().len()
        );
        let err = input.into_single_section().unwrap_err();
        assert!(err.contains("第 2 项") && err.contains("分节"), "{err}");
    }
}

#[test]
fn sharing_a_relationship_or_its_target_preserves_only_live_story_media() {
    let mut archive = source("<w:p/>", &[&[H], &[H], &[H], &[]]);
    replace(
        &mut archive,
        "word/document.xml",
        r#"r:id="s2""#,
        r#"r:id="s1""#,
    );
    replace(
        &mut archive,
        "word/_rels/document.xml.rels",
        "header3.xml",
        "./header1.xml",
    );
    let image = format!(
        r#"<w:hdr xmlns:w="{W}" xmlns:r="{R}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r></w:p></w:hdr>"#
    );
    for (number, filename) in [(1, "shared.png"), (2, "orphan.png")] {
        archive.insert(
            format!("word/header{number}.xml"),
            image.as_bytes().to_vec(),
        );
        archive.insert(format!("word/_rels/header{number}.xml.rels"), format!(r#"<Relationships><Relationship Id="img" Type="{R}/image" Target="media/{filename}"/></Relationships>"#).into_bytes());
        archive.insert(format!("word/media/{filename}"), MINIMAL_2X2_PNG.to_vec());
    }
    let input = package::DirectSource::open(&pack(archive.clone())).unwrap();
    let shell = input.shell();
    assert_eq!(shell.headers.len(), 1);
    assert_eq!(shell.part_rels.len(), 1);
    assert_eq!(shell.media.len(), 1);
    assert!(shell.media.contains_key("word/media/shared.png"));
    assert!(shell.doc_rels.iter().any(|r| r.id == "s1"));
    assert!(shell.doc_rels.iter().any(|r| r.id == "s3"));
    assert!(!shell.doc_rels.iter().any(|r| r.id == "s2"));
    let mut malicious = archive.clone();
    replace(
        &mut malicious,
        "word/_rels/header1.xml.rels",
        r#"/image" Target="media/shared.png""#,
        r#"/hyperlink" TargetMode="External" Target="https://example.org""#,
    );
    assert!(package::DirectSource::open(&pack(malicious)).is_err());
    let mut wrong_ns = archive.clone();
    replace(&mut wrong_ns, "word/header1.xml", R, "urn:wrong");
    assert!(package::DirectSource::open(&pack(wrong_ns)).is_err());
    replace(
        &mut archive,
        "word/header1.xml",
        "<w:p>",
        r#"<w:p><w:hyperlink r:id="visit"><w:r><w:t>Link</w:t></w:r></w:hyperlink>"#,
    );
    replace(
        &mut archive,
        "word/_rels/header1.xml.rels",
        "</Relationships>",
        &format!(
            r#"<Relationship Id="visit" Type="{R}/hyperlink" TargetMode="External" Target="https://example.org"/></Relationships>"#
        ),
    );
    assert!(package::DirectSource::open(&pack(archive.clone())).is_ok());
    let mut broken = archive.clone();
    replace(
        &mut broken,
        "word/header1.xml",
        r#"r:id="visit""#,
        r#"r:id="img""#,
    );
    assert!(package::DirectSource::open(&pack(broken)).is_err());
    archive.remove("word/media/shared.png");
    assert!(package::DirectSource::open(&pack(archive)).is_err());
}

#[test]
fn duplicate_nested_wrong_kind_and_dangling_references_fail_inside_preflight() {
    let bytes = pack(source("<w:p/>", &[&[H, H], &[H]]));
    assert!(package::DirectSource::open(&bytes).is_err());
    let bytes = pack(source("<w:p/>", &[&[FIRST, FIRST]]));
    assert!(package::DirectSource::open(&bytes).is_err());
    let doc = "word/document.xml";
    let rels = "word/_rels/document.xml.rels";
    let archive = source("<w:p/>", &[&[H], &[H]]);
    for (key, from, to) in [
        (doc, "<w:pPr>", "<w:pPr><w:sectPr/>"),
        (doc, "<w:pPr>", "<w:pPr>oops"),
        (doc, "<w:sectPr>", "<w:sectPr>oops"),
        (doc, "<w:pPr>", "<w:pPr/><w:pPr>"),
        (doc, "<w:p/>", "<w:p/></w:body><w:body>"),
        (doc, "<w:body>", "<r:body/><w:body>"),
        (
            doc,
            "</w:document>",
            r#"</w:document><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#,
        ),
        (doc, "<w:p/>", "<w:sectPr/>"),
        (
            doc,
            "<w:p/>",
            r#"<w:headerReference w:type="first" r:id="s1"/>"#,
        ),
        (
            doc,
            "<w:p/>",
            "<w:tbl><w:p><w:pPr><w:sectPr/></w:pPr></w:p></w:tbl>",
        ),
        (doc, "<w:sectPr>", "<w:sectPr><w:sectPr/>"),
        (doc, "r:id", "w:id"),
        (doc, "w:type", "r:type"),
        (doc, "w:headerReference", "r:headerReference"),
        (doc, r#"r:id="s1""#, r#"r:id="nonexistent""#),
        (doc, r#"r:id="s1""#, r#"r:id="s1" w:id="s1""#),
        (rels, "/header", "/footer"),
        (rels, r#"Id="s1""#, r#"Id="s1" TargetMode="External""#),
        (rels, "header1.xml", "absent.xml"),
        (rels, r#"Id="s2""#, r#"Id="s1""#),
        ("word/header1.xml", "w:hdr", "w:ftr"),
        ("word/header1.xml", W, "urn:wrong"),
        (
            "word/header1.xml",
            "</w:hdr>",
            r#"</w:hdr><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#,
        ),
        ("word/header1.xml", "</w:hdr>", ""),
    ] {
        let mut broken = archive.clone();
        replace(&mut broken, key, from, to);
        assert!(
            package::DirectSource::open(&pack(broken)).is_err(),
            "{key} {to}"
        );
    }
}

#[test]
fn an_empty_inline_section_without_a_terminal_section_cannot_disappear() {
    let mut archive = source("<w:p/>", &[&[]]);
    archive.insert(
        "word/document.xml".into(),
        document("<w:p/><w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:p/>"),
    );
    let input = package::DirectSource::open(&pack(archive)).unwrap();
    assert!(input.into_single_section().unwrap_err().contains("第 2 项"));
}

#[tokio::test]
async fn studio_reports_the_first_unsupported_child_and_never_publishes_a_partial_master() {
    let tmp = TempTestDir::new("section-story-check");
    let dir = tmp.path();
    let path = dir.join("sections.docx");
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    for (first, expected) in [
        (
            "<w:p><w:r><w:rPr><w:highlight w:val=\"none\"/></w:rPr></w:r></w:p>",
            "highlight",
        ),
        ("<w:p/>", "原稿分节版式"),
    ] {
        let bytes = pack(source(first, &[&[H, F], &[H, FIRST]]));
        fs::write(&path, &bytes).unwrap();
        let profile = preset_modern_report();
        let info = manager
            .open_session(
                dir,
                &render,
                OpenStudioDraftSessionRequest {
                    source_file_path: path.to_string_lossy().into_owned(),
                    base_profile: profile.clone(),
                    role_map: None,
                    session_id: None,
                    zone_selection: None,
                },
            )
            .await
            .unwrap();
        let mut req = default_save_req(None, None, "Sections", profile.clone());
        req.session_id = Some(info.session_id.clone());
        req.direct_authoring = Some(true);
        req.expected_field_revision = Some(0);
        let draft = crate::models::StudioDirectDraft {
            effective_profile: profile,
            heading_numbering_mode: None,
            changes: None,
        };
        let preview = manager
            .with_fields(&info.session_id, 0, |fields| {
                crate::render_service::studio_authoring::compile(
                    fields,
                    draft,
                    crate::models::StudioPageMode::Authoring,
                    None,
                )
            })
            .err()
            .unwrap();
        let save = save_studio_request(dir, &manager, req).unwrap_err();
        for error in [preview, save] {
            assert!(
                error.contains(expected) && error.contains("正文第"),
                "{error}"
            );
        }
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(fs::read_dir(dir).unwrap().all(|entry| entry
            .unwrap()
            .path()
            .extension()
            .is_none_or(|ext| ext != "dotx")));
        manager.close_session(&render, &info.session_id).unwrap();
    }
}
