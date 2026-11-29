mod common;

use common::{assert_valid_xml, sample_gbt9704_style, TempTestDir};
use onedoc_lib::docx_patcher::{
    export_docx_redline, inspect_docx_paragraphs, patch_docx, DocxPatchOperation,
};
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

fn write_synthetic_docx(path: &Path, entries: &[(&str, &str)]) {
    let file = File::create(path).expect("create synthetic docx");
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, content) in entries {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            assert_valid_xml(content, name);
        }
        zip.start_file(*name, opts).expect("start zip entry");
        zip.write_all(content.as_bytes()).expect("write zip entry");
    }
    zip.finish().expect("finish synthetic docx");
}

fn read_zip_xml(path: &Path, entry_name: &str) -> String {
    let mut zip = ZipArchive::new(File::open(path).expect("open docx")).expect("valid zip");
    let mut entry = zip
        .by_name(entry_name)
        .unwrap_or_else(|_| panic!("missing entry {entry_name}"));
    let mut xml = String::new();
    entry.read_to_string(&mut xml).expect("read entry");
    assert_valid_xml(&xml, entry_name);
    xml
}

fn assert_all_zip_xml_valid(path: &Path) {
    let mut zip = ZipArchive::new(File::open(path).expect("open docx")).expect("valid zip");
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).expect("zip entry");
        let name = entry.name().to_string();
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let mut xml = String::new();
            entry.read_to_string(&mut xml).expect("read xml");
            assert_valid_xml(&xml, &name);
        }
    }
}

#[test]
fn test_g4_patch_docx_all_5_ops_boundaries_and_cross_run_comments() {
    let ct_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>"#;

    let root_rels = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>"#;

    let existing_comments = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="10" w:author="历史审校" w:date="2026-01-01T00:00:00Z">
    <w:p><w:r><w:t>既有批注</w:t></w:r></w:p>
  </w:comment>
</w:comments>"#;

    let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>甲方应于</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>三十日内</w:t></w:r><w:r><w:t>完成交付</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>首次标记标靶与第二次标靶并存。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>第三次标靶以及待无痕改写段。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>待修订追踪改写的段落内容。</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>待硬删除的普通段落。</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>单元格唯一段落</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>双段单元格首段</w:t></w:r></w:p><w:p><w:r><w:t>双段单元格尾段</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

    let tmp = TempTestDir::new("onedoc_g4_patch_ops");
    let src_path = tmp.path().join("src.docx");
    let out_path = tmp.path().join("patched.docx");
    write_synthetic_docx(
        &src_path,
        &[
            ("[Content_Types].xml", ct_xml),
            ("_rels/.rels", root_rels),
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/comments.xml", existing_comments),
            ("word/document.xml", doc_xml),
        ],
    );

    let inspected = inspect_docx_paragraphs(&src_path.to_string_lossy()).expect("inspect source");
    assert_eq!(inspected.len(), 8);
    assert!(!inspected[4].in_table);
    assert!(inspected[5].in_table);
    assert!(inspected[6].in_table);
    assert!(inspected[7].in_table);

    let ops = vec![
        // 1. AddComment spanning 3 <w:r> runs ("于" in r0, "三十日内" bold in r1, "完" in r2)
        DocxPatchOperation::AddComment {
            paragraph_index: 0,
            target_text: Some("于三十日内完".to_string()),
            comment: "跨Run精确批注".to_string(),
            author: Some("法务".to_string()),
        },
        // 2. AddComment with unmatched target_text -> whole-paragraph fallback + warning
        DocxPatchOperation::AddComment {
            paragraph_index: 1,
            target_text: Some("不存在的锚点词".to_string()),
            comment: "整段降级批注".to_string(),
            author: None,
        },
        // 3. FindReplace occurrence=Some(2): only replaces 2nd "标靶" (in para 1), keeps 1st & 3rd intact
        DocxPatchOperation::FindReplace {
            find: "标靶".to_string(),
            replace: "目标".to_string(),
            occurrence: Some(2),
            as_track_change: Some(true),
        },
        // 4. FindReplace empty & missing warnings
        DocxPatchOperation::FindReplace {
            find: String::new(),
            replace: "x".to_string(),
            occurrence: None,
            as_track_change: Some(false),
        },
        DocxPatchOperation::FindReplace {
            find: "全文绝不存在的字符串".to_string(),
            replace: "x".to_string(),
            occurrence: None,
            as_track_change: Some(false),
        },
        // 5. ReplaceParagraph direct clean rewrite (as_track_change = false)
        DocxPatchOperation::ReplaceParagraph {
            paragraph_index: 2,
            new_text: "第三次标靶已被无痕改写。".to_string(),
            as_track_change: Some(false),
        },
        // 6. ReplaceParagraph tracked rewrite (as_track_change = true)
        DocxPatchOperation::ReplaceParagraph {
            paragraph_index: 3,
            new_text: "修订追踪后的新段落内容。".to_string(),
            as_track_change: Some(true),
        },
        // 7. InsertAfter with explicit style_id (tracked) + inherited pPr (untracked, must strip sectPr!)
        DocxPatchOperation::InsertAfter {
            paragraph_index: 3,
            text: "显式样式插入段".to_string(),
            style_id: Some("Heading2".to_string()),
            as_track_change: Some(true),
        },
        DocxPatchOperation::InsertAfter {
            paragraph_index: 3,
            text: "继承样式无痕插入段".to_string(),
            style_id: None,
            as_track_change: Some(false),
        },
        // 8. Hard delete normal paragraph 4, then attempt ReplaceParagraph on deleted paragraph -> skipped + warning
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 4,
            as_track_change: Some(false),
        },
        DocxPatchOperation::ReplaceParagraph {
            paragraph_index: 4,
            new_text: "不应复活".to_string(),
            as_track_change: Some(true),
        },
        // 9. Hard delete sole paragraph in table cell A (para 5) -> keeps empty <w:p> + warning!
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 5,
            as_track_change: Some(false),
        },
        // 10. Hard delete first of 2 paragraphs in table cell B (para 6) -> removed cleanly, para 7 stays!
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 6,
            as_track_change: Some(false),
        },
        // 11. Out-of-bounds warning checks
        DocxPatchOperation::ReplaceParagraph {
            paragraph_index: 99,
            new_text: "oob".to_string(),
            as_track_change: Some(true),
        },
        DocxPatchOperation::InsertAfter {
            paragraph_index: 99,
            text: "oob".to_string(),
            style_id: None,
            as_track_change: Some(true),
        },
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 99,
            as_track_change: Some(true),
        },
        DocxPatchOperation::AddComment {
            paragraph_index: 99,
            target_text: None,
            comment: "oob".to_string(),
            author: None,
        },
    ];

    let res = patch_docx(
        &src_path.to_string_lossy(),
        &out_path.to_string_lossy(),
        ops,
        Some("张审校".to_string()),
    )
    .expect("patch_docx failed");

    assert_eq!(res.applied_count, 10);
    assert_eq!(res.comments_added, 2);
    assert!(res.track_changes_count >= 3);
    // Expected 8 warnings: fallback comment, empty find, unmatched find, deleted replace, sole-cell guard, 4× OOB
    assert_eq!(res.warnings.len(), 9, "warnings: {:?}", res.warnings);
    assert!(res.warnings.iter().any(|w| w.contains("挂载到整段")));
    assert!(res.warnings.iter().any(|w| w.contains("查找内容不能为空")));
    assert!(res.warnings.iter().any(|w| w.contains("未找到匹配文本")));
    assert!(res
        .warnings
        .iter()
        .any(|w| w.contains("已被删除，跳过替换")));
    assert!(res
        .warnings
        .iter()
        .any(|w| w.contains("表格单元格唯一段落")));

    assert_all_zip_xml_valid(&out_path);

    let out_doc_xml = read_zip_xml(&out_path, "word/document.xml");
    let out_comments_xml = read_zip_xml(&out_path, "word/comments.xml");
    let out_rels_xml = read_zip_xml(&out_path, "word/_rels/document.xml.rels");
    let out_ct_xml = read_zip_xml(&out_path, "[Content_Types].xml");

    // Cross-run comment split assertions:
    // Comment IDs must start > existing max id 10 (i.e. 11 and 12)
    assert!(out_comments_xml.contains("w:id=\"10\""));
    assert!(out_comments_xml.contains("w:id=\"11\""));
    assert!(out_comments_xml.contains("w:author=\"法务\""));
    assert!(out_comments_xml.contains("跨Run精确批注"));
    assert!(out_comments_xml.contains("w:id=\"12\""));
    assert!(out_comments_xml.contains("w:author=\"张审校\""));
    assert!(out_comments_xml.contains("整段降级批注"));

    // Exact cross-run split sequence in paragraph 0:
    // "甲方应" before <w:commentRangeStart w:id="11"/>, then "于", bold "三十日内" (preserved verbatim), "完",
    // then <w:commentRangeEnd w:id="11"/> + <w:commentReference w:id="11"/>, then "成交付"!
    assert!(out_doc_xml.contains(
        "<w:r><w:t xml:space=\"preserve\">甲方应</w:t></w:r><w:commentRangeStart w:id=\"11\"/><w:r><w:t xml:space=\"preserve\">于</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>三十日内</w:t></w:r><w:r><w:t xml:space=\"preserve\">完</w:t></w:r><w:commentRangeEnd w:id=\"11\"/><w:r><w:commentReference w:id=\"11\"/></w:r><w:r><w:t xml:space=\"preserve\">成交付</w:t></w:r>"
    ));

    // FindReplace occurrence=2: 1st "标靶" preserved, 2nd "标靶" -> "目标" diffs via CJK LCS as ins("目") + eq("标") + del("靶")
    assert!(out_doc_xml.contains("首次标记标靶与第二次"));
    assert!(out_doc_xml.contains("<w:t xml:space=\"preserve\">目</w:t>"));
    assert!(out_doc_xml.contains("<w:delText xml:space=\"preserve\">靶</w:delText>"));
    // Para 2 direct clean rewrite has no track-change markup around its text
    assert!(out_doc_xml.contains("第三次标靶已被无痕改写。"));

    // InsertAfter explicit style + inherited pPr stripped of <w:sectPr>
    assert!(out_doc_xml.contains("w:pStyle w:val=\"Heading2\""));
    assert!(out_doc_xml.contains("显式样式插入段"));
    assert!(out_doc_xml.contains("继承样式无痕插入段"));
    // Only original 2 sectPr elements should exist (1 in para 3, 1 at body end), NOT duplicated into inserted para!
    assert_eq!(
        out_doc_xml.matches("<w:sectPr>").count(),
        2,
        "InsertAfter must strip <w:sectPr> from inherited pPr"
    );

    // Hard-deleted normal para 4 is completely gone; sole table cell para 5 kept as empty <w:p></w:p>
    assert!(!out_doc_xml.contains("待硬删除的普通段落"));
    assert!(!out_doc_xml.contains("单元格唯一段落"));
    assert!(!out_doc_xml.contains("双段单元格首段"));
    assert!(out_doc_xml.contains("双段单元格尾段"));
    assert!(
        out_doc_xml.contains("<w:tc><w:p></w:p></w:tc>"),
        "sole paragraph in table cell must preserve empty <w:p> placeholder"
    );

    // No duplicate comments.xml relationship or Content_Types override
    assert_eq!(out_rels_xml.matches("Target=\"comments.xml\"").count(), 1);
    assert_eq!(
        out_ct_xml
            .matches("PartName=\"/word/comments.xml\"")
            .count(),
        1
    );
}

#[test]
fn test_g4_export_docx_redline_lists_tables_and_mixed_blocks() {
    let style = sample_gbt9704_style();

    let base_doc = DocDocument {
        id: "redline-base".to_string(),
        title: "红线对比基准".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "系统升级方案".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "变更清单".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("旧版响应延迟上限为500毫秒。")],
                indent: None,
                align: None,
            },
            // List 1 (grows from 2 items to 3 items; item 2 modified)
            DocBlock::List {
                id: "l-grow".to_string(),
                ordered: false,
                items: vec![
                    vec![TextRun::plain("保持兼容")],
                    vec![TextRun::plain("支持旧接口")],
                ],
            },
            // List 2 (shrinks from 3 items to 2 items; item 3 deleted)
            DocBlock::List {
                id: "l-shrink".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("第一步初始化")],
                    vec![TextRun::plain("第二步校验")],
                    vec![TextRun::plain("第三步旧清理逻辑")],
                ],
            },
            // Table 1 (caption changed, cell changed, extra row added)
            DocBlock::Table {
                id: "t-grow".to_string(),
                caption: Some("表1 性能指标（旧版）".to_string()),
                headers: vec!["指标".to_string(), "阈值".to_string()],
                rows: vec![vec!["P99延迟".to_string(), "500ms".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
            // Table 2 (row deleted)
            DocBlock::Table {
                id: "t-shrink".to_string(),
                caption: None,
                headers: vec!["模块".to_string(), "状态".to_string()],
                rows: vec![
                    vec!["核心".to_string(), "保留".to_string()],
                    vec!["废弃代理".to_string(), "待删".to_string()],
                ],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
            DocBlock::Paragraph {
                id: "p-del".to_string(),
                runs: vec![TextRun::plain("整段删除的旧说明。")],
                indent: None,
                align: None,
            },
        ],
    };

    let proposed_doc = DocDocument {
        id: "redline-prop".to_string(),
        title: "红线对比基准".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T13:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "ttl1".to_string(),
                text: "系统升级方案".to_string(),
            },
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "变更清单".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("新版响应延迟上限为120毫秒。")],
                indent: None,
                align: None,
            },
            DocBlock::List {
                id: "l-grow".to_string(),
                ordered: false,
                items: vec![
                    vec![TextRun::plain("保持兼容")],
                    vec![TextRun::plain("支持新协议接口")],
                    vec![TextRun::plain("新增离线缓存")],
                ],
            },
            DocBlock::List {
                id: "l-shrink".to_string(),
                ordered: true,
                items: vec![
                    vec![TextRun::plain("第一步快速初始化")],
                    vec![TextRun::plain("第二步校验")],
                ],
            },
            DocBlock::Table {
                id: "t-grow".to_string(),
                caption: Some("表1 性能指标（新版）".to_string()),
                headers: vec!["指标".to_string(), "阈值".to_string()],
                rows: vec![
                    vec!["P99延迟".to_string(), "120ms".to_string()],
                    vec!["吞吐量".to_string(), "2000QPS".to_string()],
                ],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
            DocBlock::Table {
                id: "t-shrink".to_string(),
                caption: None,
                headers: vec!["模块".to_string(), "状态".to_string()],
                rows: vec![vec!["核心".to_string(), "保留".to_string()]],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
            DocBlock::Image {
                id: "img-added".to_string(),
                src: "assets/0123456789abcdef.png".to_string(),
                alt: Some("新架构图".to_string()),
                caption: Some("图1 新架构图".to_string()),
                width_mm: Some(100.0),
                align: Some("center".to_string()),
            },
        ],
    };

    let tmp = TempTestDir::new("onedoc_g4_redline");
    let out_path = tmp.path().join("redline.docx");
    export_docx_redline(
        &base_doc,
        &proposed_doc,
        &style,
        &out_path.to_string_lossy(),
        Some("审核专家".to_string()),
        None,
    )
    .expect("export_docx_redline failed");

    assert_all_zip_xml_valid(&out_path);
    let doc_xml = read_zip_xml(&out_path, "word/document.xml");

    // Author attribution
    assert!(doc_xml.contains("w:author=\"审核专家\""));

    // Paragraph diff
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">500</w:delText>"));
    assert!(doc_xml.contains("<w:t xml:space=\"preserve\">120</w:t>"));

    // Growing list: item 2 diff + item 3 inserted
    assert!(doc_xml.contains("新协议"));
    assert!(doc_xml.contains("新增离线缓存"));

    // Shrinking list: item 1 diff + item 3 deleted
    assert!(doc_xml.contains("快速"));
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">第三步旧清理逻辑</w:delText>"));

    // Table 1: caption diff + cell diff (500ms -> 120ms) + added row (吞吐量 / 2000QPS)
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">旧</w:delText>"));
    assert!(doc_xml.contains("<w:t xml:space=\"preserve\">新</w:t>"));
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">500ms</w:delText>"));
    assert!(doc_xml.contains("<w:t xml:space=\"preserve\">120ms</w:t>"));
    assert!(doc_xml.contains("吞吐量"));
    assert!(doc_xml.contains("2000QPS"));

    // Table 2: deleted row (废弃代理 / 待删)
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">废弃代理</w:delText>"));
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">待删</w:delText>"));

    // Deleted paragraph & Added Image tracked placeholder
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">整段删除的旧说明。</w:delText>"));
    assert!(doc_xml.contains("新增图片: 图1 新架构图"));

    // Trailing spacing paragraphs preserved after both tables
    assert!(
        doc_xml
            .matches("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"120\" w:line=\"240\"/></w:pPr></w:p>")
            .count()
            >= 2
    );
}
