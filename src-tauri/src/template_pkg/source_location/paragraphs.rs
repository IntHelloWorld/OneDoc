use super::SourceFormatContext;
use crate::common::xml::attr_val;
use crate::models::{SourceCellRef, SourceParagraphRef, SourceRunRef};
use crate::template_pkg::body_sanitize::XmlNsStack;
use crate::template_pkg::bookmark_prune::attr_local_val;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

#[derive(Default)]
struct Table {
    rows: usize,
    columns: usize,
    style: Option<String>,
}

struct Paragraph {
    index: usize,
    start: usize,
    open_run: Option<usize>,
    run_protected: bool,
    protected_runs: usize,
}

#[derive(PartialEq)]
enum Tag {
    Table,
    TableProperties,
    Cell,
    Paragraph,
    Run,
    Text,
    FieldOrLink,
    Control,
    Other,
}

struct Walker<'a> {
    out: &'a mut SourceFormatContext,
    xml: &'a str,
    tables: Vec<Table>,
    cell_path: Vec<SourceCellRef>,
    paragraphs: Vec<Paragraph>,
    tags: Vec<Tag>,
    controls: Vec<bool>,
    field_depth: usize,
    inline_depth: usize,
}

fn append_excerpt(buf: &mut String, text: &str) {
    const MAX: usize = 80;
    let len = buf.chars().count();
    if len > MAX {
        return;
    }
    let mut chars = text.chars();
    buf.extend(chars.by_ref().take(MAX - len));
    if chars.next().is_some() {
        buf.push('…');
    }
}

impl Walker<'_> {
    fn text(&mut self, text: &str) {
        let Some(para) = self.paragraphs.last() else {
            return;
        };
        let report = &mut self.out.report;
        append_excerpt(&mut report.paragraphs[para.index].excerpt, text);
        if para.index == report.paragraph_index && para.open_run.is_some() {
            if let Some(run) = report.runs.last_mut() {
                append_excerpt(&mut run.excerpt, text);
            }
        }
    }

    fn open(&mut self, e: &BytesStart<'_>, ns: &XmlNsStack, start: usize) -> Result<Tag, String> {
        let name = e.name();
        let raw = std::str::from_utf8(name.as_ref()).map_err(|_| "原文元素名称无效")?;
        let (prefix, local) = raw.split_once(':').unwrap_or(("", raw));
        // DrawingML and Office Math use p/r/t names too. Only WordprocessingML
        // runs belong to the paragraph's source-format address space.
        let word = match ns.resolve_prefix(prefix) {
            Some(uri) => matches!(
                uri,
                "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    | "http://purl.oclc.org/ooxml/wordprocessingml/main"
            ),
            None => prefix == "w" || prefix.is_empty(),
        };
        if !word {
            return Ok(Tag::Other);
        }

        let mut tag = Tag::Other;
        match local {
            "tbl" => {
                self.tables.push(Table::default());
                tag = Tag::Table;
            }
            "tblPr" if self.tags.last() == Some(&Tag::Table) => tag = Tag::TableProperties,
            "tblStyle" if self.tags.last() == Some(&Tag::TableProperties) => {
                self.tables.last_mut().unwrap().style = attr_local_val(e, b"val");
            }
            "tr" => {
                let table = self.tables.last_mut().ok_or("原文表格行缺少所属表格")?;
                table.rows += 1;
                table.columns = 0;
            }
            "tc" => {
                let table = self.tables.last_mut().ok_or("原文单元格缺少所属表格")?;
                self.cell_path.push(SourceCellRef {
                    row: table.rows.checked_sub(1).ok_or("原文单元格缺少所属行")?,
                    column: table.columns,
                });
                table.columns += 1;
                tag = Tag::Cell;
            }
            "sdt" => {
                self.controls.push(false);
                tag = Tag::Control;
            }
            "lock" => {
                if let Some(locked) = self.controls.last_mut() {
                    *locked = matches!(
                        attr_val(e, "w:val").as_deref(),
                        Some("contentLocked" | "sdtContentLocked")
                    );
                }
            }
            "fldSimple" | "hyperlink" => {
                self.inline_depth += 1;
                tag = Tag::FieldOrLink;
            }
            "fldChar" => {
                if let Some(para) = self.paragraphs.last_mut() {
                    para.run_protected = true;
                }
                match attr_val(e, "w:fldCharType").as_deref() {
                    Some("begin") => self.field_depth += 1,
                    Some("end") => self.field_depth = self.field_depth.saturating_sub(1),
                    _ => {}
                }
            }
            "p" => {
                let report = &mut self.out.report;
                let index = report.paragraphs.len();
                if index == report.paragraph_index {
                    self.out.table_style = self.tables.last().and_then(|table| table.style.clone());
                    if self.controls.contains(&true) {
                        report.locked = true;
                        report
                            .warnings
                            .push("该段落位于内容已锁定的 Word 控件中。".to_string());
                    }
                    if !self.paragraphs.is_empty() {
                        report
                            .warnings
                            .push("此段位于嵌套文本框中，浮动位置由 Word 决定。".to_string());
                    }
                }
                report.paragraphs.push(SourceParagraphRef {
                    index,
                    excerpt: String::new(),
                    cell_path: self.cell_path.clone(),
                });
                self.paragraphs.push(Paragraph {
                    index,
                    start,
                    open_run: None,
                    run_protected: false,
                    protected_runs: 0,
                });
                tag = Tag::Paragraph;
            }
            "r" => {
                let Some(para) = self.paragraphs.last_mut() else {
                    return Ok(tag);
                };
                if para.open_run.replace(start).is_some() {
                    return Err("原文存在无法定位的嵌套文字片段".to_string());
                }
                let report = &mut self.out.report;
                if para.index == report.paragraph_index {
                    let index = report.runs.len();
                    report.runs.push(SourceRunRef {
                        index,
                        excerpt: String::new(),
                    });
                    para.run_protected = self.field_depth > 0
                        || self.inline_depth > 0
                        || self.controls.contains(&true);
                }
                tag = Tag::Run;
            }
            "t" => tag = Tag::Text,
            "tab" | "br" | "cr" if self.paragraphs.last().is_some_and(|p| p.open_run.is_some()) => {
                self.text(" ")
            }
            _ => {}
        }
        Ok(tag)
    }

    fn close(&mut self, tag: Tag, end: usize) {
        match tag {
            Tag::Paragraph => {
                let paragraph = self.paragraphs.pop().unwrap();
                let report = &mut self.out.report;
                if paragraph.index == report.paragraph_index {
                    self.out.paragraph_xml = self.xml[paragraph.start..end].to_owned();
                    if paragraph.protected_runs > 0 {
                        let all_protected = paragraph.protected_runs == report.runs.len();
                        report.locked |= all_protected;
                        report
                            .warnings
                            .push("此段含有域、超链接或受保护的文字片段。".to_string());
                    }
                }
            }
            Tag::Run => {
                let paragraph = self.paragraphs.last_mut().unwrap();
                let start = paragraph.open_run.take().unwrap();
                if paragraph.index == self.out.report.paragraph_index {
                    if paragraph.run_protected {
                        paragraph.protected_runs += 1;
                        self.out.report.locked |=
                            self.out.report.run_index == Some(self.out.run_xml.len());
                    }
                    self.out.run_xml.push(self.xml[start..end].to_owned());
                }
            }
            Tag::Cell => {
                self.cell_path.pop();
            }
            Tag::Table => {
                self.tables.pop();
            }
            Tag::Control => {
                self.controls.pop();
            }
            Tag::FieldOrLink => self.inline_depth -= 1,
            Tag::Text | Tag::TableProperties | Tag::Other => {}
        }
    }
}

pub(super) fn read_paragraphs(
    out: &mut SourceFormatContext,
    xml: &str,
    namespaces: &[(String, String)],
    field_depth: usize,
) -> Result<(), String> {
    let mut walker = Walker {
        out,
        xml,
        field_depth,
        inline_depth: 0,
        tables: Vec::new(),
        cell_path: Vec::new(),
        paragraphs: Vec::new(),
        tags: Vec::new(),
        controls: Vec::new(),
    };
    let mut ns = XmlNsStack::from_root_attrs(namespaces);
    let mut reader = Reader::from_str(xml);
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader
            .read_event()
            .map_err(|e| format!("原文段落 XML 解析失败: {e}"))?;
        let end = reader.buffer_position() as usize;
        match event {
            Event::Start(e) => {
                ns.push_from_element(&e);
                let tag = walker.open(&e, &ns, start)?;
                walker.tags.push(tag);
            }
            Event::Empty(e) => {
                ns.push_from_element(&e);
                let tag = walker.open(&e, &ns, start)?;
                walker.close(tag, end);
                ns.pop();
            }
            Event::End(_) => {
                let tag = walker.tags.pop().ok_or("原文段落结束标签不匹配")?;
                walker.close(tag, end);
                ns.pop();
            }
            Event::Text(t) if walker.tags.last() == Some(&Tag::Text) => {
                walker.text(&t.unescape().map_err(|e| format!("原文文字转义无效: {e}"))?);
            }
            Event::CData(t) if walker.tags.last() == Some(&Tag::Text) => {
                walker.text(std::str::from_utf8(t.as_ref()).map_err(|_| "原文文字不是合法 UTF-8")?);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !walker.tags.is_empty() {
        return Err("原文段落结构不完整".to_string());
    }
    Ok(())
}
