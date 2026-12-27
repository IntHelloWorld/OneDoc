use super::*;

#[test]
fn reject_active_relationships_fields_and_automatic_refresh() {
    for xml in [
        r#"<Relationship Type="image" Target="https://example.org/" TargetMode="External"/>"#,
        r#"<Relationship Type="image" Target="https://example.org/"/>"#,
        r#"<Relationship Type="attachedTemplate" Target="file://remote/template.dotx" TargetMode="External"/>"#,
        r#"<w:fldSimple w:instr="D&#x44;E"/>"#,
        r#"<w:p><w:instrText>INCLUD</w:instrText><w:instrText>ETEXT</w:instrText></w:p>"#,
        r#"<w:instrText><![CDATA[DATABASE]]></w:instrText>"#,
        r#"<w:updateFields w:val="true"/>"#,
        r#"<w:mailMerge/>"#,
        r#"<o:OLEObject Type="Link"/>"#,
        r#"<!DOCTYPE doc><doc/>"#,
    ] {
        assert!(inspect_xml(xml, false).is_err(), "{xml}");
    }
    inspect_xml(
        r#"<w:p><w:instrText>TIME</w:instrText><w:t>DDE</w:t></w:p>"#,
        false,
    )
    .unwrap();
    inspect_xml(
        r#"<Relationship Type="attachedTemplate" Target="Normal" TargetMode="External"/>"#,
        false,
    )
    .unwrap();
}

#[test]
fn source_selection_refuses_embedded_payloads_before_word() {
    for xml in [
        r#"<o:OLEObject Type="Embed"/>"#,
        r#"<w:object/>"#,
        r#"<Relationship Type="http://example.org/oleObject" Target="item.bin"/>"#,
    ] {
        assert!(inspect_xml(xml, true).is_err());
    }
}
