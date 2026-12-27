//! Real direct save, independent reopen and detached DOCX compilation.
//! A private input can be exercised locally without adding it to the suite.
use super::*;

enum InputProfile {
    Emphasized,
    Modern,
    Analyzed,
}

async fn round_trip(source_bytes: &[u8], base: InputProfile) -> (String, Vec<u8>) {
    let tmp = TempTestDir::new("direct-input");
    let dir = tmp.path();
    let source = dir.join("input.docx");
    fs::write(&source, source_bytes).unwrap();
    let profile = match base {
        InputProfile::Modern => {
            let mut profile = preset_modern_report();
            // Studio's makeSpec sets both table roles to explicit false.
            profile.typography.table_header.keep_with_next = Some(false);
            profile.typography.table_cell.keep_with_next = Some(false);
            profile
        }
        InputProfile::Analyzed => {
            docx_inspector::analyze_docx_styles(source.to_str().unwrap(), preset_modern_report())
                .unwrap()
                .profile
        }
        InputProfile::Emphasized => {
            let mut profile = preset_modern_report();
            profile.typography.body.bold = true;
            profile.typography.body.italic = true;
            profile
        }
    };
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let info = manager
        .open_session(
            dir,
            &render,
            OpenStudioDraftSessionRequest {
                source_file_path: source.to_string_lossy().into_owned(),
                base_profile: profile.clone(),
                role_map: None,
                session_id: None,
                zone_selection: None,
            },
        )
        .await
        .unwrap();
    fs::remove_file(source).unwrap();
    let mut req = default_save_req(None, None, "Example", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    let (_, before) = draft_pages(&manager, &req);
    let saved = save_studio_request(dir, &manager, req).unwrap().entry;
    manager.close_session(&render, &info.session_id).unwrap();
    let reopened = open_library(dir, &manager, &saved);
    let (_, after) = draft_pages(&manager, &reopened);
    assert!(before.blocks == after.blocks, "master changed on reopen");
    let path = dir.join("detached.od");
    create(dir, &path, &saved).unwrap();
    fs::remove_file(dir.join(format!("{}.dotx", saved.id))).unwrap();
    let payload = od_format::read_od_file(&path).unwrap();
    assert!(payload.error.is_none() && payload.warnings.is_empty());
    let mut doc = payload.document;
    let entry = payload.native_template.unwrap();
    let shell = od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut doc],
        &payload.template_snapshot,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        None,
        Some(&path),
    )
    .unwrap()
    .unwrap();
    let assets = od_format::load_od_assets_map(&path).unwrap();
    let (bytes, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &doc,
        &payload.template_snapshot,
        &shell,
        None,
        None,
        Some(&assets),
        CompressionMethod::Deflated,
    )
    .unwrap();
    (payload.doc_xml, bytes)
}

fn input(body: &str) -> Vec<u8> {
    let doc = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}<w:sectPr/></w:body></w:document>"#
    );
    build_zip_bytes(&[
        ("word/document.xml",doc.as_bytes()),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#),
    ])
}

#[tokio::test]
async fn explicit_resets_survive_direct_save_reopen_and_detached_export() {
    let source = input(
        r#"<w:p><w:r><w:t>Inherit</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/></w:rPr><w:t>Reset</w:t></w:r></w:p>"#,
    );
    let (xml, bytes) = round_trip(&source, InputProfile::Emphasized).await;
    assert!(
        xml.contains(r#"Inherit<span bold="false" italic="false">Reset</span>"#),
        "{xml}"
    );
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let run = doc
        .split_once(">Reset</w:t>")
        .unwrap()
        .0
        .rsplit_once("<w:r>")
        .unwrap()
        .1;
    assert!(run.contains(r#"<w:b w:val="0"/>"#));
    assert!(run.contains(r#"<w:i w:val="0"/>"#));
    assert!(run.contains(r#"<w:bCs w:val="0"/>"#));
    assert!(run.contains(r#"<w:iCs w:val="0"/>"#));
}

#[test]
fn explicit_resets_reject_unsupported_or_malformed_direct_flags() {
    for flags in [
        r#"<w:b w:val="bad"/><w:b w:val="0"/>"#,
        r#"<w:i w:val="bad"/>"#,
        r#"<w:b w:val="off"/><w:bCs/>"#,
        r#"<w:iCs w:val="0"/>"#,
    ] {
        let source = input(&format!(
            "<w:p><w:r><w:rPr>{flags}</w:rPr><w:t>x</w:t></w:r></w:p>"
        ));
        assert!(
            docx_inspector::convert_ordinary_content(&source, &mut preset_modern_report()).is_err()
        );
    }
}

#[tokio::test]
async fn cell_spacing_survives_direct_save_reopen_and_detached_export() {
    let cell = |align, text| {
        format!(
            r#"<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4422"/><w:tcBorders>
        <w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/>
        </w:tcBorders></w:tcPr><w:p><w:pPr>
        <w:spacing w:lineRule="exact" w:line="560" w:before="0" w:after="0"/><w:jc w:val="{align}"/>
        </w:pPr><w:r><w:rPr><w:b w:val="0"/><w:sz w:val="32"/></w:rPr>
        <w:t>{text}</w:t></w:r></w:p></w:tc>"#
        )
    };
    let table = format!(
        r#"<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="5669"/><w:gridCol w:w="3175"/></w:tblGrid>
        <w:tr>{}{}</w:tr></w:tbl>"#,
        cell("left", "Start"),
        cell("right", "End"),
    );
    let (_, bytes) = round_trip(&input(&table), InputProfile::Modern).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    assert!(doc.contains(r#"<w:gridCol w:w="5669"/><w:gridCol w:w="3175"/>"#));
    let table_props = doc
        .split_once("<w:tblPr>")
        .unwrap()
        .1
        .split_once("</w:tblPr>")
        .unwrap()
        .0;
    assert!(!table_props.contains("<w:jc"));
    let cells: Vec<_> = doc
        .split("<w:tc>")
        .skip(1)
        .map(|s| s.split_once("</w:tc>").unwrap().0)
        .collect();
    assert_eq!(cells.len(), 2);
    for (cell, align) in cells.iter().zip(["left", "right"]) {
        assert!(cell.contains(r#"<w:tcW w:w="4422" w:type="dxa"/>"#));
        assert!(cell.contains(&format!(r#"<w:jc w:val="{align}"/>"#)));
        assert!(cell.contains(r#"<w:b w:val="0"/>"#));
        assert!(cell.contains(r#"<w:color w:val="000000"/>"#));
        assert_eq!(cell.matches("<w:spacing ").count(), 1);
        assert!(cell
            .contains(r#"<w:spacing w:before="0" w:after="0" w:line="560" w:lineRule="exact"/>"#));
    }
}

#[tokio::test]
async fn adjacent_plain_cell_runs_survive_direct_replay_with_automatic_color() {
    let source=input("<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>");
    let (_, bytes) = round_trip(&source, InputProfile::Modern).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let cell = doc.split_once("<w:tc>").unwrap().1;
    assert!(cell.contains(">AB</w:t>"));
    assert!(cell
        .split_once("<w:r>")
        .unwrap()
        .1
        .contains(r#"<w:color w:val="000000"/>"#));
}

#[tokio::test]
async fn paragraph_bottom_rules_preserve_identity_and_detached_measurements() {
    let line = |size, color| {
        format!(
            r#"<w:pBdr><w:bottom w:val="single" w:sz="{size}" w:space="1" w:color="{color}"/></w:pBdr>"#
        )
    };
    let paragraph =
        |rule: &str, text| format!("<w:p><w:pPr>{rule}</w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>");
    let thin = line(6, "000000");
    let thick = line(12, "C00000");
    let body = [
        paragraph(&thin, "A"),
        format!("<w:p><w:pPr>{thin}</w:pPr></w:p>"),
        format!("<w:p><w:pPr>{thick}</w:pPr></w:p>"),
        paragraph("", "D"),
    ]
    .concat();
    let source = input(&body);
    let mut profile = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    assert_eq!(profile.paragraph_layouts().len(), 2);
    let references: Vec<_> = blocks
        .iter()
        .map(|block| {
            let crate::models::DocBlock::Paragraph { layout_ref, .. } = block else {
                panic!()
            };
            layout_ref.as_deref()
        })
        .collect();
    assert_eq!(references[0], references[1]);
    assert_ne!(references[0], references[2]);
    assert!(references[3].is_none());
    for block in &blocks[1..3] {
        assert!(matches!(block,crate::models::DocBlock::Paragraph { runs,.. } if runs.is_empty()));
    }
    let (_, bytes) = round_trip(&source, InputProfile::Modern).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    assert_eq!(doc.matches("<w:pBdr>").count(), 3);
    assert_eq!(doc.matches(&thin).count(), 2);
    assert_eq!(doc.matches(&thick).count(), 1);
}

#[test]
fn paragraph_bottom_rules_reject_ambiguous_or_unsupported_edges() {
    let good = r#"<w:bottom w:val="single" w:sz="6" w:space="1" w:color="123ABC"/>"#;
    for bad in [
        String::new(),
        good.repeat(2),
        good.replace("bottom", "left"),
        good.replace("single", "double"),
        good.replace("123ABC", "auto"),
        good.replace(r#" w:space="1""#, ""),
        good.replace(r#"w:sz="6""#, r#"w:sz="1""#),
        good.replace(r#"w:sz="6""#, r#"w:sz="2.5""#),
        good.replace(r#"w:space="1""#, r#"w:space="32""#),
        good.replace("w:color", "xmlns:color"),
        good.replace("w:sz", r#"xmlns:w="urn:wrong" w:sz"#),
        good.replace("w:color", r#"w:themeColor="accent1" w:color"#),
        good.replace("/>", "><w:foo/></w:bottom>"),
        format!("{good}</w:pBdr><w:pBdr>{good}"),
    ] {
        let source = input(&format!("<w:p><w:pPr><w:pBdr>{bad}</w:pBdr></w:pPr></w:p>"));
        let error = docx_inspector::convert_ordinary_content(&source, &mut preset_modern_report())
            .unwrap_err();
        assert!(error.contains("边框"), "{bad}: {error}");
    }
}

#[tokio::test]
async fn centered_table_preserves_omitted_cell_alignment_after_detached_replay() {
    let source = input(
        r#"<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr>
        <w:tr><w:tc><w:p><w:r><w:t>First</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Next</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:pPr><w:jc w:val="left"/></w:pPr></w:p></w:tc>
        <w:tc><w:p/></w:tc></w:tr></w:tbl>"#,
    );
    let (_, bytes) = round_trip(&source, InputProfile::Modern).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let table = doc
        .split_once("<w:tbl>")
        .unwrap()
        .1
        .split_once("</w:tbl>")
        .unwrap()
        .0;
    assert!(table
        .split_once("</w:tblPr>")
        .unwrap()
        .0
        .contains(r#"<w:jc w:val="center"/>"#));
    let cells: Vec<_> = table
        .split("<w:tc>")
        .skip(1)
        .map(|part| part.split_once("</w:tc>").unwrap().0)
        .collect();
    assert_eq!(cells.len(), 4);
    for (cell, align) in cells.iter().zip([None, Some("right"), Some("left"), None]) {
        let props = cell.split_once("</w:pPr>").unwrap().0;
        assert_eq!(props.contains("<w:jc "), align.is_some());
        if let Some(align) = align {
            assert!(props.contains(&format!(r#"<w:jc w:val="{align}"/>"#)));
        }
        assert!(props.contains(r#"<w:color w:val="000000"/>"#));
    }
}

#[tokio::test]
async fn local_direct_replay() {
    let Some(path) = std::env::var_os("ONEDOC_DIRECT_INPUT") else {
        return;
    };
    let original = fs::read(&path).unwrap();
    let profile = match std::env::var("ONEDOC_DIRECT_BASE") {
        Err(std::env::VarError::NotPresent) => InputProfile::Analyzed,
        Ok(value) if value == "modern" => InputProfile::Modern,
        _ => panic!("ONEDOC_DIRECT_BASE must be 'modern' or omitted"),
    };
    let (_, bytes) = round_trip(&original, profile).await;
    if let Some(target) = std::env::var_os("ONEDOC_DIRECT_EXPORT") {
        crate::common::fs_io::write_exclusive_new_file(Path::new(&target), &bytes).unwrap();
    }
    assert!(fs::read(path).unwrap() == original);
}
