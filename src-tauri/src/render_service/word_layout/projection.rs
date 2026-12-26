//! A ledger span describes what the compiler emitted. Only a verified subset
//! has a one-to-one relationship with an editable logical object.
use super::source::{Paragraph, Source, Table};
use crate::common::text::runs_plain_text;
use crate::docx_compiler::EmissionLedger;
use crate::models::{
    DocBlock, DocDocument, StudioWordLayout, StudioWordOwner, StudioWordPictureKind,
    StudioWordUnit, StudioWordZone, TableSlot,
};
use crate::numbering::{compute_heading_display, ComputedHeadingDisplay};
use crate::ooxml::package::DocxPackage;
use std::collections::{BTreeMap, HashMap, HashSet};

type CellKey = (usize, usize, usize, usize);
enum Object {
    Paragraph(Vec<u16>),
    Table(HashMap<CellKey, String>),
    Picture(StudioWordPictureKind),
}

struct Member {
    ordinal: usize,
    generated_prefix: Option<usize>,
    source: Option<StudioWordUnit>,
    object: Object,
    table_spacer: bool,
}

pub(in crate::render_service) struct Projection {
    ledger: EmissionLedger,
    children: HashMap<usize, Member>,
}

enum Claim<'a> {
    Line(i32, i32, &'a str, Option<&'a [i32]>),
    Table(i32, i32),
    Cell(CellKey, i32, i32, &'a str),
    Picture(i32, i32, StudioWordPictureKind),
    Uncertain,
}

impl Object {
    fn permits(&self, claim: &Claim<'_>, owner: &StudioWordOwner) -> bool {
        let Some(length) = owner
            .paragraph_end
            .checked_sub(owner.paragraph_start)
            .and_then(|n| usize::try_from(n).ok())
        else {
            return false;
        };
        match (self, claim) {
            (Self::Paragraph(units), Claim::Line(start, end, text, None)) => {
                if *start < owner.paragraph_start
                    || *end > owner.paragraph_end
                    || end <= start
                    || length != units.len()
                {
                    return false;
                }
                let from = (*start - owner.paragraph_start) as usize;
                let to = (*end - owner.paragraph_start) as usize;
                units[from..to].iter().copied().eq(text.encode_utf16())
            }
            (Self::Picture(kind), Claim::Picture(start, end, actual)) => {
                length == 2
                    && actual == kind
                    && *start == owner.paragraph_start
                    && *end == owner.paragraph_end - 1
            }
            // A picture and its terminator are a single structural unit. Its
            // placeholder is not a character in the editable document.
            (Self::Picture(kind), Claim::Line(start, end, text, positions)) => {
                if length != 2 || *start != owner.paragraph_start || *end != owner.paragraph_end {
                    return false;
                }
                match kind {
                    StudioWordPictureKind::Inline => *text == "/\r" && positions.is_none(),
                    StudioWordPictureKind::Floating => {
                        *text == "\r" && positions.is_some_and(|p| p == [*end - 1])
                    }
                }
            }
            (Self::Table(_), Claim::Table(start, end)) => {
                *start >= owner.paragraph_start && *end <= owner.paragraph_end && start < end
            }
            (Self::Table(cells), Claim::Cell(key, start, end, text)) => {
                *start == owner.paragraph_start
                    && *end == owner.paragraph_end
                    && cells.get(key).is_some_and(|logical| {
                        logical.encode_utf16().count() + 1 == length
                            && text.strip_suffix("\r\x07") == Some(logical.as_str())
                    })
            }
            _ => false,
        }
    }
}

fn exact(p: &Paragraph, text: &str) -> bool {
    !p.opaque
        && !p.section
        && p.inline == 0
        && p.floating.is_empty()
        && p.units.iter().copied().eq(text.encode_utf16())
}

fn paragraph(
    p: &Paragraph,
    block: &DocBlock,
    single: bool,
    display: Option<&ComputedHeadingDisplay>,
) -> Option<Object> {
    if p.opaque || p.unit().is_none() {
        return None;
    }
    let verified = match block {
        DocBlock::Title { text, .. } | DocBlock::Subtitle { text, .. } => exact(p, text),
        DocBlock::Heading {
            text, num_prefix, ..
        } => {
            // A managed prefix is emitted text, not part of the logical value.
            // Preserve whole-object selection only when the suffix is exact.
            if display.is_some_and(|d| d.text != *text) {
                // Replacing a handwritten number can give byte-identical
                // output. That coincidence does not prove editable offsets.
                false
            } else {
                exact(p, text)
                    || display.is_some_and(|d| {
                        num_prefix.is_none()
                            && !text.is_empty()
                            && !d.prefix.is_empty()
                            && exact(p, &format!("{}{text}", d.prefix))
                    })
            }
        }
        DocBlock::Paragraph { runs, artwork, .. } => {
            artwork.is_none()
                && runs.iter().all(|r| r.math.is_none())
                && exact(p, &runs_plain_text(runs))
        }
        DocBlock::Image { .. } => {
            let inline = p.inline == 1 && p.units == [b'/' as u16] && p.floating.is_empty();
            let floating = p.inline == 0 && p.floating.len() == 1 && p.units.is_empty();
            return if inline {
                Some(Object::Picture(StudioWordPictureKind::Inline))
            } else if floating {
                Some(Object::Picture(StudioWordPictureKind::Floating))
            } else {
                None
            };
        }
        DocBlock::PageBreak { .. } => p.units == [12] && !p.section,
        DocBlock::SectionBreak { .. } => p.section && p.units.is_empty(),
        // These can produce generated titles, captions, bullets, wrappers or
        // multiple nested strings. No paragraph offset is proved for them.
        DocBlock::Table { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. } => false,
    };
    (single && verified).then(|| {
        let mut units = p.units.clone();
        units.push(if p.section { 12 } else { 13 });
        Object::Paragraph(units)
    })
}

fn table(t: &Table, block: &DocBlock) -> Result<Option<Object>, String> {
    let DocBlock::Table {
        headers,
        rows,
        grid,
        header_runs,
        row_runs,
        ..
    } = block
    else {
        return Ok(None);
    };
    let slots = grid
        .as_ref()
        .map(|g| g.expand(headers, rows, header_runs.as_deref(), row_runs.as_deref()))
        .transpose()?;
    let has_header = !headers.is_empty();
    if rows.len() + usize::from(has_header) != t.rows {
        return Ok(None);
    }
    let mut verified = HashMap::new();
    for cell in &t.cells {
        let (Some(row), Some(col)) = (cell.row.checked_sub(1), cell.col.checked_sub(1)) else {
            continue;
        };
        let text = if has_header && row == 0 {
            headers.get(col)
        } else {
            rows.get(row - usize::from(has_header))
                .and_then(|r| r.get(col))
        };
        let Some(text) = text else {
            continue;
        };
        let (width, height, paragraphs) = match &slots {
            None => (1, 1, false),
            Some(layout) => match layout.get(row).and_then(|r| r.slots.get(col)) {
                Some(TableSlot::Origin {
                    col_span,
                    row_span,
                    paragraphs,
                }) => (*col_span, *row_span, *paragraphs),
                _ => continue,
            },
        };
        if width != cell.span || height != cell.row_span {
            continue;
        }
        let key = (cell.row, cell.col, width, height);
        if paragraphs {
            // Prove every physical paragraph, including trailing empty ones,
            // before translating the grid's LF separators to Word's CRs.
            let mut parts = text.split('\n');
            if cell
                .paragraphs
                .iter()
                .all(|p| parts.next().is_some_and(|s| exact(p, s)))
                && parts.next().is_none()
            {
                verified.insert(key, text.replace('\n', "\r"));
            }
        } else if cell.paragraphs.len() == 1 && exact(&cell.paragraphs[0], text) {
            verified.insert(key, text.clone());
        }
    }
    Ok(Some(Object::Table(verified)))
}

impl Projection {
    pub(in crate::render_service) fn new(
        bytes: &[u8],
        doc: &DocDocument,
        ledger: EmissionLedger,
    ) -> Result<Self, String> {
        Self::build(bytes, doc, ledger, &BTreeMap::new())
    }

    pub(in crate::render_service) fn new_direct(
        bytes: &[u8],
        doc: &DocDocument,
        ledger: EmissionLedger,
        profile: &crate::models::StyleProfile,
    ) -> Result<Self, String> {
        Self::build(
            bytes,
            doc,
            ledger,
            &compute_heading_display(&doc.blocks, &profile.numbering),
        )
    }

    pub(in crate::render_service) fn verifies_child(&self, ordinal: usize, child: usize) -> bool {
        self.children.get(&child).is_some_and(|m| {
            m.ordinal == ordinal
                && m.source.is_some()
                && matches!(m.object, Object::Paragraph(_) | Object::Picture(_))
        })
    }

    fn build(
        bytes: &[u8],
        doc: &DocDocument,
        ledger: EmissionLedger,
        headings: &BTreeMap<String, ComputedHeadingDisplay>,
    ) -> Result<Self, String> {
        let xml = DocxPackage::from_snapshot(bytes)?
            .read_xml("word/document.xml")?
            .ok_or("缺少编译后的正文 XML")?;
        let source = Source::parse(&xml)?;
        let mut children = HashMap::new();
        let paragraphs: BTreeMap<_, _> = source
            .segments
            .iter()
            .flatten()
            .map(|p| (p.child, p))
            .collect();
        let tables: BTreeMap<_, _> = source.tables.iter().map(|t| (t.child, t)).collect();
        if ledger.spans.len() != doc.blocks.len() {
            return Err("编译记录与正文不一致".into());
        }
        let mut ids = HashSet::new();
        let mut cursor = ledger.zones.editable_range.start;
        for (ordinal, (span, block)) in ledger.spans.iter().zip(&doc.blocks).enumerate() {
            if span.block_id != block.id()
                || !ids.insert(&span.block_id)
                || span.block_id.trim().is_empty()
                || span.block_id.len() > 1024
                || span.elem_range.start < cursor
                || span.elem_range.end > ledger.zones.editable_range.end
            {
                return Err("编译的块标识或范围不唯一".into());
            }
            cursor = span.elem_range.end;
            if span.elem_range.is_empty() {
                continue;
            }
            let mut candidates = paragraphs
                .range(span.elem_range.clone())
                .filter_map(|(_, p)| {
                    paragraph(
                        p,
                        block,
                        span.elem_range.len() == 1,
                        headings.get(block.id()),
                    )
                    .map(|v| (p.child, p.unit(), v))
                })
                .collect::<Vec<_>>();
            for (_, t) in tables.range(span.elem_range.clone()) {
                if let Some(value) = table(t, block)? {
                    candidates.push((t.child, Some(t.unit()), value));
                }
            }
            if candidates.len() == 1 {
                let (index, mut source, object) = candidates.remove(0);
                let generated_prefix =
                    if let (DocBlock::Heading { text, .. }, Object::Paragraph(units)) =
                        (block, &object)
                    {
                        units
                            .len()
                            .checked_sub(1 + text.encode_utf16().count())
                            .filter(|&v| v > 0)
                    } else {
                        None
                    };
                // An attached caption may emit additional paragraphs. Keep
                // object inspection, but never claim an incomplete range.
                if matches!(
                    block,
                    DocBlock::Table {
                        caption: Some(_),
                        ..
                    } | DocBlock::Image {
                        caption: Some(_),
                        ..
                    }
                ) {
                    source = None;
                }
                let table_spacer = matches!(object, Object::Table(_))
                    && source.is_some()
                    && span.elem_range.start == index
                    && span.elem_range.len() == 2
                    && paragraphs.get(&(index + 1)).is_some_and(|p| p.table_spacer);
                children.insert(
                    index,
                    Member {
                        generated_prefix,
                        table_spacer,
                        ordinal,
                        source,
                        object,
                    },
                );
            }
        }
        Ok(Self { ledger, children })
    }

    fn bind_owner(&self, owner: &mut Option<StudioWordOwner>, claim: Claim<'_>) {
        let Some(o) = owner.as_mut() else { return };
        let i = o.child_index;
        let source = o.unit.take();
        if self.ledger.zones.prefix_range.contains(&i) {
            o.zone = StudioWordZone::Prefix;
            o.block_id = format!("prefix:{i}");
        } else if self.ledger.zones.suffix_range.contains(&i) {
            o.zone = StudioWordZone::Suffix;
            o.block_id = format!("suffix:{i}");
        } else {
            let Some(member) = self
                .children
                .get(&i)
                .filter(|m| m.object.permits(&claim, o))
            else {
                *owner = None;
                return;
            };
            // A picture placeholder line can only be shown as a whole
            // anchored unit. Without its witness it cannot become text.
            if matches!(claim, Claim::Line(..))
                && (matches!(member.object, Object::Picture(_))
                    || member.generated_prefix.is_some())
                && (source.is_none() || source != member.source)
            {
                *owner = None;
                return;
            }
            o.zone = StudioWordZone::Editable;
            o.block_id
                .clone_from(&self.ledger.spans[member.ordinal].block_id);
            if source == member.source {
                o.unit = source.map(|unit| StudioWordUnit {
                    ordinal: member.ordinal,
                    generated_prefix: member.generated_prefix,
                    ..unit
                });
            }
        }
    }

    // A blank spacer has no logical owner. Require the next block's
    // independently measured first line or row at exactly the expected CP.
    fn confirm_table_spacers(&self, layout: &mut StudioWordLayout) {
        let starts: HashSet<_> = layout
            .pages
            .iter()
            .flat_map(|p| &p.lines)
            .filter_map(|line| {
                let r = &line.range;
                let owner = r.owner.as_ref()?;
                let ordinal = owner.unit.as_ref()?.ordinal;
                (r.story == 1
                    && owner.zone == StudioWordZone::Editable
                    && r.start == owner.paragraph_start)
                    .then_some((ordinal, owner.child_index, r.start))
            })
            .collect();
        for line in layout.pages.iter_mut().flat_map(|p| &mut p.lines) {
            let Some(owner) = &mut line.range.owner else {
                continue;
            };
            let Some(unit) = &mut owner.unit else {
                continue;
            };
            if line.line_type == 1
                && line.range.story == 1
                && self
                    .children
                    .get(&owner.child_index)
                    .is_some_and(|m| m.table_spacer)
            {
                unit.trailing_spacer = owner.paragraph_end.checked_add(1).is_some_and(|start| {
                    starts.contains(&(unit.ordinal + 1, owner.child_index + 2, start))
                });
            }
        }
    }

    pub(super) fn bind(&self, layout: &mut StudioWordLayout) {
        for page in &mut layout.pages {
            for line in &mut page.lines {
                self.bind_owner(
                    &mut line.range.owner,
                    if line.line_type == 1 {
                        Claim::Table(line.range.start, line.range.end)
                    } else if line.line_type == 0 {
                        Claim::Line(
                            line.range.start,
                            line.range.end,
                            &line.range.text,
                            line.range.positions.as_deref(),
                        )
                    } else {
                        Claim::Uncertain
                    },
                );
            }
            for cell in &mut page.cells {
                self.bind_owner(
                    &mut cell.range.owner,
                    if cell.range.story == 1 && cell.range.positions.is_none() {
                        Claim::Cell(
                            (cell.row, cell.col, cell.span, cell.row_span),
                            cell.range.start,
                            cell.range.end,
                            &cell.range.text,
                        )
                    } else {
                        Claim::Uncertain
                    },
                );
            }
            for picture in &mut page.pictures {
                self.bind_owner(
                    &mut picture.owner,
                    Claim::Picture(picture.start, picture.end, picture.kind),
                );
            }
        }
        self.confirm_table_spacers(layout);
    }
}
