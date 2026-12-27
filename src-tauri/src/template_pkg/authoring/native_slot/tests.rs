use super::*;
use crate::models::{TemplateSlotFlowMode, TemplateSlotMeta};
#[path = "tests/sections_tests.rs"]
mod sections;
#[path = "tests/spans_tests.rs"]
mod spans;
use crate::models::{DocBlock, DotxMetadata, DotxRoleMap, StyleProfile, TextRun};
use crate::ooxml::spec::{
    A_NS, CT_FONT_TABLE, CT_NUMBERING, CT_SETTINGS, CT_STYLES, CT_THEME, PKG_CONTENT_TYPES_NS,
    PKG_RELS_NS,
};
use crate::template_pkg::{
    authoring::{self, encode_master, open, read_parts, xml, xml_part, Parts, ITEM, WRITING},
    compute_shell_hash,
    package::serialize_dotx_zip_entries,
    validate_managed_odtpl_bytes, write_sanitized_dotx_bytes,
};

fn slot(prefix: bool, suffix: bool, slot_section_index: usize) -> TemplateSlotMeta {
    TemplateSlotMeta {
        kind: TemplateSlotKind::BodyTag,
        source_selection: None,
        native_toc: None,
        prefix_flow: prefix.then_some(TemplateSlotFlowMode::InlineFlow),
        suffix_flow: suffix.then_some(TemplateSlotFlowMode::InlineFlow),
        has_prefix: prefix,
        has_suffix: suffix,
        slot_section_index,
    }
}

const TABLE: &str = concat!(
    r#"<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/><w:tblBorders>"#,
    r#"<w:top w:val="single" w:sz="6" w:color="112233"/>"#,
    r#"<w:insideV w:val="single" w:sz="6" w:color="112233"/>"#,
    r#"</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>"#,
    r#"<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="5000"/></w:tblGrid>"#,
    r#"<w:tr><w:tc><w:tcPr><w:tcW w:w="8000" w:type="dxa"/><w:gridSpan w:val="2"/>"#,
    r#"<w:shd w:val="clear" w:fill="DEEBFF"/></w:tcPr>"#,
    r#"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Front &amp; Title</w:t></w:r></w:p><w:p/>"#,
    r#"</w:tc></w:tr><w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>"#
);
const BODY: &str = "<w:p><w:r><w:t>Editable</w:t></w:r></w:p>";
const TAIL: &str = r#"<w:p><w:r><w:t xml:space="preserve"> Last </w:t></w:r></w:p>"#;
const SECTION: &str = r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>"#;

fn pack(parts: &Parts) -> Vec<u8> {
    serialize_dotx_zip_entries(parts, true).unwrap()
}

fn source(body: &str) -> Vec<u8> {
    let mut parts = Parts::new();
    let xml =
        format!(r#"<w:document xmlns:w="{W_NS}"><w:body>{body}{SECTION}</w:body></w:document>"#);
    xml_part(&mut parts, DOC, xml.into_bytes());
    pack(&parts)
}

fn writing(shell: &SanitizedDotxShell) -> Vec<u8> {
    writing_with_roles(shell, DotxRoleMap::default())
}

fn writing_with_roles(shell: &SanitizedDotxShell, role_map: DotxRoleMap) -> Vec<u8> {
    let profile: StyleProfile = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/ipc/style_profile.json"
    )))
    .unwrap();
    let meta = DotxMetadata {
        template_id: profile.id.clone(),
        shell_hash: compute_shell_hash(shell),
        meta_version: 2,
        source_kind: WRITING.into(),
        profile,
        role_map,
        fonts: shell.fonts.clone(),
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

fn paragraph(id: &str) -> DocBlock {
    DocBlock::Paragraph {
        id: id.into(),
        runs: vec![TextRun::plain("Editable")],
        indent: None,
        align: None,
        layout_ref: None,
        artwork: None,
    }
}

fn master(snapshot: &[u8]) -> Vec<u8> {
    encode_master(snapshot, vec![paragraph("middle")], None, None, vec![]).unwrap()
}

#[test]
fn physical_slot_reopens_without_source_ordinals_or_the_editable_text_in_writing() {
    for (prefix, suffix, start) in [(TABLE, TAIL, 1), (TABLE, "", 1), ("", TAIL, 0)] {
        let bytes = source(&format!("{prefix}{BODY}{suffix}"));
        let (shell, selection) = authoring::native_slot(&bytes, start, start + 1).unwrap();
        assert!(std::ptr::eq(selection.bytes(), bytes.as_slice()));
        assert_eq!(selection.spans(), std::slice::from_ref(&(start..start + 1)));
        assert_eq!(
            selection.report().total_top_level_children,
            start + 1 + usize::from(!suffix.is_empty())
        );
        assert_eq!(
            shell.slot_meta,
            slot(!prefix.is_empty(), !suffix.is_empty(), 0)
        );
        assert_eq!(shell.prefix_xml, prefix);
        assert_eq!(shell.suffix_xml, suffix);
        assert_eq!(shell.sect_pr_xml, SECTION);
        let v2 = writing(&shell);
        let v3 = master(&v2);
        let opened = open(&v3).unwrap();
        assert_eq!(opened.blocks, vec![paragraph("middle")]);
        assert_eq!(opened.writing_bytes, v2);
        let (reopened, entry) = validate_managed_odtpl_bytes(&opened.writing_bytes).unwrap();
        assert_eq!(reopened.prefix_xml, prefix);
        assert_eq!(reopened.suffix_xml, suffix);
        assert_eq!(entry.slot_meta.as_ref(), Some(&shell.slot_meta));
        assert_eq!(master(&opened.writing_bytes), v3);
        let parts = read_parts(&v3).unwrap();
        let document = xml(&parts, DOC).unwrap();
        assert_eq!(document.matches("od:body").count(), 1);
        assert!(document.contains(&format!("<w:body>{prefix}<w:sdt>")));
        assert!(document.contains(&format!("</w:sdt>{suffix}{SECTION}</w:body>")));
        assert!(!document.contains("Editable"));
        assert!(xml(&parts, ITEM)
            .unwrap()
            .contains(r#""nativeSlotVersion":1"#));
        for (data, _) in read_parts(&v2).unwrap().values() {
            let text = String::from_utf8_lossy(data);
            assert!(!text.contains("Editable") && !text.contains("sourceSelection"));
        }
    }
}

fn replace(bytes: &[u8], path: &str, from: &str, to: &str) -> Vec<u8> {
    let mut parts = read_parts(bytes).unwrap();
    let orig = xml(&parts, path).unwrap();
    assert!(orig.contains(from), "missing {from} in {path}");
    let edited = orig.replacen(from, to, 1);
    xml_part(&mut parts, path, edited.into_bytes());
    pack(&parts)
}

#[test]
fn both_discriminators_are_mandatory_and_the_style_only_codec_stays_closed() {
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    let v2 = writing(&shell);
    let v3 = master(&v2);
    let remapped = writing_with_roles(
        &shell,
        DotxRoleMap {
            body: Some("Other".into()),
            ..Default::default()
        },
    );
    assert!(validate_managed_odtpl_bytes(&remapped).is_err());
    assert!(encode_master(&remapped, vec![paragraph("main")], None, None, vec![]).is_err());
    assert!(open(&replace(
        &v3,
        ITEM,
        r#""roleMap":{}"#,
        r#""roleMap":{"body":"Other"}"#
    ))
    .is_err());
    let version = r#""nativeSlotVersion":1,"#;
    for bad in [
        "",
        r#""nativeSlotVersion":null,"#,
        r#""nativeSlotVersion":2,"#,
        r#""nativeSlotVersion":1,"extra":1,"#,
    ] {
        assert!(open(&replace(&v3, ITEM, version, bad)).is_err());
    }
    assert!(open(&replace(&v3, ITEM, "bodyTag", "styleOnly")).is_err());
    let legacy = DirectSource::open(&bytes)
        .unwrap()
        .into_single_section()
        .unwrap();
    let legacy_v2 = writing(&legacy);
    let legacy_v3 = master(&legacy_v2);
    let parts = read_parts(&legacy_v3).unwrap();
    assert!(!xml(&parts, ITEM).unwrap().contains("nativeSlotVersion"));
    assert_eq!(open(&legacy_v3).unwrap().writing_bytes, legacy_v2);
    let key = r#""ordinaryBlocks":"#;
    assert!(open(&replace(&legacy_v3, ITEM, key, &format!("{version}{key}"))).is_err());

    for bytes in [&v2, &v3] {
        for changed in [
            replace(bytes, DOC, "Front", "New"),
            replace(bytes, DOC, "od:body", "od:new"),
            replace(bytes, DOC, "{{body}}", "additional text"),
            replace(bytes, DOC, "<w:body>", "<w:body><w:p/>"),
            {
                let mut parts = read_parts(bytes).unwrap();
                xml_part(&mut parts, "word/private.xml", b"<x/>".to_vec());
                pack(&parts)
            },
        ] {
            assert!(validate_managed_odtpl_bytes(&changed).is_err());
            assert!(open(&changed).is_err());
        }
    }
}

#[test]
fn refuses_incompatible_permissions_and_owner_packages() {
    use crate::models::{StudioFieldForm, WritingPolicy};
    use authoring::{multi_body, writing};
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    let v2 = self::writing(&shell);
    let blocks = vec![paragraph("a"), paragraph("b")];
    let protection = writing::Protection {
        prefix_ids: vec!["a".into()],
        suffix_ids: vec![],
        editable_field_keys: vec![],
    };
    protection.validate(&blocks).unwrap();
    assert!(encode_master(&v2, vec![], None, None, vec![]).is_err());
    let section: DocBlock =
        serde_json::from_str(r#"{"id":"section","type":"section_break"}"#).unwrap();
    assert!(encode_master(
        &v2,
        vec![paragraph("a"), section, paragraph("b")],
        None,
        None,
        vec![]
    )
    .is_err());
    assert!(encode_master(&v2, blocks.clone(), Some(protection), None, vec![]).is_err());
    let form = StudioFieldForm {
        definitions: vec![],
        occurrences: vec![],
        repeat_rows: vec![],
    };
    assert!(encode_master(&v2, blocks.clone(), None, Some(form), vec![]).is_err());
    let marked = encode_master(&v2, blocks.clone(), None, None, vec!["a".into()]).unwrap();
    let reopened = open(&marked).unwrap();
    assert_eq!(reopened.projected_blocks(), [paragraph("b")]);
    assert_eq!(reopened.writing_bytes, v2);
    assert!(encode_master(&v2, blocks, None, None, vec!["foreign".into()]).is_err());
    let policy = WritingPolicy {
        version: 1,
        doc_id: "writing".into(),
        prefix_ids: vec!["fixed".into()],
        suffix_ids: vec![],
        editable_field_keys: vec![],
        form: None,
    };
    policy.validate().unwrap();
    let bindings = writing::Bindings {
        prefix_hash: String::new(),
        suffix_hash: String::new(),
        asset_hashes: Default::default(),
        marker_hash: None,
    };
    assert!(writing::seal(&v2, &policy, &bindings).is_err());
    let body = multi_body::MasterBody {
        owners: (0..3)
            .map(|i| multi_body::MasterOwner {
                id: format!("r_{i:032x}"),
                lineage_key: format!("l_{i:032x}"),
                fixed: i == 1,
                blocks: vec![paragraph(&format!("p{i}"))],
            })
            .collect(),
        form: None,
        example_ids: vec![],
    };
    body.validate().unwrap();
    assert!(multi_body::encode_master(&v2, &body).is_err());
}

#[test]
fn paired_navigation_marks_stay_entirely_on_a_fixed_side() {
    let prefix = r#"<w:p><w:bookmarkStart w:id="7" w:name="_Hlk1234"/><w:r><w:t>Cover</w:t></w:r></w:p><w:bookmarkEnd w:id="7"/>"#;
    let suffix =
        r#"<w:p><w:bookmarkStart w:id="8" w:name="_GoBack"/><w:bookmarkEnd w:id="8"/></w:p>"#;
    let input = source(&format!("{prefix}{BODY}{suffix}"));
    let (shell, _) = native_slot(&input, 2, 3).unwrap();
    let reopened = open(&master(&writing(&shell))).unwrap();
    assert_eq!(reopened.shell.prefix_xml, prefix);
    assert_eq!(reopened.shell.suffix_xml, suffix);
    assert!(native_slot(&input, 1, 3).is_err());
    assert!(native_slot(&input, 2, 4).is_err());
    let start = prefix.split("<w:bookmarkEnd").next().unwrap();
    let end = r#"<w:bookmarkEnd w:id="7"/>"#;
    assert!(native_slot(&source(&format!("{start}{BODY}{end}")), 1, 2).is_err());
}

#[test]
fn illegal_cuts_and_invisible_extraction_changes_fail_before_authoring() {
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    for (start, end) in [(0, 3), (1, 1), (2, 1), (0, 4), (1, usize::MAX)] {
        assert!(native_slot(&bytes, start, end).is_err());
    }
    for bad in [
        r#"<w:p><w:pPr><w:sectPr/><w:sectPr/></w:pPr></w:p>"#,
        r#"<w:p><w:r><w:br w:type="unknown"/></w:r></w:p>"#,
        r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>"#,
        r#"<w:p><w:fldSimple w:instr=" TIME "><w:r><w:t>Time</w:t></w:r></w:fldSimple></w:p>"#,
        r#"<w:p><w:bookmarkStart w:id="1" w:name="_Untrusted"/><w:bookmarkEnd w:id="1"/></w:p>"#,
        r#"<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>{</w:t></w:r><w:r><w:t>{field}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
        r#"<w:p><w:r><w:drawing/></w:r></w:p>"#,
        r#"<w:p><w:r><w:object/></w:r></w:p>"#,
        r#"<w:altChunk/>"#,
        r#"<w:p><w:r><w:t>not closed"#,
        r#"<w:p xmlns:w="urn:fake"/>"#,
        r#"<w:p><w:r r:id="dropped"/></w:p>"#,
        r#"<w:p><w:pPr><w:pStyle w:val="unknown"/></w:pPr></w:p>"#,
        r#"<w:p/>lost"#,
    ] {
        let bytes = source(&format!("{bad}{BODY}{TAIL}"));
        assert!(native_slot(&bytes, 1, 2).is_err(), "accepted {bad}");
    }
    for bad in [
        replace(&bytes, DOC, SECTION, ""),
        replace(&bytes, DOC, "<w:body>", "<w:body xml:base=\"file://x/\">"),
        replace(&bytes, DOC, "Editable", "{{field}}"),
        replace(
            &bytes,
            DOC,
            BODY,
            r#"<x:p xmlns:x="urn:fake"><w:r><w:t>Editable</w:t></w:r></x:p>"#,
        ),
        replace(&bytes, DOC, "Editable", "{{body}}"),
        replace(
            &bytes,
            DOC,
            BODY,
            r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#,
        ),
        source(
            r#"<w:p><w:bookmarkStart w:id="1" w:name="a"/></w:p><w:p><w:bookmarkEnd w:id="1"/></w:p>"#,
        ),
        source(
            r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
        ),
    ] {
        assert!(native_slot(&bad, 1, 2).is_err());
    }
}

#[test]
fn preserve_only_representable_document_level_content() {
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    let before_body = |xml: &str| replace(&bytes, DOC, "<w:body>", &format!("{xml}<w:body>"));
    let solid = r#"<w:background w:color="2A3B4C"/>"#;
    let (shell, _) = native_slot(&before_body(solid), 1, 2).unwrap();
    let reopened = open(&master(&writing(&shell))).unwrap();
    let parts = read_parts(&reopened.writing_bytes).unwrap();
    assert!(xml(&parts, DOC)
        .unwrap()
        .contains(&format!("{solid}<w:body>{TABLE}")));

    for bad in [
        r#"<w:background w:color="123456" w:themeColor="accent1"/>"#,
        r#"<w:background w:color="123456" w:themeShade="40"/>"#,
        r#"<w:background w:color="123456"><v:background xmlns:v="urn:schemas-microsoft-com:vml"/></w:background>"#,
        r#"<w:background w:color="123456"><w:p/></w:background>"#,
        r#"<w:background w:color="auto"/>"#,
        r#"<w:background xmlns:w="urn:other" w:color="123456"/>"#,
        r#"<w:background/>"#,
        r#"<w:customXml/>"#,
        r#"<w:p><w:r><w:t>orphan</w:t></w:r></w:p>"#,
    ] {
        assert!(
            native_slot(&before_body(bad), 1, 2).is_err(),
            "accepted {bad}"
        );
    }
    assert!(native_slot(&before_body(&solid.repeat(2)), 1, 2).is_err());
    for after in [solid, "<w:p/>"] {
        let moved = replace(&bytes, DOC, "</w:body>", &format!("</w:body>{after}"));
        assert!(native_slot(&moved, 1, 2).is_err());
    }
}

#[test]
fn reject_unreachable_or_active_resources_even_if_sanitization_would_prune_them() {
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    for (path, data) in [
        ("word/vbaProject.bin", "binary"),
        ("word/embeddings/unrelated.xml", "<x/>"),
        (
            "[Content_Types].xml",
            r#"<Types><Override ContentType="macroEnabled"/></Types>"#,
        ),
        (
            "word/_rels/document.xml.rels",
            r#"<Relationships><Relationship Id="img" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/missing.png"/></Relationships>"#,
        ),
        (
            "word/_rels/settings.xml.rels",
            r#"<Relationships><Relationship Id="t" Type="template" TargetMode="External" Target="file:///unrelated.docx"/></Relationships>"#,
        ),
    ] {
        let mut parts = read_parts(&bytes).unwrap();
        xml_part(&mut parts, path, data.as_bytes().to_vec());
        assert!(native_slot(&pack(&parts), 1, 2).is_err(), "accepted {path}");
    }
}

#[test]
fn native_defaults_keep_exactly_one_owner_on_import_and_reopen() {
    let mut parts = read_parts(&source(&format!("{TABLE}{BODY}{TAIL}"))).unwrap();
    let style = format!(
        r#"<w:styles xmlns:w="{W_NS}"><w:style w:styleId="Normal" w:type="paragraph" w:default="1"/></w:styles>"#
    );
    xml_part(&mut parts, "word/styles.xml", style.into_bytes());
    xml_part(
        &mut parts,
        "[Content_Types].xml",
        format!(r#"<Types xmlns="{PKG_CONTENT_TYPES_NS}"><Override PartName="/word/styles.xml" ContentType="{CT_STYLES}"/></Types>"#).into_bytes(),
    );
    assert!(native_slot(&pack(&parts), 1, 2).is_err());
    let path = "word/_rels/document.xml.rels";
    let link = format!(r#"<Relationship Id="s" Type="{REL_NS}/styles" Target="styles.xml"/>"#);
    xml_part(
        &mut parts,
        path,
        format!(r#"<Relationships xmlns="{PKG_RELS_NS}">{link}</Relationships>"#).into_bytes(),
    );
    let bytes = pack(&parts);
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    let v2 = writing(&shell);
    assert_eq!(open(&master(&v2)).unwrap().writing_bytes, v2);
    let duplicate = format!("{link}{}", link.replace("Id=\"s\"", "Id=\"t\""));
    let conflict =
        format!(r#"{link}<Relationship Id="t" Type="{REL_NS}/image" Target="./styles.xml"/>"#);
    for bad in [
        replace(&bytes, path, &link, &duplicate),
        replace(&bytes, path, &link, &conflict),
        replace(&bytes, path, PKG_RELS_NS, "urn:other"),
        replace(
            &bytes,
            path,
            "<Relationship ",
            r#"<Relationship xmlns="urn:other" "#,
        ),
        replace(
            &bytes,
            path,
            &link,
            &format!("<Relationship>{link}</Relationship>"),
        ),
        replace(&bytes, path, &link, &format!("<other>{link}</other>")),
        replace(&bytes, path, "Target=", "xmlns:Target="),
        replace(&bytes, path, "Target=\"styles.xml\"", ""),
        replace(&bytes, path, "styles.xml", "document.xml"),
    ] {
        assert!(native_slot(&bad, 1, 2).is_err());
    }
}

fn layout_source() -> Vec<u8> {
    let mut parts = read_parts(&source(&format!("{TABLE}{BODY}{TAIL}"))).unwrap();
    let mut links = format!(r#"<Relationships xmlns="{PKG_RELS_NS}">"#);
    let mut types = format!(
        r#"<Types xmlns="{PKG_CONTENT_TYPES_NS}"><Default Extension="xml" ContentType="application/xml"/>"#
    );
    for (kind, target, mime, root, body) in [
        (
            "styles",
            "styles.xml",
            CT_STYLES,
            "w:styles",
            r#"<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:rPr/></w:style>"#,
        ),
        (
            "settings",
            "settings.xml",
            CT_SETTINGS,
            "w:settings",
            "<w:compat/>",
        ),
        (
            "numbering",
            "numbering.xml",
            CT_NUMBERING,
            "w:numbering",
            r#"<w:abstractNum w:abstractNumId="1"/>"#,
        ),
        (
            "fontTable",
            "fontTable.xml",
            CT_FONT_TABLE,
            "w:fonts",
            r#"<w:font w:name="Arial"></w:font>"#,
        ),
        (
            "theme",
            "theme/theme1.xml",
            CT_THEME,
            "a:theme",
            "<a:themeElements/>",
        ),
    ] {
        let xml = format!(
            r#"<{root} xmlns:w="{W_NS}" xmlns:a="{A_NS}" xmlns:r="{REL_NS}" xmlns:alias="{REL_NS}">{body}</{root}>"#
        );
        xml_part(&mut parts, &format!("word/{target}"), xml.into_bytes());
        links.push_str(&format!(
            r#"<Relationship Id="{kind}" Type="{REL_NS}/{kind}" Target="{target}"/>"#
        ));
        types.push_str(&format!(
            r#"<Override PartName="/word/{target}" ContentType="{mime}"/>"#
        ));
    }
    links.push_str("</Relationships>");
    types.push_str("</Types>");
    xml_part(
        &mut parts,
        "word/_rels/document.xml.rels",
        links.into_bytes(),
    );
    xml_part(&mut parts, "[Content_Types].xml", types.into_bytes());
    pack(&parts)
}

#[test]
fn layout_overrides_must_match_the_original_relationships() {
    let bytes = layout_source();
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    let snapshot = writing(&shell);
    assert_eq!(open(&master(&snapshot)).unwrap().writing_bytes, snapshot);
    let path = "[Content_Types].xml";
    for mime in [
        CT_STYLES,
        CT_SETTINGS,
        CT_FONT_TABLE,
        CT_NUMBERING,
        CT_THEME,
    ] {
        let bad = replace(&bytes, path, mime, "application/xml");
        assert!(native_slot(&bad, 1, 2).unwrap_err().contains("类型声明"));
    }
    let row = format!(r#"<Override PartName="/word/styles.xml" ContentType="{CT_STYLES}"/>"#);
    for bad in [
        replace(&bytes, path, &row, ""),
        replace(&bytes, path, &row, &row.repeat(2)),
        replace(
            &bytes,
            path,
            "<Override ",
            r#"<Override xmlns="urn:other" "#,
        ),
        replace(&bytes, path, "PartName=", "xmlns:PartName="),
    ] {
        assert!(native_slot(&bad, 1, 2).is_err());
    }
    let mut parts = read_parts(&bytes).unwrap();
    parts.remove(path);
    assert!(native_slot(&pack(&parts), 1, 2).is_err());
}

#[test]
fn retained_layout_dependencies_are_rejected_before_pruning_and_on_reopen() {
    let bytes = layout_source();
    let (original, _) = native_slot(&bytes, 1, 2).unwrap();
    let styles = "word/styles.xml";
    let numbering = "word/numbering.xml";
    for (path, anchor, injected) in [
        (
            "word/fontTable.xml",
            "</w:font>",
            r#"<w:embedRegular r:id="gone"/>"#,
        ),
        (
            "word/settings.xml",
            "</w:settings>",
            r#"<w:attachedTemplate alias:id="gone"/>"#,
        ),
        (
            "word/theme/theme1.xml",
            "</a:theme>",
            r#"<a:blip alias:embed="gone"/>"#,
        ),
        (
            numbering,
            "</w:numbering>",
            r#"<a:blip alias:link="gone"/>"#,
        ),
        (
            numbering,
            "</w:numbering>",
            r#"<a:blip xmlns:q="http://schemas.openxmlformats.org/officeDocument/2006/relati&#111;nships" q:embed="gone"/>"#,
        ),
        (
            numbering,
            "</w:numbering>",
            r#"<a:blip xmlns:x="urn:schemas-microsoft-com:office:office" x:relid="gone"/>"#,
        ),
        (
            "word/settings.xml",
            "</w:settings>",
            r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="w14"><w:evenAndOddHeaders/></mc:Choice><mc:Fallback/></mc:AlternateContent>"#,
        ),
        (
            styles,
            "</w:style>",
            r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Fallback><w:pPr><w:pageBreakBefore/></w:pPr></mc:Fallback></mc:AlternateContent>"#,
        ),
        (
            styles,
            "</w:style>",
            r#"<w:pPr><w:pageBreakBefore xmlns:x="urn:other" x:val="0" w:val="1"/></w:pPr>"#,
        ),
        (styles, "</w:style>", r#"<w:rPr alias:id="gone"/>"#),
        (styles, "</w:style>", "<w:rPr><w:vanish/></w:rPr>"),
        (styles, "</w:style>", "<w:rPr><w:webHidden/></w:rPr>"),
        (styles, "</w:style>", "<w:rPr><w:specVanish/></w:rPr>"),
    ] {
        let bad = replace(&bytes, path, anchor, &format!("{injected}{anchor}"));
        let error = native_slot(&bad, 1, 2).unwrap_err();
        assert!(error.contains(path), "{path}: {error}");
        let mut forged = original.clone();
        let xml = xml(&read_parts(&bad).unwrap(), path).unwrap().to_owned();
        match path {
            "word/fontTable.xml" => forged.font_table_xml = Some(xml),
            "word/settings.xml" => forged.settings_xml = Some(xml),
            "word/numbering.xml" => forged.numbering_xml = Some(xml),
            "word/styles.xml" => forged.styles_xml = Some(xml),
            "word/theme/theme1.xml" => {
                forged.theme_entries.insert(path.into(), xml.into_bytes());
            }
            _ => unreachable!(),
        }
        assert!(validate(&forged).unwrap_err().contains(path));
        assert!(validate_managed_odtpl_bytes(&writing(&forged)).is_err());
    }
    let mut parts = read_parts(&bytes).unwrap();
    xml_part(
        &mut parts,
        "word/theme/_rels/theme1.xml.rels",
        format!(r#"<Relationships xmlns="{PKG_RELS_NS}"><Relationship Id="m" Type="{REL_NS}/image" Target="../styles.xml"/></Relationships>"#).into_bytes(),
    );
    assert!(native_slot(&pack(&parts), 1, 2).is_err());
}

#[test]
fn recomputing_the_shell_hash_cannot_grant_new_markup_or_flow_semantics() {
    let bytes = source(&format!("{TABLE}{BODY}{TAIL}"));
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    for replacement in [
        TABLE.replace("Front &amp; Title", "{</w:t></w:r><w:r><w:t>{x}}"),
        TABLE.replace("<w:p/>", "<w:p><w:r/><w:pPr/></w:p>"),
        TABLE.replace("w:val=\"2\"", "w:val=\"3\""),
        TABLE.replace("w:val=\"2\"", "w:val=\"0\""),
        TABLE.replace("w:val=\"2\"", "w:val=\"x\""),
        TABLE.replace("<w:tc><w:p/></w:tc>", "<w:tc/>"),
        TABLE.replace("<w:tcPr>", "<w:tcPr><w:vMerge/>"),
        TABLE.replace("<w:tr>", "<w:tr w:id=\"id\">"),
        TABLE.replace("<w:b/>", "<w:b/><w:b/>"),
        TABLE.replace("<w:b/>", "<w:b xmlns:w=\"other\"/>"),
        TABLE.replace("<w:b/>", "<w:b w:val=\"bad\"/>"),
        TABLE.replace("<w:b/>", "<w:color w:val=\"invalid\"/>"),
        TABLE.replace("<w:b/>", "<w:rStyle w:val=\"normal\"/>"),
        TABLE.replace("<w:b/>", "<w:tab/>"),
        TABLE.replace("<w:b/>", "<w:sdt/>"),
        TABLE.replace("<w:b/>", "<w:altChunk/>"),
        TABLE.replace("<w:b/>", "<w:drawing/>"),
    ] {
        let mut changed = shell.clone();
        changed.prefix_xml = replacement;
        assert!(validate(&changed).is_err());
        assert!(validate_managed_odtpl_bytes(&writing(&changed)).is_err());
    }
    for mutate in [
        |s: &mut SanitizedDotxShell| s.slot_meta.has_prefix = false,
        |s: &mut SanitizedDotxShell| s.slot_meta.suffix_flow = None,
        |s: &mut SanitizedDotxShell| {
            s.slot_meta.prefix_flow = Some(TemplateSlotFlowMode::IndependentPage)
        },
        |s: &mut SanitizedDotxShell| s.slot_meta.slot_section_index = 1,
    ] {
        let mut changed = shell.clone();
        mutate(&mut changed);
        assert!(validate(&changed).is_err());
        assert!(validate_managed_odtpl_bytes(&writing(&changed)).is_err());
    }
}

pub(super) const PICTURE: &str = concat!(
    r##"<w:pict><v:shape id="Picture 123" o:spid="_x0000_s3141" type="#_x0000_t75" "##,
    r#"style="height:42.50pt;width:90.00pt;rotation:0f;" o:ole="f" filled="f" "#,
    r##"fillcolor="#FFFFFF" stroked="f" o:preferrelative="t" coordsize="21600,21600" coordorigin="0,0">"##,
    r##"<v:fill on="f" color2="#FFFFFF" focus="0%"/>"##,
    r#"<v:imagedata r:id="rId57" gain="65536f" gamma="0" blacklevel="0f" o:title=""/>"#,
    r#"<o:lock v:ext="edit" aspectratio="t" position="f" cropping="f" rotation="f" "#,
    r#"selection="f" grouping="f" text="f"/><w10:wrap type="none"/>"#,
    "<w10:anchorlock/></v:shape></w:pict>"
);

fn picture_source() -> Vec<u8> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let pic = format!("<w:p><w:r>{PICTURE}</w:r></w:p>");
    let mut parts = read_parts(&source(&format!("{pic}{BODY}{TAIL}"))).unwrap();
    let xml = xml(&parts,DOC).unwrap().replace("<w:document ", &format!(r#"<w:document xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:r="{REL_NS}" "#));
    xml_part(&mut parts, DOC, xml.into_bytes());
    let types = format!(
        r#"<Types xmlns="{PKG_CONTENT_TYPES_NS}"><Default Extension="png" ContentType="image/png"/></Types>"#
    );
    xml_part(&mut parts, "[Content_Types].xml", types.into_bytes());
    let links = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}"><Relationship Id="rId57" Type="{REL_NS}/image" Target="media/image1.png"/></Relationships>"#
    );
    xml_part(
        &mut parts,
        "word/_rels/document.xml.rels",
        links.into_bytes(),
    );
    let png=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
    parts.insert(
        "word/media/image1.png".into(),
        (png, zip::CompressionMethod::Stored),
    );
    pack(&parts)
}

#[test]
fn one_fixed_picture_owns_the_same_png_in_the_writing_snapshot() {
    let bytes = picture_source();
    let (shell, _) = native_slot(&bytes, 1, 2).unwrap();
    let reopened = open(&master(&writing(&shell))).unwrap();
    assert!(reopened.shell.prefix_xml.contains(PICTURE));
    let path = "word/media/image1.png";
    assert_eq!(
        reopened.shell.media[path],
        read_parts(&bytes).unwrap()[path].0
    );
    assert_eq!(reopened.shell.media.len(), 1);
    let rels = "word/_rels/document.xml.rels";
    for bad in [
        replace(&bytes, DOC, "urn:schemas-microsoft-com:vml", "urn:fake"),
        replace(&bytes, DOC, "rId57", "rId58"),
        replace(&bytes, DOC, PICTURE, &PICTURE.repeat(2)),
        replace(&bytes, "[Content_Types].xml", "image/png", "image/jpeg"),
        replace(&bytes, rels, "/image\"", "/oleObject\""),
        replace(
            &bytes,
            rels,
            "media/image1.png",
            "media/../media/image1.png",
        ),
    ] {
        assert!(native_slot(&bad, 1, 2).is_err());
    }
    let mut parts = read_parts(&bytes).unwrap();
    parts.get_mut(path).unwrap().0[0] = 0;
    assert!(native_slot(&pack(&parts), 1, 2).is_err());
    let mut stale = shell.clone();
    stale.media.get_mut(path).unwrap()[0] = 0;
    assert!(validate(&stale).is_err());
    assert!(validate_managed_odtpl_bytes(&writing(&stale)).is_err());
    let mut orphan = shell.clone();
    orphan.prefix_xml = TAIL.to_owned();
    assert!(validate(&orphan).is_err());
    assert!(validate_managed_odtpl_bytes(&writing(&orphan)).is_err());
}
