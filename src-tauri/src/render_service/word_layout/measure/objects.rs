use super::super::source::Table;
use super::{measure_positions, DispObj, Segment, MAIN_STORY};
use crate::models::{
    StudioWordBox, StudioWordCell, StudioWordMapPage, StudioWordPicture,
    StudioWordPictureKind as Kind,
};
use std::collections::BTreeMap;
use std::ops::Range;

struct Origin {
    index: usize,
    page: usize,
    range: DispObj,
    cp: Range<i32>,
}

/// At most one checked table (up to MAX_OBJECTS cells). Reuse only the
/// numeric spans and widths of off-page cells. Always read visible cells.
#[derive(Default)]
pub(super) struct LastGrid {
    number: usize,
    cells: Vec<(Range<i32>, f64)>,
}

impl LastGrid {
    pub(super) fn cells(
        &mut self,
        doc: &DispObj,
        table: &Table,
        number: usize,
        range: &DispObj,
        pages: &mut [StudioWordMapPage],
        remaining_marks: &mut usize,
    ) -> Result<(), String> {
        let measured = range.object("Cells")?;
        if measured.count()? != table.cells.len() {
            return Ok(());
        }
        // A vertical continuation has no independent COM Cell. First associate
        // each visible origin with exactly one measured line using CP containment.
        let mut rows = BTreeMap::new();
        let mut origins = Vec::new();
        let mut width_errors = vec![0.; table.rows];
        let hit = self.number == number && self.cells.len() == table.cells.len();
        let mut checked = Vec::new();
        for (index, source) in table.cells.iter().enumerate() {
            let mut fresh = None;
            let (cp, width) = if hit {
                self.cells[index].clone()
            } else {
                let cell = measured.item(index + 1)?;
                let range = cell.object("Range")?;
                let cp = range.cp()?;
                let width = cell.points("Width")?;
                fresh = Some((cell, range));
                checked.push((cp.clone(), width));
                (cp, width)
            };
            let (Some(row), Some(col)) = (source.row.checked_sub(1), source.col.checked_sub(1))
            else {
                return Ok(());
            };
            let Some(grid) = table.grid.get(col..col + source.span) else {
                return Ok(());
            };
            let Some(errors) = width_errors.get_mut(row..row + source.row_span) else {
                return Ok(());
            };
            if !super::super::grid::within_tolerance(errors, width, grid.iter().sum()) {
                return Ok(());
            }
            let mut matches = pages
                .iter()
                .enumerate()
                .flat_map(|(p, page)| {
                    page.lines
                        .iter()
                        .enumerate()
                        .map(move |(l, line)| (p, l, line))
                })
                .filter(|(_, _, line)| {
                    line.line_type == 1
                        && line.range.story == MAIN_STORY
                        && line
                            .range
                            .owner
                            .as_ref()
                            .is_some_and(|o| o.child_index == table.child)
                        && line.range.start <= cp.start
                        && cp.end <= line.range.end
                });
            let Some((page, line, _)) = matches.next() else {
                continue;
            };
            let (cell, range) = match fresh {
                Some(current) => current,
                None => {
                    let cell = measured.item(index + 1)?;
                    let range = cell.object("Range")?;
                    if range.cp()? != cp || cell.points("Width")? != width {
                        return Err("当前 Word 单元格与分页不符，请重新排版".into());
                    }
                    (cell, range)
                }
            };
            if matches.next().is_some() || cell.number("RowIndex")? != source.row as i32 {
                return Ok(());
            }
            if rows
                .insert(source.row, (page, line))
                .is_some_and(|previous| previous != (page, line))
            {
                return Ok(());
            }
            if cp.end <= cp.start
                || doc.range(cp.start, cp.start)?.info(3)? != f64::from(pages[page].page_number)
                || doc.range(cp.end - 1, cp.end - 1)?.info(3)? != f64::from(pages[page].page_number)
            {
                continue;
            }
            origins.push(Origin {
                index,
                page,
                range,
                cp,
            });
        }
        if !hit {
            self.number = number;
            self.cells = checked;
        }
        for Origin {
            index,
            page,
            range,
            cp,
        } in origins
        {
            let cell = &table.cells[index];
            let (_, first) = rows[&cell.row];
            let last_row = cell.row + cell.row_span - 1;
            let Some(&(last_page, last)) = rows.get(&last_row) else {
                continue;
            };
            if page != last_page || last < first {
                continue;
            }
            let lines = &pages[page].lines;
            let top = &lines[first];
            let bottom = &lines[last];
            if top.rectangle != bottom.rectangle || (top.bounds.x - bottom.bounds.x).abs() > 0.2 {
                continue;
            }
            let mut end = bottom.bounds.y + bottom.bounds.height;
            if let Some(&(next_page, next)) = rows.get(&(last_row + 1)) {
                if page == next_page && lines[next].rectangle == bottom.rectangle {
                    end = lines[next].bounds.y;
                }
            }
            let left = cell.col - 1;
            let bounds = StudioWordBox {
                x: top.bounds.x + table.grid[..left].iter().sum::<f64>(),
                y: top.bounds.y,
                width: table.grid[left..left + cell.span].iter().sum(),
                height: end - top.bounds.y,
            };
            if bounds.height <= 0.0 {
                continue;
            }
            let mut range = range.measured_range_at(cp)?;
            if range.story != MAIN_STORY {
                continue;
            }
            range.positions = measure_positions(doc, &range, true)?;
            if range
                .positions
                .as_ref()
                .is_some_and(|m| m.iter().all(|&p| p < 0))
            {
                continue;
            }
            range.owner = cell.owner(
                table.child,
                range.start,
                range.end,
                &range.text,
                range.positions.as_deref(),
            );
            let Some(owner) = &mut range.owner else {
                continue;
            };
            owner.unit = Some(table.unit());
            *remaining_marks = remaining_marks
                .checked_sub(owner.marks.len())
                .ok_or(super::TOO_LARGE)?;
            pages[page].cells.push(StudioWordCell {
                bounds,
                range,
                table: number,
                cell: index + 1,
                row: cell.row,
                col: cell.col,
                span: cell.span,
                row_span: cell.row_span,
            });
        }
        Ok(())
    }
}

pub(super) fn pictures(
    doc: &DispObj,
    segment: &Segment<'_>,
    pages: &mut [StudioWordMapPage],
    remaining_marks: &mut usize,
) -> Result<(), String> {
    for page in pages.iter_mut() {
        for line in page
            .lines
            .iter()
            .filter(|line| line.line_type == 0 && line.range.story == MAIN_STORY)
        {
            let Some(owner) = line.range.owner.as_ref() else {
                continue;
            };
            let Ok(index) = segment
                .paragraphs
                .binary_search_by_key(&owner.child_index, |p| p.child)
            else {
                continue;
            };
            let p = &segment.paragraphs[index];
            if p.floating.is_empty() {
                continue;
            }
            *remaining_marks = remaining_marks
                .checked_sub(owner.marks.len().saturating_mul(p.floating.len()))
                .ok_or(super::TOO_LARGE)?;
            page.pictures.extend(p.anchored_pictures(line));
        }
    }
    if !segment.paragraphs.iter().any(|p| p.inline > 0) {
        return Ok(());
    }
    let shapes = doc.object("InlineShapes")?;
    for i in 1..=shapes.count()? {
        let shape = shapes.item(i)?;
        let anchor = shape.object("Range")?;
        let start = anchor.number("Start")?;
        if !segment.cp.contains(&start) || anchor.number("StoryType")? != MAIN_STORY {
            continue;
        }
        let at = doc.range(start, start)?;
        let page_number = at.info(3)?;
        let Some(page) = pages
            .iter_mut()
            .find(|p| f64::from(p.page_number) == page_number)
        else {
            continue;
        };
        let mut matches = page.lines.iter().filter(|l| {
            l.line_type == 0
                && l.range.story == MAIN_STORY
                && l.range.start <= start
                && start < l.range.end
        });
        let Some(line) = matches.next() else { continue };
        let Some(owner) = line.range.owner.as_ref() else {
            continue;
        };
        if matches.next().is_some() {
            continue;
        }
        let Some(src) = segment
            .paragraphs
            .iter()
            .find(|p| p.child == owner.child_index && !p.opaque)
        else {
            continue;
        };
        let width = shape.points("Width")?;
        let height = shape.points("Height")?;
        if !(0.0..=100_000.).contains(&width) || !(0.0..=100_000.).contains(&height) {
            continue;
        }
        if src.inline != 1
            || src.units != [b'/' as u16]
            || start != owner.paragraph_start
            || shape.number("Type")? != 3
        {
            continue;
        }
        let (x, centered) = match src.inline_position(line.bounds.x, line.bounds.width, width) {
            Some(position) => position,
            None => (at.info(5)?, false),
        };
        let y = at.info(6)?;
        if x.abs() > 100_000. || y.abs() > 100_000. {
            continue;
        }
        *remaining_marks = remaining_marks
            .checked_sub(owner.marks.len())
            .ok_or(super::TOO_LARGE)?;
        page.pictures.push(StudioWordPicture {
            bounds: StudioWordBox {
                x,
                y,
                width,
                height,
            },
            story: MAIN_STORY,
            start,
            end: start + 1,
            owner: Some(owner.clone()),
            kind: Kind::Inline,
            centered,
        });
    }
    Ok(())
}
