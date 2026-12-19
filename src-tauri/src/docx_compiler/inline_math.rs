use crate::models::{parse_inline_math, MathNode};
use crate::ooxml::xml_writer::{end_el, start_el, write_empty, write_text_el};
use quick_xml::Writer;
use std::io::Cursor;

type Output = Writer<Cursor<Vec<u8>>>;

pub(super) fn write_equation(w: &mut Output, text: &str) -> Result<(), String> {
    let nodes = parse_inline_math(text)?;
    // Shells can bind a different prefix, or omit math altogether.
    start_el(
        w,
        "m:oMath",
        &[(
            "xmlns:m",
            "http://schemas.openxmlformats.org/officeDocument/2006/math",
        )],
    )?;
    write_nodes(w, &nodes)?;
    end_el(w, "m:oMath")
}

fn slot(w: &mut Output, tag: &str, nodes: &[MathNode]) -> Result<(), String> {
    start_el(w, tag, &[])?;
    write_nodes(w, nodes)?;
    end_el(w, tag)
}

fn flush_text(w: &mut Output, text: &mut String) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    start_el(w, "m:r", &[])?;
    write_text_el(w, "m:t", &[("xml:space", "preserve")], text)?;
    text.clear();
    end_el(w, "m:r")
}

fn write_nodes(w: &mut Output, nodes: &[MathNode]) -> Result<(), String> {
    let mut text = String::new();
    for node in nodes {
        if !matches!(node, MathNode::Literal(_)) {
            flush_text(w, &mut text)?;
        }
        match node {
            MathNode::Literal(c) => text.push(*c),
            MathNode::Group(body) => write_nodes(w, body)?,
            MathNode::Fraction {
                numerator,
                denominator,
            } => {
                start_el(w, "m:f", &[])?;
                slot(w, "m:num", numerator)?;
                slot(w, "m:den", denominator)?;
                end_el(w, "m:f")?;
            }
            MathNode::Radical { degree, body } => {
                start_el(w, "m:rad", &[])?;
                if let Some(index) = degree {
                    slot(w, "m:deg", index)?;
                } else {
                    start_el(w, "m:radPr", &[])?;
                    write_empty(w, "m:degHide", &[("m:val", "1")])?;
                    end_el(w, "m:radPr")?;
                    write_empty(w, "m:deg", &[])?;
                }
                slot(w, "m:e", body)?;
                end_el(w, "m:rad")?;
            }
            MathNode::Script { base, sub, sup } => {
                let tag = match (sub, sup) {
                    (Some(_), Some(_)) => "m:sSubSup",
                    (Some(_), None) => "m:sSub",
                    (None, Some(_)) => "m:sSup",
                    (None, None) => return Err("上下标结构缺少内容".into()),
                };
                start_el(w, tag, &[])?;
                slot(w, "m:e", std::slice::from_ref(base.as_ref()))?;
                if let Some(s) = sub {
                    slot(w, "m:sub", s)?;
                }
                if let Some(s) = sup {
                    slot(w, "m:sup", s)?;
                }
                end_el(w, tag)?;
            }
        }
    }
    flush_text(w, &mut text)
}
