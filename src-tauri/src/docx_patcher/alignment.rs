use crate::common::text::runs_plain_text;
use crate::models::{DocBlock, HeadingNumbering, TextRun};
use crate::numbering::{resolve_heading_display_text_for_export, ComputedHeadingDisplay};
use std::collections::{BTreeMap, HashMap, HashSet};
#[derive(Debug, Clone)]
pub(super) struct BlockSummary {
    pub(super) id: String,
    pub(super) kind: String,
    pub(super) level: u8,
    pub(super) text: String,
    pub(super) display_text: String,
    pub(super) has_caption: bool,
}

pub(super) fn summarize_block(
    block: &DocBlock,
    numbering: &HeadingNumbering,
    heading_display: Option<&BTreeMap<String, ComputedHeadingDisplay>>,
) -> BlockSummary {
    match block {
        DocBlock::Title { id, text } => BlockSummary {
            id: id.clone(),
            kind: "title".to_string(),
            level: 1,
            text: text.clone(),
            display_text: text.clone(),
            has_caption: false,
        },
        DocBlock::Subtitle { id, text } => BlockSummary {
            id: id.clone(),
            kind: "subtitle".to_string(),
            level: 1,
            text: text.clone(),
            display_text: text.clone(),
            has_caption: false,
        },
        DocBlock::Heading {
            id,
            level,
            text,
            num_prefix,
            ..
        } => {
            let lvl = (*level).clamp(1, 4);
            let display_text = resolve_heading_display_text_for_export(
                id,
                lvl,
                text,
                num_prefix.as_deref(),
                numbering,
                heading_display,
            );
            let clean_text = heading_display
                .and_then(|map| map.get(id))
                .map(|entry| entry.text.clone())
                .unwrap_or_else(|| text.clone());
            BlockSummary {
                id: id.clone(),
                kind: "heading".to_string(),
                level: *level,
                text: clean_text,
                display_text,
                has_caption: false,
            }
        }
        DocBlock::Paragraph { id, runs, .. } => {
            let text = runs_plain_text(runs);
            BlockSummary {
                id: id.clone(),
                kind: "paragraph".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                has_caption: false,
            }
        }
        DocBlock::Quote {
            id, title, text, ..
        } => {
            let trimmed_title = title.as_deref().map(str::trim).unwrap_or("");
            let combined = if trimmed_title.is_empty() {
                text.clone()
            } else {
                format!("{trimmed_title}\n{text}")
            };
            BlockSummary {
                id: id.clone(),
                kind: "quote".to_string(),
                level: 1,
                display_text: combined.clone(),
                text: combined,
                has_caption: false,
            }
        }
        DocBlock::CodeBlock { id, code, .. } => BlockSummary {
            id: id.clone(),
            kind: "code_block".to_string(),
            level: 1,
            text: code.clone(),
            display_text: code.clone(),
            has_caption: false,
        },
        DocBlock::List { id, items, .. } => {
            let list_items: Vec<String> = items.iter().map(|it| runs_plain_text(it)).collect();
            let text = list_items.join("\n");
            BlockSummary {
                id: id.clone(),
                kind: "list".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                has_caption: false,
            }
        }
        DocBlock::Table {
            id,
            caption,
            headers,
            rows,
            ..
        } => {
            let has_caption = caption.as_deref().is_some_and(|s| !s.trim().is_empty());
            let mut all_rows: Vec<&[String]> = Vec::new();
            if !headers.is_empty() {
                all_rows.push(headers.as_slice());
            }
            for r in rows {
                all_rows.push(r.as_slice());
            }
            let flat = all_rows
                .iter()
                .map(|r| r.join(" | "))
                .collect::<Vec<_>>()
                .join("\n");
            BlockSummary {
                id: id.clone(),
                kind: "table".to_string(),
                level: 1,
                display_text: flat.clone(),
                text: flat,
                has_caption,
            }
        }
        DocBlock::Image {
            id, alt, caption, ..
        } => {
            let cap = caption.as_deref().filter(|s| !s.trim().is_empty());
            let text = cap
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| alt.clone().unwrap_or_default());
            BlockSummary {
                id: id.clone(),
                kind: "image".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                has_caption: cap.is_some(),
            }
        }
        DocBlock::Divider { id, .. } => BlockSummary {
            id: id.clone(),
            kind: "divider".to_string(),
            level: 1,
            text: String::new(),
            display_text: String::new(),
            has_caption: false,
        },
        DocBlock::PageBreak { id, .. } => BlockSummary {
            id: id.clone(),
            kind: "page_break".to_string(),
            level: 1,
            text: String::new(),
            display_text: String::new(),
            has_caption: false,
        },
        DocBlock::SectionBreak { id, label, .. } => {
            let text = label.clone().unwrap_or_default();
            BlockSummary {
                id: id.clone(),
                kind: "section_break".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                has_caption: false,
            }
        }
        DocBlock::Toc { id, title, .. } => {
            let text = title.clone().unwrap_or_default();
            BlockSummary {
                id: id.clone(),
                kind: "toc".to_string(),
                level: 1,
                display_text: text.clone(),
                text,
                has_caption: false,
            }
        }
    }
}

fn cjk_bigram_dice(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let grams = |s: &str| -> HashSet<String> {
        let chars: Vec<char> = s.chars().filter(|c| !c.is_whitespace()).collect();
        let mut set = HashSet::new();
        if chars.len() == 1 {
            set.insert(chars[0].to_string());
        } else {
            for w in chars.windows(2) {
                set.insert(w.iter().collect());
            }
        }
        set
    };
    let ga = grams(a);
    let gb = grams(b);
    if ga.is_empty() && gb.is_empty() {
        return 1.0;
    }
    if ga.is_empty() || gb.is_empty() {
        return 0.0;
    }
    let inter = ga.intersection(&gb).count();
    (2.0 * inter as f64) / (ga.len() + gb.len()) as f64
}

fn block_similarity(a: &BlockSummary, b: &BlockSummary) -> f64 {
    if a.kind != b.kind {
        return 0.0;
    }
    if a.kind == "heading" && a.level != b.level {
        return 0.0;
    }
    let sim = cjk_bigram_dice(&a.text, &b.text);
    let threshold = if a.kind == "heading" { 0.30 } else { 0.35 };
    if sim >= threshold {
        sim
    } else {
        0.0
    }
}

#[derive(Debug, Clone)]
pub(super) enum AlignedBlock {
    Unchanged(usize, usize),
    Modified(usize, usize),
    Deleted(usize),
    Added(usize),
}

// Text alignment alone cannot distinguish a literal from native math, or two
// expressions with different run boundaries. IDs may change on re-import.
#[derive(PartialEq)]
enum MarkedBlock<'a> {
    Paragraph(&'a [TextRun], Option<bool>, Option<&'a str>),
    List(&'a [Vec<TextRun>], bool),
    Table(Option<&'a [Vec<TextRun>]>, Option<&'a [Vec<Vec<TextRun>>]>),
}

fn marked_block(block: &DocBlock, marked: fn(&TextRun) -> bool) -> Option<MarkedBlock<'_>> {
    match block {
        DocBlock::Paragraph {
            runs,
            indent,
            align,
            ..
        } => runs.iter().any(marked).then_some(MarkedBlock::Paragraph(
            runs,
            *indent,
            align.as_deref(),
        )),
        DocBlock::List { items, ordered, .. } => items
            .iter()
            .flatten()
            .any(marked)
            .then_some(MarkedBlock::List(items, *ordered)),
        DocBlock::Table {
            header_runs,
            row_runs,
            ..
        } => header_runs
            .iter()
            .flatten()
            .chain(row_runs.iter().flatten().flatten())
            .flatten()
            .any(marked)
            .then_some(MarkedBlock::Table(
                header_runs.as_deref(),
                row_runs.as_deref(),
            )),
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Image { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => None,
    }
}

// A page break is not text. A paragraph-mark revision cannot track the break run.
fn styled_break(block: &DocBlock) -> Option<&str> {
    if let DocBlock::PageBreak { layout_ref, .. } = block {
        return layout_ref.as_deref();
    }
    None
}

// Matched paragraphs retain the base w:pPr, even when the text is unchanged.
// Track text edits only when this cannot drop a new layout assignment.
#[derive(PartialEq)]
enum LayoutAssignment<'a> {
    Heading(u8, &'a str),
    Paragraph(&'a str, Option<bool>, Option<&'a str>),
}

fn layout_assignment(block: &DocBlock) -> Option<LayoutAssignment<'_>> {
    if let DocBlock::Paragraph {
        layout_ref: Some(id),
        indent,
        align,
        ..
    } = block
    {
        return Some(LayoutAssignment::Paragraph(id, *indent, align.as_deref()));
    }
    if let DocBlock::Heading {
        level,
        layout_ref: Some(id),
        ..
    } = block
    {
        return Some(LayoutAssignment::Heading(*level, id));
    }
    None
}

// A cell-by-cell revision requires identical physical addresses. Plain-text
// alignment cannot see geometry, column properties, or formatting-only edits.
fn check_grid_change(old: &DocBlock, new: &DocBlock, modified: bool) -> Result<(), String> {
    let (
        DocBlock::Table {
            grid: g1,
            headers: h1,
            rows: r1,
            caption: c1,
            col_widths: w1,
            col_aligns: a1,
            header_runs: hr1,
            row_runs: rr1,
            ..
        },
        DocBlock::Table {
            grid: g2,
            headers: h2,
            rows: r2,
            caption: c2,
            col_widths: w2,
            col_aligns: a2,
            header_runs: hr2,
            row_runs: rr2,
            ..
        },
    ) = (old, new)
    else {
        return Ok(());
    };
    if g1.is_none() && g2.is_none() {
        return Ok(());
    }
    if g1 != g2
        || h1.len() != h2.len()
        || r1.len() != r2.len()
        || r1.first().map(Vec::len) != r2.first().map(Vec::len)
        || w1 != w2
        || a1 != a2
        || ((!modified) && (h1 != h2 || r1 != r2 || c1 != c2))
        || hr1 != hr2
        || rr1 != rr2
    {
        return Err(
            "无法导出红线修订：表格网格或富文本变动无法按原单元格对齐。请改用普通 DOCX 导出。"
                .into(),
        );
    }
    Ok(())
}

/// Only unchanged spans are copied verbatim. All other redline paths can
/// rebuild text with only the first run properties, losing formulas or local styles.
pub(super) fn validate_tracked_run_edits(
    aligned: &[AlignedBlock],
    base: &[DocBlock],
    proposed: &[DocBlock],
) -> Result<(), String> {
    for entry in aligned {
        let (before, after, side, index) = match *entry {
            AlignedBlock::Unchanged(bi, pi) | AlignedBlock::Modified(bi, pi) => {
                (Some(&base[bi]), Some(&proposed[pi]), "修订版", pi)
            }
            AlignedBlock::Deleted(bi) => (Some(&base[bi]), None, "原文", bi),
            AlignedBlock::Added(pi) => (None, Some(&proposed[pi]), "修订版", pi),
        };
        let modified = matches!(entry, AlignedBlock::Modified(..));
        if before.and_then(styled_break) != after.and_then(styled_break) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个内容块涉及分页符段落版式变动。请改用普通 DOCX 导出以保留格式。",
                index + 1
            ));
        }
        // Image alignment only compares caption/alt. Reusing the old XML
        // after a placement, raster or host-text edit would discard the edit.
        let precise_image = |b: Option<&DocBlock>| {
            matches!(
                b,
                Some(DocBlock::Image {
                    layout: Some(_),
                    ..
                })
            )
        };
        if (precise_image(before) || precise_image(after)) && (modified || before != after) {
            return Err(format!("无法导出红线修订：{side}第 {} 个内容块涉及精确版式图片变动。请改用普通 DOCX 导出。", index + 1));
        }
        let artwork = |b: Option<&DocBlock>| {
            matches!(
                b,
                Some(DocBlock::Paragraph {
                    artwork: Some(_),
                    ..
                })
            )
        };
        if (artwork(before) || artwork(after)) && (before != after || modified) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个段落涉及静态绘图变动。请改用普通 DOCX 导出。",
                index + 1
            ));
        }
        let grid = |b: Option<&DocBlock>| matches!(b, Some(DocBlock::Table { grid: Some(_), .. }));
        if grid(before) != grid(after) {
            return Err(format!("无法导出红线修订：{side}第 {} 个内容块增删或替换了网格表格。请改用普通 DOCX 导出。", index + 1));
        }
        if let (Some(old), Some(new)) = (before, after) {
            check_grid_change(old, new, modified)?;
            if layout_assignment(old) != layout_assignment(new) {
                return Err(format!(
                    "无法导出红线修订：{side}第 {} 个内容块涉及段落版式变动。请改用普通 DOCX 导出以保留格式。",
                    index + 1
                ));
            }
        }
        fn title_runs(block: &DocBlock) -> Option<&[TextRun]> {
            if let DocBlock::Heading { runs, .. } = block {
                return runs.as_deref();
            }
            None
        }
        let old_title = before.and_then(title_runs);
        let new_title = after.and_then(title_runs);
        if old_title != new_title || (old_title.is_some() && modified) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个内容块涉及带局部格式的标题变动。请改用普通 DOCX 导出以保留格式。",
                index + 1
            ));
        }
        let local_format = |run: &TextRun| {
            run.typography.is_some() || run.bold == Some(false) || run.italic == Some(false)
        };
        let old_fonts = before.and_then(|b| marked_block(b, local_format));
        let new_fonts = after.and_then(|b| marked_block(b, local_format));
        if old_fonts != new_fonts || (old_fonts.is_some() && modified) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个内容块涉及行内排版变动。请改用普通 DOCX 导出以保留格式。",
                index + 1
            ));
        }
        let old_raised = before.and_then(|b| marked_block(b, |run| run.superscript == Some(true)));
        let new_raised = after.and_then(|b| marked_block(b, |run| run.superscript == Some(true)));
        if old_raised != new_raised || (old_raised.is_some() && modified) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个内容块涉及上标变动。请改用普通 DOCX 导出以保留格式。",
                index + 1
            ));
        }
        let old_math = before.and_then(|b| marked_block(b, |run| run.math.is_some()));
        let new_math = after.and_then(|b| marked_block(b, |run| run.math.is_some()));
        if old_math != new_math || (old_math.is_some() && modified) {
            return Err(format!(
                "无法导出红线修订：{side}第 {} 个内容块涉及含行内公式的段落或列表变动。为保留公式，请改用普通 DOCX 导出。",
                index + 1
            ));
        }
    }
    Ok(())
}

pub(super) fn align_blocks(base: &[BlockSummary], prop: &[BlockSummary]) -> Vec<AlignedBlock> {
    // 1. Find exact ID anchors in increasing order
    let mut prop_by_id: HashMap<&str, usize> = HashMap::new();
    for (j, b) in prop.iter().enumerate() {
        if !b.id.is_empty() {
            prop_by_id.entry(b.id.as_str()).or_insert(j);
        }
    }
    let mut anchors: Vec<(usize, usize)> = Vec::new();
    let mut last_j = 0usize;
    for (i, b) in base.iter().enumerate() {
        if let Some(&j) = prop_by_id.get(b.id.as_str()) {
            if j >= last_j {
                anchors.push((i, j));
                last_j = j + 1;
            }
        }
    }

    let mut out = Vec::new();
    let mut bi = 0usize;
    let mut pj = 0usize;

    let align_gap = |b_slice: &[BlockSummary],
                     p_slice: &[BlockSummary],
                     b_off: usize,
                     p_off: usize,
                     out: &mut Vec<AlignedBlock>| {
        let n = b_slice.len();
        let m = p_slice.len();
        if n == 0 {
            for j in 0..m {
                out.push(AlignedBlock::Added(p_off + j));
            }
            return;
        }
        if m == 0 {
            for i in 0..n {
                out.push(AlignedBlock::Deleted(b_off + i));
            }
            return;
        }
        let cols = m + 1;
        let mut dp = vec![0.0f64; (n + 1) * cols];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                let mut best = dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)]);
                let sim = block_similarity(&b_slice[i], &p_slice[j]);
                if sim > 0.0 {
                    best = best.max(sim + dp[(i + 1) * cols + (j + 1)]);
                }
                dp[i * cols + j] = best;
            }
        }
        let mut i = 0;
        let mut j = 0;
        while i < n && j < m {
            let sim = block_similarity(&b_slice[i], &p_slice[j]);
            let diag = if sim > 0.0 {
                sim + dp[(i + 1) * cols + (j + 1)]
            } else {
                -1.0
            };
            let cur = dp[i * cols + j];
            if sim > 0.0 && (diag - cur).abs() < 1e-6 {
                if b_slice[i].display_text == p_slice[j].display_text
                    && b_slice[i].kind == p_slice[j].kind
                    && b_slice[i].level == p_slice[j].level
                {
                    out.push(AlignedBlock::Unchanged(b_off + i, p_off + j));
                } else {
                    out.push(AlignedBlock::Modified(b_off + i, p_off + j));
                }
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                out.push(AlignedBlock::Deleted(b_off + i));
                i += 1;
            } else {
                out.push(AlignedBlock::Added(p_off + j));
                j += 1;
            }
        }
        while i < n {
            out.push(AlignedBlock::Deleted(b_off + i));
            i += 1;
        }
        while j < m {
            out.push(AlignedBlock::Added(p_off + j));
            j += 1;
        }
    };

    for (ai, aj) in anchors {
        align_gap(&base[bi..ai], &prop[pj..aj], bi, pj, &mut out);
        if base[ai].display_text == prop[aj].display_text
            && base[ai].kind == prop[aj].kind
            && base[ai].level == prop[aj].level
        {
            out.push(AlignedBlock::Unchanged(ai, aj));
        } else {
            out.push(AlignedBlock::Modified(ai, aj));
        }
        bi = ai + 1;
        pj = aj + 1;
    }
    align_gap(&base[bi..], &prop[pj..], bi, pj, &mut out);
    out
}
