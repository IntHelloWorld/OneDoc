use super::WORD_NS;
use crate::template::{Alignment, Font, Groups, Heading};
use quick_xml::escape::escape;
use std::fmt::Write;

pub(super) struct Format {
    style: &'static str,
    name: &'static str,
    layout: String,
    run: String,
}

fn run_format(font: &Font) -> String {
    let cjk = escape(&font.cjk);
    let latin = escape(&font.latin);
    let bold = u8::from(font.bold);
    let size = (font.size_pt * 2.0) as u16;
    format!(
        r#"<w:rPr><w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{cjk}" w:cs="{latin}"/><w:b w:val="{bold}"/><w:bCs w:val="{bold}"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr>"#,
    )
}

#[derive(Default)]
struct Layout {
    before: u16,
    after: u16,
    left: u16,
    first_line: u32,
    hanging: u32,
    line: Option<u16>,
    outline: Option<u8>,
    keep_next: bool,
}

impl Layout {
    fn xml(&self, alignment: Alignment) -> String {
        let align = match alignment {
            Alignment::Left => "left",
            Alignment::Right => "right",
            Alignment::Center => "center",
            Alignment::Justify => "both",
        };
        let before = u32::from(self.before) * 20;
        let after = u32::from(self.after) * 20;
        let line = self.line.unwrap_or(240);
        let keep = u8::from(self.keep_next);
        let left = self.left;
        let indent = if self.hanging > 0 {
            format!(r#"w:hanging="{}""#, self.hanging)
        } else {
            format!(r#"w:firstLine="{}""#, self.first_line)
        };
        let mut xml = format!(
            r#"<w:keepNext w:val="{keep}"/><w:keepLines w:val="{keep}"/><w:snapToGrid w:val="0"/><w:spacing w:before="{before}" w:after="{after}" w:line="{line}" w:lineRule="auto"/><w:ind w:left="{left}" w:right="0" {indent}/><w:jc w:val="{align}"/>"#,
        );
        if let Some(level) = self.outline {
            write!(xml, r#"<w:outlineLvl w:val="{level}"/>"#).unwrap();
        }
        xml
    }
}

impl Format {
    fn new(style: &'static str, name: &'static str, font: &Font, layout: Layout) -> Self {
        Self {
            style,
            name,
            layout: layout.xml(font.align),
            run: run_format(font),
        }
    }

    fn heading(style: &'static str, name: &'static str, heading: &Heading, level: u8) -> Self {
        Self::new(
            style,
            name,
            &heading.font,
            Layout {
                before: heading.before_pt,
                after: heading.after_pt,
                left: heading.indent_pt * 20,
                outline: Some(level),
                keep_next: true,
                ..Layout::default()
            },
        )
    }

    fn definition(&self, xml: &mut String) {
        let Self {
            style,
            name,
            layout,
            run,
        } = self;
        write!(xml, r#"<w:style w:type="paragraph" w:styleId="{style}"><w:name w:val="{name}"/><w:basedOn w:val="Normal"/><w:next w:val="NextBody"/><w:qFormat/><w:pPr>{layout}</w:pPr>{run}</w:style>"#).unwrap();
    }

    pub fn paragraph(&self, xml: &mut String, label: &str, text: &str) {
        // Direct formatting keeps source typography when pasted into a document
        // with different definitions for built-in heading styles.
        let Self {
            style, layout, run, ..
        } = self;
        write!(
            xml,
            r#"<w:p><w:pPr><w:pStyle w:val="{style}"/>{layout}{run}</w:pPr>"#
        )
        .unwrap();
        if !label.is_empty() {
            let gap = if text.is_empty() { "" } else { " " };
            write!(
                xml,
                r#"<w:r>{run}<w:t xml:space="preserve">{label}{gap}</w:t></w:r>"#
            )
            .unwrap();
        }
        write!(xml, "<w:r>{run}").unwrap();
        write_text(xml, text);
        xml.push_str("</w:r></w:p>");
    }
}

fn write_text(xml: &mut String, text: &str) {
    let mut rest = text;
    while !rest.is_empty() {
        let end = rest.find(['\t', '\n', '\r']).unwrap_or(rest.len());
        if end > 0 {
            write!(
                xml,
                r#"<w:t xml:space="preserve">{}</w:t>"#,
                escape(&rest[..end])
            )
            .unwrap();
        }
        rest = &rest[end..];
        if let Some(tail) = rest.strip_prefix('\t') {
            xml.push_str("<w:tab/>");
            rest = tail;
        } else if !rest.is_empty() {
            xml.push_str("<w:br/>");
            rest = if let Some(tail) = rest.strip_prefix("\r\n") {
                tail
            } else {
                &rest[1..]
            };
        }
    }
}

pub(super) struct Formats {
    pub title: Format,
    pub headings: [Format; 3],
    pub body: Format,
    pub list: Format,
    pub header: Format,
    pub cell: Format,
    pub figure_caption: Format,
    pub table_caption: Format,
}

impl Formats {
    pub fn new(groups: &Groups) -> Self {
        let body = &groups.body;
        let em = (body.font.size_pt * 20.0).round() as u16;
        let body_layout = || Layout {
            before: body.before_pt,
            after: body.after_pt,
            line: Some((body.line_spacing * 240.0).round() as u16),
            ..Layout::default()
        };
        let cell_layout = || Layout {
            before: 3,
            after: 3,
            ..Layout::default()
        };
        Self {
            title: Format::new(
                "NextTitle",
                "OneDoc Title",
                &groups.title,
                Layout {
                    after: 8,
                    keep_next: true,
                    ..Layout::default()
                },
            ),
            headings: [
                Format::heading("Heading1", "heading 1", &groups.heading1, 0),
                Format::heading("Heading2", "heading 2", &groups.heading2, 1),
                Format::heading("Heading3", "heading 3", &groups.heading3, 2),
            ],
            body: Format::new(
                "NextBody",
                "OneDoc Body",
                &body.font,
                Layout {
                    first_line: (body.first_line_chars * f64::from(em)).round() as u32,
                    ..body_layout()
                },
            ),
            list: Format::new(
                "NextList",
                "OneDoc List",
                &body.font,
                Layout {
                    left: em * 2,
                    hanging: em.into(),
                    ..body_layout()
                },
            ),
            header: Format::new(
                "NextHeader",
                "OneDoc Table Header",
                &groups.table.header,
                cell_layout(),
            ),
            cell: Format::new(
                "NextCell",
                "OneDoc Table Cell",
                &groups.table.cell,
                cell_layout(),
            ),
            figure_caption: Format::new(
                "NextFigureCaption",
                "OneDoc Figure Caption",
                &groups.figure_caption,
                Layout {
                    before: 3,
                    after: 6,
                    ..Layout::default()
                },
            ),
            table_caption: Format::new(
                "NextTableCaption",
                "OneDoc Table Caption",
                &groups.table_caption,
                Layout {
                    before: 6,
                    after: 3,
                    keep_next: true,
                    ..Layout::default()
                },
            ),
        }
    }

    pub fn styles(&self) -> String {
        let mut xml = format!(
            r#"<w:styles xmlns:w="{WORD_NS}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#
        );
        for format in [
            &self.title,
            &self.headings[0],
            &self.headings[1],
            &self.headings[2],
            &self.body,
            &self.list,
            &self.header,
            &self.cell,
            &self.figure_caption,
            &self.table_caption,
        ] {
            format.definition(&mut xml);
        }
        xml.push_str("</w:styles>");
        xml
    }
}
