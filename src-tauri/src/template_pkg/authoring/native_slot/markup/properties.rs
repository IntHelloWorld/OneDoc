//! Properties with interdependent attributes. Validate only, without
//! normalizing a secondary representation or discarding a Word fallback.
use super::{number, BytesStart, BAD};

pub(super) fn story_reference(tag: &BytesStart<'_>) -> Result<&'static str, String> {
    let mut kind = None;
    let mut has_id = false;
    for attribute in tag.attributes() {
        let attr = attribute.map_err(|_| BAD)?;
        // The section collector compares XML IDs literally. No escaped
        // variants, local namespace rebindings or alternative ID attributes.
        match attr.key.as_ref() {
            b"w:type" => {
                kind = Some(match attr.value.as_ref() {
                    b"default" => "default",
                    b"even" => "even",
                    b"first" => "first",
                    _ => return Err(BAD.into()),
                });
            }
            b"r:id" if !attr.value.is_empty() && attr.value.len() <= 128 => {
                let first = attr.value[0];
                if !(first.is_ascii_alphabetic() || first == b'_')
                    || !attr
                        .value
                        .iter()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(b))
                {
                    return Err(BAD.into());
                }
                has_id = true;
            }
            _ => return Err(BAD.into()),
        }
    }
    kind.filter(|_| has_id).ok_or_else(|| BAD.into())
}

pub(super) fn indent(tag: &BytesStart<'_>) -> Result<(), String> {
    let mut any = false;
    let mut first = false;
    let mut hanging = false;
    for attribute in tag.attributes() {
        let attr = attribute.map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let unsigned = match attr.key.as_ref() {
            b"w:left" | b"w:right" | b"w:leftChars" | b"w:rightChars" => {
                value.strip_prefix('-').unwrap_or(&value)
            }
            b"w:firstLine" | b"w:firstLineChars" => {
                first |= value != "0";
                &value
            }
            b"w:hanging" | b"w:hangingChars" => {
                hanging |= value != "0";
                &value
            }
            _ => return Err(BAD.into()),
        };
        if !number(unsigned, 0, 31680) || (first && hanging) {
            return Err(BAD.into());
        }
        any = true;
    }
    if !any {
        return Err(BAD.into());
    }
    Ok(())
}

pub(super) fn table_look(tag: &BytesStart<'_>) -> Result<(), String> {
    let mut mask = None;
    let mut explicit = 0;
    let mut enabled = 0;
    for attribute in tag.attributes() {
        let attr = attribute.map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let bit = match attr.key.as_ref() {
            b"w:val" if value.len() == 4 && value.bytes().all(|b| b.is_ascii_hexdigit()) => {
                mask = Some(u16::from_str_radix(&value, 16).map_err(|_| BAD)?);
                continue;
            }
            b"w:firstRow" => 0x0020,
            b"w:lastRow" => 0x0040,
            b"w:firstColumn" => 0x0080,
            b"w:lastColumn" => 0x0100,
            b"w:noHBand" => 0x0200,
            b"w:noVBand" => 0x0400,
            _ => return Err(BAD.into()),
        };
        explicit |= bit;
        match value.as_ref() {
            "1" | "true" | "on" => enabled |= bit,
            "0" | "false" | "off" => {}
            _ => return Err(BAD.into()),
        }
    }
    let mask = mask.ok_or(BAD)?;
    if mask & !0x07e0 != 0 || mask & explicit != enabled {
        return Err(BAD.into());
    }
    Ok(())
}
