use super::helpers::{read_zip_string, write_test_dotx};
use super::slot_assembly_tests::{
    assert_valid_opc_package, build_content_types_xml, make_doc, minimal_numbering_xml,
    minimal_root_rels_xml, minimal_settings_xml, minimal_styles_xml, para_block, wrap_document_xml,
};
use crate::docx_compiler::compile_docx_bytes_with_native_shell;
use crate::docx_inspector::import_or_refresh_dotx_package;
use crate::ooxml::spec::{
    A_NS, CT_HEADER, PKG_RELS_NS, REL_HEADER, REL_IMAGE, REL_NUMBERING, REL_SETTINGS, REL_STYLES,
    R_NS, WP_NS, W_NS,
};
use crate::style_store::presets::preset_gov_gbt9704;
use std::io::{Cursor, Read};
use zip::ZipArchive;

fn drawing(id: &str, doc_pr: u32) -> String {
    format!(
        r#"<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><wp:docPr id="{doc_pr}" name="Artwork"/><a:graphic><a:graphicData><a:blip r:embed="{id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#
    )
}

#[test]
fn retained_emf_and_wmf_keep_their_placement_types_and_bytes_in_two_exports() {
    // Simple EMF rectangle and a standard WMF line with an explicit window.
    let emf: Vec<_> = [
        1u32, 88, 0, 0, 99, 49, 0, 0, 1000, 500, 0x464d4520, 0x10000, 132, 3, 1, 0, 0, 0, 800, 600,
        320, 240, 43, 24, 0, 0, 99, 49, 14, 20, 0, 16, 20,
    ]
    .into_iter()
    .flat_map(u32::to_le_bytes)
    .collect();
    let wmf: Vec<_> = [
        1u16, 9, 0x300, 27, 0, 0, 5, 0, 0, 5, 0, 0x020c, 50, 100, 5, 0, 0x0214, 0, 0, 5, 0, 0x0213,
        49, 99, 3, 0, 0,
    ]
    .into_iter()
    .flat_map(u16::to_le_bytes)
    .collect();
    let body = wrap_document_xml(&format!(
        r#"{}<w:p><w:r><w:t>{{{{body}}}}</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="hdr"/></w:sectPr>"#,
        drawing("fixed", 1)
    ));
    let hdr = format!(
        r#"<w:hdr xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:wp="{WP_NS}" xmlns:a="{A_NS}">{}</w:hdr>"#,
        drawing("logo", 2)
    );
    let rels = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}">
        <Relationship Id="styles" Type="{REL_STYLES}" Target="styles.xml"/>
        <Relationship Id="settings" Type="{REL_SETTINGS}" Target="settings.xml"/>
        <Relationship Id="numbering" Type="{REL_NUMBERING}" Target="numbering.xml"/>
        <Relationship Id="hdr" Type="{REL_HEADER}" Target="header1.xml"/>
        <Relationship Id="fixed" Type="{REL_IMAGE}" Target="media/fixed.emf"/>
    </Relationships>"#
    );
    let hdr_rels = format!(
        r#"<Relationships xmlns="{PKG_RELS_NS}"><Relationship Id="logo" Type="{REL_IMAGE}" Target="media/logo.wmf"/></Relationships>"#
    );
    let types = build_content_types_xml(
        &[
            ("/word/header1.xml", CT_HEADER),
            ("/word/media/fixed.emf", "image/x-emf"),
            ("/word/media/logo.wmf", "image/x-wmf"),
        ],
        false,
        false,
    );
    let package = write_test_dotx(&[
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", minimal_root_rels_xml(false).as_bytes()),
        ("word/document.xml", body.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/header1.xml", hdr.as_bytes()),
        ("word/_rels/header1.xml.rels", hdr_rels.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", minimal_settings_xml()),
        ("word/numbering.xml", minimal_numbering_xml()),
        ("word/media/fixed.emf", &emf),
        ("word/media/logo.wmf", &wmf),
    ]);
    let style = preset_gov_gbt9704();
    let (saved, _) =
        import_or_refresh_dotx_package(&package, &style, "fixed-art", None, None, None).unwrap();
    for content in ["First document", "Independent document"] {
        let doc = make_doc(&style, vec![para_block("p", content)]);
        let output =
            compile_docx_bytes_with_native_shell(&doc, &style, &saved, None, None, None).unwrap();
        assert_valid_opc_package(&output);
        let mut zip = ZipArchive::new(Cursor::new(output)).unwrap();
        let ct = read_zip_string(&mut zip, "[Content_Types].xml");
        assert!(read_zip_string(&mut zip, "word/document.xml").contains(content));
        for (part, id, ext, expected) in [
            ("document", "fixed", "emf", &emf),
            ("header1", "logo", "wmf", &wmf),
        ] {
            assert!(ct.contains(&format!(r#"Extension="{ext}" ContentType="image/x-{ext}""#)));
            let xml = read_zip_string(&mut zip, &format!("word/{part}.xml"));
            assert!(xml.contains(r#"cx="952500" cy="476250""#));
            assert!(xml.contains(&format!(r#"r:embed="{id}""#)));
            let rels = read_zip_string(&mut zip, &format!("word/_rels/{part}.xml.rels"));
            assert!(rels.contains(&format!(
                r#"Id="{id}" Type="{REL_IMAGE}" Target="media/{id}.{ext}""#
            )));
            let mut actual = Vec::new();
            zip.by_name(&format!("word/media/{id}.{ext}"))
                .unwrap()
                .read_to_end(&mut actual)
                .unwrap();
            assert_eq!(&actual, expected);
        }
    }
}
