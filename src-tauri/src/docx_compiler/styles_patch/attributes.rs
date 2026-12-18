use super::super::ooxml_patch::{float_diff, upsert_child_slot, ContainerSplit};
use super::super::style_builder::line_spacing_attributes;
use crate::common::xml::escape_xml_attr;
use crate::models::TextStyleSpec;
use crate::ooxml::spec::pt_to_twips;
use quick_xml::events::Event;
use quick_xml::Reader;

/// Update individual attributes in document order. An explicit removal is only
/// needed for Word's mutually exclusive representations of the edited property.
fn patch_attributes(
    split: &mut ContainerSplit,
    local: &str,
    mut edits: Vec<(&str, Option<String>)>,
) -> Result<(), String> {
    if edits.is_empty() {
        return Ok(());
    }
    let mut out = String::new();
    let mut tail = "/>";
    if let Some((_, xml)) = split.children.iter().find(|(name, _)| name == local) {
        let mut reader = Reader::from_str(xml);
        let event = reader
            .read_event()
            .map_err(|e| format!("读取样式 {local} 失败: {e}"))?;
        let element = match event {
            Event::Empty(tag) => tag,
            Event::Start(tag) => {
                tail = &xml[reader.buffer_position() as usize - 1..];
                tag
            }
            _ => return Err(format!("样式 {local} 缺少起始标签")),
        };
        out.push('<');
        out.push_str(std::str::from_utf8(element.name().as_ref()).map_err(|e| e.to_string())?);
        for attr in element.attributes() {
            let attr = attr.map_err(|e| format!("读取样式 {local} 属性失败: {e}"))?;
            let key = std::str::from_utf8(attr.key.as_ref()).map_err(|e| e.to_string())?;
            let value = if let Some(i) = edits.iter().position(|(name, _)| *name == key) {
                let Some(value) = edits.remove(i).1 else {
                    continue;
                };
                value
            } else {
                attr.decode_and_unescape_value(reader.decoder())
                    .map_err(|e| e.to_string())?
                    .into_owned()
            };
            out.push_str(&format!(" {key}=\"{}\"", escape_xml_attr(&value)));
        }
    } else {
        out.push_str(&format!("<w:{local}"));
    }
    for (key, value) in edits {
        if let Some(value) = value {
            out.push_str(&format!(" {key}=\"{}\"", escape_xml_attr(&value)));
        }
    }
    out.push_str(tail);
    upsert_child_slot(&mut split.children, local, Some(out));
    Ok(())
}

pub(super) fn patch_spacing_and_indent(
    split: &mut ContainerSplit,
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
) -> Result<(), String> {
    let mut spacing = Vec::new();
    if float_diff(snap.space_before_pt, eff.space_before_pt) {
        spacing.extend([
            (
                "w:before",
                Some(pt_to_twips(eff.space_before_pt).to_string()),
            ),
            ("w:beforeLines", None),
            ("w:beforeAutospacing", None),
        ]);
    }
    if float_diff(snap.space_after_pt, eff.space_after_pt) {
        spacing.extend([
            ("w:after", Some(pt_to_twips(eff.space_after_pt).to_string())),
            ("w:afterLines", None),
            ("w:afterAutospacing", None),
        ]);
    }
    let rule_changed = !snap
        .line_spacing_rule
        .eq_ignore_ascii_case(&eff.line_spacing_rule);
    if rule_changed || float_diff(snap.line_spacing_value, eff.line_spacing_value) {
        let (line, rule) = line_spacing_attributes(eff);
        spacing.push(("w:line", Some(line.to_string())));
        if rule_changed {
            spacing.push(("w:lineRule", Some(rule.to_string())));
        }
    }
    patch_attributes(split, "spacing", spacing)?;
    if float_diff(snap.first_line_indent_chars, eff.first_line_indent_chars) {
        let chars = (eff.first_line_indent_chars * 100.0).round() as i64;
        let twips = pt_to_twips(eff.first_line_indent_chars * eff.size_pt);
        patch_attributes(
            split,
            "ind",
            vec![
                ("w:firstLineChars", Some(chars.to_string())),
                ("w:firstLine", Some(twips.to_string())),
                ("w:hanging", None),
                ("w:hangingChars", None),
            ],
        )?;
    }
    Ok(())
}

pub(super) fn patch_fonts(
    split: &mut ContainerSplit,
    snap: &TextStyleSpec,
    eff: &TextStyleSpec,
) -> Result<(), String> {
    let mut fonts = Vec::new();
    if snap.font_en != eff.font_en {
        fonts.extend([
            ("w:ascii", Some(eff.font_en.clone())),
            ("w:hAnsi", Some(eff.font_en.clone())),
            ("w:asciiTheme", None),
            ("w:hAnsiTheme", None),
        ]);
    }
    if snap.font_zh != eff.font_zh {
        fonts.extend([
            ("w:eastAsia", Some(eff.font_zh.clone())),
            ("w:eastAsiaTheme", None),
        ]);
    }
    patch_attributes(split, "rFonts", fonts)
}
