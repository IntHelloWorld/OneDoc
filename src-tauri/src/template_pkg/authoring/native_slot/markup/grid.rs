//! Check complete native table rows. Vertical merges may continue only at
//! exactly the same logical columns in an immediately preceding row.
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
    columns: usize,
    width: usize,
    pub(super) span: usize,
    merge: Merge,
    previous: HashSet<(usize, usize)>,
    current: HashSet<(usize, usize)>,
}

impl Grid {
    pub(super) fn start(&mut self, name: &str) -> Result<(), String> {
        match name {
            "tbl" => *self = Self::default(),
            "gridCol" if self.columns >= 63 => return Err(BAD.into()),
            "gridCol" => self.columns += 1,
            "tr" if self.columns == 0 => return Err(BAD.into()),
            "tr" => {
                self.width = 0;
                std::mem::swap(&mut self.previous, &mut self.current);
                self.current.clear();
            }
            "tc" => {
                self.span = 1;
                self.merge = Merge::None;
            }
            // Never admit hidden content in a continuation cell. Its
            // mandatory blank paragraph may still have mark formatting.
            "r" if self.merge == Merge::Continue => return Err(BAD.into()),
            _ => {}
        }
        Ok(())
    }

    pub(super) fn merge(&mut self, value: &str) {
        self.merge = if value == "restart" {
            Merge::Start
        } else {
            Merge::Continue
        };
    }

    pub(super) fn finish(&mut self, name: &str) -> Result<(), String> {
        match name {
            "tr" if self.width != self.columns => return Err(BAD.into()),
            "tc" => {
                let coverage = (self.width, self.span);
                self.width += self.span;
                if self.width > self.columns
                    || (self.merge == Merge::Continue && !self.previous.contains(&coverage))
                {
                    return Err(BAD.into());
                }
                if self.merge != Merge::None {
                    self.current.insert(coverage);
                }
                self.merge = Merge::None;
            }
            _ => {}
        }
        Ok(())
    }
}
