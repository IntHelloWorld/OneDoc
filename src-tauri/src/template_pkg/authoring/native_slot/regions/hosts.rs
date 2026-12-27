//! Derive potential targets only from children that passed the native grammar.
//! Preserve absolute byte ranges within each child. Never search by label or
//! round-trip the whole Word fragment through a general text serializer.
use super::{visible_text, BAD};
use crate::common::xml::escape_xml_text;
use crate::models::{
    DocBlock, PhysicalTableCell, PhysicalTableRow, StudioFieldCell, TableGrid, TextRun,
    MAX_TABLE_GRID_ROWS, MAX_TABLE_GRID_SLOTS,
};
use quick_xml::{events::Event, Reader};
use std::{collections::BTreeMap, ops::Range};

const SIMPLE: &str = "请选择一个完整的单段文字单元格，或同一格式文字中的短文本";
const HOLE: &str = r#"<w:t xml:space="preserve"></w:t>"#;

#[derive(Clone, Copy)]
struct Element<'a> {
    name: &'a str,
    xml: &'a str,
    start: usize,
    inner: (usize, usize),
}

impl<'a> Element<'a> {
    fn only(xml: &'a str) -> Result<Self, String> {
        let elements = elements(xml, 0)?;
        let [single] = elements.as_slice() else {
            return Err(BAD.into());
        };
        Ok(*single)
    }

    fn inside(self) -> &'a str {
        &self.xml[self.inner.0..self.inner.1]
    }

    fn children(self) -> Result<Vec<Self>, String> {
        elements(self.inside(), self.start + self.inner.0)
    }

    fn value(self) -> Result<Option<String>, String> {
        let mut reader = Reader::from_str(self.xml);
        let (Event::Start(e) | Event::Empty(e)) = reader.read_event().map_err(|_| BAD)? else {
            return Err(BAD.into());
        };
        e.try_get_attribute("w:val")
            .map_err(|_| BAD)?
            .map(|a| {
                a.unescape_value()
                    .map(|s| s.into_owned())
                    .map_err(|_| BAD.into())
            })
            .transpose()
    }

    // Keep all paragraph and run properties on an empty host, including
    // attributes on a self-closing element. Supply only missing containers.
    fn insertion(self) -> Cut {
        let run = self.name == "w:p";
        let (range, mut before, mut after) = if self.xml.ends_with("/>") {
            let end = self.start + self.xml.len();
            (end - 2..end, ">".to_owned(), format!("</{}>", self.name))
        } else {
            let at = self.start + self.inner.1;
            (at..at, String::new(), String::new())
        };
        if run {
            before.push_str("<w:r>");
            after.insert_str(0, "</w:r>");
        }
        Cut {
            range,
            before,
            after,
            offset: 0,
        }
    }
}

fn elements(xml: &str, offset: usize) -> Result<Vec<Element<'_>>, String> {
    let mut reader = Reader::from_str(xml);
    let mut result = Vec::new();
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|_| BAD)?;
        let inner_start = reader.buffer_position() as usize;
        let (tag, inner_end) = match event {
            Event::Empty(e) => (e, inner_start),
            Event::Start(e) => {
                let span = reader.read_to_end(e.name()).map_err(|_| BAD)?;
                (e, span.end as usize)
            }
            Event::Text(t)
                if t.unescape()
                    .map_err(|_| BAD)?
                    .bytes()
                    .all(|c| c.is_ascii_whitespace()) =>
            {
                continue
            }
            Event::Eof => return Ok(result),
            _ => return Err(BAD.into()),
        };
        let end = reader.buffer_position() as usize;
        let name = xml
            .get(start + 1..start + 1 + tag.name().as_ref().len())
            .ok_or(BAD)?;
        if name.as_bytes() != tag.name().as_ref() {
            return Err(BAD.into());
        }
        result.push(Element {
            name,
            xml: &xml[start..end],
            start: offset + start,
            inner: (inner_start - start, inner_end - start),
        });
    }
}

#[derive(Clone)]
pub(super) struct Cut {
    pub(super) range: Range<usize>,
    before: String,
    after: String,
    pub(super) offset: usize,
}

fn text(value: &str) -> String {
    format!(
        r#"<w:t xml:space="preserve">{}</w:t>"#,
        escape_xml_text(value)
    )
}

impl Cut {
    pub(super) fn replace(&self, value: &str) -> String {
        format!("{}{}{}", self.before, text(value), self.after)
    }
}

fn byte(text: &str, index: usize) -> Result<usize, String> {
    let mut n = 0;
    for (byte, c) in text.char_indices() {
        if n == index {
            return Ok(byte);
        }
        n += c.len_utf16();
    }
    if n == index {
        Ok(text.len())
    } else {
        Err(SIMPLE.into())
    }
}

// The authoring range must fit a single real text element. The detached
// host is re-derived by requiring exactly one empty, dedicated text element.
// There is no magic string in the source or authoring offset in the snapshot.
fn paragraph(p: Element<'_>, selection: Option<Range<usize>>, cell: bool) -> Result<Cut, String> {
    if p.name != "w:p" || p.xml.contains("<w:sectPr") {
        return Err(SIMPLE.into());
    }
    let mut runs = Vec::new();
    let mut nodes = Vec::new();
    for item in p.children()? {
        match item.name {
            "w:pPr" => continue,
            "w:r" => runs.push(item),
            _ => return Err(SIMPLE.into()),
        }
        for atom in item.children()? {
            match atom.name {
                "w:rPr" => continue,
                "w:t" => nodes.push(atom),
                _ => return Err(SIMPLE.into()),
            }
        }
    }
    if cell && (runs.len() > 1 || nodes.len() > 1) {
        return Err(SIMPLE.into());
    }
    if let Some(selected) = &selection {
        if selected.end < selected.start
            || selected.end - selected.start > 4096
            || (!cell && selected.is_empty())
            || (cell && selected.start != 0)
        {
            return Err(SIMPLE.into());
        }
        if cell && nodes.is_empty() && selected.end == 0 {
            return Ok(runs.first().copied().unwrap_or(p).insertion());
        }
    }
    let mut offset = 0;
    let mut result = None;
    for node in nodes {
        let value = quick_xml::escape::unescape(node.inside()).map_err(|_| BAD)?;
        if value.contains(char::is_control) {
            return Err(SIMPLE.into());
        }
        let end = offset + value.encode_utf16().count();
        let mut cut = Cut {
            range: node.start..node.start + node.xml.len(),
            before: String::new(),
            after: String::new(),
            offset,
        };
        if let Some(selected) = &selection {
            if cell && selected.end != end {
                return Err(SIMPLE.into());
            }
            if selected.start < offset || selected.end > end {
                if value.is_empty() {
                    return Err(SIMPLE.into());
                }
                offset = end;
                continue;
            }
            let left = byte(&value, selected.start - offset)?;
            let right = byte(&value, selected.end - offset)?;
            if left > 0 {
                cut.before = text(&value[..left]);
            }
            if right < value.len() {
                cut.after = text(&value[right..]);
            }
            cut.offset = selected.start;
        } else if !value.is_empty() {
            offset = end;
            continue;
        } else if node.xml != HOLE {
            return Err(SIMPLE.into());
        }
        if result.replace(cut).is_some() {
            return Err(SIMPLE.into());
        }
        offset = end;
    }
    result.ok_or_else(|| SIMPLE.into())
}

pub(super) fn text_cut(xml: &str, selection: Option<Range<usize>>) -> Result<Cut, String> {
    paragraph(Element::only(xml)?, selection, false)
}

#[derive(Clone)]
pub(super) struct Table {
    pub(super) view: DocBlock,
    cells: BTreeMap<StudioFieldCell, Range<usize>>,
}

impl Table {
    pub(super) fn cut(
        &self,
        xml: &str,
        cell: &StudioFieldCell,
        selection: Option<Range<usize>>,
    ) -> Result<Cut, String> {
        let range = self.cells.get(cell).ok_or(SIMPLE)?;
        let mut p = Element::only(xml.get(range.clone()).ok_or(BAD)?)?;
        p.start += range.start;
        paragraph(p, selection, true)
    }

    // A complex table can remain a read-only legacy text projection. Never
    // grant an exception to a table outside the independent grid budgets.
    pub(super) fn read(xml: &str) -> Result<Option<Self>, String> {
        let table = Element::only(xml)?;
        if table.name != "w:tbl" {
            return Err(BAD.into());
        }
        // The native grammar permits only the literal w: prefix. An omitted
        // edge would shift logical addresses. Floating tables do not share
        // the inline Word geometry. Both retain the legacy read-only view.
        if ["<w:gridBefore", "<w:gridAfter", "<w:tblpPr"]
            .iter()
            .any(|property| xml.contains(property))
        {
            return Ok(None);
        }
        let mut rows: Vec<PhysicalTableRow> = Vec::new();
        let mut cells = BTreeMap::new();
        let mut active = BTreeMap::<(usize, usize), (usize, usize)>::new();
        for tr in table.children()?.into_iter().filter(|c| c.name == "w:tr") {
            let row = rows.len();
            if row >= MAX_TABLE_GRID_ROWS {
                return Ok(None);
            }
            let mut line = PhysicalTableRow {
                before: 0,
                after: 0,
                cells: vec![],
            };
            let mut col = 0usize;
            let mut next = BTreeMap::new();
            for tc in tr.children()?.into_iter().filter(|c| c.name == "w:tc") {
                let mut span = 1;
                let mut merge = None;
                let mut paragraphs = Vec::new();
                for item in tc.children()? {
                    match item.name {
                        "w:p" => paragraphs.push(item),
                        "w:tcPr" => {
                            for prop in item.children()? {
                                match prop.name {
                                    "w:gridSpan" => {
                                        span = prop
                                            .value()?
                                            .ok_or(BAD)?
                                            .parse::<usize>()
                                            .map_err(|_| BAD)?
                                    }
                                    "w:vMerge" => {
                                        merge =
                                            Some(prop.value()?.unwrap_or_else(|| "continue".into()))
                                    }
                                    _ => {}
                                }
                            }
                        }
                        // A nested table is a second address space.
                        _ => return Ok(None),
                    }
                }
                let key = (col, span);
                if merge.as_deref() == Some("continue") {
                    let &(r, c) = active.get(&key).ok_or(BAD)?;
                    rows[r].cells[c].row_span += 1;
                    next.insert(key, (r, c));
                } else {
                    if merge.as_deref() == Some("restart") {
                        next.insert(key, (row, line.cells.len()));
                    }
                    if let [p] = paragraphs.as_slice() {
                        cells.insert(StudioFieldCell { row, col }, p.start..p.start + p.xml.len());
                    }
                    let value = visible_text(tc.xml)?;
                    if value.contains(char::is_control) {
                        return Ok(None);
                    }
                    let runs = if value.is_empty() {
                        vec![]
                    } else {
                        vec![TextRun::plain(value)]
                    };
                    line.cells.push(PhysicalTableCell {
                        col_span: span,
                        row_span: 1,
                        paragraphs: false,
                        runs,
                    });
                }
                col = col.checked_add(span).ok_or(BAD)?;
            }
            if col.checked_mul(row + 1).ok_or(BAD)? > MAX_TABLE_GRID_SLOTS {
                return Ok(None);
            }
            rows.push(line);
            active = next;
        }
        let (grid, dense) = TableGrid::from_physical(rows)?;
        let rows = dense
            .into_iter()
            .map(|line| {
                line.into_iter()
                    .map(|runs| runs.into_iter().map(|r| r.text).collect())
                    .collect()
            })
            .collect();
        let view = DocBlock::Table {
            id: String::new(),
            headers: vec![],
            rows,
            caption: None,
            header_runs: None,
            row_runs: None,
            col_widths: None,
            col_aligns: None,
            grid: Some(Box::new(grid)),
        };
        Ok(Some(Self { view, cells }))
    }
}
