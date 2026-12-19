use super::*;

fn prefix_template() -> (StyleProfile, Vec<u8>) {
    prefix_with(|xml| xml)
}

fn prefix_with(change: impl FnOnce(String) -> String) -> (StyleProfile, Vec<u8>) {
    prefix_with_styles(STYLES, change)
}

fn prefix_with_styles(
    styles: &str,
    change: impl FnOnce(String) -> String,
) -> (StyleProfile, Vec<u8>) {
    let xml = wrap_document_xml(
        r#"
<w:p><w:pPr><w:sectPr/></w:pPr></w:p>
<w:p><w:r><w:t>Independent heading</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Top"/><w:tabs><w:tab w:val="right" w:pos="8560" w:leader="dot"/><w:tab w:val="clear" w:pos="9000"/></w:tabs>
<w:spacing w:before="0" w:after="0" w:line="340" w:lineRule="auto"/></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \o "1-2" \h \z \u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK \l "_Toc999" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>Old label</w:t></w:r><w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGEREF _Toc999 \h </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>997</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Sub"/><w:tabs><w:tab w:val="right" w:pos="8560"/></w:tabs></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK \l "_Toc432" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>Old numbered</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>998</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Fixed"/><w:sectPr><w:pgNumType w:start="1"/></w:sectPr></w:pPr></w:p>
<w:p><w:pPr/></w:p>
<w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:r><w:t>First chapter</w:t></w:r></w:p>
<w:p><w:bookmarkStart w:id="17" w:name="_Toc999"/><w:r><w:t>Removed heading</w:t></w:r><w:bookmarkEnd w:id="17"/></w:p>
<w:p><w:pPr><w:pStyle w:val="Fixed"/></w:pPr><w:bookmarkStart w:id="61" w:name="Ref"/>
<w:r><w:rPr><w:b/></w:rPr><w:br w:type="page"/></w:r><w:r><w:t>References</w:t></w:r><w:bookmarkEnd w:id="61"/></w:p>
<w:sectPr><w:pgNumType w:start="4" w:fmt="upperRoman"/></w:sectPr>"#,
    );
    let xml = change(xml);
    let raw = write_test_dotx(&[
        ("word/document.xml", xml.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ]);
    let shell = sanitize_source_word_bytes_with_mode(&raw, SlotExtractionRequest::user_range(8, 9))
        .unwrap();
    let (style, bytes) = store_template(&shell);
    let clean = sanitize_dotx_bytes(&bytes).unwrap();
    assert!(clean
        .prefix_xml
        .contains(crate::template_pkg::PREFIX_TOC_ANCHOR));
    assert!(!clean.prefix_xml.contains("w:instrText") && !clean.prefix_xml.contains("_Toc432"));
    (style, bytes)
}

fn refreshed_contents(styles: &str) -> (String, String) {
    let (mut style, bytes) = prefix_with_styles(styles, |xml| {
        xml.replace(r#"\o "1-2""#, r#"\o "1-3""#)
            .replace("<w:r><w:t>First chapter", r#"<w:r><w:rPr><w:rFonts w:ascii="West" w:hAnsi="West" w:eastAsia="East"/></w:rPr><w:t>First chapter"#)
    });
    style.typography.h3.font_en = "Book & Co".into();
    style.typography.h3.font_zh = "CJK Book".into();
    let mut current = doc(&style);
    current.blocks.remove(0);
    current.blocks[2] = heading("cc", 3, "  8.2   A & B  ");
    let out = compile_docx_with_native_shell_and_options(
        &current,
        &style,
        &bytes,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(out)).unwrap();
    assert_all_xml_valid(&mut archive);
    let xml = read_zip_string(&mut archive, "word/document.xml");
    assert_eq!(xml.matches("<w:sectPr").count(), 3);
    assert_eq!(xml.matches(">  8.2   A &amp; B  </w:t>").count(), 2);
    let contents = xml
        .split_once("<w:sdtContent>")
        .unwrap()
        .1
        .split_once("</w:sdtContent>")
        .unwrap()
        .0;
    (
        contents.into(),
        read_zip_string(&mut archive, "word/styles.xml"),
    )
}

fn multilevel_styles() -> String {
    STYLES.replace(r#"<w:name w:val="toc 1"/>"#, r#"<w:name w:val="toc 1"/><w:basedOn w:val="Base"/>"#)
        .replace(r#"<w:name w:val="toc 2"/>"#, r#"<w:name w:val="toc 2"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="7380" w:leader="hyphen"/></w:tabs><w:spacing w:before="70"/></w:pPr>"#)
        .replace("</w:styles>", r#"
<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Index base"/>
<w:pPr><w:tabs><w:tab w:val="right" w:pos="7380" w:leader="hyphen"/></w:tabs>
<w:spacing w:line="410" w:lineRule="exact" w:after="90"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Detail"><w:name w:val="toc 3"/><w:pPr><w:ind w:left="510"/></w:pPr></w:style>
</w:styles>"#)
}

#[test]
fn a_full_refresh_inherits_native_geometry_and_extends_the_shared_page_stop() {
    let (toc, styles) = refreshed_contents(&multilevel_styles());
    assert_eq!(links(&toc).len(), 5);
    assert_eq!(toc.matches(" PAGEREF ").count(), 5);
    assert!(toc.contains(r#" TOC \o &quot;1-3&quot; \h \z \u "#));
    assert!(styles.contains(r#"w:line="410" w:lineRule="exact" w:after="90""#));
    assert!(styles.contains(r#"<w:spacing w:before="70"/>"#));
    assert!(!toc.contains("<w:spacing") && !toc.contains("8560") && !toc.contains("9000"));
    assert_eq!(toc.matches("<w:tabs>").count(), 1);
    assert!(toc.contains(
        r#"<w:pStyle w:val="Detail"/><w:tabs><w:tab w:val="right" w:pos="7380" w:leader="hyphen"/>"#
    ));
    assert!(toc.contains(
        r#"<w:rStyle w:val="Link"/><w:rFonts w:ascii="West" w:hAnsi="West" w:eastAsia="East"/>"#
    ));
    assert!(toc.contains(r#"<w:rFonts w:ascii="Book &amp; Co" w:hAnsi="Book &amp; Co" w:eastAsia="CJK Book" w:cs="Book &amp; Co"/>"#));
    assert!(!toc.contains("<w:sz") && !toc.contains("<w:color"));
    assert_eq!(toc.matches("<w:webHidden/>").count(), 5 * 6);
    assert!(toc.contains(r#"<w:t xml:space="preserve">  8.2   A &amp; B  </w:t>"#));
    assert!(toc.contains("<w:noProof/><w:webHidden/></w:rPr><w:tab/>"));
}

#[test]
fn a_refresh_never_guesses_between_incompatible_or_cleared_page_stops() {
    for styles in [
        multilevel_styles().replacen(r#"w:leader="hyphen""#, r#"w:leader="dot""#, 1),
        multilevel_styles().replacen(r#"w:pos="7380""#, r#"w:pos="7710""#, 1),
        multilevel_styles().replace(
            r#"<w:ind w:left="510"/>"#,
            r#"<w:tabs><w:tab w:val="clear" w:pos="7380"/></w:tabs>"#,
        ),
    ] {
        let (toc, _) = refreshed_contents(&styles);
        assert!(toc.contains(r#"<w:pStyle w:val="Detail"/>"#));
        assert!(!toc.contains("<w:tabs>") && !toc.contains("<w:spacing"));
    }
}

#[test]
fn a_refresh_preserves_links_without_assigning_hidden_or_ambiguous_styles() {
    for styles in [
        multilevel_styles().replace(
            r#"<w:name w:val="Hyperlink"/>"#,
            r#"<w:name w:val="Hyperlink"/><w:basedOn w:val="Invisible"/></w:style>
            <w:style w:type="character" w:styleId="Invisible"><w:rPr><w:vanish/></w:rPr>"#,
        ),
        multilevel_styles().replace(
            "</w:styles>",
            r#"<w:style w:type="character" w:styleId="OtherLink"><w:name w:val="hyperlink"/></w:style></w:styles>"#,
        ),
    ] {
        let (toc, _) = refreshed_contents(&styles);
        assert_eq!(links(&toc).len(), 5);
        assert!(!toc.contains("<w:rStyle"));
    }
}

#[test]
fn a_page_break_followed_by_text_in_one_run_cannot_create_a_wrong_page_target() {
    let (style, bytes) = prefix_with(|xml| {
        xml.replace(
            r#"<w:br w:type="page"/></w:r><w:r><w:t>References"#,
            r#"<w:br w:type="page"/><w:t>References"#,
        )
    });
    let error = compile_docx_with_native_shell_and_options(
        &doc(&style),
        &style,
        &bytes,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap_err();
    assert!(error.contains("分页符"), "{error}");
}

#[test]
fn each_linked_page_uses_the_target_section_format_after_convergence() {
    for (style_name, second, last) in [("lowerRoman", "ix", "xiv"), ("decimal", "9", "14")] {
        let (style, bytes) = prefix_template();
        let mut current = doc(&style);
        current.blocks.insert(
            2,
            DocBlock::SectionBreak {
                id: "new-section".into(),
                break_type: Some("nextPage".into()),
                page_number_style: Some(style_name.into()),
                page_number_start: Some(9),
                orientation: None,
                different_first_page: None,
                header_text: None,
                footer_text: None,
                label: None,
            },
        );
        let shell = sanitize_dotx_bytes(&bytes).unwrap();
        let probe = OnceLock::new();
        let hints = FieldCacheHints {
            heading_pages: BTreeMap::from([
                ("\0toc/prefix/5".into(), 4),
                ("aa".into(), 5),
                ("bb".into(), 9),
                ("\0toc/suffix/0".into(), 14),
            ]),
            total_pages: Some(16),
            converged: true,
        };
        let opts = NativeShellCompileOptions {
            field_cache_hints: Some(&hints),
            ..Default::default()
        };
        for measuring in [true, false] {
            let (out, _) = compile_docx_with_sanitized_shell_and_ledger_with_options(
                &current,
                &style,
                &shell,
                None,
                None,
                &opts,
                measuring.then_some(&probe),
            )
            .unwrap();
            let mut archive = ZipArchive::new(Cursor::new(out)).unwrap();
            let output = read_zip_string(&mut archive, "word/document.xml");
            let labels = output
                .split("<w:hyperlink ")
                .skip(1)
                .map(|s| {
                    let link = s.split("</w:hyperlink>").next().unwrap();
                    link.rsplit_once("</w:t>")
                        .unwrap()
                        .0
                        .rsplit_once('>')
                        .unwrap()
                        .1
                })
                .collect::<Vec<_>>();
            let expected = ["IV", "V", second, last];
            assert_eq!(labels, expected.repeat(2));
            assert!(!output.contains("w:dirty="));
            assert!(!read_zip_string(&mut archive, "word/settings.xml").contains("w:updateFields"));
        }
        let NativeTocOrigin::Linked(pages) = probe.get().unwrap() else {
            panic!()
        };
        assert_eq!(
            pages.iter().map(|p| p.printed_start).collect::<Vec<_>>(),
            [4, 4, 9, 9]
        );
    }
}

#[test]
fn unsupported_number_formats_and_chapter_numbering_cannot_silently_emit_decimal() {
    for invalid in [
        r#"w:fmt="upperLetter""#,
        r#"w:fmt="decimal" w:chapStyle="1""#,
    ] {
        let (style, bytes) = prefix_with(|xml| xml.replace(r#"w:fmt="upperRoman""#, invalid));
        let error = compile_docx_with_native_shell_and_options(
            &doc(&style),
            &style,
            &bytes,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap_err();
        assert!(error.contains("页码格式"), "{error}");
    }
}

#[test]
fn fixed_contents_are_rebuilt_in_place_with_stable_targets_after_edits() {
    let (style, bytes) = prefix_template();
    let shell = sanitize_dotx_bytes(&bytes).unwrap();
    let mut current = doc(&style);
    current.blocks.remove(0);
    let compile = |doc: &DocDocument| {
        let probe = OnceLock::new();
        let (out, ledger) = compile_docx_with_sanitized_shell_and_ledger_with_options(
            doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
            Some(&probe),
        )
        .unwrap();
        assert_eq!(ledger.zones.prefix_range, 0..6);
        let mut archive = ZipArchive::new(Cursor::new(out)).unwrap();
        assert_all_xml_valid(&mut archive);
        assert!(read_zip_string(&mut archive, "word/settings.xml").contains("w:updateFields"));
        let output = read_zip_string(&mut archive, "word/document.xml");
        let NativeTocOrigin::Linked(pages) = probe.get().unwrap() else {
            panic!("lost live destinations");
        };
        let targets = links(&output);
        assert_eq!(pages.len(), targets.len());
        for (page, target) in pages.iter().zip(targets) {
            assert_eq!(page.destination, target);
            assert_eq!(page.printed_start, 4);
            assert_eq!(
                page.physical_origin,
                Some(block_bookmark_name("\0toc-origin/4"))
            );
            assert_eq!(output.matches(&format!(r#"w:name="{target}""#)).count(), 1);
            assert_eq!(
                output.matches(&format!(" PAGEREF {target} \\h ")).count(),
                1
            );
        }
        output
    };
    let before = compile(&current);
    assert_eq!(links(&before).len(), 4);
    assert_eq!(before.matches("Independent heading").count(), 1);
    assert_eq!(before.matches("First chapter").count(), 2);
    assert_eq!(before.matches("References").count(), 2);
    let page_break = before.find(r#"<w:br w:type="page"/>"#).unwrap();
    let destination = before
        .find(&format!(r#"w:name="{}""#, links(&before)[3]))
        .unwrap();
    assert!(page_break < destination && destination < before.rfind("References").unwrap());
    assert_eq!(before.matches("Repeat").count(), 4);
    assert_eq!(before.matches("Deep").count(), 1);
    assert!(!before.contains("od:toc") && !before.contains("997</w:t>"));
    assert!(before.contains(r#"w:line="340" w:lineRule="auto" w:before="0" w:after="0""#));
    assert!(before.contains(r#"<w:tab w:val="clear" w:pos="9000"/>"#));
    assert_eq!(before.matches(" TOC ").count(), 1);
    assert_eq!(before.matches("<w:sectPr").count(), 3);
    assert!(before.find("Independent heading").unwrap() < before.find(" TOC ").unwrap());
    assert!(before.find("</w:sdt>").unwrap() < before.find(r#"w:start="1""#).unwrap());
    current.blocks[0] = heading("aa", 2, "Changed");
    current.blocks.remove(1);
    current.blocks.push(heading("fresh", 1, "Inserted"));
    let after = compile(&current);
    assert!(!after.contains("Repeat") && !after.contains(links(&before)[2]));
    assert_eq!(after.matches("Changed").count(), 2);
    assert_eq!(after.matches("Inserted").count(), 2);
    assert_eq!(links(&after)[1], links(&before)[1]);
    assert_eq!(links(&after)[3], links(&before)[3]);
    current.blocks.clear();
    let empty = compile(&current);
    assert_eq!(links(&empty), [links(&before)[0], links(&before)[3]]);
    assert!(!empty.contains("Inserted") && !empty.contains("Changed"));
}

fn with_deeper_editable_contents((style, bytes): (StyleProfile, Vec<u8>)) -> String {
    let mut current = doc(&style);
    let DocBlock::Toc { max_level, .. } = &mut current.blocks[0] else {
        panic!()
    };
    *max_level = Some(3);
    let out = compile_docx_with_native_shell_and_options(
        &current,
        &style,
        &bytes,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(out)).unwrap();
    read_zip_string(&mut archive, "word/document.xml")
}

#[test]
fn explicit_extra_contents_keeps_its_own_title_and_depth() {
    let output = with_deeper_editable_contents(prefix_template());
    assert_eq!(output.matches(" TOC ").count(), 2);
    assert_eq!(output.matches("Fresh &amp; live").count(), 1);
    let (prefix, rest) = output.split_once("</w:sdt>").unwrap();
    assert_eq!(links(prefix).len(), 4);
    assert_eq!(links(rest).len(), 5);
    assert!(prefix.contains(r#"w:line="340" w:lineRule="auto" w:before="0" w:after="0""#));
    assert!(!prefix.contains("Deep"));
    assert_eq!(rest.matches("Deep").count(), 2);
}

#[test]
fn generated_contents_levels_still_follow_native_base_spacing_and_tabs() {
    for definition in [
        r#"<w:spacing w:before="85"/>"#,
        r#"<w:tabs><w:tab w:val="right" w:pos="7650"/></w:tabs>"#,
    ] {
        let styles = STYLES.replace(
            r#"<w:name w:val="Normal"/>"#,
            &format!(r#"<w:name w:val="Normal"/><w:pPr>{definition}</w:pPr>"#),
        );
        let output = with_deeper_editable_contents(prefix_with_styles(&styles, |xml| xml));
        let prefix = output.split_once("</w:sdt>").unwrap().0;
        assert!(!prefix.contains(r#"w:line="340""#));
        if definition.contains("<w:tabs>") {
            assert!(prefix.contains(r#"w:pos="7650""#));
        }
    }
}

#[test]
fn a_new_level_inherits_the_style_chosen_by_the_compiler_in_either_field() {
    for (id, name) in [
        ("Detail", "目录 3"),
        ("TOC3", "Local title"),
        ("Detail", "toc 3"),
    ] {
        let styles = multilevel_styles()
            .replace(r#"w:styleId="Detail""#, &format!(r#"w:styleId="{id}""#))
            .replace(r#"w:val="toc 3""#, &format!(r#"w:val="{name}""#))
            .replace(
                r#"<w:ind w:left="510"/>"#,
                r#"<w:tabs><w:tab w:val="right" w:pos="8100" w:leader="dot"/></w:tabs>"#,
            );
        let (prefix, emitted) = refreshed_contents(&styles);
        assert!(emitted.contains(r#"w:pos="8100" w:leader="dot""#));
        let dual = with_deeper_editable_contents(prefix_with_styles(&styles, |xml| xml));
        let (short, deeper) = dual.split_once("</w:sdt>").unwrap();
        let style_ref = format!(r#"<w:pStyle w:val="{id}"/>"#);
        assert!(!short.contains(&style_ref));
        for toc in [prefix.as_str(), deeper] {
            let row = toc
                .split("</w:p>")
                .find(|p| p.contains(&style_ref))
                .unwrap();
            assert!(
                row.contains(" PAGEREF ") && !row.contains("<w:tabs>"),
                "{row}"
            );
        }
    }
}

#[test]
fn a_captured_page_tab_cannot_override_a_style_clear_or_left_tab() {
    for kind in ["clear", "left"] {
        let styles = STYLES
            .replace(r#"<w:name w:val="toc 1"/>"#, r#"<w:name w:val="toc 1"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="8560"/></w:tabs></w:pPr>"#)
            .replace(r#"<w:name w:val="toc 2"/>"#, &format!(r#"<w:name w:val="toc 2"/><w:pPr><w:tabs><w:tab w:val="{kind}" w:pos="8560"/></w:tabs></w:pPr>"#));
        let output = with_deeper_editable_contents(prefix_with_styles(&styles, |xml| xml));
        let rows = output
            .split("</w:p>")
            .filter(|p| p.contains(r#"<w:pStyle w:val="Sub"/>"#))
            .collect::<Vec<_>>();
        assert_eq!(rows.len(), 2);
        for row in rows {
            assert!(row.contains(" PAGEREF ") && !row.contains("8560"), "{row}");
        }
    }
}
