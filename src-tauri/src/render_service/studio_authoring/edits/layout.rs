//! Page controls operate on an explicit document location. General content
//! edits cannot modify layout markers, and vice versa.
use super::{reserve_id, text, DocBlock, HashSet, STALE};
use crate::models::{HeaderFooterConfig, PageSetup, StyleProfile};

const INVALID: &str = "无效的页面、分节或目录设置";

pub(super) fn set_page(
    profile: &mut StyleProfile,
    page: PageSetup,
    header: HeaderFooterConfig,
) -> Result<(), String> {
    if !matches!(
        header.page_number_format.as_str(),
        "plain" | "dash" | "of_total"
    ) || !matches!(
        header.page_number_align.as_str(),
        "left" | "right" | "center"
    ) {
        return Err(INVALID.into());
    }
    for value in [
        Some(&header.header_text),
        Some(&header.footer_text),
        header.first_page_header_text.as_ref(),
        header.first_page_footer_text.as_ref(),
        header.even_header_text.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        text::single_line(value)?;
    }
    profile.page = page;
    profile.header_footer = header;
    crate::style_store::validate_style_profile(profile)
}

pub(super) fn edit(
    blocks: &mut Vec<DocBlock>,
    index: usize,
    id: &str,
    insert: bool,
    next: Option<DocBlock>,
    issued: &mut HashSet<String>,
) -> Result<(), String> {
    let current = blocks.get(index).filter(|b| b.id() == id).ok_or(STALE)?;
    if insert {
        let block = next.ok_or(INVALID)?;
        reserve_id(block.id(), issued)?;
        check(&block, index)?;
        blocks.insert(index, block);
    } else {
        if !matches!(
            current,
            DocBlock::Toc { .. } | DocBlock::SectionBreak { .. } | DocBlock::PageBreak { .. }
        ) {
            return Err(INVALID.into());
        }
        if let Some(block) = next {
            if id != block.id() || std::mem::discriminant(current) != std::mem::discriminant(&block)
            {
                return Err(STALE.into());
            }
            if let (
                DocBlock::SectionBreak { label: a, .. },
                DocBlock::SectionBreak { label: b, .. },
            ) = (current, &block)
            {
                if a != b {
                    return Err(INVALID.into());
                }
            }
            check(&block, index)?;
            blocks[index] = block;
        } else {
            blocks.remove(index);
        }
    }
    Ok(())
}

fn check(block: &DocBlock, index: usize) -> Result<(), String> {
    match block {
        DocBlock::SectionBreak {
            break_type,
            orientation,
            page_number_style,
            page_number_start,
            header_text,
            footer_text,
            label,
            ..
        } => {
            if (index == 0 && break_type.is_some())
                || !matches!(
                    break_type.as_deref(),
                    None | Some("nextPage" | "continuous" | "evenPage" | "oddPage")
                )
                || !matches!(
                    orientation.as_deref(),
                    None | Some("portrait" | "landscape")
                )
                || !matches!(
                    page_number_style.as_deref(),
                    None | Some("decimal" | "lowerRoman" | "upperRoman" | "none")
                )
                || page_number_start.is_some_and(|v| !(1..=32767).contains(&v))
            {
                return Err(INVALID.into());
            }
            for value in [header_text, footer_text, label].into_iter().flatten() {
                text::single_line(value)?;
            }
            Ok(())
        }
        DocBlock::Toc {
            title,
            max_level: None | Some(1..=4),
            ..
        } => {
            if let Some(value) = title {
                if value.trim().is_empty() {
                    return Err(INVALID.into());
                }
                text::single_line(value)?;
            }
            Ok(())
        }
        DocBlock::PageBreak {
            layout_ref: None, ..
        } => Ok(()),
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::Paragraph { .. }
        | DocBlock::Image { .. }
        | DocBlock::Table { .. }
        | DocBlock::Quote { .. }
        | DocBlock::List { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Toc { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. } => Err(INVALID.into()),
    }
}

pub(super) fn validate_sections(blocks: &[DocBlock], profile: &StyleProfile) -> Result<(), String> {
    let mut checked_orientation = false;
    for (i, b) in blocks.iter().enumerate() {
        let DocBlock::SectionBreak {
            orientation,
            break_type,
            ..
        } = b
        else {
            continue;
        };
        if (i == 0 && break_type.is_some())
            || matches!(
                blocks.get(i + 1),
                None | Some(DocBlock::SectionBreak { .. })
            )
        {
            return Err(INVALID.into());
        }
        let page = &profile.page;
        let landscape = page.width_mm > page.height_mm;
        if !checked_orientation
            && orientation
                .as_deref()
                .is_some_and(|value| (value == "landscape") != landscape)
        {
            let mut switched = profile.clone();
            std::mem::swap(&mut switched.page.width_mm, &mut switched.page.height_mm);
            crate::style_store::validate_style_profile(&switched)?;
            checked_orientation = true;
        }
    }
    Ok(())
}

/// Only a verified leading label can be replaced. Derive runs from the
/// original title so migrations cannot supply formatting or touch the body.
pub(super) fn number_heading(
    current: &mut DocBlock,
    enabled: bool,
    migration: Option<crate::models::StudioHeadingMigration>,
) -> Result<(), String> {
    let DocBlock::Heading {
        text,
        runs,
        num_prefix,
        numbered,
        ..
    } = current
    else {
        return Err(INVALID.into());
    };
    if let Some(edit) = migration {
        let title = text
            .strip_prefix(&edit.before)
            .filter(|s| !s.trim().is_empty())
            .ok_or(STALE)?;
        for value in [&edit.before, &edit.after] {
            for piece in value.split('\t') {
                text::single_line(piece)?;
            }
        }
        if !enabled || (edit.before == edit.after && num_prefix.is_none()) {
            return Err(INVALID.into());
        }
        if let Some(before) = runs {
            crate::models::validate_heading_runs(text, before)?;
            let body = crate::models::slice_heading_runs(before, edit.before.len()..text.len());
            *runs = body.map(|mut pieces| {
                if !edit.after.is_empty() {
                    pieces.insert(0, crate::models::TextRun::plain(&edit.after));
                }
                pieces
            });
        }
        *text = format!("{}{title}", edit.after);
        *num_prefix = None;
    }
    if !enabled {
        *numbered = Some(false);
    } else if numbered == &Some(false) {
        *numbered = None;
    }
    Ok(())
}
