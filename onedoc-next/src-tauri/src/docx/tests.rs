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
