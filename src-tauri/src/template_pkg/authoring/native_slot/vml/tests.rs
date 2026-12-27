use super::*;

use super::super::tests::PICTURE;

fn reject(original: &str, replacement: &str) {
    let bad = PICTURE.replacen(original, replacement, 1);
    assert_ne!(bad, PICTURE);
    assert_eq!(
        picture(&bad).unwrap_err(),
        INVALID,
        "accepted {replacement}"
    );
}

#[test]
fn one_inline_picture_returns_only_the_checked_relationship() {
    assert_eq!(picture(PICTURE).unwrap(), "rId57");
    let localized = PICTURE
        .replace("Picture 123", "图片 987")
        .replace("42.50", "0.01")
        .replace("90.00", "1584.00")
        .replace("rId57", "rId132");
    assert_eq!(picture(&localized).unwrap(), "rId132");
}

#[test]
fn dimensions_are_bounded_literal_point_sizes_with_no_other_directives() {
    for value in [
        "0.00",
        "-1.00",
        "00.50",
        "+1.00",
        "1",
        "1.0",
        "1.001",
        "1e2",
        "NaN",
        "1584.01",
        "10000.00",
        "1.00in;width:2.00",
        "1.00pt;position:absolute;width:1.00",
    ] {
        reject("42.50", value);
        reject("90.00", value);
    }
    reject("rotation:0f;", "rotation:1f;");
    reject("rotation:0f;", "rotation:0f;visibility:hidden;");
    reject("height:", "width:");
    reject("pt;width", "px;width");
    reject("21600,21600", "21600,0");
}

#[test]
fn identity_and_graphics_options_must_match_the_passive_subset() {
    for id in [
        "Picture 0",
        "Picture 2 ",
        "File",
        "_x0000_t75",
        "Picture 01",
    ] {
        reject("Picture 123", id);
    }
    for id in ["_x0000_s1024", "_x0000_i3123", "_x0000_s99999999999"] {
        reject("_x0000_s3141", id);
    }
    for id in [
        "",
        "rid57",
        "rId0",
        "rId01",
        "rId+57",
        "rId&#53;7",
        "file:x",
    ] {
        reject("rId57", id);
    }
    for (before, after) in [
        ("#_x0000_t75", "#_x0000_t74"),
        ("o:ole=\"f\"", "o:ole=\"t\""),
        ("o:ole=\"f\"", ""),
        ("o:ole=\"f\"", "o:ole=\"&#102;\""),
        ("o:preferrelative=\"t\"", "o:preferrelative=\"f\""),
        ("r:id=", "r:link="),
        ("r:id=", "o:relid="),
        ("r:id=", "r:id=\"rId1\" r:id="),
        ("gamma=\"0\"", "gamma=\"1\""),
        ("65536f", "0f"),
        ("blacklevel=\"0f\"", "blacklevel=\"5f\""),
        ("o:title=\"\"", "o:title=\"extra\""),
        ("aspectratio=\"t\"", "aspectratio=\"f\""),
        ("type=\"none\"", "type=\"square\""),
    ] {
        reject(before, after);
    }
}

#[test]
fn no_namespace_overrides_external_references_or_alternate_payloads() {
    for extra in [
        r#"xmlns:v="urn:other""#,
        r#"xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#,
        r#"xmlns="urn:other""#,
        r#"href="https://invalid.example/""#,
        r#"src="file:///other.png""#,
        r#"o:gfxdata="AA==""#,
        r#"o:relid="rId3""#,
        r#"r:embed="rId41""#,
        r#"croptop="25%""#,
    ] {
        reject("<v:shape ", &format!("<v:shape {extra} "));
        reject("<v:imagedata ", &format!("<v:imagedata {extra} "));
    }
    for extra in [
        "<mc:AlternateContent/>",
        "<w:object/>",
        "<o:OLEObject/>",
        "<v:textbox/>",
        "<w10:anchorlock/>",
        "<![CDATA[x]]>",
        "<!-- hidden -->",
        "<?instruction?>",
        "extra",
    ] {
        reject("</v:shape>", &format!("{extra}</v:shape>"));
    }
    reject("<w10:anchorlock/>", "");
    reject(" o:spid=", "o:spid=");
    reject(" gamma=", "gamma=");
    reject("<w10:anchorlock/>", "<w10:wrap type=\"none\"/>");
    reject("w10:wrap", "w:wrap");
    reject("</v:shape>", "</v:fill>");
    reject("</w:pict>", "");
    assert!(picture(&PICTURE.repeat(2)).is_err());
    assert!(picture(&format!("\u{feff}{PICTURE}")).is_err());
    assert!(picture(&format!("<w:r>{PICTURE}</w:r>")).is_err());
    assert!(picture(&format!("<!DOCTYPE w:pict>{PICTURE}")).is_err());
}

const LINE: &str = r#"<w:pict w14:anchorId="2A0C000F"><v:line id="Line 31" o:spid="_x0000_s1632" style="position:absolute;left:0;text-align:left;flip:y;z-index:500" from="2pt,.35pt" to="118.5pt,0.35pt"/></w:pict>"#;

const FOLD_TYPE: &str = concat!(
    r#"<v:shapetype id="_x0000_t65" coordsize="21600,21600" o:spt="65" adj="18900" path="m,l,21600@0,21600,21600@0,21600,xem@0,21600nfl@3@5c@7@9@11@13,21600@0e">"#,
    r#"<v:formulas><v:f eqn="val #0"/><v:f eqn="sum 21600 0 @0"/>"#,
    r#"<v:f eqn="prod @1 8481 32768"/><v:f eqn="sum @2 @0 0"/><v:f eqn="prod @1 1117 32768"/><v:f eqn="sum @4 @0 0"/>"#,
    r#"<v:f eqn="prod @1 11764 32768"/><v:f eqn="sum @6 @0 0"/><v:f eqn="prod @1 6144 32768"/><v:f eqn="sum @8 @0 0"/>"#,
    r#"<v:f eqn="prod @1 20480 32768"/><v:f eqn="sum @10 @0 0"/><v:f eqn="prod @1 6144 32768"/><v:f eqn="sum @12 @0 0"/></v:formulas>"#,
    r#"<v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect" textboxrect="0,0,21600,@13"/>"#,
    r##"<v:handles><v:h position="#0,bottomRight" xrange="10800,21600"/></v:handles><o:complex v:ext="view"/></v:shapetype>"##
);

const IMAGE_TYPE: &str = concat!(
    r#"<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f">"#,
    r#"<v:stroke joinstyle="miter"/><v:formulas><v:f eqn="if lineDrawn pixelLineWidth 0"/><v:f eqn="sum @0 1 0"/>"#,
    r#"<v:f eqn="sum 0 0 @1"/><v:f eqn="prod @2 1 2"/><v:f eqn="prod @3 21600 pixelWidth"/><v:f eqn="prod @3 21600 pixelHeight"/>"#,
    r#"<v:f eqn="sum @0 0 1"/><v:f eqn="prod @6 1 2"/><v:f eqn="prod @7 21600 pixelWidth"/><v:f eqn="sum @8 21600 0"/>"#,
    r#"<v:f eqn="prod @7 21600 pixelHeight"/><v:f eqn="sum @10 21600 0"/></v:formulas>"#,
    r#"<v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/><o:lock v:ext="edit" aspectratio="t"/></v:shapetype>"#
);

fn folded() -> String {
    format!(
        r##"<w:pict w14:anchorId="0F124807">{FOLD_TYPE}<v:shape id="Paper 87" type="#_x0000_t65" o:spid="_x0000_s1629" style="position:absolute;left:0;text-align:left;margin-left:250pt;margin-top:0;width:2in;height:74pt;z-index:2222" o:allowincell="f" filled="f" stroked="f" adj="18000"><w10:wrap type="topAndBottom"/></v:shape></w:pict>"##
    )
}

fn inline_image() -> String {
    format!(
        r##"<w:pict>{IMAGE_TYPE}<v:shape id="Graphic 36" o:spid="_x0000_i1300" type="#_x0000_t75" style="width:81.01pt;height:300pt;mso-position-horizontal-relative:page;mso-position-vertical-relative:page" fillcolor="#dDeEfF"><v:imagedata o:title="" r:id="rId320"/></v:shape></w:pict>"##
    )
}

const FLOATING: &str = concat!(
    r##"<w:pict w14:anchorId="073B01FF"><v:shape id="Graphic 53" o:spid="_x0000_s1249" type="#_x0000_t75" style="position:absolute;left:0;text-align:left;margin-left:8pt;margin-top:6pt;width:100pt;height:150pt;z-index:12" filled="t" fillcolor="black" o:preferrelative="f">"##,
    r#"<v:imagedata r:id="rId28" o:title="Test-2" croptop="420f" cropbottom="200f" grayscale="t" bilevel="t"/><w10:wrap type="topAndBottom"/></v:shape></w:pict>"#
);

fn collect(items: &[&str]) -> Result<Vec<String>, String> {
    let mut inventory = Inventory::default();
    for item in items {
        inventory.accept(item)?;
    }
    inventory.finish()
}

#[test]
fn preset_and_relationship_ownership_follow_both_fixed_edges_in_order() {
    let fold = folded();
    let image = inline_image();
    let later = image
        .replace(IMAGE_TYPE, "")
        .replace("Graphic 36", "Graphic 82")
        .replace("i1300", "i1420")
        .replace("rId320", "rId63")
        .replace(r##" fillcolor="#dDeEfF""##, "");
    let last = fold
        .replace(FOLD_TYPE, "")
        .replace("Paper 87", "Paper 88")
        .replace("s1629", "s1628")
        .replace("0F124807", "0F124808")
        .replace(r#" adj="18000""#, "");
    assert!(collect(&[]).unwrap().is_empty());
    assert!(collect(&[LINE, &fold, &last]).unwrap().is_empty());
    assert_eq!(
        collect(&[&fold, LINE, &image, FLOATING, &last, &later]).unwrap(),
        ["rId320", "rId28", "rId63"]
    );
    assert_eq!(collect(&[PICTURE]).unwrap(), ["rId57"]);
    for invalid in [
        vec![&later as &str],
        vec![&last],
        vec![FLOATING, &image],
        vec![&last, &fold],
        vec![PICTURE, LINE],
        vec![LINE, PICTURE],
        vec![PICTURE, PICTURE],
        vec![&image, &image],
        vec![&image, FLOATING, FLOATING],
    ] {
        assert!(collect(&invalid).is_err());
    }
    for bad in [
        later.replace("<w:pict>", &format!("<w:pict>{IMAGE_TYPE}")),
        later.replace("rId63", "rId320"),
        later.replace("Graphic 82", "graphic 36"),
        later.replace("i1420", "i1300"),
        later.replace("i1420", "s1420"),
        later.replace("Graphic 82", "_x0000_t75"),
    ] {
        assert!(collect(&[&image, &bad]).is_err(), "{bad}");
    }
    assert!(collect(&[LINE, &last.replace("0F124808", "2a0c000f"), &fold]).is_err());
    assert!(collect(&[LINE, &fold.replace("0F124807", "2a0c000f")]).is_err());
}

#[test]
fn exact_preset_definitions_and_shapes_are_closed_under_no_extra_content() {
    let fold = folded();
    let image = inline_image();
    for bad in [
        fold.replace("prod @1 8481 32768", "prod @1 8481 0"),
        fold.replace("xrange=", "href="),
        fold.replace("10800,21600", "10800,21400"),
        fold.replace("18000", "21601"),
        fold.replace("18000", "10799"),
        fold.replace("o:allowincell=\"f\"", "o:allowincell=\"t\""),
        fold.replace("filled=\"f\"", "filled=\"t\""),
        fold.replace("stroked=\"f\"", "stroked=\"t\""),
        fold.replace("topAndBottom", "square"),
        fold.replace(FOLD_TYPE, IMAGE_TYPE),
        image.replace(IMAGE_TYPE, FOLD_TYPE),
        image.replace("pixelWidth", "pixelWidth 0"),
        image.replace("m@4@5l", "m@4@6l"),
        image.replace("v:stroke", "v:fill"),
        image.replace("aspectratio=\"t\"", "aspectratio=\"f\""),
        image.replace("21600,21600", "21600,0"),
        image.replace("r:id=", "o:relid="),
        image.replace("r:id=", r#"r:id="rId30" r:id="#),
        image.replace("r:id=", "r:link="),
        image.replace("rId320", "rId0"),
        image.replace("rId320", "rId-3"),
        image.replace("rId320", "rId&#51;20"),
        image.replace("#_x0000_t75", "file:///other#_x0000_t75"),
        image.replace(" o:spid=", "o:spid="),
        image.replace("o:title=\"\"", "o:title=\"word\""),
        image.replace("</v:shape>", "<v:textbox/></v:shape>"),
        image.replace("</v:shapetype>", "<o:OLEObject/></v:shapetype>"),
        image.replace("<v:shape ", "<v:shape o:ole=\"t\" "),
        image.replace("<v:shapetype ", "<v:shapetype xmlns:v=\"urn:other\" "),
        image.replace("<w:pict>", "<w:pict><!---->"),
        image.replace("<w:pict>", "<w:pict><?instruction?>"),
        image.replace("<v:imagedata ", "<v:imagedata src=\"file:///other\" "),
        image.replace("<v:imagedata ", "<v:imagedata xmlns:r=\"urn:other\" "),
        image.replace("fillcolor=", "href="),
        image.replace("#dDeEfF", "url(x)"),
        image.replace("</w:pict>", "<w:pict/></w:pict>"),
        image.repeat(2),
        format!("<w:pict>{IMAGE_TYPE}</w:pict>"),
        format!("{image} "),
    ] {
        assert!(collect(&[&bad]).is_err(), "{bad}");
    }
}

#[test]
fn anchors_coordinates_and_cropped_images_are_bounded_literals() {
    let image = inline_image();
    assert!(collect(&[&LINE.replace("flip:y;", "")]).is_ok());
    for bad in [
        LINE.replace("2A0C000F", "00000000"),
        LINE.replace("2A0C000F", "0000000G"),
        LINE.replace("w14:anchorId", "wp14:anchorId"),
        LINE.replace("118.5pt", "1584.01pt"),
        LINE.replace("118.5pt", "1pt"),
        LINE.replace("118.5pt", "1.041pt"),
        LINE.replace("118.5pt", "NaNpt"),
        LINE.replace("0.35pt", "0.38pt"),
        LINE.replace("from=", "href="),
        LINE.replace("flip:y", "flip:x"),
        LINE.replace("500", "2147483648"),
        LINE.replace("500", "-1"),
        LINE.replace("500", "0;z-index:23"),
        LINE.replace("500", "0;visibility:hidden"),
        image.replace("81.01pt", "22.1in"),
        image.replace("81.01pt", "0pt"),
        image.replace("81.01pt", "81pt;width:2in"),
        image.replace("300pt", "1e3pt"),
        image.replace("300pt", "-12pt"),
        image.replace("300pt", "1pt;background:url(x)"),
        image.replace("relative:page", "relative:margin"),
        folded().replace("2in", "22in"),
    ] {
        assert!(collect(&[&bad]).is_err(), "{bad}");
    }
    for bad in [
        FLOATING.replace("420f", "65536f"),
        FLOATING.replace("420f", "65336f"),
        FLOATING.replace("420f", "-1f"),
        FLOATING.replace("200f", "200"),
        FLOATING.replace("Test-2", "file:///x"),
        FLOATING.replace("cropbottom", "cropleft"),
        FLOATING.replace("black", "url(x)"),
        FLOATING.replace("grayscale=", "r:embed="),
        FLOATING.replace("v:imagedata ", "v:imagedata o:gfxdata=\"AAAA\" "),
    ] {
        assert!(collect(&[&image, &bad]).is_err(), "{bad}");
    }
}

#[test]
fn inventory_budgets_and_unreferenced_definitions_fail_closed() {
    let mut inventory = Inventory::default();
    let lines: Vec<_> = (1..=MAX_SHAPES)
        .map(|n| {
            LINE.replace("2A0C000F", &format!("{n:08x}"))
                .replace("Line 31", &format!("Line {n}"))
                .replace("s1632", &format!("s{}", n + 1100))
        })
        .collect();
    for line in lines {
        inventory.accept(&line).unwrap();
    }
    assert!(inventory.accept(LINE).is_err());
    assert!(inventory.finish().unwrap().is_empty());
    assert!(Inventory::default()
        .accept(&format!("<w:pict>{}</w:pict>", "a".repeat(MAX_XML)))
        .is_err());
    let orphan = LINE.replace("<v:line ", &format!("{FOLD_TYPE}<v:line "));
    assert!(collect(&[&orphan]).is_err());
}
