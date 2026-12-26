//! Compile real v4 archives created through the master and detached writer.
//! The assertions use direct XML children, not the compiler's span builder.
use super::*;
use crate::docx_compiler::{
    block_bookmark_name,
    BookmarkInjectionMode::{Disabled, Preview},
};
use crate::od_format::CheckedDocument;
use crate::render_service::multi_body_word::WordProjection;
use crate::test_support::TempTestDir;
use quick_xml::{events::Event, Reader};
use std::collections::HashSet;

#[path = "word_picture_tests.rs"]
mod pictures;

fn source(body: &MasterBody) -> CheckedDocument {
    with_heading_style(body, None)
}

fn with_heading_style(body: &MasterBody, native: Option<(&str, usize)>) -> CheckedDocument {
    configured_style(body, native, |_, _| {})
}

fn configured_style(
    body: &MasterBody,
    native: Option<(&str, usize)>,
    configure: impl FnOnce(&mut String, &mut Option<DoubleNumberingReport>),
) -> CheckedDocument {
    let dir = TempTestDir::new("multi-body-word");
    let mut profile = preset_modern_report();
    profile.id = "multi-body-word".into();
    profile.numbering.enabled = true;
    let mut layout = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let mut styles = String::from_utf8(layout.styles_xml).unwrap();
    let mut report = native.map(|(format, start)| {
        number_style(&mut styles, "Heading1");
        let numbering = std::str::from_utf8(&layout.numbering_xml).unwrap();
        let list = format!(r#"<w:abstractNum w:abstractNumId="71"><w:lvl w:ilvl="0"><w:start w:val="{start}"/><w:numFmt w:val="{format}"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>"#);
        layout.numbering_xml = numbering.replacen("<w:num ", &format!("{list}<w:num "), 1)
            .replace("</w:numbering>", r#"<w:num w:numId="71"><w:abstractNumId w:val="71"/></w:num></w:numbering>"#).into_bytes();
        serde_json::from_value(json!({
            "hasNativeHeadingNumbering":true,"recommendedChoice":"native","summary":"",
            "affectedRoles":[{"role":"h1","styleId":"Heading1","styleName":"heading 1","numId":"71","ilvl":0}]
        })).unwrap()
    });
    configure(&mut styles, &mut report);
    layout.styles_xml = styles.into_bytes();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(layout, authoring::WRITING, report).unwrap();
    persistence_tests::seed(
        &dir.path().join("test.od"),
        &build_master(&shell, body).unwrap(),
    )
}

fn project(source: &CheckedDocument) -> WordProjection {
    WordProjection::new(source, source.doc(), source.assets(), 5).unwrap()
}

fn string(parts: &Parts, path: &str) -> String {
    std::str::from_utf8(&parts[path]).unwrap().to_string()
}

fn body_children(xml: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event().unwrap() {
            Event::Start(e) if e.name().as_ref() == b"w:body" => break,
            Event::Eof => panic!("no body"),
            _ => {}
        }
    }
    loop {
        let offset = reader.buffer_position() as usize;
        match reader.read_event().unwrap() {
            Event::Start(e) => {
                reader.read_to_end(e.name()).unwrap();
            }
            Event::Empty(_) => {}
            Event::End(e) if e.name().as_ref() == b"w:body" => return result,
            Event::Eof => panic!("unclosed body"),
            _ => continue,
        }
        result.push(xml[offset..reader.buffer_position() as usize].to_string());
    }
}

fn attribute(xml: &str, key: &str) -> String {
    xml.split_once(&format!("{key}=\""))
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0
        .to_string()
}

fn bookmark(id: &str) -> String {
    format!("odtoc1{}", &block_bookmark_name(id)[2..])
}

fn two_headings(linked: bool) -> MasterBody {
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([{"type":"heading","id":"a","text":"Plan","level":1}]),
    );
    body.owners[2] = owner(
        3,
        false,
        json!([{"type":"heading","id":"b","text":"Plan","level":1}]),
    );
    if linked {
        body.owners[0].blocks.insert(
            0,
            serde_json::from_value(
                json!({"type":"toc","id":"contents","title":"Contents","maxLevel":1}),
            )
            .unwrap(),
        );
    }
    body
}

const NUM_PR: &str = r#"<w:numPr><w:ilvl w:val="0"/><w:numId w:val="71"/></w:numPr>"#;

fn number_style(styles: &mut String, id: &str) {
    let at = styles.find(&format!("w:styleId=\"{id}\"")).unwrap();
    let ppr = at + styles[at..].find("<w:pPr>").unwrap() + "<w:pPr>".len();
    styles.insert_str(ppr, NUM_PR);
}

fn inherit_heading_number(styles: &mut String) {
    let at = styles.find("w:styleId=\"Heading1\"").unwrap();
    let inherited = styles[at..].replacen(NUM_PR, "", 1).replacen(
        r#"<w:basedOn w:val="Normal"/>"#,
        r#"<w:basedOn w:val="Parent"/>"#,
        1,
    );
    let parent = format!(
        r#"<w:style w:type="paragraph" w:styleId="Parent"><w:name w:val="Parent"/><w:pPr>{NUM_PR}</w:pPr></w:style>"#
    );
    *styles = format!(
        "{}{}",
        &styles[..at],
        inherited.replace("</w:styles>", &format!("{parent}</w:styles>"))
    );
}

fn refused(source: &CheckedDocument, reason: &str) {
    let error = WordProjection::new(source, source.doc(), source.assets(), 5)
        .err()
        .expect("unsafe projection");
    assert!(error.contains(reason), "{error}");
}

#[test]
fn undeclared_native_numbering_in_a_style_or_its_parent_must_not_double_the_label() {
    for linked in [false, true] {
        let body = two_headings(linked);
        for inherited in [false, true] {
            for missing in [false, true] {
                let file = configured_style(&body, Some(("decimal", 1)), |styles, report| {
                    if inherited {
                        inherit_heading_number(styles);
                    }
                    if missing {
                        *report = None;
                    } else {
                        report.as_mut().unwrap().affected_roles.clear();
                    }
                });
                refused(&file, "原生标题");
            }
        }
        let inherited = configured_style(&body, Some(("decimal", 1)), |styles, _| {
            inherit_heading_number(styles)
        });
        assert_eq!(project(&inherited).outline()[1].prefix.trim(), "2.");
        let suppressed = configured_style(&body, Some(("decimal", 7)), |styles, report| {
            inherit_heading_number(styles);
            report.as_mut().unwrap().recommended_choice = "suppress".into();
        });
        let projection = project(&suppressed);
        let children = body_children(&string(
            &parts(&projection.measurement().1.docx),
            "word/document.xml",
        ));
        let paragraph = &children[if linked { 6 } else { 2 }];
        assert!(paragraph.contains("2.") && paragraph.contains(r#"<w:numId w:val="0""#));
    }
}

#[test]
fn fixed_prose_must_not_consume_the_active_heading_list() {
    for linked in [false, true] {
        let file = configured_style(&two_headings(linked), Some(("decimal", 1)), |styles, _| {
            number_style(styles, "Normal");
        });
        refused(&file, "原生标题");
        let unused = configured_style(&two_headings(linked), Some(("decimal", 1)), |styles, _| {
            number_style(styles, "OneDocQuote");
        });
        assert_eq!(project(&unused).outline()[1].prefix.trim(), "2.");
    }
}

#[test]
fn every_contents_depth_needs_a_target_and_complete_fields() {
    let mut body = two_headings(true);
    body.owners[2].blocks.insert(
        0,
        serde_json::from_value(json!(
            {"type":"toc","id":"details","title":"Detailed","maxLevel":2}
        ))
        .unwrap(),
    );
    for owner in [0, 2] {
        let DocBlock::Heading { level, .. } = &mut body.owners[owner].blocks[1] else {
            panic!("expected heading")
        };
        *level = 2;
    }
    refused(&source(&body), "目录");
    let DocBlock::Heading { level, .. } = &mut body.owners[0].blocks[1] else {
        panic!("expected heading")
    };
    *level = 1;
    let mut projection = project(&source(&body));
    let names = projection
        .outline()
        .iter()
        .map(|h| bookmark(&h.block_id))
        .collect::<Vec<_>>();
    for _ in 0..2 {
        if !projection.needs_measurement() {
            break;
        }
        let token = projection.measurement().0.to_owned();
        projection
            .measure(&token, names.iter().cloned().zip([1, 2]), 2)
            .unwrap();
    }
    let xml = string(
        &parts(&projection.finish(Disabled).unwrap().docx),
        "word/document.xml",
    );
    assert_eq!(xml.matches(&format!("PAGEREF {} ", names[0])).count(), 2);
    assert_eq!(xml.matches(&format!("PAGEREF {} ", names[1])).count(), 1);
    assert!(!xml.contains(r#"w:dirty="true""#));
}

#[test]
fn check_native_labels_even_without_contents_and_refuse_a_divergent_or_unsupported_list() {
    for linked in [false, true] {
        let body = two_headings(linked);
        let file = with_heading_style(&body, Some(("decimal", 1)));
        let mut projection = project(&file);
        let names: Vec<_> = projection
            .outline()
            .iter()
            .map(|h| bookmark(&h.block_id))
            .collect();
        assert_eq!(projection.outline()[1].prefix.trim(), "2.");
        assert_eq!(projection.needs_measurement(), linked);
        for _ in 0..2 {
            if !projection.needs_measurement() {
                break;
            }
            let token = projection.measurement().0.to_string();
            projection
                .measure(&token, names.iter().cloned().zip([1, 2]), 2)
                .unwrap();
        }
        let output = projection.finish(Disabled).unwrap();
        let xml = string(&parts(&output.docx), "word/document.xml");
        let children = body_children(&xml);
        let target = if linked { 6 } else { 2 };
        assert!(children[target].contains("Heading1") && children[target].contains("Plan"));
        assert!(!children[target].contains("2."));
        if linked {
            assert!(children[2].contains("2.") && children[2].contains(&names[1]));
        }
        for invalid in [("decimal", 7), ("upperRoman", 1)] {
            let bad = with_heading_style(&body, Some(invalid));
            let error = WordProjection::new(&bad, bad.doc(), bad.assets(), 1)
                .err()
                .unwrap();
            assert!(error.contains("原生标题"), "{error}");
        }
    }
}

#[test]
fn physical_children_cover_every_owner_once_with_linked_cells_images_and_spacers() {
    let mut body = synthetic(true);
    // Field hosts require an uncaptioned typed grid. Exercise an independent
    // caption and spacer immediately before the linked table.
    body.owners[4].blocks.insert(1,serde_json::from_value(json!({
        "type":"table", "id":"totals", "caption":"Results", "headers":["Name","Count"], "rows":[["Total","7"]]
    })).unwrap());
    let file = source(&body);
    let projection = project(&file);
    assert!(!projection.needs_measurement());
    let preview = projection.finish(Preview).unwrap();
    let saved = projection.finish(Disabled).unwrap();
    assert_eq!(preview.placement, saved.placement);
    let map = &saved.placement;
    assert_eq!(
        map.owners
            .iter()
            .map(|o| o.children.clone())
            .collect::<Vec<_>>(),
        [0..1, 1..3, 3..5, 5..6, 6..12, 12..13, 13..14]
    );
    assert_eq!(
        map.owners.iter().map(|o| o.fixed).collect::<Vec<_>>(),
        [true, false, true, false, true, false, true]
    );
    assert_eq!(map.section_properties, [14]);
    assert_eq!(map.blocks[7].children, 7..10);
    assert_eq!(map.blocks[7].anchor_child, Some(8));
    for (placement, block) in map.blocks.iter().zip(&file.doc().blocks) {
        assert_eq!(placement.block_id, block.id());
        assert_eq!(placement.section, 0);
    }
    let entries = parts(&saved.docx);
    let xml = string(&entries, "word/document.xml");
    let children = body_children(&xml);
    assert_eq!(children.len(), 15);
    assert!(children[0].contains("Cover") && children[13].contains("End"));
    assert!(children[1].contains("Alex") && children[10].contains("Alex"));
    assert_eq!(xml.matches("Alex").count(), 2);
    assert!(
        children[3].contains("Read the instructions.")
            && children[6].contains("Read the instructions.")
    );
    assert!(children[4].contains("<wp:anchor") && children[4].contains("relativeHeight=\"5\""));
    assert!(
        children[5].starts_with("<w:p")
            && children[5].contains("w:val=\"center\"")
            && !children[5].contains("instructions"),
        "{}",
        children[5]
    );
    assert!(children[7].contains("Results") && children[8].starts_with("<w:tbl>"));
    assert!(children[9].starts_with("<w:p>") && children[12].contains("Plan"));
    assert!(children[14].starts_with("<w:sectPr"));
    assert_eq!(xml.matches("<w:sectPr").count(), 1);
    assert!(!xml.contains("od-ref") && !xml.contains("bookmarkStart"));
    assert!(!entries.keys().any(|n| n.starts_with("customXml/")));
    for value in entries.values() {
        let text = String::from_utf8_lossy(value);
        assert!(!text.contains(PROOF) && !text.contains(EXAMPLE) && !text.contains(REPORT));
    }
    let rels = string(&entries, "word/_rels/document.xml.rels");
    let mut rids = HashSet::new();
    for index in [2, 4] {
        let rid = attribute(&children[index], "r:embed");
        assert!(rids.insert(rid.clone()));
        let rel = rels
            .split("<Relationship ")
            .find(|rel| rel.contains(&format!("Id=\"{rid}\"")))
            .unwrap();
        let path = format!("word/{}", attribute(rel, "Target"));
        assert_eq!(entries[&path], png(17));
    }
    let preview = body_children(&string(&parts(&preview.docx), "word/document.xml"));
    assert!(preview[8].contains(&block_bookmark_name(file.doc().blocks[7].id())));
    assert!(file.doc().blocks[8].has_field_refs());
    let mut moved = file.doc().clone();
    moved.blocks.swap(1, 9);
    assert!(WordProjection::new(&file, &moved, file.assets(), 5).is_err());
    let mut lost = file.doc().clone();
    if let DocBlock::Image { layout, .. } = &mut lost.blocks[4] {
        *layout = None;
    }
    assert!(WordProjection::new(&file, &lost, file.assets(), 5).is_err());
    assert!(WordProjection::new(&file, file.doc(), &Parts::new(), 5).is_err());
}

#[test]
fn equal_neighbors_split_and_growth_never_add_a_break_or_renumber_the_prompt() {
    let file = source(&synthetic(false));
    let initial = project(&file).finish(Disabled).unwrap();
    assert_eq!(initial.placement.section_properties, [3]);
    let mut grown = file.doc().clone();
    for index in [0, 2] {
        if let DocBlock::Paragraph { runs, .. } = &mut grown.blocks[index] {
            runs.push(crate::models::TextRun::plain("Plan"));
        }
    }
    let mut split = grown.blocks[0].clone();
    let prefix = &split.id()[..35];
    let next_id = format!("{prefix}{}", uuid::Uuid::new_v4().simple());
    *split.id_mut() = next_id.clone();
    if let DocBlock::Paragraph { runs, .. } = &mut split {
        runs[0].text = "Paragraph extending across pages. ".repeat(600);
    }
    grown.blocks.insert(1, split);
    let projection = WordProjection::new(&file, &grown, file.assets(), 6).unwrap();
    let docx = projection.finish(Disabled).unwrap();
    assert_eq!(docx.placement.owners[0].children, 0..2);
    assert_eq!(docx.placement.owners[1].children, 2..3);
    assert_eq!(docx.placement.owners[2].children, 3..4);
    let xml = string(&parts(&docx.docx), "word/document.xml");
    let children = body_children(&xml);
    assert_eq!(xml.matches("2. Describe each package.").count(), 1);
    assert!(children[0].contains("Plan") && children[3].contains("Plan"));
    assert_eq!(children[1].matches("Paragraph extending").count(), 600);
    assert!(children[2].contains("2. Describe each package."));
    assert_eq!(xml.matches("<w:sectPr").count(), 1);
    assert!(!xml.contains("<w:br "));
    assert_eq!(docx.placement.blocks[1].block_id, next_id);
}

fn contents() -> CheckedDocument {
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([
            {"type":"section_break","id":"initial","orientation":"landscape","pageNumberStart":3,"headerText":"First"},
            {"type":"toc","id":"toc","title":"Contents","maxLevel":2},
            {"type":"heading","id":"a","text":"Plan","level":1},
            {"type":"heading","id":"b","text":"Detail","level":2}
        ]),
    );
    body.owners[2] = owner(
        3,
        false,
        json!([
            {"type":"section_break","id":"restart","breakType":"nextPage","pageNumberStart":7,"pageNumberStyle":"upperRoman","footerText":"Second"},
            {"type":"heading","id":"c","text":"Plan","level":1},
            {"type":"section_break","id":"continued","breakType":"continuous"},
            {"type":"heading","id":"d","text":"Detail","level":2}
        ]),
    );
    source(&body)
}

#[test]
fn real_section_without_any_new_lock_preserves_story_links_and_does_not_create_an_owner() {
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([
            {"type":"section_break","id":"first","pageNumberStyle":"upperRoman","headerText":"A","footerText":"Keep"},
            {"type":"paragraph","id":"start","runs":[{"text":"A"}]},
            {"type":"section_break","id":"second","breakType":"nextPage","pageNumberStyle":"none","differentFirstPage":true},
            {"type":"paragraph","id":"continued","runs":[{"text":"B"}]},
            {"type":"section_break","id":"third","breakType":"continuous"},
            {"type":"paragraph","id":"tail","runs":[{"text":"C"}]}
        ]),
    );
    let file = source(&body);
    let assembly = project(&file).finish(Disabled).unwrap();
    assert_eq!(assembly.placement.section_properties, [1, 3, 7]);
    assert_eq!(assembly.placement.owners.len(), 3);
    assert_eq!(assembly.placement.owners[0].children, 0..5);
    assert_eq!(assembly.placement.owners[1].children, 5..6);
    let entries = parts(&assembly.docx);
    let xml = string(&entries, "word/document.xml");
    let children = body_children(&xml);
    let reference =
        |i: usize, name: &str| attribute(children[i].split_once(name).unwrap().1, "r:id");
    for i in [1, 3, 7] {
        assert_eq!(
            reference(i, "w:headerReference"),
            reference(1, "w:headerReference")
        );
        assert!(children[i].contains("w:fmt=\"upperRoman\""));
        assert_eq!(children[i].contains("<w:titlePg"), i != 1);
    }
    assert_eq!(
        reference(3, "w:footerReference"),
        reference(7, "w:footerReference")
    );
    assert_ne!(
        reference(1, "w:footerReference"),
        reference(3, "w:footerReference")
    );
    assert_eq!(
        entries
            .keys()
            .filter(|p| p.starts_with("word/odHeader"))
            .count(),
        1
    );
    let footers: Vec<_> = entries
        .iter()
        .filter(|(path, _)| path.starts_with("word/odFooter"))
        .map(|(_, data)| String::from_utf8_lossy(data))
        .collect();
    assert_eq!(footers.len(), 2);
    assert!(footers.iter().all(|text| text.contains("Keep")));
    assert_eq!(
        footers.iter().filter(|text| text.contains("PAGE")).count(),
        1
    );
    assert_eq!(xml.matches("2. Describe each package.").count(), 1);
}

#[test]
fn grow_both_sides_and_move_duplicate_headings_without_reusing_old_page_references() {
    let mut body = synthetic(false);
    body.owners[0] = owner(
        1,
        false,
        json!([
            {"type":"toc","id":"toc","title":"Contents","maxLevel":1},
            {"type":"heading","id":"one","level":1,"text":"Plan"},
            {"type":"paragraph","id":"long1","runs":[{"text":"Left"}]},
            {"type":"heading","id":"two","level":1,"text":"Plan"}
        ]),
    );
    body.owners[2] = owner(
        3,
        false,
        json!([
            {"type":"paragraph","id":"long2","runs":[{"text":"Right"}]},
            {"type":"heading","id":"three","level":1,"text":"Plan"},
            {"type":"heading","id":"four","level":1,"text":"Plan"}
        ]),
    );
    let file = source(&body);
    let before = project(&file);
    let mut names: Vec<_> = before
        .outline()
        .iter()
        .map(|h| bookmark(&h.block_id))
        .collect();
    let mut expired = before.measurement().0.to_owned();
    let mut grown = file.doc().clone();
    for (generation, index, pages) in [(6, 2, [1, 7, 8, 9]), (7, 5, [1, 7, 13, 14])] {
        let DocBlock::Paragraph { runs, .. } = &mut grown.blocks[index] else {
            panic!("missing paragraph")
        };
        runs[0].text.push_str(&" Written across pages.".repeat(700));
        if index == 5 {
            grown.blocks.swap(6, 7);
            names.swap(2, 3);
        }
        let mut projection = WordProjection::new(&file, &grown, file.assets(), generation).unwrap();
        let points = || names.iter().cloned().zip(pages);
        assert!(projection.measure(&expired, points(), 14).is_err());
        for _ in 0..2 {
            if !projection.needs_measurement() {
                break;
            }
            expired = projection.measurement().0.to_owned();
            projection.measure(&expired, points(), 14).unwrap();
        }
        let output = projection.finish(Disabled).unwrap();
        let xml = string(&parts(&output.docx), "word/document.xml");
        let children = body_children(&xml);
        assert_eq!(output.placement.section_properties, [13]);
        assert!(children[9].contains("2. Describe each package."));
        for (i, anchor) in [6, 8, 11, 12].into_iter().enumerate() {
            assert_eq!(projection.outline()[i].prefix.trim(), format!("{}.", i + 1));
            assert!(children[anchor].contains(&format!("w:name=\"{}\"", names[i])));
            assert!(children[i + 1].contains(&format!("PAGEREF {} ", names[i])));
            assert!(children[i + 1].contains(&format!(">{}</w:t>", pages[i])));
        }
    }
}

#[test]
fn separate_sections_keep_geometry_stories_restart_and_link_to_exact_instances() {
    let file = contents();
    let mut projection = project(&file);
    let headings = projection.outline();
    let names: Vec<_> = headings.iter().map(|h| bookmark(&h.block_id)).collect();
    assert_eq!(
        headings.iter().map(|h| h.prefix.trim()).collect::<Vec<_>>(),
        ["1.", "1.1", "2.", "2.1"]
    );
    assert_ne!(headings[0].owner_id, headings[2].owner_id);
    assert_eq!(headings[0].text, headings[2].text);
    let (stamp, preview) = projection.measurement();
    let stamp = stamp.to_string();
    assert_eq!(preview.placement.blocks[0].children, 0..0);
    assert_eq!(preview.placement.blocks[0].anchor_child, Some(0));
    assert_eq!(preview.placement.blocks[1].children, 0..6);
    assert_eq!(preview.placement.section_properties, [9, 11, 13]);
    assert_eq!(preview.placement.blocks[5].anchor_child, Some(10));
    assert_eq!(preview.placement.blocks[5].section, 1);
    assert!(projection.finish(Disabled).is_err());
    let pages = names.iter().cloned().zip([2, 3, 5, 7]).collect::<Vec<_>>();
    projection.measure(&stamp, pages.clone(), 7).unwrap();
    assert!(projection.needs_measurement());
    let second = projection.measurement().0.to_owned();
    assert_ne!(stamp, second);
    assert!(projection.measure(&stamp, pages.clone(), 7).is_err());
    projection.measure(&second, pages, 7).unwrap();
    assert!(!projection.needs_measurement());
    let output = projection.finish(Disabled).unwrap();
    let entries = parts(&output.docx);
    let xml = string(&entries, "word/document.xml");
    let children = body_children(&xml);
    for (i, (anchor, page)) in [6, 7, 10, 12]
        .into_iter()
        .zip(["4", "5", "VII", "IX"])
        .enumerate()
    {
        let name = &names[i];
        assert_eq!(xml.matches(&format!("w:name=\"{name}\"")).count(), 1);
        assert!(children[anchor].contains(&format!("w:name=\"{name}\"")));
        let row = &children[i + 1];
        assert!(row.contains(&format!("w:anchor=\"{name}\"")));
        assert!(row.contains(&format!("PAGEREF {name} ")));
        assert!(row.contains(&format!(">{page}</w:t>")), "{row}");
    }
    assert_eq!(xml.matches("<w:sectPr").count(), 3);
    for child in [9, 11, 13] {
        assert!(children[child].contains("w:orient=\"landscape\""));
        assert_eq!(
            attribute(&children[child], "r:id"),
            attribute(&children[9], "r:id")
        );
    }
    assert!(children[9].contains("w:start=\"3\"") && children[11].contains("w:start=\"7\""));
    assert!(children[13].contains("w:type w:val=\"continuous\""));
    assert!(children[13].contains("w:fmt=\"upperRoman\""));
    assert!(!children[13].contains("w:start="));
    assert!(entries
        .iter()
        .any(|(path, data)| path.starts_with("word/odHeader")
            && String::from_utf8_lossy(data).contains("First")));
    assert!(entries
        .iter()
        .any(|(path, data)| path.starts_with("word/odFooter")
            && String::from_utf8_lossy(data).contains("Second")));
    assert!(!xml.contains("w:dirty=\"true\""));
    assert!(!string(&entries, "word/settings.xml").contains("updateFields"));
}

#[test]
fn a_non_heading_section_origin_must_follow_the_previous_destination() {
    let file = contents();
    let mut doc = file.doc().clone();
    let id = format!(
        "{}{}",
        &doc.blocks[6].id()[..35],
        uuid::Uuid::new_v4().simple()
    );
    doc.blocks.insert(
        6,
        serde_json::from_value(json!({
            "type":"paragraph","id":id,"runs":[{"text":"Before the heading."}]
        }))
        .unwrap(),
    );
    let mut projection = WordProjection::new(&file, &doc, file.assets(), 6).unwrap();
    let names = projection
        .outline()
        .iter()
        .map(|h| bookmark(&h.block_id))
        .collect::<Vec<_>>();
    let origin = block_bookmark_name("\0toc-origin/10");
    assert_eq!(projection.measurement_destinations().len(), 5);
    assert!(projection
        .measurement_destinations()
        .contains(origin.as_str()));
    let token = projection.measurement().0.to_owned();
    let pages = || names.iter().cloned().zip([2, 4, 7, 8]);
    assert!(projection.measure(&token, pages(), 8).is_err());
    for page in [3, 8] {
        assert!(projection
            .measure(&token, pages().chain([(origin.clone(), page)]), 8)
            .is_err());
    }
    for _ in 0..2 {
        if !projection.needs_measurement() {
            break;
        }
        let current = projection.measurement().0.to_owned();
        projection
            .measure(&current, pages().chain([(origin.clone(), 5)]), 8)
            .unwrap();
    }
    let output = projection.finish(Disabled).unwrap();
    let xml = string(&parts(&output.docx), "word/document.xml");
    assert!(!xml.contains(&origin));
    assert!(body_children(&xml)[3].contains(">IX</w:t>"));
    assert!(body_children(&xml)[4].contains(">X</w:t>"));
}

#[test]
fn missing_duplicate_or_stale_destinations_and_an_oscillating_layout_never_publish() {
    let file = contents();
    let mut projection = project(&file);
    let names: Vec<_> = projection
        .outline()
        .iter()
        .map(|h| bookmark(&h.block_id))
        .collect();
    let stamp = projection.measurement().0.to_owned();
    let points = |delta: usize| {
        names
            .iter()
            .cloned()
            .zip([2 + delta, 3 + delta, 5 + delta, 7 + delta])
            .collect::<Vec<_>>()
    };
    assert!(projection
        .measure(&stamp, points(0).into_iter().skip(1), 10)
        .is_err());
    let mut duplicate = points(0);
    duplicate.push((names[1].to_ascii_uppercase(), 3));
    assert!(projection.measure(&stamp, duplicate, 10).is_err());
    assert!(projection.measure(&stamp, points(0), 6).is_err());
    let mut later = WordProjection::new(&file, file.doc(), file.assets(), 6).unwrap();
    assert!(later.measure(&stamp, points(0), 10).is_err());
    assert_eq!(projection.measurement().0, stamp);
    for n in 0..3 {
        let token = projection.measurement().0.to_string();
        let result = projection.measure(&token, points(n % 2), 10);
        if n < 2 {
            result.unwrap();
        } else {
            assert!(result.unwrap_err().contains("未收敛"));
            assert!(!projection.needs_measurement());
            assert!(projection.measure(&token, points(1), 10).is_err());
        }
        assert!(projection.finish(Disabled).is_err());
    }
}
