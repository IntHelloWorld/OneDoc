use super::redline_xml::{extract_body_elements, BodyEl};
use super::*;
use crate::docx_compiler::compile_docx_bytes;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::test_support::TempTestDir;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
fn assert_valid_xml(xml: &str, label: &str) {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => panic!("Invalid XML in {label}: {e}\n{xml}"),
        }
    }
}

fn build_sample_doc_with_custom_entries(path: &Path) -> (Vec<u8>, Vec<u8>) {
    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "d1".to_string(),
        title: "测试文档".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "t1".to_string(),
                text: "关于开展数字化专项工作的通知".to_string(),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain(
                    "各部门应当按照甲方要求于本月底完成材料报送。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                id: "p2".to_string(),
                runs: vec![TextRun::plain("第二段待删除内容。")],
                indent: None,
                align: None,
            },
        ],
    };
    let compiled = compile_docx_bytes(&doc, &style).unwrap();
    let mut zip_in = ZipArchive::new(Cursor::new(&compiled)).unwrap();
    let buf = Cursor::new(Vec::new());
    let mut zip_out = ZipWriter::new(buf);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for i in 0..zip_in.len() {
        let mut e = zip_in.by_index(i).unwrap();
        let name = e.name().to_string();
        if name == "word/theme/theme1.xml" {
            continue;
        }
        let mut bytes = Vec::new();
        e.read_to_end(&mut bytes).unwrap();
        zip_out.start_file(&name, opts).unwrap();
        zip_out.write_all(&bytes).unwrap();
    }

    let seal_png = b"\x89PNG\r\n\x1a\nCUSTOM_SEAL_BINARY_PAYLOAD_12345".to_vec();
    let theme_xml = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"GovTheme\"/>".to_vec();

    zip_out.start_file("word/media/seal.png", opts).unwrap();
    zip_out.write_all(&seal_png).unwrap();
    zip_out.start_file("word/theme/theme1.xml", opts).unwrap();
    zip_out.write_all(&theme_xml).unwrap();

    let bytes = zip_out.finish().unwrap().into_inner();
    fs::write(path, bytes).unwrap();
    (seal_png, theme_xml)
}

#[test]
fn test_patch_docx_preserves_zip_entries_track_changes_and_comments() {
    let tmp_dir = TempTestDir::new("onedoc_docx_patcher_test");
    let dir = tmp_dir.path();

    let src_path = dir.join("source.docx");
    let out_path = dir.join("patched.docx");
    let (seal_png, theme_xml) = build_sample_doc_with_custom_entries(&src_path);

    let paras = inspect_docx_paragraphs(&src_path.to_string_lossy()).unwrap();
    assert_eq!(paras.len(), 3);
    assert_eq!(paras[0].style_id.as_deref(), Some("OneDocTitle"));
    assert!(paras[1].text.contains("甲方"));

    let ops = vec![
        DocxPatchOperation::FindReplace {
            find: "甲方".to_string(),
            replace: "采购方".to_string(),
            occurrence: Some(1),
            as_track_change: Some(true),
        },
        DocxPatchOperation::InsertAfter {
            paragraph_index: 1,
            text: "补充条款：逾期未报送将予以通报。".to_string(),
            style_id: None,
            as_track_change: Some(true),
        },
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 2,
            as_track_change: Some(true),
        },
        DocxPatchOperation::AddComment {
            paragraph_index: 0,
            target_text: Some("数字化".to_string()),
            comment: "请核对标题文号规范".to_string(),
            author: Some("法务审核".to_string()),
        },
    ];

    let res = patch_docx(
        &src_path.to_string_lossy(),
        &out_path.to_string_lossy(),
        ops,
        Some("张审校".to_string()),
    )
    .unwrap();
    assert_eq!(res.applied_count, 4);
    assert!(res.track_changes_count >= 3);
    assert_eq!(res.comments_added, 1);

    let mut out_zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();

    // (a) Custom ZIP entries survive byte-for-byte
    let mut got_seal = Vec::new();
    out_zip
        .by_name("word/media/seal.png")
        .unwrap()
        .read_to_end(&mut got_seal)
        .unwrap();
    assert_eq!(got_seal, seal_png);

    let mut got_theme = Vec::new();
    out_zip
        .by_name("word/theme/theme1.xml")
        .unwrap()
        .read_to_end(&mut got_theme)
        .unwrap();
    assert_eq!(got_theme, theme_xml);

    // (b) <w:del>/<w:ins> valid XML with author & date
    let mut doc_xml = String::new();
    out_zip
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert_valid_xml(&doc_xml, "word/document.xml");
    assert!(doc_xml.contains("<w:del "));
    assert!(doc_xml.contains("<w:ins "));
    assert!(doc_xml.contains("w:author=\"张审校\""));
    assert!(doc_xml.contains("w:date=\""));
    assert!(doc_xml.contains("w:delText"));
    assert!(doc_xml.contains("采购"));
    assert!(doc_xml.contains("甲"));
    let patched_paras = inspect_docx_paragraphs(&out_path.to_string_lossy()).unwrap();
    assert_eq!(patched_paras.len(), 4);
    assert!(patched_paras[1].text.contains("采购方"));
    assert!(patched_paras[2].text.contains("补充条款"));
    assert!(doc_xml.contains("<w:commentRangeStart "));
    assert!(doc_xml.contains("<w:commentRangeEnd "));
    assert!(doc_xml.contains("<w:commentReference "));

    // (c) word/comments.xml + rels + [Content_Types].xml
    let mut comments_xml = String::new();
    out_zip
        .by_name("word/comments.xml")
        .unwrap()
        .read_to_string(&mut comments_xml)
        .unwrap();
    assert_valid_xml(&comments_xml, "word/comments.xml");
    assert!(comments_xml.contains("w:author=\"法务审核\""));
    assert!(comments_xml.contains("请核对标题文号规范"));

    let mut rels_xml = String::new();
    out_zip
        .by_name("word/_rels/document.xml.rels")
        .unwrap()
        .read_to_string(&mut rels_xml)
        .unwrap();
    assert_valid_xml(&rels_xml, "word/_rels/document.xml.rels");
    assert!(rels_xml.contains("relationships/comments"));

    let mut ct_xml = String::new();
    out_zip
        .by_name("[Content_Types].xml")
        .unwrap()
        .read_to_string(&mut ct_xml)
        .unwrap();
    assert_valid_xml(&ct_xml, "[Content_Types].xml");
    assert!(ct_xml.contains("/word/comments.xml"));
}

#[test]
fn test_patch_operation_serde_camel_and_snake_case() {
    let camel =
        r#"{"op":"replace_paragraph","paragraphIndex":1,"newText":"abc","asTrackChange":false}"#;
    let snake = r#"{"op":"replace_paragraph","paragraph_index":1,"new_text":"abc","as_track_change":false}"#;
    let a: DocxPatchOperation = serde_json::from_str(camel).unwrap();
    let b: DocxPatchOperation = serde_json::from_str(snake).unwrap();
    match (a, b) {
        (
            DocxPatchOperation::ReplaceParagraph {
                paragraph_index: i1,
                new_text: t1,
                as_track_change: f1,
            },
            DocxPatchOperation::ReplaceParagraph {
                paragraph_index: i2,
                new_text: t2,
                as_track_change: f2,
            },
        ) => {
            assert_eq!(i1, 1);
            assert_eq!(i2, 1);
            assert_eq!(t1, "abc");
            assert_eq!(t2, "abc");
            assert_eq!(f1, Some(false));
            assert_eq!(f2, Some(false));
        }
        _ => panic!("unexpected variant"),
    }

    let comment_json =
        r#"{"op":"add_comment","paragraphIndex":0,"targetText":"关键词","comment":"意见"}"#;
    assert!(serde_json::from_str::<DocxPatchOperation>(comment_json).is_ok());
}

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
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "b1".to_string(),
                text: "智能办公系统建设方案".to_string(),
            },
            DocBlock::Paragraph {
                id: "b2".to_string(),
                runs: vec![TextRun::plain("一期投资预算为五百万元人民币。")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                id: "b3".to_string(),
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
        updated_at: "2026-11-27T01:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "b1".to_string(),
                text: "智能办公系统建设方案".to_string(),
            },
            DocBlock::Paragraph {
                id: "b2".to_string(),
                runs: vec![TextRun::plain("一期投资预算为八百万元人民币，含税。")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                id: "b4".to_string(),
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
fn test_delete_tracked_not_overwritten_by_same_batch_find_replace() {
    let tmp_dir = TempTestDir::new("onedoc_patch_del_find_test");
    let dir = tmp_dir.path();
    let src_path = dir.join("src.docx");
    let out_path = dir.join("out.docx");

    let style = sample_gbt9704_style();
    let doc = DocDocument {
        id: "d-del".to_string(),
        title: "测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-27T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                id: "p0".to_string(),
                runs: vec![TextRun::plain("待删除条款包含关键字")],
                indent: None,
                align: None,
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("保留条款包含关键字")],
                indent: None,
                align: None,
            },
        ],
    };
    crate::docx_compiler::compile_docx_to_file(&doc, &style, &src_path.to_string_lossy()).unwrap();

    let ops = vec![
        DocxPatchOperation::DeleteParagraph {
            paragraph_index: 0,
            as_track_change: Some(true),
        },
        DocxPatchOperation::FindReplace {
            find: "关键字".to_string(),
            replace: "新词".to_string(),
            occurrence: None,
            as_track_change: Some(true),
        },
    ];
    patch_docx(
        &src_path.to_string_lossy(),
        &out_path.to_string_lossy(),
        ops,
        Some("审校".to_string()),
    )
    .unwrap();

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut doc_xml)
        .unwrap();
    assert_valid_xml(&doc_xml, "del+find word/document.xml");
    // Paragraph 0 remains tracked-deleted with original text, never overwritten by 新词
    assert!(doc_xml.contains("<w:delText xml:space=\"preserve\">待删除条款包含关键字</w:delText>"));
    let paras = inspect_docx_paragraphs(&out_path.to_string_lossy()).unwrap();
    assert_eq!(paras[0].text, "");
    assert_eq!(paras[1].text, "保留条款包含新词");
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
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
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
    let out_path = dir.join("should_not_exist.docx");
    let out_str = out_path.to_string_lossy().to_string();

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
    let slip_str = slip_path.to_string_lossy().to_string();
    let err_inspect = inspect_docx_paragraphs(&slip_str).unwrap_err();
    assert!(err_inspect.contains("安全拦截"), "got: {err_inspect}");
    let err_patch = patch_docx(&slip_str, &out_str, vec![], None).unwrap_err();
    assert!(err_patch.contains("安全拦截"), "got: {err_patch}");
    assert!(!out_path.exists());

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
    let single_str = single_bomb.to_string_lossy().to_string();
    let err_single_inspect = inspect_docx_paragraphs(&single_str).unwrap_err();
    assert!(
        err_single_inspect.contains("20MB"),
        "got: {err_single_inspect}"
    );
    let err_single_patch = patch_docx(&single_str, &out_str, vec![], None).unwrap_err();
    assert!(err_single_patch.contains("20MB"), "got: {err_single_patch}");
    assert!(!out_path.exists());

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
    let total_str = total_bomb.to_string_lossy().to_string();
    let err_total_inspect = inspect_docx_paragraphs(&total_str).unwrap_err();
    assert!(
        err_total_inspect.contains("64MB"),
        "got: {err_total_inspect}"
    );
    let err_total_patch = patch_docx(&total_str, &out_str, vec![], None).unwrap_err();
    assert!(err_total_patch.contains("64MB"), "got: {err_total_patch}");
    assert!(!out_path.exists());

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
    let many_str = many_entries.to_string_lossy().to_string();
    let err_many_inspect = inspect_docx_paragraphs(&many_str).unwrap_err();
    assert!(err_many_inspect.contains("1024"), "got: {err_many_inspect}");
    let err_many_patch = patch_docx(&many_str, &out_str, vec![], None).unwrap_err();
    assert!(err_many_patch.contains("1024"), "got: {err_many_patch}");
    assert!(!out_path.exists());
}

#[test]
fn test_od3b_export_docx_redline_embeds_od_assets_images() {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use std::collections::BTreeMap;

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
        updated_at: "2026-11-29T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                id: "p1".to_string(),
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
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h-abs".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-goal".to_string(),
                level: 1,
                text: "总体目标".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-sub".to_string(),
                level: 2,
                text: "实施步骤".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-appendix".to_string(),
                level: 1,
                text: "附则".to_string(),
                num_prefix: None,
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
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "h-abs".to_string(),
                level: 1,
                text: "摘要".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-bg".to_string(),
                level: 1,
                text: "编制背景".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-goal".to_string(),
                level: 1,
                text: "总体目标".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-sub".to_string(),
                level: 2,
                text: "实施步骤".to_string(),
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "h-appendix".to_string(),
                level: 1,
                text: "附则".to_string(),
                num_prefix: None,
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
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "old-h1".to_string(),
                level: 1,
                text: "九、总则".to_string(), // residual handwritten prefix -> compiles to "一、总则"
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "old-h2".to_string(),
                level: 1,
                text: "实施计划".to_string(), // stale num_prefix -> compiles to "二、实施计划"
                num_prefix: Some("八、".to_string()),
                numbered: None,
            },
        ],
    };
    let prop_enabled = DocDocument {
        id: "doc-edge-1".to_string(),
        title: "红线边界测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Heading {
                id: "old-h1".to_string(),
                level: 1,
                text: "总则".to_string(), // cleaned text -> still compiles to "一、总则" (Unchanged!)
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "new-lead".to_string(),
                level: 1,
                text: "背景说明".to_string(), // inserted -> "二、背景说明"
                num_prefix: None,
                numbered: None,
            },
            DocBlock::Heading {
                id: "reid-h2".to_string(), // different ID! must still align via clean text similarity
                level: 1,
                text: "实施计划".to_string(), // shifted -> "三、实施计划"
                num_prefix: None,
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
        updated_at: "2026-11-30T00:00:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "附则".to_string(),
            num_prefix: Some("一、".to_string()),
            numbered: None,
        }],
    };
    let prop_manual = DocDocument {
        id: "doc-edge-2".to_string(),
        title: "手动编号红线".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-11-30T00:01:00Z".to_string(),
        blocks: vec![DocBlock::Heading {
            id: "h1".to_string(),
            level: 1,
            text: "附则".to_string(),
            num_prefix: Some("二、".to_string()),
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

fn assert_redline_part_references_closed(zip: &mut ZipArchive<File>, label: &str) -> Vec<String> {
    use crate::common::xml::{attr_val, local_name_bytes};
    use std::collections::{HashMap, HashSet};

    let read_entry_str = |z: &mut ZipArchive<File>, name: &str| -> String {
        let mut f = z
            .by_name(name)
            .unwrap_or_else(|e| panic!("{label}: missing ZIP entry {name}: {e}"));
        let mut s = String::new();
        f.read_to_string(&mut s).expect("read entry utf8");
        assert_valid_xml(&s, &format!("{label}:{name}"));
        s
    };

    let doc_xml = read_entry_str(zip, "word/document.xml");
    let rels_xml = read_entry_str(zip, "word/_rels/document.xml.rels");
    let ct_xml = read_entry_str(zip, "[Content_Types].xml");

    let mut rels_map: HashMap<String, String> = HashMap::new();
    let mut rdr = Reader::from_str(&rels_xml);
    loop {
        match rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Relationship" {
                    let id = attr_val(e, "Id").expect("Relationship missing Id");
                    let target = attr_val(e, "Target").expect("Relationship missing Target");
                    assert!(
                        rels_map.insert(id.clone(), target).is_none(),
                        "{label}: duplicate Relationship Id {id} in document.xml.rels"
                    );
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: rels XML error: {e}"),
            _ => {}
        }
    }

    let mut overrides: HashSet<String> = HashSet::new();
    let mut ct_rdr = Reader::from_str(&ct_xml);
    loop {
        match ct_rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_bytes(e.name().as_ref()) == b"Override" {
                    if let Some(pn) = attr_val(e, "PartName") {
                        overrides.insert(pn);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: Content_Types XML error: {e}"),
            _ => {}
        }
    }

    let mut referenced_rids: Vec<String> = Vec::new();
    let mut doc_rdr = Reader::from_str(&doc_xml);
    loop {
        match doc_rdr.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"headerReference" || local == b"footerReference" {
                    if let Some(rid) = attr_val(e, "r:id") {
                        referenced_rids.push(rid);
                    }
                } else if local == b"blip" {
                    if let Some(rid) = attr_val(e, "r:embed") {
                        referenced_rids.push(rid);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => panic!("{label}: document.xml error: {e}"),
            _ => {}
        }
    }

    assert!(
        !referenced_rids.is_empty(),
        "{label}: expected at least one header/footer/blip rId reference"
    );

    let mut resolved_targets = Vec::new();
    for rid in referenced_rids {
        let target = rels_map.get(&rid).unwrap_or_else(|| {
            panic!("{label}: orphan rId `{rid}` missing from word/_rels/document.xml.rels")
        });
        let zip_path = format!("word/{}", target.trim_start_matches('/'));
        let mut entry = zip.by_name(&zip_path).unwrap_or_else(|_| {
            panic!("{label}: target `{zip_path}` for `{rid}` missing from ZIP archive")
        });
        if zip_path.ends_with(".xml") {
            let mut xml = String::new();
            entry.read_to_string(&mut xml).unwrap();
            assert_valid_xml(&xml, &format!("{label}:{zip_path}"));
            let part_name = format!("/{zip_path}");
            assert!(
                overrides.contains(&part_name),
                "{label}: Content_Types missing Override for `{part_name}`"
            );
            resolved_targets.push(xml);
        }
    }
    resolved_targets
}

#[test]
fn test_e02_t02_redline_proposed_section_break_custom_hf_closes_all_rids_and_parts() {
    let tmp_dir = TempTestDir::new("onedoc_e02_t02_section_break_union");
    let style = sample_gbt9704_style();

    // Case 1: base has TOC (occupying rId5 -> settings.xml), while proposed removes TOC
    // and adds 2 SectionBreaks with custom header/footer texts (allocating rId5..rId8 for
    // header2/footer2/header3/footer3), testing BOTH missing parts AND rId collision remapping.
    let base_doc = DocDocument {
        id: "doc-sb-base".to_string(),
        title: "分节红线测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Toc {
                id: "toc1".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("基准正文第一段。")],
                indent: None,
                align: None,
            },
        ],
    };

    let prop_doc = DocDocument {
        id: "doc-sb-prop".to_string(),
        title: "分节红线测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("修订正文第一段。")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sb1".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("第二节自定义页眉".to_string()),
                footer_text: Some("第二节自定义页脚".to_string()),
                label: Some("第二节".to_string()),
            },
            DocBlock::Paragraph {
                id: "p2".to_string(),
                runs: vec![TextRun::plain("第二节正文。")],
                indent: None,
                align: None,
            },
            DocBlock::SectionBreak {
                id: "sb2".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("lowerRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("第三节横向页眉".to_string()),
                footer_text: Some("第三节横向页脚".to_string()),
                label: Some("第三节".to_string()),
            },
            DocBlock::Paragraph {
                id: "p3".to_string(),
                runs: vec![TextRun::plain("第三节附录。")],
                indent: None,
                align: None,
            },
        ],
    };

    let out_path = tmp_dir.path().join("redline_section_union.docx");
    export_docx_redline(
        &base_doc,
        &prop_doc,
        &style,
        &out_path.to_string_lossy(),
        Some("审校员".to_string()),
        None,
    )
    .expect("export_docx_redline failed");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let referenced_xmls = assert_redline_part_references_closed(&mut zip, "section_union");
    let joined = referenced_xmls.join("\n");
    assert!(
        joined.contains("第二节自定义页眉"),
        "missing custom section 1 header text in referenced parts"
    );
    assert!(
        joined.contains("第二节自定义页脚"),
        "missing custom section 1 footer text in referenced parts"
    );
    assert!(
        joined.contains("第三节横向页眉"),
        "missing custom section 2 header text in referenced parts"
    );
    assert!(
        joined.contains("第三节横向页脚"),
        "missing custom section 2 footer text in referenced parts"
    );
    // Base's settings.xml (rId5) must remain intact alongside remapped proposed headers/footers.
    assert!(zip.by_name("word/settings.xml").is_ok());
}

#[test]
fn test_e02_t02_redline_single_section_break_header_collision_toc_and_numbering_union() {
    let tmp_dir = TempTestDir::new("onedoc_e02_t02_collision_union");
    let style = sample_gbt9704_style();

    // Base has custom Section 0 header1.xml ("基准首节页眉") and 1 ordered list (numId=2).
    // Proposed overrides Section 0 header1.xml ("修订首节页眉") -> ZIP filename header1.xml collides,
    // adds a Toc (introducing word/settings.xml), adds 2 ordered lists (numId=2,3),
    // and adds ONE trailing SectionBreak with custom header/footer.
    let base_doc = DocDocument {
        id: "doc-col-base".to_string(),
        title: "碰撞并集测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:00:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("基准首节页眉".to_string()),
                footer_text: Some("基准首节页脚".to_string()),
                label: Some("首节".to_string()),
            },
            DocBlock::List {
                id: "ol1".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("基准有序项")]],
            },
        ],
    };

    let prop_doc = DocDocument {
        id: "doc-col-prop".to_string(),
        title: "碰撞并集测试".to_string(),
        style_profile_id: style.id.clone(),
        updated_at: "2026-12-05T00:01:00Z".to_string(),
        blocks: vec![
            DocBlock::SectionBreak {
                id: "sb0".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("portrait".to_string()),
                page_number_style: Some("decimal".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("修订首节页眉".to_string()),
                footer_text: Some("基准首节页脚".to_string()),
                label: Some("首节".to_string()),
            },
            DocBlock::Toc {
                id: "toc-added".to_string(),
                title: Some("目录".to_string()),
                max_level: Some(2),
            },
            DocBlock::List {
                id: "ol1".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("基准有序项")]],
            },
            DocBlock::List {
                id: "ol2".to_string(),
                ordered: true,
                items: vec![vec![TextRun::plain("新增第二个有序列表")]],
            },
            DocBlock::SectionBreak {
                id: "sb-tail".to_string(),
                break_type: Some("nextPage".to_string()),
                orientation: Some("landscape".to_string()),
                page_number_style: Some("upperRoman".to_string()),
                page_number_start: Some(1),
                different_first_page: Some(false),
                header_text: Some("新增末尾节页眉".to_string()),
                footer_text: Some("新增末尾节页脚".to_string()),
                label: Some("末尾节".to_string()),
            },
            DocBlock::Paragraph {
                id: "p-tail".to_string(),
                runs: vec![TextRun::plain("末尾横版内容。")],
                indent: None,
                align: None,
            },
        ],
    };

    let out_path = tmp_dir.path().join("redline_collision_union.docx");
    export_docx_redline(
        &base_doc,
        &prop_doc,
        &style,
        &out_path.to_string_lossy(),
        None,
        None,
    )
    .expect("export_docx_redline failed");

    let mut zip = ZipArchive::new(File::open(&out_path).unwrap()).unwrap();
    let referenced_xmls = assert_redline_part_references_closed(&mut zip, "collision_union");
    let joined = referenced_xmls.join("\n");
    assert!(joined.contains("修订首节页眉"));
    assert!(joined.contains("新增末尾节页眉"));
    assert!(joined.contains("新增末尾节页脚"));

    let mut base_hdr = String::new();
    zip.by_name("word/header1.xml")
        .unwrap()
        .read_to_string(&mut base_hdr)
        .unwrap();
    assert!(
        base_hdr.contains("基准首节页眉"),
        "base header1.xml must not be overwritten on filename collision"
    );

    let mut settings_xml = String::new();
    zip.by_name("word/settings.xml")
        .unwrap()
        .read_to_string(&mut settings_xml)
        .unwrap();
    assert!(settings_xml.contains("<w:updateFields w:val=\"true\"/>"));

    let mut numbering_xml = String::new();
    zip.by_name("word/numbering.xml")
        .unwrap()
        .read_to_string(&mut numbering_xml)
        .unwrap();
    assert!(numbering_xml.contains("w:numId=\"3\""));
}

#[test]
fn test_e02_t02_remap_rids_single_pass_no_double_rewrite_and_ignores_text() {
    use super::redline_xml::remap_rids_in_xml;
    use std::collections::HashMap;

    let mut map = HashMap::new();
    map.insert("rId5".to_string(), "rId6".to_string());
    map.insert("rId6".to_string(), "rId7".to_string());

    let input = r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId5"/><w:footerReference w:type="default" r:id="rId6"/></w:sectPr></w:pPr><w:r><w:t>literal r:id="rId5" inside text</w:t></w:r><w:r><w:drawing><a:blip r:embed="rId6"/></w:drawing></w:r></w:p>"#;
    let out = remap_rids_in_xml(input, &map);
    assert!(out.contains(r#"<w:headerReference w:type="default" r:id="rId6"/>"#));
    assert!(out.contains(r#"<w:footerReference w:type="default" r:id="rId7"/>"#));
    assert!(out.contains(r#"<a:blip r:embed="rId7"/>"#));
    assert!(out.contains(r#"<w:t>literal r:id="rId5" inside text</w:t>"#));
}
