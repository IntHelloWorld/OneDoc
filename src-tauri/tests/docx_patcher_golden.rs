mod common;

use common::{assert_valid_xml, sample_gbt9704_style, TempTestDir};
use onedoc_lib::docx_inspector::import_or_refresh_dotx_package;
use onedoc_lib::docx_patcher::{export_docx_redline, export_docx_redline_with_shell};
use onedoc_lib::models::{DocBlock, DocDocument, TextRun};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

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
fn test_g4_export_docx_redline_lists_tables_and_mixed_blocks() {
    let style = sample_gbt9704_style();

    let base_doc = DocDocument {
        id: "redline-base".to_string(),
        title: "红线对比基准".to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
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
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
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
                grid: None,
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
                grid: None,
                row_runs: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p-del".to_string(),
                layout_ref: None,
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
        fields: None,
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
                runs: None,
                layout_ref: None,
                numbered: Some(true),
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "p1".to_string(),
                layout_ref: None,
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
                grid: None,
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
                grid: None,
                row_runs: None,
            },
            DocBlock::Image {
                id: "img-added".to_string(),
                src: "assets/0123456789abcdef.png".to_string(),
                alt: Some("新架构图".to_string()),
                caption: Some("图1 新架构图".to_string()),
                width_mm: Some(100.0),
                layout: None,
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

#[test]
fn test_e04_t04_redline_export_defaults_doc_fields_when_options_omitted() {
    let doc_xml_tpl = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>{{issuer}}</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{body}}</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
    let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
</w:styles>"#;
    let rels_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    let mut buf = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, data) in [
            ("[Content_Types].xml", br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>"#.as_slice()),
            ("word/document.xml", doc_xml_tpl.as_slice()),
            ("word/styles.xml", styles_xml.as_slice()),
            ("word/_rels/document.xml.rels", rels_xml.as_slice()),
        ] {
            zw.start_file(name, opts).unwrap();
            zw.write_all(data).unwrap();
        }
        zw.finish().unwrap();
    }

    let style = sample_gbt9704_style();
    let (clean_dotx, entry) =
        import_or_refresh_dotx_package(buf.get_ref(), &style, "RedlineFieldsTpl", None, None, None)
            .expect("import_or_refresh_dotx_package failed");

    let base_doc = DocDocument {
        id: "rl-fields".to_string(),
        title: "字段红线".to_string(),
        style_profile_id: entry.id.clone(),
        fields: Some(BTreeMap::from([(
            "issuer".to_string(),
            "旧办公室".to_string(),
        )])),
        updated_at: "2026-12-06T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("原有正文内容")],
            indent: None,
            align: None,
        }],
    };
    let proposed_doc = DocDocument {
        id: "rl-fields".to_string(),
        title: "字段红线".to_string(),
        style_profile_id: entry.id.clone(),
        fields: Some(BTreeMap::from([(
            "issuer".to_string(),
            "办公厅新".to_string(),
        )])),
        updated_at: "2026-12-06T01:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("修订后正文内容")],
            indent: None,
            align: None,
        }],
    };

    let tmp = TempTestDir::new("onedoc_redline_doc_fields");
    let out_path = tmp.path().join("redline_fields.docx");
    export_docx_redline_with_shell(
        &base_doc,
        &proposed_doc,
        &style,
        &out_path.to_string_lossy(),
        None,
        None,
        Some(&clean_dotx),
        None,
    )
    .expect("export_docx_redline_with_shell failed");

    assert_all_zip_xml_valid(&out_path);
    let doc_xml = read_zip_xml(&out_path, "word/document.xml");
    assert!(doc_xml.contains("办公厅新"));
    let custom_xml = read_zip_xml(&out_path, "docProps/custom.xml");
    assert!(custom_xml.contains("办公厅新"));
}
