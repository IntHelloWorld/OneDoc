//! Lossless attributes for the multi-body ODXML grammar only.
use super::DocBlock;

// Match the frontend's closed image allowlist. Never accept a legacy nested
// asset path, an empty placeholder or extra data URI parameters in this format.
fn safe_image_src(src: &str) -> bool {
    let space = |ch: char| ch.is_whitespace() || ch == '\u{feff}';
    if src.is_empty() || src.trim_matches(space) != src {
        return false;
    }
    if let Some(name) = src.strip_prefix("assets/") {
        return !matches!(name, "" | "." | "..")
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    }
    let Some((scheme, payload)) = src.split_once(':') else {
        return false;
    };
    if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
        return payload.strip_prefix("//").is_some_and(|url| {
            !url.is_empty() && !url.contains(|ch| space(ch) || matches!(ch, '<' | '>' | '"'))
        });
    }
    if !scheme.eq_ignore_ascii_case("data") {
        return false;
    }
    let Some((format, data)) = payload.split_once(',') else {
        return false;
    };
    [
        "image/png;base64",
        "image/jpeg;base64",
        "image/jpg;base64",
        "image/gif;base64",
        "image/webp;base64",
        "image/bmp;base64",
    ]
    .iter()
    .any(|allowed| format.eq_ignore_ascii_case(allowed))
        && !data.is_empty()
        && data.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'+' | b'/' | b'=' | b' ' | b'\t' | b'\r' | b'\n')
        })
}

// The existing ODXML formatter retains three decimal places. Do not let
// rounding or the frontend's numeric range silently change a dimension.
fn valid_width(width: f64) -> bool {
    width > 0.0
        && width <= 9_007_199_254_740_991.0
        && width.to_string()
            == format!("{width:.3}")
                .trim_end_matches('0')
                .trim_end_matches('.')
}

// These fields are strings in the legacy Rust model and closed unions in TS.
// Keep tolerant legacy parsing outside the multi-body contract.
pub(super) fn check_block(block: &DocBlock) -> Result<(), String> {
    let aligned = |s: &str| matches!(s, "left" | "center" | "right");
    let valid = match block {
        DocBlock::Heading { level, .. } => {
            block.check_heading_runs()?;
            (1..=4).contains(level)
        }
        DocBlock::Toc { max_level, .. } => matches!(max_level, None | Some(1..=4)),
        DocBlock::Paragraph { align, .. } => align
            .as_deref()
            .is_none_or(|s| aligned(s) || s == "justify"),
        DocBlock::Quote { variant, .. } => {
            matches!(variant.as_deref(), None | Some("note" | "warning" | "tip"))
        }
        DocBlock::Divider { style, .. } => {
            matches!(style.as_deref(), None | Some("solid" | "double_red"))
        }
        DocBlock::Table {
            headers,
            rows,
            header_runs,
            row_runs,
            grid,
            col_aligns,
            col_widths,
            ..
        } => {
            block.validate_table_grid()?;
            // Reject short rows before a legacy writer can pad each to the full header.
            if grid.is_none()
                && (rows
                    .iter()
                    .any(|row| row.is_empty() || row.len() < headers.len())
                    || header_runs
                        .as_ref()
                        .is_some_and(|rich| rich.len() != headers.len())
                    || row_runs.as_ref().is_some_and(|rich| {
                        rich.len() != rows.len()
                            || rich
                                .iter()
                                .zip(rows)
                                .any(|(runs, text)| runs.len() != text.len())
                    }))
            {
                return Err("普通表格的行不能为空或短于表头，文字与格式的行列数必须一致".into());
            }
            col_aligns
                .as_ref()
                .is_none_or(|v| !v.is_empty() && v.iter().all(|s| aligned(s)))
                && col_widths
                    .as_ref()
                    .is_none_or(|v| !v.is_empty() && v.iter().copied().all(valid_width))
        }
        DocBlock::Image {
            src,
            align,
            width_mm,
            ..
        } => {
            block.validate_picture_layout()?;
            safe_image_src(src)
                && align.as_deref().is_none_or(aligned)
                && width_mm.is_none_or(valid_width)
        }
        DocBlock::SectionBreak {
            break_type,
            orientation,
            page_number_style,
            ..
        } => {
            matches!(
                break_type.as_deref(),
                None | Some("nextPage" | "continuous" | "evenPage" | "oddPage")
            ) && matches!(
                orientation.as_deref(),
                None | Some("portrait" | "landscape")
            ) && matches!(
                page_number_style.as_deref(),
                None | Some("decimal" | "lowerRoman" | "upperRoman" | "none")
            )
        }
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::List { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::PageBreak { .. } => true,
    };
    if !valid {
        return Err("块属性无效或无法无损保存".into());
    }
    Ok(())
}
