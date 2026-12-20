//! A row rectangle does not establish left-to-right, gapless cell geometry.
//! Withhold unsupported table styles and excessive cumulative grid error.
use super::source::Table;
use crate::common::xml::{attr_val, local_name_str};
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::{HashMap, HashSet};

pub(super) fn unsupported(tag: &str, e: &BytesStart<'_>) -> bool {
    match tag {
        "bidiVisual" | "bidi" => {
            !matches!(attr_val(e, "val").as_deref(), Some("0" | "false" | "off"))
        }
        "tblCellSpacing" => attr_val(e, "w").as_deref() != Some("0"),
        "tblpPr" => true,
        _ => false,
    }
}

#[derive(Default)]
struct TableStyle {
    id: String,
    parent: Option<String>,
    unsupported: bool,
}

pub(super) fn check_inherited(xml: &str, tables: &mut [Table]) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut styles: HashMap<String, TableStyle> = HashMap::new();
    let mut active: Option<TableStyle> = None;
    let mut default = None;
    let mut unsafe_default = false;
    let mut in_defaults = false;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Eof => break,
            Event::Start(e) => {
                let tag = local_name_str(e.name().as_ref());
                if tag == "style" && attr_val(&e, "type").as_deref() == Some("table") {
                    let id = attr_val(&e, "styleId").ok_or("表格样式缺少标识")?;
                    if matches!(
                        attr_val(&e, "default").as_deref(),
                        Some("true" | "1" | "on")
                    ) {
                        default = Some(id.clone());
                    }
                    active = Some(TableStyle {
                        id,
                        ..Default::default()
                    });
                } else if tag == "docDefaults" {
                    in_defaults = true;
                } else if in_defaults && unsupported(&tag, &e) {
                    unsafe_default = true;
                } else if let Some(style) = active.as_mut() {
                    if tag == "basedOn" {
                        style.parent = attr_val(&e, "val");
                    }
                    // Includes conditional first-row / banded overrides.
                    style.unsupported |= unsupported(&tag, &e);
                }
            }
            Event::End(e) => match local_name_str(e.name().as_ref()).as_str() {
                "docDefaults" => in_defaults = false,
                "style" => {
                    if let Some(style) = active.take() {
                        if styles.insert(style.id.clone(), style).is_some() {
                            return Err("表格样式标识重复".into());
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    for table in tables {
        table.unsupported |= unsafe_default;
        let mut next = table.style.as_ref().or(default.as_ref());
        let mut seen = HashSet::new();
        while let Some(id) = next {
            let Some(style) = styles.get(id) else {
                table.unsupported = true;
                break;
            };
            if !seen.insert(id) || style.unsupported {
                table.unsupported = true;
                break;
            }
            next = style.parent.as_ref();
        }
    }
    Ok(())
}

// Bound the sum of absolute errors, including the covered rows of a vertical
// merge. Alternating signs must not hide an interior edge's drift.
pub(super) fn within_tolerance(rows: &mut [f64], measured: f64, expected: f64) -> bool {
    let error = (measured - expected).abs();
    rows.iter_mut().all(|row| {
        *row += error;
        *row < 0.2
    })
}
