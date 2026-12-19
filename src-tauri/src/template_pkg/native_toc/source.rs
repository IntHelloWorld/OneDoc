use super::{
    matches_styles, valid_layout, walk, NativeTocLayout, NativeTocTab, Node, Styles, MAX_LEVELS,
};
use crate::models::NativeTocLevel;
use std::ops::Range;

#[derive(Default)]
struct Row {
    style: Option<String>,
    tabs: Vec<NativeTocTab>,
    separators: usize,
    has_text: bool,
}

#[derive(Default, PartialEq)]
enum Phase {
    #[default]
    Title,
    Instruction,
    Rows,
    Closed,
}

#[derive(Default)]
struct Candidate {
    gallery: bool,
    content_seen: bool,
    unsupported: bool,
    phase: Phase,
    instruction: String,
    nested_fields: usize,
    title_style: Option<String>,
    link_style: Option<String>,
    levels: Vec<NativeTocLevel>,
    row: Row,
}

impl Candidate {
    fn field(&mut self, kind: Option<&str>) {
        match (&self.phase, kind) {
            (Phase::Title, Some("begin")) => self.phase = Phase::Instruction,
            (Phase::Instruction, Some("separate"))
                if self
                    .instruction
                    .split_ascii_whitespace()
                    .next()
                    .is_some_and(|s| s.eq_ignore_ascii_case("TOC")) =>
            {
                self.phase = Phase::Rows;
            }
            (Phase::Rows, Some("begin")) => self.nested_fields += 1,
            (Phase::Rows, Some("separate")) if self.nested_fields > 0 => {}
            (Phase::Rows, Some("end")) if self.nested_fields > 0 => self.nested_fields -= 1,
            (Phase::Rows, Some("end")) => self.phase = Phase::Closed,
            _ => self.unsupported = true,
        }
    }

    fn finish_row(&mut self, styles: &Styles) -> Option<()> {
        let row = std::mem::take(&mut self.row);
        if !row.has_text {
            return Some(());
        }
        let style_id = row.style?;
        if self.phase == Phase::Title {
            if self.title_style.replace(style_id).is_some() {
                return None;
            }
            return Some(());
        }
        let style = styles.get(&style_id)?;
        let level = style.level()?;
        let numbered = match row.separators {
            1 => false,
            2 => true,
            _ => return None,
        };
        let tabs = if row.tabs.is_empty() {
            style.inherited_tabs(styles)?
        } else {
            row.tabs
        };
        let row = NativeTocLevel {
            level,
            numbered,
            style_id,
            tabs,
            spacing: None,
        };
        if let Some(existing) = self
            .levels
            .iter()
            .find(|r| (r.level, r.numbered) == (level, numbered))
        {
            return (existing == &row).then_some(());
        }
        if self.levels.len() == MAX_LEVELS * 2 {
            return None;
        }
        self.levels.push(row);
        Some(())
    }

    fn capture(
        &mut self,
        path: &[String],
        event: Node<'_, '_>,
        styles: &Styles,
    ) -> Result<(), String> {
        if path == ["sdtPr", "docPartObj", "docPartGallery"] {
            if let Node::Open(e) = event {
                if e.attr(b"val")?.as_deref() == Some("Table of Contents") {
                    self.unsupported |= self.gallery;
                    self.gallery = true;
                }
            }
            return Ok(());
        }
        if !self.gallery || self.unsupported || path.first().is_none_or(|s| s != "sdtContent") {
            return Ok(());
        }
        let row = &path[1..];
        match event {
            Node::Open(_) if row.is_empty() => {
                self.unsupported = self.content_seen;
                self.content_seen = true;
            }
            Node::Open(_) if row.len() == 1 && row[0] != "p" => self.unsupported = true,
            Node::Open(e) if row == ["p", "pPr", "pStyle"] => self.row.style = e.attr(b"val")?,
            Node::Open(e) if row == ["p", "pPr", "tabs", "tab"] => e.add_tab(&mut self.row.tabs)?,
            Node::Open(e) if row == ["p", "hyperlink", "r", "rPr", "rStyle"] => {
                if let Some(id) = e.attr(b"val")? {
                    if self
                        .link_style
                        .as_ref()
                        .is_some_and(|previous| previous != &id)
                    {
                        self.unsupported = true;
                    }
                    self.link_style = Some(id);
                }
            }
            Node::Open(e)
                if row == ["p", "r", "fldChar"] || row == ["p", "hyperlink", "r", "fldChar"] =>
            {
                self.field(e.attr(b"fldCharType")?.as_deref());
            }
            Node::Text(t) if row == ["p", "r", "instrText"] && self.phase == Phase::Instruction => {
                if self.instruction.len() + t.len() > 1024 {
                    self.unsupported = true;
                } else {
                    self.instruction
                        .push_str(&t.unescape().map_err(|e| e.to_string())?);
                }
            }
            Node::Open(_) if row == ["p", "r", "tab"] || row == ["p", "hyperlink", "r", "tab"] => {
                self.row.separators += 1;
            }
            Node::Text(_) if row == ["p", "r", "t"] || row == ["p", "hyperlink", "r", "t"] => {
                self.unsupported = !matches!(self.phase, Phase::Title | Phase::Rows);
                self.row.has_text = true;
            }
            Node::Close if row == ["p"] => {
                self.unsupported = self.finish_row(styles).is_none();
            }
            _ => {}
        }
        Ok(())
    }

    fn finish(mut self, styles: &Styles) -> Option<NativeTocLayout> {
        if self.unsupported || self.phase != Phase::Closed {
            return None;
        }
        self.levels.sort_by_key(|r| (r.level, r.numbered));
        let layout = NativeTocLayout {
            title_style: Some(self.title_style?),
            prefix_max_level: None,
            hyperlink_style: self.link_style,
            levels: self.levels,
        };
        (valid_layout(&layout) && matches_styles(&layout, styles)).then_some(layout)
    }
}

pub(super) fn capture(
    xml: &str,
    range: Range<usize>,
    styles: &Styles,
) -> Result<Option<NativeTocLayout>, String> {
    let mut index = 0;
    let mut galleries = 0;
    let mut candidate = Candidate::default();
    let mut layout = None;
    walk(xml, |path, event| {
        if path.len() < 3 || path[..2] != ["document", "body"] {
            return Ok(());
        }
        if path.len() == 3 && matches!(event, Node::Close) {
            if path[2] == "sdt" {
                let control = std::mem::take(&mut candidate);
                if control.gallery {
                    galleries += 1;
                    layout = control.finish(styles);
                }
            }
            index += 1;
        } else if range.contains(&index) && path[2] == "sdt" {
            candidate.capture(&path[3..], event, styles)?;
        }
        Ok(())
    })?;
    if galleries != 1 {
        return Ok(None);
    }
    Ok(layout)
}
