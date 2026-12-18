use super::attach_align::align_saved_template_with_source;
use super::body_regions::SlotExtractionRequest;
use super::field_anchors::classify_fixed_zone_reload_fields;
use super::sanitizer::sanitize_source_word_bytes_with_mode;
use super::shell_hash::compute_shell_hash;
use crate::models::{AttachExemplarAlignRequest, StudioZoneSelection};
use crate::style_store::presets::preset_gov_gbt9704;
use std::collections::HashMap;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn make_attach_test_docx(body_inner: &str, headers: &[(&str, &str)]) -> Vec<u8> {
    let ct_extras: String = headers
        .iter()
        .map(|(name, _)| {
            format!(
                r#"<Override PartName="/{name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>"#
            )
        })
        .collect();
    let ct = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>{ct_extras}</Types>"#
    );
    let root_rels = br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let mut doc_rels_items = String::from(
        r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#,
    );
    for (idx, (name, _)) in headers.iter().enumerate() {
        let target = name.strip_prefix("word/").unwrap_or(name);
        doc_rels_items.push_str(&format!(
            r#"<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="{target}"/>"#,
            idx + 2
        ));
    }
    let doc_rels = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{doc_rels_items}</Relationships>"#
    );
    let mut hdr_refs = String::new();
    for (idx, _) in headers.iter().enumerate() {
        hdr_refs.push_str(&format!(
            r#"<w:headerReference w:type="default" r:id="rId{}"/>"#,
            idx + 2
        ));
    }
    let doc_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>{body_inner}<w:sectPr>{hdr_refs}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#
    );
    let styles = br#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;

    let mut cur = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cur);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(ct.as_bytes()).unwrap();
        zip.start_file("_rels/.rels", opts).unwrap();
        zip.write_all(root_rels).unwrap();
        zip.start_file("word/_rels/document.xml.rels", opts)
            .unwrap();
        zip.write_all(doc_rels.as_bytes()).unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(doc_xml.as_bytes()).unwrap();
        zip.start_file("word/styles.xml", opts).unwrap();
        zip.write_all(styles).unwrap();
        for (name, h_xml) in headers {
            let wrapped = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">{h_xml}</w:hdr>"#
            );
            zip.start_file(*name, opts).unwrap();
            zip.write_all(wrapped.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    cur.into_inner()
}

#[test]
fn test_attach_align_exact_match_retains_overrides_and_fields() {
    let source = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>红头文件 {{doc_no}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>发布机关：{{org}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文第一段</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文第二段</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>落款：{{author}}</w:t></w:r></w:p>"#,
        ),
        &[(
            "word/header1.xml",
            r#"<w:p><w:r><w:t>内部审阅 {{hdr_tag}}</w:t></w:r></w:p>"#,
        )],
    );
    let saved_shell = sanitize_source_word_bytes_with_mode(
        &source,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 4,
            excluded_ranges: vec![],
        },
    )
    .unwrap();
    let saved_profile = preset_gov_gbt9704();
    let mut draft = saved_profile.clone();
    draft.typography.body.size_pt = 13.5;
    draft.page.margin_top_mm = 30.0;

    let report = align_saved_template_with_source(
        &saved_shell,
        Some(&saved_profile),
        &source,
        &AttachExemplarAlignRequest {
            zone_selection: Some(StudioZoneSelection::UserTopLevelRange {
                start_child_idx: 2,
                end_child_idx_exclusive: 4,
                excluded_ranges: vec![],
            }),
            source_file_path: "exemplar.docx".to_string(),
            template_id: None,
            expected_shell_hash: Some(compute_shell_hash(&saved_shell)),
            current_draft: Some(draft.clone()),
            manual_override_pointers: vec!["/typography/body/sizePt".to_string()],
            existing_field_keys: vec![
                "doc_no".to_string(),
                "org".to_string(),
                "author".to_string(),
                "hdr_tag".to_string(),
            ],
        },
    )
    .unwrap();

    assert_eq!(report.status, "aligned");
    assert!(report.shell_hash_matched);
    assert!(report.preserved_override_count >= 2);
    assert!(report
        .preserved_override_pointers
        .contains(&"/typography/body/sizePt".to_string()));
    assert_eq!(
        report.preserved_field_keys,
        vec!["doc_no", "org", "author", "hdr_tag"]
    );
    assert!(report.unmatched_field_keys.is_empty());
    assert!(serde_json::to_value(&report)
        .unwrap()
        .get("suggestedZoneSelection")
        .is_none());
    let unassigned = align_saved_template_with_source(
        &saved_shell,
        Some(&saved_profile),
        &source,
        &AttachExemplarAlignRequest {
            current_draft: Some(draft.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!unassigned.shell_hash_matched);
    assert!(unassigned.aligned_shell_hash.is_none());
    assert_eq!(unassigned.status, "partial");
    assert!(unassigned.summary.contains("仅供对照"));
    assert!(unassigned
        .field_items
        .iter()
        .all(|item| item.status == "needs_review"));
    assert!(unassigned
        .review_items
        .iter()
        .all(|item| item.kind != "field_in_body_zone"));
    assert_eq!(unassigned.unmatched_field_keys, report.preserved_field_keys);
    assert_eq!(
        serde_json::to_value(&unassigned.reconciled_profile).unwrap(),
        serde_json::to_value(draft).unwrap()
    );
    assert_eq!(
        report
            .reconciled_profile
            .as_ref()
            .unwrap()
            .typography
            .body
            .size_pt,
        13.5
    );
}

#[test]
fn test_attach_align_partial_and_divergent_keep_overrides_and_report_review() {
    let base_source = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>红头文件 {{doc_no}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>密级：{{secret}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文核心内容</w:t></w:r></w:p>"#,
        ),
        &[],
    );
    let saved_shell = sanitize_source_word_bytes_with_mode(
        &base_source,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 2,
            end_child_idx_exclusive: 3,
            excluded_ranges: vec![],
        },
    )
    .unwrap();

    let saved_profile = preset_gov_gbt9704();
    let mut draft = saved_profile.clone();
    draft.typography.h1.size_pt = 20.0;

    let shifted_source = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>新增封面前言</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>红头文件 {{doc_no}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>密级：____</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文第一段</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文第二段</w:t></w:r></w:p>"#,
        ),
        &[],
    );

    let partial = align_saved_template_with_source(
        &saved_shell,
        Some(&saved_profile),
        &shifted_source,
        &AttachExemplarAlignRequest {
            zone_selection: Some(StudioZoneSelection::UserTopLevelRange {
                start_child_idx: 3,
                end_child_idx_exclusive: 5,
                excluded_ranges: vec![],
            }),
            source_file_path: "shifted.docx".to_string(),
            template_id: None,
            expected_shell_hash: None,
            current_draft: Some(draft.clone()),
            manual_override_pointers: vec!["/typography/h1/sizePt".to_string()],
            existing_field_keys: vec!["doc_no".to_string(), "secret".to_string()],
        },
    )
    .unwrap();

    assert_eq!(partial.status, "partial");
    assert!(partial
        .summary
        .contains("已保留既有手调与字段，请核对差异项"));
    assert_eq!(partial.preserved_field_keys, vec!["doc_no"]);
    assert_eq!(partial.unmatched_field_keys, vec!["secret"]);
    let secret_review = partial
        .field_items
        .iter()
        .find(|f| f.key == "secret")
        .unwrap();
    assert!(secret_review.detail.contains("补标"));
    assert!(!partial.review_items.is_empty());
    assert!(partial.preserved_override_count >= 1);
    assert!(serde_json::to_value(&partial)
        .unwrap()
        .get("suggestedZoneSelection")
        .is_none());
    assert!(!partial.shell_hash_matched);

    let unrelated_source = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>年度销售会议纪要</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>第一项议题讨论记录</w:t></w:r></w:p>"#,
        ),
        &[],
    );
    let divergent = align_saved_template_with_source(
        &saved_shell,
        Some(&saved_profile),
        &unrelated_source,
        &AttachExemplarAlignRequest {
            zone_selection: Some(StudioZoneSelection::UserTopLevelRange {
                start_child_idx: 0,
                end_child_idx_exclusive: 2,
                excluded_ranges: vec![],
            }),
            source_file_path: "unrelated.docx".to_string(),
            template_id: None,
            expected_shell_hash: None,
            current_draft: Some(draft),
            manual_override_pointers: vec!["/typography/h1/sizePt".to_string()],
            existing_field_keys: vec!["doc_no".to_string(), "secret".to_string()],
        },
    )
    .unwrap();

    assert_eq!(divergent.status, "divergent");
    assert!(divergent
        .summary
        .contains("已保留既有手调与字段，请核对差异项"));
    assert_eq!(divergent.unmatched_field_keys, vec!["doc_no", "secret"]);
    assert!(divergent.preserved_override_count >= 1);
}

#[test]
fn test_field_anchors_classify_matched_relocated_and_invalidated() {
    let base_doc = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>文号：{{doc_no}} 编号</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>发布机关：{{org}} 办公厅</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>密级：{{secret}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>签发：{{signer}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文占位</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>日期：{{date}}</w:t></w:r></w:p>"#,
        ),
        &[(
            "word/header1.xml",
            r#"<w:p><w:r><w:t>页眉 {{hdr_title}}</w:t></w:r></w:p>"#,
        )],
    );
    let base_shell = sanitize_source_word_bytes_with_mode(
        &base_doc,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 4,
            end_child_idx_exclusive: 5,
            excluded_ranges: vec![],
        },
    )
    .unwrap();

    let edited_doc = make_attach_test_docx(
        concat!(
            r#"<w:p><w:r><w:t>文号：{{doc_no}} 编号</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>前置说明段落</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>承办部门：{{org}} 专班</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>密级：{secret}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>签发：王主任</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>新增字段 {{extra_note}}</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>正文占位</w:t></w:r></w:p>"#,
            r#"<w:p><w:r><w:t>日期：{{date}}</w:t></w:r></w:p>"#,
        ),
        &[(
            "word/header1.xml",
            r#"<w:p><w:r><w:t>页眉 {{hdr_title}}</w:t></w:r></w:p>"#,
        )],
    );
    let cand_shell = sanitize_source_word_bytes_with_mode(
        &edited_doc,
        SlotExtractionRequest::UserTopLevelRange {
            start_child_idx: 6,
            end_child_idx_exclusive: 7,
            excluded_ranges: vec![],
        },
    )
    .unwrap();

    let mut filled = HashMap::new();
    filled.insert("signer".to_string(), "李某".to_string());
    let report =
        classify_fixed_zone_reload_fields(&base_shell, &cand_shell, Some(&filled)).unwrap();

    let matched_keys: Vec<&str> = report.matched.iter().map(|i| i.key.as_str()).collect();
    let relocated_keys: Vec<&str> = report
        .needs_relocation
        .iter()
        .map(|i| i.key.as_str())
        .collect();
    let invalidated_keys: Vec<&str> = report.invalidated.iter().map(|i| i.key.as_str()).collect();

    assert_eq!(matched_keys, vec!["doc_no", "date", "hdr_title"]);
    assert_eq!(relocated_keys, vec!["org"]);
    assert_eq!(invalidated_keys, vec!["secret", "signer"]);
    assert_eq!(report.added_keys, vec!["extra_note"]);

    let secret_item = report
        .invalidated
        .iter()
        .find(|i| i.key == "secret")
        .unwrap();
    assert!(
        secret_item.clue_summary.contains("损坏") || secret_item.clue_summary.contains("secret}}")
    );
    let signer_item = report
        .invalidated
        .iter()
        .find(|i| i.key == "signer")
        .unwrap();
    assert!(signer_item.affected_filled);
}
