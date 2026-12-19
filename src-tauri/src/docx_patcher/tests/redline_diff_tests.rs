use super::super::redline_xml::{extract_body_elements, BodyEl};
use super::super::*;
use super::helpers::assert_valid_xml;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[test]
fn test_export_docx_redline_produces_ins_and_del() {
    let tmp_dir = TempTestDir::new("onedoc_redline_test");
    let dir = tmp_dir.path();
    let out_path = dir.join("redline.docx");

    let style = sample_gbt9704_style();
    let base = DocDocument {
        id: "doc".to_string(),
        title: "方案".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "b1".to_string(),
                text: "智能办公系统建设方案".to_string(),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "b2".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("一期投资预算为五百万元人民币。")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "b3".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("旧版冗余条款应当予以删除。")],
                indent: None,
                align: None,
            },
        ],
    };
    let proposed = DocDocument {
        id: "doc".to_string(),
        title: "方案".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-27T01:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "b1".to_string(),
                text: "智能办公系统建设方案".to_string(),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "b2".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("一期投资预算为八百万元人民币，含税。")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "b4".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("新增风险控制与合规审计章节。")],
                indent: None,
                align: None,
            },
        ],
    };

    export_docx_redline(
        &base,
        &proposed,
        &style,
        &out_path.to_string_lossy(),
        Some("审校专家".to_string()),
        None,
    )
    .unwrap();

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert_valid_xml(&doc_xml, "redline word/document.xml");
    assert!(doc_xml.contains("<w:ins "));
    assert!(doc_xml.contains("<w:del "));
    assert!(doc_xml.contains("w:author=\"审校专家\""));
    assert!(doc_xml.contains("八"));
    assert!(doc_xml.contains("五"));
}

#[test]
fn test_export_docx_redline_leading_section_break_and_toc() {
    let tmp_dir = TempTestDir::new("onedoc_redline_sb_test");
    let dir = tmp_dir.path();
    let out_path = dir.join("redline_sb.docx");

    let style = sample_gbt9704_style();
    let make_doc = |body_text: &str| DocDocument {
        id: "doc-sb".to_string(),
        title: "分节红线".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: None,
                orientation: Some("portrait".to_string()),
                page_number_style: Some("none".to_string()),
                page_number_start: None,
                different_first_page: Some(true),
                header_text: None,
                footer_text: None,
                label: Some("封面节".to_string()),
            },
            DocBlock::Title {
                id: "t1".to_string(),
                text: "封面主标题".to_string(),
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: None,
                footer_text: None,
                label: Some("正文节".to_string()),
            },
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "总则".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain(body_text)],
                indent: None,
                align: None,
            },
        ],
    };

    let base = make_doc("原条款金额为一百万元。");
    let proposed = make_doc("新条款金额为二百万元。");
    export_docx_redline(
        &base,
        &proposed,
        &style,
        &out_path.to_string_lossy(),
        Some("审校".to_string()),
        None,
    )
    .unwrap();

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert_valid_xml(&doc_xml, "redline leading section break word/document.xml");
    assert!(doc_xml.contains("<w:del "));
    assert!(doc_xml.contains("<w:ins "));
    assert!(doc_xml.contains("一"));
    assert!(doc_xml.contains("二"));
}

#[test]
fn test_b5_docx_patcher_rejects_zip_slip_and_zip_bomb() {
    let tmp_dir = TempTestDir::new("onedoc_docx_patcher_sec");
    let dir = tmp_dir.path();

    // 1. Zip-Slip traversal entry (../evil.xml)
    let slip_path = dir.join("slip.docx");
    {
        let f = File::create(&slip_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default();
        zw.start_file("../evil.xml", opts).unwrap();
        zw.write_all(b"pwned").unwrap();
        zw.start_file("word/document.xml", opts).unwrap();
        zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
        zw.finish().unwrap();
    }
    let mut slip_zip = ZipArchive::new(File::open(&slip_path).unwrap()).unwrap();
    let err_slip = read_docx_entries_safely(&mut slip_zip).unwrap_err();
    assert!(err_slip.contains("安全拦截"), "got: {err_slip}");

    // 2. Single-entry Zip-Bomb (> 20 MiB uncompressed)
    let single_bomb = dir.join("single_bomb.docx");
    {
        let f = File::create(&single_bomb).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("word/document.xml", opts).unwrap();
        let chunk = vec![b'A'; 1024 * 1024];
        for _ in 0..21 {
            zw.write_all(&chunk).unwrap();
        }
        zw.finish().unwrap();
    }
    let mut single_zip = ZipArchive::new(File::open(&single_bomb).unwrap()).unwrap();
    let err_single = read_docx_entries_safely(&mut single_zip).unwrap_err();
    assert!(err_single.contains("20MB"), "got: {err_single}");

    // 3. Total uncompressed Zip-Bomb (4 x 17 MiB = 68 MiB > 64 MiB)
    let total_bomb = dir.join("total_bomb.docx");
    {
        let f = File::create(&total_bomb).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("word/document.xml", opts).unwrap();
        zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
        let chunk = vec![b'B'; 1024 * 1024];
        for idx in 0..4 {
            zw.start_file(format!("word/media/blob{idx}.bin"), opts)
                .unwrap();
            for _ in 0..17 {
                zw.write_all(&chunk).unwrap();
            }
        }
        zw.finish().unwrap();
    }
    let mut total_zip = ZipArchive::new(File::open(&total_bomb).unwrap()).unwrap();
    let err_total = read_docx_entries_safely(&mut total_zip).unwrap_err();
    assert!(err_total.contains("64MB"), "got: {err_total}");

    // 4. Entry count limit (> 1024 entries)
    let many_entries = dir.join("many_entries.docx");
    {
        let f = File::create(&many_entries).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zw.start_file("word/document.xml", opts).unwrap();
        zw.write_all(b"<w:document><w:body/></w:document>").unwrap();
        for idx in 0..1025 {
            zw.start_file(format!("word/extra/e{idx:04}.xml"), opts)
                .unwrap();
            zw.write_all(b"<a/>").unwrap();
        }
        zw.finish().unwrap();
    }
    let mut many_zip = ZipArchive::new(File::open(&many_entries).unwrap()).unwrap();
    let err_many = read_docx_entries_safely(&mut many_zip).unwrap_err();
    assert!(err_many.contains("1024"), "got: {err_many}");
}

#[test]
fn test_od3b_export_docx_redline_embeds_od_assets_images() {
    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let expected_png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();

    let tmp_dir = TempTestDir::new("onedoc_redline_od_assets");
    let dir = tmp_dir.path();
    let od_path = dir.join("illustrated.od");
    let redline_with_od = dir.join("redline_with_od.docx");
    let redline_without_od = dir.join("redline_without_od.docx");

    let style = sample_gbt9704_style();
    let initial_doc = DocDocument {
        id: "doc-od-redline".to_string(),
        title: "带图红线测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
                runs: vec![TextRun::plain("初版方案描述。")],
                indent: None,
                align: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("核心架构".to_string()),
                caption: Some("图1 架构图".to_string()),
                width_mm: Some(80.0),
                layout: None,
                align: Some("center".to_string()),
            },
        ],
    };

    crate::od_format::write_od_file(&od_path, &initial_doc, &style, &BTreeMap::new(), Some(dir))
        .expect("write .od failed");
    let loaded = crate::od_format::read_od_file(&od_path).expect("read .od failed");
    let mut proposed = loaded.document.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut proposed.blocks[0] {
        *runs = vec![TextRun::plain("终版方案描述。")];
    }

    // With od_path: image is embedded as real word/media/image1.png + <w:drawing>, not placeholder
    export_docx_redline(
        &loaded.document,
        &proposed,
        &loaded.template_snapshot,
        &redline_with_od.to_string_lossy(),
        Some("审校人".to_string()),
        Some(od_path.to_string_lossy().to_string()),
    )
    .expect("export_docx_redline with od_path failed");

    let mut zip_with = ZipArchive::new(File::open(&redline_with_od).unwrap()).unwrap();
    let mut media_bytes = Vec::new();
    zip_with
        .by_name("word/media/image1.png")
        .expect("redline .docx must embed word/media/image1.png from .od")
        .read_to_end(&mut media_bytes)
        .unwrap();
    assert_eq!(media_bytes, expected_png_bytes);
    let mut xml_with = String::new();
    zip_with
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml_with)
        .unwrap();
    assert_valid_xml(&xml_with, "redline with od_path document.xml");
    assert!(xml_with.contains("<w:drawing>"));
    assert!(!xml_with.contains("[图片占位"));
    assert!(xml_with.contains("<w:del "));
    assert!(xml_with.contains("<w:ins "));

    // Without od_path: assets/... cannot be resolved and falls back to placeholder
    export_docx_redline(
        &loaded.document,
        &proposed,
        &loaded.template_snapshot,
        &redline_without_od.to_string_lossy(),
        Some("审校人".to_string()),
        None,
    )
    .expect("export_docx_redline without od_path failed");
    let mut zip_without = ZipArchive::new(File::open(&redline_without_od).unwrap()).unwrap();
    assert!(zip_without.by_name("word/media/image1.png").is_err());
}

#[test]
fn test_od1_export_docx_redline_tracks_native_heading_renumbering_and_unnumbered_toggle() {
    let tmp_dir = TempTestDir::new("onedoc_od1_redline_numbering");
    let out_path = tmp_dir.path().join("redline_od1_numbering.docx");

    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;

    // Pure OD-1 B ASTs (no TS prepareDocForCompile, all num_prefix = None)
    let base_doc = DocDocument {
        id: "doc-od1-rl".to_string(),
        title: "原生编号红线修订测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h-abs".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-goal".to_string(),
                level: 1,
                text: "总体目标".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-sub".to_string(),
                level: 2,
                text: "实施步骤".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-appendix".to_string(),
                level: 1,
                text: "附则".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
        ],
    };

    // Insert a new H1 before "总体目标" (shifting "总体目标" from 一、 -> 二、)
    // and toggle "附则" to numbered = Some(false) (removing 二、 prefix).
    let proposed_doc = DocDocument {
        id: "doc-od1-rl".to_string(),
        title: "原生编号红线修订测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h-abs".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-bg".to_string(),
                level: 1,
                text: "编制背景".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-goal".to_string(),
                level: 1,
                text: "总体目标".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-sub".to_string(),
                level: 2,
                text: "实施步骤".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-appendix".to_string(),
                level: 1,
                text: "附则".to_string(),
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: Some(false),
            },
        ],
    };

    export_docx_redline(
        &base_doc,
        &proposed_doc,
        &style,
        &out_path.to_string_lossy(),
        Some("编号审校".to_string()),
        None,
    )
    .expect("export_docx_redline with OD-1 B native numbering failed");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert_valid_xml(&doc_xml, "od1 redline document.xml");

    let (_, elements, _) = extract_body_elements(&doc_xml).unwrap();
    let paras: Vec<&str> = elements
        .iter()
        .filter_map(|e| match e {
            BodyEl::Para { xml, .. } => Some(xml.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(paras.len(), 5, "expected 5 heading paragraphs in redline");

    // 0. Unnumbered "摘要": stays completely unchanged (no <w:del> or <w:ins>)
    assert!(paras[0].contains("摘要"));
    assert!(!paras[0].contains("一、"));
    assert!(!paras[0].contains("<w:ins"));
    assert!(!paras[0].contains("<w:del"));

    // 1. Inserted H1 "编制背景": wrapped in <w:ins> with native "一、"
    assert!(paras[1].contains("<w:ins"));
    assert!(paras[1].contains("一、编制背景"));

    // 2. Shifted H1 "总体目标": tracks deletion of "一" and insertion of "二"
    assert!(paras[2].contains("<w:del"));
    assert!(paras[2].contains("<w:delText xml:space=\"preserve\">一</w:delText>"));
    assert!(paras[2].contains("<w:ins"));
    assert!(paras[2].contains("<w:t xml:space=\"preserve\">二</w:t>"));
    assert!(paras[2].contains("、总体目标"));

    // 3. Nested H2 "实施步骤": still "（一）实施步骤" under new parent -> unchanged!
    assert!(paras[3].contains("（一）实施步骤"));
    assert!(!paras[3].contains("<w:ins"));
    assert!(!paras[3].contains("<w:del"));

    // 4. "附则" toggled to numbered=false: tracks deletion of "二、" while preserving "附则"
    assert!(paras[4].contains("<w:del"));
    assert!(paras[4].contains("<w:delText xml:space=\"preserve\">二、</w:delText>"));
    assert!(paras[4].contains("附则"));
    assert!(!paras[4].contains("<w:ins"));
}

#[test]
fn test_od1_export_docx_redline_unanchored_renumber_stale_prefix_and_manual_prefix() {
    let tmp_dir = TempTestDir::new("onedoc_od1_redline_edges");

    // Case 1: numbering.enabled = true, un-anchored heading (different ID) shifted 一、 -> 二、
    // AND stale num_prefix cleaned while effective display stays identical -> zero spurious diff!
    let mut style = sample_gbt9704_style();
    style.numbering.enabled = true;
    let out_enabled = tmp_dir.path().join("redline_enabled_edges.docx");

    let base_enabled = DocDocument {
        id: "doc-edge-1".to_string(),
        title: "红线边界测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "old-h1".to_string(),
                level: 1,
                text: "九、总则".to_string(), // residual handwritten prefix -> compiles to "一、总则"
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "old-h2".to_string(),
                level: 1,
                text: "实施计划".to_string(), // stale num_prefix -> compiles to "二、实施计划"
                num_prefix: Some("八、".to_string()),
                runs: None,
                layout_ref: None,
                numbered: None,
            },
        ],
    };
    let prop_enabled = DocDocument {
        id: "doc-edge-1".to_string(),
        title: "红线边界测试".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "old-h1".to_string(),
                level: 1,
                text: "总则".to_string(), // cleaned text -> still compiles to "一、总则" (Unchanged!)
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "new-lead".to_string(),
                level: 1,
                text: "背景说明".to_string(), // inserted -> "二、背景说明"
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "reid-h2".to_string(), // different ID! must still align via clean text similarity
                level: 1,
                text: "实施计划".to_string(), // shifted -> "三、实施计划"
                num_prefix: None,
                runs: None,
                layout_ref: None,
                numbered: None,
            },
        ],
    };

    export_docx_redline(
        &base_enabled,
        &prop_enabled,
        &style,
        &out_enabled.to_string_lossy(),
        Some("审校".to_string()),
        None,
    )
    .expect("export_docx_redline enabled edges failed");

    let mut zip = ZipArchive::new(File::open(&out_enabled).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_valid_xml(&xml, "od1 enabled edge redline");
    let (_, elems, _) = extract_body_elements(&xml).unwrap();
    let paras: Vec<&str> = elems
        .iter()
        .filter_map(|e| match e {
            BodyEl::Para { xml, .. } => Some(xml.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(paras.len(), 3);
    // 0: "一、总则" unchanged (stale prefix cleaned without bogus diff)
    assert!(paras[0].contains("一、总则"));
    assert!(!paras[0].contains("<w:del") && !paras[0].contains("<w:ins"));
    // 1: inserted "二、背景说明"
    assert!(paras[1].contains("<w:ins") && paras[1].contains("二、背景说明"));
    // 2: re-ID'd "实施计划" aligned as Modified (二 -> 三), not Delete+Add!
    assert!(paras[2].contains("<w:delText xml:space=\"preserve\">二</w:delText>"));
    assert!(paras[2].contains("<w:t xml:space=\"preserve\">三</w:t>"));
    assert!(paras[2].contains("、实施计划"));

    // Case 2: numbering.enabled = false, manual num_prefix change must still emit tracked diff
    style.numbering.enabled = false;
    let out_disabled = tmp_dir.path().join("redline_disabled_manual_prefix.docx");
    let base_manual = DocDocument {
        id: "doc-edge-2".to_string(),
        title: "手动编号红线".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "附则".to_string(),
            num_prefix: Some("一、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        }],
    };
    let prop_manual = DocDocument {
        id: "doc-edge-2".to_string(),
        title: "手动编号红线".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "附则".to_string(),
            num_prefix: Some("二、".to_string()),
            runs: None,
            layout_ref: None,
            numbered: None,
        }],
    };
    export_docx_redline(
        &base_manual,
        &prop_manual,
        &style,
        &out_disabled.to_string_lossy(),
        None,
        None,
    )
    .expect("export_docx_redline manual prefix failed");
    let mut zip2 = ZipArchive::new(File::open(&out_disabled).unwrap()).unwrap();
    let mut xml2 = String::new();
    zip2.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml2)
        .unwrap();
    assert_valid_xml(&xml2, "manual prefix redline");
    assert!(xml2.contains("<w:delText xml:space=\"preserve\">一</w:delText>"));
    assert!(xml2.contains("<w:t xml:space=\"preserve\">二</w:t>"));
    assert!(xml2.contains("、附则"));
}

#[test]
fn redline_refuses_to_flatten_changed_heading_runs_and_retains_unchanged_ones() {
    let tmp = TempTestDir::new("redline_heading_runs");
    let out = tmp.path().join("title.docx");
    let style = sample_gbt9704_style();
    let doc = |formatted: bool, text: &str| {
        let mut run = TextRun::plain("title");
        run.italic = Some(true);
        DocDocument {
            id: "report".into(),
            title: "Title".into(),
            style_profile_id: style.id.clone(),
            fields: None,
            updated_at: "now".into(),
            blocks: vec![
                DocBlock::Heading {
                    id: "s1".into(),
                    level: 1,
                    text: "My title".into(),
                    num_prefix: None,
                    runs: formatted.then(|| vec![TextRun::plain("My "), run]),
                    layout_ref: None,
                    numbered: None,
                },
                DocBlock::Paragraph {
                    artwork: None,
                    id: "p1".into(),
                    layout_ref: None,
                    runs: vec![TextRun::plain(text)],
                    indent: None,
                    align: None,
                },
            ],
        }
    };
    let export = |a, b| export_docx_redline(&a, &b, &style, &out.to_string_lossy(), None, None);
    let error = export(doc(false, "a"), doc(true, "a")).unwrap_err();
    assert!(error.contains("局部格式"));
    assert!(!out.exists());
    export(doc(true, "a"), doc(true, "b")).unwrap();
    let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert!(xml.contains("<w:i/>"));
}
