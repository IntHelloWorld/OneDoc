//! Each table has its own grid, including any nested table. A row must
//! account for every column by cells or explicitly measured edge gaps.
use super::BAD;
use std::collections::HashSet;

#[derive(Default, PartialEq)]
enum Merge {
    #[default]
    None,
    Start,
    Continue,
}

#[derive(Default)]
pub(super) struct Grid {
    tables: Vec<Table>,
}

#[derive(Default)]
struct Table {
    columns: Vec<u16>,
    width: usize,
    after: usize,
    span: usize,
    merge: Merge,
    previous: HashSet<(usize, usize)>,
    current: HashSet<(usize, usize)>,
}

impl Grid {
    pub(super) fn start(&mut self, name: &str) -> Result<(), String> {
        // A continuation is only a formatted blank. Do not allow a nested
        // table (or a run, range or list) to hide content inside one.
        if self
            .tables
            .last()
            .is_some_and(|t| t.merge == Merge::Continue)
            && matches!(
                name,
                "tbl" | "r" | "bookmarkStart" | "bookmarkEnd" | "numPr"
            )
        {
            return Err(BAD.into());
        }
        if name == "tbl" {
            if self.tables.len() == 2 {
                return Err(BAD.into());
            }
            self.tables.push(Table::default());
        }
        let Some(table) = self.tables.last_mut() else {
            return Ok(());
        };
        match name {
            "gridCol" if table.columns.len() >= 63 => return Err(BAD.into()),
            "gridCol" => table.columns.push(0),
            "tr" if table.columns.is_empty() => return Err(BAD.into()),
            "tr" => {
                table.width = 0;
                table.after = 0;
                std::mem::swap(&mut table.previous, &mut table.current);
                table.current.clear();
            }
            "tc" => {
                table.span = 1;
                table.merge = Merge::None;
            }
            // Word omits w:val for the default continuation.
            "vMerge" => table.merge = Merge::Continue,
            _ => {}
        }
        Ok(())
    }

    pub(super) fn attribute(&mut self, name: &str, key: &str, value: &str) -> Result<(), String> {
        let Some(table) = self.tables.last_mut() else {
            return Ok(());
        };
        match (name, key) {
            ("gridCol", "w:w") => {
                *table.columns.last_mut().ok_or(BAD)? = value.parse().map_err(|_| BAD)?;
            }
            ("gridSpan", "w:val") => table.span = value.parse().map_err(|_| BAD)?,
            ("vMerge", "w:val") if value == "restart" => table.merge = Merge::Start,
            ("gridBefore", "w:val") => table.width = value.parse().map_err(|_| BAD)?,
            ("gridAfter", "w:val") => table.after = value.parse().map_err(|_| BAD)?,
            ("wBefore" | "wAfter", "w:w") => {
                let cols = &table.columns;
                let gap = if name == "wBefore" {
                    cols.get(..table.width)
                } else {
                    cols.get(cols.len().checked_sub(table.after).ok_or(BAD)?..)
                }
                .ok_or(BAD)?;
                // Missing column widths can never prove a measured gap.
                if gap.is_empty()
                    || gap.contains(&0)
                    || gap.iter().map(|&w| u32::from(w)).sum::<u32>()
                        != value.parse::<u32>().map_err(|_| BAD)?
                {
                    return Err(BAD.into());
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn finish(&mut self, name: &str) -> Result<(), String> {
        let Some(table) = self.tables.last_mut() else {
            return Ok(());
        };
        match name {
            "tbl" => {
                self.tables.pop();
            }
            "tr" if table.width + table.after != table.columns.len() => return Err(BAD.into()),
            "tc" => {
                let coverage = (table.width, table.span);
                table.width += table.span;
                if table.width + table.after > table.columns.len()
                    || (table.merge == Merge::Continue && !table.previous.contains(&coverage))
                {
                    return Err(BAD.into());
                }
                if table.merge != Merge::None {
                    table.current.insert(coverage);
                }
                table.merge = Merge::None;
            }
            _ => {}
        }
        Ok(())
    }
}
