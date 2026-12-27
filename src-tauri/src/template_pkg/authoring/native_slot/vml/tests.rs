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
