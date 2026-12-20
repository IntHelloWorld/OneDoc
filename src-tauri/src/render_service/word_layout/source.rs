//! Independent structural evidence from the exact Word input. Alignment is
//! ordinal and checked against complete paragraphs, never a substring search.
use crate::common::xml::{attr_val, local_name_str};
use crate::models::{
    StudioWordMark, StudioWordMarkKind as Mark, StudioWordOwner, StudioWordUnit,
    StudioWordUnitKind as UnitKind, StudioWordZone,
};
use crate::template_pkg::body_regions::parse_raw_body_children;
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};

#[derive(Default)]
pub(super) struct Source {
    pub segments: Vec<Vec<Paragraph>>,
    pub tables: Vec<Table>,
}

#[derive(Default, Debug)]
pub(super) struct Paragraph {
    pub child: usize,
    ordinal: Option<usize>,
    drawings: usize,
    pub units: Vec<u16>,
    alignment: Option<InlineAlignment>,
    pub table_spacer: bool,
    pub inline: usize,
    pub floating: Vec<Anchor>,
    pub before: bool,
    pub section: bool,
    pub opaque: bool,
    pub offset: usize,
}

#[derive(Debug)]
enum InlineAlignment {
    Center,
    Right,
    Other,
}

#[derive(Default)]
pub(super) struct Table {
    pub child: usize,
    ordinal: usize,
    drawings: usize,
    pub grid: Vec<f64>,
    pub style: Option<String>,
    pub cells: Vec<Cell>,
    pub rows: usize,
    pub unsupported: bool,
}

#[derive(Default)]
pub(super) struct Cell {
    pub row: usize,
    pub col: usize,
    pub span: usize,
    pub row_span: usize,
    pub paragraphs: Vec<Paragraph>,
    merge_start: bool,
    continuation: bool,
}

// A symbolic-font character is an object. Word may use a different Unicode
// code unit, but the object occupies precisely one position in visible text.
const SYMBOL: u16 = 0;
const CR: u16 = 13;
const BREAK: u16 = 12;
const BEL: u16 = 7;

fn terminal(p: &Paragraph) -> u16 {
    if p.section {
        BREAK
    } else {
        CR
    }
}

impl Paragraph {
    pub fn matches(&self, actual: &[u16]) -> bool {
        !self.opaque
            && self.units.len() == actual.len()
            && self.units.iter().zip(actual).all(|(&source, &value)| {
                source == value
                    || (source == SYMBOL && value > 32 && !(0xd800..=0xdfff).contains(&value))
            })
    }

    pub fn unit(&self) -> Option<StudioWordUnit> {
        let ordinal = self.ordinal?;
        let picture_count = self.inline + self.floating.len();
        if self.opaque || self.drawings != picture_count {
            return None;
        }
        let kind = if self.section || self.units == [BREAK] {
            UnitKind::Boundary
        } else if picture_count != 0 && self.units.len() == self.inline {
            UnitKind::Picture
        } else {
            UnitKind::Paragraph
        };
        Some(StudioWordUnit {
            ordinal,
            kind,
            picture_count,
            generated_prefix: None,
            trailing_spacer: false,
        })
    }

    pub fn owner(&self, start: i32, end: i32, positions: Option<&[i32]>) -> StudioWordOwner {
        let mut owner = source_owner(self.child, start, end);
        owner.unit = self.unit();
        self.add_marks(&mut owner, 0, positions, false);
        owner
    }

    fn add_marks(
        &self,
        owner: &mut StudioWordOwner,
        offset: usize,
        positions: Option<&[i32]>,
        cell_end: bool,
    ) {
        let mut mark = |kind, idx: usize| {
            let cp = match positions {
                Some(map) => match map.get(offset + idx) {
                    Some(cp) => *cp,
                    None => return,
                },
                None => owner.paragraph_start + (offset + idx) as i32,
            };
            if cp >= owner.paragraph_start && cp < owner.paragraph_end {
                owner.marks.push(StudioWordMark { kind, position: cp });
            }
        };
        if self.before {
            mark(Mark::Before, 0);
        }
        for (index, &ch) in self.units.iter().enumerate() {
            let kind = match ch {
                9 => Mark::Tab,
                11 | CR => Mark::Line,
                BREAK => Mark::Page,
                32 => Mark::Space,
                _ => continue,
            };
            mark(kind, index);
        }
        if !cell_end {
            mark(
                if self.section {
                    Mark::Section
                } else if self.units.is_empty() {
                    Mark::Empty
                } else {
                    Mark::Paragraph
                },
                self.units.len(),
            );
        }
    }
}

/// Resolve only if every XML paragraph accounts for a whole Word paragraph.
/// A w:cr is an internal CR, w:sectPr replaces the paragraph terminator, and
/// w:br type="page" must not be consumed as a section boundary.
pub(super) fn align(paragraphs: &mut [Paragraph], text: &[u16]) -> bool {
    let mut offset = 0;
    for p in paragraphs {
        p.offset = offset;
        let mut internal = p.units.iter().filter(|&&u| u == terminal(p)).count();
        let Some(length) = text[offset..].iter().position(|&u| {
            if u != terminal(p) {
                return false;
            }
            if internal == 0 {
                return true;
            }
            internal -= 1;
            false
        }) else {
            return false;
        };
        if !p.matches(&text[offset..offset + length]) {
            p.opaque = true;
        }
        offset += length + 1;
    }
    offset == text.len()
}

pub(super) fn source_owner(child: usize, start: i32, end: i32) -> StudioWordOwner {
    StudioWordOwner {
        block_id: format!("source:{child}"),
        child_index: child,
        zone: StudioWordZone::Source,
        paragraph_start: start,
        paragraph_end: end,
        unit: None,
        marks: Vec::new(),
    }
}

impl Table {
    pub fn unit(&self) -> StudioWordUnit {
        StudioWordUnit {
            ordinal: self.ordinal,
            kind: UnitKind::Table,
            picture_count: self.drawings,
            generated_prefix: None,
            trailing_spacer: false,
        }
    }

    pub fn owner(&self, start: i32, end: i32) -> StudioWordOwner {
        let mut owner = source_owner(self.child, start, end);
        owner.unit = Some(self.unit());
        owner
    }
}

impl Cell {
    pub fn owner(
        &self,
        child: usize,
        start: i32,
        end: i32,
        text: &str,
        positions: Option<&[i32]>,
    ) -> Option<StudioWordOwner> {
        let units: Vec<u16> = text.encode_utf16().collect();
        if units.last() != Some(&BEL) || self.paragraphs.is_empty() || end <= start {
            return None;
        }
        let mut owner = source_owner(child, start, end);
        let mut offset = 0;
        for (i, p) in self.paragraphs.iter().enumerate() {
            let last = i + 1 == self.paragraphs.len();
            let stop = offset + p.units.len();
            if !p.matches(units.get(offset..stop)?) {
                return None;
            }
            p.add_marks(&mut owner, offset, positions, last);
            if last {
                if units[stop..] != [BEL] && units[stop..] != [CR, BEL] {
                    return None;
                }
            } else if units.get(stop) != Some(&CR) {
                return None;
            }
            offset = stop + 1;
        }
        owner.marks.push(StudioWordMark {
            position: end - 1,
            kind: Mark::Cell,
        });
        Some(owner)
    }
}

// Match only the three empty paragraphs emitted by the table renderer.
// Even a hidden run or a bookmark disqualifies this CP from a range bridge.
fn table_spacer(xml: &str) -> bool {
    matches!(
        xml,
        r#"<w:p><w:pPr><w:spacing w:before="0" w:after="120" w:line="240"/></w:pPr></w:p>"#
            | r#"<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/></w:pPr></w:p>"#
            | r#"<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/><w:rPr><w:vanish/></w:rPr></w:pPr></w:p>"#
    )
}

impl Source {
    pub fn parse(xml: &str) -> Result<Self, String> {
        let (_, _, children, _) = parse_raw_body_children(xml)?;
        let mut source = Self::default();
        let mut segment = Vec::new();
        // Child indices include bookmark markup. Structural ordinals skip
        // that markup but keep unsupported content as an explicit gap.
        let mut ordinal = 0;
        for (child, (name, xml)) in children.into_iter().enumerate() {
            match name.as_str() {
                "tbl" => {
                    source.segments.push(std::mem::take(&mut segment));
                    let mut table = Table {
                        child,
                        ordinal,
                        ..Table::default()
                    };
                    parse(&xml, child, &mut table, &mut Vec::new())?;
                    source.tables.push(table);
                }
                "p" | "sdt" => {
                    let first = segment.len();
                    parse(&xml, child, &mut Table::default(), &mut segment)?;
                    if name == "p" && segment.len() == first + 1 {
                        segment[first].ordinal = Some(ordinal);
                        segment[first].table_spacer = table_spacer(&xml);
                    }
                }
                "bookmarkStart" | "bookmarkEnd" | "proofErr" | "permStart" | "permEnd"
                | "commentRangeStart" | "commentRangeEnd" => continue,
                _ => return Err("不支持的正文结构，无法确认页面映射".into()),
            }
            ordinal += 1;
        }
        source.segments.push(segment);
        Ok(source)
    }
}

fn paragraph_element(p: &mut Paragraph, tag: &str, parent: &str, event: &BytesStart<'_>) {
    match (parent, tag) {
        ("pPr", "sectPr") => p.section = true,
        ("pPr", "pageBreakBefore") => {
            p.before = !matches!(
                attr_val(event, "val").as_deref(),
                Some("0" | "false" | "off")
            )
        }
        ("r", "br") => match attr_val(event, "type").as_deref() {
            Some("page") => p.units.push(BREAK),
            None | Some("textWrapping") => p.units.push(11),
            _ => p.opaque = true,
        },
        ("r", "cr") => p.units.push(CR),
        ("r", "tab") => p.units.push(9),
        ("r", "sym") => p.units.push(SYMBOL),
        ("drawing", "inline") => {
            p.units.push(b'/' as u16);
            p.inline += 1;
        }
        ("drawing", "anchor") => p.floating.push(Anchor {
            at: p.units.len(),
            ..Anchor::default()
        }),
        ("anchor", tag) => {
            if let Some(anchor) = p.floating.last_mut() {
                match tag {
                    "positionH" => anchor.horizontal = attr_val(event, "relativeFrom"),
                    "positionV" => anchor.vertical = attr_val(event, "relativeFrom"),
                    "extent" => {
                        anchor.width = attr_val(event, "cx").and_then(|s| s.parse().ok());
                        anchor.height = attr_val(event, "cy").and_then(|s| s.parse().ok());
                    }
                    _ => {}
                }
            }
        }
        ("r", "fldChar" | "instrText") | (_, "fldSimple" | "del" | "moveFrom" | "txbxContent") => {
            p.opaque = true
        }
        _ => {}
    }
}

fn parse(
    xml: &str,
    child: usize,
    table: &mut Table,
    output: &mut Vec<Paragraph>,
) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut stack: Vec<String> = Vec::new();
    let mut current: Option<Paragraph> = None;
    let mut cell = None;
    let mut col = 1usize;
    let mut active = Vec::<Option<usize>>::new();
    let mut depth = 0usize;
    let mut drawing_choice = false;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Eof => break,
            Event::Start(event) => {
                let tag = local_name_str(event.name().as_ref());
                let parent = stack.last().map(String::as_str).unwrap_or("");
                // A fallback VML copy of a DrawingML shape is not another
                // picture. Unpaired legacy objects cannot prove an anchor.
                if tag == "AlternateContent" {
                    drawing_choice = false;
                }
                if tag == "drawing" && parent == "Choice" {
                    drawing_choice = true;
                }
                if matches!(tag.as_str(), "drawing" | "object" | "pict")
                    && !(tag == "pict" && parent == "Fallback" && drawing_choice)
                {
                    if depth > 0 {
                        table.drawings += 1;
                    } else if let Some(p) = current.as_mut() {
                        p.drawings += 1;
                    }
                }
                if tag == "tbl" {
                    depth += 1;
                    if depth > 1 {
                        table.unsupported = true;
                    }
                }
                if depth == 1 && super::grid::unsupported(&tag, &event) {
                    table.unsupported = true;
                }
                if depth <= 1 {
                    match (parent, tag.as_str()) {
                        ("tblPr", "tblStyle") => table.style = attr_val(&event, "val"),
                        ("tblGrid", "gridCol") => {
                            let width = attr_val(&event, "w").and_then(|v| v.parse::<u32>().ok());
                            if let Some(w) = width.filter(|&v| v > 0 && v <= 100_000) {
                                table.grid.push(f64::from(w) / 20.);
                                active.push(None);
                            } else {
                                table.unsupported = true;
                            }
                        }
                        ("tbl", "tr") => {
                            table.rows += 1;
                            col = 1;
                        }
                        ("tr", "tc") => {
                            cell = Some(Cell {
                                row: table.rows,
                                col,
                                span: 1,
                                row_span: 1,
                                ..Cell::default()
                            })
                        }
                        (_, "tr" | "tc") => table.unsupported = true,
                        ("tcPr", "gridSpan") => {
                            if let Some(c) = cell.as_mut() {
                                match attr_val(&event, "val").and_then(|v| v.parse::<usize>().ok())
                                {
                                    Some(span) if span > 0 && span <= table.grid.len() => {
                                        c.span = span
                                    }
                                    _ => table.unsupported = true,
                                }
                            }
                        }
                        ("tcPr", "vMerge") => {
                            if let Some(c) = cell.as_mut() {
                                match attr_val(&event, "val").as_deref() {
                                    Some("restart") => c.merge_start = true,
                                    None | Some("continue") => c.continuation = true,
                                    _ => table.unsupported = true,
                                }
                            }
                        }
                        ("tcPr", "hMerge") | ("trPr", "gridBefore" | "gridAfter") => {
                            table.unsupported = true
                        }
                        (_, "p") if current.is_none() => {
                            current = Some(Paragraph {
                                child,
                                opaque: parent == "sdtContent",
                                ..Paragraph::default()
                            })
                        }
                        ("pPr", "jc") if stack.len() == 2 && stack[0] == "p" => {
                            if let Some(p) = current.as_mut() {
                                p.alignment = Some(
                                    match (&p.alignment, attr_val(&event, "val").as_deref()) {
                                        (None, Some("center")) => InlineAlignment::Center,
                                        (None, Some("right")) => InlineAlignment::Right,
                                        _ => InlineAlignment::Other,
                                    },
                                );
                            }
                        }
                        _ => {
                            if let Some(p) = current.as_mut() {
                                paragraph_element(p, &tag, parent, &event);
                            }
                        }
                    }
                }
                stack.push(tag);
            }
            Event::Text(text) if stack.last().is_some_and(|tag| tag == "posOffset") => {
                if let Some(anchor) = current.as_mut().and_then(|p| p.floating.last_mut()) {
                    let offset = text.unescape().map_err(|e| e.to_string())?.parse().ok();
                    match stack.iter().rev().nth(1).map(String::as_str) {
                        Some("positionH") => anchor.x = offset,
                        Some("positionV") => anchor.y = offset,
                        _ => {}
                    }
                }
            }
            Event::Text(text)
                if depth <= 1
                    && stack.last().is_some_and(|tag| tag == "t")
                    && stack.iter().rev().nth(1).is_some_and(|tag| tag == "r") =>
            {
                if let Some(p) = current.as_mut() {
                    p.units
                        .extend(text.unescape().map_err(|e| e.to_string())?.encode_utf16());
                }
            }
            Event::End(_) => {
                let tag = stack.pop().ok_or("正文 XML 层次不完整")?;
                if depth <= 1 {
                    match tag.as_str() {
                        "p" => {
                            if let Some(p) = current.take() {
                                if let Some(c) = cell.as_mut() {
                                    c.paragraphs.push(p);
                                } else {
                                    output.push(p);
                                }
                            }
                        }
                        "tc" => {
                            if let Some(c) = cell.take() {
                                col += c.span;
                                let Some(columns) = active.get_mut(c.col - 1..col - 1) else {
                                    table.unsupported = true;
                                    continue;
                                };
                                if c.continuation {
                                    let origin =
                                        columns[0].and_then(|idx| table.cells.get_mut(idx));
                                    if let Some(origin) = origin.filter(|p| {
                                        p.merge_start
                                            && p.col == c.col
                                            && p.span == c.span
                                            && p.row + p.row_span == c.row
                                    }) {
                                        origin.row_span += 1;
                                    } else {
                                        table.unsupported = true;
                                    }
                                } else {
                                    columns.fill(Some(table.cells.len()));
                                    table.cells.push(c);
                                }
                            }
                        }
                        "tr" if col != table.grid.len() + 1 => table.unsupported = true,
                        _ => {}
                    }
                }
                if tag == "AlternateContent" {
                    drawing_choice = false;
                }
                if tag == "tbl" {
                    depth -= 1;
                }
            }
            _ => {}
        }
    }
    if !stack.is_empty() {
        return Err("正文 XML 未闭合".into());
    }
    Ok(())
}

/// Word can collapse multiple floating shapes onto the same paragraph, or
/// return a sentinel instead of a negative offset. Prefer the explicit
/// DrawingML transform only when the Word story proves each hidden anchor CP.
#[derive(Default, Debug)]
pub(super) struct Anchor {
    at: usize,
    horizontal: Option<String>,
    vertical: Option<String>,
    x: Option<i32>,
    y: Option<i32>,
    width: Option<u32>,
    height: Option<u32>,
}

impl Paragraph {
    /// Word can return the line's left origin for the insertion point of
    /// a single inline shape. Use the measured line extent only for explicit,
    /// unambiguous alignment. The PDF must still corroborate this position.
    pub fn inline_position(&self, left: f64, line_width: f64, width: f64) -> Option<(f64, bool)> {
        match self.alignment.as_ref()? {
            InlineAlignment::Center => Some((left + (line_width - width) / 2., true)),
            InlineAlignment::Right
                if self.drawings == 1
                    && self.floating.is_empty()
                    && width > 0.
                    && width <= line_width =>
            {
                Some((left + line_width - width, false))
            }
            InlineAlignment::Right | InlineAlignment::Other => None,
        }
    }

    pub fn anchored_pictures(
        &self,
        line: &crate::models::StudioWordLine,
    ) -> Vec<crate::models::StudioWordPicture> {
        use crate::models::{StudioWordBox, StudioWordPicture, StudioWordPictureKind};
        const EMU_PER_POINT: f64 = 12_700.;
        let r = &line.range;
        let Some(owner) = r.owner.as_ref() else {
            return vec![];
        };
        let Some(positions) = r.positions.as_ref() else {
            return vec![];
        };
        if self.floating.is_empty()
            || self.opaque
            || owner.child_index != self.child
            || (owner.paragraph_end - owner.paragraph_start) as usize
                != self.units.len() + self.floating.len() + 1
            || positions.iter().any(|&cp| cp < 0)
        {
            return vec![];
        }
        let hidden: Vec<_> = self
            .floating
            .iter()
            .enumerate()
            .map(|(i, a)| owner.paragraph_start + (a.at + i) as i32)
            .filter(|cp| (r.start..r.end).contains(cp))
            .collect();
        // A discontinuity caused by a field or hidden text cannot authorize a picture.
        if !(r.start..r.end)
            .filter(|cp| hidden.binary_search(cp).is_err())
            .eq(positions.iter().copied())
        {
            return vec![];
        }
        self.floating
            .iter()
            .enumerate()
            .filter_map(|(index, a)| {
                let start = owner.paragraph_start + (a.at + index) as i32;
                if !(r.start..r.end).contains(&start) {
                    return None;
                }
                let x = f64::from(a.x?) / EMU_PER_POINT
                    + match a.horizontal.as_deref()? {
                        "column" => line.bounds.x,
                        "page" => 0.,
                        _ => return None,
                    };
                let y = f64::from(a.y?) / EMU_PER_POINT
                    + match a.vertical.as_deref()? {
                        "paragraph" if r.start == owner.paragraph_start => line.bounds.y,
                        "page" => 0.,
                        _ => return None,
                    };
                let width = f64::from(a.width?) / EMU_PER_POINT;
                let height = f64::from(a.height?) / EMU_PER_POINT;
                if width <= 0. || height <= 0. {
                    return None;
                }
                Some(StudioWordPicture {
                    bounds: StudioWordBox {
                        x,
                        y,
                        width,
                        height,
                    },
                    story: r.story,
                    start,
                    end: start + 1,
                    owner: Some(owner.clone()),
                    kind: StudioWordPictureKind::Floating,
                    centered: false,
                })
            })
            .collect()
    }
}
