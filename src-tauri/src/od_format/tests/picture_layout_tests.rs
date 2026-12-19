use super::super::*;
use super::helpers::{simple_para_doc, write_raw_od_zip, TINY_PNG_B64};
use crate::models::DocBlock;
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use zip::CompressionMethod;

const CANONICAL: &str = r#"<figure data-width-emu="900000" data-height-emu="1200000" data-crop-top="310" data-grayscale="true" data-x-emu="-20" data-y-emu="0" data-relative-x="column" data-relative-y="paragraph" data-wrap="topAndBottom" data-z-index="7" data-allow-overlap="false" data-picture-snap="false" data-anchor-text=" A &amp; B "><img src="assets/sample.png" /></figure>"#;

fn image() -> Value {
    json!({
        "type":"image","id":"fig","src":"assets/sample.png",
        "layout":{
            "widthEmu":900000,"heightEmu":1200000,
            "crop":{"top":310},"grayscale":true,
            "anchor":{"xEmu":-20,"yEmu":0,"horizontal":"column","vertical":"paragraph",
                "wrap":"topAndBottom","zIndex":7,"allowOverlap":false},
            "snapToGrid":false,"text":" A & B "
        }
    })
}

fn parse(body: &str) -> Result<Vec<DocBlock>, String> {
    od_xml_to_blocks(&format!("<od-doc>{body}</od-doc>")).map(|(blocks, _)| blocks)
}

#[test]
fn picture_layout_canonical_wire_keeps_offsets_false_values_and_literal_text() {
    let block = serde_json::from_value::<DocBlock>(image()).unwrap();
    assert_eq!(serde_json::to_value(&block).unwrap(), image());
    assert!(blocks_to_od_xml(&[block]).contains(CANONICAL));
    let parsed = parse(CANONICAL).unwrap();
    assert_eq!(
        serde_json::to_value(&parsed[0]).unwrap()["layout"],
        image()["layout"]
    );
    assert_eq!(
        parse(&CANONICAL.replace("data-width-emu", "DATA-WIDTH-EMU")).unwrap(),
        parsed
    );
    let xml = blocks_to_od_xml(&parsed);
    assert!(xml.contains(CANONICAL), "{xml}");
    assert_eq!(od_xml_to_blocks(&xml).unwrap().0, parsed);
}

#[test]
fn picture_layout_preserves_all_explicit_properties_and_legacy_paths() {
    let exact = r##"<figure data-align="left" data-width-emu="1" data-height-emu="20116800" data-crop-left="0" data-crop-top="1" data-crop-right="65535" data-crop-bottom="65534" data-grayscale="false" data-bilevel="true" data-picture-fill="#aB00FF" data-x-emu="20116800" data-y-emu="-20116800" data-relative-x="margin" data-relative-y="page" data-wrap="none" data-z-index="2147483647" data-allow-overlap="true" data-behind-text="true" data-picture-snap="true" data-paragraph-layout-ref="Body_4-x" data-anchor-text=" &lt; &quot;A&quot; &amp; &apos;B&apos; &gt; "><img src="assets/pic.jpg" alt="photo" /><figcaption> caption </figcaption></figure>"##;
    let inline =
        r#"<figure data-width-emu="2001" data-height-emu="4"><img src="assets/p.png" /></figure>"#;
    let implicit = r#"<figure><img src="assets/p.png" /></figure>"#;
    let legacy = r#"<figure data-width-mm="20.5"><img src="assets/p.png" /></figure>"#;
    let blocks = parse(&[exact, inline, implicit, legacy].concat()).unwrap();
    let values = serde_json::to_value(&blocks).unwrap();
    assert_eq!(values[0]["layout"]["text"], " < \"A\" & 'B' > ");
    assert_eq!(values[0]["layout"]["crop"]["left"], 0);
    assert_eq!(values[1]["layout"], json!({"widthEmu":2001,"heightEmu":4}));
    assert!(values[2].get("layout").is_none());
    assert!(values[3].get("layout").is_none());
    assert_eq!(
        serde_json::from_value::<Vec<DocBlock>>(values).unwrap(),
        blocks
    );
    let xml = blocks_to_od_xml(&blocks);
    for expected in [exact, inline, implicit, legacy] {
        assert!(xml.contains(expected), "{xml}");
    }
    assert_eq!(od_xml_to_blocks(&xml).unwrap().0, blocks);
}

#[test]
fn picture_layout_rejects_untyped_or_ambiguous_json_and_checks_scalar_count() {
    let reject = |value: Value| {
        assert!(
            serde_json::from_value::<DocBlock>(value.clone()).is_err(),
            "{value}"
        )
    };
    for (key, invalid) in [
        ("widthEmu", json!(0)),
        ("heightEmu", json!(20116801)),
        ("heightEmu", json!(-1)),
        ("widthEmu", json!(1.5)),
        ("widthEmu", json!("3")),
        ("grayscale", json!(1)),
        ("crop", json!({})),
        ("crop", json!([1, 2, 3, 4])),
        ("crop", json!({"top":null})),
        ("crop", json!({"left":65536})),
        ("crop", json!({"top":65535,"bottom":1})),
        ("crop", json!({"left":32768,"right":32768})),
        ("crop", json!({"right":0,"raw":0})),
        ("anchor", json!([1, 2, "column", "paragraph", "none", 1])),
        ("anchor", json!({"xEmu":2})),
        ("fill", json!("#fff")),
        ("fill", json!("#fff;color:red")),
        ("fill", json!("#FF000G")),
        ("paragraphLayoutRef", json!("bad/ref")),
        ("paragraphLayoutRef", json!("a".repeat(65))),
        ("text", json!("")),
        ("text", json!("x\ny")),
        ("text", json!("a\tb")),
        ("text", json!("\u{7f}")),
        ("text", json!("\u{2028}")),
        ("text", json!("\u{ffff}")),
        ("text", json!("🚀".repeat(32_769))),
        ("rawXml", json!("<v:shape/>")),
    ] {
        let mut wire = image();
        wire["layout"][key] = invalid;
        reject(wire);
    }
    for (key, invalid) in [
        ("xEmu", json!(-20116801)),
        ("yEmu", json!(20116801)),
        ("zIndex", json!(2147483648u32)),
        ("zIndex", json!(-1)),
        ("horizontal", json!({"column": null})),
        ("horizontal", json!("paragraph")),
        ("vertical", json!("column")),
        ("wrap", json!("square")),
        ("behindText", json!(true)),
        ("allowOverlap", Value::Null),
        ("extra", json!(1)),
    ] {
        let mut wire = image();
        wire["layout"]["anchor"][key] = invalid;
        reject(wire);
    }
    for key in [
        "crop",
        "grayscale",
        "bilevel",
        "fill",
        "anchor",
        "snapToGrid",
        "paragraphLayoutRef",
        "text",
    ] {
        let mut wire = image();
        wire["layout"][key] = Value::Null;
        reject(wire);
    }
    for layout in [
        Value::Null,
        json!([1, 2]),
        json!({"widthEmu":1,"heightEmu":1,"text":"orphan"}),
    ] {
        let mut wire = image();
        wire["layout"] = layout;
        reject(wire);
    }
    for key in ["widthMm", "width_mm"] {
        let mut wire = image();
        wire[key] = json!(50.0);
        reject(wire.clone());
        wire[key] = Value::Null;
        reject(wire.clone());
        wire.as_object_mut().unwrap().remove("layout");
        reject(wire);
    }
    let mut wire = image();
    wire["layout"]["text"] = json!("🚀".repeat(32_768));
    let block = serde_json::from_value::<DocBlock>(wire).unwrap();
    let xml = blocks_to_od_xml(std::slice::from_ref(&block));
    let (parsed, _) = od_xml_to_blocks(&xml).unwrap();
    assert_eq!(
        serde_json::to_value(&parsed[0]).unwrap()["layout"],
        serde_json::to_value(&block).unwrap()["layout"]
    );
}

#[test]
fn picture_layout_requires_a_complete_top_level_figure_and_exact_lexical_values() {
    let extent = r#"data-width-emu="1" data-height-emu="2""#;
    let img = r#"<img src="assets/p.png"/>"#;
    for body in [
        format!("<img {extent} src=\"assets/p.png\"/>"),
        format!("<p><figure {extent}>{img}</figure></p>"),
        format!("</od-doc><od-doc><figure {extent}>{img}</figure>"),
        format!("<p {extent}/>"),
        format!("<figure {extent}/>"),
        format!("<figure {extent}></figure>"),
        format!("<figure {extent}><img/></figure>"),
        format!("<figure {extent}>{img}{img}</figure>"),
        format!("<figure {extent}><p>{img}</p></figure>"),
        format!("<figure {extent}>{img}<figcaption>A</figcaption><figcaption/></figure>"),
        format!("<figure {extent}>{img}lost</figure>"),
        format!("<figure {extent}>{img}<figcaption><i>x</i></figcaption></figure>"),
        format!("<figure {extent}> <img src=\"a\" SRC=\"b\"/> </figure>"),
        format!("<figure {extent}> <img src=\"a\" data-width-mm=\"0\"/> </figure>"),
        format!("<figure {extent} data-align=\"right\" DATA-ALIGN=\"left\">{img}</figure>"),
        format!("<figure {extent} data-width-mm=\"invalid\">{img}</figure>"),
        format!("<figure {extent} DATA-WIDTH-EMU=\"1\">{img}</figure>"),
        format!("<figure {extent} data-anchor-text=\"orphan\">{img}</figure>"),
        format!("<figure {extent} data-behind-text=\"false\">{img}</figure>"),
        format!("<figure {extent} data-picture-fill=\"red\">{img}</figure>"),
        format!("<figure {extent} data-paragraph-layout-ref=\"bad/id\">{img}</figure>"),
        format!("<figure data-height-emu=\"3\">{img}</figure>"),
        format!("<figure data-picture-snap=\"true\">{img}</figure>"),
        format!("<figure data-crop-left=\"0\">{img}</figure>"),
        CANONICAL.replace("data-crop-top", "data-crop-top=\"1\" data-crop-top"),
        CANONICAL.replace("900000", "+5"),
        CANONICAL.replace("900000", "1e3"),
        CANONICAL.replace("900000", "3.0"),
        CANONICAL.replace("900000", " 3"),
        CANONICAL.replace("900000", "-1"),
        CANONICAL.replace("-20", "+20"),
        CANONICAL.replace("true", "TRUE"),
        CANONICAL.replace("false", "0"),
        CANONICAL.replace("310", "65536"),
        CANONICAL.replace(
            "data-grayscale",
            "data-crop-bottom=\"65226\" data-grayscale",
        ),
        CANONICAL.replace("data-grayscale", "data-behind-text=\"true\" data-grayscale"),
        CANONICAL.replace("data-relative-y=\"paragraph\"", ""),
        CANONICAL.replace("column", "pageWidth"),
        CANONICAL.replace("&amp;", "&#x110000;"),
        CANONICAL.replace("&amp;", "&#12a;"),
        CANONICAL.replace("&amp;", "&#10;"),
        CANONICAL.replace("&amp;", "&#xfffe;"),
    ] {
        assert!(parse(&body).is_err(), "{body}");
    }
}

#[test]
fn picture_layout_survives_asset_rewrite_and_repair_never_overwrites_good_bytes() {
    let tmp = TempTestDir::new("picture-layout");
    let path = tmp.path().join("image.od");
    let style = preset_modern_report();
    let mut doc = simple_para_doc("doc", "Document", &style.id, "2026-12-19T00:00:00Z", "");
    let body = CANONICAL
        .replace(
            "assets/sample.png",
            &format!("data:image/png;base64,{TINY_PNG_B64}"),
        )
        .replace("</figure>", "<figcaption>Caption</figcaption></figure>");
    doc.blocks = parse(&body).unwrap();
    write_od_file(&path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let loaded = read_od_file(&path).unwrap();
    assert!(loaded.error.is_none());
    assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    let value = serde_json::to_value(&loaded.document.blocks[0]).unwrap();
    assert_eq!(value["layout"], image()["layout"]);
    assert!(value["src"].as_str().unwrap().starts_with("assets/"));
    assert_eq!(
        extract_od_plain_lines(&path).unwrap(),
        [" A & B ", "Caption"]
    );

    let good = std::fs::read(&path).unwrap();
    for conflict in [true, false] {
        let mut invalid = loaded.document.clone();
        let DocBlock::Image {
            layout: Some(layout),
            width_mm,
            ..
        } = &mut invalid.blocks[0]
        else {
            panic!("expected layout")
        };
        if conflict {
            *width_mm = Some(4.0);
        } else {
            layout.height_emu = 0;
        }
        assert!(serde_json::to_value(&invalid).is_err());
        assert!(write_od_file(&path, &invalid, &style, &BTreeMap::new(), None).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), good);
    }
    let repair = tmp.path().join("repair.od");
    let malformed = format!("<od-doc>{}</od-doc>", CANONICAL.replace("900000", "0"));
    write_raw_od_zip(
        &repair,
        CompressionMethod::Stored,
        &[
            (
                "manifest.json",
                &serde_json::to_vec(&loaded.manifest).unwrap(),
            ),
            ("style.json", &serde_json::to_vec(&style).unwrap()),
            ("doc.xml", malformed.as_bytes()),
        ],
    );
    let broken = read_od_file(&repair).unwrap();
    assert!(broken.error.is_some());
    assert!(broken.document.blocks.is_empty());
    assert_eq!(broken.doc_xml, malformed);
}

#[test]
fn picture_layout_vml_choice_round_trips_and_rejects_unsupported_wrapping() {
    let xml = CANONICAL.replace(
        "data-picture-snap=\"false\"",
        r#"data-picture-snap="false" data-legacy-vml="true""#,
    );
    let blocks = parse(&xml).unwrap();
    assert!(blocks_to_od_xml(&blocks).contains(&xml));
    assert!(parse(&xml.replace("topAndBottom", "none")).is_err());
    assert!(parse(&xml.replace("column", "page")).is_err());
}
