use super::overrides::{decode_json_pointer, is_known_optional_style_pointer};
use super::presets::preset_gov_gbt9704;
use super::*;
use crate::models::{StyleProfile, TextStyleSpec};
use std::collections::BTreeMap;

#[test]
fn test_sha256_fips_180_4_vectors() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    // 56-byte boundary message (forces extra padding block)
    let msg56 = [b'a'; 56];
    assert_eq!(
        sha256_hex(&msg56),
        "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"
    );
}

#[test]
fn test_validate_style_id_and_builtin_guards() {
    assert!(validate_style_id("custom-alpha_01").is_ok());
    assert!(validate_style_id("gov-gbt9704").is_ok());

    assert!(validate_style_id("").is_err());
    assert!(validate_style_id(&"a".repeat(129)).is_err());
    assert!(validate_style_id("../escape").is_err());
    assert!(validate_style_id("a/b").is_err());
    assert!(validate_style_id("a\\b").is_err());
    assert!(validate_style_id("a\0b").is_err());
    assert!(validate_style_id("bad.id").is_err());
    assert!(validate_style_id("CON").is_err());
    assert!(validate_style_id("nul").is_err());

    for builtin in BUILTIN_STYLE_IDS {
        assert!(is_builtin_style_id(builtin), "expected builtin: {builtin}");
    }
    assert!(!is_builtin_style_id("tpl-12345678"));
    assert!(!is_builtin_style_id("custom-alpha"));
}

#[test]
fn test_apply_style_overrides_pointer_optional_orphan_and_geometry_validation() {
    let base = preset_gov_gbt9704();
    let mut overrides = BTreeMap::new();
    overrides.insert(
        "/headerFooter/headerText".to_string(),
        serde_json::json!("自定义项目页眉"),
    );
    overrides.insert(
        "/headerFooter/showHeader".to_string(),
        serde_json::json!(true),
    );
    // Optional field omitted from base JSON must succeed (not treated as orphan!)
    overrides.insert(
        "/headerFooter/differentFirstPage".to_string(),
        serde_json::json!(true),
    );
    overrides.insert(
        "/typography/h1/keepWithNext".to_string(),
        serde_json::json!(true),
    );
    overrides.insert(
        "/numbering/schemeId".to_string(),
        serde_json::json!("academic"),
    );
    overrides.insert(
        "/numbering/unnumberedTitles".to_string(),
        serde_json::json!(["摘要", "参考文献"]),
    );
    // Orphan pointer must warn instead of crashing
    overrides.insert(
        "/legacyRemovedSection/foo".to_string(),
        serde_json::json!(123),
    );
    overrides.insert(
        "/page/nonExistentField".to_string(),
        serde_json::json!("bar"),
    );

    let (effective, warnings) =
        apply_style_overrides(&base, &overrides).expect("valid overrides should succeed");
    assert_eq!(effective.header_footer.header_text, "自定义项目页眉");
    assert!(effective.header_footer.show_header);
    assert_eq!(effective.header_footer.different_first_page, Some(true));
    assert_eq!(effective.typography.h1.keep_with_next, Some(true));
    assert_eq!(effective.numbering.scheme_id.as_deref(), Some("academic"));
    assert_eq!(
        effective.numbering.unnumbered_titles.as_deref(),
        Some(&["摘要".to_string(), "参考文献".to_string()][..])
    );
    assert_eq!(warnings.len(), 2);

    // Invalid printable width (marginLeft + marginRight >= widthMm) must fail!
    let mut bad_width = BTreeMap::new();
    bad_width.insert("/page/marginLeftMm".to_string(), serde_json::json!(120.0));
    bad_width.insert("/page/marginRightMm".to_string(), serde_json::json!(100.0));
    assert!(apply_style_overrides(&base, &bad_width).is_err());

    // Invalid printable height
    let mut bad_height = BTreeMap::new();
    bad_height.insert("/page/marginTopMm".to_string(), serde_json::json!(200.0));
    bad_height.insert("/page/marginBottomMm".to_string(), serde_json::json!(100.0));
    assert!(apply_style_overrides(&base, &bad_height).is_err());

    // Invalid font size <= 0
    let mut bad_font = BTreeMap::new();
    bad_font.insert(
        "/typography/body/sizePt".to_string(),
        serde_json::json!(0.0),
    );
    assert!(apply_style_overrides(&base, &bad_font).is_err());

    // Style fingerprint stability
    let h1 = compute_style_hash(&base);
    let h2 = compute_style_hash(&base);
    let h3 = compute_style_hash(&effective);
    assert_eq!(h1.len(), 64);
    assert_eq!(h1, h2);
    assert_ne!(h1, h3);

    // RFC 6901 JSON Pointer unescaping (~1 -> /, ~0 -> ~, so ~01 -> ~1 not /)
    let tokens = decode_json_pointer("/a~1b/c~0d/~01").expect("rfc6901 decode failed");
    assert_eq!(tokens, vec!["a/b", "c~d", "~1"]);
    assert!(decode_json_pointer("").is_err());
    assert!(decode_json_pointer("noLeadingSlash").is_err());
    assert!(decode_json_pointer("/bad~2escape").is_err());

    // Canonical JSON emits integral floats identically to JS JSON.stringify (210.0 -> 210)
    let canon = canonical_json_string(&serde_json::json!({
        "z": 210.0,
        "a": 25.4,
        "negZero": -0.0
    }));
    assert_eq!(canon, r#"{"a":25.4,"negZero":0,"z":210}"#);
}

#[test]
fn test_compute_style_hash_cross_language_golden_vectors() {
    // Golden Vector 1: integer floats (210.0, 297.0, 12.0, 0.0), fractional floats (25.4, 1.25),
    // schemaVersion = Some(1), all Option::None fields omitted.
    let gv1_json = r##"{
        "id": "golden-v1",
        "name": "Golden Style V1",
        "description": "Cross-runtime hash test",
        "category": "report",
        "schemaVersion": 1,
        "page": {
            "size": "A4",
            "widthMm": 210.0,
            "heightMm": 297.0,
            "marginTopMm": 25.4,
            "marginBottomMm": 25.4,
            "marginLeftMm": 28.0,
            "marginRightMm": 28.0
        },
        "headerFooter": {
            "showHeader": true,
            "headerText": "OneDoc",
            "headerBorderBottom": true,
            "showFooter": true,
            "footerText": "",
            "showPageNumber": true,
            "pageNumberFormat": "of_total",
            "pageNumberAlign": "right"
        },
        "colors": {
            "primary": "#1D4ED8",
            "accent": "#2563EB",
            "text": "#1E293B",
            "muted": "#64748B",
            "border": "#CBD5E1",
            "tableHeaderBg": "#1E3A8A",
            "tableZebraBg": "#F8FAFC",
            "calloutBg": "#EFF6FF"
        },
        "typography": {
            "title": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":22.0,"bold":true,"italic":false,"color":"#0F172A","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":0.0,"spaceAfterPt":8.0,"firstLineIndentChars":0.0},
            "subtitle": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":false,"italic":false,"color":"#475569","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.4,"spaceBeforePt":0.0,"spaceAfterPt":16.0,"firstLineIndentChars":0.0},
            "h1": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":16.0,"bold":true,"italic":false,"color":"#1E3A8A","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":16.0,"spaceAfterPt":6.0,"firstLineIndentChars":0.0},
            "h2": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":14.0,"bold":true,"italic":false,"color":"#1E293B","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":12.0,"spaceAfterPt":4.0,"firstLineIndentChars":0.0},
            "h3": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":true,"italic":false,"color":"#334155","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":8.0,"spaceAfterPt":3.0,"firstLineIndentChars":0.0},
            "h4": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.5,"bold":true,"italic":false,"color":"#475569","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.35,"spaceBeforePt":6.0,"spaceAfterPt":2.0,"firstLineIndentChars":0.0},
            "body": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":12.0,"bold":false,"italic":false,"color":"#1E293B","align":"justify","lineSpacingRule":"multiple","lineSpacingValue":1.5,"spaceBeforePt":0.0,"spaceAfterPt":6.0,"firstLineIndentChars":0.0},
            "quote": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.0,"bold":false,"italic":false,"color":"#334155","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.45,"spaceBeforePt":4.0,"spaceAfterPt":8.0,"firstLineIndentChars":0.0},
            "caption": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":9.5,"bold":true,"italic":false,"color":"#475569","align":"center","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":8.0,"spaceAfterPt":4.0,"firstLineIndentChars":0.0},
            "tableHeader": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":10.0,"bold":true,"italic":false,"color":"#FFFFFF","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.2,"spaceBeforePt":0.0,"spaceAfterPt":0.0,"firstLineIndentChars":0.0},
            "tableCell": {"fontZh":"微软雅黑","fontEn":"Calibri","sizePt":9.5,"bold":false,"italic":false,"color":"#1E293B","align":"left","lineSpacingRule":"multiple","lineSpacingValue":1.25,"spaceBeforePt":0.0,"spaceAfterPt":0.0,"firstLineIndentChars":0.0}
        },
        "numbering": {
            "enabled": false,
            "h1Pattern": "{n1}. ",
            "h2Pattern": "{n1}.{n2} ",
            "h3Pattern": "{n1}.{n2}.{n3} ",
            "h4Pattern": "{n1}.{n2}.{n3}.{n4} "
        },
        "table": {
            "style": "zebra",
            "borderColor": "#CBD5E1",
            "headerBg": "#1E3A8A",
            "headerTextColor": "#FFFFFF",
            "zebraBg": "#F8FAFC",
            "repeatHeader": true,
            "cellPaddingPt": 4.5
        }
    }"##;
    let gv1: StyleProfile = serde_json::from_str(gv1_json).unwrap();
    let gv1_canon = canonical_json_string(&serde_json::to_value(&gv1).unwrap());
    let gv1_hash = compute_style_hash(&gv1);
    assert!(!gv1_canon.contains("210.0"));
    assert!(gv1_canon.contains("\"widthMm\":210"));
    assert!(gv1_canon.contains("\"marginTopMm\":25.4"));
    assert!(!gv1_canon.contains("differentFirstPage"));
    assert!(!gv1_canon.contains("backgroundColor"));

    // Golden Vector 2: schemaVersion = None (omitted), mixed explicit optional fields (true/false/string)
    // + exact line spacing + Chinese numerals pattern
    let mut gv2 = gv1.clone();
    gv2.id = "golden-v2".to_string();
    gv2.name = "公文黄金样张".to_string();
    gv2.schema_version = None;
    gv2.header_footer.different_first_page = Some(true);
    gv2.header_footer.first_page_header_text = Some("首页页眉".to_string());
    gv2.typography.h1.keep_with_next = Some(true);
    gv2.typography.h1.border_bottom = Some(false);
    gv2.typography.quote.background_color = Some("#EFF6FF".to_string());
    gv2.numbering.enabled = true;
    gv2.numbering.h1_pattern = "{zh1}、".to_string();
    let gv2_canon = canonical_json_string(&serde_json::to_value(&gv2).unwrap());
    let gv2_hash = compute_style_hash(&gv2);
    assert!(!gv2_canon.contains("schemaVersion"));
    assert!(gv2_canon.contains("\"differentFirstPage\":true"));
    assert!(gv2_canon.contains("\"borderBottom\":false"));
    assert!(gv2_canon.contains("\"backgroundColor\":\"#EFF6FF\""));

    assert_eq!(
        gv1_hash,
        "9952696f16c8546163aad0d05b271fe0bb85553d08e35b3a332e62c3881a7db8"
    );
    assert_eq!(
        gv2_hash,
        "b8b121cb3d8d5bb8ac921b4177368c68beb65ce915be3a1302d445455871a24f"
    );
    assert_ne!(gv1_hash, gv2_hash);
}

#[test]
fn test_g6_optional_style_pointer_allowlist_covers_all_profile_optional_fields() {
    fn set_text_spec_options(spec: &mut TextStyleSpec, populate: bool) {
        if populate {
            spec.keep_with_next = Some(true);
            spec.border_bottom = Some(true);
            spec.background_color = Some("#EFF6FF".to_string());
        } else {
            spec.keep_with_next = None;
            spec.border_bottom = None;
            spec.background_color = None;
        }
    }

    fn build_profile(populate_optional: bool) -> StyleProfile {
        let mut p = preset_gov_gbt9704();
        if populate_optional {
            p.schema_version = Some(1);
            p.heading_layouts = Some(Vec::new());
            p.table_layouts = Some(vec![crate::models::TableLayout {
                id: "narrow".into(),
                name: "Narrow".into(),
                width_twips: Some(1000),
                ..Default::default()
            }]);
            p.paragraph_layouts = Some(vec![crate::models::ParagraphLayout {
                id: "body".into(),
                name: "Body".into(),
                before_twips: Some(0),
                ..Default::default()
            }]);
            p.page.doc_grid_type = Some("lines".to_string());
            p.page.doc_grid_line_pitch_pt = Some(15.6);
            p.page.doc_grid_char_space_pt = Some(0.0);
            p.page.header_distance_mm = Some(15.0);
            p.page.footer_distance_mm = Some(17.5);
            p.page.gutter_mm = Some(0.0);
            p.header_footer.different_first_page = Some(true);
            p.header_footer.different_odd_even = Some(true);
            p.header_footer.even_header_text = Some("偶数页眉".to_string());
            p.header_footer.even_footer_align = Some("left".to_string());
            p.header_footer.even_page_number_align = Some("left".to_string());
            p.header_footer.first_page_header_text = Some("首页页眉".to_string());
            p.header_footer.first_page_footer_text = Some("首页页脚".to_string());
            p.header_footer.page_number_size_pt = Some(14.0);
            p.header_footer.page_number_font = Some("宋体".to_string());
            p.numbering.scheme_id = Some("gov".to_string());
            p.numbering.suffix = Some("none".to_string());
            p.numbering.unnumbered_titles = Some(vec!["摘要".to_string(), "参考文献".to_string()]);
            p.numbering.export_mode = Some("text".to_string());
        } else {
            p.schema_version = None;
            p.heading_layouts = None;
            p.table_layouts = None;
            p.paragraph_layouts = None;
            p.page.doc_grid_type = None;
            p.page.doc_grid_line_pitch_pt = None;
            p.page.doc_grid_char_space_pt = None;
            p.page.header_distance_mm = None;
            p.page.footer_distance_mm = None;
            p.page.gutter_mm = None;
            p.header_footer.different_first_page = None;
            p.header_footer.different_odd_even = None;
            p.header_footer.even_header_text = None;
            p.header_footer.even_footer_align = None;
            p.header_footer.even_page_number_align = None;
            p.header_footer.first_page_header_text = None;
            p.header_footer.first_page_footer_text = None;
            p.header_footer.page_number_size_pt = None;
            p.header_footer.page_number_font = None;
            p.numbering.scheme_id = None;
            p.numbering.suffix = None;
            p.numbering.unnumbered_titles = None;
            p.numbering.export_mode = None;
        }
        for spec in [
            &mut p.typography.title,
            &mut p.typography.subtitle,
            &mut p.typography.h1,
            &mut p.typography.h2,
            &mut p.typography.h3,
            &mut p.typography.h4,
            &mut p.typography.body,
            &mut p.typography.quote,
            &mut p.typography.caption,
            &mut p.typography.table_header,
            &mut p.typography.table_cell,
        ] {
            set_text_spec_options(spec, populate_optional);
        }
        p
    }

    fn escape_pointer_token(seg: &str) -> String {
        seg.replace('~', "~0").replace('/', "~1")
    }

    fn collect_optional_diff_pointers(
        some_val: &serde_json::Value,
        none_val: &serde_json::Value,
        prefix: &str,
        out: &mut BTreeMap<String, serde_json::Value>,
    ) {
        if let (Some(some_obj), Some(none_obj)) = (some_val.as_object(), none_val.as_object()) {
            for (k, sv) in some_obj {
                let ptr = format!("{prefix}/{}", escape_pointer_token(k));
                match none_obj.get(k) {
                    None => {
                        out.insert(ptr, sv.clone());
                    }
                    Some(nv) => {
                        collect_optional_diff_pointers(sv, nv, &ptr, out);
                    }
                }
            }
        }
    }

    let all_none = build_profile(false);
    let all_some = build_profile(true);

    let none_json = serde_json::to_value(&all_none).unwrap();
    let some_json = serde_json::to_value(&all_some).unwrap();

    let mut diff_pointers = BTreeMap::new();
    collect_optional_diff_pointers(&some_json, &none_json, "", &mut diff_pointers);

    // Four root fields, 6 page, 9 header/footer, 4 numbering and 33 typography pointers.
    assert_eq!(
        diff_pointers.len(),
        56,
        "unexpected count of optional StyleProfile pointers: {:?}",
        diff_pointers.keys().collect::<Vec<_>>()
    );

    for ptr in diff_pointers.keys() {
        let tokens = decode_json_pointer(ptr).expect("valid RFC 6901 pointer");
        assert!(
            is_known_optional_style_pointer(&tokens),
            "is_known_optional_style_pointer is missing optional StyleProfile field: {ptr}"
        );
    }

    // Applying all optional overrides onto all_none must succeed with ZERO warnings
    // and produce the exact same canonical hash as all_some!
    let (effective, warnings) = apply_style_overrides(&all_none, &diff_pointers)
        .expect("applying all known optional pointers must succeed");
    assert!(
        warnings.is_empty(),
        "known optional pointers must emit zero warnings, got: {warnings:?}"
    );
    assert_eq!(
        compute_style_hash(&effective),
        compute_style_hash(&all_some)
    );

    // Explicit null on a known optional pointer is accepted cleanly without warning and remains None
    let mut null_override = BTreeMap::new();
    null_override.insert(
        "/headerFooter/differentFirstPage".to_string(),
        serde_json::Value::Null,
    );
    let (after_null, null_warnings) =
        apply_style_overrides(&all_none, &null_override).expect("null optional override");
    assert!(null_warnings.is_empty());
    assert_eq!(after_null.header_footer.different_first_page, None);

    // Unknown pointer must NOT be allowlisted and must emit an orphan warning
    let unknown_tokens = decode_json_pointer("/headerFooter/nonExistentOptional").unwrap();
    assert!(!is_known_optional_style_pointer(&unknown_tokens));
}

#[test]
fn test_doc_grid_margin_and_footer_optional_validation_and_hash() {
    use crate::style_store::presets::preset_modern_report;
    let base = preset_modern_report();
    let base_hash = compute_style_hash(&base);

    let mut configured = base.clone();
    configured.page.doc_grid_type = Some("linesAndChars".to_string());
    configured.page.doc_grid_line_pitch_pt = Some(15.6);
    configured.page.doc_grid_char_space_pt = Some(1.5);
    configured.page.header_distance_mm = Some(15.0);
    configured.page.footer_distance_mm = Some(17.5);
    configured.page.gutter_mm = Some(5.0);
    configured.header_footer.even_footer_align = Some("left".to_string());
    configured.header_footer.even_page_number_align = Some("left".to_string());
    configured.header_footer.page_number_size_pt = Some(14.0);
    configured.header_footer.page_number_font = Some("宋体".to_string());

    assert!(validate_style_profile(&configured).is_ok());
    assert_ne!(compute_style_hash(&configured), base_hash);

    let mut bad_grid = base.clone();
    bad_grid.page.doc_grid_type = Some("charsOnly".to_string());
    assert!(validate_style_profile(&bad_grid).is_err());

    let mut bad_pitch = base.clone();
    bad_pitch.page.doc_grid_line_pitch_pt = Some(0.0);
    assert!(validate_style_profile(&bad_pitch).is_err());

    let mut bad_char_space = base.clone();
    bad_char_space.page.doc_grid_char_space_pt = Some(-0.5);
    assert!(validate_style_profile(&bad_char_space).is_err());

    let mut bad_gutter = base.clone();
    bad_gutter.page.gutter_mm = Some(180.0);
    assert!(validate_style_profile(&bad_gutter).is_err());

    let mut bad_hdr_dist = base.clone();
    bad_hdr_dist.page.header_distance_mm = Some(300.0);
    assert!(validate_style_profile(&bad_hdr_dist).is_err());

    let mut bad_pn_size = base.clone();
    bad_pn_size.header_footer.page_number_size_pt = Some(-1.0);
    assert!(validate_style_profile(&bad_pn_size).is_err());
}

#[test]
fn picture_placement_is_strict_atomic_and_has_no_source_content() {
    use serde_json::{json, Value};
    let base = preset_gov_gbt9704();
    let mut wire = serde_json::to_value(&base).unwrap();
    assert!(wire.get("picturePlacement").is_none());
    let layout = json!({"widthEmu":720000,"heightEmu":900000,"crop":{"top":32}});
    for invalid in [
        Value::Null,
        json!([]),
        json!(["left", layout]),
        json!({"align":null,"layout":layout}),
        json!({"align":"justify","layout":layout}),
        json!({"src":"assets/private.png","layout":layout}),
        json!({"caption":"private","layout":layout}),
        json!({"layout":{"widthEmu":0,"heightEmu":4}}),
        json!({"layout":{"widthEmu":1,"heightEmu":4,"crop":{"left":65535,"right":1}}}),
        json!({"layout":{"widthEmu":1,"heightEmu":4,"text":"private"}}),
        json!({"layout":{"widthEmu":1,"heightEmu":4,"legacyVml":false}}),
        json!({"layout":{"widthEmu":1,"heightEmu":4,"paragraphLayoutRef":"missing"}}),
    ] {
        wire["picturePlacement"] = invalid;
        assert!(serde_json::from_value::<StyleProfile>(wire.clone()).is_err());
        let overrides =
            BTreeMap::from([("/picturePlacement".into(), wire["picturePlacement"].clone())]);
        assert!(apply_style_overrides(&base, &overrides).is_err());
    }
    let mut valid = json!({"align":"right","layout":layout});
    valid["layout"]["paragraphLayoutRef"] = json!("host");
    let hosts = json!([{"id":"host","name":"Host","beforeTwips":80}]);
    let overrides = BTreeMap::from([
        ("/picturePlacement".into(), valid.clone()),
        ("/paragraphLayouts".into(), hosts),
    ]);
    let (profile, warnings) = apply_style_overrides(&base, &overrides).unwrap();
    assert!(warnings.is_empty());
    let saved = serde_json::to_value(&profile).unwrap();
    assert_eq!(saved["picturePlacement"], valid);
    let reopened: StyleProfile = serde_json::from_value(saved).unwrap();
    assert_eq!(profile.picture_placement, reopened.picture_placement);
    let clear_host = BTreeMap::from([("/paragraphLayouts".into(), json!([]))]);
    assert!(apply_style_overrides(&profile, &clear_host).is_err());
    let nested = BTreeMap::from([("/picturePlacement/layout/widthEmu".into(), json!(5))]);
    let (unchanged, warnings) = apply_style_overrides(&profile, &nested).unwrap();
    assert_eq!(warnings.len(), 1);
    assert_eq!(profile.picture_placement, unchanged.picture_placement);
}

#[test]
fn picture_placement_keeps_destination_bytes_and_prose_and_refuses_loss() {
    use crate::models::{DocBlock, PicturePlacementStyle};
    use serde_json::json;
    let profile = preset_gov_gbt9704();
    let anchor = json!({"xEmu":12,"yEmu":45,"horizontal":"column","vertical":"paragraph",
        "wrap":"topAndBottom","zIndex":3});
    let placement: PicturePlacementStyle = serde_json::from_value(json!({"align":"left","layout":{
        "widthEmu":45000,"heightEmu":67000,"anchor":anchor,"snapToGrid":false
    }}))
    .unwrap();
    let source = json!({"type":"image","id":"target","src":"assets/other.png",
        "widthMm":32,"alt":"Other","caption":" Caption "});
    let mut image: DocBlock = serde_json::from_value(source.clone()).unwrap();
    placement.place(&mut image, &profile).unwrap();
    let mut expected = source;
    expected.as_object_mut().unwrap().remove("widthMm");
    expected["align"] = json!("left");
    expected["layout"] = serde_json::to_value(&placement.layout).unwrap();
    assert_eq!(serde_json::to_value(&image).unwrap(), expected);
    assert!(placement.place(&mut image, &profile).is_err());

    expected["layout"]["text"] = json!("Destination prose");
    let mut target = expected.clone();
    target["layout"]["widthEmu"] = json!(2);
    let mut anchored: DocBlock = serde_json::from_value(target).unwrap();
    placement.place(&mut anchored, &profile).unwrap();
    assert_eq!(serde_json::to_value(&anchored).unwrap(), expected);
    let mut inline = placement;
    inline.layout.anchor = None;
    assert!(inline.place(&mut anchored, &profile).is_err());
    assert_eq!(serde_json::to_value(&anchored).unwrap(), expected);
}
