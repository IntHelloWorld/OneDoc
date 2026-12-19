use super::slot_assembly_tests::{make_doc, read_docx_part};
use crate::docx_compiler::compile_docx_with_ledger;
use crate::models::DocBlock;
use crate::style_store::presets::preset_modern_report;
use serde_json::json;
use std::io::{Cursor, Read};
use zip::ZipArchive;

fn artwork_blocks() -> Vec<DocBlock> {
    serde_json::from_value(json!([
        {"type":"paragraph","id":"line","runs":[],"align":"right","artwork":{
            "kind":"inline","widthEmu":1270000,"heightEmu":381000,
            "display":{"width":100,"height":30,"unitsPerInch":96,"commands":[
                {"op":"rectangle","rect":[1,1,99,29]}
            ]}
        }},
        {"type":"paragraph","id":"wrap","runs":[{"text":"Moved label"}],"artwork":{
            "kind":"wrap","shapes":[
                {"xEmu":-25400,"yEmu":6350,"widthEmu":127000,"heightEmu":254000,"zIndex":30},
                {"xEmu":0,"yEmu":12700,"widthEmu":381000,"heightEmu":254000,"zIndex":20}
            ]
        }}
    ]))
    .unwrap()
}

#[test]
fn artwork_exports_new_media_and_nonprinting_anchors_as_two_ledger_elements() {
    let style = preset_modern_report();
    let doc = make_doc(&style, artwork_blocks());
    let (out, ledger) = compile_docx_with_ledger(&doc, &style, None, None).unwrap();
    assert_eq!(ledger.spans[0].elem_range, 0..1);
    assert_eq!(ledger.spans[1].elem_range, 1..2);
    let xml = read_docx_part(&out, "word/document.xml");
    assert_eq!(xml.matches("<w:pict ").count(), 3);
    assert_eq!(xml.matches("<w10:wrap").count(), 2);
    assert!(xml.contains(r#"<w:jc w:val="right""#));
    assert!(xml.contains("width:100pt;height:30pt"));
    assert!(xml.contains("margin-left:-2pt;margin-top:0.5pt"));
    assert!(xml.contains("margin-left:0pt;margin-top:1pt"));
    assert_eq!(
        xml.matches(r#"o:allowincell="f" filled="f" stroked="f""#)
            .count(),
        2
    );
    assert!(xml.rfind("</w:pict>").unwrap() < xml.find("Moved label").unwrap());
    assert!(!xml.contains("w:object") && !xml.contains("oleObject"));
    assert!(read_docx_part(&out, "[Content_Types].xml").contains("image/x-wmf"));
    let rels = read_docx_part(&out, "word/_rels/document.xml.rels");
    assert!(rels.contains(".wmf") && !rels.contains("TargetMode=\"External\""));
    let mut zip = ZipArchive::new(Cursor::new(out)).unwrap();
    assert!(!zip.file_names().any(|n| n.contains("embeddings")));
    let name = zip
        .file_names()
        .find(|n| n.ends_with(".wmf"))
        .unwrap()
        .to_owned();
    let mut bytes = vec![];
    zip.by_name(&name).unwrap().read_to_end(&mut bytes).unwrap();
    assert_eq!(&bytes[..4], &[0xd7, 0xcd, 0xc6, 0x9a]);
    assert_eq!(&bytes[bytes.len() - 6..], &[3, 0, 0, 0, 0, 0]);
}
