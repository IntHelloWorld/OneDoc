use super::*;

fn xml(archive: &BTreeMap<String, Vec<u8>>, path: &str) -> String {
    String::from_utf8(archive[path].clone()).unwrap()
}

#[tokio::test]
async fn page_edits_reopen_with_inherited_stories_linked_rows_and_detached_geometry() {
    let tmp = TempTestDir::new("direct-settings");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let source = dir.join("source.docx");
    let profile = preset_modern_report();
    let document = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-3" \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>
        <w:p><w:r><w:t>Obsolete</w:t><w:tab/><w:t>44</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
        <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Chapter</w:t></w:r></w:p>
        <w:p><w:r><w:t>Body</w:t></w:r></w:p>
        <w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>End</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="10800" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/><w:cols w:space="321"/><w:docGrid w:linePitch="315"/></w:sectPr></w:body></w:document>"#;
    fs::write(&source, build_zip_bytes(&[
        ("word/document.xml", document.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])).unwrap();
    let info = manager
        .open_session(
            dir,
            &render,
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    let mut req = default_save_req(None, None, "Pages", profile);
    req.direct_authoring = Some(true);
    req.session_id = Some(info.session_id);
    req.expected_field_revision = Some(0);
    fs::rename(source, dir.join("moved.docx")).unwrap();

    let base = print(&manager, &req).unwrap();
    let blocks = &base.doc.blocks;
    let mut page = base.settings.page.clone();
    let mut hf = base.settings.header_footer.clone();
    assert!((page.width_mm - 190.5).abs() < 0.01 && (page.margin_top_mm - 25.4).abs() < 0.01);
    assert!(!hf.show_header && !hf.show_footer && !base.settings.header_footer_lock.locked);
    assert_eq!(
        base.settings.prior_contents[blocks[0].id()],
        ["Obsolete\t44"]
    );
    let untouched = xml(&parts(&base.bytes), "word/document.xml");
    assert!(untouched.contains(r#"w:w="10800""#) && untouched.contains(r#"w:top="1440""#));
    assert!(!untouched.contains("Obsolete"));
    // A sample page break can be removed from page settings. Its membership
    // must be retired as part of the same replay, before master validation.
    let remove_sample = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"layout","index":1,"id":blocks[1].id(),"insert":true,"block":{"type":"page_break","id":T}},
            {"type":"setExamples","index":1,"id":T,"ids":[T],"action":"mark","unbindIds":[],"unlockIds":[]},
            {"type":"layout","index":1,"id":T,"insert":false}
        ]),
    );
    let cleared = print(&manager, &remove_sample).unwrap();
    assert!(cleared.example_ids.is_empty());
    assert_eq!(cleared.doc.blocks.len(), blocks.len());
    let mut renamed = serde_json::to_value(&blocks[1]).unwrap();
    renamed["text"] = json!("Renamed");
    page.width_mm = 210.;
    page.height_mm = 297.;
    page.size = "A4".to_owned();
    page.margin_top_mm = 12.7;
    hf.show_header = true;
    hf.header_text = "Regular".into();
    hf.different_first_page = Some(true);
    hf.first_page_header_text = Some("Cover".into());
    hf.first_page_footer_text = Some("First foot".into());
    req.effective_profile.numbering.enabled = true;
    let changes = json!([
        {"type":"setPage","page":page,"headerFooter":hf},
        {"type":"update","index":1,"id":blocks[1].id(),"block":renamed},
        {"type":"numberHeading","index":1,"id":blocks[1].id(),"enabled":true},
        {"type":"layout","index":1,"id":blocks[1].id(),"insert":true,"block":{
            "type":"section_break","id":P,"breakType":"nextPage","orientation":"landscape",
            "pageNumberStyle":"lowerRoman","pageNumberStart":4,"headerText":"","differentFirstPage":false}},
        {"type":"layout","index":3,"id":blocks[2].id(),"insert":true,"block":{"type":"page_break","id":T}},
        {"type":"layout","index":5,"id":blocks[3].id(),"insert":true,"block":{
            "type":"section_break","id":I,"breakType":"nextPage"}}
    ]);
    let changed = submit(&req, &base.base_hash, changes);
    let preview = print(&manager, &changed).unwrap();
    let files = parts(&preview.bytes);
    let document = xml(&files, "word/document.xml");
    assert_eq!(document.matches(r#"w:orient="landscape""#).count(), 2);
    assert_eq!(document.matches(r#"w:fmt="lowerRoman""#).count(), 2);
    assert_eq!(document.matches(r#"w:start="4""#).count(), 1);
    assert_eq!(document.matches(r#"w:top="720""#).count(), 3);
    assert_eq!(document.matches(r#"w:space="321""#).count(), 3);
    assert_eq!(
        document
            .matches(r#"<w:docGrid w:linePitch="315"/>"#)
            .count(),
        3
    );
    assert_eq!(document.matches("<w:titlePg").count(), 1);
    assert!(document.contains(r#"<w:br w:type="page""#));
    assert_eq!(document.matches("<w:hyperlink ").count(), 2);
    assert_eq!(document.matches(" PAGEREF ").count(), 2);
    assert_eq!(document.matches("Renamed").count(), 2);
    for link in document.split("<w:hyperlink ").skip(1) {
        let name = link
            .split("w:anchor=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        assert!(document.contains(&format!("w:name=\"{name}\"")));
        assert!(link.contains(&format!(" PAGEREF {name} \\h ")));
    }
    let default_headers: Vec<_> = document
        .split("<w:headerReference ")
        .skip(1)
        .map(|s| s.split("/>").next().unwrap())
        .filter(|s| s.contains(r#"w:type="default""#))
        .collect();
    assert_eq!(default_headers.len(), 3);
    assert_ne!(default_headers[0], default_headers[1]);
    assert_eq!(default_headers[1], default_headers[2]);
    let stories = files
        .iter()
        .filter(|(name, _)| name.starts_with("word/odHeader") || name.starts_with("word/odFooter"))
        .map(|(_, v)| String::from_utf8_lossy(v))
        .collect::<String>();
    assert!(stories.contains("Cover") && stories.contains("Regular") && stories.contains(" PAGE "));
    assert_eq!(
        xml(
            &parts(&print(&manager, &req).unwrap().bytes),
            "word/document.xml"
        ),
        untouched
    );
    let saved = save_studio_request(dir, &manager, changed).unwrap().entry;
    assert_eq!(saved.profile.page, page);
    assert_eq!(saved.profile.header_footer, hf);
    let fresh = TemplateStudioSessionManager::default();
    let after = print(&fresh, &open_library(dir, &fresh, &saved)).unwrap();
    assert_eq!(after.doc.blocks, preview.doc.blocks);
    assert!(after.settings.prior_contents.is_empty());
    assert_eq!(xml(&parts(&after.bytes), "word/document.xml"), document);
    let path = dir.join("detached.od");
    create(dir, &path, &saved).unwrap();
    let doc = od_format::read_od_file(&path).unwrap().document;
    assert!(
        matches!(&doc.blocks[1],DocBlock::SectionBreak {header_text: Some(s),..} if s.is_empty())
    );
    assert!(
        matches!(&doc.blocks[2],DocBlock::Heading {text, numbered: None,..} if text=="Renamed")
    );
    assert!(matches!(
        &doc.blocks[5],
        DocBlock::SectionBreak {
            header_text: None,
            orientation: None,
            ..
        }
    ));
}

#[test]
fn stale_layout_and_invalid_marker_paths_cannot_replace_document_content() {
    let tmp = TempTestDir::new("direct-layout");
    let manager = TemplateStudioSessionManager::default();
    let req = open(tmp.path(), &manager, vec![make_paragraph(P, "Keep")], None);
    let base = print(&manager, &req).unwrap();
    let check = |op: Value| {
        print(&manager, &submit(&req, &base.base_hash, json!([op])))
            .err()
            .unwrap()
    };
    for block in [
        json!({"type":"page_break","id":P}),
        json!({"type":"section_break","id":T,"pageNumberStart":0}),
        json!({"type":"section_break","id":T,"orientation":"sideways"}),
        json!({"type":"section_break","id":T,"breakType":"continuous"}),
        json!({"type":"toc","id":T,"maxLevel":6}),
        json!(make_paragraph(T, "Bad")),
    ] {
        check(json!({"type":"layout","index":0,"id":P,"insert":true,"block":block}));
    }
    check(json!({"type":"layout","index":0,"id":P,"insert":false}));
    check(json!({"type":"numberHeading","index":0,"id":P,"enabled":true}));
    assert!(
        check(json!({"type":"layout","index":1,"id":P,"insert":false}))
            .contains("STUDIO_PAGE_STALE")
    );
    let mut page = base.settings.page;
    page.margin_top_mm = page.height_mm;
    check(json!({"type":"setPage","page":page,"headerFooter":base.settings.header_footer}));
    let drift = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"insert","index":0,"id":P,"side":"after","block":make_paragraph(I,"Next")},
            {"type":"layout","index":1,"id":I,"insert":true,"block":{"type":"section_break","id":T,"breakType":"nextPage"}},
            {"type":"remove","index":0,"id":P}
        ]),
    );
    assert!(print(&manager, &drift).is_err());
    let without_headings = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"layout","index":0,"id":P,"insert":true,"block":{"type":"toc","id":T}},
        ]),
    );
    let compiled = print(&manager, &without_headings).unwrap();
    assert!(!xml(&parts(&compiled.bytes), "word/document.xml").contains(" PAGEREF "));
}

#[test]
fn empty_shallow_contents_keep_no_placeholder_or_dangling_link() {
    let tmp = TempTestDir::new("direct-contents-levels");
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(json!([
        {"type":"toc","id":T,"maxLevel":1},
        {"type":"toc","id":I,"maxLevel":3},
        {"type":"heading","id":P,"level":2,"text":"Heading"}
    ]))
    .unwrap();
    let req = open(tmp.path(), &manager, blocks, None);
    let page = print(&manager, &req).unwrap();
    let contents = xml(&parts(&page.bytes), "word/document.xml");
    assert_eq!(contents.matches(" TOC ").count(), 2);
    assert_eq!(contents.matches(" PAGEREF ").count(), 1);
    assert_eq!(contents.matches("<w:hyperlink ").count(), 1);
    assert!(!contents.contains("Word"));
    let empty = submit(
        &req,
        &page.base_hash,
        json!([{"type":"remove","id":P,"index":2}]),
    );
    let page = print(&manager, &empty).unwrap();
    let contents = xml(&parts(&page.bytes), "word/document.xml");
    assert_eq!(contents.matches(" TOC ").count(), 2);
    for forbidden in [" PAGEREF ", "w:dirty", "Word", "<w:hyperlink "] {
        assert!(!contents.contains(forbidden));
    }
}

#[test]
fn heading_migration_verifies_the_old_prefix_and_preserves_rich_text() {
    let tmp = TempTestDir::new("direct-migration");
    let manager = TemplateStudioSessionManager::default();
    let blocks = serde_json::from_value(
        json!([{"id":P,"type":"heading","text":"4.\tPlan","level":1,"numbered":false,
        "runs":[{"text":"4.\tPlan","bold":true}]}]),
    )
    .unwrap();
    let req = open(tmp.path(), &manager, blocks, None);
    let initial = print(&manager, &req).unwrap();
    let change = |before: &str, after: &str| {
        json!({"type":"numberHeading","index":0,"id":P,"enabled":true,
        "migration":{"before":before,"after":after}})
    };
    let submit_changes = |ops| print(&manager, &submit(&req, &initial.base_hash, ops));
    let stripped = change("4.\t", "");
    let managed = submit_changes(json!([stripped])).unwrap();
    assert!(
        matches!(&managed.doc.blocks[0], DocBlock::Heading {text,runs:Some(runs),numbered:None,..} if text=="Plan" && runs[0].bold==Some(true))
    );
    let literal = submit_changes(json!([stripped, change("", "1. ")])).unwrap();
    assert!(
        matches!(&literal.doc.blocks[0],DocBlock::Heading {text,runs:Some(runs),..} if text=="1. Plan" && runs[0].text=="1. " && !runs[0].has_text_style() && runs[1].bold==Some(true))
    );
    assert!(submit_changes(json!([change("7. ", "")])).is_err());
    assert!(submit_changes(json!([change("4.\tPlan", "")])).is_err());
}

#[tokio::test]
async fn editing_default_header_preserves_odd_even_and_first_page_footers_after_reopen() {
    let tmp = TempTestDir::new("direct-stories");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let source = dir.join("stories.docx");
    let profile = preset_modern_report();
    let document = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
        <w:p><w:r><w:t>Keep body</w:t></w:r></w:p>
        <w:sectPr><w:headerReference w:type="default" r:id="h"/>
        <w:footerReference w:type="default" r:id="odd"/>
        <w:footerReference w:type="even" r:id="even"/>
        <w:footerReference w:type="first" r:id="first"/><w:titlePg/></w:sectPr>
        </w:body></w:document>"#;
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="h" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
        <Relationship Id="odd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
        <Relationship Id="even" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/>
        <Relationship Id="first" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer3.xml"/>
        <Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
        </Relationships>"#;
    let header = r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Original header</w:t></w:r></w:p></w:hdr>"#;
    let odd = r#"<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Odd</w:t></w:r></w:p></w:ftr>"#;
    let even = odd.replace("Odd", "Even");
    let first = odd.replace(
        "<w:r><w:t>Odd</w:t></w:r>",
        r#"<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>"#,
    );
    fs::write(&source, build_zip_bytes(&[
        ("word/document.xml",document.as_bytes()),
        ("word/_rels/document.xml.rels",rels.as_bytes()),
        ("word/settings.xml",br#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:evenAndOddHeaders/></w:settings>"#),
        ("word/header1.xml",header.as_bytes()),
        ("word/footer1.xml",odd.as_bytes()),
        ("word/footer2.xml",even.as_bytes()),
        ("word/footer3.xml",first.as_bytes()),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])).unwrap();
    let info = manager
        .open_session(
            dir,
            &render,
            OpenStudioDraftSessionRequest {
                session_id: None,
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    let mut req = default_save_req(None, None, "Stories", profile);
    req.direct_authoring = Some(true);
    req.session_id = Some(info.session_id);
    req.expected_field_revision = Some(0);
    let base = print(&manager, &req).unwrap();
    assert!(!base.settings.header_footer_lock.locked);
    let mut hf = base.settings.header_footer;
    assert_eq!(hf.header_text, "Original header");
    assert_eq!(hf.different_first_page, Some(true));
    assert_eq!(hf.different_odd_even, Some(true));
    let mut footer_edit = hf.clone();
    footer_edit.footer_text = "Updated default".into();
    let changed_footer = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"setPage","page":base.settings.page,"headerFooter":footer_edit}
        ]),
    );
    let new_parts = parts(&print(&manager, &changed_footer).unwrap().bytes);
    assert!(xml(&new_parts, "word/footer1.xml").contains("Updated default"));
    assert_eq!(
        xml(&new_parts, "word/footer2.xml"),
        xml(&parts(&base.bytes), "word/footer2.xml")
    );
    hf.header_text = "Edited header".into();
    let edit = submit(
        &req,
        &base.base_hash,
        json!([
            {"type":"setPage","page":base.settings.page,"headerFooter":hf}
        ]),
    );
    let saved = save_studio_request(dir, &manager, edit).unwrap().entry;
    fs::rename(source, dir.join("moved.docx")).unwrap();
    let fresh = TemplateStudioSessionManager::default();
    let after = print(&fresh, &open_library(dir, &fresh, &saved)).unwrap();
    let before = parts(&base.bytes);
    let reopened = parts(&after.bytes);
    assert!(xml(&reopened, "word/document.xml").contains("<w:titlePg"));
    assert!(xml(&reopened, "word/settings.xml").contains("evenAndOddHeaders"));
    assert!(reopened
        .values()
        .any(|v| String::from_utf8_lossy(v).contains("Edited header")));
    for (path, marker) in [
        ("word/footer1.xml", "Odd"),
        ("word/footer2.xml", "Even"),
        ("word/footer3.xml", " PAGE "),
    ] {
        assert!(xml(&before, path).contains(marker));
        assert_eq!(xml(&reopened, path), xml(&before, path), "{path}");
    }
}
