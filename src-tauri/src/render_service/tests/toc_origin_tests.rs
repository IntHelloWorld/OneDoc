use super::*;
use crate::docx_compiler::{
    compile_docx_with_native_shell_and_options, BookmarkInjectionMode, NativeShellCompileOptions,
};
use crate::template_pkg::load_dotx_bytes;

const RETAINED: &[&str] = &[
    r#"<w:p><w:r><w:t>Retained first page</w:t></w:r></w:p>"#,
    r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#,
    r#"<w:p><w:r><w:t>Retained second page</w:t></w:r></w:p>"#,
    r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#,
];

#[test]
fn reopened_range_without_a_restart_keeps_physical_numbers() {
    for retained in [&RETAINED[..3], RETAINED] {
        assert_continuous_origin(retained);
    }
}

fn assert_continuous_origin(retained: &[&str]) {
    let tmp = TempTestDir::new("onedoc_toc_inline");
    let style = make_cover_template(tmp.path(), "inline", retained, false);
    let bytes = load_dotx_bytes(tmp.path(), "inline").unwrap().unwrap();
    let shell = crate::template_pkg::sanitize_dotx_bytes(&bytes).unwrap();
    let probe = std::sync::OnceLock::new();
    let doc = toc_doc(&[("h", "Heading", 1)]);
    let options = NativeShellCompileOptions {
        bookmark_mode: BookmarkInjectionMode::Preview,
        ..Default::default()
    };
    let (compiled, _) =
        crate::docx_compiler::compile_docx_with_sanitized_shell_and_ledger_with_options(
            &doc,
            &style,
            &shell,
            None,
            None,
            &options,
            Some(&probe),
        )
        .unwrap();
    let mut archive = ZipArchive::new(Cursor::new(compiled)).unwrap();
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert!(!xml.contains("w:pgNumType"));
    assert_eq!(probe.get(), Some(&NativeTocOrigin::Document(1)));
    let pages = BTreeMap::from([
        (block_bookmark_name("toc-1"), 3),
        (block_bookmark_name("h"), 4),
    ]);
    assert_eq!(
        compute_printed_heading_pages_with_origin(&doc, &pages, probe.get())["h"],
        4
    );
}

#[test]
fn zero_restart_is_valid_but_a_lost_or_late_start_marker_is_not() {
    let doc = toc_doc(&[("h", "Chapter", 1)]);
    let mut pages = BTreeMap::from([(block_bookmark_name("h"), 4)]);
    let resolve = |pages: &BTreeMap<String, usize>| {
        compute_printed_heading_pages_with_origin(&doc, pages, Some(&NativeTocOrigin::Editable(0)))
    };
    assert!(resolve(&pages).is_empty());
    pages.insert(block_bookmark_name("toc-1"), 5);
    assert!(resolve(&pages).is_empty());
    pages.insert(block_bookmark_name("toc-1"), 4);
    assert_eq!(resolve(&pages)["h"], 0);
    pages.insert(block_bookmark_name("toc-1"), 2);
    assert_eq!(resolve(&pages)["h"], 2);
}

#[test]
fn inline_continuation_keeps_the_retained_offset_until_an_explicit_restart() {
    let mut doc = toc_doc(&[("a", "A", 1), ("b", "B", 1), ("c", "C", 1)]);
    let mut inline = make_section_break("inline", None);
    if let DocBlock::SectionBreak { break_type, .. } = &mut inline {
        *break_type = Some("continuous".into());
    }
    doc.blocks.insert(5, make_section_break("restart", Some(3)));
    doc.blocks.insert(3, inline);
    let marker = block_bookmark_name("test-origin");
    let origin = NativeTocOrigin::Retained {
        start: 7,
        child: 2,
        bookmark: marker.clone(),
    };
    let mut pages = BTreeMap::from([
        (marker.clone(), 2),
        (block_bookmark_name("toc-1"), 4),
        (block_bookmark_name("a"), 5),
        (block_bookmark_name("inline"), 5),
        (block_bookmark_name("b"), 6),
        (block_bookmark_name("restart"), 7),
        (block_bookmark_name("c"), 8),
    ]);
    assert_eq!(
        compute_printed_heading_pages_with_origin(&doc, &pages, Some(&origin)),
        BTreeMap::from([("a".into(), 10), ("b".into(), 11), ("c".into(), 4)])
    );
    pages.insert(marker, 5);
    assert!(compute_printed_heading_pages_with_origin(&doc, &pages, Some(&origin)).is_empty());
}

#[tokio::test]
async fn measures_the_retained_restart_again_after_repagination() {
    let tmp = TempTestDir::new("onedoc_toc_retained");
    let templates = tmp.path().join("templates");
    fs::create_dir_all(&templates).unwrap();
    let style = make_cover_template(&templates, "retained", RETAINED, true);
    let marker = block_bookmark_name("\0toc-origin/2");
    for (page, measured) in [(5, true), (6, true), (6, false)] {
        let mut doc = toc_doc(&[("h", "Chapter", 1)]);
        if page == 6 {
            doc.blocks.insert(
                1,
                DocBlock::PageBreak {
                    id: "new-page".into(),
                    layout_ref: None,
                },
            );
        }
        let mut outlines = vec![
            (block_bookmark_name("toc-1"), 4),
            (block_bookmark_name("h"), page),
        ];
        if measured {
            outlines.push((marker.clone(), 2));
        }
        let spawner = TocScriptedSpawner::new(vec![RoundPdfScript {
            total_pages: page,
            outlines,
        }]);
        let cache = tmp.path().join("cache");
        let mgr = RenderServiceManager::with_deps(
            Some((cache.clone(), 4 * 1024 * 1024, 32)),
            Arc::new(SharedTocSpawner(spawner.clone())),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        mgr.set_templates_dir(templates.clone());
        let hints = mgr
            .converge_toc_hints_for_export(
                &doc,
                &style,
                TocConvergenceSource {
                    native_template_id: Some("retained"),
                    ..Default::default()
                },
            )
            .await
            .expect("native TOC measurement");
        mgr.stop_sync();
        assert_cache_dir_clean(&cache);
        assert_eq!(hints.converged, measured);
        assert_eq!(hints.total_pages, Some(page));
        assert_eq!(
            hints.heading_pages.get("h").copied(),
            measured.then_some(page - 1)
        );
        let rounds = spawner.captured_inputs();
        assert_eq!(rounds.len(), 2);
        for round in rounds {
            assert_eq!(round.fields, Some(RenderFieldsMode::None));
            assert_eq!(round.document_xml.matches(&marker).count(), 1);
            assert!(
                round.document_xml.find(&marker).unwrap()
                    < round.document_xml.find("Retained first page").unwrap()
            );
        }
        let shell = load_dotx_bytes(&templates, "retained").unwrap().unwrap();
        for mode in [
            BookmarkInjectionMode::Preview,
            BookmarkInjectionMode::Disabled,
        ] {
            let options = NativeShellCompileOptions {
                bookmark_mode: mode,
                field_cache_hints: Some(&hints),
                ..Default::default()
            };
            let bytes = compile_docx_with_native_shell_and_options(
                &doc, &style, &shell, None, None, &options,
            )
            .unwrap();
            let mut archive = ZipArchive::new(Cursor::new(&bytes)).unwrap();
            let mut xml = String::new();
            archive
                .by_name("word/document.xml")
                .unwrap()
                .read_to_string(&mut xml)
                .unwrap();
            assert!(!xml.contains(&marker));
            if measured {
                assert!(xml.contains(&format!(">{}</w:t>", page - 1)));
            } else {
                assert!(xml.contains(r#"w:fldCharType="begin" w:dirty="true""#));
            }
            assert_eq!(
                xml.contains(&block_bookmark_name("h")),
                mode == BookmarkInjectionMode::Preview
            );
        }
    }
}

fn linked_cover(templates: &Path, prefix: bool) -> StyleProfile {
    use crate::models::{NativeTocLayout, NativeTocLevel, NativeTocTab};
    fs::create_dir_all(templates).unwrap();
    let style = make_cover_template(
        templates,
        "linked",
        &[
            RETAINED[0],
            RETAINED[1],
            r#"<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Fixed Title</w:t></w:r></w:p>"#,
        ],
        true,
    );
    let original = load_dotx_bytes(templates, "linked").unwrap().unwrap();
    let mut shell = crate::template_pkg::sanitize_dotx_bytes(&original).unwrap();
    let mut meta = shell.existing_meta.take().unwrap();
    if prefix {
        shell.prefix_xml = shell
            .prefix_xml
            .replace(RETAINED[1], crate::template_pkg::PREFIX_TOC_ANCHOR);
        for section in [&mut shell.slot_sect_pr_xml, &mut shell.sect_pr_xml] {
            *section = section.replace("<w:pgNumType ", r#"<w:pgNumType w:fmt="lowerRoman" "#);
        }
    }
    shell.styles_xml=Some(shell.styles_xml.as_ref().unwrap().replace("</w:styles>",r#"
        <w:style w:type="paragraph" w:styleId="Index"><w:name w:val="TOC Heading"/></w:style>
        <w:style w:type="paragraph" w:styleId="Entry"><w:name w:val="toc 1"/></w:style></w:styles>"#));
    meta.slot_meta.as_mut().unwrap().native_toc = Some(NativeTocLayout {
        title_style: (!prefix).then(|| "Index".into()),
        prefix_max_level: prefix.then_some(1),
        hyperlink_style: None,
        levels: vec![NativeTocLevel {
            level: 1,
            numbered: false,
            style_id: "Entry".into(),
            spacing: None,
            tabs: vec![NativeTocTab {
                alignment: "right".into(),
                leader: Some("dot".into()),
                position: 7740,
            }],
        }],
    });
    meta.shell_hash = compute_shell_hash(&shell);
    let managed = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    save_dotx_template(templates, "linked", &managed).unwrap();
    style
}

#[tokio::test]
async fn linked_toc_needs_each_fixed_target_and_a_measured_section_origin() {
    let tmp = TempTestDir::new("linked_toc_measurement");
    let templates = tmp.path().join("templates");
    let style = linked_cover(&templates, false);

    let destination = |key: &str| format!("odtoc1{}", &block_bookmark_name(key)[2..]);
    let restart = block_bookmark_name("\0toc-origin/2");
    let key = "\0toc/prefix/4";
    for (fixed, origin, editable) in [
        (true, true, true),
        (false, true, true),
        (true, false, true),
        (true, true, false),
    ] {
        let mut outlines = Vec::new();
        if origin {
            outlines.push((restart.clone(), 2));
        }
        if fixed {
            outlines.push((destination(key), 3));
        }
        if editable {
            outlines.push((destination("h"), 6));
        }
        let doc = if editable {
            toc_doc(&[("h", "Main", 1)])
        } else {
            toc_doc(&[])
        };
        let spawner = TocScriptedSpawner::new(vec![RoundPdfScript {
            total_pages: 6,
            outlines,
        }]);
        let mgr = RenderServiceManager::with_deps(
            Some((tmp.path().join("cache"), 4 * 1024 * 1024, 32)),
            Arc::new(SharedTocSpawner(spawner.clone())),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        mgr.set_templates_dir(templates.clone());
        let hints = mgr
            .converge_toc_hints_for_export(
                &doc,
                &style,
                TocConvergenceSource {
                    native_template_id: Some("linked"),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        mgr.stop_sync();
        assert_eq!(hints.converged, fixed && origin);
        assert_eq!(
            hints.heading_pages.get(key).copied(),
            (fixed && origin).then_some(2)
        );
        assert_eq!(
            hints.heading_pages.get("h").copied(),
            (editable && origin).then_some(5)
        );
        let rounds = spawner.captured_inputs();
        assert_eq!(rounds.len(), 2);
        for round in rounds {
            assert_eq!(round.fields, Some(RenderFieldsMode::None));
            assert!(round.document_xml.contains(&restart));
            assert!(round.document_xml.contains(&destination(key)));
        }
    }
}

#[tokio::test]
async fn prefix_toc_measures_both_library_and_detached_documents_without_a_toc_block() {
    use crate::od_format::{write_od_file_with_template, OdTemplateDotxWrite, OdWriteOptions};
    let tmp = TempTestDir::new("prefix_toc_measurement");
    let templates = tmp.path().join("templates");
    let style = linked_cover(&templates, true);
    let bytes = load_dotx_bytes(&templates, "linked").unwrap().unwrap();
    let hash = crate::template_pkg::read_dotx_entry_from_bytes(&bytes)
        .unwrap()
        .shell_hash;
    let destination = |key: &str| format!("odtoc1{}", &block_bookmark_name(key)[2..]);
    let key = "\0toc/prefix/4";
    for detached in [true, false] {
        let mut doc = toc_doc(&[("edit", "Live", 1), ("deep", "Appendix", 2)]);
        doc.blocks.remove(0);
        doc.style_profile_id = style.id.clone();
        let od = tmp.path().join("example.od");
        if detached {
            write_od_file_with_template(
                &od,
                &doc,
                &style,
                &BTreeMap::new(),
                &OdWriteOptions::default(),
                OdTemplateDotxWrite::Embed(&bytes),
            )
            .unwrap();
        }
        let spawner = TocScriptedSpawner::new(vec![RoundPdfScript {
            total_pages: 8,
            outlines: vec![
                (block_bookmark_name("\0toc-origin/2"), 3),
                (destination(key), 4),
                (destination("edit"), 8),
            ],
        }]);
        let mgr = RenderServiceManager::with_deps(
            Some((
                tmp.path().join(format!("cache-{detached}")),
                4 * 1024 * 1024,
                32,
            )),
            Arc::new(SharedTocSpawner(spawner.clone())),
            word_prober(),
            None,
            RenderServiceConfig::default(),
        );
        if !detached {
            mgr.set_templates_dir(templates.clone());
        }
        let hints = mgr
            .converge_toc_hints_for_export(
                &doc,
                &style,
                TocConvergenceSource {
                    od_path: detached.then(|| od.to_str().unwrap()),
                    native_shell_hash: Some(&hash),
                    native_template_revision: None,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        mgr.stop_sync();
        assert!(hints.converged);
        assert_eq!(
            hints.heading_pages,
            BTreeMap::from([(key.into(), 2), ("edit".into(), 6)])
        );
        let final_bytes = compile_docx_with_native_shell_and_options(
            &doc,
            &style,
            &bytes,
            None,
            None,
            &NativeShellCompileOptions {
                field_cache_hints: Some(&hints),
                ..Default::default()
            },
        )
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(final_bytes)).unwrap();
        let mut xml = String::new();
        archive
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        assert!(!xml.contains("w:dirty="));
        assert!(!xml.contains(&block_bookmark_name("\0toc-origin/2")));
        assert!(xml.contains(">ii</w:t>") && xml.contains(">vi</w:t>"));
        let mut settings = String::new();
        archive
            .by_name("word/settings.xml")
            .unwrap()
            .read_to_string(&mut settings)
            .unwrap();
        assert!(!settings.contains("w:updateFields"));
        let rounds = spawner.captured_inputs();
        assert_eq!(rounds.len(), 2);
        assert!(rounds[0].document_xml.contains(">i</w:t>"));
        assert!(rounds[1].document_xml.contains(">ii</w:t>"));
        assert!(rounds[1].document_xml.contains(">vi</w:t>"));
        for round in rounds {
            assert_eq!(round.fields, Some(RenderFieldsMode::None));
            assert_eq!(round.document_xml.matches(" TOC ").count(), 1);
            assert_eq!(round.document_xml.matches(" PAGEREF ").count(), 2);
            assert!(round.document_xml.contains(&destination("edit")));
            assert!(!round.document_xml.contains(&destination("deep")));
        }
    }
}
