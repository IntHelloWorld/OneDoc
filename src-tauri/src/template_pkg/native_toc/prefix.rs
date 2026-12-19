//! Only a complete outer field whose every paragraph is accounted for can
//! become a prefix insertion point. Cached labels live in the inspection
//! report only. The detached layout carries no labels or bookmark names.
use super::{
    matches_styles, read_styles, valid_layout, walk, NativeTocLayout, NativeTocTab, Node, Styles,
    PREFIX_TOC_ANCHOR,
};
use crate::models::{NativeTocLevel, NativeTocSpacing};
use crate::template_pkg::body_regions::BodyChildInfo;
use crate::template_pkg::body_structure_diag::scan_complex_fields_and_tocs;
use std::ops::Range;

const UNSUPPORTED: &str = "无法完整验证前置跨段目录，请检查目录域结构、开关、书签和样式";
const MAX_ROWS: usize = 4096;

#[derive(Debug)]
pub(in crate::template_pkg) struct PrefixToc {
    pub range: Range<usize>,
    pub rows: Vec<PrefixRow>,
    pub layout: NativeTocLayout,
}

#[derive(Debug)]
pub(in crate::template_pkg) struct PrefixRow {
    pub child_idx: usize,
    pub anchor: String,
    pub has_page_ref: bool,
    pub title: String,
    pub level: u8,
}

fn candidate(
    infos: &[BodyChildInfo],
    doc: &str,
    styles: Option<&str>,
    selection: Option<(usize, &[bool])>,
) -> Result<Option<PrefixToc>, String> {
    if !doc.contains("instrText") {
        return Ok(None);
    }
    let scan = scan_complex_fields_and_tocs(infos);
    let mut spans = scan
        .toc_spans
        .into_iter()
        .map(|r| r.start_child_idx..r.end_child_idx_exclusive)
        .filter(|r| r.len() > 1);
    let Some(range) = spans.next() else {
        return Ok(None);
    };
    if let Some((slot_start, excluded)) = selection {
        let kept =
            |r: &Range<usize>| r.start < slot_start && excluded[r.clone()].iter().any(|b| !b);
        if !kept(&range) {
            return if spans.any(|r| kept(&r)) {
                Err(UNSUPPORTED.into())
            } else {
                Ok(None)
            };
        }
        if range.end > slot_start || excluded[range.clone()].iter().any(|b| *b) {
            return Err("正文或排除选区切断了跨段落复杂域，请完整保留或移除目录".into());
        }
    }
    let result = if spans.next().is_some()
        || scan.fld_depth_at_cut[range.start] != 0
        || scan.fld_depth_at_cut[range.end] != 0
    {
        None
    } else {
        capture(infos, doc, styles, range)?
    };
    if selection.is_some() && result.is_none() {
        return Err(UNSUPPORTED.into());
    }
    Ok(result)
}

pub(in crate::template_pkg) fn inspect_prefix(
    infos: &[BodyChildInfo],
    doc: &str,
    styles: Option<&str>,
) -> Result<Option<PrefixToc>, String> {
    candidate(infos, doc, styles, None)
}

/// Change the serialized fragments without changing any source ordinal,
/// section metadata, field marker or bookmark used by boundary validation.
pub(in crate::template_pkg) fn replace_prefix(
    infos: &mut [BodyChildInfo],
    doc: &str,
    styles: Option<&str>,
    slot_start: usize,
    excluded: &[bool],
) -> Result<Option<NativeTocLayout>, String> {
    let Some(result) = candidate(infos, doc, styles, Some((slot_start, excluded)))? else {
        return Ok(None);
    };
    let entries = &mut infos[result.range];
    entries[0].raw_xml = PREFIX_TOC_ANCHOR.into();
    for info in &mut entries[1..] {
        info.raw_xml.clear();
    }
    Ok(Some(result.layout))
}

#[derive(Debug, PartialEq)]
enum Token {
    Begin,
    Code(String),
    Separate,
    Text(String),
    Tab,
    End,
}

#[derive(Default)]
struct Paragraph {
    tokens: Vec<Token>,
    style: Option<String>,
    tabs: Vec<NativeTocTab>,
    spacing: Option<NativeTocSpacing>,
    run_style: Option<String>,
    title_style: Option<String>,
}

fn toc_depth(code: &str) -> Option<u8> {
    let mut tokens = code.split_ascii_whitespace();
    if !tokens.next()?.eq_ignore_ascii_case("TOC") {
        return None;
    }
    let mut depth = None;
    let mut flags = std::collections::HashSet::new();
    while let Some(token) = tokens.next() {
        let key = token.to_ascii_lowercase();
        if !flags.insert(key.clone()) {
            return None;
        }
        match key.as_str() {
            "\\o" => {
                let digits = tokens.next()?.strip_prefix("\"1-")?.strip_suffix('"')?;
                if !matches!(digits.as_bytes(), [b'1'..=b'4']) {
                    return None;
                }
                depth = digits.parse().ok();
            }
            "\\h" | "\\z" | "\\u" => {}
            _ => return None,
        }
    }
    flags.contains("\\h").then_some(depth)?
}

fn target(code: &str, page: bool) -> Option<&str> {
    let parts: Vec<_> = code.split_ascii_whitespace().collect();
    let raw = match parts.as_slice() {
        [cmd, sw, name]
            if !page && cmd.eq_ignore_ascii_case("HYPERLINK") && sw.eq_ignore_ascii_case("\\l") =>
        {
            *name
        }
        [cmd, name, sw]
            if page && cmd.eq_ignore_ascii_case("PAGEREF") && sw.eq_ignore_ascii_case("\\h") =>
        {
            *name
        }
        [cmd, name] if page && cmd.eq_ignore_ascii_case("PAGEREF") => *name,
        _ => return None,
    };
    let name = if raw.starts_with('"') {
        raw.strip_prefix('"')?.strip_suffix('"')?
    } else {
        raw
    };
    (name.len() <= 40 && !name.is_empty() && name.chars().all(|c| c == '_' || c.is_alphanumeric()))
        .then_some(name)
}

impl Paragraph {
    fn text(&mut self, instr: bool, value: &str) -> Option<()> {
        let append = matches!(
            (self.tokens.last(), instr),
            (Some(Token::Code(_)), true) | (Some(Token::Text(_)), false)
        );
        if !append {
            if instr {
                self.tokens.push(Token::Code(String::new()));
            } else {
                if !self.tokens.contains(&Token::Tab) {
                    self.title_style = self.run_style.clone();
                }
                self.tokens.push(Token::Text(String::new()));
            }
        }
        match self.tokens.last_mut()? {
            Token::Code(s) if s.len() + value.len() <= 1024 => s.push_str(value),
            Token::Text(s) if s.len() + value.len() <= 4096 => s.push_str(value),
            _ => return None,
        }
        Some(())
    }

    fn row(self, child_idx: usize, field: &mut Field, styles: &Styles) -> Option<()> {
        use Token::*;
        let mut tokens = self.tokens.as_slice();
        if child_idx == field.range.start {
            let [Begin, Code(code), Separate, rest @ ..] = tokens else {
                return None;
            };
            field.max_level = toc_depth(code)?;
            tokens = rest;
        }
        if child_idx + 1 == field.range.end {
            tokens = tokens.strip_suffix(&[End])?;
            if tokens.is_empty() {
                return Some(());
            }
        }
        let [Begin, Code(link), Separate, Text(first), Tab, rest @ .., End] = tokens else {
            return None;
        };
        let anchor = target(link, false)?;
        let (title, numbered, page) = match rest {
            [Text(label), Tab, tail @ ..] if !first.trim().is_empty() => (label, true, tail),
            _ => (first, false, rest),
        };
        let (has_page_ref, cached) = match page {
            [Begin, Code(code), Separate, Text(value), End] if target(code, true)? == anchor => {
                (true, value)
            }
            [Text(value)] => (false, value),
            _ => return None,
        };
        if title.trim().is_empty()
            || cached.trim().is_empty()
            || !cached
                .trim()
                .chars()
                .all(|c| c.is_ascii_digit() || "ivxlcdmIVXLCDM".contains(c))
        {
            return None;
        }
        let style_id = self.style?;
        let style = styles.get(&style_id)?;
        let level = style.level()?;
        if level > field.max_level {
            return None;
        }
        let tabs = if self.tabs.is_empty() {
            style.inherited_tabs(styles)?
        } else {
            self.tabs
        };
        let layout = NativeTocLevel {
            style_id,
            level,
            numbered,
            tabs,
            spacing: self.spacing,
        };
        if let Some(prev) = field
            .levels
            .iter()
            .find(|r| (r.level, r.numbered) == (level, numbered))
        {
            if prev != &layout {
                return None;
            }
        } else {
            field.levels.push(layout);
        }
        if field.rows.is_empty() {
            field.hyperlink_style = self.title_style;
        } else if field.hyperlink_style != self.title_style {
            field.hyperlink_style = None;
        }
        field.rows.push(PrefixRow {
            child_idx,
            anchor: anchor.to_string(),
            title: title.trim().to_string(),
            level,
            has_page_ref,
        });
        Some(())
    }
}

#[derive(Default)]
struct Field {
    range: Range<usize>,
    max_level: u8,
    rows: Vec<PrefixRow>,
    levels: Vec<NativeTocLevel>,
    hyperlink_style: Option<String>,
    comment: Option<String>,
    comment_end: bool,
    comment_ref: bool,
}

fn capture(
    infos: &[BodyChildInfo],
    doc: &str,
    styles: Option<&str>,
    range: Range<usize>,
) -> Result<Option<PrefixToc>, String> {
    let Some(styles) = styles else {
        return Ok(None);
    };
    if range.len() > MAX_ROWS + 1
        || infos[range.clone()].iter().any(|p| {
            p.local_root != "p"
                || !p.inline_sect_prs.is_empty()
                || !p.bookmark_starts.is_empty()
                || !p.bookmark_ends.is_empty()
                || p.raw_xml.contains("<!")
                || p.raw_xml.contains("<?")
        })
    {
        return Ok(None);
    }
    let styles = read_styles(styles)?;
    let mut field = Field {
        range,
        ..Default::default()
    };
    let mut index = 0;
    let mut row = Paragraph::default();
    let mut invalid = false;
    walk(doc, |path, node| {
        if path.len() < 3 || path[..2] != ["document", "body"] {
            return Ok(());
        }
        let finish = path.len() == 3 && matches!(node, Node::Close);
        if field.range.contains(&index) && !invalid {
            if finish {
                invalid = std::mem::take(&mut row)
                    .row(index, &mut field, &styles)
                    .is_none();
            } else {
                invalid = !field.accept(index, &mut row, &path[2..], node, &styles)?;
            }
        }
        if finish {
            index += 1;
        }
        Ok(())
    })?;
    if invalid
        || index < field.range.end
        || field.rows.is_empty()
        || field.rows.len() > MAX_ROWS
        || field.comment.is_some() != field.comment_ref
    {
        return Ok(None);
    }
    field.levels.sort_by_key(|l| (l.level, l.numbered));
    let layout = NativeTocLayout {
        title_style: None,
        prefix_max_level: Some(field.max_level),
        hyperlink_style: field.hyperlink_style,
        levels: field.levels,
    };
    if !valid_layout(&layout) || !matches_styles(&layout, &styles) {
        return Ok(None);
    }
    Ok(Some(PrefixToc {
        range: field.range,
        layout,
        rows: field.rows,
    }))
}

impl Field {
    fn accept(
        &mut self,
        index: usize,
        row: &mut Paragraph,
        path: &[String],
        node: Node<'_, '_>,
        styles: &Styles,
    ) -> Result<bool, String> {
        if row.tokens.len() > 32 || path.first().is_none_or(|p| p != "p") {
            return Ok(false);
        }
        let Node::Open(el) = node else {
            if let Node::Text(t) = node {
                let value = t.unescape().map_err(|e| e.to_string())?;
                if path == ["p", "r", "t"] || path == ["p", "r", "instrText"] {
                    return Ok(row.text(path[2] == "instrText", &value).is_some());
                }
                return Ok(value.trim().is_empty());
            }
            return Ok(true);
        };
        if path == ["p", "r"] {
            row.run_style = None;
        } else if path == ["p", "r", "fldChar"] {
            row.tokens.push(match el.attr(b"fldCharType")?.as_deref() {
                Some("begin") => Token::Begin,
                Some("separate") => Token::Separate,
                Some("end") => Token::End,
                _ => return Ok(false),
            });
        } else if path == ["p", "r", "tab"] {
            row.tokens.push(Token::Tab);
        } else if path == ["p", "pPr", "pStyle"] {
            let Some(id) = el.attr(b"val")? else {
                return Ok(false);
            };
            if row.style.replace(id).is_some() {
                return Ok(false);
            }
        } else if path == ["p", "pPr", "tabs", "tab"] {
            el.add_tab(&mut row.tabs)?;
        } else if path == ["p", "pPr", "spacing"] {
            let Some(line) = el.attr(b"line")?.and_then(|v| v.parse().ok()) else {
                return Ok(false);
            };
            if row.spacing.is_some() || el.attr(b"lineRule")?.is_some_and(|s| s != "auto") {
                return Ok(false);
            }
            let parse = |v: Option<String>| v.map(|s| s.parse::<u16>()).transpose();
            let (Ok(before), Ok(after)) = (parse(el.attr(b"before")?), parse(el.attr(b"after")?))
            else {
                return Ok(false);
            };
            row.spacing = Some(NativeTocSpacing {
                line,
                before,
                after,
            });
        } else if path == ["p", "r", "rPr", "rStyle"] {
            let Some(id) = el.attr(b"val")? else {
                return Ok(false);
            };
            if styles.get(&id).is_none_or(|s| s.kind != "character")
                || row.run_style.replace(id).is_some()
            {
                return Ok(false);
            }
        } else if path == ["p", "commentRangeStart"] {
            let Some(id) = el.attr(b"id")?.filter(|v| v.parse::<u32>().is_ok()) else {
                return Ok(false);
            };
            return Ok(index == self.range.start
                && row.tokens.is_empty()
                && self.comment.replace(id).is_none());
        } else if path == ["p", "commentRangeEnd"] || path == ["p", "r", "commentReference"] {
            if index + 1 != self.range.end
                || self.comment.is_none()
                || self.comment != el.attr(b"id")?
                || !matches!(row.tokens.last(), Some(Token::End))
            {
                return Ok(false);
            }
            if path.len() == 2 {
                return Ok(!std::mem::replace(&mut self.comment_end, true));
            }
            return Ok(self.comment_end && !std::mem::replace(&mut self.comment_ref, true));
        } else if !allowed_format(path) {
            return Ok(false);
        }
        Ok(true)
    }
}

fn allowed_format(path: &[String]) -> bool {
    path == ["p"]
        || path == ["p", "pPr"]
        || path == ["p", "pPr", "tabs"]
        || path == ["p", "pPr", "ind"]
        || path == ["p", "pPr", "jc"]
        || path == ["p", "r", "t"]
        || path == ["p", "r", "instrText"]
        || path == ["p", "pPr", "rPr"]
        || path == ["p", "r", "rPr"]
        || (path.len() == 4
            && matches!(path[1].as_str(), "r" | "pPr")
            && path[2] == "rPr"
            && matches!(
                path[3].as_str(),
                "b" | "bCs"
                    | "i"
                    | "iCs"
                    | "color"
                    | "lang"
                    | "rFonts"
                    | "caps"
                    | "smallCaps"
                    | "sz"
                    | "szCs"
                    | "u"
                    | "noProof"
            ))
}
