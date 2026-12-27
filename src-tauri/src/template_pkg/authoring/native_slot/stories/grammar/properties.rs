//! Passive paragraph settings in retained stories. A revision is only a
//! previous style snapshot, not an alternate stream of story content.
use super::{BytesStart, Event, Frame, Reader, BAD};

fn decimal(value: &str, max: u32) -> Option<u32> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|&n| n <= max)
}

pub(super) fn accept(tag: &BytesStart<'_>, name: &str, parent: &mut Frame) -> Result<bool, String> {
    let required = match name {
        "framePr" => 5,
        "ind" => 0,
        "tab" if parent.name == "tabs" => 2,
        "bottom" => 4,
        "snapToGrid" => 1,
        _ => return Ok(false),
    };
    let mut count = 0;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let valid = match (name, key) {
            ("framePr", "w:wrap") => value == "around",
            ("framePr", "w:vAnchor") => value == "text",
            ("framePr", "w:hAnchor") => value == "margin",
            ("framePr", "w:xAlign") => value == "center",
            ("framePr", "w:y")
            | ("ind", "w:left" | "w:right" | "w:firstLine" | "w:firstLineChars") => {
                decimal(&value, 31680).is_some()
            }
            ("tab", "w:val") => matches!(value.as_ref(), "clear" | "center"),
            ("tab", "w:pos") => {
                decimal(&value, 31680).is_some_and(|n| parent.seen.insert(format!("position:{n}")))
            }
            ("bottom", "w:val") => value == "none",
            ("bottom", "w:color") => value == "auto",
            ("bottom", "w:space" | "w:sz") | ("snapToGrid", "w:val") => value == "0",
            _ => false,
        };
        if !valid {
            return Err(BAD.into());
        }
        count += 1;
    }
    if count == 0 || (required != 0 && count != required) {
        return Err(BAD.into());
    }
    Ok(true)
}

fn utc(value: &str) -> bool {
    if value.len() != 20
        || !value.is_ascii()
        || &value[4..5] != "-"
        || &value[7..8] != "-"
        || &value[10..11] != "T"
        || &value[13..14] != ":"
        || &value[16..17] != ":"
        || !value.ends_with('Z')
    {
        return false;
    }
    let Some(year) = decimal(&value[..4], 9999).filter(|n| *n > 0) else {
        return false;
    };
    let days = match decimal(&value[5..7], 12) {
        Some(2)
            if year.is_multiple_of(400)
                || (year.is_multiple_of(4) && !year.is_multiple_of(100)) =>
        {
            29
        }
        Some(2) => 28,
        Some(4 | 6 | 9 | 11) => 30,
        Some(1 | 3 | 5 | 7 | 8 | 10 | 12) => 31,
        _ => return false,
    };
    decimal(&value[8..10], days).is_some_and(|n| n > 0)
        && decimal(&value[11..13], 23).is_some()
        && decimal(&value[14..16], 59).is_some()
        && decimal(&value[17..19], 59).is_some()
}

fn next<'a>(reader: &mut Reader<&'a [u8]>) -> Result<Event<'a>, String> {
    loop {
        match reader.read_event().map_err(|_| BAD)? {
            Event::Text(t) if t.iter().all(u8::is_ascii_whitespace) => {}
            e => return Ok(e),
        }
    }
}

// Read this bounded snapshot directly so the ordinary pPr grammar cannot
// accidentally authorize nested changes, text, links or section breaks.
pub(super) fn revision(
    tag: &BytesStart<'_>,
    parent: &Frame,
    reader: &mut Reader<&[u8]>,
) -> Result<(), String> {
    let style = parent.style.as_deref().ok_or(BAD)?;
    if !parent.seen.contains("pBdr") || parent.seen.len() != 3 {
        return Err(BAD.into());
    }
    let mut count = 0;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| BAD)?;
        let value = attr.unescape_value().map_err(|_| BAD)?;
        let valid = match attr.key.as_ref() {
            b"w:id" => decimal(&value, i32::MAX as u32).is_some(),
            b"w:date" => utc(&value),
            b"w:author" => {
                !value.trim().is_empty()
                    && value.len() <= 256
                    && !value.contains(char::is_control)
                    && value.chars().all(super::valid_character)
            }
            _ => false,
        };
        if !valid {
            return Err(BAD.into());
        }
        count += 1;
    }
    if count != 3
        || !matches!(next(reader)?, Event::Start(e) if e.name().as_ref() == b"w:pPr" && e.attributes().next().is_none())
    {
        return Err(BAD.into());
    }
    let Event::Start(old) = next(reader)? else {
        return Err(BAD.into());
    };
    let mut attrs = old.attributes();
    let val = attrs.next().ok_or(BAD)?.map_err(|_| BAD)?;
    if old.name().as_ref() != b"w:pStyle"
        || val.key.as_ref() != b"w:val"
        || val.unescape_value().map_err(|_| BAD)? != style
        || attrs.next().is_some()
    {
        return Err(BAD.into());
    }
    for expected in ["w:pStyle", "w:pPr", "w:pPrChange"] {
        if !matches!(next(reader)?, Event::End(e) if e.name().as_ref() == expected.as_bytes()) {
            return Err(BAD.into());
        }
    }
    Ok(())
}
