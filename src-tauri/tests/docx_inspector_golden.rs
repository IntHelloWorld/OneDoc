mod common;
#[path = "common/docx_inspector_builders.rs"]
mod docx_inspector_builders;

use common::{sample_gbt9704_style, TempTestDir};
use docx_inspector_builders::{
    block_ids, build_class2_modern_theme_docx, build_class3_wps_direct_merged_docx,
    build_class4_circular_hf_docx, cluster_snapshot,
};
use onedoc_lib::docx_compiler::compile_docx_to_file;
use onedoc_lib::docx_inspector::{
    analyze_docx_styles, apply_role_mapping_to_profile, extract_docx_text,
    import_docx_to_ast_with_mapping,
};
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use std::collections::HashMap;

#[test]
fn test_g3_class1_gbt9704_official_document() {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "doc-g3-gov".to_string(),
        title: "关于推进智能公文标准化建设的通知".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "关于推进智能公文标准化建设的通知".to_string(),
            },
            DocBlock::Heading {
                id: "h1a".to_string(),
                level: 1,
                text: "总体要求".to_string(),
                num_prefix: Some("一、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Heading {
                id: "h2a".to_string(),
                level: 2,
                text: "工作原则".to_string(),
                num_prefix: Some("（一）".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain(
                    "坚持统一标准、分级实施，全面落实党政机关公文格式国家标准。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Heading {
                id: "h3a".to_string(),
                level: 3,
                text: "字体规范".to_string(),
                num_prefix: Some("1.".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p2".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain(
                    "正文统一采用三号仿宋_GB2312字体，行距固定二十八磅。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Heading {
                id: "h1b".to_string(),
                level: 1,
                text: "任务分工".to_string(),
                num_prefix: Some("二、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Table {
                id: "tb1".to_string(),
                caption: None,
                headers: vec!["部门".to_string(), "职责".to_string()],
                rows: vec![vec!["办公室".to_string(), "统筹牵头".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
        ],
    };

    let tmp = TempTestDir::new("onedoc_g3_class1");
    let docx_path = tmp.path().join("gbt9704.docx");
    let path_str = docx_path.to_string_lossy().to_string();
    compile_docx_to_file(&doc, &style, &path_str).expect("compile gbt9704 docx");

    let mut base = sample_gbt9704_style();
    base.page.margin_top_mm = 20.0;
    base.typography.body.font_zh = "宋体".to_string();
    base.typography.body.size_pt = 12.0;

    let analysis_1 = analyze_docx_styles(&path_str, base.clone()).expect("analyze class1 #1");
    let analysis_2 = analyze_docx_styles(&path_str, base).expect("analyze class1 #2");

    let snap_1 = cluster_snapshot(&analysis_1);
    let snap_2 = cluster_snapshot(&analysis_2);
    assert_eq!(
        snap_1, snap_2,
        "cluster IDs and ordering must be deterministic"
    );
    assert_eq!(
        snap_1,
        vec![
            ("cluster-1".to_string(), "title".to_string(), 1, None),
            (
                "cluster-2".to_string(),
                "h1".to_string(),
                2,
                Some("{zh1}、".to_string()),
            ),
            (
                "cluster-3".to_string(),
                "h2".to_string(),
                1,
                Some("（{zh2}）".to_string()),
            ),
            (
                "cluster-4".to_string(),
                "h3".to_string(),
                1,
                Some("{n3}.".to_string()),
            ),
            ("cluster-5".to_string(), "body".to_string(), 2, None),
        ]
    );

    assert!((analysis_1.profile.page.margin_top_mm - 37.0).abs() < 0.2);
    assert!((analysis_1.profile.page.margin_left_mm - 28.0).abs() < 0.2);
    assert_eq!(
        analysis_1.profile.typography.title.font_zh,
        "方正小标宋简体"
    );
    assert_eq!(analysis_1.profile.typography.h1.font_zh, "黑体");
    assert_eq!(analysis_1.profile.typography.h2.font_zh, "楷体_GB2312");
    assert_eq!(analysis_1.profile.typography.body.font_zh, "仿宋_GB2312");
    assert!(analysis_1.profile.numbering.enabled);
    assert_eq!(analysis_1.profile.numbering.h1_pattern, "{zh1}、");
    assert_eq!(analysis_1.profile.numbering.h2_pattern, "（{zh2}）");
    assert_eq!(analysis_1.profile.numbering.h3_pattern, "{n3}.");
    assert_eq!(analysis_1.profile.table.style, "three_line");
    assert_eq!(analysis_1.profile.header_footer.page_number_format, "dash");
    assert_eq!(analysis_1.profile.header_footer.page_number_align, "right");

    // apply_role_mapping_to_profile: remap h2 (cluster-3) -> h4
    let mut remap = HashMap::new();
    remap.insert("cluster-3".to_string(), "h4".to_string());
    let remapped = apply_role_mapping_to_profile(&analysis_1, &remap);
    assert_eq!(remapped.typography.h4.font_zh, "楷体_GB2312");
    assert_eq!(remapped.numbering.h4_pattern, "（{zh4}）");

    // import_docx_to_ast_with_mapping: default + custom role override
    let imported_default =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import default");
    assert_eq!(
        block_ids(&imported_default),
        vec!["ttl1", "s1", "s2", "p1", "s3", "p2", "s4", "t1"]
    );
    let imported_mapped = import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&remap))
        .expect("import mapped");
    assert!(imported_mapped
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 4, text, .. } if text == "工作原则")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class1");
    assert!(text.contains("关于推进智能公文标准化建设的通知"));
    assert!(text.contains("一、总体要求"));
    assert!(text.contains("（一）工作原则"));
    assert!(text.contains("| 部门 | 职责 |"));
    assert!(text.contains("| 办公室 | 统筹牵头 |"));
}

#[test]
fn test_g3_class2_modern_report_theme_colors_and_shading() {
    let tmp = TempTestDir::new("onedoc_g3_class2");
    let path_str = build_class2_modern_theme_docx(tmp.path());

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class2");
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            (
                "cluster-1".to_string(),
                "h1".to_string(),
                1,
                Some("{n1}. ".to_string()),
            ),
            (
                "cluster-2".to_string(),
                "h2".to_string(),
                1,
                Some("{n1}.{n2} ".to_string()),
            ),
            ("cluster-3".to_string(), "body".to_string(), 1, None),
            ("cluster-4".to_string(), "quote".to_string(), 1, None),
        ]
    );

    // Theme font & themeShade/themeTint resolution checks
    assert_eq!(analysis.profile.typography.h1.font_zh, "微软雅黑");
    assert_eq!(analysis.profile.typography.h1.font_en, "Calibri");
    assert_eq!(analysis.profile.typography.h1.border_bottom, Some(true));
    assert_eq!(analysis.profile.typography.h1.keep_with_next, Some(true));
    assert_ne!(
        analysis.profile.typography.h1.color, "#2563EB",
        "themeShade=BF must darken accent1"
    );
    assert_ne!(
        analysis.profile.typography.h2.color, "#0F766E",
        "themeTint=CC must lighten accent2"
    );
    assert_eq!(
        analysis.profile.typography.body.color, "#000000",
        "Normal w:color=auto must resolve to dark text instead of stale docDefaults"
    );
    assert_eq!(
        analysis
            .profile
            .typography
            .quote
            .background_color
            .as_deref(),
        Some("#EFF6FF")
    );
    assert_eq!(analysis.profile.colors.callout_bg, "#EFF6FF");
    assert_eq!(analysis.profile.table.style, "zebra");
    assert_eq!(analysis.profile.table.header_bg, "#1E3A8A");
    assert_eq!(analysis.profile.table.zebra_bg, "#F8FAFC");
    assert_eq!(analysis.profile.header_footer.footer_text, "技术白皮书");
    assert_eq!(
        analysis.profile.header_footer.page_number_format,
        "of_total"
    );
    assert_eq!(analysis.profile.header_footer.page_number_align, "right");

    // Remap quote cluster -> body
    let mut remap = HashMap::new();
    remap.insert("cluster-4".to_string(), "body".to_string());
    let remapped_profile = apply_role_mapping_to_profile(&analysis, &remap);
    assert_eq!(remapped_profile.typography.body.color, "#334155");

    let imported = import_docx_to_ast_with_mapping(&path_str, "modern-report", Some(&remap))
        .expect("import class2 with mapping");
    assert!(
        !imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Quote { .. })),
        "remapping cluster-4 to body must import callout paragraph as Paragraph"
    );
    assert!(imported
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 1, num_prefix, text, .. } if num_prefix.as_deref() == Some("1. ") && text == "架构概览")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class2");
    assert!(text.contains("1. 架构概览"));
    assert!(text.contains("> 提示：主题色阴影由 HSL 算法自动换算为标准 Hex。"));
    assert!(text.contains("| 模块 | 状态 |"));
}

#[test]
fn test_g3_class3_wps_direct_format_lists_and_merged_table() {
    let tmp = TempTestDir::new("onedoc_g3_class3");
    let path_str = build_class3_wps_direct_merged_docx(tmp.path());

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class3");
    let analysis_repeat =
        analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class3 repeat");
    assert_eq!(
        cluster_snapshot(&analysis),
        cluster_snapshot(&analysis_repeat)
    );
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            ("cluster-1".to_string(), "title".to_string(), 1, None),
            (
                "cluster-2".to_string(),
                "h1".to_string(),
                2,
                Some("{zh1}、".to_string()),
            ),
            (
                "cluster-3".to_string(),
                "h2".to_string(),
                1,
                Some("（{zh2}）".to_string()),
            ),
            ("cluster-4".to_string(), "body".to_string(), 2, None),
            ("cluster-5".to_string(), "ignore".to_string(), 2, None),
            ("cluster-6".to_string(), "ignore".to_string(), 2, None),
        ]
    );
    assert!(analysis.warnings.iter().any(|w| w.contains("直接格式标题")));
    assert!(analysis.warnings.iter().any(|w| w.contains("合并单元格")));

    // Swap h1 (cluster-2) and h2 (cluster-3) via apply_role_mapping_to_profile
    let mut swap = HashMap::new();
    swap.insert("cluster-2".to_string(), "h2".to_string());
    swap.insert("cluster-3".to_string(), "h1".to_string());
    let swapped = apply_role_mapping_to_profile(&analysis, &swap);
    assert!(swapped.numbering.enabled);
    assert_eq!(swapped.typography.h1.font_zh, "楷体_GB2312");
    assert_eq!(swapped.typography.h2.font_zh, "黑体");
    assert_eq!(swapped.numbering.h1_pattern, "（{zh1}）");
    assert_eq!(swapped.numbering.h2_pattern, "{zh2}、");

    // Import default AST: verify direct headings, false-positive prose, both list types, and expanded merged table
    let imported =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", None).expect("import class3");
    assert_eq!(
        block_ids(&imported),
        vec!["ttl1", "s1", "s2", "p1", "l1", "l2", "s3", "p2", "t1"]
    );
    let ul = imported
        .blocks
        .iter()
        .find(|b| matches!(b, DocBlock::List { id, ordered: false, items } if id == "l1" && items.len() == 2));
    assert!(ul.is_some(), "expected 2-item unordered list l1");
    let ol = imported
        .blocks
        .iter()
        .find(|b| matches!(b, DocBlock::List { id, ordered: true, items } if id == "l2" && items.len() == 2));
    assert!(ol.is_some(), "expected 2-item ordered list l2");
    let tbl = imported
        .blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Table { headers, rows, .. } => Some((headers, rows)),
            _ => None,
        })
        .expect("merged table imported");
    assert_eq!(tbl.0, &vec!["阶段", "牵头方", "进展"]);
    assert_eq!(tbl.1.len(), 3);
    assert_eq!(tbl.1[0], vec!["跨两列联合推进", "", "已完成"]);
    assert_eq!(tbl.1[1], vec!["二期", "研发组", "进行中"]);
    assert_eq!(tbl.1[2], vec!["", "测试组", "待验收"]);

    // Import with role override map (cluster-3 -> h3)
    let mut overrides = HashMap::new();
    overrides.insert("cluster-3".to_string(), "h3".to_string());
    let imported_mapped =
        import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&overrides))
            .expect("import class3 mapped");
    assert!(imported_mapped
        .blocks
        .iter()
        .any(|b| matches!(b, DocBlock::Heading { level: 3, text, .. } if text == "核心措施")));

    let text = extract_docx_text(&path_str).expect("extract_docx_text class3");
    assert!(text.contains("- 无序要点甲"));
    assert!(text.contains("- 有序步骤一"));
    assert!(text.contains("| 跨两列联合推进 |  | 已完成 |"));
}

#[test]
fn test_g3_class4_circular_based_on_and_odd_even_first_hf() {
    let tmp = TempTestDir::new("onedoc_g3_class4");
    let path_str = build_class4_circular_hf_docx(tmp.path());

    let analysis = analyze_docx_styles(&path_str, sample_gbt9704_style()).expect("analyze class4");
    assert_eq!(
        cluster_snapshot(&analysis),
        vec![
            (
                "cluster-1".to_string(),
                "h1".to_string(),
                1,
                Some("{n1}. ".to_string()),
            ),
            (
                "cluster-2".to_string(),
                "h2".to_string(),
                1,
                Some("{n1}.{n2} ".to_string()),
            ),
            ("cluster-3".to_string(), "body".to_string(), 1, None),
        ]
    );

    let hf = &analysis.profile.header_footer;
    assert!(hf.show_header);
    assert_eq!(hf.header_text, "奇数默认页眉");
    assert!(hf.header_border_bottom);
    assert_eq!(hf.different_first_page, Some(true));
    assert_eq!(hf.different_odd_even, Some(true));
    assert_eq!(hf.even_header_text.as_deref(), Some("偶数专属页眉"));
    assert_eq!(hf.first_page_header_text.as_deref(), Some("首页专属页眉"));
    assert_eq!(hf.first_page_footer_text.as_deref(), Some("首页版权声明"));
    assert_eq!(hf.page_number_format, "plain");
    assert_eq!(hf.page_number_align, "center");
    assert_eq!(analysis.profile.table.style, "grid");
    assert_eq!(analysis.profile.table.border_color, "#64748B");

    // apply_role_mapping_to_profile: remap both heading clusters to ignore -> disables numbering
    let mut disable_map = HashMap::new();
    disable_map.insert("cluster-1".to_string(), "ignore".to_string());
    disable_map.insert("cluster-2".to_string(), "ignore".to_string());
    let disabled = apply_role_mapping_to_profile(&analysis, &disable_map);
    assert!(!disabled.numbering.enabled);

    let imported =
        import_docx_to_ast_with_mapping(&path_str, "modern-report", None).expect("import class4");
    assert_eq!(block_ids(&imported), vec!["s1", "s2", "p1", "t1"]);

    let text = extract_docx_text(&path_str).expect("extract_docx_text class4");
    assert!(text.contains("解析器能够安全终止循环继承，并准确保留有效正文。"));
    assert!(!text.contains("已删除的修订文本不可泄露"));
    assert!(!text.contains("Fallback噪声不可泄露"));
}
