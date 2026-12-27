use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{
    assert_valid_opc_package, build_content_types_xml, make_doc, minimal_numbering_xml,
    minimal_root_rels_xml, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml,
};
use crate::docx_compiler::{
    compile_docx_with_sanitized_shell_and_ledger_with_options,
    compile_docx_with_sanitized_shell_and_options, NativeShellCompileOptions, NativeTocOrigin,
};
use crate::models::{
    BodyChildRange, DocBlock, DotxMetadata, TemplateSlotFlowMode, TemplateSlotKind,
};
use crate::ooxml::spec::{
    CT_FOOTER, CT_HEADER, PKG_RELS_NS, REL_FOOTER, REL_HEADER, REL_NUMBERING, REL_SETTINGS,
    REL_STYLES, W_NS,
};
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{
    authoring, compute_shell_hash, extract_and_sanitize_dotx_bytes, sanitize_dotx_bytes,
    write_sanitized_dotx_bytes, SanitizedDotxShell, SlotExtractionRequest, ONEDOC_META_VERSION,
};

const FIXED_PAGE: &str = r#"<w:p><w:r><w:t>Fixed</w:t><w:br w:type="page"/></w:r></w:p>"#;

fn selected_shell(fixed_elements: &[&str], page_number: &str) -> SanitizedDotxShell {
    let fixed = fixed_elements.concat();
    let body = format!(
        r#"<w:p><w:pPr><w:sectPr>
<w:headerReference w:type="default" r:id="rId4"/>
<w:headerReference w:type="first" r:id="rId4"/>
<w:headerReference w:type="even" r:id="rId4"/>
<w:footerReference w:type="default" r:id="rId5"/>
<w:footerReference w:type="first" r:id="rId5"/>
<w:footerReference w:type="even" r:id="rId5"/>
<w:titlePg/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>
{fixed}<w:p><w:r><w:t>Replace</w:t></w:r></w:p>
<w:sectPr>{page_number}<w:titlePg/></w:sectPr>"#
    );
    let start = 1 + fixed_elements.len();
    shell_with_body(&body, SlotExtractionRequest::user_range(start, start + 1))
}

fn shell_with_body(body: &str, request: SlotExtractionRequest) -> SanitizedDotxShell {
    let rels = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}">
<Relationship Id="rId1" Type="{REL_STYLES}" Target="styles.xml"/>
<Relationship Id="rId2" Type="{REL_SETTINGS}" Target="settings.xml"/>
<Relationship Id="rId3" Type="{REL_NUMBERING}" Target="numbering.xml"/>
<Relationship Id="rId4" Type="{REL_HEADER}" Target="header1.xml"/>
<Relationship Id="rId5" Type="{REL_FOOTER}" Target="footer1.xml"/>
</Relationships>"#
    );
    let types = build_content_types_xml(
        &[
            ("/word/header1.xml", CT_HEADER),
            ("/word/footer1.xml", CT_FOOTER),
        ],
        false,
        false,
    );
    let settings = format!(r#"<w:settings xmlns:w="{W_NS}"><w:evenAndOddHeaders/></w:settings>"#);
    let header =
        format!(r#"<w:hdr xmlns:w="{W_NS}"><w:p><w:r><w:t>Native</w:t></w:r></w:p></w:hdr>"#);
    let footer =
        format!(r#"<w:ftr xmlns:w="{W_NS}"><w:p><w:fldSimple w:instr="PAGE"/></w:p></w:ftr>"#);
    let source = write_test_dotx(&[
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", wrap_document_xml(body).as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/header1.xml", header.as_bytes()),
        ("word/footer1.xml", footer.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", settings.as_bytes()),
        ("word/numbering.xml", minimal_numbering_xml()),
    ]);
    extract_and_sanitize_dotx_bytes(&source, request).unwrap()
}

fn reopen(shell: &SanitizedDotxShell) -> SanitizedDotxShell {
    let meta = DotxMetadata {
        template_id: "native-section".to_string(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile: preset_gov_gbt9704(),
        role_map: Default::default(),
        fonts: Vec::new(),
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let saved = write_sanitized_dotx_bytes(shell, &meta).unwrap();
    let restored = sanitize_dotx_bytes(&saved).unwrap();
    assert_eq!(restored.slot_meta.kind, TemplateSlotKind::BodyTag);
    assert_eq!(restored.managed_slot_meta(), &shell.slot_meta);
    restored
}

fn compile(shell: &SanitizedDotxShell, leading_section: Option<DocBlock>) -> Vec<u8> {
    let style = preset_gov_gbt9704();
    let mut blocks: Vec<_> = leading_section.into_iter().collect();
    blocks.push(para_block("body", "New text"));
    let doc = make_doc(&style, blocks);
    let bytes = compile_docx_with_sanitized_shell_and_options(
        &doc,
        &style,
        shell,
        None,
        None,
        &NativeShellCompileOptions::default(),
    )
    .unwrap();
    assert_valid_opc_package(&bytes);
    bytes
}

#[test]
fn ordinary_page_break_inside_selected_section_preserves_all_linked_stories() {
    let source = selected_shell(&[FIXED_PAGE], r#"<w:pgNumType w:fmt="lowerRoman"/>"#);
    assert_eq!(
        source.slot_meta.prefix_flow,
        Some(TemplateSlotFlowMode::IndependentPage)
    );
    for shell in [&source, &reopen(&source)] {
        let bytes = compile(shell, None);
        let xml = read_docx_part(&bytes, "word/document.xml");
        assert_eq!(xml.matches("<w:sectPr").count(), 2);
        assert!(xml.contains(&shell.slot_sect_pr_xml), "{xml}");
        assert!(xml.contains("Fixed"));
        for kind in ["default", "first", "even"] {
            assert!(xml.contains(&format!(
                r#"<w:headerReference w:type="{kind}" r:id="rId4"/>"#
            )));
            assert!(xml.contains(&format!(
                r#"<w:footerReference w:type="{kind}" r:id="rId5"/>"#
            )));
        }
        assert!(read_docx_part(&bytes, "word/footer1.xml").contains(r#"w:instr="PAGE""#));
        let rels = read_docx_part(&bytes, "word/_rels/document.xml.rels");
        assert!(!rels.contains("odHeader") && !rels.contains("odFooter"));
    }
}

#[test]
fn earlier_break_preserves_native_start_and_honors_explicit_overrides() {
    let shell = selected_shell(
        &["<w:p><w:r><w:t>Fixed</w:t></w:r></w:p>"],
        r#"<w:pgNumType w:start="7"/>"#,
    );
    assert_eq!(
        shell.slot_meta.prefix_flow,
        Some(TemplateSlotFlowMode::InlineFlow)
    );
    let native = read_docx_part(&compile(&shell, None), "word/document.xml");
    assert!(native.contains(&shell.slot_sect_pr_xml), "{native}");

    let section = DocBlock::SectionBreak {
        id: "config".to_string(),
        break_type: None,
        orientation: None,
        page_number_style: None,
        page_number_start: Some(13),
        different_first_page: None,
        header_text: Some("New header".to_string()),
        footer_text: Some("New footer".to_string()),
        label: None,
    };
    let bytes = compile(&shell, Some(section));
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert!(xml.contains(r#"<w:pgNumType w:start="13"/>"#));
    assert!(read_docx_part(&bytes, "word/odHeader1.xml").contains("New header"));
    assert!(read_docx_part(&bytes, "word/odFooter1.xml").contains("New footer"));
}

#[test]
fn selection_immediately_after_cover_break_isolates_default_first_and_even_stories() {
    let shell = reopen(&selected_shell(&[], ""));
    let bytes = compile(&shell, None);
    let xml = read_docx_part(&bytes, "word/document.xml");
    let (_, last_section) = xml.rsplit_once("<w:sectPr>").unwrap();
    assert!(last_section.contains(r#"<w:pgNumType w:start="1"/>"#));
    for kind in ["default", "first", "even"] {
        for story in ["header", "footer"] {
            assert!(last_section.contains(&format!(
                r#"<w:{story}Reference w:type="{kind}" r:id="rIdOd"#
            )));
        }
    }
    for index in 1..=3 {
        for story in ["Header", "Footer"] {
            let part = read_docx_part(&bytes, &format!("word/od{story}{index}.xml"));
            assert!(part.contains("<w:p/>"));
        }
    }
}

#[test]
fn range_markers_alone_do_not_extend_the_cover_into_the_selected_section() {
    let markers = [
        r#"<w:bookmarkStart w:id="12" w:name="Boundary"/>"#,
        r#"<w:bookmarkEnd w:id="12"/>"#,
    ];
    let shell = selected_shell(&markers, "");
    assert!(shell.prefix_xml.ends_with(&markers.concat()));
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    let (_, section) = xml.rsplit_once("<w:sectPr>").unwrap();
    assert_eq!(section.matches("r:id=\"rIdOd").count(), 6);
}

#[test]
fn block_control_isolates_at_its_last_break_and_continues_after_fixed_blocks() {
    let control = |after: &str| {
        format!(
            "<w:sdt><w:sdtPr/><w:sdtContent>\
             <w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Second cover</w:t></w:r></w:p>\
             {after}</w:sdtContent></w:sdt>"
        )
    };
    let boundary = control("");
    let shell = reopen(&selected_shell(&[&boundary], ""));
    assert_eq!(shell.slot_meta.slot_section_index, 2);
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    let (_, section) = xml.rsplit_once("<w:sectPr>").unwrap();
    assert_eq!(section.matches("r:id=\"rIdOd").count(), 6);

    for shell in [
        selected_shell(&[&boundary, FIXED_PAGE], ""),
        selected_shell(&[&control(FIXED_PAGE)], ""),
    ] {
        let bytes = compile(&shell, None);
        let xml = read_docx_part(&bytes, "word/document.xml");
        assert!(xml.contains("Fixed"));
        assert!(xml.contains(&shell.slot_sect_pr_xml), "{xml}");
        assert!(!xml.contains("r:id=\"rIdOd"));
    }
}

#[test]
fn nested_stories_do_not_change_the_main_section_boundary() {
    let with_textbox = r#"<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:pict>
<v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>
<w:txbxContent><w:p><w:r><w:t>Label</w:t></w:r></w:p></w:txbxContent>
</v:textbox></v:shape></w:pict></w:r></w:p>"#;
    let shell = selected_shell(&[with_textbox], "");
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    let (_, section) = xml.rsplit_once("<w:sectPr>").unwrap();
    assert_eq!(section.matches("r:id=\"rIdOd").count(), 6);

    let table = "<w:tbl><w:tr><w:tc><w:p><w:pPr><w:sectPr/></w:pPr></w:p></w:tc></w:tr></w:tbl>";
    let shell = selected_shell(&[table], "");
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    assert!(xml.contains(&shell.slot_sect_pr_xml), "{xml}");
    assert!(!xml.contains("r:id=\"rIdOd"));
}

#[test]
fn automatic_slots_keep_the_direct_paragraph_rule_for_nested_breaks() {
    let boundary = "<w:p><w:pPr><w:sectPr/></w:pPr></w:p>";
    let control = format!("<w:sdt><w:sdtContent>{boundary}</w:sdtContent></w:sdt>");
    let placeholder = "<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>";
    for (prefix, expected_empty_refs) in [(control.clone(), 0), (format!("{boundary}{control}"), 6)]
    {
        let body = format!("{prefix}{placeholder}<w:sectPr><w:titlePg/></w:sectPr>");
        let shell = shell_with_body(&body, SlotExtractionRequest::AutoStrict);
        assert_eq!(shell.slot_meta.kind, TemplateSlotKind::BodyPlaceholder);
        assert_eq!(
            shell.slot_meta.prefix_flow,
            Some(TemplateSlotFlowMode::InlineFlow)
        );
        let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
        assert_eq!(xml.matches("r:id=\"rIdOd").count(), expected_empty_refs);
        assert!(!xml.contains("w:pgNumType"));
    }
}

#[test]
fn previous_section_properties_in_revisions_do_not_replace_the_live_boundary() {
    let tracked = r#"<w:p><w:pPr><w:sectPr>
<w:sectPrChange w:id="1" w:author="Editor"><w:sectPr><w:pgNumType w:start="44"/></w:sectPr></w:sectPrChange>
</w:sectPr></w:pPr></w:p>"#;
    let shell = selected_shell(&[tracked, FIXED_PAGE], "");
    assert!(!shell.prefix_xml.contains("sectPrChange"));
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    assert_eq!(xml.matches("<w:sectPr").count(), 3);
    assert!(!xml.contains("w:pgNumType"));
    assert!(!xml.contains("r:id=\"rIdOd"));
}

#[test]
fn edited_shell_cannot_reuse_stale_user_selection_to_bypass_isolation() {
    let mut shell = reopen(&selected_shell(&[FIXED_PAGE], ""));
    shell.prefix_xml = shell.prefix_xml.replace("Fixed", "Changed");
    assert_eq!(shell.managed_slot_meta().kind, TemplateSlotKind::BodyTag);
    let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
    let (_, section) = xml.rsplit_once("<w:sectPr>").unwrap();
    assert!(section.contains(r#"<w:pgNumType w:start="1"/>"#));
    assert_eq!(section.matches("r:id=\"rIdOd").count(), 6);
}

const CLOSING: &str =
    r#"<w:p><w:pPr><w:sectPr><w:titlePg/><w:docGrid w:linePitch="312"/></w:sectPr></w:pPr></w:p>"#;
const NARRATIVE: &str = "<w:p><w:r><w:t>Original</w:t></w:r></w:p>";
const BODY_TAG: &str = r#"<w:sdt><w:sdtPr><w:tag w:val="od:body"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>{{body}}</w:t></w:r></w:p></w:sdtContent></w:sdt>"#;

fn middle_section(contents: &str, selection: SlotExtractionRequest) -> SanitizedDotxShell {
    let body = format!(
        r#"<w:p><w:pPr><w:sectPr>
<w:headerReference w:type="default" r:id="rId4"/>
<w:footerReference w:type="default" r:id="rId5"/>
<w:footerReference w:type="first" r:id="rId5"/>
<w:footerReference w:type="even" r:id="rId5"/>
<w:pgNumType w:start="7"/><w:titlePg/></w:sectPr></w:pPr><w:r><w:t>Front</w:t></w:r></w:p>
{contents}{CLOSING}<w:p><w:r><w:t>Back</w:t></w:r></w:p>
<w:sectPr><w:pgNumType w:start="2"/></w:sectPr>"#
    );
    shell_with_body(&body, selection)
}

#[test]
fn bounded_manual_section_preserves_inherited_stories_and_page_sequence() {
    let before = r#"<w:bookmarkStart w:id="12" w:name="Before"/><w:bookmarkEnd w:id="12"/>"#;
    let after = r#"<w:bookmarkStart w:id="13" w:name="After"/><w:bookmarkEnd w:id="13"/>"#;
    for (left, right, start) in [("", "", 1), (before, after, 3)] {
        let content = format!("{left}{NARRATIVE}{NARRATIVE}{right}");
        let source = middle_section(
            &content,
            SlotExtractionRequest::user_range(start, start + 2),
        );
        for shell in [&source, &reopen(&source)] {
            assert!(!shell.slot_had_inline_sect_pr);
            let bytes = compile(shell, None);
            let xml = read_docx_part(&bytes, "word/document.xml");
            assert_eq!(xml.matches("<w:sectPr").count(), 3);
            assert!(xml.contains("New text") && !xml.contains("Original"));
            assert!(xml.contains(&format!("{right}{CLOSING}")), "{xml}");
            assert!(xml.contains(r#"<w:pgNumType w:start="7"/>"#));
            assert!(xml.contains(r#"<w:pgNumType w:start="2"/>"#));
            assert_eq!(xml.matches("<w:pgNumType").count(), 2);
            assert_eq!(xml.matches(r#"<w:footerReference"#).count(), 3);
            assert!(read_docx_part(&bytes, "word/footer1.xml").contains(r#"w:instr="PAGE""#));
            let rels = read_docx_part(&bytes, "word/_rels/document.xml.rels");
            assert!(!rels.contains("odHeader") && !rels.contains("odFooter"));
        }
    }
}

#[test]
fn bounded_manual_section_honors_explicit_header_and_number_restart() {
    let shell = reopen(&middle_section(
        NARRATIVE,
        SlotExtractionRequest::user_range(1, 2),
    ));
    let section = DocBlock::SectionBreak {
        id: "configured".to_string(),
        break_type: None,
        orientation: None,
        page_number_style: Some("lowerRoman".to_string()),
        page_number_start: Some(14),
        different_first_page: None,
        header_text: Some("Requested".to_string()),
        footer_text: None,
        label: None,
    };
    let bytes = compile(&shell, Some(section));
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert!(
        xml.contains(r#"<w:pgNumType w:fmt="lowerRoman" w:start="14"/>"#),
        "{xml}"
    );
    assert!(read_docx_part(&bytes, "word/odHeader1.xml").contains("Requested"));
    assert_eq!(xml.matches("<w:sectPr").count(), 3);
    assert!(xml.contains(r#"<w:pgNumType w:start="2"/>"#));
}

#[test]
fn only_the_adjacent_retained_paragraph_can_close_a_manual_section() {
    let excluded = SlotExtractionRequest::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 2,
        excluded_ranges: vec![BodyChildRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 3,
        }],
    };
    let selection = SlotExtractionRequest::user_range(1, 2);
    let mut drifted = reopen(&middle_section(NARRATIVE, selection.clone()));
    drifted.prefix_xml = drifted.prefix_xml.replace("Front", "Edited");
    assert_eq!(drifted.managed_slot_meta().kind, TemplateSlotKind::BodyTag);
    let intervening = format!("{NARRATIVE}<w:p/>");
    let synthetic = reopen(&middle_section(CLOSING, selection.clone()));
    assert!(synthetic.slot_had_inline_sect_pr);
    for shell in [
        drifted,
        synthetic,
        reopen(&middle_section(BODY_TAG, SlotExtractionRequest::AutoStrict)),
        reopen(&middle_section(&intervening, selection)),
        reopen(&middle_section(&intervening, excluded)),
    ] {
        let xml = read_docx_part(&compile(&shell, None), "word/document.xml");
        assert!(xml.contains(r#"<w:pgNumType w:start="1"/>"#), "{xml}");
        assert!(xml.contains(r#"r:id="rIdOd"#), "{xml}");
    }
}

// The same physical tag has different ownership in a legacy template.
// Vary only the validated package purpose at the compiler boundary.
fn direct(mut shell: SanitizedDotxShell, kind: &str) -> SanitizedDotxShell {
    assert_eq!(shell.slot_meta.kind, TemplateSlotKind::BodyTag);
    shell.existing_meta.as_mut().unwrap().source_kind = kind.into();
    shell
}

#[test]
fn direct_slot_preserves_adjacent_carriers_linked_page_numbers_and_ledger_after_reflow() {
    let style = preset_gov_gbt9704();
    let doc = make_doc(
        &style,
        vec![
            para_block("before", "First"),
            DocBlock::PageBreak {
                id: "break".into(),
                layout_ref: None,
            },
            para_block("after", "Next"),
        ],
    );
    for (kind, side) in [(authoring::WRITING, ""), (authoring::MASTER, "<w:p/>")] {
        let content = format!("{side}{BODY_TAG}{side}");
        let shell = direct(
            reopen(&middle_section(&content, SlotExtractionRequest::AutoStrict)),
            kind,
        );
        let probe = std::sync::OnceLock::new();
        let (bytes, ledger) = compile_docx_with_sanitized_shell_and_ledger_with_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
            Some(&probe),
        )
        .unwrap();
        assert_valid_opc_package(&bytes);
        let xml = read_docx_part(&bytes, "word/document.xml");
        assert!(xml.contains(&format!("<w:body>{}", shell.prefix_xml)));
        assert!(xml.contains(&format!(
            "{}{}</w:body>",
            shell.suffix_xml, shell.sect_pr_xml
        )));
        assert_eq!(xml.matches("<w:sectPr").count(), 3);
        assert_eq!(xml.matches("<w:pgNumType").count(), 2);
        assert!(xml.contains(r#"<w:br w:type="page"/>"#));
        let rels = read_docx_part(&bytes, "word/_rels/document.xml.rels");
        assert!(!rels.contains("odHeader") && !rels.contains("odFooter"));
        assert_eq!(
            read_docx_part(&bytes, "word/footer1.xml"),
            shell.footers["word/footer1.xml"]
        );
        // The first section restarts at 7. The writer inherits it, while
        // the final section (after the fixed carrier) restarts at 2.
        assert_eq!(probe.get(), Some(&NativeTocOrigin::Document(7)));
        let gap = usize::from(!side.is_empty());
        let start = 1 + gap;
        assert_eq!(ledger.zones.prefix_range, 0..start);
        assert_eq!(ledger.zones.editable_range, start..start + 3);
        assert_eq!(ledger.zones.suffix_range, start + 3..start + 5 + gap);
        assert_eq!(ledger.spans.len(), 3);
        for (index, span) in ledger.spans.iter().enumerate() {
            let at = start + index;
            assert_eq!(span.elem_range, at..at + 1);
            assert_eq!(span.anchor_elem, Some(at));
        }
    }
}

#[test]
fn direct_slot_after_a_fixed_break_keeps_the_terminal_section_without_an_extra_paragraph() {
    let front = r#"<w:p><w:pPr><w:sectPr><w:footerReference w:type="default" r:id="rId5"/><w:pgNumType w:start="9"/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>"#;
    let end = r#"<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgNumType w:fmt="decimal"/></w:sectPr>"#;
    let source = shell_with_body(
        &format!("{front}{BODY_TAG}{end}"),
        SlotExtractionRequest::AutoStrict,
    );
    let shell = direct(reopen(&source), authoring::WRITING);
    let bytes = compile(&shell, None);
    let xml = read_docx_part(&bytes, "word/document.xml");
    assert!(xml.contains(&format!("<w:body>{front}")));
    assert!(xml.contains(&format!("</w:p>{end}</w:body>")));
    assert_eq!(xml.matches("<w:p>").count(), 2);
    assert!(
        !xml.contains("w:spacing"),
        "native body spacing should stay implicit"
    );
    assert_eq!(xml.matches("w:footerReference").count(), 1);
    let rels = read_docx_part(&bytes, "word/_rels/document.xml.rels");
    assert!(!rels.contains("odHeader") && !rels.contains("odFooter"));
}

#[test]
fn direct_slot_refuses_leading_and_internal_writer_sections() {
    let shell = direct(
        reopen(&middle_section(BODY_TAG, SlotExtractionRequest::AutoStrict)),
        authoring::WRITING,
    );
    let style = preset_gov_gbt9704();
    for at in [0, 1] {
        let mut blocks = vec![para_block("a", "First"), para_block("b", "Second")];
        blocks.insert(
            at,
            serde_json::from_value(serde_json::json!({
                "type":"section_break","id":"restart","pageNumberStart":1
            }))
            .unwrap(),
        );
        let doc = make_doc(&style, blocks);
        let err = compile_docx_with_sanitized_shell_and_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap_err();
        assert!(err.contains("原稿固定区"), "{err}");
    }
}
