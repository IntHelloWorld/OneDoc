//! Temporary, source-only comparison for the Studio range picker.
//! Never use a cached row to select a destination in an exported document.
use super::{normalize_ws, truncate_chars, BodyChildInfo, ChildMeta};
use crate::models::DocxTocNotice;
use crate::template_pkg::native_toc::PrefixToc;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Default)]
struct ParagraphStyle {
    base: Option<String>,
    outline: Option<u8>,
    hidden: bool,
}

fn attribute(e: &BytesStart<'_>, key: &str) -> Result<Option<String>, String> {
    e.try_get_attribute(key)
        .map_err(|e| e.to_string())?
        .map(|a| {
            a.unescape_value()
                .map(|s| s.into_owned())
                .map_err(|e| e.to_string())
        })
        .transpose()
}

fn styles(xml: &str) -> Result<HashMap<String, ParagraphStyle>, String> {
    let mut reader = Reader::from_str(xml);
    let mut result = HashMap::new();
    let mut current: Option<(String, ParagraphStyle)> = None;
    let mut depth = 0usize;
    let mut properties = false;
    loop {
        let event = reader.read_event().map_err(|e| e.to_string())?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let open = matches!(event, Event::Start(_));
                let local = tag.local_name();
                if depth == 1
                    && open
                    && local.as_ref() == b"style"
                    && attribute(tag, "w:type")?.as_deref() == Some("paragraph")
                {
                    current =
                        attribute(tag, "w:styleId")?.map(|id| (id, ParagraphStyle::default()));
                } else if let Some((_, style)) = current.as_mut() {
                    match (depth, local.as_ref()) {
                        (2, b"basedOn") => style.base = attribute(tag, "w:val")?,
                        (2, b"pPr") => properties = open,
                        (3, b"outlineLvl") if properties => {
                            style.outline = attribute(tag, "w:val")?.and_then(|s| s.parse().ok());
                        }
                        (_, b"vanish" | b"webHidden" | b"specVanish") => {
                            style.hidden |= !matches!(
                                attribute(tag, "w:val")?.as_deref(),
                                Some("0" | "false" | "off")
                            );
                        }
                        _ => {}
                    }
                }
                depth += usize::from(open);
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or("段落样式结构无效")?;
                if depth == 2 {
                    properties = false;
                }
                if depth == 1 {
                    if let Some((id, style)) = current.take() {
                        if result.insert(id, style).is_some() {
                            return Err("目录引用了重复的段落样式标识".into());
                        }
                    }
                }
            }
            Event::Eof => return Ok(result),
            _ => {}
        }
    }
}

fn outline_level(meta: &ChildMeta, styles: &HashMap<String, ParagraphStyle>) -> Option<u8> {
    if meta.local != "p" || meta.text.is_empty() || meta.contains_toc {
        return None;
    }
    let mut level = meta.direct_outline;
    let mut id = meta.paragraph_style.as_deref();
    for _ in 0..64 {
        let Some(name) = id else {
            return match level {
                Some(n @ 0..=8) => Some(n + 1),
                Some(_) => None,
                None => meta.heading_level,
            };
        };
        let style = styles.get(name)?;
        if style.hidden {
            return None;
        }
        level = level.or(style.outline);
        id = style.base.as_deref();
    }
    None
}

#[derive(Clone, Copy)]
struct Destination<'a> {
    child_idx: usize,
    level: u8,
    text: &'a str,
}

struct Cached<'a> {
    child_idx: usize,
    title: &'a str,
    level: u8,
    anchor: &'a str,
    has_page_ref: bool,
}

// Bookmark identity is authoritative. Titles can repeat. Missing targets
// stay unresolved even when a paragraph with identical text exists.
fn compare<'a>(
    rows: impl Iterator<Item = Cached<'a>>,
    bookmarks: &HashMap<String, Option<usize>>,
    headings: &BTreeMap<usize, Destination<'_>>,
) -> Vec<String> {
    let mut changes = Vec::new();
    let mut used = HashSet::new();
    let mut previous = None;
    for (i, row) in rows.enumerate() {
        let name = row.anchor.to_ascii_lowercase();
        let mut issues = Vec::new();
        match bookmarks.get(&name) {
            Some(Some(idx)) => match headings.get(idx) {
                None => issues.push("目标已不在当前大纲中".to_string()),
                Some(dest) => {
                    if !used.insert(dest.child_idx) {
                        issues.push("重复引用同一标题".into());
                    }
                    if previous.is_some_and(|p| p > dest.child_idx) {
                        issues.push("正文顺序已变化".into());
                    }
                    previous = Some(dest.child_idx);
                    if normalize_ws(row.title) != normalize_ws(dest.text) {
                        issues.push(format!(
                            "正文第 {} 块的标题已更改为「{}」",
                            dest.child_idx + 1,
                            truncate_chars(&normalize_ws(dest.text), 56)
                        ));
                    }
                    if row.level != dest.level {
                        issues.push(format!("层级由 H{} 改为 H{}", row.level, dest.level));
                    }
                }
            },
            Some(None) => issues.push("书签重名或范围不完整，无法唯一定位".into()),
            None => issues.push("找不到原书签".into()),
        }
        if !row.has_page_ref {
            issues.push("原页码为静态文字".into());
        }
        if !issues.is_empty() {
            changes.push(format!(
                "第 {} 条「{}」（原稿第 {} 块），{}",
                i + 1,
                truncate_chars(&normalize_ws(row.title), 56),
                row.child_idx + 1,
                issues.join("，")
            ));
        }
    }
    for (idx, heading) in headings {
        if !used.contains(idx) {
            changes.push(format!(
                "正文第 {} 块的 H{} 标题「{}」没有对应的有效旧条目",
                idx + 1,
                heading.level,
                truncate_chars(&normalize_ws(heading.text), 56)
            ));
        }
    }
    changes
}

// Word may start a heading bookmark on a preceding empty section or
// page-break paragraph. Follow the bookmark span only when it encloses a
// single heading and no other text. Never search beyond its matching end.
fn span_target(
    start: usize,
    end: Option<usize>,
    headings: &BTreeMap<usize, Destination<'_>>,
    nonempty: &std::collections::BTreeSet<usize>,
) -> Option<usize> {
    let last = end.filter(|&i| i >= start)?;
    let mut content = nonempty.range(start..=last);
    match content.next() {
        Some(&i) if headings.contains_key(&i) && content.next().is_none() => Some(i),
        _ => Some(start),
    }
}

pub(super) fn describe(
    notices: &mut [DocxTocNotice],
    prefix: &PrefixToc,
    infos: &[BodyChildInfo],
    metas: &[ChildMeta],
    styles_xml: &str,
) -> Result<(), String> {
    let Some(notice) = notices.iter_mut().find(|n| {
        n.range.start_child_idx == prefix.range.start
            && n.range.end_child_idx_exclusive == prefix.range.end
    }) else {
        return Ok(());
    };
    let Some(max_level) = prefix.layout.prefix_max_level else {
        return Err("缺少原生目录的层级".into());
    };
    let styles = styles(styles_xml)?;
    let mut bookmarks = HashMap::new();
    let mut starts = HashSet::new();
    let mut invalid_ids = HashSet::new();
    let mut ends = HashMap::new();
    let mut nonempty = std::collections::BTreeSet::new();
    let mut headings = BTreeMap::new();
    for (idx, (info, meta)) in infos.iter().zip(metas).enumerate() {
        if prefix.range.contains(&idx) {
            continue;
        }
        if !meta.text.is_empty() || meta.local != "p" {
            nonempty.insert(idx);
        }
        for (id, _) in &info.bookmark_starts {
            if !starts.insert(id) {
                invalid_ids.insert(id);
            }
        }
        for id in &info.bookmark_ends {
            ends.entry(id)
                .and_modify(|end| *end = None)
                .or_insert(Some(idx));
        }
        if let Some(level) = outline_level(meta, &styles).filter(|level| *level <= max_level) {
            headings.insert(
                idx,
                Destination {
                    child_idx: idx,
                    level,
                    text: &meta.text,
                },
            );
        }
    }
    for (idx, info) in infos.iter().enumerate() {
        if prefix.range.contains(&idx) {
            continue;
        }
        for (id, name) in &info.bookmark_starts {
            let end = ends
                .get(id)
                .copied()
                .flatten()
                .filter(|_| !invalid_ids.contains(id));
            let target = span_target(idx, end, &headings, &nonempty);
            bookmarks
                .entry(name.to_ascii_lowercase())
                .and_modify(|position| *position = None)
                .or_insert(target);
        }
    }
    let rows = prefix.rows.iter().map(|r| Cached {
        child_idx: r.child_idx,
        title: &r.title,
        level: r.level,
        anchor: &r.anchor,
        has_page_ref: r.has_page_ref,
    });
    notice.default_action = Some("rebuildPrefix".into());
    notice.changes = Some(compare(rows, &bookmarks, &headings));
    Ok(())
}

#[cfg(test)]
mod tests;
