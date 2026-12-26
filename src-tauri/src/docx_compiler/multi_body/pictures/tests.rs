use super::*;
use serde_json::json;
use std::io::Write;
use zip::{write::SimpleFileOptions, ZipWriter};

const INLINE: &str = r#"<w:p><w:r><w:drawing><wp:inline><a:blip r:embed="chart"/></wp:inline></w:drawing></w:r></w:p>"#;
const VML: &str = r#"<w:p><w:r><w:pict><v:shape style="position:absolute;margin-left:1pt;margin-top:-2pt;width:4pt;height:2pt;z-index:3"><v:imagedata r:id="logo"/><w10:wrap type="topAndBottom"/></v:shape></w:pict></w:r></w:p>"#;

#[test]
fn relationship_attribute_and_anchor_must_belong_to_the_expected_picture_kind() {
    let layout: PictureLayout = serde_json::from_value(json!({
        "widthEmu":50800, "heightEmu":25400, "legacyVml":true,
        "anchor":{"xEmu":12700,"yEmu":-25400,"horizontal":"column","vertical":"paragraph",
                  "wrap":"topAndBottom","zIndex":3}
    }))
    .unwrap();
    assert_eq!(picture_id(VML, Some(&layout)).unwrap(), "logo");
    assert_eq!(picture_id(INLINE, None).unwrap(), "chart");
    assert!(picture_id(INLINE, Some(&layout)).is_err());
    assert!(picture_id(VML, None).is_err());
    assert!(picture_id(&INLINE.replace("r:embed", "r:id"), None).is_err());
    for damaged in [
        VML.replace("r:id", "r:embed"),
        VML.replace("position:absolute;", ""),
        VML.replace("margin-left:1pt", "margin-left:2pt"),
        VML.replace("z-index:3", "z-index:4"),
        VML.replace(r#"<w10:wrap type="topAndBottom"/>"#, ""),
        VML.replace("topAndBottom", "none"),
        VML.replace("v:imagedata", "v:shapetype"),
    ] {
        assert!(picture_id(&damaged, Some(&layout)).is_err(), "{damaged}");
    }
}

fn verify(rels: &str) -> Result<(), String> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    archive
        .start_file("word/_rels/document.xml.rels", options)
        .unwrap();
    write!(archive, "<Relationships>{rels}</Relationships>").unwrap();
    for (name, bytes) in [("chart", "expected"), ("logo", "wrong raster")] {
        archive
            .start_file(format!("word/media/{name}.png"), options)
            .unwrap();
        archive.write_all(bytes.as_bytes()).unwrap();
    }
    let archive = archive.finish().unwrap().into_inner();
    let assets = HashMap::from([("assets/chart.png".into(), b"expected".to_vec())]);
    let mut links = PictureLinks::new(&assets);
    links.record(INLINE, None, "assets/chart.png")?;
    links.verify(ZipArchive::new(Cursor::new(archive.as_slice())).unwrap())
}

#[test]
fn the_packaged_relation_must_be_unique_internal_and_point_to_the_correct_bytes() {
    let link = format!(r#"<Relationship Id="chart" Type="{REL_IMAGE}" Target="media/chart.png"/>"#);
    verify(&link).unwrap();
    for broken in [
        String::new(),
        link.repeat(2),
        link.replace("chart.png", "logo.png"),
        link.replace("chart.png", "missing.png"),
        link.replace("media/", "../"),
        link.replace("Target=", r#"TargetMode="External" Target="#),
        link.replace(REL_IMAGE, "other"),
    ] {
        assert!(verify(&broken).is_err(), "{broken}");
    }
}
