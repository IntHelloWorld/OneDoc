use super::*;
use crate::common::text::runs_plain_text;
use crate::models::{DocBlock, DocDocument, OdManifest, OdSaveResult, TextRun};
use crate::style_store::compute_style_hash;
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TINY_GIF_B64: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

#[test]
fn test_od_xhtml_roundtrip_all_blocks_and_num_tag() {
    let blocks = vec![
        DocBlock::Title {
            id: "t1".to_string(),
            text: "智能文档平台 & 架构方案".to_string(),
        },
        DocBlock::Subtitle {
            id: "sub1".to_string(),
            text: "2026 年度技术交付规范".to_string(),
        },
        DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "总体要求".to_string(),
            num_prefix: Some("一、".to_string()),
            numbered: None,
        },
        DocBlock::Heading {
            id: "h-abs".to_string(),
            level: 1,
            text: "摘要".to_string(),
            num_prefix: None,
            numbered: Some(false),
        },
        DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![
                TextRun::plain("支持 "),
                TextRun {
                    text: "粗斜下划线".to_string(),
                    bold: Some(true),
                    italic: Some(true),
                    underline: Some(true),
                    code: None,
                    color: Some("#CC0000".to_string()),
                },
                TextRun::plain(" 与 "),
                TextRun {
                    text: "inline_code()".to_string(),
                    bold: None,
                    italic: None,
                    underline: None,
                    code: Some(true),
                    color: None,
                },
                TextRun::plain("。\n第二行内容"),
            ],
            indent: Some(true),
            align: Some("justify".to_string()),
        },
        DocBlock::List {
            id: "ol1".to_string(),
            ordered: true,
            items: vec![
                vec![TextRun::plain("第一项")],
                vec![
                    TextRun::plain("包含 "),
                    TextRun {
                        text: "重点".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    },
                ],
            ],
        },
        DocBlock::Quote {
            id: "q1".to_string(),
            title: Some("重要提示".to_string()),
            text: "第一行提示\n第二行提示".to_string(),
            variant: Some("warning".to_string()),
        },
        DocBlock::CodeBlock {
            id: "c1".to_string(),
            language: Some("rust".to_string()),
            code: "let x = a < b && c > d; // ]]> edge".to_string(),
        },
        DocBlock::Table {
            id: "tbl1".to_string(),
            caption: Some("表1 能力矩阵".to_string()),
            headers: vec!["模块".to_string(), "说明".to_string()],
            rows: vec![vec!["引擎".to_string(), "核心调度".to_string()]],
            col_widths: Some(vec![1.0, 2.5]),
            col_aligns: Some(vec!["center".to_string(), "left".to_string()]),
            header_runs: Some(vec![
                vec![TextRun {
                    text: "模块".to_string(),
                    bold: Some(true),
                    italic: None,
                    underline: None,
                    code: None,
                    color: Some("#1D4ED8".to_string()),
                }],
                vec![TextRun::plain("说明")],
            ]),
            row_runs: Some(vec![vec![
                vec![TextRun::plain("引擎")],
                vec![
                    TextRun {
                        text: "核心".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    },
                    TextRun::plain("调度"),
                ],
            ]]),
        },
        DocBlock::Image {
            id: "img1".to_string(),
            src: "assets/0123456789abcdef.png".to_string(),
            alt: Some("系统图".to_string()),
            caption: Some("图1 系统架构".to_string()),
            width_mm: Some(120.5),
            align: Some("center".to_string()),
        },
        DocBlock::Toc {
            id: "toc1".to_string(),
            title: Some("目 录".to_string()),
            max_level: Some(3),
        },
        DocBlock::SectionBreak {
            id: "sb1".to_string(),
            break_type: Some("nextPage".to_string()),
            orientation: Some("landscape".to_string()),
            page_number_style: Some("lowerRoman".to_string()),
            page_number_start: Some(1),
            different_first_page: Some(true),
            header_text: Some("附录页眉".to_string()),
            footer_text: Some("附录页脚".to_string()),
            label: Some("宽表节".to_string()),
        },
        DocBlock::Divider {
            id: "hr1".to_string(),
            style: Some("double_red".to_string()),
        },
        DocBlock::PageBreak {
            id: "pb1".to_string(),
        },
    ];

    let xml = blocks_to_od_xml(&blocks);
    assert!(!xml.contains("id=\""));
    assert!(xml.contains("<h1><num>一、</num>总体要求</h1>"));
    assert!(xml.contains("<h1 numbered=\"false\">摘要</h1>"));
    assert!(xml.contains("]]]]><![CDATA[>"));

    let (parsed, warnings) = od_xml_to_blocks(&xml).expect("parse failed");
    assert!(warnings.is_empty(), "unexpected warnings: {:?}", warnings);
    assert_eq!(parsed.len(), blocks.len());

    // Re-serialize must be 100% deterministic / identical!
    let xml2 = blocks_to_od_xml(&parsed);
    assert_eq!(xml, xml2);

    // Verify Heading <num> & numbered fields specifically
    match &parsed[2] {
        DocBlock::Heading {
            level,
            text,
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(*level, 1);
            assert_eq!(text, "总体要求");
            assert_eq!(num_prefix.as_deref(), Some("一、"));
            assert_eq!(*numbered, None);
        }
        other => panic!("expected Heading, got {:?}", other),
    }
    match &parsed[3] {
        DocBlock::Heading {
            text,
            num_prefix,
            numbered,
            ..
        } => {
            assert_eq!(text, "摘要");
            assert_eq!(*num_prefix, None);
            assert_eq!(*numbered, Some(false));
        }
        other => panic!("expected unnumbered Heading, got {:?}", other),
    }
    // Verify CDATA edge case round-tripped verbatim
    match &parsed[7] {
        DocBlock::CodeBlock { code, .. } => {
            assert_eq!(code, "let x = a < b && c > d; // ]]> edge");
        }
        other => panic!("expected CodeBlock, got {:?}", other),
    }
}

#[test]
fn test_od_xml_forgiving_ampersand_and_strips_forbidden_style_attrs() {
    let xml = r#"<od-doc version="1">
  <p id="p1" style="font-size:20px" class="fancy">R&D 部门 &amp; 质量部</p>
  <h1 id="p1"><num>1. </num>重复ID测试</h1>
</od-doc>"#;
    let (blocks, warnings) = od_xml_to_blocks(xml).expect("parse failed");
    assert_eq!(blocks.len(), 2);
    assert!(warnings.iter().any(|w| w.contains("style")));
    assert!(warnings.iter().any(|w| w.contains("重复块 ID")));
    match &blocks[0] {
        DocBlock::Paragraph { runs, .. } => {
            assert_eq!(runs_plain_text(runs), "R&D 部门 & 质量部");
        }
        _ => panic!("expected paragraph"),
    }
    match &blocks[1] {
        DocBlock::Heading {
            id,
            num_prefix,
            text,
            ..
        } => {
            assert_ne!(id, "p1");
            assert_eq!(num_prefix.as_deref(), Some("1. "));
            assert_eq!(text, "重复ID测试");
        }
        _ => panic!("expected heading"),
    }
}

#[test]
fn test_od_zip_assets_dedup_gc_deterministic_and_in_memory_docx_preview() {
    let tmp_dir = TempTestDir::new("onedoc_od_pkg");
    let dir = tmp_dir.path().to_path_buf();
    let od_path = dir.join("sample.od");
    let style = sample_gbt9704_style();

    let png_uri = format!("data:image/png;base64,{TINY_PNG_B64}");
    let gif_uri = format!("data:image/gif;base64,{TINY_GIF_B64}");

    let doc = DocDocument {
        id: "doc-od-1".to_string(),
        title: "内嵌资源测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "插图章节".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            // Two identical PNGs -> must deduplicate to 1 asset!
            DocBlock::Image {
                id: "i1".to_string(),
                src: png_uri.clone(),
                alt: Some("图A".to_string()),
                caption: Some("图1 架构图".to_string()),
                width_mm: Some(80.0),
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "i2".to_string(),
                src: png_uri,
                alt: Some("图A副本".to_string()),
                caption: None,
                width_mm: Some(80.0),
                align: Some("center".to_string()),
            },
            // Second distinct image (GIF)
            DocBlock::Image {
                id: "i3".to_string(),
                src: gif_uri,
                alt: Some("图B".to_string()),
                caption: None,
                width_mm: Some(60.0),
                align: Some("left".to_string()),
            },
        ],
    };

    let mut overrides = BTreeMap::new();
    overrides.insert(
        "/headerFooter/headerText".to_string(),
        serde_json::json!("单文档定制页眉"),
    );

    let save1 = write_od_file(&od_path, &doc, &style, &overrides, Some(&dir))
        .expect("write_od_file 1 failed");
    assert_eq!(save1.assets_written, 2); // 3 image blocks -> 2 deduped assets
    assert_eq!(save1.assets_removed, 0);

    // Verify pure-source ZIP: NO word/* entries, sorted entry names, Stored text entries
    {
        let f = File::open(&od_path).unwrap();
        let mut zip = ZipArchive::new(f).unwrap();
        let mut names = Vec::new();
        for i in 0..zip.len() {
            let entry = zip.by_index(i).unwrap();
            let name = entry.name().to_string();
            assert!(!name.starts_with("word/"), "must not persist word/* in .od");
            if matches!(
                name.as_str(),
                "doc.xml" | "manifest.json" | "style.json" | "overrides.json"
            ) {
                assert_eq!(entry.compression(), CompressionMethod::Stored);
            }
            names.push(name);
        }
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(
            names, sorted,
            "ZIP entries must be deterministically sorted"
        );
    }

    // Read back & compile in-memory DOCX preview with embedded assets/... images!
    let loaded = read_od_file(&od_path).expect("read_od_file failed");
    assert_eq!(loaded.assets.len(), 2);
    assert_eq!(loaded.document.blocks.len(), 4);
    assert_eq!(
        loaded.doc_overrides.get("/headerFooter/headerText"),
        Some(&serde_json::json!("单文档定制页眉"))
    );

    // GC test: remove i3 (the GIF), re-save -> GIF asset must be garbage-collected!
    let mut doc2 = loaded.document.clone();
    doc2.blocks.pop();
    let save2 = write_od_file(&od_path, &doc2, &style, &overrides, Some(&dir))
        .expect("write_od_file 2 failed");
    assert_eq!(save2.assets_written, 1);
    assert_eq!(save2.assets_removed, 1);

    let loaded2 = read_od_file(&od_path).expect("read_od_file 2 failed");
    assert_eq!(loaded2.assets.len(), 1);

    // Plain lines extraction
    let lines = extract_od_plain_lines(&od_path).expect("extract_od_plain_lines failed");
    assert!(lines.iter().any(|l| l.contains("一、插图章节")));
    assert!(lines.iter().any(|l| l.contains("图1 架构图")));
}

#[test]
fn test_od_zip_slip_and_zip_bomb_protection() {
    let tmp_dir = TempTestDir::new("onedoc_od_sec");
    let dir = tmp_dir.path().to_path_buf();

    // 1. Zip-slip with ../evil.txt
    let slip_path = dir.join("slip.od");
    {
        let f = File::create(&slip_path).unwrap();
        let mut zw = ZipWriter::new(f);
        zw.start_file("../evil.txt", SimpleFileOptions::default())
            .unwrap();
        zw.write_all(b"pwned").unwrap();
        zw.finish().unwrap();
    }
    let err = read_od_file(&slip_path).unwrap_err();
    assert!(err.contains("安全拦截"));

    // 2. Zip-slip with backslash or absolute path
    assert!(validate_zip_entry_path("assets\\..\\foo.png").is_err());
    assert!(validate_zip_entry_path("/etc/passwd").is_err());
    assert!(validate_zip_entry_path("C:/Windows/win.ini").is_err());

    // 3. Zip-bomb: single entry > 20MB (highly compressible zeros)
    let bomb_path = dir.join("bomb.od");
    {
        let f = File::create(&bomb_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("doc.xml", opts).unwrap();
        let chunk = vec![b'A'; 1024 * 1024];
        for _ in 0..21 {
            zw.write_all(&chunk).unwrap();
        }
        zw.finish().unwrap();
    }
    let bomb_err = read_od_file(&bomb_path).unwrap_err();
    assert!(bomb_err.contains("20MB"));

    // 4. Zip-bomb: 4 entries x 17MB = 68MB > 64MB total limit
    let total_bomb_path = dir.join("total_bomb.od");
    {
        let f = File::create(&total_bomb_path).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let chunk = vec![b'B'; 1024 * 1024];
        for idx in 0..4 {
            zw.start_file(format!("assets/blob{idx}.bin"), opts)
                .unwrap();
            for _ in 0..17 {
                zw.write_all(&chunk).unwrap();
            }
        }
        zw.finish().unwrap();
    }
    let total_err = read_od_file(&total_bomb_path).unwrap_err();
    assert!(total_err.contains("64MB"));

    // Dangerous img src (javascript:, data:image/svg+xml, assets/../) must be stripped with warning
    let (xss_blocks, xss_warnings) = od_xml_to_blocks(
            "<od-doc version=\"1\"><figure id=\"f1\"><img src=\"javascript:alert(1)\" /></figure><figure id=\"f2\"><img src=\"data:image/svg+xml;base64,PHN2Zz4=\" /></figure><figure id=\"f3\"><img src=\"assets/../secret.png\" /></figure></od-doc>",
        )
        .expect("xss xml should sanitize cleanly");
    assert_eq!(xss_blocks.len(), 3);
    assert_eq!(xss_warnings.len(), 3);
    for b in &xss_blocks {
        assert!(matches!(b, DocBlock::Image { src, .. } if src.is_empty()));
    }
}

#[test]
fn test_od_save_as_asset_inheritance_and_unclosed_xml_rejection() {
    let tmp_dir = TempTestDir::new("onedoc_od_saveas");
    let dir = tmp_dir.path().to_path_buf();
    let style = sample_gbt9704_style();

    let doc = DocDocument {
        id: "doc-saveas-1".to_string(),
        title: "另存为测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h1".to_string(),
                level: 1,
                text: "概述".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("logo".to_string()),
                caption: None,
                width_mm: Some(40.0),
                align: None,
            },
        ],
    };

    let target_od = dir.join("source.od");
    write_od_file(&target_od, &doc, &style, &BTreeMap::new(), Some(&dir))
        .expect("write_od_file failed");
    let loaded = read_od_file(&target_od).expect("read source .od failed");
    assert_eq!(loaded.assets.len(), 1);
    assert!(loaded.document.blocks.iter().any(|b| matches!(
        b,
        DocBlock::Image { src, .. } if src.starts_with("assets/") && src.ends_with(".png")
    )));

    // Save As to a new path must carry over assets from source_od_path
    let copy_od = dir.join("copy.od");
    let save_as = write_od_file_with_source(
        &copy_od,
        &loaded.document,
        &loaded.template_snapshot,
        &BTreeMap::new(),
        Some(&dir),
        Some(&target_od),
        None,
    )
    .expect("save as failed");
    assert_eq!(save_as.assets_written, 1);
    assert!(save_as.warnings.is_empty());

    // Unclosed XML must be rejected; &nbsp; and <th> without <thead> must parse cleanly
    assert!(od_xml_to_blocks("<od-doc version=\"1\"><p id=\"p1\">unclosed").is_err());
    let (tbl_blocks, _) = od_xml_to_blocks(
            "<od-doc version=\"1\"><p id=\"p1\">A&nbsp;B</p><table id=\"t1\"><tr><th>列1</th></tr><tr><td>值1</td></tr></table></od-doc>",
        )
        .expect("nbsp and thead-less table should parse");
    assert_eq!(tbl_blocks.len(), 2);
    match &tbl_blocks[1] {
        DocBlock::Table { headers, rows, .. } => {
            assert_eq!(headers, &vec!["列1".to_string()]);
            assert_eq!(rows, &vec![vec!["值1".to_string()]]);
        }
        _ => panic!("expected table"),
    }
}

#[test]
fn test_blocks_to_od_xml_omits_ids_and_empty_num_while_reading_legacy() {
    let blocks = vec![
        DocBlock::Title {
            id: "ttl9".to_string(),
            text: "标题".to_string(),
        },
        DocBlock::Heading {
            id: "h9".to_string(),
            level: 2,
            text: "自动编号章节".to_string(),
            num_prefix: None,
            numbered: None,
        },
        DocBlock::Heading {
            id: "h10".to_string(),
            level: 2,
            text: "空前缀章节".to_string(),
            num_prefix: Some("".to_string()),
            numbered: Some(false),
        },
        DocBlock::Paragraph {
            id: "p9".to_string(),
            runs: vec![TextRun::plain("正文内容")],
            indent: None,
            align: None,
        },
    ];
    let xml = blocks_to_od_xml(&blocks);
    assert!(!xml.contains("id="));
    assert!(!xml.contains("<num>"));
    assert!(xml.contains("<h2>自动编号章节</h2>"));
    assert!(xml.contains("<h2 numbered=\"false\">空前缀章节</h2>"));
    assert!(xml.contains("<p>正文内容</p>"));

    // Parser MUST continue reading legacy .od XML containing explicit id="..." and <num>
    let legacy_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <od-title id="legacy-t">旧标题</od-title>
  <h3 id="h6"><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>
  <p id="p2" align="justify">旧正文</p>
</od-doc>"#;
    let (parsed, warnings) = od_xml_to_blocks(legacy_xml).expect("legacy parse failed");
    assert!(warnings.is_empty());
    assert!(
        matches!(&parsed[0], DocBlock::Title { id, text } if id == "legacy-t" && text == "旧标题")
    );
    assert!(matches!(
        &parsed[1],
        DocBlock::Heading { id, level: 3, num_prefix, text, .. }
            if id == "h6" && num_prefix.as_deref() == Some("（一）") && text == "漏洞挖掘面临的突出矛盾"
    ));
    assert!(matches!(
        &parsed[2],
        DocBlock::Paragraph { id, align, .. } if id == "p2" && align.as_deref() == Some("justify")
    ));

    // Re-serializing legacy blocks strips id attributes cleanly
    let reserialized = blocks_to_od_xml(&parsed);
    assert!(!reserialized.contains("id=\""));
    assert!(reserialized.contains("<h3><num>（一）</num>漏洞挖掘面临的突出矛盾</h3>"));
}

#[test]
fn test_non_blocking_save_invalid_style_and_read_broken_xml_and_local_img_security() {
    let tmp_dir = TempTestDir::new("onedoc_od_resilience");
    let dir = tmp_dir.path().to_path_buf();

    // 1. Invalid style/overrides MUST NOT block saving user prose; warnings recorded instead
    let mut bad_style = sample_gbt9704_style();
    bad_style.page.margin_left_mm = 150.0;
    bad_style.page.margin_right_mm = 100.0; // 250 >= 210mm invalid printable area!
    let mut bad_overrides = BTreeMap::new();
    bad_overrides.insert(
        "/typography/body/sizePt".to_string(),
        serde_json::json!(-5.0),
    );

    // Also include dangerous/local/UNC img src -> must NEVER fs::read, strip to "" + warn
    let secret_png = dir.join("secret.png");
    fs::write(&secret_png, STANDARD.decode(TINY_PNG_B64).unwrap()).unwrap();
    let doc = DocDocument {
        id: "doc-resil".to_string(),
        title: "容错保存测试".to_string(),
        style_profile_id: bad_style.id.clone(),
        updated_at: "2026-11-28T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("重要正文绝不能因为样式报错而丢失。")],
                indent: None,
                align: None,
            },
            DocBlock::Image {
                id: "img1".to_string(),
                src: secret_png.to_string_lossy().to_string(),
                alt: Some("绝对路径".to_string()),
                caption: None,
                width_mm: None,
                align: None,
            },
            DocBlock::Image {
                id: "img2".to_string(),
                src: r"\\evil-smb\share\ntlm.png".to_string(),
                alt: Some("UNC路径".to_string()),
                caption: None,
                width_mm: None,
                align: None,
            },
            DocBlock::Image {
                id: "img3".to_string(),
                src: "https://example.com/public.png".to_string(),
                alt: Some("外链".to_string()),
                caption: None,
                width_mm: None,
                align: None,
            },
        ],
    };

    let od_path = dir.join("resil.od");
    let saved = write_od_file(&od_path, &doc, &bad_style, &bad_overrides, Some(&dir))
        .expect("invalid style must NOT block saving .od");
    assert!(od_path.is_file());
    assert_eq!(
        saved.assets_written, 0,
        "local/UNC images must NEVER be ingested silently"
    );
    assert!(saved
        .warnings
        .iter()
        .any(|w| w.contains("模板样式校验告警")));
    assert!(saved
        .warnings
        .iter()
        .any(|w| w.contains("文档样式覆写校验告警")));
    assert!(saved.warnings.iter().any(|w| w.contains("安全拦截")));
    match &saved.document.blocks[1] {
        DocBlock::Image { src, .. } => assert!(src.is_empty()),
        _ => panic!("expected image"),
    }
    match &saved.document.blocks[2] {
        DocBlock::Image { src, .. } => assert!(src.is_empty()),
        _ => panic!("expected image"),
    }
    match &saved.document.blocks[3] {
        DocBlock::Image { src, .. } => assert_eq!(src, "https://example.com/public.png"),
        _ => panic!("expected image"),
    }

    // 2. Broken doc.xml inside .od MUST return Ok(payload) with raw docXml + error for source repair
    let broken_od = dir.join("broken_xml.od");
    {
        let f = File::create(&broken_od).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let manifest = OdManifest {
            format: OD_FORMAT.to_string(),
            schema_version: 1,
            doc_id: "broken-1".to_string(),
            title: "损坏文档".to_string(),
            template_id: "gov-gbt9704".to_string(),
            template_name: "公文".to_string(),
            template_hash: "0".repeat(64),
            updated_at: "2026-11-28T00:00:00Z".to_string(),
        };
        zw.start_file("manifest.json", opts).unwrap();
        zw.write_all(serde_json::to_string(&manifest).unwrap().as_bytes())
            .unwrap();
        zw.start_file("style.json", opts).unwrap();
        zw.write_all(
            serde_json::to_string(&sample_gbt9704_style())
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
        zw.start_file("doc.xml", opts).unwrap();
        zw.write_all(b"<od-doc version=\"1\"><p id=\"p1\">unclosed tag")
            .unwrap();
        zw.finish().unwrap();
    }
    let recovered =
        read_od_file(&broken_od).expect("broken doc.xml should open in source recovery mode");
    assert!(recovered.error.is_some());
    assert!(recovered.document.blocks.is_empty());
    assert_eq!(
        recovered.doc_xml,
        "<od-doc version=\"1\"><p id=\"p1\">unclosed tag"
    );

    // 3. Explicit user-initiated local image ingestion helper
    let ok_uri = read_local_image_data_uri(&secret_png, Some(&dir))
        .expect("valid PNG inside workspace should succeed");
    assert!(ok_uri.starts_with("data:image/png;base64,"));
    // Reject UNC
    assert!(read_local_image_data_uri(Path::new(r"\\host\share\x.png"), Some(&dir)).is_err());
    // Reject non-image text renamed to .png
    let fake_png = dir.join("fake.png");
    fs::write(&fake_png, b"not actually a png").unwrap();
    assert!(read_local_image_data_uri(&fake_png, Some(&dir)).is_err());
    // Reject workspace escape
    let sub_ws = dir.join("subws");
    fs::create_dir_all(&sub_ws).unwrap();
    assert!(read_local_image_data_uri(&secret_png, Some(&sub_ws)).is_err());
}

#[test]
fn test_od_recovery_save_after_external_delete_with_fallback_assets_preserves_bytes() {
    let tmp_dir = TempTestDir::new("onedoc_od_recover_ok");
    let dir = tmp_dir.path();
    let od_path = dir.join("recover_me.od");
    let style = sample_gbt9704_style();

    let original_png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
    let original_gif_bytes = STANDARD.decode(TINY_GIF_B64).unwrap();

    let doc = DocDocument {
        id: "doc-recover-1".to_string(),
        title: "外删恢复保存测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("初始正文")],
                indent: None,
                align: None,
            },
            DocBlock::Image {
                id: "img-png".to_string(),
                src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                alt: Some("png".to_string()),
                caption: None,
                width_mm: Some(50.0),
                align: Some("center".to_string()),
            },
            DocBlock::Image {
                id: "img-gif".to_string(),
                src: format!("data:image/gif;base64,{TINY_GIF_B64}"),
                alt: Some("gif".to_string()),
                caption: None,
                width_mm: Some(40.0),
                align: Some("left".to_string()),
            },
        ],
    };

    write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("initial write_od_file failed");
    let original_raw_assets = load_od_assets_map(&od_path).expect("load original assets");
    assert_eq!(original_raw_assets.len(), 2);

    let loaded = read_od_file(&od_path).expect("read_od_file before delete failed");
    assert_eq!(loaded.assets.len(), 2);

    // Simulate external deletion on disk
    fs::remove_file(&od_path).expect("delete .od on disk");
    assert!(!od_path.exists());

    // Edit prose in memory while image blocks still reference assets/...
    let mut edited_doc = loaded.document.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut edited_doc.blocks[0] {
        *runs = vec![TextRun::plain("外删后继续编辑的正文")];
    }

    // Recover save using cached data-URI fallback assets (odAssets from frontend)
    let recovered_save = write_od_file_with_source(
        &od_path,
        &edited_doc,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&loaded.assets),
    )
    .expect("recovery save with cached data URI assets should succeed");
    assert_eq!(recovered_save.assets_written, 2);
    assert!(recovered_save.warnings.is_empty());
    assert!(od_path.is_file());

    // Re-open and compare every embedded asset byte-for-byte
    let reopened = read_od_file(&od_path).expect("reopen recovered .od failed");
    assert_eq!(reopened.assets.len(), 2);
    assert_eq!(reopened.assets, loaded.assets);

    let recovered_raw_assets = load_od_assets_map(&od_path).expect("load recovered raw assets");
    assert_eq!(recovered_raw_assets, original_raw_assets);
    assert!(recovered_raw_assets
        .values()
        .any(|bytes| bytes == &original_png_bytes));
    assert!(recovered_raw_assets
        .values()
        .any(|bytes| bytes == &original_gif_bytes));

    // Also verify raw base64 (non-data-URI) fallback assets work identically
    fs::remove_file(&od_path).expect("delete .od for raw base64 test");
    assert!(!od_path.exists());
    let raw_b64_fallback: BTreeMap<String, String> = original_raw_assets
        .iter()
        .map(|(k, v)| (k.clone(), STANDARD.encode(v)))
        .collect();
    let raw_b64_save = write_od_file_with_source(
        &od_path,
        &edited_doc,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&raw_b64_fallback),
    )
    .expect("recovery save with raw base64 fallback assets should succeed");
    assert_eq!(raw_b64_save.assets_written, 2);
    let raw_b64_assets = load_od_assets_map(&od_path).expect("load raw b64 recovered assets");
    assert_eq!(raw_b64_assets, original_raw_assets);
}

#[test]
fn test_od_recovery_save_rejects_missing_or_invalid_fallback_assets_without_writing() {
    let tmp_dir = TempTestDir::new("onedoc_od_recover_err");
    let dir = tmp_dir.path();
    let od_path = dir.join("missing_assets.od");
    let style = sample_gbt9704_style();

    let doc = DocDocument {
        id: "doc-recover-err".to_string(),
        title: "缺失资源拒写测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Image {
            id: "img1".to_string(),
            src: format!("data:image/png;base64,{TINY_PNG_B64}"),
            alt: Some("logo".to_string()),
            caption: None,
            width_mm: Some(50.0),
            align: None,
        }],
    };

    write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
        .expect("initial write_od_file failed");
    let loaded = read_od_file(&od_path).expect("read_od_file failed");
    let asset_key = loaded
        .assets
        .keys()
        .next()
        .expect("must contain asset key")
        .clone();

    // Externally delete the file
    fs::remove_file(&od_path).expect("delete .od on disk");
    assert!(!od_path.exists());

    // 1. Without fallback assets -> MUST fail and MUST NOT write a broken ZIP
    let err_none = write_od_file_with_source(
        &od_path,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        None,
    )
    .expect_err("saving without cached assets after disk deletion must fail");
    assert!(err_none.contains(&asset_key));
    assert!(
        !od_path.exists(),
        "failed save must not write a broken .od ZIP to disk"
    );

    // 2. With corrupt / non-raster fallback asset -> MUST fail and MUST NOT write a broken ZIP
    let mut corrupt_fallback = BTreeMap::new();
    corrupt_fallback.insert(
        asset_key.clone(),
        "data:image/png;base64,bm90LWEtcmVhbC1wbmc=".to_string(),
    );
    let err_corrupt = write_od_file_with_source(
        &od_path,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
        Some(&od_path),
        Some(&corrupt_fallback),
    )
    .expect_err("saving with corrupt fallback asset must fail");
    assert!(err_corrupt.contains(&asset_key));
    assert!(
        !od_path.exists(),
        "corrupt fallback asset must not write a broken .od ZIP to disk"
    );
}

#[test]
fn test_od_write_enforces_read_side_total_single_and_entry_count_limits_without_modifying_disk() {
    let tmp_dir = TempTestDir::new("onedoc_od_write_limits");
    let dir = tmp_dir.path();
    let style = sample_gbt9704_style();

    // 1. Near-64MiB valid .od package: adding prose pushes total (assets + doc.xml + json) > 64 MiB
    //    MUST fail write AND leave original disk bytes untouched!
    let od_total_path = dir.join("near_64m.od");
    let asset_size = (16 * 1024 * 1024) - (64 * 1024); // 4 * (16 MiB - 64 KiB) = 64 MiB - 256 KiB
    let mut fallback_near_limit: BTreeMap<String, String> = BTreeMap::new();
    let mut near_blocks = vec![DocBlock::Paragraph {
        id: "p1".to_string(),
        runs: vec![TextRun::plain("初始短正文")],
        indent: None,
        align: None,
    }];
    for idx in 0..4u8 {
        let mut png_bytes = vec![0u8; asset_size];
        png_bytes[0..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png_bytes[8] = idx;
        let key = format!("assets/near_{idx}.png");
        fallback_near_limit.insert(key.clone(), STANDARD.encode(&png_bytes));
        near_blocks.push(DocBlock::Image {
            id: format!("img-{idx}"),
            src: key,
            alt: None,
            caption: None,
            width_mm: Some(50.0),
            align: None,
        });
    }
    let near_doc = DocDocument {
        id: "doc-near-64m".to_string(),
        title: "接近 64MB 上限测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: near_blocks,
    };
    write_od_file_with_source(
        &od_total_path,
        &near_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        None,
        Some(&fallback_near_limit),
    )
    .expect("package slightly below 64 MiB total must write cleanly");
    let _reopened_ok =
        read_od_file(&od_total_path).expect("package slightly below 64 MiB must reopen cleanly");
    let original_total_bytes = fs::read(&od_total_path).unwrap();

    // Add 300 KiB of prose: assets alone stay < 64 MiB, but total zip_entries > 64 MiB
    let mut overflow_doc = near_doc.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut overflow_doc.blocks[0] {
        *runs = vec![TextRun::plain("A".repeat(300 * 1024))];
    }
    let err_total = write_od_file_with_source(
        &od_total_path,
        &overflow_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_total_path),
        None,
    )
    .expect_err("write exceeding 64 MiB total uncompressed size must fail");
    assert!(
        err_total.contains("64MB"),
        "expected 64MB limit error, got: {err_total}"
    );
    assert_eq!(
        fs::read(&od_total_path).unwrap(),
        original_total_bytes,
        "failed total-size write must leave existing .od bytes untouched"
    );

    // Also test external-delete + fallback_assets + prose overflow does NOT create an unreadable file
    fs::remove_file(&od_total_path).unwrap();
    let err_recover_overflow = write_od_file_with_source(
        &od_total_path,
        &overflow_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_total_path),
        Some(&fallback_near_limit),
    )
    .expect_err("recovery write exceeding 64 MiB total must fail");
    assert!(err_recover_overflow.contains("64MB"));
    assert!(
        !od_total_path.exists(),
        "failed recovery write must not create unreadable .od on disk"
    );

    // 2. Single entry > 20 MiB (doc.xml > 20 MiB) -> MUST fail & leave existing file untouched
    let od_single_path = dir.join("single_20m.od");
    let small_doc = DocDocument {
        id: "doc-single-limit".to_string(),
        title: "单条目限制".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("原始内容")],
            indent: None,
            align: None,
        }],
    };
    write_od_file(
        &od_single_path,
        &small_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect("initial write for single-entry test");
    let original_single_bytes = fs::read(&od_single_path).unwrap();

    let mut huge_xml_doc = small_doc.clone();
    huge_xml_doc.blocks = vec![DocBlock::Paragraph {
        id: "p-huge".to_string(),
        runs: vec![TextRun::plain("X".repeat((20 * 1024 * 1024) + 1024))],
        indent: None,
        align: None,
    }];
    let err_single = write_od_file(
        &od_single_path,
        &huge_xml_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect_err("single doc.xml entry > 20 MiB must be rejected");
    assert!(
        err_single.contains("20MB"),
        "expected 20MB limit error, got: {err_single}"
    );
    assert_eq!(
        fs::read(&od_single_path).unwrap(),
        original_single_bytes,
        "failed 20MB write must leave existing .od bytes untouched"
    );

    // 3. Entry count > 1024 (1021 assets + 4 core entries = 1025) -> MUST fail & leave existing file untouched
    let od_count_path = dir.join("entries_1024.od");
    write_od_file(
        &od_count_path,
        &small_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
    )
    .expect("initial write for entry-count test");
    let original_count_bytes = fs::read(&od_count_path).unwrap();

    let mut many_fallback: BTreeMap<String, String> = BTreeMap::new();
    let mut many_blocks = Vec::with_capacity(1021);
    for idx in 0..1021usize {
        let key = format!("assets/item_{idx:04}.png");
        many_fallback.insert(key.clone(), TINY_PNG_B64.to_string());
        many_blocks.push(DocBlock::Image {
            id: format!("img-{idx}"),
            src: key,
            alt: None,
            caption: None,
            width_mm: Some(20.0),
            align: None,
        });
    }
    let many_entries_doc = DocDocument {
        id: "doc-count-limit".to_string(),
        title: "条目数量限制".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: many_blocks,
    };
    let err_count = write_od_file_with_source(
        &od_count_path,
        &many_entries_doc,
        &style,
        &BTreeMap::new(),
        Some(dir),
        Some(&od_count_path),
        Some(&many_fallback),
    )
    .expect_err("archive exceeding 1024 entries must be rejected");
    assert!(
        err_count.contains("1024"),
        "expected 1024 entry limit error, got: {err_count}"
    );
    assert_eq!(
        fs::read(&od_count_path).unwrap(),
        original_count_bytes,
        "failed entry-count write must leave existing .od bytes untouched"
    );
}

#[test]
fn test_write_od_file_create_new_is_exclusive_and_never_overwrites() {
    let tmp_dir = TempTestDir::new("onedoc_od_create_new");
    let dir = tmp_dir.path();
    let style = sample_gbt9704_style();
    let doc_a = DocDocument {
        id: "doc-orig".to_string(),
        title: "原始文档".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("原始内容不可被新建覆盖")],
            indent: None,
            align: None,
        }],
    };
    let doc_b = DocDocument {
        id: "doc-new".to_string(),
        title: "同名新建".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-29T00:01:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("绝不能覆盖已有文件")],
            indent: None,
            align: None,
        }],
    };

    let od_path = dir.join("exclusive.od");
    let create_opts = OdWriteOptions {
        existing_or_workspace_root: Some(dir),
        source_od_path: None,
        fallback_assets: None,
        create_new: true,
    };

    // 1. Fresh exclusive creation succeeds
    let saved =
        write_od_file_with_options(&od_path, &doc_a, &style, &BTreeMap::new(), &create_opts)
            .expect("fresh create_new .od should succeed");
    assert_eq!(saved.manifest.doc_id, "doc-orig");
    let original_bytes = fs::read(&od_path).unwrap();

    // 2. Second exclusive creation on same path MUST fail with [ALREADY_EXISTS]
    //    and leave existing .od bytes untouched
    let err = write_od_file_with_options(&od_path, &doc_b, &style, &BTreeMap::new(), &create_opts)
        .expect_err("create_new must reject existing .od file");
    assert!(
        err.starts_with("[ALREADY_EXISTS]"),
        "expected [ALREADY_EXISTS], got: {err}"
    );
    assert_eq!(
        fs::read(&od_path).unwrap(),
        original_bytes,
        "rejected create_new must leave existing .od bytes untouched"
    );
    let reloaded = read_od_file(&od_path).expect("original .od must remain valid");
    assert_eq!(reloaded.manifest.doc_id, "doc-orig");

    // 3. Concurrent exclusive creations: exactly 1 succeeds, others get [ALREADY_EXISTS]
    let race_path = dir.join("race.od");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
    let mut handles = Vec::new();
    for idx in 0..4 {
        let p = race_path.clone();
        let d = dir.to_path_buf();
        let s = style.clone();
        let b = std::sync::Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            let doc = DocDocument {
                id: format!("race-{idx}"),
                title: format!("Race {idx}"),
                style_profile_id: s.id.clone(),
                updated_at: "2026-11-29T00:02:00Z".to_string(),
                blocks: vec![DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain(format!("winner-{idx}"))],
                    indent: None,
                    align: None,
                }],
            };
            let opts = OdWriteOptions {
                existing_or_workspace_root: Some(d.as_path()),
                source_od_path: None,
                fallback_assets: None,
                create_new: true,
            };
            b.wait();
            write_od_file_with_options(&p, &doc, &s, &BTreeMap::new(), &opts)
        }));
    }
    let results: Vec<Result<OdSaveResult, String>> =
        handles.into_iter().map(|h| h.join().unwrap()).collect();
    let ok_count = results.iter().filter(|r| r.is_ok()).count();
    let exists_count = results
        .iter()
        .filter(|r| matches!(r, Err(e) if e.starts_with("[ALREADY_EXISTS]")))
        .count();
    assert_eq!(
        ok_count, 1,
        "exactly one thread may win exclusive .od creation"
    );
    assert_eq!(exists_count, 3, "losing threads must get [ALREADY_EXISTS]");
    assert!(
        read_od_file(&race_path).is_ok(),
        "winning .od must be valid"
    );
    let leftover_tmp = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .count();
    assert_eq!(leftover_tmp, 0, "no temporary staging files may remain");
}

#[test]
fn test_b1_b6_b9_read_wide_write_strict_and_legacy_asset_migration() {
    let tmp_dir = TempTestDir::new("onedoc_b6_legacy_asset");
    let dir = tmp_dir.path();
    let legacy_od = dir.join("legacy_multiseg.od");
    let png_bytes = STANDARD.decode(TINY_PNG_B64).unwrap();
    let style = sample_gbt9704_style();

    // Build a legacy .od package containing a safe multi-segment asset path `assets/sub/photo.png`
    {
        let f = File::create(&legacy_od).unwrap();
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let manifest = OdManifest {
            format: OD_FORMAT.to_string(),
            schema_version: 1,
            doc_id: "legacy-img-doc".to_string(),
            title: "存量多段资产测试".to_string(),
            template_id: style.id.clone(),
            template_name: style.name.clone(),
            template_hash: compute_style_hash(&style),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
        };
        zw.start_file("assets/sub/photo.png", opts).unwrap();
        zw.write_all(&png_bytes).unwrap();
        zw.start_file("doc.xml", opts).unwrap();
        zw.write_all(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <h1 numbered="true">摘要</h1>
  <figure><img src="assets/sub/photo.png" alt="存量图" /></figure>
  <od-section-break break-type="nextPage" header-text="" footer-text="" />
</od-doc>
"#
            .as_bytes(),
        )
        .unwrap();
        zw.start_file("manifest.json", opts).unwrap();
        zw.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes())
            .unwrap();
        zw.start_file("style.json", opts).unwrap();
        zw.write_all(serde_json::to_string_pretty(&style).unwrap().as_bytes())
            .unwrap();
        zw.finish().unwrap();
    }

    // Read side: preserves legacy multi-segment asset src & emits explicit warning (no silent loss!)
    let loaded = read_od_file(&legacy_od).expect("legacy multi-segment .od must open cleanly");
    assert!(loaded.error.is_none());
    assert!(loaded.assets.contains_key("assets/sub/photo.png"));
    assert!(
        loaded
            .warnings
            .iter()
            .any(|w| w.contains("assets/sub/photo.png")),
        "expected legacy multi-segment warning, got: {:?}",
        loaded.warnings
    );
    assert!(matches!(
        &loaded.document.blocks[0],
        DocBlock::Heading {
            numbered: Some(true),
            ..
        }
    ));
    assert!(matches!(
        &loaded.document.blocks[1],
        DocBlock::Image { src, .. } if src == "assets/sub/photo.png"
    ));
    assert!(matches!(
        &loaded.document.blocks[2],
        DocBlock::SectionBreak { header_text: Some(h), footer_text: Some(f), .. }
            if h.is_empty() && f.is_empty()
    ));

    // Write side: migrating save rewrites legacy multi-segment asset to strict single-segment key
    let saved = write_od_file(
        &legacy_od,
        &loaded.document,
        &loaded.template_snapshot,
        &loaded.doc_overrides,
        Some(dir),
    )
    .expect("saving legacy .od should migrate multi-segment asset cleanly");
    assert_eq!(saved.assets_written, 1);
    assert!(
        saved
            .warnings
            .iter()
            .any(|w| w.contains("迁移为规范单段路径")),
        "expected migration warning, got: {:?}",
        saved.warnings
    );
    let migrated_src = match &saved.document.blocks[1] {
        DocBlock::Image { src, .. } => src.clone(),
        other => panic!("expected Image, got {other:?}"),
    };
    assert!(
        is_strict_single_segment_asset_path(&migrated_src),
        "migrated src must be strict single-segment, got: {migrated_src}"
    );
    assert!(saved.doc_xml.contains("<h1 numbered=\"true\">摘要</h1>"));
    assert!(saved.doc_xml.contains("header-text=\"\" footer-text=\"\""));

    // Reopen after migration -> 0 warnings and intact image
    let reopened = read_od_file(&legacy_od).expect("reopen migrated .od failed");
    assert!(
        reopened.warnings.is_empty(),
        "warnings: {:?}",
        reopened.warnings
    );
    assert_eq!(reopened.assets.len(), 1);
    assert!(reopened.assets.contains_key(&migrated_src));
}

#[test]
fn test_e02_t06_od_template_dotx_roundtrip_inherit_clear_and_unembedded_parity() {
    use crate::style_store::presets::preset_gov_gbt9704;
    let tmp_dir = TempTestDir::new("onedoc_od_dotx");
    let dir = tmp_dir.path();
    let style = preset_gov_gbt9704();
    let doc = DocDocument {
        id: "doc-dotx-rt".to_string(),
        title: "母版打包往返测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Paragraph {
            id: "p1".to_string(),
            runs: vec![TextRun::plain("跨机器母版测试段落")],
            indent: None,
            align: None,
        }],
    };

    // 1. Writing without template.dotx creates classic .od cleanly with native_template = None
    let plain_path = dir.join("plain.od");
    write_od_file(&plain_path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let plain_read = read_od_file(&plain_path).unwrap();
    assert!(plain_read.native_template.is_none());
    assert!(load_od_template_dotx(&plain_path).unwrap().is_none());

    // 2. Build a real .dotx for `style` via docx_compiler::compile_builtin_dotx_bytes
    let dotx_bytes =
        crate::docx_compiler::compile_builtin_dotx_bytes(&style, "external_dotx").unwrap();
    let emb_path = dir.join("embedded.od");
    let opts = OdWriteOptions::default();
    write_od_file_with_template(
        &emb_path,
        &doc,
        &style,
        &BTreeMap::new(),
        &opts,
        OdTemplateDotxWrite::Embed(&dotx_bytes),
    )
    .unwrap();

    let first_bytes = fs::read(&emb_path).unwrap();
    let opened = read_od_file(&emb_path).unwrap();
    let native = opened
        .native_template
        .expect("read_od_file should decode embedded template.dotx metadata");
    assert_eq!(native.id, style.id);
    assert_eq!(native.source_kind, "external_dotx");
    assert_eq!(
        load_od_template_dotx(&emb_path).unwrap().as_deref(),
        Some(dotx_bytes.as_slice())
    );

    // 3. Re-saving via plain write_od_file (InheritExisting) preserves template.dotx bytes deterministically!
    write_od_file(&emb_path, &doc, &style, &BTreeMap::new(), None).unwrap();
    let second_bytes = fs::read(&emb_path).unwrap();
    assert_eq!(
        first_bytes, second_bytes,
        "resave via InheritExisting must preserve identical .od + template.dotx bytes"
    );

    // 4. Switching style or explicit Clear drops template.dotx cleanly
    write_od_file_with_template(
        &emb_path,
        &doc,
        &style,
        &BTreeMap::new(),
        &opts,
        OdTemplateDotxWrite::Clear,
    )
    .unwrap();
    let cleared = read_od_file(&emb_path).unwrap();
    assert!(cleared.native_template.is_none());
    assert!(load_od_template_dotx(&emb_path).unwrap().is_none());
}
