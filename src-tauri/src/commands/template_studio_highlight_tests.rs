use super::*;

#[tokio::test]
async fn highlight_resets_stay_on_their_own_runs_and_marks_after_detaching() {
    let reset = r#"<w:highlight w:val="none"/>"#;
    let body = format!(
        r#"
        <w:p><w:pPr><w:rPr>{reset}</w:rPr></w:pPr></w:p>
        <w:p><w:r><w:t>A</w:t></w:r><w:r><w:rPr>{reset}<w:u w:val="single"/></w:rPr><w:t>B</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr>{reset}</w:rPr></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>
        <w:p><w:r><w:rPr>{reset}</w:rPr><w:br w:type="page"/></w:r></w:p>
        <w:p><w:pPr><w:rPr>{reset}</w:rPr></w:pPr><w:r><w:rPr>{reset}</w:rPr><w:br w:type="page"/></w:r></w:p>
        <w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="3600"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:rPr>{reset}</w:rPr><w:t>C</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#
    );
    let (xml, bytes) = round_trip(&input(&body), InputProfile::Source).await;
    assert_eq!(xml.matches(r#"highlight="none""#).count(), 2, "{xml}");
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let paragraphs = doc
        .split("<w:p>")
        .skip(1)
        .map(|p| p.split_once("</w:p>").unwrap().0)
        .collect::<Vec<_>>();
    assert_eq!(doc.matches(reset).count(), 7, "{doc}");
    assert!(paragraphs[0]
        .split_once("</w:pPr>")
        .unwrap()
        .0
        .contains(reset));
    let runs = paragraphs[1].split("<w:r>").skip(1).collect::<Vec<_>>();
    assert!(!runs[0].contains(reset));
    assert!(runs[1].contains(reset) && runs[1].contains("<w:u "));
    assert!(runs[1].find(reset).unwrap() < runs[1].find("<w:u ").unwrap());
    for (p, mark, run) in [(2, true, false), (3, false, true), (4, true, true)] {
        let (properties, text) = paragraphs[p].split_once("<w:r>").unwrap();
        assert_eq!(properties.contains(reset), mark);
        assert_eq!(text.contains(reset), run);
        assert!(text.contains(r#"<w:br w:type="page"/>"#));
    }
    let cell = doc.split_once("<w:tc>").unwrap().1;
    assert!(cell.split_once("<w:r>").unwrap().1.contains(reset));
}

#[test]
fn highlight_inheritance_requires_an_unambiguous_word_property() {
    let style = r#"<w:style w:type="paragraph" w:styleId="Default" w:default="1">$</w:style>"#;
    let defaults = "<w:docDefaults><w:rPrDefault>$</w:rPrDefault></w:docDefaults>";
    for property in [
        r#"<w:rPr><w:highlight xmlns:x:val="none" w:val="yellow"/></w:rPr>"#,
        r#"<w:rPr><w:highlight xmlns:val="none" w:val="yellow"/></w:rPr>"#,
        r#"<w:rPr><w:highlight xmlns:x="urn:x" x:val="none" w:val="yellow"/></w:rPr>"#,
        r#"<w:rPr><w:highlight val="none"/></w:rPr>"#,
        r#"<w:rPr><x:highlight xmlns:x="urn:x" w:val="none"/></w:rPr>"#,
        r#"<x:rPr xmlns:x="urn:x"><w:highlight w:val="none"/></x:rPr>"#,
        r#"<w:rPr xmlns:w="urn:x"><w:highlight w:val="none"/></w:rPr>"#,
        r#"<w:rPr><w:highlight w:val="none"><w:b/></w:highlight></w:rPr>"#,
        r#"<w:extra><w:rPr><w:highlight w:val="none"/></w:rPr></w:extra>"#,
    ] {
        for host in [style, defaults] {
            let source = styled_input("<w:p/>", &host.replace('$', property));
            let error = docx_inspector::direct_body_style(&source).unwrap_err();
            assert!(error.contains("高亮"), "{host}: {property}: {error}");
        }
    }
    let reset = r#"<w:rPr><w:highlight w:val="none"/></w:rPr>"#;
    let unused = r#"<w:style w:type="character" w:styleId="Other"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>"#;
    let source = styled_input(
        "<w:p><w:r><w:t>X</w:t></w:r></w:p>",
        &(style.replace('$', reset) + unused),
    );
    let mut profile = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    let block = serde_json::to_value(&blocks[0]).unwrap();
    assert_eq!(block["runs"][0]["typography"]["highlight"], "none");
    let layout = &profile.paragraph_layouts()[0];
    assert_eq!(
        layout.mark.as_ref().unwrap().highlight,
        Some(crate::models::RunHighlight::None)
    );
}

#[test]
fn style_references_cannot_mask_the_word_value_during_highlight_resolution() {
    let attrs = r#"xmlns:val="Plain" w:val="Highlighted""#;
    let styles = r#"<w:style w:type="character" w:styleId="Plain"/><w:style w:type="character" w:styleId="Highlighted"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>"#;
    for body in [
        format!("<w:p><w:r><w:rPr><w:rStyle {attrs}/></w:rPr><w:t>x</w:t></w:r></w:p>"),
        format!("<w:p><w:pPr><w:pStyle {attrs}/></w:pPr></w:p>"),
    ] {
        let source = styled_input(&body, styles);
        assert!(
            docx_inspector::convert_ordinary_content(&source, &mut preset_modern_report()).is_err()
        );
    }
    let derived =
        format!(r#"<w:style w:type="paragraph" w:styleId="D"><w:basedOn {attrs}/></w:style>"#);
    let source = styled_input("<w:p/>", &derived);
    assert!(docx_inspector::direct_body_style(&source).is_err());
}

#[test]
fn invalid_highlights_cannot_pass_as_text_or_enable_unrepresentable_content() {
    let reject = |body: &str| {
        assert!(
            docx_inspector::convert_ordinary_content(&input(body), &mut preset_modern_report())
                .is_err(),
            "{body}"
        );
    };
    let reset = r#"<w:highlight w:val="none"/>"#;
    for flags in [
        r#"<w:x:highlight w:val="none"/>"#,
        r#"<w:highlight xmlns:x:val="none" w:val="none"/>"#,
        r#"<w:highlight xmlns:val="none" w:val="none"/>"#,
        r#"<w:highlight/>"#,
        r#"<w:highlight w:val="yellow"/>"#,
        r#"<w:highlight w:val="NONE"/>"#,
        r#"<w:highlight w:val="none" w:foo="x"/>"#,
        r#"<w:highlight val="none"/>"#,
        r#"<w:highlight xmlns:w="urn:foreign" w:val="none"/>"#,
        r#"<w:highlight w:val="none"><w:x/></w:highlight>"#,
        &format!("{reset}{reset}"),
    ] {
        reject(&format!(
            "<w:p><w:r><w:rPr>{flags}</w:rPr><w:t>x</w:t></w:r></w:p>"
        ));
        reject(&format!("<w:p><w:pPr><w:rPr>{flags}</w:rPr></w:pPr></w:p>"));
    }
    reject(r#"<w:p><w:r><w:rPr><w:rStyle w:val="Char"/></w:rPr><w:br w:type="page"/></w:r></w:p>"#);
    reject(&format!("<w:p><w:r><w:rPr>{reset}</w:rPr></w:r></w:p>"));
    reject(&format!("<w:p><w:r>{reset}<w:t>x</w:t></w:r></w:p>"));
    reject(&format!(
        "<w:p><w:r><w:rPr>{reset}</w:rPr><w:instrText> TIME </w:instrText></w:r></w:p>"
    ));
    reject(&format!(
        "<w:p><w:sdt><w:sdtPr><w:rPr>{reset}</w:rPr></w:sdtPr></w:sdt></w:p>"
    ));
    let active = styled_input(
        "<w:p/>",
        r#"<w:style w:type="paragraph" w:styleId="Body" w:default="1"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>"#,
    );
    assert!(
        docx_inspector::convert_ordinary_content(&active, &mut preset_modern_report()).is_err()
    );
}
