use super::*;
use crate::commands::template_studio_export::export_odtpl_template_inner;
use crate::docx_inspector;
use crate::models::{DotxRoleMap, DotxTemplateEntry, StyleProfile, TemplateLeakAuditRequest};
use crate::style_store::presets::{preset_gov_gbt9704, preset_modern_report};
use crate::test_support::TempTestDir;
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[path = "template_studio_audit_tests.rs"]
mod audit_tests;
#[path = "template_studio_authoring_tests.rs"]
mod authoring_tests;
#[path = "template_studio_format_tests.rs"]
mod format_tests;
#[path = "template_studio_layout_tests.rs"]
mod layout_tests;

const MINIMAL_2X2_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xB6, 0x0D,
    0x24, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

pub(super) fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cur = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (k, v) in entries {
            w.start_file(*k, opts).unwrap();
            w.write_all(v).unwrap();
        }
        w.finish().unwrap();
    }
    cur.into_inner()
}

pub(super) fn import_raw_dotx_to_library(
    templates_dir: &Path,
    raw_bytes: &[u8],
    base_profile: &StyleProfile,
    name: &str,
) -> DotxTemplateEntry {
    let (clean, entry) = docx_inspector::import_or_refresh_dotx_package(
        raw_bytes,
        base_profile,
        name,
        Some(templates_dir),
        None,
        Some(name),
    )
    .unwrap();
    template_pkg::save_dotx_template(templates_dir, &entry.id, &clean).unwrap();
    template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean).unwrap();
    entry
}

pub(super) fn build_rich_three_section_dotx(
    with_shared_conflict: bool,
    with_existing_onedoc_caption: bool,
    with_complex_header: bool,
    with_leak_fixtures: bool,
) -> Vec<u8> {
    let ct = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-officedocument.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/><Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/><Override PartName=\"/word/header1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml\"/><Override PartName=\"/word/footer1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml\"/></Types>";
    let rels = if with_leak_fixtures {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties\" Target=\"docProps/custom.xml\"/></Relationships>"
    } else {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>"
    };
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/><Relationship Id=\"rId10\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/header\" Target=\"header1.xml\"/><Relationship Id=\"rId11\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer\" Target=\"footer1.xml\"/></Relationships>";

    let prefix_doc = if with_leak_fixtures {
        "<w:p><w:r><w:t>保密文件 {{doc_no}}</w:t></w:r><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText> DOCPROPERTY ClientName </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>动态值</w:t></w:r><w:r><w:fldChar w:fldCharType=\"end\"/></w:r><w:fldSimple w:instr=\"DATE\"><w:r><w:t>2026-12-07</w:t></w:r></w:fldSimple><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r></w:p><w:p><w:pPr><w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"2880\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"720\" w:footer=\"720\"/></w:sectPr></w:pPr><w:r><w:t>封面固定页</w:t></w:r></w:p>"
    } else {
        "<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"2880\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"720\" w:footer=\"720\"/></w:sectPr></w:pPr><w:r><w:t>封面固定页 {{doc_no}}</w:t></w:r></w:p>"
    };
    let doc_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body>{prefix_doc}<w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>正文槽位</w:t></w:r></w:p><w:p><w:pPr><w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId10\"/><w:footerReference w:type=\"default\" r:id=\"rId11\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"851\" w:footer=\"992\"/></w:sectPr></w:pPr></w:p></w:sdtContent></w:sdt><w:p><w:r><w:t>末尾附件</w:t></w:r></w:p><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1000\" w:right=\"1000\" w:bottom=\"1000\" w:left=\"1000\"/></w:sectPr></w:body></w:document>"
    );

    let extra_shared = if with_shared_conflict {
        if with_existing_onedoc_caption {
            "<w:style w:type=\"paragraph\" w:styleId=\"SharedPara\"><w:name w:val=\"SharedPara\"/><w:basedOn w:val=\"Normal\"/></w:style><w:style w:type=\"paragraph\" w:styleId=\"OneDocCaption\"><w:name w:val=\"OneDocCaption\"/><w:basedOn w:val=\"Normal\"/></w:style>"
        } else {
            "<w:style w:type=\"paragraph\" w:styleId=\"SharedPara\"><w:name w:val=\"SharedPara\"/><w:basedOn w:val=\"Normal\"/></w:style>"
        }
    } else {
        ""
    };
    let styles_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"160\" w:line=\"360\" w:lineRule=\"auto\"/><w:ind w:firstLineChars=\"200\" w:firstLine=\"480\"/><w:jc w:val=\"both\"/></w:pPr><w:rPr><w:rFonts w:ascii=\"Times New Roman\" w:eastAsia=\"仿宋\" w:hAnsi=\"Times New Roman\"/><w:color w:val=\"111111\"/><w:sz w:val=\"24\"/><w:szCs w:val=\"24\"/></w:rPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"4\" w:color=\"1D4ED8\"/></w:pBdr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"7\"/></w:numPr><w:outlineLvl w:val=\"0\"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Heading2\"><w:name w:val=\"heading 2\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:outlineLvl w:val=\"1\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"28\"/><w:szCs w:val=\"28\"/></w:rPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Quote\"><w:name w:val=\"Quote\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F1F5F9\"/></w:pPr></w:style>\
<w:style w:type=\"paragraph\" w:styleId=\"Caption\"><w:name w:val=\"caption\"/><w:basedOn w:val=\"Normal\"/><w:rPr><w:sz w:val=\"20\"/><w:szCs w:val=\"20\"/></w:rPr></w:style>\
{extra_shared}\
<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/><w:tblPr><w:tblBorders><w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"CCCCCC\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"CCCCCC\"/></w:tblBorders><w:tblCellMar><w:top w:w=\"100\" w:type=\"dxa\"/><w:left w:w=\"100\" w:type=\"dxa\"/><w:bottom w:w=\"100\" w:type=\"dxa\"/><w:right w:w=\"100\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr></w:style>\
</w:styles>"
    );
    let numbering_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:numbering xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:abstractNum w:abstractNumId=\"9\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/><w:numFmt w:val=\"chineseCountingThousand\"/><w:lvlText w:val=\"第%1章\"/><w:lvlJc w:val=\"left\"/></w:lvl></w:abstractNum><w:num w:numId=\"7\"><w:abstractNumId w:val=\"9\"/></w:num></w:numbering>";
    let header_xml = if with_complex_header {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:hdr xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:p><w:r><w:t>复杂页眉</w:t></w:r><w:fldSimple w:instr=\"STYLEREF 1\"><w:r><w:t>第一章</w:t></w:r></w:fldSimple><w:r><w:drawing><w:inline/></w:drawing></w:r><w:r><w:t><w:blip r:embed=\"rId99\"/></w:t></w:r></w:p></w:hdr>"
    } else {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:hdr xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:p><w:r><w:t>简单页眉</w:t></w:r></w:p></w:hdr>"
    };
    let footer_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:ftr xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:p><w:r><w:t>- </w:t></w:r><w:fldSimple w:instr=\"PAGE\"><w:r><w:t>2</w:t></w:r></w:fldSimple><w:r><w:t> -</w:t></w:r></w:p></w:ftr>";
    let settings_xml = if with_leak_fixtures {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docVars><w:docVar w:name=\"leak\" w:val=\"secret\"/></w:docVars></w:settings>"
    } else {
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>"
    };

    let mut files: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/document.xml", doc_xml.as_bytes()),
        ("word/styles.xml", styles_xml.as_bytes()),
        ("word/numbering.xml", numbering_xml.as_bytes()),
        ("word/header1.xml", header_xml.as_bytes()),
        ("word/footer1.xml", footer_xml.as_bytes()),
        ("word/settings.xml", settings_xml.as_bytes()),
    ];

    let header_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId99\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image1.png\"/></Relationships>";
    let custom_props = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\" xmlns:vt=\"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes\"><property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"2\" name=\"ClientName\"><vt:lpwstr>OneDoc Corp</vt:lpwstr></property><property fmtid=\"{D5CDD505-2E9C-101B-9397-08002B2CF9AE}\" pid=\"3\" name=\"InternalSecret\"><vt:lpwstr>HiddenValue</vt:lpwstr></property></Properties>";
    if with_leak_fixtures {
        files.push(("word/_rels/header1.xml.rels", header_rels.as_bytes()));
        files.push(("word/media/image1.png", MINIMAL_2X2_PNG));
        files.push(("docProps/custom.xml", custom_props.as_bytes()));
    }
    build_zip_bytes(&files)
}

pub(super) fn default_save_req(
    template_id: Option<String>,
    expected_revision: Option<String>,
    name: &str,
    effective_profile: StyleProfile,
) -> StudioTemplateSaveRequest {
    StudioTemplateSaveRequest {
        direct_authoring: None,
        direct_changes: None,
        template_id,
        expected_revision,
        name: name.to_string(),
        description: None,
        category: "custom".to_string(),
        base_profile: None,
        effective_profile,
        role_map: None,
        heading_numbering_mode: None,
        skeleton: None,
        clear_skeleton: None,
        snippets: None,
        clear_snippets: None,
        shared_style_conflict_strategy: None,
        apply_to_library: true,
        expected_disk_revision: None,
        upgrade_current_document: false,
        active_od_path: None,
        source_native_template_id: None,
        source_native_shell_hash: None,
        source_file_path: None,
        session_id: None,
        expected_field_revision: None,
        zone_selection: None,
        next_doc_overrides: None,
    }
}

pub(super) fn empty_audit_req() -> TemplateLeakAuditRequest {
    TemplateLeakAuditRequest {
        ..Default::default()
    }
}

#[test]
fn word_sources_cannot_override_explicit_base_or_bindings_through_embedded_metadata() {
    let dir = TempTestDir::new("studio_word_reference_metadata");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();
    let raw = build_rich_three_section_dotx(false, false, false, false);
    let library_entry =
        import_raw_dotx_to_library(&templates_dir, &raw, &preset_gov_gbt9704(), "existing");
    let bytes = template_pkg::load_dotx_bytes(&templates_dir, &library_entry.id)
        .unwrap()
        .unwrap();
    let path = dir.path().join("reference.dotx");
    fs::write(&path, &bytes).unwrap();
    let shell = template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    assert!(shell.existing_meta.is_some());
    assert!(library_entry.role_map.h1.is_some());

    // No manual changes: using the embedded base would patch the section geometry
    // to the chosen profile, even though the user never edited page setup.
    let mut chosen = preset_modern_report();
    chosen.page.margin_top_mm = 40.0;
    for cached in [None, Some(shell.clone())] {
        let mut req = default_save_req(None, None, "manual", chosen.clone());
        req.base_profile = Some(chosen.clone());
        req.source_file_path = cached.is_none().then(|| path.to_string_lossy().to_string());
        req.zone_selection = Some(crate::models::StudioZoneSelection::AutoCompat);
        let saved = save_studio_template_with_override_inner(&templates_dir, req, cached).unwrap();
        assert_eq!(saved.entry.role_map, DotxRoleMap::default());
        assert_eq!(saved.entry.profile.page.margin_top_mm, 40.0);
        let saved_bytes = template_pkg::load_dotx_bytes(&templates_dir, &saved.entry.id)
            .unwrap()
            .unwrap();
        let saved_shell = template_pkg::sanitize_dotx_bytes(&saved_bytes).unwrap();
        assert_eq!(saved_shell.slot_sect_pr_xml, shell.slot_sect_pr_xml);
    }
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn studio_native_heading_zero_survives_save_reopen_and_unrelated_edits() {
    use crate::models::{DocBlock, DocDocument};
    use std::io::Read;
    let dir = TempTestDir::new("studio_native_indent");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();
    let raw = build_rich_three_section_dotx(false, false, false, false);
    let shell = template_pkg::sanitize_dotx_bytes(&raw).unwrap();
    let mut base = preset_modern_report();
    base.typography.h1.first_line_indent_chars = 2.0;
    let mut style = base.clone();
    style.typography.h1.first_line_indent_chars = 0.0;
    let mut req = default_save_req(None, None, "manual", style);
    req.heading_numbering_mode = Some("native".into());
    req.base_profile = Some(base);
    req.zone_selection = Some(crate::models::StudioZoneSelection::AutoCompat);
    let mut entry = save_studio_template_with_override_inner(&templates_dir, req, Some(shell))
        .unwrap()
        .entry;
    for step in 0..3 {
        if step > 0 {
            let mut next = entry.profile.clone();
            if step == 1 {
                next.typography.h1.space_before_pt = 13.5;
            } else {
                next.typography.h1.first_line_indent_chars = 1.25;
            }
            let req = default_save_req(Some(entry.id), entry.template_revision, "updated", next);
            entry = save_studio_template_inner(&templates_dir, req)
                .unwrap()
                .entry;
        }
        let bytes = template_pkg::load_dotx_bytes(&templates_dir, &entry.id)
            .unwrap()
            .unwrap();
        let reopened = template_pkg::read_dotx_entry_from_bytes(&bytes).unwrap();
        assert!(reopened.role_map.h1.is_none());
        let report = reopened.double_numbering.unwrap();
        let hit = report
            .affected_roles
            .iter()
            .find(|hit| hit.role == "h1")
            .unwrap();
        assert_eq!(hit.explicit_zero_indent, (step < 2).then_some(true));
        let doc = DocDocument {
            id: "doc".into(),
            title: "Example".into(),
            style_profile_id: reopened.id,
            fields: None,
            updated_at: "2026-12-18T00:00:00Z".into(),
            blocks: vec![DocBlock::Heading {
                id: "h".into(),
                level: 1,
                text: "GeneratedHeading".into(),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
                num_prefix: None,
            }],
        };
        let out = crate::docx_compiler::compile_docx_bytes_with_native_shell(
            &doc,
            &reopened.profile,
            &bytes,
            None,
            None,
            None,
        )
        .unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(out)).unwrap();
        let mut xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        let p = xml
            .split("</w:p>")
            .find(|p| p.contains("GeneratedHeading"))
            .unwrap();
        assert!(p.contains(r#"<w:pStyle w:val="Heading1"/>"#));
        if step < 2 {
            assert!(p.contains(r#"<w:ind w:firstLineChars="0" w:firstLine="0"/>"#));
        } else {
            assert!(p.contains(r#"w:firstLineChars="125""#));
        }
    }
}

#[test]
fn save_studio_bake_roundtrips_and_preserves_cover_suffix_and_numbering() {
    let dir = TempTestDir::new("studio_bake_roundtrip");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let raw = build_rich_three_section_dotx(false, false, false, false);
    let base_entry =
        import_raw_dotx_to_library(&templates_dir, &raw, &preset_gov_gbt9704(), "三节母版");
    let before_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    let before_shell = template_pkg::sanitize_dotx_bytes(&before_bytes).unwrap();

    let mut eff = base_entry.profile.clone();
    // Mutate body (Normal), testing basedOn cascade isolation on Heading1/Heading2
    eff.typography.body.font_zh = "宋体".to_string();
    eff.typography.body.font_en = "Calibri".to_string();
    eff.typography.body.size_pt = 11.5;
    eff.typography.body.color = "#223344".to_string();
    eff.typography.body.align = "left".to_string();
    eff.typography.body.line_spacing_value = 1.65;
    eff.typography.body.space_after_pt = 10.0;
    eff.typography.body.first_line_indent_chars = 0.0;
    // Toggle off bold/keep_with_next/border_bottom on h1 while enabling italic & shading
    eff.typography.h1.bold = false;
    eff.typography.h1.italic = true;
    eff.typography.h1.keep_with_next = Some(false);
    eff.typography.h1.border_bottom = Some(false);
    eff.typography.h1.background_color = Some("#EAECEF".to_string());
    // Table border & padding
    eff.table.border_color = "#DC2626".to_string();
    eff.table.cell_padding_pt = 6.0;
    // Body-slot page margins
    eff.page.margin_top_mm = 30.0;
    eff.page.margin_left_mm = 32.0;

    let mut req = default_save_req(
        Some(base_entry.id.clone()),
        base_entry.template_revision.clone(),
        "三节母版已烘焙",
        eff.clone(),
    );
    req.heading_numbering_mode = Some("native".to_string());
    let saved = save_studio_template_inner(&templates_dir, req).unwrap();

    assert!(saved.applied_to_library);
    assert!(!saved.header_footer_locked);
    // The unstyled cover and signature still inherit Normal. Keep Normal
    // intact and bind only generated body text to the edited derivative.
    assert_eq!(saved.split_roles.len(), 1);
    let split = &saved.split_roles[0];
    assert_eq!(split.role, "body");
    assert_eq!(split.original_style_id, "Normal");
    assert_eq!(split.derived_style_id, "OneDocBody");
    assert_eq!(saved.entry.role_map.body.as_deref(), Some("OneDocBody"));

    let after_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    let after_shell = template_pkg::sanitize_dotx_bytes(&after_bytes).unwrap();

    let normal_style = |shell: &crate::template_pkg::SanitizedDotxShell| {
        shell
            .styles_xml
            .as_ref()
            .unwrap()
            .split_once(r#"w:styleId="Normal""#)
            .unwrap()
            .1
            .split_once("</w:style>")
            .unwrap()
            .0
            .to_owned()
    };
    assert_eq!(normal_style(&after_shell), normal_style(&before_shell));
    // Cover prefix_xml, trailing suffix 3rd-section sect_pr_xml, and numbering.xml stay byte-identical
    assert_eq!(after_shell.prefix_xml, before_shell.prefix_xml);
    assert_eq!(after_shell.sect_pr_xml, before_shell.sect_pr_xml);
    assert_eq!(after_shell.numbering_xml, before_shell.numbering_xml);
    assert!(after_shell
        .styles_xml
        .as_deref()
        .unwrap()
        .contains("<w:numPr>"));

    // Inspect with a deliberately different fallback preset to ensure OOXML itself encodes every change
    let reinspected = docx_inspector::inspect_sanitized_dotx_shell(
        &after_shell,
        &preset_modern_report(),
        "ignore",
    )
    .unwrap();
    assert_eq!(reinspected.role_map.body, saved.entry.role_map.body);
    assert_eq!(reinspected.profile.typography.body.font_zh, "宋体");
    assert_eq!(reinspected.profile.typography.body.font_en, "Calibri");
    assert!((reinspected.profile.typography.body.size_pt - 11.5).abs() < 0.2);
    assert_eq!(reinspected.profile.typography.body.color, "#223344");
    assert_eq!(reinspected.profile.typography.body.align, "left");
    assert!((reinspected.profile.typography.body.line_spacing_value - 1.65).abs() < 0.05);
    assert!((reinspected.profile.typography.body.space_after_pt - 10.0).abs() < 0.5);
    assert!((reinspected.profile.typography.body.first_line_indent_chars - 0.0).abs() < 0.05);

    // Child Heading1 keeps its intended size/color via basedOn cascade delta, and toggles off/on attrs
    assert_eq!(
        reinspected.profile.typography.h1.font_zh,
        eff.typography.h1.font_zh
    );
    assert_eq!(
        reinspected.profile.typography.h1.color,
        eff.typography.h1.color
    );
    assert!(!reinspected.profile.typography.h1.bold);
    assert!(reinspected.profile.typography.h1.italic);
    assert_ne!(reinspected.profile.typography.h1.keep_with_next, Some(true));
    assert_ne!(reinspected.profile.typography.h1.border_bottom, Some(true));
    assert_eq!(
        reinspected
            .profile
            .typography
            .h1
            .background_color
            .as_deref(),
        Some("#EAECEF")
    );

    assert_eq!(reinspected.profile.table.border_color, "#DC2626");
    assert!((reinspected.profile.table.cell_padding_pt - 6.0).abs() < 0.25);
    assert!((reinspected.profile.page.margin_top_mm - 30.0).abs() < 0.5);
    assert!((reinspected.profile.page.margin_left_mm - 32.0).abs() < 0.5);

    let read_entry = template_pkg::read_dotx_entry_from_bytes(&after_bytes).unwrap();
    assert_eq!(read_entry.shell_refreshed, None);
    let (_, refreshed_entry) = docx_inspector::import_or_refresh_dotx_package(
        &after_bytes,
        &preset_modern_report(),
        &saved.entry.name,
        Some(&templates_dir),
        None,
        Some(&saved.entry.name),
    )
    .unwrap();
    assert_eq!(refreshed_entry.shell_refreshed, None);
}

#[test]
fn shared_style_guard_hf_lock_cas_and_builtin_export_work() {
    let dir = TempTestDir::new("studio_guards_and_export");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    // 1. Shared-style conflict guard + collision-free OneDocCaption_2 split
    let raw = build_rich_three_section_dotx(true, true, true, false);
    let base_entry =
        import_raw_dotx_to_library(&templates_dir, &raw, &preset_gov_gbt9704(), "冲突锁模板");
    let before_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    let before_shell = template_pkg::sanitize_dotx_bytes(&before_bytes).unwrap();

    let mut shared_rm: DotxRoleMap = base_entry.role_map.clone();
    shared_rm.quote = Some("SharedPara".to_string());
    shared_rm.caption = Some("SharedPara".to_string());

    let mut eff = base_entry.profile.clone();
    eff.typography.quote.size_pt = 13.0;
    eff.typography.caption.size_pt = 9.0;
    eff.typography.caption.italic = true;
    eff.header_footer.header_text = "试图覆盖复杂页眉".to_string();

    // Default Reject strategy rejects shared style conflict
    let mut reject_req = default_save_req(
        Some(base_entry.id.clone()),
        base_entry.template_revision.clone(),
        "冲突测试",
        eff.clone(),
    );
    reject_req.role_map = Some(shared_rm.clone());
    let err_conflict = save_studio_template_inner(&templates_dir, reject_req).unwrap_err();
    assert!(err_conflict.contains("[SHARED_STYLE_CONFLICT]"));

    // SplitDerived keeps quote (higher priority than caption) on SharedPara, splits caption -> OneDocCaption_2
    // Complex header stays locked and preserves headers XML byte-for-byte with warning
    let mut split_req = default_save_req(
        Some(base_entry.id.clone()),
        base_entry.template_revision.clone(),
        "冲突拆分测试",
        eff,
    );
    split_req.role_map = Some(shared_rm);
    split_req.shared_style_conflict_strategy = Some("split_derived".to_string());
    let split_res = save_studio_template_inner(&templates_dir, split_req).unwrap();
    assert_eq!(split_res.split_roles.len(), 1);
    assert_eq!(split_res.split_roles[0].role, "caption");
    assert_eq!(split_res.split_roles[0].original_style_id, "SharedPara");
    assert_eq!(split_res.split_roles[0].derived_style_id, "OneDocCaption_2");
    assert_eq!(
        split_res.entry.role_map.quote.as_deref(),
        Some("SharedPara")
    );
    assert_eq!(
        split_res.entry.role_map.caption.as_deref(),
        Some("OneDocCaption_2")
    );
    assert!(split_res.header_footer_locked);
    assert!(split_res
        .warnings
        .iter()
        .any(|w| w.contains("在 Word 中微调")));

    let after_bytes = template_pkg::load_dotx_bytes(&templates_dir, &base_entry.id)
        .unwrap()
        .unwrap();
    let after_shell = template_pkg::sanitize_dotx_bytes(&after_bytes).unwrap();
    assert_eq!(after_shell.headers, before_shell.headers);
    assert_eq!(after_shell.footers, before_shell.footers);

    // 2. CAS conflict rejected with [TEMPLATE_CAS_CONFLICT]
    let stale_req = default_save_req(
        Some(base_entry.id.clone()),
        base_entry.template_revision.clone(),
        "过期提交",
        base_entry.profile.clone(),
    );
    let err_cas = save_studio_template_inner(&templates_dir, stale_req).unwrap_err();
    assert!(err_cas.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));

    // 3. Built-in readonly + export_odtpl_template_inner (built-in & custom)
    let builtin_req = default_save_req(
        Some("gov-gbt9704".to_string()),
        None,
        "禁止覆盖内置",
        preset_gov_gbt9704(),
    );
    let err_builtin = save_studio_template_inner(&templates_dir, builtin_req).unwrap_err();
    assert!(err_builtin.contains("[BUILTIN_READONLY]"));

    let out_builtin = dir.path().join("builtin.odtpl");
    export_odtpl_template_inner(
        &templates_dir,
        "gov-gbt9704",
        &out_builtin.to_string_lossy(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let exported_bytes = fs::read(&out_builtin).unwrap();
    template_pkg::validate_managed_odtpl_bytes(&exported_bytes).unwrap();

    let mut wrong_profile = preset_gov_gbt9704();
    wrong_profile.id = "wrong-id".to_string();
    assert!(export_odtpl_template_inner(
        &templates_dir,
        "academic-thesis",
        &dir.path().join("bad.odtpl").to_string_lossy(),
        None,
        Some(&wrong_profile),
        None,
        None,
    )
    .is_err());

    let out_custom = dir.path().join("custom.odtpl");
    export_odtpl_template_inner(
        &templates_dir,
        &split_res.entry.id,
        &out_custom.to_string_lossy(),
        split_res.entry.template_revision.as_deref(),
        None,
        None,
        None,
    )
    .unwrap();
    let custom_exported = fs::read(&out_custom).unwrap();
    template_pkg::validate_managed_odtpl_bytes(&custom_exported).unwrap();
}

#[test]
fn mode_a_inplace_save_re_zones_shell_from_source_file_and_enforces_cas() {
    let dir = TempTestDir::new("mode_a_inplace_rezone");
    let templates_dir = dir.path().join("templates");
    fs::create_dir_all(&templates_dir).unwrap();

    let ct = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-officedocument.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style></w:styles>";
    let doc_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>FIXED_COVER_BLOCK</w:t></w:r></w:p><w:p><w:r><w:t>MID_CHAPTER_ONE</w:t></w:r></w:p><w:p><w:r><w:t>TAIL_APPENDIX_BLOCK</w:t></w:r></w:p><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:body></w:document>";
    let src_bytes = build_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/document.xml", doc_xml.as_bytes()),
    ]);
    let src_path = dir.path().join("source.docx");
    fs::write(&src_path, &src_bytes).unwrap();
    let src_str = src_path.to_string_lossy().to_string();

    let mut req1 = default_save_req(None, None, "动态重分区母版", preset_gov_gbt9704());
    req1.source_file_path = Some(src_str.clone());
    req1.zone_selection = Some(crate::models::StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 1,
        end_child_idx_exclusive: 2,
        excluded_ranges: vec![],
    });
    let res1 = save_studio_template_inner(&templates_dir, req1).unwrap();
    let shell1 = template_pkg::sanitize_dotx_bytes(
        &template_pkg::load_dotx_bytes(&templates_dir, &res1.entry.id)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert!(shell1.prefix_xml.contains("FIXED_COVER_BLOCK"));
    assert!(!shell1.prefix_xml.contains("MID_CHAPTER_ONE"));
    assert!(shell1.suffix_xml.contains("TAIL_APPENDIX_BLOCK"));

    // Stale CAS revision MUST still reject even when re-zoning with source_file_path
    let mut bad_cas = default_save_req(
        Some(res1.entry.id.clone()),
        Some("rev-stale".to_string()),
        "动态重分区母版",
        res1.entry.profile.clone(),
    );
    bad_cas.source_file_path = Some(src_str.clone());
    bad_cas.zone_selection = Some(crate::models::StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 3,
        excluded_ranges: vec![],
    });
    let cas_err = save_studio_template_inner(&templates_dir, bad_cas).unwrap_err();
    assert!(cas_err.contains(template_pkg::TEMPLATE_CAS_CONFLICT_CODE));

    // Mode A in-place re-zoning [2, 3) moves MID_CHAPTER_ONE into prefix and clears suffix
    let mut req2 = default_save_req(
        Some(res1.entry.id.clone()),
        res1.entry.template_revision.clone(),
        "动态重分区母版",
        res1.entry.profile.clone(),
    );
    req2.source_file_path = Some(src_str.clone());
    req2.zone_selection = Some(crate::models::StudioZoneSelection::UserTopLevelRange {
        start_child_idx: 2,
        end_child_idx_exclusive: 3,
        excluded_ranges: vec![],
    });
    let res2 = save_studio_template_inner(&templates_dir, req2).unwrap();
    assert_eq!(res2.entry.id, res1.entry.id);
    assert_ne!(res2.entry.shell_hash, res1.entry.shell_hash);
    assert_ne!(res2.entry.template_revision, res1.entry.template_revision);

    let shell2 = template_pkg::sanitize_dotx_bytes(
        &template_pkg::load_dotx_bytes(&templates_dir, &res2.entry.id)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shell2.existing_item_id, shell1.existing_item_id);
    assert!(shell2.prefix_xml.contains("FIXED_COVER_BLOCK"));
    assert!(shell2.prefix_xml.contains("MID_CHAPTER_ONE"));
    assert!(!shell2.suffix_xml.contains("TAIL_APPENDIX_BLOCK"));

    // Mode A switch to StyleOnly clears fixed zones completely while preserving identity
    let mut req3 = default_save_req(
        Some(res2.entry.id.clone()),
        res2.entry.template_revision.clone(),
        "动态重分区母版",
        res2.entry.profile.clone(),
    );
    req3.source_file_path = Some(src_str);
    req3.zone_selection = Some(crate::models::StudioZoneSelection::StyleOnly);
    let res3 = save_studio_template_inner(&templates_dir, req3).unwrap();
    assert_eq!(res3.entry.id, res1.entry.id);
    assert_eq!(
        res3.entry.slot_meta.as_ref().map(|m| m.kind),
        Some(crate::models::TemplateSlotKind::StyleOnly)
    );
    let shell3 = template_pkg::sanitize_dotx_bytes(
        &template_pkg::load_dotx_bytes(&templates_dir, &res3.entry.id)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shell3.existing_item_id, shell1.existing_item_id);
    assert!(shell3.prefix_xml.is_empty());
    assert!(shell3.suffix_xml.is_empty());
}
