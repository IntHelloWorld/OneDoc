use super::super::{blocks_to_od_xml, od_xml_to_blocks};
use crate::models::DocBlock;
use serde_json::json;

fn wrap() -> String {
    json!({"kind":"wrap","shapes":[{"xEmu":0,"yEmu":-1,"widthEmu":5,"heightEmu":3,"zIndex":4}]})
        .to_string()
}

#[test]
fn artwork_wire_round_trips_and_rejects_invalid_parents_duplicate_and_external_attributes() {
    let attr = format!("artwork='{}'", wrap());
    let xml = format!("<od-doc><p {attr}>Next</p><p {attr}/></od-doc>");
    let (blocks, warnings) = od_xml_to_blocks(&xml).unwrap();
    assert!(warnings.is_empty() && blocks.len() == 2);
    let wire = blocks_to_od_xml(&blocks);
    assert!(wire.contains("artwork=\"{&quot;kind&quot;:&quot;wrap&quot;"));
    assert_eq!(od_xml_to_blocks(&wire).unwrap().0, blocks);
    for inner in [
        format!("<h1 {attr}>Title</h1>"),
        format!("</od-doc><od-doc><p {attr}/>"),
        format!("</od-doc><od-doc><p {attr}>text</p>"),
        format!("<p {attr} {attr}/>"),
        format!("<p {attr} {} />", attr.replace("artwork", "ARTWORK")),
        format!("<table><tr><td><p {attr}/></td></tr></table>"),
        format!(
            "<p {}/>",
            attr.replace("{", r#"{"href":"file:///external.wmf","#)
        ),
        format!("<p {attr}/>").repeat(129),
        "<p artwork='null'/>".into(),
    ] {
        assert!(od_xml_to_blocks(&format!("<od-doc>{inner}</od-doc>")).is_err());
    }
}

#[test]
fn artwork_inline_is_an_independent_paragraph_at_xml_and_document_boundaries() {
    let display = json!({"width":10,"height":10,"unitsPerInch":96,"commands":[{"op":"rectangle","rect":[0,0,10,10]}]});
    let art = json!({"kind":"inline","widthEmu":100,"heightEmu":200,"display":display});
    let p = format!("<p artwork='{art}'/>");
    let doc = format!("<od-doc>{p}</od-doc>");
    let (blocks, _) = od_xml_to_blocks(&doc).unwrap();
    assert_eq!(
        od_xml_to_blocks(&blocks_to_od_xml(&blocks)).unwrap().0,
        blocks
    );
    assert!(od_xml_to_blocks(&doc.replace("/>", ">text</p>")).is_err());
    assert!(od_xml_to_blocks(&format!("<od-doc>{}</od-doc>", p.repeat(9))).is_err());
    for value in [art, serde_json::Value::Null] {
        assert!(serde_json::from_value::<DocBlock>(
            json!({"type":"paragraph","id":"x","runs":[{"text":"no"}],"artwork":value})
        )
        .is_err());
    }
}
