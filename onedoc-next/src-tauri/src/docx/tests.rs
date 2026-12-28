use super::*;
use crate::template::Outline;
use crate::{validation, workspace};
use base64::Engine;
use quick_xml::{events::Event, Reader};
use serde::Deserialize;
use std::io::Read;

fn sample() -> Document {
    workspace::initial_documents().unwrap().1
}

fn part(bytes: &[u8], path: &str) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut data = Vec::new();
    archive
        .by_name(path)
        .unwrap()
        .read_to_end(&mut data)
        .unwrap();
    data
}

fn xml(bytes: &[u8], path: &str) -> String {
    let value = String::from_utf8(part(bytes, path)).unwrap();
    let mut reader = Reader::from_str(&value);
    loop {
        match reader.read_event().unwrap() {
            Event::Eof => break,
            Event::Start(element) | Event::Empty(element) => {
                for attr in element.attributes() {
                    attr.unwrap();
                }
            }
            _ => {}
        }
    }
    value
}

#[test]
fn numbering_is_shared_with_the_frontend_and_restarts_after_parent_changes() {
    #[derive(Deserialize)]
    struct Vector {
        levels: Vec<u8>,
        decimal: Vec<String>,
        chinese: Vec<String>,
        numerals: Vec<(usize, String)>,
    }
    let fixture: Vector =
        serde_json::from_str(include_str!("../../../tests/contracts/labels.json")).unwrap();
    let headings: Vec<_> = fixture
        .levels
        .into_iter()
        .enumerate()
        .map(|(id, level)| DocBlock::Heading {
            id: id.to_string(),
            level,
            text: String::new(),
        })
        .collect();
    let mut rules = sample().template.numbering;
    for (outline, expected) in [
        (Outline::Decimal, fixture.decimal),
        (Outline::Chinese, fixture.chinese),
        (Outline::None, vec![String::new(); headings.len()]),
    ] {
        rules.headings = outline;
        assert_eq!(numbering::labels(&headings, &rules), expected);
    }
    for (number, expected) in fixture.numerals {
        assert_eq!(numbering::chinese(number), expected);
    }
}

#[test]
fn both_presets_restore_identical_bytes_without_rewriting_text_or_media() {
    let mut document = sample();
    let original = document.clone();
    let report = compile(&document).unwrap();
    document.template =
        validation::decode(include_bytes!("../../../resources/brief.json")).unwrap();
    let brief = compile(&document).unwrap();
    document.template = original.template.clone();
    assert_eq!(original, document);
    assert_eq!(compile(&document).unwrap(), report);
    assert_ne!(report, brief);

    for bytes in [&report, &brief] {
        for path in [
            "[Content_Types].xml",
            "_rels/.rels",
            "word/styles.xml",
            "word/settings.xml",
            "word/_rels/document.xml.rels",
        ] {
            let value = xml(bytes, path);
            assert!(!value.contains("TargetMode"));
            assert!(!value.contains("vbaProject"));
        }
        let content = xml(bytes, "word/document.xml");
        let mut start = 0;
        let mut pictures = 0;
        for block in &original.blocks {
            let mut ordered = |text: &str| {
                let run = format!(r#"<w:t xml:space="preserve">{text}</w:t>"#);
                start += content[start..]
                    .find(&run)
                    .unwrap_or_else(|| panic!("missing {text}"))
                    + run.len();
            };
            match block {
                DocBlock::Title { text, .. }
                | DocBlock::Paragraph { text, .. }
                | DocBlock::Heading { text, .. } => ordered(text),
                DocBlock::List { items, .. } => items.iter().map(String::as_str).for_each(ordered),
                DocBlock::Table { rows, caption, .. } => {
                    ordered(caption);
                    rows.iter().flatten().map(String::as_str).for_each(ordered);
                }
                DocBlock::Image { data, caption, .. } => {
                    pictures += 1;
                    ordered(caption);
                    let path = format!("word/media/image{pictures}.png");
                    assert_eq!(
                        part(bytes, &path),
                        base64::engine::general_purpose::STANDARD
                            .decode(data)
                            .unwrap()
                    );
                }
            }
        }
        assert_eq!(pictures, 2);
        assert_eq!(content.matches("<w:tbl>").count(), 2);
        assert_eq!(content.matches("<w:tblHeader/>").count(), 2);
        assert_eq!(content.matches("<w:drawing>").count(), 2);
        assert_eq!(content.matches("<w:sectPr>").count(), 1);
        assert!(!content.contains("<w:numPr>"));
        assert!(content.find("<w:drawing>").unwrap() < content.find(">图 1 </w:t>").unwrap());
        assert!(content.find(">表 1 </w:t>").unwrap() < content.find("<w:tbl>").unwrap());
        assert!(content.contains(">图 2 </w:t>"));
        assert!(content.contains(">表 2 </w:t>"));
        for level in 0..3 {
            assert!(content.contains(&format!(r#"<w:outlineLvl w:val="{level}"/>"#)));
        }
    }
    let report_xml = xml(&report, "word/document.xml");
    let brief_xml = xml(&brief, "word/document.xml");
    for expected in [
        ">1.1.1 </w:t>",
        ">2 </w:t>",
        r#"w:firstLine="480""#,
        r#"w:line="360""#,
        r#"w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体""#,
        r#"w:top="1417" w:right="1417""#,
        r#"<w:insideV w:val="single""#,
    ] {
        assert!(report_xml.contains(expected), "report: {expected}");
    }
    for expected in [
        ">一、 </w:t>",
        ">（一） </w:t>",
        ">1. </w:t>",
        r#"w:line="276""#,
        r#"w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="微软雅黑""#,
        r#"w:top="1134" w:right="1020""#,
        r#"<w:insideV w:val="nil""#,
    ] {
        assert!(brief_xml.contains(expected), "brief: {expected}");
    }
}

#[test]
fn suppressing_labels_keeps_captions_and_separate_counters() {
    let mut document = sample();
    document.template.numbering.figures = false;
    let value = xml(&compile(&document).unwrap(), "word/document.xml");
    assert!(value.contains(">表 2 </w:t>"));
    assert!(!value.contains(">图 1 </w:t>"));
    assert!(value.contains(">青溪采样点沿河道的分布</w:t>"));

    document.template.numbering.figures = true;
    document.template.numbering.tables = false;
    document.template.numbering.headings = Outline::None;
    let value = xml(&compile(&document).unwrap(), "word/document.xml");
    assert!(value.contains(">图 2 </w:t>"));
    assert!(!value.contains(">表 1 </w:t>"));
    assert!(value.contains(">各采样点监测指标月均值</w:t>"));
    assert!(!value.contains(">1.1 </w:t>"));
    assert!(value.contains(r#"<w:outlineLvl w:val="0"/>"#));
}

#[test]
fn direct_formatting_distinguishes_rows_captions_and_all_text_controls() {
    let mut document = sample();
    document.template.groups.table.header.size_pt = 19.5;
    document.template.groups.table.cell.size_pt = 8.;
    document.template.groups.figure_caption.size_pt = 9.;
    document.template.groups.table_caption.size_pt = 18.5;
    document.template.groups.heading2.indent_pt = 9;
    document.template.groups.body.font.latin = r#"A & B "X""#.into();
    document.template.page.paper = Paper::Letter;
    document.blocks.push(DocBlock::Paragraph {
        id: "special".into(),
        text: "  <&>\r\nline2\nline3\rline4\ttail  ".into(),
    });
    document.blocks.push(DocBlock::List {
        id: "order".into(),
        ordered: true,
        items: vec!["left".into(), "right".into()],
    });
    let value = xml(&compile(&document).unwrap(), "word/document.xml");
    for (id, size) in [
        ("NextHeader", 39),
        ("NextCell", 16),
        ("NextFigureCaption", 18),
        ("NextTableCaption", 37),
    ] {
        let section = value
            .split_once(&format!(r#"<w:pStyle w:val="{id}"/>"#))
            .unwrap()
            .1
            .split_once("</w:p>")
            .unwrap()
            .0;
        assert!(section.contains(&format!(r#"<w:sz w:val="{size}"/>"#)));
    }
    assert!(value.contains(r#"w:left="180""#));
    assert!(value.contains(r#"w:ascii="A &amp; B &quot;X&quot;""#));
    assert!(value.contains(r#"<w:pgSz w:w="12240" w:h="15840"/>"#));
    assert!(value.contains(">  &lt;&amp;&gt;</w:t>"));
    assert!(value.contains(">tail  </w:t>"));
    assert!(value.contains(">2. </w:t>"));
    assert_eq!(value.matches("<w:br/>").count(), 3);
    assert_eq!(value.matches("<w:tab/>").count(), 1);
}

#[test]
fn an_empty_sheet_is_valid_and_images_are_embedded_with_their_actual_type() {
    let (mut document, _) = workspace::initial_documents().unwrap();
    let value = xml(&compile(&document).unwrap(), "word/document.xml");
    assert!(value.contains("<w:body><w:p/><w:sectPr>"));
    let pair: serde_json::Value =
        validation::decode(include_bytes!("../../../tests/contracts/images.json")).unwrap();
    document.blocks = serde_json::from_value(pair["blocks"].clone()).unwrap();
    let package = compile(&document).unwrap();
    let rels = xml(&package, "word/_rels/document.xml.rels");
    assert!(rels.contains(r#"Target="media/image1.png""#));
    assert!(rels.contains(r#"Target="media/image2.jpg""#));
    assert!(part(&package, "word/media/image2.jpg").starts_with(&[0xff, 0xd8]));
    document.blocks.push(document.blocks[0].clone());
    assert!(compile(&document).is_err());
}

#[test]
fn fragment_contains_only_the_selection_with_its_original_context_and_table() {
    let document = sample();
    let preview = STANDARD.encode(compile(&document).unwrap());
    let fragment = compile_for_copy(&document, &preview, 12, 14).unwrap();
    let content = xml(&fragment, "word/document.xml");
    let rels = xml(&fragment, "word/_rels/document.xml.rels");
    assert!(!rels.contains("media/"));
    let archive = zip::ZipArchive::new(Cursor::new(fragment)).unwrap();
    assert!(!archive.file_names().any(|f| f.starts_with("word/media/")));
    for omitted in ["<w:drawing>", "<w:sectPr>", "<w:pgMar", "<w:pgSz"] {
        assert!(!content.contains(omitted));
    }
    assert!(content.ends_with("</w:tbl><w:p/></w:body></w:document>"));
    assert_eq!(content.matches("<w:tbl>").count(), 1);
    assert_eq!(content.matches("<w:tblHeader/>").count(), 1);
    assert!(content.contains(r#"<w:outlineLvl w:val="1"/>"#));
    let [DocBlock::Heading { text: heading, .. }, DocBlock::Paragraph { text: body, .. }, DocBlock::Table { rows, caption, .. }] =
        &document.blocks[12..=14]
    else {
        panic!("expected the second table with its heading and paragraph")
    };
    let mut expected = vec!["2.1 ", heading, body, "表 2 ", caption];
    expected.extend(rows.iter().flatten().map(String::as_str));
    let actual: Vec<_> = content
        .split(r#"<w:t xml:space="preserve">"#)
        .skip(1)
        .map(|text| text.split_once("</w:t>").unwrap().0)
        .collect();
    assert_eq!(actual, expected);
    assert_eq!(content.matches("<w:tr>").count(), rows.len());
    assert_eq!(
        content.matches("<w:tc>").count(),
        rows.len() * rows[0].len()
    );
}

#[test]
fn fragment_styles_are_private_and_complete_even_in_a_numbered_destination() {
    let mut document = sample();
    document.template.groups.heading1.indent_pt = 9;
    let preview = STANDARD.encode(compile(&document).unwrap());
    let fragment = compile_for_copy(&document, &preview, 9, 11).unwrap();
    let content = xml(&fragment, "word/document.xml");
    let styles = xml(&fragment, "word/styles.xml");
    let later = compile_for_copy(&document, &preview, 9, 11).unwrap();
    let later_styles = xml(&later, "word/styles.xml");
    assert_eq!(STANDARD.encode(compile(&document).unwrap()), preview);
    assert!(!styles.contains("<w:basedOn"));
    assert!(!styles.contains(r#"<w:name w:val="heading 1""#));
    assert!(!styles.contains(r#"<w:name w:val="OneDoc Body""#));
    let grid = content
        .split_once(r#"<w:tblPr><w:tblStyle w:val=""#)
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0;
    assert!(grid.starts_with("OD"));
    assert!(!later_styles.contains(grid));
    let style = format!(r#"<w:style w:type="table" w:customStyle="1" w:styleId="{grid}">"#);
    let grid_format = styles
        .split_once(&style)
        .unwrap()
        .1
        .split_once("</w:style>")
        .unwrap()
        .0;
    assert!(grid_format.contains(r#"w:line="240" w:lineRule="auto""#));
    assert!(grid_format.contains(r#"<w:sz w:val="21"/><w:szCs w:val="21"/>"#));
    assert!(!xml(&compile(&document).unwrap(), "word/document.xml").contains("<w:tblStyle"));
    let mut roles = Vec::new();
    for part in content.split(r#"<w:pStyle w:val=""#).skip(1) {
        let (id, rest) = part.split_once('"').unwrap();
        assert!(id.starts_with("OD"));
        let custom = format!(r#"w:customStyle="1" w:styleId="{id}""#);
        assert!(styles.contains(&custom));
        assert!(!later_styles.contains(&custom));
        let direct = rest.split_once("</w:pPr>").unwrap().0;
        assert!(direct.contains(r#"<w:numPr><w:numId w:val="0"/></w:numPr>"#));
        assert!(direct.contains("<w:rFonts"));
        roles.push(id);
    }
    for role in [
        "Heading1",
        "NextBody",
        "NextTableCaption",
        "NextHeader",
        "NextCell",
    ] {
        assert!(roles.iter().any(|id| id.ends_with(role)));
    }
    for expected in [
        r#"<w:outlineLvl w:val="0"/>"#,
        r#"w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="黑体""#,
        r#"w:left="180""#,
        r#"w:firstLine="480""#,
        r#"<w:sz w:val="32"/>"#,
        r#"<w:sz w:val="21"/>"#,
    ] {
        assert!(content.contains(expected));
    }
    assert_eq!(content.matches(">2 </w:t>").count(), 1);
    assert_eq!(content.matches("<w:numId").count(), roles.len());
    assert!(!content.contains("<w:ilvl"));
}

#[test]
fn clipboard_grid_inherits_the_actual_data_cell_font_independently_of_the_header() {
    let mut document = sample();
    let cell = &mut document.template.groups.table.cell;
    cell.size_pt = 9.5;
    cell.latin = "Courier New".into();
    cell.bold = false;
    let preview = STANDARD.encode(compile(&document).unwrap());
    let fragment = compile_for_copy(&document, &preview, 11, 11).unwrap();
    let styles = xml(&fragment, "word/styles.xml");
    let grid = styles
        .split_once(r#"<w:style w:type="table""#)
        .unwrap()
        .1
        .split_once("</w:style>")
        .unwrap()
        .0;
    let content = xml(&fragment, "word/document.xml");
    for expected in [
        r#"<w:rFonts w:ascii="Courier New""#,
        r#"<w:b w:val="0"/>"#,
        r#"<w:sz w:val="19"/><w:szCs w:val="19"/>"#,
    ] {
        assert!(grid.contains(expected));
        assert!(content.contains(expected));
    }
    assert!(content.contains(r#"<w:sz w:val="22"/>"#));
}

#[test]
fn complete_list_preserves_breaks_literal_markers_and_its_last_paragraph_mark() {
    let mut document = sample();
    document.blocks.push(DocBlock::List {
        id: "ordered".into(),
        ordered: true,
        items: vec![" alpha\t&\n".into(), "末项".into()],
    });
    let last = document.blocks.len() - 1;
    let preview = STANDARD.encode(compile(&document).unwrap());
    let fragment = compile_for_copy(&document, &preview, last, last).unwrap();
    let content = xml(&fragment, "word/document.xml");
    assert_eq!(content.matches("<w:p>").count(), 2);
    for visible in [
        ">1. </w:t>",
        ">2. </w:t>",
        ">末项</w:t>",
        "<w:tab/>",
        "<w:br/>",
        "&amp;",
    ] {
        assert_eq!(content.matches(visible).count(), 1);
    }
    assert!(content.ends_with("</w:p><w:p/></w:body></w:document>"));
}

#[test]
fn invalid_ranges_images_and_unvalidated_context_cannot_produce_a_fragment() {
    let (empty, mut document) = workspace::initial_documents().unwrap();
    assert!(compile_for_copy(&empty, "", 0, 0).is_err());
    let preview = STANDARD.encode(compile(&document).unwrap());
    for (first, last) in [
        (2, 1),
        (0, document.blocks.len()),
        (1, usize::MAX),
        (usize::MAX, usize::MAX),
    ] {
        assert!(compile_for_copy(&document, &preview, first, last)
            .unwrap_err()
            .contains("完整"));
    }
    for (first, last) in [(4, 4), (1, 4), (4, 6), (0, document.blocks.len() - 1)] {
        assert!(compile_for_copy(&document, &preview, first, last)
            .unwrap_err()
            .contains("DOCX"));
    }
    document.blocks.push(document.blocks[0].clone());
    assert!(compile_for_copy(&document, &preview, 1, 1)
        .unwrap_err()
        .contains("重复"));
}

#[test]
fn replacement_marker_requires_the_entire_unchanged_zip() {
    let bytes = compile(&sample()).unwrap();
    let at = bytes.len() - COMMENT_BYTES;
    assert!(unchanged_export(&bytes));
    assert_eq!(
        zip::ZipArchive::new(Cursor::new(&bytes)).unwrap().comment(),
        &bytes[at..]
    );
    for i in [0, 40, at - EOCD_BYTES, at - 2, at, bytes.len() - 1] {
        let mut changed = bytes.clone();
        changed[i] ^= 1;
        assert!(!unchanged_export(&changed));
    }
    let mut resaved = bytes[..at].to_vec();
    resaved[at - 2..].copy_from_slice(&[0, 0]);
    assert!(zip::ZipArchive::new(Cursor::new(&resaved)).is_ok());
    assert!(!unchanged_export(&resaved));
    assert!(!unchanged_export(&bytes[..COMMENT_BYTES]));
    assert!(!unchanged_export(&[]));
}
