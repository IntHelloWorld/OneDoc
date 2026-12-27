use super::*;

#[tokio::test]
async fn script_emphasis_survives_reopen_and_detached_export_without_crossing_marks() {
    let body = r#"
        <w:p><w:pPr><w:rPr><w:bCs/><w:sz w:val="32"/><w:highlight w:val="none"/></w:rPr></w:pPr>
        <w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t>First</w:t></w:r>
        <w:r><w:rPr><w:bCs/><w:sz w:val="32"/><w:highlight w:val="none"/></w:rPr><w:t>Second</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr><w:b/><w:bCs w:val="off"/><w:i w:val="0"/><w:iCs/></w:rPr></w:pPr>
        <w:r><w:rPr><w:b w:val="0"/><w:bCs/><w:i/><w:iCs w:val="false"/></w:rPr><w:t>Opposite</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr><w:iCs w:val="off"/></w:rPr></w:pPr></w:p>
        <w:p><w:pPr><w:rPr><w:bCs/><w:iCs/></w:rPr></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:rPr><w:bCs w:val="0"/><w:iCs w:val="on"/></w:rPr>
        <w:t>Table</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#;
    let (xml, bytes) = round_trip(&input(body), InputProfile::Source).await;
    assert!(
        xml.contains(r#"highlight="none" bold-cs="on">Second"#),
        "{xml}"
    );
    assert!(
        xml.contains(r#"bold="false" bold-cs="on" italic-cs="off">Opposite"#),
        "{xml}"
    );
    assert!(
        xml.contains(r#"bold-cs="off" italic-cs="on">Table"#),
        "{xml}"
    );
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let paragraphs = doc
        .split("<w:p>")
        .skip(1)
        .map(|p| p.split_once("</w:p>").unwrap().0)
        .collect::<Vec<_>>();
    let first: Vec<_> = paragraphs[0].split("<w:r>").collect();
    assert!(!first[1].contains("w:bCs"));
    for r in [first[0], first[2]] {
        assert!(
            r.contains("<w:bCs/>") && r.contains(r#"<w:highlight w:val="none"/>"#),
            "{r}"
        );
        assert!(!r.contains("<w:b/") && !r.contains("<w:b "), "{r}");
    }
    let (mark, run) = paragraphs[1].split_once("<w:r>").unwrap();
    assert!(
        mark.contains(r#"<w:b/><w:bCs w:val="0"/><w:i w:val="0"/><w:iCs/>"#),
        "{mark}"
    );
    assert!(
        run.contains(r#"<w:b w:val="0"/><w:bCs/><w:i/><w:iCs w:val="0"/>"#),
        "{run}"
    );
    let empty = paragraphs[2];
    assert!(
        empty.contains(r#"<w:iCs w:val="0"/>"#) && !empty.contains("<w:i "),
        "{empty}"
    );
    let (mark, page_break) = paragraphs[3].split_once("<w:r>").unwrap();
    assert!(mark.contains("<w:bCs/><w:iCs/>"));
    assert!(!page_break.contains("w:bCs") && !page_break.contains("w:iCs"));
    assert!(paragraphs[4].contains(r#"<w:bCs w:val="0"/><w:iCs/>"#));
}

#[tokio::test]
async fn table_script_switches_stay_on_final_marks_and_respect_legacy_paired_weights() {
    let body = r#"<w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>First</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr><w:b/><w:bCs w:val="0"/><w:i w:val="off"/><w:iCs/>
        <w:sz w:val="34"/><w:highlight w:val="none"/></w:rPr></w:pPr>
        <w:r><w:rPr><w:b w:val="false"/><w:i/></w:rPr><w:t>Last</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:rPr><w:bCs/><w:iCs w:val="0"/></w:rPr></w:pPr></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:pPr><w:rPr><w:b/><w:i/></w:rPr></w:pPr></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Regular</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#;
    let source = styled_input(
        body,
        r#"<w:style w:type="table" w:default="1" w:styleId="Base"/>"#,
    );
    let (xml, bytes) = round_trip(&source, InputProfile::Source).await;
    assert!(
        xml.contains(r#"bold="false" bold-cs="inherit" italic-cs="inherit">Last"#),
        "{xml}"
    );
    assert!(!xml.contains("highlight"));
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let paragraphs: Vec<_> = doc
        .split_once("<w:tbl>")
        .unwrap()
        .1
        .split_once("</w:tbl>")
        .unwrap()
        .0
        .split("<w:p>")
        .skip(1)
        .map(|p| {
            p.split_once("</w:p>")
                .unwrap()
                .0
                .split_once("</w:pPr>")
                .unwrap()
        })
        .collect();
    assert_eq!(paragraphs.len(), 5);
    let (last, text) = paragraphs[1];
    assert!(
        last.contains(r#"<w:b/><w:bCs w:val="0"/><w:i w:val="0"/><w:iCs/>"#),
        "{last}"
    );
    for attribute in [r#"<w:sz w:val="34"/>"#, r#"<w:highlight w:val="none"/>"#] {
        assert!(last.contains(attribute));
        assert_eq!(doc.matches(attribute).count(), 1);
    }
    assert!(
        text.contains(r#"<w:b w:val="0"/><w:i/>"#) && !text.contains("Cs/>"),
        "{text}"
    );
    let (empty, text) = paragraphs[2];
    assert!(text.is_empty());
    assert!(
        empty.contains(r#"<w:b w:val="0"/><w:bCs/><w:iCs w:val="0"/>"#),
        "{empty}"
    );
    let (ordinary, _) = paragraphs[3];
    assert!(
        ordinary.contains("<w:b/><w:i/>")
            && !ordinary.contains("<w:bCs")
            && !ordinary.contains("<w:iCs"),
        "{ordinary}"
    );
    for part in [paragraphs[4].0, paragraphs[4].1] {
        assert!(
            part.contains(r#"<w:b w:val="0"/><w:bCs w:val="0"/>"#),
            "{part}"
        );
    }
}

#[tokio::test]
async fn cell_mark_defaults_survive_explicit_size_and_ordinary_overrides() {
    let styles = r#"<w:docDefaults><w:rPrDefault><w:rPr>
        <w:bCs/><w:i/><w:iCs w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>"#;
    let source = styled_input(
        r#"<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:pPr><w:rPr><w:b w:val="0"/><w:sz w:val="36"/></w:rPr></w:pPr>
        <w:r><w:rPr><w:bCs w:val="0"/><w:iCs/></w:rPr><w:t>Visible</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>"#,
        styles,
    );
    let (xml, bytes) = round_trip(&source, InputProfile::Source).await;
    assert!(
        xml.contains(r#"bold-cs="off" italic-cs="on">Visible"#),
        "{xml}"
    );
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let marks: Vec<_> = doc
        .split("<w:tc>")
        .skip(1)
        .map(|s| s.split_once("</w:pPr>").unwrap().0)
        .collect();
    assert_eq!(marks.len(), 2);
    for mark in &marks {
        assert!(
            mark.contains(r#"<w:bCs/><w:i/><w:iCs w:val="0"/>"#),
            "{mark}"
        );
    }
    assert!(marks[1].contains(r#"<w:b w:val="0"/>"#));
    assert!(marks[1].contains(r#"<w:sz w:val="36"/>"#));
}

#[tokio::test]
async fn script_emphasis_style_toggles_and_direct_switches_are_independent() {
    let styles = r#"
        <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:bCs/><w:iCs/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="P"><w:basedOn w:val="Base"/>
        <w:rPr><w:bCs/><w:iCs w:val="false"/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="C"><w:rPr><w:iCs/></w:rPr></w:style>"#;
    let body = r#"<w:p><w:pPr><w:pStyle w:val="P"/><w:rPr><w:iCs w:val="false"/></w:rPr></w:pPr>
        <w:r><w:t>A</w:t></w:r>
        <w:r><w:rPr><w:rStyle w:val="C"/></w:rPr><w:t>B</w:t></w:r>
        <w:r><w:rPr><w:bCs w:val="1"/><w:iCs w:val="off"/></w:rPr><w:t>C</w:t></w:r>
        </w:p>"#;
    let (xml, bytes) = round_trip(&styled_input(body, styles), InputProfile::Source).await;
    assert!(xml.contains(r#"bold-cs="off" italic-cs="on">A"#), "{xml}");
    assert!(xml.contains(r#"bold-cs="off" italic-cs="off">B"#), "{xml}");
    assert!(xml.contains(r#"bold-cs="on" italic-cs="off">C"#), "{xml}");
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let mark = doc.split_once("</w:pPr>").unwrap().0;
    assert!(mark.contains(r#"<w:bCs w:val="0"/><w:iCs w:val="0"/>"#));
}

#[test]
fn script_emphasis_rejects_invalid_switches_unowned_text_and_objects() {
    let reject = |body: &str| {
        assert!(
            docx_inspector::convert_ordinary_content(&input(body), &mut preset_modern_report())
                .is_err(),
            "{body}"
        );
    };
    for flags in [
        r#"<w:iCs w:val="2"/>"#,
        r#"<w:bCs val="on"/>"#,
        r#"<w:bCs xmlns:val="on" w:val="off"/>"#,
        r#"<w:bCs w:foo="0"/>"#,
        r#"<w:bCs/><w:bCs w:val="0"/>"#,
        r#"<w:bCs xmlns:w="urn:bad"/>"#,
        r#"<w:iCs><w:b/></w:iCs>"#,
        "<w:b/><w:b/>",
        "<w:i/><w:i/>",
        "<w:iCs/><w:iCs/>",
    ] {
        reject(&format!("<w:p><w:pPr><w:rPr>{flags}</w:rPr></w:pPr></w:p>"));
        reject(&format!("<w:tbl><w:tr><w:tc><w:p><w:pPr><w:rPr>{flags}</w:rPr></w:pPr></w:p></w:tc></w:tr></w:tbl>"));
        reject(&format!(
            "<w:p><w:r><w:rPr>{flags}</w:rPr><w:t>X</w:t></w:r></w:p>"
        ));
    }
    for unsupported in [
        "",
        "<w:object/>",
        "<w:sym/>",
        "<w:fldChar/>",
        r#"<w:br w:type="page"/>"#,
    ] {
        reject(&format!(
            "<w:p><w:r><w:rPr><w:bCs/></w:rPr>{unsupported}</w:r></w:p>"
        ));
    }
    reject("<w:p><w:r><w:bCs/><w:t>X</w:t></w:r></w:p>");
    reject("<w:tbl><w:tr><w:tc><w:p><w:pPr><w:rPr><w:iCs/></w:rPr></w:pPr></w:p><w:p/></w:tc></w:tr></w:tbl>");
    reject("<w:p><w:pPr><w:rPr><w:bCs/></w:rPr><w:sectPr/></w:pPr></w:p>");
}

#[test]
fn empty_cells_cannot_mask_invalid_inherited_script_settings() {
    let body = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    for flag in [
        r#"<w:b xmlns:val="1" w:val="0"/>"#,
        r#"<w:i xmlns:x="urn:x" x:val="false" w:val="1"/>"#,
        r#"<x:b xmlns:x="urn:x"/>"#,
        r#"<w:i><w:sz w:val="24"/></w:i>"#,
        r#"<w:iCs w:val="invalid"/>"#,
        r#"<w:bCs xmlns:val="on" w:val="off"/>"#,
        r#"<w:iCs xmlns:x="urn:foreign" x:val="1"/>"#,
        r#"<x:bCs xmlns:x="urn:foreign"/>"#,
        r#"<w:bCs/><w:bCs/>"#,
        r#"<w:iCs><w:b/></w:iCs>"#,
    ] {
        let source = styled_input(
            body,
            &format!(
                r#"<w:docDefaults><w:rPrDefault><w:rPr>{flag}</w:rPr></w:rPrDefault></w:docDefaults>"#
            ),
        );
        let mut profile = preset_modern_report();
        assert!(
            docx_inspector::convert_ordinary_content(&source, &mut profile).is_err(),
            "{flag}"
        );
        assert!(profile.table_layouts.is_none());
    }
}

#[test]
fn script_emphasis_checks_ordinary_and_complex_style_ownership_before_inheritance() {
    let body = "<w:p><w:r><w:t>Test</w:t></w:r></w:p>";
    let defaults = "<w:docDefaults><w:rPrDefault>$</w:rPrDefault></w:docDefaults>";
    let style = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Base">$</w:style>"#;
    for host in [style, defaults] {
        for malformed in [
            r#"<w:rPr><w:b xmlns:val="1" w:val="0"/></w:rPr>"#,
            r#"<w:rPr><w:i val="true"/></w:rPr>"#,
            r#"<w:rPr><w:b xmlns:x="urn:x" x:val="0" w:val="1"/></w:rPr>"#,
            r#"<w:rPr><x:i xmlns:x="urn:x"/></w:rPr>"#,
            r#"<w:rPr xmlns:w="urn:x"><w:b/></w:rPr>"#,
            r#"<x:rPr xmlns:x="urn:x"><w:i/></x:rPr>"#,
            r#"<w:rPr><w:i><w:b/></w:i></w:rPr>"#,
            r#"<w:rPr><w:b>0</w:b></w:rPr>"#,
            r#"<w:rPr><w:bCs xmlns:val="0" w:val="1"/></w:rPr>"#,
            r#"<w:rPr><w:iCs xmlns:x="urn:x" x:val="1"/></w:rPr>"#,
        ] {
            let source = styled_input(body, &host.replace('$', malformed));
            assert!(
                docx_inspector::direct_body_style(&source).is_err(),
                "{malformed}"
            );
            assert!(
                docx_inspector::convert_ordinary_content(&source, &mut preset_modern_report())
                    .is_err(),
                "{malformed}"
            );
        }
    }
    for (attribute, expected) in [
        ("", true),
        (r#"w:val="1""#, true),
        (r#"w:val="true""#, true),
        (r#"w:val="on""#, true),
        (r#"w:val="0""#, false),
        (r#"w:val="false""#, false),
        (r#"w:val="off""#, false),
        (r#"w:val="&#x30;""#, false),
    ] {
        let flags = format!("<w:rPr><w:b {attribute}/><w:i {attribute}/></w:rPr>");
        let source = styled_input(body, &defaults.replace('$', &flags));
        let spec = docx_inspector::direct_body_style(&source).unwrap();
        assert_eq!(
            (spec.bold, spec.italic),
            (expected, expected),
            "{attribute}"
        );
    }
}

#[tokio::test]
async fn unrelated_style_must_not_supply_script_emphasis() {
    let styles = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
        <w:basedOn w:val="Base"/></w:style>
        <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:bCs/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="Alt"/>"#;
    let paragraph = |mark: &str, run: &str| {
        format!(
            r#"<w:p><w:pPr><w:pStyle w:val="Alt"/>{mark}</w:pPr><w:r>{run}<w:t>Other</w:t></w:r></w:p>"#
        )
    };
    let off = r#"<w:rPr><w:bCs w:val="0"/></w:rPr>"#;
    let on = "<w:rPr><w:bCs/></w:rPr>";
    let ordinary = "<w:rPr><w:b/></w:rPr>";
    for (mark, run) in [
        ("", ""),
        (off, ""),
        ("", on),
        (on, ordinary),
        (ordinary, off),
    ] {
        let source = styled_input(&paragraph(mark, run), styles);
        let mut profile = preset_modern_report();
        profile.typography.body = docx_inspector::direct_body_style(&source).unwrap();
        let err = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
        assert!(
            err.contains("导出样式") && err.contains("粗体或斜体"),
            "{err}"
        );
        assert!(profile.paragraph_layouts().is_empty());
    }
    // Explicit per-script values shield both slots from the retained style.
    let source = styled_input(&paragraph(off, on), styles);
    let (_, bytes) = round_trip(&source, InputProfile::Source).await;
    let mut detached = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&bytes, &mut detached).unwrap();
    let mark = detached.paragraph_layouts()[0].mark.as_ref().unwrap();
    assert_eq!(mark.bold_cs, Some(crate::models::ScriptEmphasis::Off));
    let block = serde_json::to_value(&blocks[0]).unwrap();
    assert_eq!(block["runs"][0]["typography"]["boldCs"], "on");
}

#[test]
fn output_emphasis_checks_only_the_inherited_slots_of_the_selected_role() {
    let body = r#"<w:p><w:pPr><w:pStyle w:val="Alt"/><w:outlineLvl w:val="0"/></w:pPr>
        <w:r><w:rPr><w:iCs/></w:rPr><w:t>Chapter</w:t></w:r></w:p>"#;
    let styles = r#"<w:style w:type="paragraph" w:styleId="Alt"/>
        <w:style w:type="paragraph" w:styleId="Heading1"><w:rPr><w:i/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="Heading2"><w:rPr><w:bCs/></w:rPr></w:style>"#;
    let source = styled_input(body, styles);
    let mut profile = preset_modern_report();
    profile.typography.h1.italic = false;
    let err = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
    assert!(err.contains("粗体或斜体"), "{err}");
    // The user's active heading role writes its own ordinary italic value.
    profile.typography.h1.italic = true;
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    // Two Word style toggles cancel. The same role may safely inherit now.
    profile.typography.h1.italic = false;
    let toggled = styles.replace(
        r#"w:styleId="Heading1">"#,
        r#"w:styleId="Base"><w:rPr><w:i/></w:rPr></w:style>
        <w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Base"/>"#,
    );
    docx_inspector::convert_ordinary_content(&styled_input(body, &toggled), &mut profile).unwrap();
}

#[test]
fn output_highlight_checks_the_active_chain_and_each_page_break_host() {
    let styles = r#"<w:style w:type="paragraph" w:styleId="Plain"/>
        <w:style w:type="paragraph" w:styleId="Normal"><w:rPr>
        <w:highlight w:val="yellow"/></w:rPr></w:style>"#;
    let reset = r#"<w:rPr><w:highlight w:val="none"/></w:rPr>"#;
    let source = |mark: &str, run: &str| {
        format!(r#"<w:p><w:pPr><w:pStyle w:val="Plain"/>{mark}</w:pPr>{run}</w:p>"#)
    };
    let convert = |body: &str, styles: &str| {
        docx_inspector::convert_ordinary_content(
            &styled_input(body, styles),
            &mut preset_modern_report(),
        )
    };
    let clear = format!(r#"<w:r>{reset}<w:br w:type="page"/></w:r>"#);
    let unset = r#"<w:r><w:br w:type="page"/></w:r>"#;
    for body in [source(reset, unset), source("", &clear)] {
        let err = convert(&body, styles).unwrap_err();
        assert!(err.contains("高亮"), "{err}");
    }
    convert(&source(reset, &clear), styles).unwrap();
    convert(&source(reset, ""), styles).unwrap();
    // A bare page break has neither a layout reference nor an emitted
    // paragraph style. An unrelated non-default Normal cannot color it.
    convert(&source("", unset), styles).unwrap();
    let plain = source("", "<w:r><w:t>Text</w:t></w:r>");
    convert(&plain, &styles.replace("Normal", "Other")).unwrap();
    let cancelled = format!(
        r#"{}<w:style w:type="paragraph" w:styleId="Normal">
        <w:basedOn w:val="Other"/>{reset}</w:style>"#,
        styles.replace("Normal", "Other")
    );
    convert(&plain, &cancelled).unwrap();
}
