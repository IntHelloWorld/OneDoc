//! A ledger span describes what the compiler emitted. Only a verified subset
//! has a one-to-one relationship with an editable logical object.
use super::source::{Paragraph, Source, Table};
use crate::common::text::runs_plain_text;
use crate::docx_compiler::EmissionLedger;
use crate::models::{
    DocBlock, DocDocument, StudioWordLayout, StudioWordOwner, StudioWordZone, TableSlot,
};
use crate::ooxml::package::DocxPackage;
use std::collections::{BTreeMap, HashMap, HashSet};

type CellKey = (usize, usize, usize, usize);
enum Object {
    Paragraph(Vec<u16>),
    Table(HashMap<CellKey, String>),
    Picture,
}

pub(in crate::render_service) struct Projection {
    ledger: EmissionLedger,
    children: HashMap<usize, Object>,
}

enum Claim<'a> {
    Paragraph(i32, i32, &'a str),
    Table,
    Cell(CellKey, &'a str),
    Picture,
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
            (Self::Paragraph(units), Claim::Paragraph(start, end, text)) => {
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
            (Self::Table(_), Claim::Table) | (Self::Picture, Claim::Picture) => true,
            (Self::Table(cells), Claim::Cell(key, text)) => cells.get(key).is_some_and(|logical| {
                logical.encode_utf16().count() + 1 == length
                    && text.strip_suffix("\r\x07") == Some(logical.as_str())
            }),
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

fn paragraph(p: &Paragraph, block: &DocBlock, single: bool) -> Option<Object> {
    if p.opaque {
        return None;
    }
    let verified = match block {
        DocBlock::Title { text, .. }
        | DocBlock::Subtitle { text, .. }
        | DocBlock::Heading { text, .. } => exact(p, text),
        DocBlock::Paragraph { runs, artwork, .. } => {
            artwork.is_none()
                && runs.iter().all(|r| r.math.is_none())
                && exact(p, &runs_plain_text(runs))
        }
        DocBlock::Image { .. } => {
            let inline = p.inline == 1 && p.units == [b'/' as u16] && p.floating.is_empty();
            let floating = p.inline == 0 && p.floating.len() == 1 && p.units.is_empty();
            return (inline || floating).then_some(Object::Picture);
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
        let (width, height) = match &slots {
            None => (1, 1),
            Some(layout) => match layout.get(row).and_then(|r| r.slots.get(col)) {
                Some(TableSlot::Origin {
                    col_span, row_span, ..
                }) => (*col_span, *row_span),
                _ => continue,
            },
        };
        if width == cell.span
            && height == cell.row_span
            && cell.paragraphs.len() == 1
            && exact(&cell.paragraphs[0], text)
        {
            verified.insert((cell.row, cell.col, width, height), text.clone());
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
        for (span, block) in ledger.spans.iter().zip(&doc.blocks) {
            if !ids.insert(&span.block_id)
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
                    paragraph(p, block, span.elem_range.len() == 1).map(|v| (p.child, v))
                })
                .collect::<Vec<_>>();
            for (_, t) in tables.range(span.elem_range.clone()) {
                if let Some(value) = table(t, block)? {
                    candidates.push((t.child, value));
                }
            }
            if candidates.len() == 1 {
                let (index, value) = candidates.remove(0);
                children.insert(index, value);
            }
        }
        Ok(Self { ledger, children })
    }

    fn bind_owner(&self, owner: &mut Option<StudioWordOwner>, claim: Claim<'_>) {
        let Some(o) = owner.as_mut() else { return };
        let i = o.child_index;
        if self.ledger.zones.prefix_range.contains(&i) {
            o.zone = StudioWordZone::Prefix;
            o.block_id = format!("prefix:{i}");
        } else if self.ledger.zones.suffix_range.contains(&i) {
            o.zone = StudioWordZone::Suffix;
            o.block_id = format!("suffix:{i}");
        } else {
            let span = self.ledger.spans.iter().find(|s| s.elem_range.contains(&i));
            match (span, self.children.get(&i)) {
                (Some(span), Some(kind)) if kind.permits(&claim, o) => {
                    o.zone = StudioWordZone::Editable;
                    o.block_id.clone_from(&span.block_id);
                }
                _ => *owner = None,
            }
        }
    }

    pub(super) fn bind(&self, layout: &mut StudioWordLayout) {
        for page in &mut layout.pages {
            for line in &mut page.lines {
                self.bind_owner(
                    &mut line.range.owner,
                    if line.line_type == 1 {
                        Claim::Table
                    } else if line.line_type == 0 && line.range.positions.is_none() {
                        Claim::Paragraph(line.range.start, line.range.end, &line.range.text)
                    } else {
                        Claim::Uncertain
                    },
                );
            }
            for cell in &mut page.cells {
                self.bind_owner(
                    &mut cell.range.owner,
                    if cell.range.positions.is_none() {
                        Claim::Cell(
                            (cell.row, cell.col, cell.span, cell.row_span),
                            &cell.range.text,
                        )
                    } else {
                        Claim::Uncertain
                    },
                );
            }
            for picture in &mut page.pictures {
                self.bind_owner(&mut picture.owner, Claim::Picture);
            }
        }
    }
}
