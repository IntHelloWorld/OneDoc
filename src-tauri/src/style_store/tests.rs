use super::overrides::{decode_json_pointer, is_known_optional_style_pointer};
use super::presets::preset_gov_gbt9704;
use super::*;
use crate::models::{OdStyleFile, StyleProfile, TextStyleSpec};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Write};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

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
fn test_ods_parse_accepts_valid_and_rejects_fake_libreoffice_zip() {
    let mut style = preset_gov_gbt9704();
    style.id = "custom-gov-01".to_string();

    let bytes = serialize_ods_file(&style).expect("serialize_ods_file failed");
    let parsed = parse_ods_file(&bytes).expect("parse_ods_file failed");
    assert_eq!(parsed.format, "onedoc-style");
    assert_eq!(parsed.schema_version, 1);
    assert_eq!(parsed.profile.id, "custom-gov-01");
    assert_eq!(parsed.profile.schema_version, Some(1));

    // Reject LibreOffice Calc .ods (which is a ZIP archive!)
    let mut zip_buf = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut zip_buf);
        zw.start_file("mimetype", SimpleFileOptions::default())
            .unwrap();
        zw.write_all(b"application/vnd.oasis.opendocument.spreadsheet")
            .unwrap();
        zw.finish().unwrap();
    }
    let err = parse_ods_file(zip_buf.get_ref()).unwrap_err();
    assert_eq!(err, INVALID_ODS_ERROR);

    // Reject invalid JSON
    assert_eq!(
        parse_ods_file(b"{not valid json").unwrap_err(),
        INVALID_ODS_ERROR
    );
    // Reject wrong format field
    let wrong_fmt = br#"{"format":"other","schemaVersion":1,"profile":{}}"#;
    assert_eq!(parse_ods_file(wrong_fmt).unwrap_err(), INVALID_ODS_ERROR);
    // Reject schemaVersion = 0
    let wrong_ver = serde_json::to_vec(&OdStyleFile {
        format: ODS_FORMAT.to_string(),
        schema_version: 0,
        profile: style.clone(),
    })
    .unwrap();
    assert_eq!(parse_ods_file(&wrong_ver).unwrap_err(), INVALID_ODS_ERROR);
    // Reject binary garbage
    assert_eq!(
        parse_ods_file(&[0x00, 0xFF, 0xFE, 0x10]).unwrap_err(),
        INVALID_ODS_ERROR
    );
}

#[test]
fn test_style_store_atomic_save_overwrite_delete_and_path_traversal_guard() {
    let dir = std::env::temp_dir().join(format!("onedoc_style_store_{}", Uuid::new_v4()));
    let _ = fs::remove_dir_all(&dir);

    let mut style = preset_gov_gbt9704();
    style.id = "custom-alpha".to_string();
    style.name = "自定义模板 Alpha".to_string();

    // Path traversal rejection
    let mut bad = style.clone();
    bad.id = "../escape".to_string();
    assert!(save_installed_style(&dir, &bad).is_err());
    bad.id = "a\\b".to_string();
    assert!(save_installed_style(&dir, &bad).is_err());
    bad.id = "CON".to_string();
    assert!(save_installed_style(&dir, &bad).is_err());
    assert!(delete_installed_style(&dir, "../escape").is_err());

    // Atomic save + list
    let saved = save_installed_style(&dir, &style).expect("save failed");
    assert_eq!(saved.id, "custom-alpha");
    let ods_file = dir.join("custom-alpha.ods");
    assert!(ods_file.is_file());
    let listed = list_installed_styles(&dir).expect("list failed");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "自定义模板 Alpha");

    // Atomic overwrite on Windows
    style.name = "自定义模板 Alpha v2".to_string();
    save_installed_style(&dir, &style).expect("overwrite failed");
    let listed2 = list_installed_styles(&dir).expect("list2 failed");
    assert_eq!(listed2.len(), 1);
    assert_eq!(listed2[0].name, "自定义模板 Alpha v2");

    // Export + Import (including builtin ID protection)
    let export_path = dir.join("exported.ods");
    export_style_ods(&style, &export_path).expect("export failed");
    assert!(export_path.is_file());
    let imported = import_style_ods(&dir, &export_path).expect("import failed");
    assert_eq!(imported.id, "custom-alpha");

    let builtin = preset_gov_gbt9704(); // id = "gov-gbt9704"
    let builtin_export = dir.join("builtin_export.ods");
    export_style_ods(&builtin, &builtin_export).expect("export builtin failed");
    let imported_builtin = import_style_ods(&dir, &builtin_export).expect("import builtin");
    assert_ne!(imported_builtin.id, "gov-gbt9704");
    assert!(imported_builtin.id.starts_with("custom-gov-gbt9704-"));

    // Delete actually removes file from disk
    assert!(delete_installed_style(&dir, "custom-alpha").expect("delete failed"));
    assert!(!ods_file.exists());
    assert!(!delete_installed_style(&dir, "custom-alpha").expect("idempotent delete"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn test_migrate_legacy_styles_preserves_existing_and_imports_workspace_json() {
    let root = std::env::temp_dir().join(format!("onedoc_migrate_styles_{}", Uuid::new_v4()));
    let styles_dir = root.join("app_styles");
    let ws_root = root.join("ws");
    let ws_styles = ws_root.join(".onedoc").join("styles");
    fs::create_dir_all(&ws_styles).unwrap();

    let mut existing = preset_gov_gbt9704();
    existing.id = "custom-shared".to_string();
    existing.name = "已安装新版".to_string();
    save_installed_style(&styles_dir, &existing).unwrap();

    let mut old_dup = existing.clone();
    old_dup.name = "旧版不应覆盖".to_string();

    let mut from_ls = preset_gov_gbt9704();
    from_ls.id = "custom-localstorage".to_string();
    from_ls.name = "来自本地存储".to_string();

    let mut from_ws = preset_gov_gbt9704();
    from_ws.id = "custom-workspace".to_string();
    from_ws.name = "来自工作区JSON".to_string();
    fs::write(
        ws_styles.join("custom-workspace.json"),
        serde_json::to_string_pretty(&from_ws).unwrap(),
    )
    .unwrap();

    let migrated = migrate_legacy_styles(&styles_dir, vec![old_dup, from_ls], Some(&ws_root))
        .expect("migrate failed");
    assert_eq!(migrated.len(), 2);

    let all = list_installed_styles(&styles_dir).unwrap();
    assert_eq!(all.len(), 3);
    let shared = all.iter().find(|s| s.id == "custom-shared").unwrap();
    assert_eq!(shared.name, "已安装新版");

    let _ = fs::remove_dir_all(&root);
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

    // 1 (schemaVersion) + 6 (page) + 9 (headerFooter) + 4 (numbering) + 11 * 3 (typography) = 53 optional pointers
    assert_eq!(
        diff_pointers.len(),
        53,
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

    // Applying all 43 optional overrides onto all_none must succeed with ZERO warnings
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
