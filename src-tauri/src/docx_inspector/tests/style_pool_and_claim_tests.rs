use std::collections::{BTreeMap, HashMap};

use super::super::double_numbering::{
    detect_double_heading_numbering, detect_double_heading_numbering_with_samples,
};
use super::super::numbering_parse::parse_numbering_xml;
use super::super::styles_xml::parse_styles_xml;
use super::super::theme::ThemeInfo;
use super::super::*;
use super::helpers::write_synthetic_docx;
use crate::models::{
    DotxRoleMap, HeadingNumbering, RoleStyleClaimAssignment, StyleClaimApplyMode,
    StyleClaimApplyRequest, StyleClaimPlanRequest, StyleClaimSubmission,
};
use crate::style_store::presets::{preset_gov_gbt9704, preset_modern_report};
use crate::style_store::{apply_style_claim, plan_style_claim, CANONICAL_CLAIM_ROLES};
use crate::test_support::TempTestDir;

fn build_rich_exemplar_docx(path: &std::path::Path) {
    let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Calibri"/><w:sz w:val="21"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="SubStyleA">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/><w:color w:val="1E3A8A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LegacyH2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="楷体"/><w:b w:val="0"/><w:sz w:val="27"/><w:color w:val="334155"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Caption">
    <w:name w:val="Caption"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="18"/></w:rPr>
  </w:style>
  <w:style w:type="table" w:styleId="CorpGrid">
    <w:name w:val="Corp Grid"/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="20"/><w:color w:val="FFFFFF"/></w:rPr>
      <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
    </w:tblStylePr>
  </w:style>
</w:styles>"#;

    let ftr_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">年度立项报告    </w:t></w:r>
    <w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>
  </w:p>
</w:ftr>"#;

    // Long body paragraph (> 60 chars) + newlines normalized to verify single-line <= 60 chars sampleExcerpt
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 项目立项背景与意义</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="SubStyleA"/></w:pPr><w:r><w:t>1.1 研究背景与现状</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="SubStyleA"/></w:pPr><w:r><w:t>1.2 总体研究思路</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="LegacyH2"/></w:pPr><w:r><w:t>1.3 核心攻关目标</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>围绕国家重大战略需求与行业共性技术瓶颈，本项目拟构建高精度文档智能排版与格式治理引擎，显著提升跨平台协同效率与规范一致性。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>第二段正文继续验证出现次数统计准确性与范文样例抽取稳定性。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:i/><w:color w:val="64748B"/><w:sz w:val="21"/></w:rPr><w:t>直接格式补充说明：本段落用于测试未命名直接格式卡片，且故意设置较长文本以免被误判为三级标题或题注。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr><w:tblStyle w:val="CorpGrid"/></w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>指标名称</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>目标值</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>样式一致性</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>100%</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>解析耗时</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>12ms</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId2"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

    write_synthetic_docx(
        path,
        &[
            ("word/_rels/document.xml.rels", rels_xml),
            ("word/styles.xml", styles_xml),
            ("word/footer1.xml", ftr_xml),
            ("word/document.xml", doc_xml),
        ],
    );
}

#[test]
fn test_exemplar_style_pool_excerpts_counts_table_split_and_fallbacks() {
    let tmp = TempTestDir::new("onedoc_style_pool_rich");
    let docx_path = tmp.path().join("rich_exemplar.docx");
    build_rich_exemplar_docx(&docx_path);

    let analysis =
        analyze_docx_styles(docx_path.to_str().unwrap(), preset_modern_report()).unwrap();
    let pool = analysis
        .style_pool
        .as_ref()
        .expect("analyze_docx_styles must populate style_pool");
    assert!(
        pool.cards.iter().all(|c| !c.display_name.contains('·')),
        "exemplar style pool card display names must not contain middle-dot separators"
    );

    // Body card: single-line sampleExcerpt <= 60 chars and occurrenceCount == 2
    let body_card = pool
        .cards
        .iter()
        .find(|c| c.auto_assigned_roles.contains(&"body".to_string()))
        .expect("body card present");
    assert_eq!(body_card.occurrence_count, 2);
    assert!(!body_card.sample_excerpt.contains('\n'));
    assert!(
        body_card.sample_excerpt.chars().count() <= 60,
        "sampleExcerpt must be <= 60 chars, got {}",
        body_card.sample_excerpt.chars().count()
    );
    assert_eq!(body_card.word_style_id.as_deref(), Some("Normal"));

    // Distinct tableHeader and tableBody cards
    let tbl_header = pool
        .cards
        .iter()
        .find(|c| c.source_kind == "tableHeader")
        .expect("tableHeader card present");
    let tbl_body = pool
        .cards
        .iter()
        .find(|c| c.source_kind == "tableBody")
        .expect("tableBody card present");
    assert_ne!(tbl_header.source_style_id, tbl_body.source_style_id);
    assert_eq!(tbl_header.occurrence_count, 1);
    assert_eq!(tbl_body.occurrence_count, 2);
    assert!(tbl_header.sample_excerpt.contains("指标名称"));
    assert!(tbl_body.sample_excerpt.contains("样式一致性"));
    assert_eq!(tbl_header.header_bg.as_deref(), Some("#1E3A8A"));
    assert_eq!(tbl_header.word_style_id.as_deref(), Some("CorpGrid"));
    assert_eq!(tbl_body.word_style_id.as_deref(), Some("CorpGrid"));

    // headerFooter card detected
    let hf_card = pool
        .cards
        .iter()
        .find(|c| c.source_kind == "headerFooter")
        .expect("headerFooter card present");
    assert!(hf_card.sample_excerpt.contains("年度立项报告"));
    assert!((hf_card.preview_spec.size_pt - 9.0).abs() < 0.1);

    // Unused Heading3/Caption in styles.xml must NOT be fabricated as matched when absent in body!
    let h3_slot = pool
        .role_slots
        .iter()
        .find(|s| s.role == "h3")
        .expect("h3 core slot present");
    assert!(h3_slot.preset_fallback);
    assert!(h3_slot.assigned_source_style_ids.is_empty());

    let caption_slot = pool
        .role_slots
        .iter()
        .find(|s| s.role == "caption")
        .expect("caption core slot present");
    assert!(caption_slot.preset_fallback);

    // Multiple h2 styles detected -> needsConfirmation = true and primarySourceStyleId picked
    let h2_slot = pool
        .role_slots
        .iter()
        .find(|s| s.role == "h2")
        .expect("h2 slot present");
    assert_eq!(h2_slot.assigned_source_style_ids.len(), 2);
    assert!(h2_slot.needs_confirmation);
    assert_eq!(
        h2_slot.primary_source_style_id.as_deref(),
        Some("para:SubStyleA")
    );
    assert!(pool.pending_confirm_count >= 2); // h2 conflict + unassigned direct cluster

    // Plain document with zero tables & zero headers/footers must NOT fabricate table or hf cards
    let plain_docx = tmp.path().join("plain_no_tables.docx");
    let plain_styles = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Table Normal"/></w:style>
</w:styles>"#;
    let plain_doc = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>纯正文段落，无表格无页眉页脚。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    write_synthetic_docx(
        &plain_docx,
        &[
            (
                "word/_rels/document.xml.rels",
                r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#,
            ),
            ("word/styles.xml", plain_styles),
            ("word/document.xml", plain_doc),
        ],
    );
    let plain_analysis =
        analyze_docx_styles(plain_docx.to_str().unwrap(), preset_gov_gbt9704()).unwrap();
    let plain_pool = plain_analysis.style_pool.unwrap();
    assert!(!plain_pool.cards.iter().any(|c| matches!(
        c.source_kind.as_str(),
        "tableHeader" | "tableBody" | "headerFooter"
    )));
    for role in ["tableHeader", "tableBody", "headerFooter", "h1", "caption"] {
        let slot = plain_pool
            .role_slots
            .iter()
            .find(|s| s.role == role)
            .unwrap();
        assert!(slot.preset_fallback, "{role} must have presetFallback=true");
    }
}

#[test]
fn test_claim_many_to_one_one_to_many_validation_and_incremental_modes() {
    let tmp = TempTestDir::new("onedoc_style_claim_ops");
    let docx_path = tmp.path().join("rich_claim.docx");
    build_rich_exemplar_docx(&docx_path);

    let analysis =
        analyze_docx_styles(docx_path.to_str().unwrap(), preset_modern_report()).unwrap();
    let pool = analysis.style_pool.expect("pool present");
    let mut current_draft = preset_modern_report();
    // Simulate a manual tweak on h1 sizePt and fontZh
    current_draft.typography.h1.size_pt = 19.5;
    current_draft.typography.h1.font_zh = "楷体".to_string();

    assert_eq!(CANONICAL_CLAIM_ROLES.len(), 12);

    // 1. Many-to-one missing primarySourceStyleId MUST fail fast
    let missing_primary_err = plan_style_claim(&StyleClaimPlanRequest {
        current_draft: current_draft.clone(),
        pool: pool.clone(),
        submission: StyleClaimSubmission {
            assignments: vec![RoleStyleClaimAssignment {
                role: "h2".to_string(),
                source_style_ids: vec!["para:SubStyleA".to_string(), "para:LegacyH2".to_string()],
                primary_source_style_id: None,
            }],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
        manual_override_pointers: vec![],
    })
    .unwrap_err();
    assert!(missing_primary_err.contains("primarySourceStyleId"));

    // 2. Many-to-one invalid primarySourceStyleId not in list MUST fail fast
    let invalid_primary_err = plan_style_claim(&StyleClaimPlanRequest {
        current_draft: current_draft.clone(),
        pool: pool.clone(),
        submission: StyleClaimSubmission {
            assignments: vec![RoleStyleClaimAssignment {
                role: "h2".to_string(),
                source_style_ids: vec!["para:SubStyleA".to_string(), "para:LegacyH2".to_string()],
                primary_source_style_id: Some("para:Heading1".to_string()),
            }],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
        manual_override_pointers: vec![],
    })
    .unwrap_err();
    assert!(invalid_primary_err.contains("不在已认领源样式列表中"));

    // 3. Unknown role, duplicate role, unknown sourceStyleId, duplicate sourceStyleId MUST fail fast
    for bad_sub in [
        StyleClaimSubmission {
            assignments: vec![RoleStyleClaimAssignment {
                role: "badRole".to_string(),
                source_style_ids: vec!["para:Normal".to_string()],
                primary_source_style_id: None,
            }],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
        StyleClaimSubmission {
            assignments: vec![
                RoleStyleClaimAssignment {
                    role: "h1".to_string(),
                    source_style_ids: vec!["para:Heading1".to_string()],
                    primary_source_style_id: None,
                },
                RoleStyleClaimAssignment {
                    role: "h1".to_string(),
                    source_style_ids: vec!["para:SubStyleA".to_string()],
                    primary_source_style_id: None,
                },
            ],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
        StyleClaimSubmission {
            assignments: vec![RoleStyleClaimAssignment {
                role: "body".to_string(),
                source_style_ids: vec!["para:Missing".to_string()],
                primary_source_style_id: None,
            }],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
        StyleClaimSubmission {
            assignments: vec![RoleStyleClaimAssignment {
                role: "body".to_string(),
                source_style_ids: vec!["para:Normal".to_string(), "para:Normal".to_string()],
                primary_source_style_id: Some("para:Normal".to_string()),
            }],
            primary_content_owner_by_source: None,
            mode: StyleClaimApplyMode::PreserveManual,
        },
    ] {
        assert!(plan_style_claim(&StyleClaimPlanRequest {
            current_draft: current_draft.clone(),
            pool: pool.clone(),
            submission: bad_sub,
            manual_override_pointers: vec![],
        })
        .is_err());
    }

    // 4. Full submission with:
    //    - h1: PreserveManual protects /typography/h1/sizePt & /typography/h1/fontZh (partial update)
    //    - h2: many-to-1 (para:SubStyleA primary + para:LegacyH2 alias)
    //    - body + tableBody: 1-to-many sharing para:Normal (default owner = body; test explicit owner too)
    //    - caption: presetFallback = true (empty sourceStyleIds)
    //    - tableHeader + headerFooter: coupled pointers
    let submission = StyleClaimSubmission {
        assignments: vec![
            RoleStyleClaimAssignment {
                role: "h1".to_string(),
                source_style_ids: vec!["para:Heading1".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "h2".to_string(),
                source_style_ids: vec!["para:SubStyleA".to_string(), "para:LegacyH2".to_string()],
                primary_source_style_id: Some("para:SubStyleA".to_string()),
            },
            RoleStyleClaimAssignment {
                role: "body".to_string(),
                source_style_ids: vec!["para:Normal".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "tableBody".to_string(),
                source_style_ids: vec!["para:Normal".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "tableHeader".to_string(),
                source_style_ids: vec!["tableHeader".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "headerFooter".to_string(),
                source_style_ids: vec!["headerFooter:default".to_string()],
                primary_source_style_id: None,
            },
            RoleStyleClaimAssignment {
                role: "caption".to_string(),
                source_style_ids: vec![],
                primary_source_style_id: None,
            },
        ],
        primary_content_owner_by_source: None,
        mode: StyleClaimApplyMode::PreserveManual,
    };

    let manual_ptrs = vec![
        "/typography/h1/sizePt".to_string(),
        "/typography/h1/fontZh".to_string(),
    ];

    let preserve_res = apply_style_claim(&StyleClaimApplyRequest {
        current_draft: current_draft.clone(),
        pool: pool.clone(),
        submission: submission.clone(),
        manual_override_pointers: manual_ptrs.clone(),
        existing_role_map: Some(DotxRoleMap {
            caption: Some("OldCaption".to_string()),
            ..Default::default()
        }),
    })
    .expect("apply PreserveManual succeeds");

    // Manual h1 tweaks preserved; other h1 fields (color, etc.) updated
    assert!((preserve_res.profile.typography.h1.size_pt - 19.5).abs() < 1e-6);
    assert_eq!(preserve_res.profile.typography.h1.font_zh, "楷体");
    assert_eq!(preserve_res.profile.typography.h1.color, "#0F172A");

    let h1_item = preserve_res
        .plan
        .role_items
        .iter()
        .find(|i| i.role == "h1")
        .unwrap();
    assert_eq!(h1_item.action, "partial_preserve_manual");
    assert_eq!(
        h1_item.preserved_manual_pointers,
        vec![
            "/typography/h1/fontZh".to_string(),
            "/typography/h1/sizePt".to_string(),
        ]
    );
    assert_eq!(preserve_res.plan.will_preserve_manual_count, 1);

    // Many-to-one h2 picks SubStyleA's spec (14pt, 微软雅黑, bold) and retains both in roleAliases
    assert_eq!(preserve_res.profile.typography.h2.font_zh, "微软雅黑");
    assert!((preserve_res.profile.typography.h2.size_pt - 14.0).abs() < 0.1);
    assert_eq!(preserve_res.role_map.h2.as_deref(), Some("SubStyleA"));
    assert_eq!(
        preserve_res
            .role_map
            .role_aliases
            .as_ref()
            .and_then(|m| m.get("h2"))
            .cloned(),
        Some(vec!["SubStyleA".to_string(), "LegacyH2".to_string()])
    );

    // One-to-many independence & default primary owner ("body")
    let body_item = preserve_res
        .plan
        .role_items
        .iter()
        .find(|i| i.role == "body")
        .unwrap();
    let tb_item = preserve_res
        .plan
        .role_items
        .iter()
        .find(|i| i.role == "tableBody")
        .unwrap();
    assert!(body_item.is_one_to_many_derived);
    assert!(tb_item.is_one_to_many_derived);
    assert_eq!(
        preserve_res
            .plan
            .primary_content_owner_by_source
            .get("para:Normal")
            .map(String::as_str),
        Some("body")
    );
    assert_eq!(
        preserve_res
            .role_map
            .primary_content_owners
            .as_ref()
            .and_then(|m| m.get("para:Normal"))
            .map(String::as_str),
        Some("body")
    );
    let mut mutated_profile = preserve_res.profile.clone();
    mutated_profile.typography.table_cell.size_pt = 9.0;
    assert!(
        (mutated_profile.typography.body.size_pt - 10.5).abs() < 0.1,
        "mutating tableCell must not affect body"
    );

    // Explicit primaryContentOwnerBySource override works when owner is one of assigned roles
    let mut explicit_owner_sub = submission.clone();
    explicit_owner_sub.primary_content_owner_by_source = Some(BTreeMap::from([(
        "para:Normal".to_string(),
        "tableBody".to_string(),
    )]));
    let explicit_owner_plan = plan_style_claim(&StyleClaimPlanRequest {
        current_draft: current_draft.clone(),
        pool: pool.clone(),
        submission: explicit_owner_sub,
        manual_override_pointers: manual_ptrs.clone(),
    })
    .unwrap();
    assert_eq!(
        explicit_owner_plan
            .primary_content_owner_by_source
            .get("para:Normal")
            .map(String::as_str),
        Some("tableBody")
    );

    // Coupled tableHeader, colors, headerFooter, and presetFallback caption checks
    assert_eq!(preserve_res.profile.colors.text, "#1E293B");
    assert_eq!(preserve_res.profile.table.header_bg, "#1E3A8A");
    assert_eq!(preserve_res.profile.colors.table_header_bg, "#1E3A8A");
    assert_eq!(
        preserve_res
            .profile
            .header_footer
            .page_number_font
            .as_deref(),
        Some("宋体")
    );
    assert_eq!(
        preserve_res.profile.header_footer.page_number_size_pt,
        Some(9.0)
    );
    assert_eq!(
        preserve_res.role_map.table_header.as_deref(),
        Some("CorpGrid")
    );
    assert_eq!(preserve_res.role_map.table_body.as_deref(), Some("Normal"));
    assert_eq!(
        preserve_res.role_map.header_footer.as_deref(),
        Some("headerFooter:default")
    );
    assert_eq!(preserve_res.role_map.caption, None);
    let cap_item = preserve_res
        .plan
        .role_items
        .iter()
        .find(|i| i.role == "caption")
        .unwrap();
    assert_eq!(cap_item.action, "preset_fallback");
    assert!(cap_item.preset_fallback);

    // OverwriteAll overrides manual pointers cleanly
    let mut overwrite_sub = submission;
    overwrite_sub.mode = StyleClaimApplyMode::OverwriteAll;
    let overwrite_res = apply_style_claim(&StyleClaimApplyRequest {
        current_draft,
        pool,
        submission: overwrite_sub,
        manual_override_pointers: manual_ptrs,
        existing_role_map: None,
    })
    .unwrap();
    assert_eq!(overwrite_res.plan.will_preserve_manual_count, 0);
    assert_eq!(overwrite_res.profile.typography.h1.font_zh, "黑体");
    assert!((overwrite_res.profile.typography.h1.size_pt - 16.0).abs() < 0.1);
}

#[test]
fn test_double_numbering_suspected_vs_confirmed_and_visual_previews() {
    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>"#;
    let numbering_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1章"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>"#;

    let mut ref_theme = false;
    let styles = parse_styles_xml(styles_xml, &ThemeInfo::default(), &mut ref_theme);
    let numbering = parse_numbering_xml(numbering_xml);
    let role_map = DotxRoleMap {
        h1: Some("Heading1".to_string()),
        ..Default::default()
    };

    // 1. Without samples and without active profile numbering -> "suspected"
    let suspected = detect_double_heading_numbering(&styles, &numbering, &role_map);
    assert!(suspected.has_native_heading_numbering);
    assert_eq!(suspected.severity.as_deref(), Some("suspected"));
    assert_eq!(
        suspected.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        suspected.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 2. With literal prefix in heading samples -> "confirmed"
    let samples = HashMap::from([("h1".to_string(), vec!["第一章 项目说明".to_string()])]);
    let confirmed_literal = detect_double_heading_numbering_with_samples(
        &styles,
        &numbering,
        &role_map,
        Some(&samples),
        None,
    );
    assert_eq!(confirmed_literal.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        confirmed_literal.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        confirmed_literal.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 3. With unprefixed sample + active profile numbering pattern -> "confirmed"
    let plain_samples = HashMap::from([("h1".to_string(), vec!["项目说明".to_string()])]);
    let active_pn = HeadingNumbering {
        enabled: true,
        h1_pattern: "第{zh1}章 ".to_string(),
        h2_pattern: String::new(),
        h3_pattern: String::new(),
        h4_pattern: String::new(),
        scheme_id: Some("chapter".to_string()),
        suffix: Some("space".to_string()),
        unnumbered_titles: None,
        export_mode: None,
    };
    let confirmed_profile = detect_double_heading_numbering_with_samples(
        &styles,
        &numbering,
        &role_map,
        Some(&plain_samples),
        Some(&active_pn),
    );
    assert_eq!(confirmed_profile.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        confirmed_profile.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        confirmed_profile.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );

    // 4. End-to-end analyze_docx_styles propagates double_numbering with confirmed severity
    let tmp = TempTestDir::new("onedoc_dn_e2e");
    let docx_path = tmp.path().join("double_num.docx");
    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 项目说明</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>正文描述内容。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    write_synthetic_docx(
        &docx_path,
        &[
            (
                "word/_rels/document.xml.rels",
                r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>"#,
            ),
            ("word/styles.xml", styles_xml),
            ("word/numbering.xml", numbering_xml),
            ("word/document.xml", doc_xml),
        ],
    );
    let analysis =
        analyze_docx_styles(docx_path.to_str().unwrap(), preset_modern_report()).unwrap();
    let dn = analysis.double_numbering.expect("double_numbering present");
    assert!(dn.has_native_heading_numbering);
    assert_eq!(dn.severity.as_deref(), Some("confirmed"));
    assert_eq!(
        dn.sample_expected_heading.as_deref(),
        Some("第一章 项目说明")
    );
    assert_eq!(
        dn.sample_actual_combined_preview.as_deref(),
        Some("第一章 第一章 项目说明")
    );
}
