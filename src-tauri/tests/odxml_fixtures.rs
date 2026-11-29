use onedoc_lib::models::DocBlock;
use onedoc_lib::od_format::{blocks_to_od_xml, od_xml_to_blocks};
use std::fs;
use std::path::PathBuf;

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

#[test]
fn test_odxml_cross_language_fixtures() {
    let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("odxml");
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
        in_files.len() >= 10,
        "expected at least 10 ODXML fixture pairs, found {}",
        in_files.len()
    );

    for in_path in in_files {
        let name = in_path.file_name().unwrap().to_string_lossy().to_string();
        let out_name = name.replace(".in.xml", ".out.xml");
        let out_path = fixture_dir.join(&out_name);
        assert!(
            out_path.is_file(),
            "missing expected output fixture: {}",
            out_path.display()
        );

        let input_xml = normalize_lf(&fs::read_to_string(&in_path).expect("read .in.xml"));
        let expected_xml = normalize_lf(&fs::read_to_string(&out_path).expect("read .out.xml"));

        let (blocks, _warnings) = od_xml_to_blocks(&input_xml)
            .unwrap_or_else(|e| panic!("fixture {name} failed to parse: {e}"));
        if name == "01-missing-dup-reserved-ids.in.xml" {
            let ids: Vec<&str> = blocks.iter().map(block_id).collect();
            assert_eq!(
                ids,
                vec![
                    "ttl1", "sub1", "h1", "p2", "p1", "p3", "l1", "q1", "c1", "t1", "img1", "toc1",
                    "sb1", "hr1", "pb1"
                ]
            );
        }
        let actual_xml = blocks_to_od_xml(&blocks);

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
}
