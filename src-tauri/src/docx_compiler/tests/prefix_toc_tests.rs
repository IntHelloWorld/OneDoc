use super::*;

fn prefix_template() -> (StyleProfile, Vec<u8>) {
    prefix_with(|xml| xml)
}

fn prefix_with(change: impl FnOnce(String) -> String) -> (StyleProfile, Vec<u8>) {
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
        ("word/styles.xml", STYLES.as_bytes()),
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

#[test]
fn explicit_extra_contents_keeps_its_own_title_and_depth() {
    let (style, bytes) = prefix_template();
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
    let output = read_zip_string(&mut archive, "word/document.xml");
    assert_eq!(output.matches(" TOC ").count(), 2);
    assert_eq!(output.matches("Fresh &amp; live").count(), 1);
    let (prefix, rest) = output.split_once("</w:sdt>").unwrap();
    assert_eq!(links(prefix).len(), 4);
    assert_eq!(links(rest).len(), 5);
    assert!(!prefix.contains("Deep"));
    assert_eq!(rest.matches("Deep").count(), 2);
}
