mod common;

use common::{assert_valid_xml, sample_gbt9704_style, TempTestDir};
use onedoc_lib::models::{DocBlock, DocDocument};
use onedoc_lib::od_format::{
    blocks_to_od_xml, od_xml_to_blocks, read_od_file, write_od_file, write_od_file_with_source,
};
use onedoc_lib::workspace::create_sample_workspace;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn block_id(b: &DocBlock) -> &str {
    match b {
        DocBlock::Title { id, .. }
        | DocBlock::Subtitle { id, .. }
        | DocBlock::Heading { id, .. }
        | DocBlock::Paragraph { id, .. }
        | DocBlock::List { id, .. }
        | DocBlock::Quote { id, .. }
        | DocBlock::CodeBlock { id, .. }
        | DocBlock::Table { id, .. }
        | DocBlock::Divider { id, .. }
        | DocBlock::PageBreak { id }
        | DocBlock::Image { id, .. }
        | DocBlock::Toc { id, .. }
        | DocBlock::SectionBreak { id, .. } => id.as_str(),
    }
}

fn normalize_lf(s: &str) -> String {
    s.replace("\r\n", "\n")
}

fn odxml_fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("odxml")
}

fn collect_odxml_in_files() -> Vec<PathBuf> {
    let fixture_dir = odxml_fixture_dir();
    assert!(
        fixture_dir.is_dir(),
        "fixture directory missing: {}",
        fixture_dir.display()
    );
    let mut in_files: Vec<PathBuf> = fs::read_dir(&fixture_dir)
        .expect("read fixture dir")
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.ends_with(".in.xml"))
                .unwrap_or(false)
        })
        .collect();
    in_files.sort();
    assert!(
        in_files.len() >= 16,
        "expected at least 16 ODXML fixture pairs (01..16), found {}",
        in_files.len()
    );
    in_files
}

fn assert_odxml_fixture(in_path: &Path) {
    let fixture_dir = in_path.parent().expect("fixture parent dir");
    let name = in_path.file_name().unwrap().to_string_lossy().to_string();
    let out_name = name.replace(".in.xml", ".out.xml");
    let out_path = fixture_dir.join(&out_name);
    assert!(
        out_path.is_file(),
        "missing expected output fixture: {}",
        out_path.display()
    );

    let input_xml = normalize_lf(&fs::read_to_string(in_path).expect("read .in.xml"));
    let expected_xml = normalize_lf(&fs::read_to_string(&out_path).expect("read .out.xml"));

    let (blocks, warnings) = od_xml_to_blocks(&input_xml)
        .unwrap_or_else(|e| panic!("fixture {name} failed to parse: {e}"));
    if name == "01-missing-dup-reserved-ids.in.xml" {
        let ids: Vec<&str> = blocks.iter().map(block_id).collect();
        assert_eq!(
            ids,
            vec![
                "ttl1", "sub1", "s1", "p2", "p1", "p3", "l1", "q1", "c1", "t1", "img1", "toc1",
                "sb1", "hr1", "pb1"
            ]
        );
    } else if name == "15-image-src-policy.in.xml" {
        assert_eq!(
            warnings.len(),
            5,
            "fixture 15 must emit explicit warnings for tiff/tif/multi-segment/../., got: {warnings:?}"
        );
        assert!(warnings.iter().any(|w| w.contains("tiff")));
        assert!(warnings.iter().any(|w| w.contains("tif")));
        assert!(warnings.iter().any(|w| w.contains("assets/sub/nested.png")));
    } else if name == "16-empty-attrs-and-jagged-table.in.xml" {
        assert!(
            warnings.len() >= 9,
            "fixture 16 must warn on unsafe span colors and forbidden style attrs, got: {warnings:?}"
        );
        for attr in [
            "border",
            "cellpadding",
            "cellspacing",
            "background",
            "valign",
            "align",
            "color",
        ] {
            assert!(
                warnings.iter().any(|w| w.contains(attr)),
                "fixture 16 missing warning for forbidden attr {attr}: {warnings:?}"
            );
        }
    }

    let actual_xml = blocks_to_od_xml(&blocks);
    assert_valid_xml(&actual_xml, &name);

    assert_eq!(
        actual_xml, expected_xml,
        "fixture {name} mismatch!\n--- ACTUAL ---\n{actual_xml}\n--- EXPECTED ---\n{expected_xml}"
    );

    // Idempotency check: re-parsing canonical output MUST produce the exact same XML with 0 warnings
    let (blocks2, warnings2) = od_xml_to_blocks(&actual_xml)
        .unwrap_or_else(|e| panic!("fixture {name} canonical output failed re-parse: {e}"));
    assert!(
        warnings2.is_empty(),
        "fixture {name} canonical output emitted warnings on re-parse: {:?}",
        warnings2
    );
    assert_eq!(
        blocks_to_od_xml(&blocks2),
        expected_xml,
        "fixture {name} is not idempotent"
    );
}

#[test]
fn test_odxml_cross_language_fixtures() {
    for in_path in collect_odxml_in_files() {
        assert_odxml_fixture(&in_path);
    }
}

#[test]
fn test_od_corpus_three_step_roundtrip_byte_stable() {
    let tmp = TempTestDir::new("onedoc_od_corpus_rt");
    let root = tmp.path();

    // 1. Sample workspace .od artifact: open -> save1 -> reopen -> save2 must be byte-identical
    let sample_ws = root.join("sample_ws");
    create_sample_workspace(&sample_ws.to_string_lossy()).expect("create_sample_workspace failed");
    let sample_od = sample_ws.join("01_项目建设方案.od");
    assert!(sample_od.is_file(), "sample workspace .od missing");

    let open0 = read_od_file(&sample_od).expect("open sample .od");
    assert!(open0.error.is_none());
    assert!(
        open0.warnings.is_empty(),
        "sample .od warnings: {:?}",
        open0.warnings
    );
    assert_valid_xml(&open0.doc_xml, "sample_od_open0");

    let save1 = write_od_file(
        &sample_od,
        &open0.document,
        &open0.template_snapshot,
        &open0.doc_overrides,
        Some(&sample_ws),
    )
    .expect("save1 sample .od");
    assert!(
        save1.warnings.is_empty(),
        "save1 warnings: {:?}",
        save1.warnings
    );
    let bytes1 = fs::read(&sample_od).expect("read sample .od bytes1");

    let open1 = read_od_file(&sample_od).expect("reopen sample .od");
    assert!(open1.error.is_none());
    assert!(
        open1.warnings.is_empty(),
        "reopen warnings: {:?}",
        open1.warnings
    );
    assert_eq!(open1.doc_xml, save1.doc_xml);

    let save2 = write_od_file(
        &sample_od,
        &open1.document,
        &open1.template_snapshot,
        &open1.doc_overrides,
        Some(&sample_ws),
    )
    .expect("save2 sample .od");
    assert!(
        save2.warnings.is_empty(),
        "save2 warnings: {:?}",
        save2.warnings
    );
    let bytes2 = fs::read(&sample_od).expect("read sample .od bytes2");
    assert_eq!(
        bytes1, bytes2,
        "sample workspace .od second save must be 100% byte-identical"
    );

    // 2. All 16 ODXML fixtures packaged into .od: save1 -> reopen -> save2 byte-stable & 0 warnings
    let style = sample_gbt9704_style();
    let mut fallback_assets = BTreeMap::new();
    fallback_assets.insert(
        "assets/0123456789abcdef.png".to_string(),
        TINY_PNG_B64.to_string(),
    );
    fallback_assets.insert(
        "assets/sub/nested.png".to_string(),
        TINY_PNG_B64.to_string(),
    );

    for in_path in collect_odxml_in_files() {
        let name = in_path.file_name().unwrap().to_string_lossy().to_string();
        let stem = name.trim_end_matches(".in.xml");
        let input_xml = normalize_lf(&fs::read_to_string(&in_path).expect("read fixture .in.xml"));
        let (blocks, _) = od_xml_to_blocks(&input_xml)
            .unwrap_or_else(|e| panic!("corpus fixture {name} parse failed: {e}"));

        let doc = DocDocument {
            id: format!("corpus-{stem}"),
            title: format!("Corpus {stem}"),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks,
        };
        let od_path = root.join(format!("{stem}.od"));

        // Save 1 (may ingest data URIs & migrate legacy multi-segment assets into canonical single-segment keys)
        let res1 = write_od_file_with_source(
            &od_path,
            &doc,
            &style,
            &BTreeMap::new(),
            Some(root),
            None,
            Some(&fallback_assets),
        )
        .unwrap_or_else(|e| panic!("corpus save1 failed for {name}: {e}"));
        assert_valid_xml(&res1.doc_xml, stem);
        let b1 = fs::read(&od_path).expect("read corpus bytes1");

        // Reopen 1: must have 0 errors and 0 warnings
        let reopened1 = read_od_file(&od_path)
            .unwrap_or_else(|e| panic!("corpus reopen1 failed for {name}: {e}"));
        assert!(
            reopened1.error.is_none(),
            "corpus {name} reopen1 error: {:?}",
            reopened1.error
        );
        assert!(
            reopened1.warnings.is_empty(),
            "corpus {name} reopen1 emitted warnings: {:?}",
            reopened1.warnings
        );
        assert_eq!(reopened1.doc_xml, res1.doc_xml);

        // Save 2 (purely from reopened .od, NO fallback_assets needed): MUST be 100% byte-identical
        let res2 = write_od_file(
            &od_path,
            &reopened1.document,
            &reopened1.template_snapshot,
            &reopened1.doc_overrides,
            Some(root),
        )
        .unwrap_or_else(|e| panic!("corpus save2 failed for {name}: {e}"));
        assert!(
            res2.warnings.is_empty(),
            "corpus {name} save2 emitted warnings: {:?}",
            res2.warnings
        );
        let b2 = fs::read(&od_path).expect("read corpus bytes2");
        assert_eq!(
            b1, b2,
            "corpus {name} .od second save must be 100% byte-identical"
        );

        // Reopen 2: still 0 warnings & identical doc.xml
        let reopened2 = read_od_file(&od_path)
            .unwrap_or_else(|e| panic!("corpus reopen2 failed for {name}: {e}"));
        assert!(reopened2.error.is_none());
        assert!(reopened2.warnings.is_empty());
        assert_eq!(reopened2.doc_xml, res2.doc_xml);
    }
}
