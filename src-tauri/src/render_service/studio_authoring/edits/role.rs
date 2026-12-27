//! A role is assigned to one logical block. It never mutates another
//! occurrence, guesses a number from visible characters or edits a shared role.
use super::{text, DocBlock, TextRun};
use crate::models::{
    resolve_heading_layout, HeadingLayout, StudioBlockRole, StyleProfile, MAX_PARAGRAPH_LAYOUTS,
};
use crate::numbering::strip_auto_numbering_prefix;

const INVALID: &str = "请选择可独立调整的单行正文或标题";
const SAME: &str = "此段已使用所选用途";
const LAYOUT: &str = "该段的独立版式无法完整用于目标样式，请先调整版式";
const NUMBER: &str = "该段带有独立编号或可见编号，无法直接更换用途";

fn target_level(role: StudioBlockRole) -> Option<u8> {
    match role {
        StudioBlockRole::Body => None,
        StudioBlockRole::H1 => Some(1),
        StudioBlockRole::H2 => Some(2),
        StudioBlockRole::H3 => Some(3),
        StudioBlockRole::H4 => Some(4),
    }
}

// Each name and ID can occupy a different slot in the collection.
// Never repurpose somebody else's name or silently drop a local exception.
fn identity(
    kind: &str,
    title: &str,
    count: usize,
    taken: impl Fn(&str, &str) -> bool,
) -> (String, String) {
    for n in 1..=2 * count + 1 {
        let id = format!("assigned-{kind}-{n}");
        let name = format!("{title} {n}");
        if !taken(&id, &name) {
            return (id, name);
        }
    }
    unreachable!("each layout can reserve at most two candidates")
}

// In a body paragraph indent=false is a direct first-line reset. A named
// first-line or hanging group already has precedence over that setting.
fn body_layout(
    profile: &mut StyleProfile,
    id: &Option<String>,
    indent: Option<bool>,
) -> Result<Option<String>, String> {
    let mut layout = id
        .as_ref()
        .map(|s| profile.paragraph_layout(s).cloned())
        .transpose()?
        .unwrap_or_default();
    if indent.is_none()
        || layout.first_line_chars.is_some()
        || layout.first_line_twips.is_some()
        || layout.hanging_chars.is_some()
        || layout.hanging_twips.is_some()
    {
        return Ok(id.clone());
    }
    layout.first_line_chars = Some(0);
    layout.first_line_twips = Some(0);
    let layouts = profile.paragraph_layouts.get_or_insert_with(Vec::new);
    for prior in layouts.iter() {
        layout.id.clone_from(&prior.id);
        layout.name.clone_from(&prior.name);
        if &layout == prior {
            return Ok(Some(layout.id));
        }
    }
    if layouts.len() >= MAX_PARAGRAPH_LAYOUTS {
        return Err(format!(
            "段落版式已达 {MAX_PARAGRAPH_LAYOUTS} 项，不能保留此段的缩进"
        ));
    }
    (layout.id, layout.name) = identity("paragraph", "段落设置", layouts.len(), |id, name| {
        layouts.iter().any(|p| p.id == id || p.name == name)
    });
    let id = layout.id.clone();
    layouts.push(layout);
    Ok(Some(id))
}

fn heading_layout(profile: &mut StyleProfile, mut layout: HeadingLayout) -> Result<String, String> {
    let layouts = profile.heading_layouts.get_or_insert_with(Vec::new);
    for prior in layouts.iter() {
        layout.id.clone_from(&prior.id);
        layout.name.clone_from(&prior.name);
        if &layout == prior {
            return Ok(layout.id);
        }
    }
    if layouts.len() >= 64 {
        return Err("标题版式已达 64 项，不能保留此段的版式".into());
    }
    (layout.id, layout.name) = identity("heading", "标题设置", layouts.len(), |id, name| {
        layouts.iter().any(|h| h.id == id || h.name == name)
    });
    let id = layout.id.clone();
    layouts.push(layout);
    Ok(id)
}

pub(super) fn assign(
    block: &mut DocBlock,
    role: StudioBlockRole,
    profile: &mut StyleProfile,
) -> Result<(), String> {
    let next = target_level(role);
    let (text, runs, numbered, layout) = match block {
        DocBlock::Paragraph {
            runs,
            artwork: None,
            indent,
            align,
            layout_ref,
            ..
        } => {
            let level = next.ok_or(SAME)?;
            if align.is_some() || *indent == Some(true) {
                return Err(LAYOUT.into());
            }
            let text = text::join(runs);
            crate::models::validate_heading_runs(&text, runs)?;
            let layout = body_layout(profile, layout_ref, *indent)?.map(|id| HeadingLayout {
                id: String::new(),
                name: String::new(),
                level,
                paragraph_layout_ref: Some(id),
                before_twips: None,
                after_twips: None,
                left_twips: None,
                hanging_twips: None,
            });
            let styled = runs
                .iter()
                .any(TextRun::has_text_style)
                .then(|| runs.clone());
            (text, styled, None, layout)
        }
        DocBlock::Heading {
            level,
            text,
            runs,
            num_prefix,
            numbered,
            layout_ref,
            ..
        } => {
            if next == Some(*level) {
                return Err(SAME.into());
            }
            if num_prefix.is_some() || (next.is_none() && *numbered == Some(true)) {
                return Err(NUMBER.into());
            }
            if let Some(runs) = runs {
                crate::models::validate_heading_runs(text, runs)?;
            }
            let layout = layout_ref
                .as_ref()
                .map(|id| resolve_heading_layout(profile.layouts(), *level, id).cloned())
                .transpose()?;
            (text.clone(), runs.clone(), *numbered, layout)
        }
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Paragraph { .. }
        | DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Image { .. }
        | DocBlock::Table { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::SectionBreak { .. }
        | DocBlock::Divider { .. }
        | DocBlock::Toc { .. } => return Err(INVALID.into()),
    };
    if text
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .is_empty()
        || text.contains(['\r', '\n', '\t'])
        || block.has_field_refs()
    {
        return Err(INVALID.into());
    }
    let id = block.id().to_owned();
    *block = if let Some(level) = next {
        if numbered != Some(false)
            && strip_auto_numbering_prefix(&text, level, &profile.numbering, true).stripped
        {
            return Err(NUMBER.into());
        }
        let layout_ref = layout
            .map(|mut h| {
                h.level = level;
                heading_layout(profile, h)
            })
            .transpose()?;
        DocBlock::Heading {
            id,
            level,
            text,
            runs,
            numbered,
            num_prefix: None,
            layout_ref,
        }
    } else {
        let layout_ref = if let Some(h) = layout {
            if h.before_twips.is_some()
                || h.after_twips.is_some()
                || h.left_twips.is_some()
                || h.hanging_twips.is_some()
            {
                return Err(LAYOUT.into());
            }
            h.paragraph_layout_ref
        } else {
            None
        };
        DocBlock::Paragraph {
            id,
            runs: runs.unwrap_or_else(|| vec![TextRun::plain(text)]),
            layout_ref,
            artwork: None,
            indent: None,
            align: None,
        }
    };
    Ok(())
}
