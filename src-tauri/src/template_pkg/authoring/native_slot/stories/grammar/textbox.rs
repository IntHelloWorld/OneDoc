//! One fixed-position, unpainted Word page-number rectangle. This grammar
//! excludes generic VML, linked text boxes, images, OLE and fallback content.
use super::{BytesStart, Field, BAD};

pub(super) const VML: &str = "urn:schemas-microsoft-com:vml";
pub(super) const WORD: &str = "urn:schemas-microsoft-com:office:word";

pub(super) fn children(parent: &str) -> Option<&'static [&'static str]> {
    Some(match parent {
        "pict" => &["v:rect"],
        "v:rect" => &["v:fill", "v:textbox", "w10:wrap"],
        "v:textbox" => &["txbxContent"],
        "txbxContent" => &["p"],
        _ => return None,
    })
}

fn number(value: &str, min: u32, max: u32) -> bool {
    value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<u32>().is_ok_and(|n| (min..=max).contains(&n))
}

fn hex(value: &str, size: usize) -> bool {
    value.len() == size && value.bytes().all(|b| b.is_ascii_hexdigit())
}

// Validate individual declarations. Never evaluate CSS, a type reference,
// a script or a URL, including in a declaration hidden by another one.
fn position(value: &str) -> bool {
    let mut keys = std::collections::HashSet::new();
    for declaration in value.split(';') {
        let Some((key, value)) = declaration.split_once(':') else {
            return false;
        };
        let valid = match key {
            "position" => value == "absolute",
            "left" | "margin-left" | "margin-top" => value == "0",
            "text-align" => value == "left",
            "width" | "height" => value.strip_suffix("in").is_some_and(|n| number(n, 1, 22)),
            "z-index" => number(value, 0, i32::MAX as u32),
            "mso-wrap-style" => value == "none",
            "mso-position-horizontal" => value == "center",
            "mso-position-horizontal-relative" => value == "margin",
            _ => false,
        };
        if !valid || !keys.insert(key) {
            return false;
        }
    }
    keys.remove("left") == keys.remove("text-align") && keys.len() == 9
}

pub(super) fn attributes(name: &str, tag: &BytesStart<'_>) -> Result<(), String> {
    let required = match name {
        "pict" | "v:fill" | "w10:wrap" => 1,
        "v:rect" => 6,
        "v:textbox" => 2,
        "txbxContent" => 0,
        _ => return Err(BAD.into()),
    };
    let mut count = 0;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let valid = match (name, key) {
            ("pict", "w14:anchorId") => hex(&value, 8),
            ("v:rect", "id") => {
                !value.is_empty() && value.len() <= 128 && value.chars().all(char::is_alphanumeric)
            }
            ("v:rect", "o:spid") => value
                .strip_prefix("_x0000_s")
                .is_some_and(|s| number(s, 1025, 65535)),
            ("v:rect", "style") => position(&value),
            ("v:rect", "filled" | "stroked") => value == "f",
            ("v:rect", "fillcolor") | ("v:fill", "color2") => {
                value.strip_prefix('#').is_some_and(|s| hex(s, 6))
            }
            ("v:textbox", "style") => value == "mso-fit-shape-to-text:t",
            ("v:textbox", "inset") => value == "0,0,0,0",
            ("w10:wrap", "anchorx") => value == "margin",
            _ => false,
        };
        if !valid || attr.value.contains(&b'&') {
            return Err(BAD.into());
        }
        count += 1;
    }
    if count != required {
        return Err(BAD.into());
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct PageBox {
    digits: usize,
    ended: bool,
}

impl PageBox {
    // The normal Fields parser still checks all field transitions, the
    // complete instruction (including split runs) and the numeric cache.
    pub(super) fn enter(&mut self, name: &str, kind: &str, field: &Field) -> Result<(), String> {
        match name {
            "v:rect" | "v:fill" | "v:textbox" | "w10:wrap" | "txbxContent" | "p" | "pPr"
            | "snapToGrid" | "rPr" | "rFonts" | "sz" | "noProof" | "lang" => {}
            "r" | "instrText" if !self.ended => {}
            "t" if matches!(field, Field::Result) => {}
            "fldChar" if !self.ended => self.ended = kind == "end",
            _ => return Err(BAD.into()),
        }
        Ok(())
    }

    pub(super) fn text(&mut self, text: &str, field: &Field) -> Result<(), String> {
        match field {
            Field::Instruction(_) => {}
            Field::Result if self.digits + text.len() <= 10 => self.digits += text.len(),
            _ => return Err(BAD.into()),
        }
        Ok(())
    }

    pub(super) fn close(self) -> Result<(), String> {
        if self.ended && self.digits > 0 {
            Ok(())
        } else {
            Err(BAD.into())
        }
    }
}
