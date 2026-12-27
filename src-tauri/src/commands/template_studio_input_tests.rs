//! Real direct save, independent reopen and detached DOCX compilation.
//! A private input can be exercised locally without adding it to the suite.
use super::*;

#[path = "template_studio_script_tests.rs"]
mod script_tests;
#[path = "template_studio_table_style_tests.rs"]
mod table_style_tests;

enum InputProfile {
    Emphasized,
    Modern,
    Source,
}

async fn round_trip(source_bytes: &[u8], base: InputProfile) -> (String, Vec<u8>) {
    replay_mode(source_bytes, base, None).await
}

async fn replay_mode(bytes: &[u8], base: InputProfile, mode: Option<&str>) -> (String, Vec<u8>) {
    let tmp = TempTestDir::new("direct-input");
    let dir = tmp.path();
    let source = dir.join("input.docx");
    fs::write(&source, bytes).unwrap();
    let mut profile = preset_modern_report();
    // Match the desktop table roles for both the preset and pinned source.
    profile.typography.table_header.keep_with_next = Some(false);
    profile.typography.table_cell.keep_with_next = Some(false);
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
    // Match the workspace's initial projection, or an explicit role edit.
    // Neither path can analyze the deleted file.
    match base {
        InputProfile::Source => profile.typography.body = info.source_body.unwrap(),
        InputProfile::Emphasized => {
            profile.typography.body.bold = true;
            profile.typography.body.italic = true;
        }
        InputProfile::Modern => {}
    }
    let body = serde_json::to_value(&profile.typography.body).unwrap();
    let mut req = default_save_req(None, None, "Example", profile);
    req.heading_numbering_mode = mode.map(str::to_owned);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    let (preview, before) = draft_pages(&manager, &req);
    let saved = save_studio_request(dir, &manager, req).unwrap().entry;
    assert_eq!(
        serde_json::to_value(&saved.profile.typography.body).unwrap(),
        body
    );
    manager.close_session(&render, &info.session_id).unwrap();
    let reopened = open_library(dir, &manager, &saved);
    let (reprint, after) = draft_pages(&manager, &reopened);
    assert!(before.blocks == after.blocks, "master changed on reopen");
    let path = dir.join("detached.od");
    create(dir, &path, &saved).unwrap();
    fs::remove_file(dir.join(format!("{}.dotx", saved.id))).unwrap();
    let payload = od_format::read_od_file(&path).unwrap();
    assert!(payload.error.is_none() && payload.warnings.is_empty());
    assert_eq!(
        serde_json::to_value(&payload.template_snapshot.typography.body).unwrap(),
        body
    );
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
    if matches!(base, InputProfile::Source) {
        // The three prints use unrelated packages. Compare the actual body
        // formatting independently of media IDs and generated bookmarks.
        let measurements = |package: &[u8]| {
            let doc =
                String::from_utf8(parts(package).remove("word/document.xml").unwrap()).unwrap();
            doc.split('<')
                .filter(|s| {
                    s.starts_with("w:jc ")
                        || s.starts_with("w:color ")
                        || s.starts_with("w:shd ")
                        || s.starts_with("w:spacing ")
                        || s.starts_with("w:highlight ")
                        || matches!(
                            s.split([' ', '/', '>']).next(),
                            Some("w:b" | "w:bCs" | "w:i" | "w:iCs")
                        )
                })
                .map(|s| s.split('>').next().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(measurements(&preview), measurements(&reprint));
        assert_eq!(measurements(&preview), measurements(&bytes));
    }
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

#[path = "template_studio_highlight_tests.rs"]
mod highlight_tests;

#[tokio::test]
async fn explicit_resets_survive_direct_save_reopen_and_detached_export() {
    let source = input(
        r#"<w:p><w:r><w:t>Inherit</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/></w:rPr><w:t>Reset</w:t></w:r></w:p>"#,
    );
    let (xml, bytes) = round_trip(&source, InputProfile::Emphasized).await;
    assert!(
        xml.contains(r#"Inherit<span bold="false" italic="false" bold-cs="inherit" italic-cs="inherit">Reset</span>"#),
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
    assert!(!run.contains("<w:bCs") && !run.contains("<w:iCs"));
}

#[test]
fn explicit_resets_reject_unsupported_or_malformed_direct_flags() {
    for flags in [
        r#"<w:b w:val="bad"/><w:b w:val="0"/>"#,
        r#"<w:i w:val="bad"/>"#,
        r#"<w:b w:val="off"/><w:bCs/><w:bCs/>"#,
        r#"<w:iCs w:val="00"/>"#,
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

fn styled_input(body: &str, styles: &str) -> Vec<u8> {
    let mut entries = parts(&input(body));
    let xml = format!(
        r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">{styles}</w:styles>"#
    );
    entries.insert("word/styles.xml".into(), xml.into_bytes());
    entries.insert(
        "word/_rels/document.xml.rels".into(),
        br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
        </Relationships>"#.to_vec(),
    );
    pack(entries)
}

#[tokio::test]
async fn pinned_body_defaults_survive_reopen_and_detached_export_without_guessing_from_samples() {
    let source = styled_input(
        r#"<w:p><w:r><w:t>Plain</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr>
        <w:r><w:rPr><w:color w:val="BB0000"/></w:rPr><w:t>Sample</w:t></w:r></w:p>"#,
        r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
        <w:name w:val="Sensitive name"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>"#,
    );
    let spec = docx_inspector::direct_body_style(&source).unwrap();
    assert_eq!(spec.size_pt, 16.);
    assert_eq!(spec.align, "left");
    assert_eq!(spec.color, "#000000");
    assert!(!serde_json::to_string(&spec).unwrap().contains("Sensitive"));
    let (_, output) = round_trip(&source, InputProfile::Source).await;
    let doc = String::from_utf8(parts(&output).remove("word/document.xml").unwrap()).unwrap();
    for tag in [
        r#"<w:color w:val="000000"/>"#,
        r#"<w:jc w:val="left"/>"#,
        r#"<w:color w:val="BB0000"/>"#,
        r#"<w:jc w:val="center"/>"#,
    ] {
        assert!(doc.contains(tag), "missing {tag} in {doc}");
    }
    assert!(!doc.contains("1E293B"));
    assert!(!doc.contains(r#"<w:jc w:val="both"/>"#));
}

#[test]
fn body_defaults_use_declared_style_ancestry_and_document_defaults() {
    let plain = docx_inspector::direct_body_style(&input("<w:p/>")).unwrap();
    assert_eq!(plain.color, "#000000");
    assert_eq!(plain.align, "left");
    let defaults = r#"<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="29"/></w:rPr></w:rPrDefault></w:docDefaults>"#;
    let styles = format!(
        r#"{defaults}
        <w:style w:type="paragraph" w:styleId="Normal"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:color w:val="135724"/></w:rPr></w:style>
        <w:style w:type="paragraph" w:default="1" w:styleId="Body"><w:basedOn w:val="Base"/>
        <w:pPr><w:jc w:val="right"/></w:pPr></w:style>"#
    );
    let body = docx_inspector::direct_body_style(&styled_input("<w:p/>", &styles)).unwrap();
    assert_eq!(body.size_pt, 14.5);
    assert_eq!(body.color, "#135724");
    assert_eq!(body.align, "right");
    let bare = docx_inspector::direct_body_style(&styled_input("<w:p/>", defaults)).unwrap();
    assert_eq!(bare.size_pt, 14.5);
    let physical = r#"<w:style w:type="paragraph" w:styleId="Default" w:default="true">
        <w:pPr><w:shd w:fill="101010"/><w:spacing w:before="103" w:after="19" w:line="293" w:lineRule="auto"/>
        <w:ind w:firstLineChars="125"/><w:keepNext/></w:pPr>
        <w:rPr><w:b/><w:i/><w:color w:val="auto"/></w:rPr></w:style>"#;
    let spec = docx_inspector::direct_body_style(&styled_input("<w:p/>", physical)).unwrap();
    assert_eq!(spec.background_color.as_deref(), Some("#101010"));
    assert_eq!(spec.color, "#FFFFFF");
    assert_eq!(spec.space_before_pt, 5.15);
    assert_eq!(spec.space_after_pt, 0.95);
    assert_eq!(spec.line_spacing_value, 293.0 / 240.0);
    assert_eq!(spec.first_line_indent_chars, 1.25);
    assert_eq!(spec.keep_with_next, Some(true));
    assert!(spec.bold && spec.italic);
    let ruled = styles.replace(
        r#"<w:jc w:val="right"/>"#,
        r#"<w:pBdr><w:bottom w:val="double" w:sz="10"/></w:pBdr>"#,
    );
    let convert = |xml: &str, styles: &str| {
        docx_inspector::convert_ordinary_content(
            &styled_input(xml, styles),
            &mut preset_modern_report(),
        )
    };
    let err = convert("<w:p/>", &ruled).unwrap_err();
    assert!(err.contains("段落边框"), "{err}");
    convert(
        r#"<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr></w:p>"#,
        &ruled,
    )
    .unwrap();
    let cancelled = format!(
        r#"{ruled}<w:style w:type="paragraph" w:styleId="Plain">
        <w:basedOn w:val="Body"/><w:pPr><w:pBdr><w:bottom w:val="nil"/></w:pBdr></w:pPr></w:style>"#
    );
    convert(
        r#"<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr></w:p>"#,
        &cancelled,
    )
    .unwrap();
    for edge in ["top", "right", "between", "bar", "unknown"] {
        let unsupported = cancelled.replace(
            r#"<w:bottom w:val="nil"/>"#,
            &format!(r#"<w:{edge} w:val="single"/><w:bottom w:val="nil"/>"#),
        );
        assert!(convert(
            r#"<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr></w:p>"#,
            &unsupported
        )
        .is_err());
    }
    for bad in [
        styles.replace("w:default=\"1\"", "w:default=\"wrong\""),
        styles.replace("w:val=\"Base\"", "w:val=\"Missing\""),
        styles.replace("w:val=\"Base\"", "w:val=\"Body\""),
        styles.replace("w:val=\"135724\"", "w:themeColor=\"missing\""),
    ] {
        assert!(docx_inspector::direct_body_style(&styled_input("<w:p/>", &bad)).is_err());
    }
}

#[tokio::test]
async fn detached_body_shading_and_automatic_text_follow_the_effective_paragraph() {
    let styles = r#"
        <w:style w:type="paragraph" w:default="1" w:styleId="Body">
            <w:pPr><w:shd w:val="clear" w:fill="101010"/></w:pPr>
            <w:rPr><w:color w:val="auto"/></w:rPr>
        </w:style>
        <w:style w:type="paragraph" w:styleId="Light">
            <w:basedOn w:val="Body"/>
            <w:pPr><w:shd w:val="clear" w:fill="FFFFFF"/></w:pPr>
            <w:rPr><w:color w:val="000000"/></w:rPr>
        </w:style>
        <w:style w:type="paragraph" w:styleId="Other"/>"#;
    let text = r#"
        <w:p><w:r><w:t>Dark</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Light"/></w:pPr><w:r><w:t>Light</w:t></w:r></w:p>
        <w:p><w:pPr><w:shd w:val="nil"/></w:pPr><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>Reset</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Other"/></w:pPr><w:r><w:t>Unrelated</w:t></w:r></w:p>
        <w:p><w:pPr><w:shd w:fill="DDDDDD"/></w:pPr><w:r><w:t>Light auto</w:t></w:r></w:p>"#;
    let (_, bytes) = round_trip(&styled_input(text, styles), InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    for (label, fill, color) in [
        ("Dark", r#"w:fill="101010""#, "FFFFFF"),
        ("Light", r#"w:fill="FFFFFF""#, "000000"),
        ("Reset", r#"<w:shd w:val="nil"/>"#, "000000"),
        ("Unrelated", r#"<w:shd w:val="nil"/>"#, "000000"),
        ("Light auto", r#"w:fill="DDDDDD""#, "000000"),
    ] {
        let paragraph = doc
            .split("</w:p>")
            .find(|p| p.contains(&format!(">{label}</w:t>")))
            .unwrap();
        assert!(paragraph.contains(fill), "{label}: {paragraph}");
        assert!(
            paragraph
                .rsplit_once("<w:r>")
                .unwrap()
                .1
                .contains(&format!(r#"<w:color w:val="{color}"/>"#)),
            "{label}: {paragraph}"
        );
    }
}

#[tokio::test]
async fn source_theme_fill_wins_over_the_cache_and_invalid_shading_cannot_be_published() {
    let body = "<w:p><w:r><w:t>Theme</w:t></w:r></w:p>";
    let styled = |attrs: &str| {
        styled_input(
            body,
            &format!(
                r#"<w:style w:styleId="Body" w:type="paragraph" w:default="on">
        <w:pPr><w:shd {attrs}/></w:pPr></w:style>"#
            ),
        )
    };
    let mut entries = parts(&styled(r#"w:themeFill="accent1" w:fill="FFFFFF""#));
    entries.insert(
        "word/theme/theme1.xml".into(),
        br#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:clrScheme><a:accent1><a:srgbClr val="142333"/></a:accent1></a:clrScheme></a:theme>"#
            .to_vec(),
    );
    let source = pack(entries);
    let spec = docx_inspector::direct_body_style(&source).unwrap();
    assert_eq!(spec.background_color.as_deref(), Some("#142333"));
    assert_eq!(spec.color, "#FFFFFF");
    let (_, output) = round_trip(&source, InputProfile::Source).await;
    let doc = String::from_utf8(parts(&output).remove("word/document.xml").unwrap()).unwrap();
    assert!(doc.contains(r#"w:fill="142333""#));
    for attrs in [
        r#"w:themeFill="accent1" w:fill="FFFFFF""#,
        r#"w:fill="auto" w:themeFillTint="F0""#,
        r#"w:val="pct50" w:fill="FFFFFF""#,
        r#"w:fill="123""#,
        r#"w:fill="XX0000""#,
    ] {
        assert!(
            docx_inspector::direct_body_style(&styled(attrs)).is_err(),
            "{attrs}"
        );
        let direct = input(&format!(r#"<w:p><w:pPr><w:shd {attrs}/></w:pPr></w:p>"#));
        assert!(
            docx_inspector::convert_ordinary_content(&direct, &mut preset_modern_report()).is_err(),
            "{attrs}"
        );
    }
    let mut profile = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&input(body), &mut profile).unwrap();
    assert!(matches!(&blocks[0],DocBlock::Paragraph{runs,..} if runs[0].color.is_none()));
}

#[tokio::test]
async fn source_body_accepts_word_default_switches_and_uses_the_same_theme_as_runs() {
    let normal = r#"<w:style w:type="paragraph" w:styleId="Normal" w:default="off">
        <w:name w:val="Normal"/><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style>"#;
    let defaults = r#"<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="0000AA"/></w:rPr></w:rPrDefault></w:docDefaults>"#;
    let text = "<w:p><w:r><w:t>Test</w:t></w:r></w:p>";
    let styles = format!(
        r#"{defaults}{normal}
        <w:style w:type="paragraph" w:styleId="Other" w:default="on"><w:rPr>
        <w:rFonts w:ascii="Cached" w:asciiTheme="minorHAnsi" w:eastAsia="A&amp;B"/>
        <w:color w:val="008000"/></w:rPr></w:style>"#
    );
    let mut entries = parts(&styled_input(text, &styles));
    entries.insert(
        "word/theme/theme1.xml".into(),
        br#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <a:majorFont><a:latin typeface="Major"/></a:majorFont>
            <a:minorFont><a:latin typeface="Minor"/></a:minorFont></a:theme>"#
            .to_vec(),
    );
    let source = pack(entries);
    let body = docx_inspector::direct_body_style(&source).unwrap();
    assert_eq!(body.color, "#008000");
    assert_eq!(body.font_en, "Minor");
    assert_eq!(body.font_zh, "A&B");
    let (_, bytes) = round_trip(&source, InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    assert!(doc.contains(r#"w:ascii="Minor""#), "{doc}");
    assert!(doc.contains(r#"w:eastAsia="A&amp;B""#), "{doc}");
    for extra in [
        "",
        r#"<w:style w:type="paragraph" w:styleId="Empty" w:default="true"/>"#,
        r#"<w:style w:type="paragraph" w:styleId="Off" w:default="false"><w:rPr><w:color w:val="CC0000"/></w:rPr></w:style>"#,
    ] {
        let xml = format!("{defaults}{normal}{extra}");
        let spec = docx_inspector::direct_body_style(&styled_input(text, &xml)).unwrap();
        assert_eq!(spec.color, "#0000AA");
    }
}

#[tokio::test]
async fn invalid_body_default_preserves_reference_but_blocks_direct_print_and_save() {
    let tmp = TempTestDir::new("direct-defaults");
    let dir = tmp.path();
    let source = dir.join("input.docx");
    let bytes = styled_input(
        "<w:p><w:r><w:t>Reference</w:t></w:r></w:p>",
        r#"<w:style w:type="paragraph" w:styleId="Normal" w:default="1">
        <w:pPr><w:spacing w:after="-40"/></w:pPr></w:style>"#,
    );
    fs::write(&source, &bytes).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let profile = preset_modern_report();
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
    fs::write(&source, input("<w:p/>")).unwrap();
    assert_eq!(fs::read(&info.source_render_path).unwrap(), bytes);
    assert_eq!(manager.get_source_bytes(&info.session_id).unwrap(), bytes);
    assert_eq!(
        serde_json::to_value(&info.profile).unwrap(),
        serde_json::to_value(&profile).unwrap()
    );
    assert!(serde_json::to_value(&info)
        .unwrap()
        .get("sourceBody")
        .is_none());
    let error = manager
        .with_fields(&info.session_id, 0, |fields| fields.direct_draft_id())
        .unwrap_err();
    assert!(error.contains("正文默认样式"), "{error}");
    let mut req = default_save_req(None, None, "Example", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    assert_eq!(save_studio_request(dir, &manager, req).unwrap_err(), error);
    manager.close_session(&render, &info.session_id).unwrap();
}

#[path = "template_studio_spacing_tests.rs"]
mod spacing_tests;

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
        Err(std::env::VarError::NotPresent) => InputProfile::Source,
        Ok(value) if value == "modern" => InputProfile::Modern,
        _ => panic!("ONEDOC_DIRECT_BASE must be 'modern' or omitted"),
    };
    let (_, bytes) = round_trip(&original, profile).await;
    if let Some(target) = std::env::var_os("ONEDOC_DIRECT_EXPORT") {
        crate::common::fs_io::write_exclusive_new_file(Path::new(&target), &bytes).unwrap();
    }
    assert!(fs::read(path).unwrap() == original);
}
