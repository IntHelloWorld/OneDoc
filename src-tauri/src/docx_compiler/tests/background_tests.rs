use super::helpers::write_test_dotx;
use super::slot_assembly_tests::{
    make_doc, minimal_styles_xml, para_block, read_docx_part, wrap_document_xml, PKG_REL_NS,
    REL_STYLES, W_NS,
};
use crate::docx_compiler::{
    compile_docx_with_native_shell_and_ledger_with_options, NativeShellCompileOptions,
};
use crate::models::DotxMetadata;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg::{
    compute_shell_hash, sanitize_dotx_bytes, sanitize_source_word_bytes_with_mode,
    write_sanitized_dotx_bytes, SanitizedDotxShell, SlotExtractionRequest, ONEDOC_META_VERSION,
};

fn source(before_body: &str) -> Vec<u8> {
    let doc = wrap_document_xml(concat!(
        "<w:p><w:r><w:t>Cover</w:t></w:r></w:p>",
        "<w:p><w:r><w:t>Replace</w:t></w:r></w:p><w:sectPr/>"
    ))
    .replace("<w:body>", &format!("{before_body}<w:body>"));
    let rels = format!(
        r#"<Relationships xmlns="{PKG_REL_NS}"><Relationship Id="rId1" Type="{REL_STYLES}" Target="styles.xml"/></Relationships>"#
    );
    write_test_dotx(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
    ])
}

fn manual(background: &str) -> Result<SanitizedDotxShell, String> {
    sanitize_source_word_bytes_with_mode(
        &source(background),
        SlotExtractionRequest::user_range(1, 2),
    )
}

fn save(shell: &SanitizedDotxShell) -> Vec<u8> {
    let meta = DotxMetadata {
        template_id: "native-background".into(),
        shell_hash: compute_shell_hash(shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".into(),
        profile: preset_gov_gbt9704(),
        role_map: Default::default(),
        fonts: vec![],
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    write_sanitized_dotx_bytes(shell, &meta).unwrap()
}

#[test]
fn explicit_background_round_trips_outside_the_body_and_its_ledger() {
    let style = preset_gov_gbt9704();
    let doc = make_doc(&style, vec![para_block("body", "Fresh text")]);
    for (input, expected) in [
        ("", ""),
        (
            r#"<w:background w:color="FFFFFF"/>"#,
            r#"<w:background w:color="FFFFFF"/>"#,
        ),
        (
            r#"<w:background w:color="01abCd"> </w:background>"#,
            r#"<w:background w:color="01ABCD"/>"#,
        ),
    ] {
        let shell = manual(input).unwrap();
        let saved = save(&shell);
        let restored = sanitize_dotx_bytes(&saved).unwrap();
        assert_eq!(compute_shell_hash(&restored), compute_shell_hash(&shell));
        assert_eq!(restored.managed_slot_meta(), &shell.slot_meta);
        let (export, ledger) = compile_docx_with_native_shell_and_ledger_with_options(
            &doc,
            &style,
            &saved,
            None,
            None,
            &NativeShellCompileOptions::default(),
        )
        .unwrap();
        assert_eq!(ledger.zones.prefix_range, 0..1);
        assert_eq!(ledger.zones.editable_range, 1..2);
        assert_eq!(ledger.spans[0].elem_range, 1..2);
        for package in [&saved, &export] {
            let xml = read_docx_part(package, "word/document.xml");
            assert_eq!(
                xml.matches("<w:background").count(),
                usize::from(!expected.is_empty())
            );
            assert!(xml.contains(&format!(">{expected}<w:body>")));
            assert!(!xml.contains("Replace"));
            assert!(xml.contains("Cover"));
        }
        assert!(read_docx_part(&export, "word/document.xml").contains("Fresh text"));
    }
}

#[test]
fn background_color_contributes_to_shell_identity_and_resolves_namespaces() {
    let hash = |input: &str| compute_shell_hash(&manual(input).unwrap());
    let white = hash(r#"<w:background w:color="FFFFFF"/>"#);
    assert_ne!(white, hash(""));
    assert_ne!(white, hash(r#"<w:background w:color="000000"/>"#));
    let alternate = format!(r#"<wpml:background xmlns:wpml="{W_NS}" wpml:color="ffffff"/>"#);
    assert_eq!(white, hash(&alternate));
    let shell =
        sanitize_source_word_bytes_with_mode(&source(&alternate), SlotExtractionRequest::StyleOnly)
            .unwrap();
    assert!(read_docx_part(&save(&shell), "word/document.xml")
        .contains(r#"<w:background w:color="FFFFFF"/><w:body>"#));
}

#[test]
fn unsupported_backgrounds_leave_no_graphics_or_relationships_in_the_shell() {
    let absent = compute_shell_hash(&manual("").unwrap());
    for input in [
        r#"<w:background/>"#,
        r#"<w:background w:color="auto"/>"#,
        r#"<w:background w:color="000000" w:themeColor="accent1"/>"#,
        r#"<w:background w:color="FF0088" r:id="rIdPrivate"/>"#,
        r#"<w:background w:color="FF0088"><v:background xmlns:v="urn:schemas-microsoft-com:vml"><v:fill r:id="rIdPrivate"/></v:background></w:background>"#,
        r#"<w:background xmlns:w="urn:foreign" w:color="FF0088"/>"#,
        r#"<w:background color="FF0088"/>"#,
        r#"<mc:AlternateContent><w:background w:color="FF0088"/></mc:AlternateContent>"#,
    ] {
        let shell = manual(input).unwrap();
        assert_eq!(absent, compute_shell_hash(&shell), "{input}");
        let saved = save(&shell);
        assert!(!read_docx_part(&saved, "word/document.xml").contains("background"));
        assert!(!read_docx_part(&saved, "word/_rels/document.xml.rels").contains("rIdPrivate"));
    }
}

#[test]
fn invalid_backgrounds_fail_on_source_and_native_template_reads() {
    for input in [
        r#"<w:background w:color="FF000"/>"#,
        r#"<w:background w:color="GG0033"/>"#,
        r#"<w:background w:color="+00001"/>"#,
        r#"<w:background w:color="FFFFFF&quot; r:id=&quot;hidden"/>"#,
        r#"<w:background w:color="FFFFFF" w:color="000000"/>"#,
        r#"<w:background w:color="FFFFFF"/><w:background w:color="000000"/>"#,
        r#"<w:background w:color="FFFFFF">payload</w:background>"#,
    ] {
        assert!(manual(input).unwrap_err().contains("w:background"));
        assert!(sanitize_dotx_bytes(&source(input))
            .unwrap_err()
            .contains("w:background"));
    }
}
