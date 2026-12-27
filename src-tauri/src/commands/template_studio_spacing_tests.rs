//! Direct paragraph spacing from a pinned Word source to a detached document.
use super::*;

#[tokio::test]
async fn line_based_spacing_survives_inheritance_reopen_and_detached_export() {
    let source = styled_input(
        r#"<w:p><w:pPr><w:spacing w:before="0" w:beforeLines="0" w:after="0" w:afterLines="0" w:line="360" w:lineRule="auto"/></w:pPr></w:p>
        <w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr><w:r><w:t>Inherited</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Derived"/><w:spacing w:before="0"/></w:pPr><w:r><w:t>Absolute</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Derived"/><w:spacing w:afterLines="75" w:afterAutospacing="off"/></w:pPr><w:r><w:t>Relative</w:t></w:r></w:p>
        <w:p><w:r><w:t>Plain</w:t></w:r></w:p>"#,
        r#"<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="312" w:beforeLines="100" w:afterLines="150" w:line="400" w:lineRule="exact"/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/><w:pPr><w:spacing w:after="156" w:afterLines="50"/></w:pPr></w:style>"#,
    );
    let mut profile = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    assert_eq!(profile.paragraph_layouts().len(), 4);
    assert!(matches!(
        blocks[4],
        crate::models::DocBlock::Paragraph {
            layout_ref: None,
            ..
        }
    ));
    let (xml, bytes) = round_trip(&source, InputProfile::Source).await;
    assert!(!xml.contains("beforeLines"));
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let paragraphs = doc.split("<w:p>").skip(1).collect::<Vec<_>>();
    assert_eq!(paragraphs.len(), 5);
    for (paragraph, attrs) in paragraphs.iter().zip([
        r#"w:before="0" w:after="0" w:beforeLines="0" w:afterLines="0" w:line="360" w:lineRule="auto""#,
        r#"w:before="312" w:after="156" w:beforeLines="100" w:afterLines="50" w:line="400" w:lineRule="exact""#,
        r#"w:before="0" w:after="156" w:beforeLines="100" w:afterLines="50" w:line="400" w:lineRule="exact""#,
        r#"w:before="312" w:beforeLines="100" w:afterLines="75" w:line="400" w:lineRule="exact""#,
    ]) {
        assert_eq!(paragraph.matches("<w:spacing ").count(), 1);
        assert!(paragraph.contains(&format!("<w:spacing {attrs}/>")), "{paragraph}");
    }
    assert!(!paragraphs[4].contains("Lines="));
}

#[test]
fn line_based_spacing_inherits_nonzero_counts_until_an_explicit_line_reset() {
    let styles = r#"<w:docDefaults><w:pPrDefault><w:pPr>
        <w:spacing w:beforeLines="000" w:afterLines="125" w:after="300"/>
        </w:pPr></w:pPrDefault></w:docDefaults>
        <w:style w:type="paragraph" w:styleId="Absolute"><w:pPr>
        <w:spacing w:before="40" w:after="0"/></w:pPr></w:style>"#;
    let source = styled_input(
        r#"<w:p><w:pPr><w:pStyle w:val="Absolute"/></w:pPr></w:p>
        <w:p><w:pPr><w:pStyle w:val="Absolute"/><w:spacing w:afterLines="0"/></w:pPr></w:p>
        <w:p><w:pPr><w:pStyle w:val="Absolute"/><w:spacing w:afterLines="0" w:after="240"/></w:pPr></w:p>"#,
        styles,
    );
    let mut profile = preset_modern_report();
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    let sides = profile
        .paragraph_layouts()
        .iter()
        .map(|p| (p.before_twips, p.before_lines, p.after_twips, p.after_lines))
        .collect::<Vec<_>>();
    assert_eq!(
        sides,
        [
            (Some(40), None, Some(0), Some(125)),
            (Some(40), None, None, Some(0)),
            (Some(40), None, Some(240), Some(0)),
        ]
    );
}

#[tokio::test]
async fn line_based_spacing_distinguishes_an_explicit_reset_from_an_unrelated_style() {
    let styles = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>
        <w:pPr><w:spacing w:beforeLines="100"/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="Alt"><w:pPr><w:spacing w:before="80"/></w:pPr></w:style>"#;
    let body = r#"<w:p><w:pPr><w:pStyle w:val="Alt"/></w:pPr><w:r><w:t>Other</w:t></w:r></w:p>"#;
    let source = styled_input(body, styles);
    let mut profile = preset_modern_report();
    let err = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
    assert!(
        err.contains("导出样式") && err.contains("按行段距"),
        "{err}"
    );
    assert!(profile.paragraph_layouts().is_empty());

    // The detached shell retains Normal. A real zero can override it, but
    // synthesizing that zero for an absolute-only gap would clear the gap.
    let reset = body.replace(
        "</w:pPr>",
        r#"<w:spacing w:beforeLines="0" w:before="80"/></w:pPr>"#,
    );
    let source = styled_input(&format!("{reset}<w:p/>"), styles);
    let (_, output) = round_trip(&source, InputProfile::Source).await;
    let styles = String::from_utf8(parts(&output).remove("word/styles.xml").unwrap()).unwrap();
    let doc = String::from_utf8(parts(&output).remove("word/document.xml").unwrap()).unwrap();
    assert!(styles.contains(r#"<w:spacing w:beforeLines="100"/>"#));
    assert_eq!(doc.matches(r#"<w:pStyle w:val="Normal"/>"#).count(), 2);
    let mut detached = preset_modern_report();
    docx_inspector::convert_ordinary_content(&output, &mut detached).unwrap();
    assert_eq!(detached.paragraph_layouts()[0].before_twips, Some(80));
    assert_eq!(detached.paragraph_layouts()[0].before_lines, Some(0));
    assert_eq!(detached.paragraph_layouts()[1].before_lines, Some(100));
}

#[test]
fn line_based_spacing_checks_only_the_actual_output_style_and_side() {
    let styles = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Base"/>
        <w:style w:type="paragraph" w:styleId="Gap"><w:pPr><w:spacing w:afterLines="50"/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="Normal"><w:basedOn w:val="Gap"/></w:style>"#;
    let body = r#"<w:p><w:pPr><w:spacing w:beforeLines="0" w:after="80"/></w:pPr></w:p>"#;
    for (attrs, expected) in [
        (r#"w:afterLines="50""#, "按行段距"),
        (r#"w:afterAutospacing="1""#, "自动段距"),
    ] {
        let source = styled_input(body, &styles.replace(r#"w:afterLines="50""#, attrs));
        let mut profile = preset_modern_report();
        let err = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
        assert!(err.contains(expected), "{err}");
    }
    let source = styled_input(
        body,
        &styles.replace(r#"w:afterLines="50""#, r#"w:afterLines="0""#),
    );
    let mut profile = preset_modern_report();
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    assert_eq!(profile.paragraph_layouts()[0].after_twips, Some(80));
    assert_eq!(profile.paragraph_layouts()[0].after_lines, None);

    // Missing standard IDs use the declared default, even when the
    // source selected a different paragraph style with no ancestry.
    let fallback = r#"<w:style w:type="paragraph" w:styleId="Plain"/>
        <w:style w:type="paragraph" w:default="1" w:styleId="Local">
        <w:pPr><w:spacing w:afterLines="100"/></w:pPr></w:style>"#;
    let alt = body.replace("<w:pPr>", r#"<w:pPr><w:pStyle w:val="Plain"/>"#);
    let err = docx_inspector::convert_ordinary_content(&styled_input(&alt, fallback), &mut profile)
        .unwrap_err();
    assert!(err.contains("按行段距"), "{err}");
}

#[test]
fn line_based_spacing_checks_native_heading_ids_on_every_path_that_uses_them() {
    let source = styled_input(
        r#"<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p>"#,
        r#"<w:style w:type="paragraph" w:styleId="42"><w:name w:val="heading 1"/>
        <w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:spacing w:beforeLines="80"/></w:pPr></w:style>"#,
    );
    for mode in [None, Some("native"), Some("suppress"), Some("none")] {
        let result = docx_inspector::convert_for_review(
            docx_inspector::ReviewSource::Whole(&source),
            &mut preset_modern_report(),
            &mut Default::default(),
            mode,
        );
        if mode != Some("suppress") {
            let err = result.unwrap_err();
            assert!(err.contains("按行段距"), "{err}");
        } else {
            result.unwrap();
        }
    }
}

#[test]
fn line_based_spacing_checks_the_actual_property_host_and_effective_switches() {
    let style = r#"<w:style w:type="paragraph" w:styleId="Auto">
       <w:pPr><w:spacing w:afterAutospacing="on" w:after="312" w:afterLines="100"/></w:pPr>
       </w:style>"#;
    let inherited = r#"<w:p><w:pPr><w:pStyle w:val="Auto"/></w:pPr></w:p>"#;
    let disabled = inherited.replace("</w:pPr>", r#"<w:spacing w:afterAutospacing="0"/></w:pPr>"#);
    let mut profile = preset_modern_report();
    let explicit = styled_input(&disabled, style);
    docx_inspector::convert_ordinary_content(&explicit, &mut profile).unwrap();
    assert_eq!(profile.paragraph_layouts()[0].after_lines, Some(100));
    assert_eq!(profile.paragraph_layouts()[0].after_twips, Some(312));
    let active = styled_input(inherited, style);
    let error = docx_inspector::convert_ordinary_content(&active, &mut profile).unwrap_err();
    assert!(error.contains("自动段距"));
    for body in [
        r#"<w:p><w:spacing w:beforeLines="10"/></w:p>"#,
        r#"<w:p><w:pPr><w:rPr><w:spacing w:afterLines="50"/></w:rPr></w:pPr></w:p>"#,
        r#"<w:p><w:pPr><w:spacing w:beforeLines="0"><w:after/></w:spacing></w:pPr></w:p>"#,
        r#"<w:p><w:pPr><w:spacing w:beforeLines="0">50</w:spacing></w:pPr></w:p>"#,
        r#"<w:p><w:pPr xmlns:w="urn:alien"><w:spacing w:beforeLines="0"/></w:pPr></w:p>"#,
        r#"<w:p><x:pPr xmlns:x="urn:alien"><w:spacing w:beforeLines="25"/></x:pPr></w:p>"#,
        r#"<w:p><w:foo><w:pPr><w:spacing w:beforeLines="25"/></w:pPr></w:foo></w:p>"#,
        r#"<w:p><w:pPr><x:spacing xmlns:x="urn:alien" w:beforeLines="25"/></w:pPr></w:p>"#,
        r#"<w:p><w:pPr><w:spacing w:afterLines="20" w:afterLines="30"/></w:pPr></w:p>"#,
    ] {
        assert!(
            docx_inspector::convert_ordinary_content(&input(body), &mut profile).is_err(),
            "{body}"
        );
    }
}

#[test]
fn line_based_spacing_checks_the_whole_style_and_defaults_path() {
    let spacing = r#"<w:spacing w:afterLines="100"/>"#;
    for host in [
        r#"<w:style w:type="paragraph" w:styleId="Base" w:default="1"><x:pPr xmlns:x="urn:x">$</x:pPr></w:style>"#,
        r#"<x:style xmlns:x="urn:x" w:type="paragraph" w:styleId="Base" w:default="1"><w:pPr>$</w:pPr></x:style>"#,
        r#"<w:style w:type="paragraph" w:styleId="Base" w:default="1"><w:extra><w:pPr>$</w:pPr></w:extra></w:style>"#,
        r#"<w:docDefaults><x:pPrDefault xmlns:x="urn:x"><w:pPr>$</w:pPr></x:pPrDefault></w:docDefaults>"#,
        r#"<w:docDefaults xmlns:w="urn:other"><w:pPrDefault><w:pPr>$</w:pPr></w:pPrDefault></w:docDefaults>"#,
    ] {
        let source = styled_input("<w:p/>", &host.replace('$', spacing));
        let error = docx_inspector::direct_body_style(&source).unwrap_err();
        assert!(error.contains("段距位置无效"), "{host}: {error}");
    }
}

#[test]
fn line_based_spacing_blocks_unrepresentable_table_inheritance_and_automatic_defaults() {
    let table = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    let defaults = "<w:docDefaults><w:pPrDefault><w:pPr>$</w:pPr></w:pPrDefault></w:docDefaults>";
    let auto = defaults.replace('$', r#"<w:spacing w:afterAutospacing="on"/>"#);
    let cancel =
        r#"<w:p><w:pPr><w:spacing w:afterAutospacing="0" w:afterLines="50"/></w:pPr></w:p>"#;
    // The local override cannot make the reusable body default representable.
    assert!(
        docx_inspector::direct_body_style(&styled_input(cancel, &auto))
            .unwrap_err()
            .contains("自动段距")
    );
    for styles in [
        auto,
        defaults.replace('$', r#"<w:spacing w:beforeLines="0"/>"#),
        r#"<w:style w:type="paragraph" w:default="1" w:styleId="Default"><w:pPr><w:spacing w:afterLines="40"/></w:pPr></w:style>"#.into(),
    ] {
        let mut profile = preset_modern_report();
        let source = styled_input(table, &styles);
        let error = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
        assert!(error.contains("段距"), "{styles}: {error}");
        assert!(profile.paragraph_layouts().is_empty());
        assert!(profile.table_layouts.is_none());
    }
}

#[test]
fn line_based_spacing_in_a_table_style_is_rejected_at_the_table_property_boundary() {
    let source = styled_input(
        "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>",
        r#"<w:style w:type="table" w:default="1" w:styleId="Default"><w:pPr><w:spacing w:beforeLines="100"/></w:pPr></w:style>"#,
    );
    let mut profile = preset_modern_report();
    let error = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
    assert!(error.contains("表格属性或结构 pPr"), "{error}");
    assert!(profile.paragraph_layouts().is_empty());
    assert!(profile.table_layouts.is_none());
}

#[test]
fn line_based_spacing_rejects_invalid_automatic_or_ambiguous_values() {
    for attrs in [
        r#"w:beforeLines="-1""#,
        r#"w:afterLines="0.5""#,
        r#"w:beforeLines="+5""#,
        r#"w:afterLines="31681""#,
        r#"w:beforeLines="65536""#,
        r#"w:beforeLines="0" w:before="31681""#,
        r#"w:beforeLines="100" w:beforeAutospacing="true""#,
        r#"w:afterAutospacing="1""#,
        r#"w:afterAutospacing="invalid" w:afterLines="0""#,
        r#"w:beforeLines="50" w:lineRule="exact""#,
        r#"w:afterLines="10" w:line="240" w:lineRule="unknown""#,
        r#"xmlns:beforeLines="15""#,
        r#"xmlns:w="urn:other" w:afterLines="25""#,
        r#"w:beforeLines="20"/><w:spacing w:beforeLines="30""#,
    ] {
        let body = format!(r#"<w:p><w:pPr><w:spacing {attrs}/></w:pPr></w:p>"#);
        let mut profile = preset_modern_report();
        assert!(
            docx_inspector::convert_ordinary_content(&input(&body), &mut profile).is_err(),
            "{attrs}"
        );
        assert!(profile.paragraph_layouts().is_empty());
        let style = format!(
            r#"<w:style w:type="paragraph" w:styleId="Base" w:default="1"><w:pPr><w:spacing {attrs}/></w:pPr></w:style>"#
        );
        let inherited = styled_input("<w:p/>", &style);
        assert!(
            docx_inspector::direct_body_style(&inherited).is_err(),
            "{attrs}"
        );
        assert!(
            docx_inspector::convert_ordinary_content(&inherited, &mut profile).is_err(),
            "{attrs}"
        );
    }
}

#[tokio::test]
async fn none_mode_rejects_spacing_from_the_detached_native_heading_before_publication() {
    // Preview uses Heading1. Reopening without an override selects the
    // native numbered style 42, even when its number is suppressed.
    let bytes = styled_input(
        r#"<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p>"#,
        r#"<w:style w:type="paragraph" w:styleId="42"><w:name w:val="heading 1"/>
        <w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:spacing w:beforeLines="80"/></w:pPr></w:style>"#,
    );
    assert_none_mode_rejected_before_publication(bytes, "按行段距").await;
}

#[tokio::test]
async fn none_mode_rejects_highlight_from_the_detached_native_heading_before_publication() {
    let styles = r#"<w:style w:type="paragraph" w:styleId="Base"><w:rPr>
        <w:highlight w:val="yellow"/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="42"><w:name w:val="heading 1"/>
        <w:basedOn w:val="Base"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>"#;
    let reset = r#"<w:rPr><w:highlight w:val="none"/></w:rPr>"#;
    let heading = |mark: &str, text: &str| {
        styled_input(
            &format!(
                r#"<w:p><w:pPr><w:outlineLvl w:val="0"/>{mark}</w:pPr><w:r>{text}<w:t>Heading</w:t></w:r></w:p>"#,
            ),
            styles,
        )
    };
    for (mark, text) in [("", ""), (reset, ""), ("", reset)] {
        assert_none_mode_rejected_before_publication(heading(mark, text), "高亮").await;
    }
    let (_, bytes) = replay_mode(&heading(reset, reset), InputProfile::Source, Some("none")).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let (mark, text) = doc.split_once("</w:pPr>").unwrap();
    assert!(mark.contains(r#"<w:pStyle w:val="42"/>"#), "{mark}");
    for host in [mark, text] {
        assert_eq!(host.matches(r#"<w:highlight w:val="none"/>"#).count(), 1);
    }
}

async fn assert_none_mode_rejected_before_publication(bytes: Vec<u8>, expected: &str) {
    let tmp = TempTestDir::new("none-mode-inheritance");
    let source = tmp.path().join("heading.docx");
    let library = tmp.path().join("library");
    fs::create_dir(&library).unwrap();
    fs::write(&source, bytes).unwrap();
    let mut profile = preset_modern_report();
    let manager = TemplateStudioSessionManager::default();
    let render = RenderServiceManager::default();
    let info = manager
        .open_session(
            tmp.path(),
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
    profile.typography.body = info.source_body.unwrap();
    let mut req = default_save_req(None, None, "Heading", profile);
    req.session_id = Some(info.session_id.clone());
    req.expected_field_revision = Some(0);
    req.direct_authoring = Some(true);
    req.heading_numbering_mode = Some("none".into());
    let draft = crate::models::StudioDirectDraft {
        effective_profile: req.effective_profile.clone(),
        heading_numbering_mode: req.heading_numbering_mode.clone(),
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
            .map(|_| ())
        })
        .unwrap_err();
    assert!(preview.contains(expected), "{preview}");
    let save = save_studio_request(&library, &manager, req).unwrap_err();
    assert!(save.contains(expected), "{save}");
    assert!(fs::read_dir(&library).unwrap().next().is_none());
    manager.close_session(&render, &info.session_id).unwrap();
}
