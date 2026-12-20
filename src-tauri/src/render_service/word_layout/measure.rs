use super::super::com_disp::{pump_sta_messages, ComVariant, DispObj};
use super::source::{align, source_owner, Paragraph, Source};
use crate::models::{
    StudioWordBox, StudioWordLayout, StudioWordLine, StudioWordMapPage, StudioWordOwner,
    StudioWordRange,
};
use crate::ooxml::package::DocxPackage;
use std::ops::Range;
use std::path::Path;

mod objects;

const MAIN_STORY: i32 = 1;
const MAX_OBJECTS: usize = 4096;
const MAX_TEXT: usize = 2 * 1024 * 1024;
const TOO_LARGE: &str = "当前页面映射超出范围，请减少页数或仅查看页面";

impl DispObj {
    fn object(&self, property: &str) -> Result<DispObj, String> {
        self.get_prop(property)?
            .as_dispatch()
            .ok_or_else(|| format!("Word 缺少对象 {property}"))
    }
    fn item(&self, index: usize) -> Result<DispObj, String> {
        self.call("Item", &mut [ComVariant::from_i32(index as i32)])?
            .as_dispatch()
            .ok_or_else(|| format!("Word 缺少第 {index} 个对象"))
    }
    fn number(&self, name: &str) -> Result<i32, String> {
        self.get_prop(name)?
            .as_i32()
            .ok_or_else(|| format!("Word 缺少整数 {name}"))
    }
    fn points(&self, name: &str) -> Result<f64, String> {
        self.get_prop(name)?
            .as_points()
            .ok_or_else(|| format!("Word 缺少坐标 {name}"))
    }
    fn count(&self) -> Result<usize, String> {
        let n = self.number("Count")?;
        if n < 0 || n as usize > MAX_OBJECTS {
            return Err(TOO_LARGE.into());
        }
        Ok(n as usize)
    }
    fn cp(&self) -> Result<Range<i32>, String> {
        let range = self.number("Start")?..self.number("End")?;
        if range.start < 0 || range.end < range.start {
            return Err("无效的 Word 文档范围".into());
        }
        Ok(range)
    }
    fn word_text(&self) -> Result<String, String> {
        let text = self.get_prop("Text")?.as_string().ok_or("Word 缺少文本")?;
        if text.len() > MAX_TEXT {
            return Err(TOO_LARGE.into());
        }
        Ok(text)
    }
    fn info(&self, kind: i32) -> Result<f64, String> {
        self.indexed_prop("Information", kind)?
            .as_points()
            .ok_or_else(|| format!("Word 缺少位置信息 {kind}"))
    }
    fn range(&self, start: i32, end: i32) -> Result<DispObj, String> {
        self.call(
            "Range",
            &mut [ComVariant::from_i32(start), ComVariant::from_i32(end)],
        )?
        .as_dispatch()
        .ok_or_else(|| "无法读取 Word 文档范围".into())
    }
    fn measured_range(&self) -> Result<StudioWordRange, String> {
        let cp = self.cp()?;
        Ok(StudioWordRange {
            start: cp.start,
            end: cp.end,
            story: self.number("StoryType")?,
            text: self.word_text()?,
            owner: None,
            positions: None,
        })
    }
}

struct Segment {
    cp: Range<i32>,
    paragraphs: Vec<Paragraph>,
    text: Vec<u16>,
    linear: bool,
}

impl Segment {
    fn read(doc: &DispObj, cp: Range<i32>, mut paragraphs: Vec<Paragraph>) -> Result<Self, String> {
        let text: Vec<_> = doc
            .range(cp.start, cp.end)?
            .word_text()?
            .encode_utf16()
            .collect();
        if !align(&mut paragraphs, &text) {
            paragraphs.clear();
        }
        Ok(Self {
            linear: cp.len() == text.len(),
            cp,
            paragraphs,
            text,
        })
    }

    /// Word may compress hidden spans or field controls. Use a Word prefix
    /// range in those segments so a repeated line never resolves by text alone.
    fn find(
        &self,
        doc: &DispObj,
        r: &mut StudioWordRange,
    ) -> Result<Option<StudioWordOwner>, String> {
        if self.paragraphs.is_empty() || !self.cp.contains(&r.start) || r.end > self.cp.end {
            return Ok(None);
        }
        let offset = if self.linear || r.start == self.cp.start {
            (r.start - self.cp.start) as usize
        } else {
            let prefix = doc.range(self.cp.start, r.start)?.word_text()?;
            let offset = prefix.encode_utf16().count();
            if !self
                .text
                .iter()
                .take(offset)
                .copied()
                .eq(prefix.encode_utf16())
            {
                return Ok(None);
            }
            offset
        };
        let Some(p) =
            self.paragraphs[..self.paragraphs.partition_point(|p| p.offset <= offset)].last()
        else {
            return Ok(None);
        };
        let length = r.text.encode_utf16().count();
        if p.opaque
            || offset + length > p.offset + p.units.len() + 1
            || !self
                .text
                .iter()
                .skip(offset)
                .take(length)
                .copied()
                .eq(r.text.encode_utf16())
        {
            return Ok(None);
        }
        let start = r.start - (offset - p.offset) as i32;
        let Some(end) = start.checked_add((p.units.len() + 1) as i32) else {
            return Ok(None);
        };
        if self.linear {
            return Ok(Some(p.owner(start, end, None)));
        }
        let expected = &self.text[p.offset..p.offset + p.units.len() + 1];
        if start >= self.cp.start
            && end <= self.cp.end
            && end >= r.end
            && r.positions.is_none()
            && doc
                .range(start, end)?
                .word_text()?
                .encode_utf16()
                .eq(expected.iter().copied())
        {
            return Ok(Some(p.owner(start, end, None)));
        }
        let word_para = doc
            .range(r.start, r.start + 1)?
            .object("Paragraphs")?
            .item(1)?
            .object("Range")?;
        let full = word_para.measured_range()?;
        if full.start > r.start
            || full.end < r.end
            || !full.text.encode_utf16().eq(expected.iter().copied())
        {
            return Ok(None);
        }
        let positions = if full.start == r.start && full.end == r.end {
            r.positions.clone()
        } else {
            measure_positions(doc, &full, false)?
        };
        if positions
            .as_ref()
            .is_some_and(|m| m.iter().all(|&cp| cp < 0))
        {
            return Ok(None);
        }
        // This line can itself be linear but follow a compressed field on a
        // preceding line. In that case CP minus paragraph start is not UTF-16.
        if positions.is_some() && r.positions.is_none() {
            r.positions = Some((r.start..r.end).collect());
        }
        Ok(Some(p.owner(full.start, full.end, positions.as_deref())))
    }
}

fn measure_positions(
    doc: &DispObj,
    range: &StudioWordRange,
    cell: bool,
) -> Result<Option<Vec<i32>>, String> {
    super::positions(range, cell, |cp| doc.range(cp, cp + 1)?.word_text())
}

fn read_lines(page: &DispObj) -> Result<Vec<StudioWordLine>, String> {
    let rectangles = page.object("Rectangles")?;
    let mut lines = Vec::new();
    let mut budget = MAX_TEXT;
    for i in 1..=rectangles.count()? {
        let rectangle = rectangles.item(i)?;
        match rectangle.number("RectangleType") {
            Ok(0) => {}
            Ok(_) => continue,
            // Word 16 exposes non-text decorations for which RectangleType
            // raises "This object does not support this property".
            Err(e) if e.contains("(0x800A1703)") => continue,
            Err(e) => return Err(e),
        }
        let items = rectangle.object("Lines")?;
        for j in 1..=items.count()? {
            if lines.len() >= MAX_OBJECTS {
                return Err(TOO_LARGE.into());
            }
            let obj = items.item(j)?;
            let range = obj.object("Range")?.measured_range()?;
            budget = budget.checked_sub(range.text.len()).ok_or(TOO_LARGE)?;
            let mut line = StudioWordLine {
                range,
                rectangle: i as i32,
                line_type: obj.number("LineType")?,
                bounds: StudioWordBox {
                    x: obj.points("Left")?,
                    y: obj.points("Top")?,
                    width: obj.points("Width")?,
                    height: obj.points("Height")?,
                },
            };
            // A visual line can include the next empty section paragraph.
            // Keep both CP identities with the original visual bounds.
            if line.line_type == 0
                && line.range.story == MAIN_STORY
                && line.range.text.ends_with("\r\x0c")
                && line.range.end - line.range.start >= 2
            {
                let mut ending = line.clone();
                ending.range.start = ending.range.end - 1;
                ending.range.text = "\x0c".into();
                line.range.end -= 1;
                line.range.text.pop();
                lines.push(line);
                lines.push(ending);
            } else {
                lines.push(line);
            }
        }
        pump_sta_messages();
    }
    Ok(lines)
}

pub(in crate::render_service) fn measure(
    doc: &DispObj,
    path: &Path,
    requested: &[u32],
) -> Result<StudioWordLayout, String> {
    let mut package = DocxPackage::from_snapshot(&std::fs::read(path).map_err(|e| e.to_string())?)?;
    let xml = package
        .read_xml("word/document.xml")?
        .ok_or("缺少正文 XML")?;
    let mut source = Source::parse(&xml)?;
    if let Some(styles) = package.read_xml("word/styles.xml")? {
        super::grid::check_inherited(&styles, &mut source.tables)?;
    }
    let pages = doc
        .object("ActiveWindow")?
        .object("Panes")?
        .item(1)?
        .object("Pages")?;
    let page_count = pages.number("Count")?;
    if page_count <= 0 || requested.iter().any(|&n| n > page_count as u32) {
        return Err("所选页不在当前 Word 排版范围内".into());
    }
    let mut layout = StudioWordLayout {
        page_count: page_count as u32,
        pages: Vec::new(),
    };
    for &number in requested {
        let lines = read_lines(&pages.item(number as usize)?)?;
        layout.pages.push(StudioWordMapPage {
            page_number: number,
            lines,
            cells: Vec::new(),
            pictures: Vec::new(),
        });
    }
    let tables = doc.object("Tables")?;
    if tables.count()? != source.tables.len() {
        return Err("正文表格结构与 Word 不一致，无法确认页面映射".into());
    }
    // Wrapping duplicates the full paragraph's marks on each visible line.
    // Limit the expansion before encoding or crossing the worker pipe.
    let mut remaining_marks = super::MAX_LAYOUT_BYTES / 24;
    let mut offset = 0;
    let mut spans = Vec::new();
    for (idx, table) in source.tables.iter().enumerate() {
        let range = tables.item(idx + 1)?.object("Range")?;
        let cp = range.cp()?;
        if cp.start < offset {
            return Err("Word 表格范围相互重叠".into());
        }
        spans.push(offset..cp.start);
        offset = cp.end;
        let mut found = false;
        for line in layout.pages.iter_mut().flat_map(|p| p.lines.iter_mut()) {
            if line.line_type == 1
                && line.range.story == MAIN_STORY
                && cp.contains(&line.range.start)
                && line.range.end <= cp.end
            {
                line.range.owner = Some(source_owner(table.child, cp.start, cp.end));
                found = true;
            }
        }
        if found && !table.unsupported {
            objects::cells(
                doc,
                table,
                idx + 1,
                &range,
                &mut layout.pages,
                &mut remaining_marks,
            )?;
        }
    }
    spans.push(offset..doc.object("Content")?.number("End")?);
    for (cp, paragraphs) in spans.into_iter().zip(source.segments.drain(..)) {
        let lines = layout
            .pages
            .iter_mut()
            .flat_map(|p| p.lines.iter_mut())
            .filter(|line| {
                let r = &line.range;
                line.line_type == 0
                    && r.story == MAIN_STORY
                    && cp.contains(&r.start)
                    && r.end > r.start
            });
        let mut lines = lines.peekable();
        if lines.peek().is_none() {
            continue;
        }
        let segment = Segment::read(doc, cp.clone(), paragraphs)?;
        for line in lines {
            let range = &mut line.range;
            range.positions = measure_positions(doc, range, false)?;
            range.owner = segment.find(doc, range)?;
            if let Some(owner) = &range.owner {
                remaining_marks = remaining_marks
                    .checked_sub(owner.marks.len())
                    .ok_or(TOO_LARGE)?;
            }
        }
        objects::pictures(doc, &segment, &mut layout.pages, &mut remaining_marks)?;
    }
    super::check_size(&layout)?;
    Ok(layout)
}
