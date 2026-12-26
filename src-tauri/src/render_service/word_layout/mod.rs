//! Bind the Word pagination to immutable source children or the compiler's
//! actual body spans. Geometry alone never grants permission to edit.
use crate::models::StudioWordLayout;

mod grid;
#[cfg(target_os = "windows")]
mod measure;
mod projection;
mod source;
pub(super) use projection::Projection;
#[cfg(test)]
mod tests;
#[cfg(target_os = "windows")]
pub(super) use measure::{measure, physical_page_count, LayoutIndex};

const MAX_PAGES: usize = 5;
const MAX_LAYOUT_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn validate_requested_pages(pages: &[u32]) -> Result<(), String> {
    if pages.is_empty()
        || pages.len() > MAX_PAGES
        || pages
            .iter()
            .enumerate()
            .any(|(i, p)| *p == 0 || *p > i32::MAX as u32 || pages[..i].contains(p))
    {
        return Err("页面映射需指定 1 到 5 个不同的正整数页码".into());
    }
    Ok(())
}

pub(super) fn bind_layout(
    requested: Option<&[u32]>,
    layout: Option<StudioWordLayout>,
    projection: Option<&Projection>,
) -> Result<Option<StudioWordLayout>, String> {
    let (requested, mut layout) = match (requested, layout) {
        (None, None) => return Ok(None),
        (Some(pages), Some(layout)) => (pages, layout),
        _ => return Err("Word 页面映射与请求不匹配".into()),
    };
    if layout.pages.len() != requested.len()
        || layout
            .pages
            .iter()
            .zip(requested)
            .any(|(page, n)| page.page_number != *n || *n > layout.page_count)
    {
        return Err("Word 页面编号与请求不匹配".into());
    }
    if let Some(projection) = projection {
        projection.bind(&mut layout);
    }
    check_size(&layout)?;
    Ok(Some(layout))
}

fn check_size(layout: &StudioWordLayout) -> Result<(), String> {
    if serde_json::to_vec(layout)
        .map_err(|e| format!("页面映射编码失败: {e}"))?
        .len()
        > MAX_LAYOUT_BYTES
    {
        return Err("页面映射超过 8 MiB，请减少请求的页面数量".into());
    }
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
fn positions(
    range: &crate::models::StudioWordRange,
    cell: bool,
    mut cp_text: impl FnMut(i32) -> Result<String, String>,
) -> Result<Option<Vec<i32>>, String> {
    let count = range.text.encode_utf16().count();
    let cp_count = (range.end - range.start) as usize;
    if !cell && count == cp_count {
        return Ok(None);
    }
    if cell && range.text.ends_with("\r\x07") && count == cp_count + 1 {
        // CR + BEL is a single cell terminator. All preceding text remains linear.
        return Ok(None);
    }
    if cp_count > 4096 {
        return Ok(Some(vec![-1; count]));
    }
    let mut mapped = Vec::with_capacity(count);
    let mut observed = String::new();
    // The last CP of a Word cell reads as CR + BEL on its own. Some field
    // cells report only BEL for the same CP in the complete cell Range.Text.
    for cp in range.start..range.end - i32::from(cell) {
        let text = cp_text(cp)?;
        if text.encode_utf16().count() > 1 || observed.len() + text.len() > range.text.len() {
            return Ok(Some(vec![-1; count]));
        }
        if !text.is_empty() {
            observed.push_str(&text);
            mapped.push(cp);
        }
    }
    if cell {
        match range.text.strip_prefix(&observed) {
            Some("\x07") => mapped.push(range.end - 1),
            Some("\r\x07") => mapped.extend([range.end - 1, -1]),
            _ => return Ok(Some(vec![-1; count])),
        }
    } else if observed != range.text {
        return Ok(Some(vec![-1; count]));
    }
    Ok(Some(mapped))
}
