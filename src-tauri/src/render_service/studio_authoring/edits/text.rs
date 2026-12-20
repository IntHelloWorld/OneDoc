//! Plain text editing can split, merge or delete runs, but cannot introduce
//! styles, move formatting between unchanged ends or rewrite a structural mark.
use super::{TextRun, FORMAT};

pub(super) fn join(runs: &[TextRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}

fn valid(c: char) -> bool {
    !c.is_control() && !matches!(c, '\u{fffe}' | '\u{ffff}' | '\u{2028}' | '\u{2029}')
}

pub(super) fn single_line(s: &str) -> Result<(), String> {
    if !s.chars().all(valid) {
        return Err("新段落和单元格请使用单行文字".into());
    }
    Ok(())
}

fn marks(s: &str) -> impl Iterator<Item = char> + '_ {
    s.chars().filter(|&c| matches!(c, '\t' | '\n'))
}

fn same(a: &TextRun, b: &TextRun) -> bool {
    a.bold.unwrap_or(false) == b.bold.unwrap_or(false)
        && a.italic.unwrap_or(false) == b.italic.unwrap_or(false)
        && a.underline.unwrap_or(false) == b.underline.unwrap_or(false)
        && a.superscript == b.superscript
        && a.code.unwrap_or(false) == b.code.unwrap_or(false)
        && a.color == b.color
        && a.typography == b.typography
}

fn marked_runs(runs: &[TextRun]) -> impl Iterator<Item = &TextRun> {
    runs.iter().flat_map(|r| marks(&r.text).map(move |_| r))
}

fn same_end<'a, 'b>(
    mut old: impl Iterator<Item = &'a TextRun>,
    mut next: impl Iterator<Item = &'b TextRun>,
    length: usize,
) -> bool {
    let (mut i, mut j) = (0, 0);
    let (mut a, mut b) = (None, None);
    while i.min(j) < length {
        let position = i.min(j);
        if i == position {
            let Some(run) = old.next() else { return false };
            i += run.text.len();
            a = Some(run);
        }
        if j == position {
            let Some(run) = next.next() else { return false };
            j += run.text.len();
            b = Some(run);
        }
        if !a.zip(b).is_some_and(|(a, b)| same(a, b)) {
            return false;
        }
    }
    true
}

pub(super) fn check(
    old: &str,
    next: &str,
    before: Option<&[TextRun]>,
    after: Option<&[TextRun]>,
    allow_blank: bool,
) -> Result<(), String> {
    if old == next
        || (!allow_blank && next.trim().is_empty())
        || !next.chars().all(|c| valid(c) || matches!(c, '\t' | '\n'))
        || !marks(old).eq(marks(next))
    {
        return Err(FORMAT.into());
    }
    if before.is_none() && after.is_none() {
        return Ok(());
    }
    let old_plain = [TextRun::plain(old)];
    let next_plain = [TextRun::plain(next)];
    let before = before.unwrap_or(&old_plain);
    let after = after.unwrap_or(&next_plain);
    if before.iter().chain(after).any(|run| run.math.is_some())
        || after.is_empty()
        || after
            .iter()
            .any(|run| run.text.is_empty() && (!next.is_empty() || run.has_text_style()))
    {
        return Err(FORMAT.into());
    }
    if next.is_empty() || old.is_empty() {
        return if after.iter().any(TextRun::has_text_style) {
            Err(FORMAT.into())
        } else {
            Ok(())
        };
    }
    let mut source = before.iter().filter(|r| !r.text.is_empty()).peekable();
    for run in after {
        while source.peek().is_some_and(|prior| !same(prior, run)) {
            source.next();
        }
        if source.peek().is_none() {
            return Err(FORMAT.into());
        }
    }
    // Repeated text can be deleted at more than one position. Do not assume
    // that a shared character in overlapping prefix/suffix is the surviving one.
    let common = old.len().min(next.len());
    let prefix = old
        .chars()
        .zip(next.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>();
    let suffix = old
        .chars()
        .rev()
        .zip(next.chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum::<usize>();
    if !marked_runs(before)
        .zip(marked_runs(after))
        .all(|(a, b)| same(a, b))
        || !same_end(
            before.iter().filter(|r| !r.text.is_empty()),
            after.iter(),
            prefix.min(common - suffix),
        )
        || !same_end(
            before.iter().rev().filter(|r| !r.text.is_empty()),
            after.iter().rev(),
            suffix.min(common - prefix),
        )
    {
        return Err(FORMAT.into());
    }
    Ok(())
}
