use super::{DocBlock, TextRun};
use serde::Deserialize;
use std::ops::Range;

pub(super) fn deserialize_heading_runs<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<TextRun>>, D::Error> {
    Vec::deserialize(d).map(Some)
}

fn is_styled(run: &TextRun) -> bool {
    run.bold == Some(true)
        || run.italic == Some(true)
        || run.underline == Some(true)
        || run.superscript == Some(true)
        || run.code == Some(true)
        || run.color.is_some()
}

pub(super) fn is_plain(runs: &Option<Vec<TextRun>>) -> bool {
    !runs.iter().flatten().any(is_styled)
}

/// Outlines, contents and search read the plain string. Styled text must
/// describe the same characters, excluding any explicit or generated number.
pub(crate) fn validate_heading_runs(text: &str, runs: &[TextRun]) -> Result<(), String> {
    let mut remaining = text;
    for run in runs {
        if run.text.is_empty() {
            return Err("标题行内格式不能包含空文字片段".into());
        }
        if run.math.is_some() {
            return Err("标题中不支持行内公式".into());
        }
        remaining = remaining
            .strip_prefix(&run.text)
            .ok_or("标题文字与行内格式的内容不一致")?;
    }
    if runs.is_empty() || !remaining.is_empty() {
        return Err("标题文字与行内格式的内容不一致".into());
    }
    Ok(())
}

impl DocBlock {
    pub(super) fn check_heading_runs(&self) -> Result<(), String> {
        if let Self::Heading {
            text,
            runs: Some(runs),
            ..
        } = self
        {
            validate_heading_runs(text, runs)?;
        }
        Ok(())
    }
}

/// Retain the byte range of the heading body after removing label text or
/// surrounding whitespace. The caller locates both ends in the joined text.
pub(crate) fn slice_heading_runs(runs: &[TextRun], body: Range<usize>) -> Option<Vec<TextRun>> {
    let mut offset = 0;
    let mut pieces = Vec::new();
    for run in runs {
        let start = offset;
        offset += run.text.len();
        let from = body.start.max(start);
        let to = body.end.min(offset);
        if from < to {
            pieces.push(TextRun {
                text: run.text[from - start..to - start].to_string(),
                ..run.clone()
            });
        }
    }
    assert!(body.start <= body.end && body.end <= offset);
    pieces.iter().any(is_styled).then_some(pieces)
}

/// Numbering and generated contents are keyed by heading ID. Unlike ID-less
/// ODXML files, structured IPC and template input must already have unique IDs.
pub(super) fn deserialize_blocks<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<DocBlock>, D::Error> {
    let blocks = Vec::<DocBlock>::deserialize(d)?;
    validate_heading_ids(&blocks).map_err(serde::de::Error::custom)?;
    Ok(blocks)
}

pub(crate) fn validate_heading_ids(blocks: &[DocBlock]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    for block in blocks {
        if let DocBlock::Heading { id, .. } = block {
            if !ids.insert(id) {
                return Err("标题标识重复，无法确定标题编号和格式".into());
            }
        }
    }
    Ok(())
}
