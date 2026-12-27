//! Read only the direct paragraph property. A preset border switch cannot
//! carry a measured rule or distinguish it from another edge.
use crate::models::{ParagraphBorderStyle, ParagraphBottomBorder};
use crate::ooxml::spec::W_NS;
use quick_xml::events::BytesStart;

#[derive(Default)]
pub(super) struct DirectBorder {
    seen: bool,
    properties: bool,
    invalid_parent: bool,
    bottom: Option<ParagraphBottomBorder>,
}

fn point_value(raw: &str, key: &str) -> Result<u8, String> {
    raw.parse()
        .ok()
        .filter(|_| raw.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(|| format!("段落下边框的 {key} 值无效"))
}

fn bottom(e: &BytesStart<'_>) -> Result<ParagraphBottomBorder, String> {
    let (mut style, mut size, mut space, mut color) = (None, None, None, None);
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        let value = a.unescape_value().map_err(|err| err.to_string())?;
        match a.key.as_ref() {
            b"w:val" if value == "single" => style = Some(ParagraphBorderStyle::Single),
            b"w:val" => return Err("段落下边框仅支持单实线".into()),
            b"w:sz" => size = Some(point_value(&value, "sz")?),
            b"w:space" => space = Some(point_value(&value, "space")?),
            b"w:color" => color = Some(format!("#{}", value.to_ascii_uppercase())),
            b"xmlns:w" if value == W_NS => {}
            _ => return Err("段落下边框含有不支持的属性".into()),
        }
    }
    let border = ParagraphBottomBorder {
        style: style.ok_or("段落下边框缺少线型")?,
        size_eighth_pt: size.ok_or("段落下边框缺少线宽")?,
        space_pt: space.ok_or("段落下边框缺少间距")?,
        color: color.ok_or("段落下边框缺少颜色")?,
    };
    border.validate()?;
    Ok(border)
}

impl DirectBorder {
    pub(super) fn observe(
        &mut self,
        parent: &str,
        name: &str,
        e: &BytesStart<'_>,
    ) -> Result<(), String> {
        if parent.is_empty() || (parent == "/p" && name == "pPr") {
            if parent.is_empty() {
                self.invalid_parent |= e.name().as_ref() != b"w:p";
            } else {
                self.invalid_parent |= self.properties || e.name().as_ref() != b"w:pPr";
                self.properties = true;
            }
            for a in e.attributes() {
                let a = a.map_err(|err| err.to_string())?;
                if a.key.as_ref() == b"xmlns:w" && a.value.as_ref() != W_NS.as_bytes() {
                    return Err("段落重定义了 Word 命名空间".into());
                }
            }
        }
        if name == "pBdr" {
            if self.seen || parent != "/p/pPr" || e.name().as_ref() != b"w:pBdr" {
                return Err("段落边框重复或所在位置无效".into());
            }
            for a in e.attributes() {
                let a = a.map_err(|err| err.to_string())?;
                if a.key.as_ref() != b"xmlns:w" || a.value.as_ref() != W_NS.as_bytes() {
                    return Err("段落边框包含不支持的属性".into());
                }
            }
            self.seen = true;
        } else if parent == "/p/pPr/pBdr" {
            if self.bottom.is_some() || e.name().as_ref() != b"w:bottom" {
                return Err("目前仅能保留单个段落下边框".into());
            }
            self.bottom = Some(bottom(e)?);
        } else if parent.starts_with("/p/pPr/pBdr/") || (parent == "/p/pPr" && name == "bottom") {
            return Err("段落下边框结构无效".into());
        }
        Ok(())
    }

    pub(super) fn finish(self) -> Result<Option<ParagraphBottomBorder>, String> {
        if self.seen && self.invalid_parent {
            return Err("段落下边框所在的段落属性位置无效".into());
        }
        if self.seen && self.bottom.is_none() {
            return Err("段落边框缺少下边框".into());
        }
        Ok(self.bottom)
    }
}
