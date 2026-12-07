use super::package::{
    build_builtin_dotx_from_parts, validate_managed_odtpl_bytes, validate_template_dotx_bytes,
    write_sanitized_dotx_bytes, BuiltinShellSeed,
};
use super::sanitizer::{sanitize_dotx_bytes, sanitize_dotx_file, sanitize_source_word_bytes};
use super::shell_hash::compute_shell_hash;
use super::xml_meta::{
    build_custom_xml_parts, build_doc_props_custom_xml, read_doc_props_custom,
    scan_custom_xml_for_onedoc,
};
use super::{
    MAX_DOTX_ARCHIVE_BYTES, MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES, MAX_TEMPLATE_SOURCE_ENTRIES,
    ONEDOC_META_VERSION,
};
use crate::common::zip_guard::SafeZipEntry;
use crate::models::{DotxMetadata, DotxRoleMap};
use crate::test_support::TempTestDir;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn make_zip_with_method(entries: &[(&str, &[u8])], method: CompressionMethod) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(method);
        for (name, bytes) in entries {
            zw.start_file(*name, opts).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
    }
    cursor.into_inner()
}

fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    make_zip_with_method(entries, CompressionMethod::Deflated)
}

fn minimal_styles_xml() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:sz w:val="32"/><w:b/></w:rPr>
  </w:style>
</w:styles>"#
}

fn minimal_doc_xml() -> &'static [u8] {
    br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>Reference Prose Ignored</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>
      <w:docGrid w:linePitch="312"/>
    </w:sectPr>
  </w:body>
</w:document>"#
}

#[test]
fn test_e02_t06_sanitizer_blocks_docm_traversal_size_and_strips_dangerous_parts() {
    let tmp = TempTestDir::new("onedoc_tpl_sec");
    let docm_path = tmp.path().join("macro.docm");
    fs::write(
        &docm_path,
        make_zip(&[("word/document.xml", minimal_doc_xml())]),
    )
    .unwrap();
    let err_docm = sanitize_dotx_file(&docm_path).unwrap_err();
    assert!(err_docm.contains("含宏") || err_docm.contains(".docm"));

    let dotm_path = tmp.path().join("macro.dotm");
    fs::write(
        &dotm_path,
        make_zip(&[("word/document.xml", minimal_doc_xml())]),
    )
    .unwrap();
    assert!(sanitize_dotx_file(&dotm_path).is_err());

    // Zip-slip traversal
    let traversal = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("../evil.xml", b"<x/>"),
    ]);
    assert!(sanitize_dotx_bytes(&traversal).is_err());

    // Over 8 MiB uncompressed size limit
    let huge = vec![b'A'; (MAX_DOTX_ARCHIVE_BYTES as usize) + 128];
    let oversized = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/media/huge.png", &huge),
    ]);
    assert!(sanitize_dotx_bytes(&oversized).is_err());

    // Over 64 entry count limit
    let mut many_items: Vec<(String, Vec<u8>)> =
        vec![("word/document.xml".to_string(), minimal_doc_xml().to_vec())];
    for i in 0..70 {
        many_items.push((format!("word/extra{i}.xml"), b"<x/>".to_vec()));
    }
    let refs: Vec<(&str, &[u8])> = many_items
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    assert!(sanitize_dotx_bytes(&make_zip(&refs)).is_err());

    // Strips VBA, ActiveX, OLE, DDE fields, UNC/file: links, .odttf embedded fonts, comments/revisions, wpsCustomData
    let dirty_settings = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wpsCustomData="http://www.wps.cn/officeDocument/2013/wpsCustomData" mc:Ignorable="wpsCustomData">
  <w:attachedTemplate r:id="rId99"/>
  <mc:AlternateContent><mc:Choice Requires="wpsCustomData"><wpsCustomData:doc/></mc:Choice><mc:Fallback><w:evenAndOddHeaders/></mc:Fallback></mc:AlternateContent>
</w:settings>"#;

    let dirty_hdr = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:p>
    <w:r><w:t>Safe Header Text</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText> DDEAUTO c:\\windows\\system32\\cmd.exe "/c calc" </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>PWN</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:fldSimple w:instr="INCLUDEPICTURE \\\\evil-server\\share\\leak.png"><w:r><w:t>BadPic</w:t></w:r></w:fldSimple>
    <w:object><w:control/></w:object>
    <w:commentRangeStart w:id="1"/><w:del w:id="2" w:author="x" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>Removed</w:delText></w:r></w:del>
    <w:hyperlink r:id="rIdUnc"><w:r><w:t>VisibleLinkText</w:t></w:r></w:hyperlink>
  </w:p>
</w:hdr>"#;

    let hdr_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdUnc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="file:////evil-host/share/secret.txt" TargetMode="External"/>
  <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/evil.svg"/>
</Relationships>"#;

    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>
  <Relationship Id="rId5" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>
</Relationships>"#;

    let font_tbl = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:font w:name="SimSun"><w:embedRegular r:id="rIdF1" w:fontKey="{0000}"/></w:font>
</w:fonts>"#;

    let pkg = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", dirty_settings),
        ("word/header1.xml", dirty_hdr),
        ("word/fontTable.xml", font_tbl),
        ("word/fonts/font1.odttf", b"odttf-data"),
        ("word/_rels/header1.xml.rels", hdr_rels),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/_rels/settings.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#),
        ("word/vbaProject.bin", b"VBA"),
        ("word/activeX/activeX1.xml", b"<ocx/>"),
        ("word/embeddings/oleObject1.bin", b"OLE"),
        ("word/media/evil.svg", b"<svg onload='alert(1)'/>"),
        ("word/comments.xml", b"<w:comments/>"),
    ]);

    let clean = sanitize_dotx_bytes(&pkg).expect("sanitize dirty package");
    assert_eq!(clean.fonts, vec!["SimSun".to_string()]);
    assert!(clean.media.is_empty());
    let settings = clean.settings_xml.as_deref().unwrap();
    assert!(!settings.contains("attachedTemplate"));
    assert!(!settings.contains("wpsCustomData"));
    assert!(settings.contains("evenAndOddHeaders"));
    let hdr = clean.headers.get("word/header1.xml").unwrap();
    assert!(hdr.contains("Safe Header Text"));
    assert!(hdr.contains("VisibleLinkText"));
    assert!(!hdr.contains("DDEAUTO"));
    assert!(!hdr.contains("INCLUDEPICTURE"));
    assert!(!hdr.contains("evil-server"));
    assert!(!hdr.contains("rIdUnc"));
    assert!(!hdr.contains("<w:object"));
    assert!(!hdr.contains("<w:del"));
    assert!(!hdr.contains("Removed"));
    assert!(!clean
        .font_table_xml
        .as_deref()
        .unwrap()
        .contains("embedRegular"));
    assert!(clean
        .doc_rels
        .iter()
        .all(|r| !r.rel_type.contains("vbaProject")));
}

#[test]
fn test_e02_t06_dual_channel_customxml_namespace_scan_wps_quirks_and_shell_hash() {
    let mut shell = sanitize_dotx_bytes(&make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/styles.xml", minimal_styles_xml()),
    ]))
    .unwrap();
    let h1 = compute_shell_hash(&shell);

    // Volatile edits (rsids, docId, paraId, _GoBack) must yield identical canonical shellHash
    shell.headers.insert(
        "word/header1.xml".to_string(),
        r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>H</w:t></w:r></w:p></w:hdr>"#.to_string(),
    );
    let h_with_hdr = compute_shell_hash(&shell);
    assert_ne!(h1, h_with_hdr);

    shell.headers.insert(
        "word/header1.xml".to_string(),
        r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:p w14:paraId="1234ABCD" w:rsidR="00AA1122"><w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/><w:r><w:t>H</w:t></w:r></w:p></w:hdr>"#.to_string(),
    );
    let h_volatile = compute_shell_hash(&shell);
    assert_eq!(h_with_hdr, h_volatile);

    // WPS quirk: itemProps1.xml strips <ds:schemaRef> to empty <ds:schemaRefs/>, strips encoding attr
    let profile: crate::models::StyleProfile =
        serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap();
    let meta = DotxMetadata {
        template_id: "tpl-wps-1".to_string(),
        shell_hash: h_volatile.clone(),
        meta_version: 1,
        source_kind: "external_dotx".to_string(),
        profile,
        role_map: DotxRoleMap {
            body: Some("Normal".to_string()),
            h1: Some("Heading1".to_string()),
            ..Default::default()
        },
        fonts: vec!["宋体".to_string()],
        double_numbering: None,
        slot_meta: None,
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let built_parts = build_custom_xml_parts(&meta).unwrap();
    let item_xml = built_parts.item_xml;
    let wps_item = String::from_utf8(item_xml)
        .unwrap()
        .replace(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<?xml version=\"1.0\" standalone=\"yes\"?>",
        )
        .into_bytes();
    let empty_props = br#"<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{1111}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>"#;

    let entries = vec![
        SafeZipEntry {
            name: "customXml/item1.xml".to_string(),
            is_dir: false,
            compression: CompressionMethod::Deflated,
            bytes: b"<other xmlns=\"urn:other:ns\"/>".to_vec(),
        },
        SafeZipEntry {
            name: "customXml/item2.xml".to_string(),
            is_dir: false,
            compression: CompressionMethod::Deflated,
            bytes: wps_item,
        },
        SafeZipEntry {
            name: "customXml/itemProps2.xml".to_string(),
            is_dir: false,
            compression: CompressionMethod::Deflated,
            bytes: empty_props.to_vec(),
        },
    ];
    let found =
        scan_custom_xml_for_onedoc(&entries).expect("scan by root namespace must find item2");
    assert_eq!(found.template_id, "tpl-wps-1");
    assert_eq!(found.shell_hash, h_volatile);

    // docProps/custom.xml preserves foreign WPS properties and allocates pid from max + 1
    let foreign_doc_props = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="KSOProductBuildVer"><vt:lpwstr>2052-12.1.0.29690</vt:lpwstr></property>
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="ICV"><vt:lpwstr>ABC</vt:lpwstr></property>
</Properties>"#;
    let parsed_props = read_doc_props_custom(foreign_doc_props);
    assert_eq!(parsed_props.foreign_props.len(), 2);
    let updated_props = String::from_utf8(
        build_doc_props_custom_xml(&parsed_props.foreign_props, "tpl-wps-1", &h_volatile, 1)
            .unwrap(),
    )
    .unwrap();
    assert!(updated_props.contains("KSOProductBuildVer"));
    assert!(updated_props.contains("pid=\"4\" name=\"onedocTemplateId\""));
    assert!(updated_props.contains("pid=\"5\" name=\"shellHash\""));
    assert!(updated_props.contains("pid=\"6\" name=\"onedocMetaVersion\""));
}

#[test]
fn test_validate_managed_odtpl_and_dotx_rejects_plain_docx_and_flags_drift() {
    let tmp = TempTestDir::new("onedoc_odtpl_strict");
    let plain_docx = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/styles.xml", minimal_styles_xml()),
    ]);
    assert!(validate_template_dotx_bytes(&plain_docx).is_err());

    let err_plain = validate_managed_odtpl_bytes(&plain_docx).unwrap_err();
    assert!(
        err_plain.contains("从 Word 制作模板"),
        "expected Word template guidance, got: {err_plain}"
    );
    let plain_odtpl_path = tmp.path().join("renamed_plain.odtpl");
    fs::write(&plain_odtpl_path, &plain_docx).unwrap();
    assert!(sanitize_dotx_file(&plain_odtpl_path)
        .unwrap_err()
        .contains("从 Word 制作模板"));

    // Build a valid managed .odtpl archive via BuiltinShellSeed
    let profile: crate::models::StyleProfile =
        serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap();
    let seed = BuiltinShellSeed {
        profile: profile.clone(),
        styles_xml: minimal_styles_xml().to_vec(),
        numbering_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        settings_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        theme_xml: br#"<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OneDoc"/>"#.to_vec(),
        font_table_xml: br#"<?xml version="1.0" encoding="UTF-8"?><w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#.to_vec(),
        headers: BTreeMap::new(),
        footers: BTreeMap::new(),
        doc_rels: Vec::new(),
        sect_pr_xml: "<w:sectPr/>".to_string(),
        fonts: vec!["宋体".to_string()],
    };
    let valid_odtpl = build_builtin_dotx_from_parts(seed, "external_dotx", None).unwrap();
    assert!(validate_template_dotx_bytes(&valid_odtpl).is_ok());
    let (_, entry) = validate_managed_odtpl_bytes(&valid_odtpl).unwrap();
    assert_eq!(entry.id, profile.id);
    assert_eq!(entry.shell_refreshed, None);

    // Tamper word/styles.xml -> shellHash drift flagged as shell_refreshed = Some(true)
    let mut arc = ZipArchive::new(Cursor::new(&valid_odtpl)).unwrap();
    let mut drifted_entries: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..arc.len() {
        let mut f = arc.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut buf = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut buf).unwrap();
        if name == "word/styles.xml" {
            buf = String::from_utf8(buf)
                .unwrap()
                .replace("Normal", "NormalEdited")
                .into_bytes();
        }
        drifted_entries.push((name, buf));
    }
    let drifted_refs: Vec<(&str, &[u8])> = drifted_entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let drifted_odtpl = make_zip(&drifted_refs);
    let (_, drifted_entry) = validate_managed_odtpl_bytes(&drifted_odtpl).unwrap();
    assert_eq!(drifted_entry.shell_refreshed, Some(true));

    // Raw oversized > 8 MiB rejected immediately
    let mut oversized_raw = vec![0x50, 0x4B, 0x03, 0x04];
    oversized_raw.resize((MAX_DOTX_ARCHIVE_BYTES as usize) + 64, b'X');
    assert!(validate_managed_odtpl_bytes(&oversized_raw).is_err());
    assert!(validate_template_dotx_bytes(&oversized_raw).is_err());
}

#[test]
fn test_dual_zip_budgets_source_media_strip_and_zip_bomb_guards() {
    let tmp = TempTestDir::new("onedoc_dual_zip_budget");

    // 1. 16 MiB raw .docx containing two 8 MiB unreferenced body PNGs strips down to <= 8 MiB .odtpl
    let mut png_8mib =
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"
            .to_vec();
    png_8mib.resize(8 * 1024 * 1024, 0x5Au8);
    let body_doc = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>Heavy Body Image Ignored</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body1.png"/>
  <Relationship Id="rIdImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/body2.png"/>
</Relationships>"#;
    let heavy_docx = make_zip_with_method(
        &[
            ("word/document.xml", body_doc),
            ("word/styles.xml", minimal_styles_xml()),
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/media/body1.png", &png_8mib),
            ("word/media/body2.png", &png_8mib),
        ],
        CompressionMethod::Stored,
    );
    assert!(heavy_docx.len() as u64 > 15 * 1024 * 1024);
    assert!(heavy_docx.len() as u64 <= MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES);

    let shell = sanitize_source_word_bytes(&heavy_docx).expect("16 MiB source should sanitize");
    assert!(shell.media.is_empty());
    let profile: crate::models::StyleProfile =
        serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap();
    let meta = DotxMetadata {
        template_id: "tpl-heavy-ok".to_string(),
        shell_hash: compute_shell_hash(&shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile,
        role_map: DotxRoleMap::default(),
        fonts: Vec::new(),
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: None,
        diagnostics: None,
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let clean = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    assert!((clean.len() as u64) <= MAX_DOTX_ARCHIVE_BYTES);
    assert!(validate_managed_odtpl_bytes(&clean).is_ok());

    // 2. Small-on-disk ZIP bomb (> 64 MiB total uncompressed across 4 entries <= 20 MiB each) rejected
    let chunk_17mib = vec![0u8; 17 * 1024 * 1024];
    let total_bomb = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/media/b1.bin", &chunk_17mib),
        ("word/media/b2.bin", &chunk_17mib),
        ("word/media/b3.bin", &chunk_17mib),
        ("word/media/b4.bin", &chunk_17mib),
    ]);
    assert!(total_bomb.len() < 512 * 1024);
    assert!(sanitize_source_word_bytes(&total_bomb).is_err());

    // 3. Small-on-disk ZIP bomb (> 20 MiB single entry) rejected
    let entry_21mib = vec![0u8; 21 * 1024 * 1024];
    let single_bomb = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/media/huge.bin", &entry_21mib),
    ]);
    assert!(sanitize_source_word_bytes(&single_bomb).is_err());

    // 4. Small-on-disk ZIP bomb (> 512 entries) rejected
    let mut many: Vec<(String, Vec<u8>)> =
        vec![("word/document.xml".to_string(), minimal_doc_xml().to_vec())];
    for i in 0..MAX_TEMPLATE_SOURCE_ENTRIES {
        many.push((format!("word/p{i}.xml"), b"<x/>".to_vec()));
    }
    let many_refs: Vec<(&str, &[u8])> = many
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    assert!(sanitize_source_word_bytes(&make_zip(&many_refs)).is_err());

    // 5. Raw source > 32 MiB rejected
    let huge_docx_path = tmp.path().join("huge.docx");
    let mut huge_raw = vec![0x50, 0x4B, 0x03, 0x04];
    huge_raw.resize((MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES as usize) + 64, b'B');
    fs::write(&huge_docx_path, &huge_raw).unwrap();
    assert!(sanitize_source_word_bytes(&huge_raw).is_err());
    assert!(sanitize_dotx_file(&huge_docx_path).is_err());

    let _ = (
        HashSet::<String>::new(),
        ZipArchive::new(Cursor::new(&clean)).unwrap(),
    );
}

#[test]
fn test_e02_t06_dangerous_complex_field_spanning_paragraphs_preserves_balanced_xml() {
    let hdr_xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
        r#"<w:p><w:r><w:t>Before</w:t></w:r>"#,
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
        r#"<w:r><w:instrText> DDEAUTO c:\\calc.exe </w:instrText></w:r>"#,
        r#"</w:p>"#,
        r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr>"#,
        r#"<w:r><w:fldChar w:fldCharType="separate"/></w:r>"#,
        r#"<w:r><w:t>CachedEvil</w:t></w:r>"#,
        r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#,
        r#"<w:r><w:t>After</w:t></w:r></w:p></w:hdr>"#
    );
    let empty_rids = HashSet::new();
    let mut warnings = Vec::new();
    let clean_xml =
        super::xml_sanitize::sanitize_ooxml_xml(hdr_xml, &empty_rids, false, &mut warnings)
            .unwrap();

    assert!(warnings.iter().any(|w| w.contains("DDEAUTO")));
    assert!(!clean_xml.contains("DDEAUTO"));
    assert!(!clean_xml.contains("CachedEvil"));
    assert!(clean_xml.contains("Before"));
    assert!(clean_xml.contains("After"));
    assert!(clean_xml.contains(r#"<w:pPr><w:jc w:val="center"/></w:pPr>"#));

    // Must remain strictly well-formed, balanced XML (regression check for cross-paragraph fields).
    let mut reader = quick_xml::Reader::from_str(&clean_xml);
    let mut buf = Vec::new();
    let mut open_tags = Vec::new();
    loop {
        match reader.read_event_into(&mut buf).unwrap() {
            quick_xml::events::Event::Start(e) => {
                open_tags.push(String::from_utf8_lossy(e.name().as_ref()).to_string());
            }
            quick_xml::events::Event::End(e) => {
                let closed = String::from_utf8_lossy(e.name().as_ref()).to_string();
                assert_eq!(open_tags.pop().as_deref(), Some(closed.as_str()));
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    assert!(open_tags.is_empty());
}

#[test]
fn test_e02_t06_sanitizer_strips_dangling_settings_footnote_endnote_and_mailmerge() {
    let dirty_settings = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        r#"<w:evenAndOddHeaders/>"#,
        r#"<w:updateFields w:val="true"/>"#,
        r#"<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>"#,
        r#"<w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>"#,
        r#"<w:mailMerge><w:dataType w:val="native"/></w:mailMerge>"#,
        r#"<w:footnotePr/>"#,
        r#"<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/>"#,
        r#"</w:settings>"#
    );

    let mut warnings = Vec::new();
    let clean_settings = super::xml_sanitize::sanitize_ooxml_xml(
        dirty_settings,
        &HashSet::new(),
        true,
        &mut warnings,
    )
    .expect("settings sanitization should succeed");

    assert!(!clean_settings.contains("footnotePr"));
    assert!(!clean_settings.contains("endnotePr"));
    assert!(!clean_settings.contains("mailMerge"));
    assert!(!clean_settings.contains("dataType"));
    assert!(clean_settings.contains("evenAndOddHeaders"));
    assert!(clean_settings.contains("updateFields"));
    assert!(clean_settings.contains("themeFontLang"));

    // End-to-end .dotx package with footnotes.xml + endnotes.xml + settings.xml refs
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>
</Relationships>"#;

    let pkg = make_zip(&[
        ("word/document.xml", minimal_doc_xml()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", dirty_settings.as_bytes()),
        ("word/footnotes.xml", br#"<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#),
        ("word/endnotes.xml", br#"<w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#),
        ("word/_rels/document.xml.rels", doc_rels),
    ]);

    let clean_shell = sanitize_dotx_bytes(&pkg).expect("sanitize dotx with footnotes/endnotes");
    let sanitized_settings = clean_shell.settings_xml.as_deref().unwrap();
    assert!(!sanitized_settings.contains("footnotePr"));
    assert!(!sanitized_settings.contains("endnotePr"));
    assert!(!sanitized_settings.contains("mailMerge"));
    assert!(sanitized_settings.contains("evenAndOddHeaders"));
    assert!(clean_shell
        .doc_rels
        .iter()
        .all(|r| !r.rel_type.ends_with("/footnotes") && !r.rel_type.ends_with("/endnotes")));
}

#[test]
fn test_sanitizer_strips_docvars_fixed_zone_vanish_without_leaking_and_scrubs_custom_props() {
    use std::io::Read;

    let dirty_settings = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
        r#"<w:evenAndOddHeaders/>"#,
        r#"<w:docVars><w:docVar w:name="client_var" w:val="SECRET_DOCVAR_XYZ"/></w:docVars>"#,
        r#"<w:docVars/>"#,
        r#"</w:settings>"#
    );

    let dirty_doc = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" "#,
        r#"xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" "#,
        r#"xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" "#,
        r#"xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">"#,
        r#"<w:body>"#,
        r#"<w:p>"#,
        r#"<w:r><w:t>公开红头 </w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_PREFIX_TEXT</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>VISIBLE_VANISH_FALSE</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">   </w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:t>{{hidden_key}}</w:t></w:r>"#,
        r#"<w:r><w:drawing><wps:txbx><w:txbxContent><w:p>"#,
        r#"<w:r><w:t>BOX_VISIBLE</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_TXBX_TEXT</w:t></w:r>"#,
        r#"</w:p></w:txbxContent></wps:txbx></w:drawing></w:r>"#,
        r#"</w:p>"#,
        r#"<w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>"#,
        r#"<w:p>"#,
        r#"<w:r><w:t>公开落款</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish w:val="1"/></w:rPr><w:t>SECRET_SUFFIX_TEXT</w:t></w:r>"#,
        r#"</w:p>"#,
        r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>"#,
        r#"</w:body></w:document>"#
    );

    let dirty_hdr = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
        r#"<w:p>"#,
        r#"<w:r><w:rPr><w:vanish w:val="true"/></w:rPr><w:t>SECRET_HEADER_TEXT</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:instrText xml:space="preserve"> DOCPROPERTY client_ref \* MERGEFORMAT </w:instrText></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>"#,
        r#"<w:r><w:t>CACHED_REF</w:t></w:r>"#,
        r#"<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>"#,
        r#"</w:p></w:hdr>"#
    );

    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;

    let dirty_custom_props = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">"#,
        r#"<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="client_ref"><vt:lpwstr>SECRET_PROP_VALUE</vt:lpwstr></property>"#,
        r#"<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="CustomerSecretProp"><vt:lpwstr>SECRET_CUSTOMER_ONLY</vt:lpwstr></property>"#,
        r#"<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="4" name="ThirdPartyFlag"><vt:bool>1</vt:bool></property>"#,
        r#"</Properties>"#
    );

    let pkg = make_zip(&[
        ("word/document.xml", dirty_doc.as_bytes()),
        ("word/styles.xml", minimal_styles_xml()),
        ("word/settings.xml", dirty_settings.as_bytes()),
        ("word/header1.xml", dirty_hdr.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels),
        ("docProps/custom.xml", dirty_custom_props.as_bytes()),
    ]);

    let shell = sanitize_dotx_bytes(&pkg).expect("sanitize dirty docVars/vanish/custom");
    let settings = shell.settings_xml.as_deref().unwrap();
    assert!(!settings.contains("docVars"));
    assert!(!settings.contains("SECRET_DOCVAR_XYZ"));
    assert!(settings.contains("evenAndOddHeaders"));

    assert!(shell.prefix_xml.contains("公开红头"));
    assert!(shell.prefix_xml.contains("VISIBLE_VANISH_FALSE"));
    assert!(shell.prefix_xml.contains("{{hidden_key}}"));
    assert!(shell.prefix_xml.contains("BOX_VISIBLE"));
    assert!(shell.prefix_xml.contains("<w:drawing>"));
    assert!(!shell.prefix_xml.contains("SECRET_PREFIX_TEXT"));
    assert!(!shell.prefix_xml.contains("SECRET_TXBX_TEXT"));

    assert!(shell.suffix_xml.contains("公开落款"));
    assert!(!shell.suffix_xml.contains("SECRET_SUFFIX_TEXT"));

    let hdr = &shell.headers["word/header1.xml"];
    assert!(!hdr.contains("SECRET_HEADER_TEXT"));
    assert!(hdr.contains("DOCPROPERTY client_ref"));
    assert!(hdr.contains("fldChar"));

    assert!(shell.warnings.iter().any(|w| w.contains("w:docVars")));
    assert!(shell.warnings.iter().any(|w| w.contains("w:vanish")));
    for w in &shell.warnings {
        assert!(!w.contains("SECRET_"), "warning leaked secret text: {w}");
    }
    let vanish_diags: Vec<_> = shell
        .diagnostics
        .iter()
        .filter(|d| d.code == "hidden_vanish_stripped")
        .collect();
    assert_eq!(vanish_diags.len(), 3);
    for d in &vanish_diags {
        assert_eq!(d.severity, "warning");
        assert!(d.raw_token.is_none());
        assert!(!d.message.contains("SECRET_"));
    }

    let profile: crate::models::StyleProfile =
        serde_json::from_str(include_str!("../../tests/fixtures/ipc/style_profile.json")).unwrap();
    let meta = DotxMetadata {
        template_id: "tpl-san-hard".to_string(),
        shell_hash: compute_shell_hash(&shell),
        meta_version: ONEDOC_META_VERSION,
        source_kind: "external_dotx".to_string(),
        profile,
        role_map: DotxRoleMap::default(),
        fonts: Vec::new(),
        double_numbering: None,
        slot_meta: Some(shell.slot_meta.clone()),
        fields: Some(shell.fields.clone()),
        diagnostics: Some(shell.diagnostics.clone()),
        custom_xml_item_id: None,
        skeleton: None,
        snippets: None,
    };
    let clean_dotx = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(clean_dotx)).unwrap();
    let mut out_custom = String::new();
    zip.by_name("docProps/custom.xml")
        .unwrap()
        .read_to_string(&mut out_custom)
        .unwrap();
    assert!(out_custom.contains("name=\"client_ref\"><vt:lpwstr></vt:lpwstr>"));
    assert!(!out_custom.contains("SECRET_PROP_VALUE"));
    assert!(!out_custom.contains("CustomerSecretProp"));
    assert!(!out_custom.contains("SECRET_CUSTOMER_ONLY"));
    assert!(!out_custom.contains("ThirdPartyFlag"));
}
